import { chromium } from "playwright";
import { join, resolve } from "node:path";
import { readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parse } from "csv-parse/sync";
import { stringify } from "csv-stringify/sync";
import { parseFlexibleCsv } from "../../agent2-enricher/csv_utils.mjs";
import {
  HEADLESS,
  SCREENSHOTS_DIR,
  PRODUTOS_DIR,
  CSV_PATH,
  COLOR_PUBLISHED,
  COLOR_TO_PUBLISH,
} from "./config.mjs";
import { loadAndValidateAll } from "./checkpoint.mjs";
import { getAuthenticatedContext } from "./auth.mjs";
import { publishProductToMagis5 } from "./publisher.mjs";
import { extractParentSku } from "../../agent2-enricher/grouping.mjs";
import { setupLockAutoRelease } from "../../agent2-enricher/lock_manager.mjs";

/**
 * Parsing de argumentos CLI:
 *   --sku <sku>         Processa um único SKU
 *   --limit <num>       Limita a quantidade de produtos a processar
 *   --headed            Executa com navegador visível na tela
 *   --publish           Executa ação de publicação real (padrão é dry-run)
 *   --dry-run           Garante modo seguro sem salvar
 */
function parseCliArgs() {
  const args = process.argv.slice(2);
  let targetSku = null;
  let targetSkus = [];
  let limit = null;
  let headed = !HEADLESS;
  let publish = false;
  let inputFile = null;
  let onlyVaras = false;
  let force = false;

  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--sku" && args[i + 1]) {
      targetSku = args[i + 1].trim();
      i++;
    } else if (args[i] === "--skus" && args[i + 1]) {
      targetSkus = args[i + 1]
        .split(/[\s,;]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      i++;
    } else if (args[i] === "--limit" && args[i + 1]) {
      limit = parseInt(args[i + 1], 10);
      i++;
    } else if (args[i] === "--input" && args[i + 1]) {
      inputFile = args[i + 1];
      i++;
    } else if (args[i] === "--headed") {
      headed = true;
    } else if (args[i] === "--headless") {
      headed = false;
    } else if (args[i] === "--publish") {
      publish = true;
    } else if (args[i] === "--dry-run") {
      publish = false;
    } else if (args[i] === "--varas") {
      onlyVaras = true;
      force = true;
    } else if (args[i] === "--force") {
      force = true;
    }
  }

  return {
    targetSku,
    targetSkus,
    limit,
    headed,
    dryRun: !publish,
    inputFile,
    onlyVaras,
    force,
  };
}

export function resolveExplicitTargetCandidate(reqSku, validCandidates, allItems = validCandidates) {
  const reqUpper = String(reqSku || "").trim().toUpperCase();
  const parentUpper = (extractParentSku(reqSku) || reqSku).trim().toUpperCase();
  const byExact = (i) => String(i?.sku || "").trim().toUpperCase() === reqUpper;
  const byParent = (i) => parentUpper !== reqUpper && String(i?.sku || "").trim().toUpperCase() === parentUpper;
  const byVar = (i) =>
    Array.isArray(i?.product?.variacoes) &&
    i.product.variacoes.some((v) => String(v?.sku || "").trim().toUpperCase() === reqUpper);

  const exactValid = validCandidates.find(byExact);
  if (exactValid) return { found: exactValid, invalidEntry: null };

  // Nunca cai em fallback silencioso para SKU parcial se o arquivo exato existe e falhou na validação
  const exactInvalid = allItems.find(byExact);
  if (exactInvalid) return { found: null, invalidEntry: exactInvalid };

  const found = validCandidates.find(byParent) || validCandidates.find(byVar) || null;
  if (found) return { found, invalidEntry: null };

  const invalidEntry = allItems.find(byParent) || allItems.find(byVar) || null;
  return { found: null, invalidEntry };
}

async function main() {
  setupLockAutoRelease("agent3");
  const { targetSku, targetSkus, limit, headed, dryRun, inputFile, onlyVaras, force } = parseCliArgs();
  const explicitSkuList = targetSkus.length > 0
    ? targetSkus
    : (targetSku ? [targetSku] : []);
  const hasExplicitTargetSkus = explicitSkuList.length > 0;

  console.log("═══════════════════════════════════════════════════════════");
  console.log("  🤖 Agente 3 — RPA de Publicação Magis5 / Shopee");
  console.log(`  Modo:         ${dryRun ? "🛡️ DRY-RUN (Simulação Segura)" : "🚀 PRODUÇÃO (Salvamento Real)"}`);
  console.log(`  Navegador:    ${headed ? "Visível (Headed)" : "Headless"}`);
  if (explicitSkuList.length === 1) console.log(`  Filtro SKU:   ${explicitSkuList[0]}`);
  if (explicitSkuList.length > 1) console.log(`  Lote SKUs:    ${explicitSkuList.join(", ")} (${explicitSkuList.length} itens na mesma sessão)`);
  if (limit) console.log(`  Limite:       ${limit} produtos`);
  console.log("═══════════════════════════════════════════════════════════\n");

  // Carrega status da planilha de lote
  const activeCsvPath = inputFile ? resolve(inputFile) : CSV_PATH;
  let csvRecords = [];
  const csvMap = {};
  const allowedSkus = new Set();
  for (const s of explicitSkuList) {
    allowedSkus.add(s);
    allowedSkus.add(s.toUpperCase());
    const parentSku = extractParentSku(s);
    if (parentSku) {
      allowedSkus.add(parentSku);
      allowedSkus.add(parentSku.toUpperCase());
    }
  }
  if (existsSync(activeCsvPath)) {
    try {
      const csvContent = await readFile(activeCsvPath, "utf-8");
      csvRecords = parseFlexibleCsv(csvContent);
    } catch (csvErr) {
      console.warn(`⚠️ Aviso ao ler CSV do lote (${activeCsvPath}): ${csvErr.message}`);
      csvRecords = [];
    }
    if (!hasExplicitTargetSkus) {
      csvRecords.forEach((r) => {
        csvMap[r.sku] = r;
        if (r.sku) {
          const raw = String(r.sku).trim();
          allowedSkus.add(raw);
          allowedSkus.add(raw.toUpperCase());
          const parent = extractParentSku(raw, r.titulo_bruto || "");
          if (parent) {
            allowedSkus.add(parent);
            allowedSkus.add(parent.toUpperCase());
          }
        }
      });
    } else {
      csvRecords.forEach((r) => {
        if (r.sku) csvMap[r.sku] = r;
      });
    }
  }

  // 1. Executar Checkpoint de Pré-Voo (apenas para os produtos do lote ou alvo)
  console.log("🔍 Carregando produtos e executando checkpoint de pré-voo...");
  const checkpoint = await loadAndValidateAll(allowedSkus.size > 0 ? allowedSkus : null);

  if (checkpoint.total === 0) {
    console.error("❌ Nenhum produto encontrado em: " + PRODUTOS_DIR);
    process.exit(1);
  }

  // Filtrar apenas produtos válidos
  let candidates = checkpoint.items.filter((i) => i.valid);

  // Se SKUs explícitos foram informados (--sku ou --skus), prioriza diretamente do catálogo enriquecido na mesma ordem
  if (hasExplicitTargetSkus) {
    const orderedMatches = [];
    for (const reqSku of explicitSkuList) {
      const { found, invalidEntry } = resolveExplicitTargetCandidate(reqSku, candidates, checkpoint.items);
      if (!found) {
        const reason = invalidEntry?.errors?.length
          ? invalidEntry.errors.join("; ")
          : `SKU '${reqSku}' não encontrado em ${PRODUTOS_DIR}`;
        console.error(`❌ O SKU '${reqSku}' não pôde iniciar no Wall-E: ${reason}`);
        console.log(`AGENT3_SKU_RESULT ${JSON.stringify({ sku: reqSku, success: false, error: reason, screenshot: null })}`);
        if (explicitSkuList.length === 1) {
          process.exit(1);
        }
      } else {
        orderedMatches.push({ ...found, requestedSku: reqSku });
      }
    }
    candidates = orderedMatches;
  } else if (inputFile && csvRecords.length > 0) {
    // Se uma planilha / CSV foi especificado (e não há SKU único), filtra os produtos para corresponder ao lote!
    const allowedSkusBatch = new Set();
    csvRecords.forEach((r) => {
      if (r.sku) {
        const raw = String(r.sku).trim();
        allowedSkusBatch.add(raw);
        allowedSkusBatch.add(raw.toUpperCase());
        const parent = extractParentSku(raw, r.titulo_bruto || "");
        if (parent) {
          allowedSkusBatch.add(parent);
          allowedSkusBatch.add(parent.toUpperCase());
        }
      }
    });

    const batchCandidates = candidates.filter((i) => allowedSkusBatch.has(i.sku) || allowedSkusBatch.has(String(i.sku).toUpperCase()));
    candidates = batchCandidates;
    if (candidates.length === 0) {
      console.error(`❌ [LOTE ATIVO] Nenhum produto do lote '${activeCsvPath.split(/[/\\]/).pop()}' foi encontrado na pasta produtos/ com enriquecimento concluído.`);
      console.error(`👉 Você precisa primeiro enriquecer os produtos desta planilha no Agente 2 antes de publicar no Agente 3!`);
      process.exit(1);
    }
  }

  // Filtra descartando quem já estiver publicado (Status "publicado" ou Cor #83E28E)
  const toProcess = [];
  let jaPublicadosCount = 0;

  for (const item of candidates) {
    const csvRow = csvMap[item.sku] || {};
    const hasPublishedVariation = csvRecords.some(r => {
      const p = extractParentSku(r.sku, r.titulo_bruto || "");
      return p === item.sku && (r.status === "publicado" || r.cor === COLOR_PUBLISHED || r.cor === "#47D359");
    });
    const isPublished = (
      item.product.is_published === true ||
      item.product.status === "publicado" ||
      csvRow.status === "publicado" ||
      csvRow.status === "concluido" ||
      csvRow.cor === COLOR_PUBLISHED ||
      csvRow.cor === "#47D359" ||
      hasPublishedVariation
    );

    if (isPublished && !force && !hasExplicitTargetSkus) {
      jaPublicadosCount++;
    } else {
      toProcess.push(item);
    }
  }

  if (jaPublicadosCount > 0) {
    console.log(`⏩ ${jaPublicadosCount} produto(s) ignorados pois já estão publicados (Cor ${COLOR_PUBLISHED} ou status 'publicado').`);
  }

  let finalCandidates = toProcess;
  if (onlyVaras) {
    finalCandidates = finalCandidates.filter((i) => {
      const p = i.product;
      const full = `${p.titulo_shopee || ""} ${p.modelo || ""} ${p.categoria_sugerida || ""} ${i.sku}`.toLowerCase();
      const isSuporte = /suporte|salva\s*vara|porta\s*vara/i.test(full);
      return !isSuporte && (
        (p.categoria_sugerida && p.categoria_sugerida.includes("Varas e Molinetes de Pesca")) ||
        (/\bvara\b|blank|\bvaras\b/i.test(full) || /^VP/i.test(i.sku))
      );
    });
    console.log(`🎣 Filtro ativo de Varas: ${finalCandidates.length} varas selecionadas para atualização.`);
  }

  if (hasExplicitTargetSkus) {
    const targetSet = new Set();
    for (const s of explicitSkuList) {
      targetSet.add(s.toUpperCase());
      const pSku = extractParentSku(s);
      if (pSku) targetSet.add(pSku.toUpperCase());
    }
    finalCandidates = toProcess.filter((i) =>
      targetSet.has(String(i.requestedSku || "").toUpperCase()) ||
      targetSet.has(i.sku.toUpperCase())
    );
    if (finalCandidates.length === 0) {
      console.error(`❌ Nenhum dos SKUs informados (${explicitSkuList.join(", ")}) está apto para processamento.`);
      process.exit(1);
    }
  }

  if (limit && limit > 0) {
    finalCandidates = finalCandidates.slice(0, limit);
  }

  console.log(`📋 Total de produtos aptos à publicar (Cor ${COLOR_TO_PUBLISH}): ${finalCandidates.length}`);

  if (finalCandidates.length === 0) {
    console.log("🎉 Nenhum produto pendente de publicação no lote!");
    return;
  }

  // 2. Inicializar o Navegador Playwright (1 única sessão compartilhada para todo o lote!)
  console.log("\n🚀 Inicializando navegador Chromium via Playwright...");
  const browser = await chromium.launch({
    headless: !headed,
    args: ["--start-maximized", "--no-sandbox"],
  });

  const handleStopSignal = async () => {
    try {
      await browser.close();
    } catch {}
    process.exit(130);
  };
  process.once("SIGINT", handleStopSignal);
  process.once("SIGTERM", handleStopSignal);

  const results = {
    sucesso: [],
    erros: [],
  };

  try {
    // 3. Autenticação na Magis5
    const { context, page } = await getAuthenticatedContext(browser, { headed });

    // 4. Execução do RPA para cada produto na mesma sessão do Chromium
    for (let i = 0; i < finalCandidates.length; i++) {
      const item = finalCandidates[i];
      const progresso = `[${i + 1}/${finalCandidates.length}]`;
      console.log(`\n${progresso} Iniciando processamento do produto ${item.sku}...`);

      try {
        const isRevisaoCategoria = Boolean(item.product.revisao_categoria);
        // IMPORTANTE: Em modo --publish (após aprovação do operador), NÃO forçar dryRun silencioso!
        // publishProductToMagis5(..., { dryRun: false }) NUNCA publica na Shopee ao vivo — ele apenas clica em Salvar
        // para gravar o RASCUNHO local ('Não publicado') dentro do Magis5.
        const effectiveDryRun = dryRun;

        if (isRevisaoCategoria) {
          console.warn(`⚠️ [DECISÃO D3] SKU ${item.sku} possui 'revisao_categoria: true' (${item.product.motivo_revisao_categoria || 'categoria incerta'}). Salvo como RASCUNHO local ('Não publicado') no Magis5 para revisão de categoria.`);
        }

        const res = await publishProductToMagis5(page, item.product, { dryRun: effectiveDryRun });
        const wasAlreadyPublishedLocally =
          item.product.is_published === true || item.product.status === "publicado" || item.product.status === "concluido";
        if (!res.success && res.alreadyExists && wasAlreadyPublishedLocally && !force) {
          console.log(`ℹ️ [IDEMPOTÊNCIA] O SKU ${item.sku} já estava marcado como salvo ('publicado') e já consta cadastrado no Magis5. Considerando concluído sem erro.`);
          res.alreadyInMagis5 = true;
          res.success = true;
        }
        if (!res.success) {
          throw new Error(res.error || "Magis5 recusou salvar o anúncio");
        }
        results.sucesso.push(res);

        // Se foi salvamento real na Magis5, atualiza na planilha com a cor #83E28E e status 'publicado' (salvo no Magis5)
        // REGRA ESTRITA: NUNCA acionar publicação para o marketplace Shopee!
        // O produto DEVE permanecer sempre como RASCUNHO local no Magis5 ('Não publicado') para revisão manual.
        if (!effectiveDryRun) {
          let updatedCount = 0;
          for (const r of csvRecords) {
            const pSku = extractParentSku(r.sku);
            if (r.sku === item.sku || pSku === item.sku || r.sku?.startsWith(item.sku + "_") || r.sku?.startsWith(item.sku)) {
              r.status = "publicado";
              r.cor = COLOR_PUBLISHED;
              updatedCount++;
            }
          }
          if (updatedCount > 0) {
            await writeFile(activeCsvPath, stringify(csvRecords, { header: true }), "utf-8");
            console.log(`📝 Status atualizado no lote: ${updatedCount} linha(s) do SKU ${item.sku} marcadas como 'publicado' (Cor ${COLOR_PUBLISHED}).`);
          }
          item.product.is_published = true;
          item.product.status = "publicado";
          await writeFile(join(PRODUTOS_DIR, `${item.sku}.json`), JSON.stringify(item.product, null, 2), "utf-8").catch(() => {});

          // Notifica servidor local de dashboard se estiver ativo
          try {
            const statusUrl = process.env.STATUS_API_URL || `http://localhost:${process.env.PORT || 3000}/api/status`;
            const reqHeaders = { "Content-Type": "application/json" };
            if (process.env.PANEL_TOKEN) reqHeaders["x-panel-token"] = process.env.PANEL_TOKEN;
            await fetch(statusUrl, {
              method: "POST",
              headers: reqHeaders,
              body: JSON.stringify({ sku: item.sku, status: "publicado" }),
            });
          } catch {
            // Dashboard pode não estar rodando em background, segue normalmente
          }
        }
        console.log(`AGENT3_SKU_RESULT ${JSON.stringify({ sku: item.requestedSku || item.sku, success: true, alreadyExists: Boolean(res.alreadyInMagis5), error: null, screenshot: res.screenshot || null })}`);
      } catch (err) {
        console.error(`❌ ${progresso} Erro ao processar SKU ${item.sku}: ${err.message}`);
        const errScreenshot = join(SCREENSHOTS_DIR, `erro-${item.sku}-${Date.now()}.png`);
        await page.screenshot({ path: errScreenshot, fullPage: true }).catch(() => {});
        results.erros.push({ sku: item.sku, erro: err.message, screenshot: errScreenshot });
        console.log(`AGENT3_SKU_RESULT ${JSON.stringify({ sku: item.requestedSku || item.sku, success: false, error: err.message, screenshot: errScreenshot })}`);

        // Propaga erro com etapa e motivo para a planilha
        const errMsg = `erro: magis5: ${err.message.slice(0, 80)}`;
        for (const r of csvRecords) {
          const pSku = extractParentSku(r.sku);
          if (r.sku === item.sku || pSku === item.sku || r.sku?.startsWith(item.sku + "_") || r.sku?.startsWith(item.sku)) {
            r.status = errMsg;
          }
        }
        try {
          await writeFile(activeCsvPath, stringify(csvRecords, { header: true }), "utf-8");
        } catch {}

        try {
          const statusUrl = process.env.STATUS_API_URL || `http://localhost:${process.env.PORT || 3000}/api/status`;
          const reqHeaders = { "Content-Type": "application/json" };
          if (process.env.PANEL_TOKEN) reqHeaders["x-panel-token"] = process.env.PANEL_TOKEN;
          await fetch(statusUrl, {
            method: "POST",
            headers: reqHeaders,
            body: JSON.stringify({ sku: item.sku, status: errMsg }),
          });
        } catch {}
      }
    }

    await context.close();
  } catch (globalErr) {
    console.error("❌ Erro fatal durante a execução do RPA:", globalErr.message);
    process.exit(1);
  } finally {
    await browser.close();
  }

  // 5. Relatório de Encerramento
  console.log("\n═══════════════════════════════════════════════════════════");
  console.log("  📊 Resumo da Execução do Agente 3");
  console.log(`  Sucessos:   ${results.sucesso.length}`);
  console.log(`  Falhas:     ${results.erros.length}`);
  console.log("═══════════════════════════════════════════════════════════\n");

  if (results.sucesso.length > 0) {
    console.log("✅ Produtos processados:");
    results.sucesso.forEach((s) => console.log(`  • SKU: ${s.sku} | Screenshot: ${s.screenshot}`));
  }

  if (results.erros.length > 0) {
    console.log("\n❌ Produtos com erro:");
    results.erros.forEach((e) => console.log(`  • SKU: ${e.sku} | Motivo: ${e.erro} (Screenshot: ${e.screenshot})`));
  }

  if (results.sucesso.length === 0 && results.erros.length > 0) {
    process.exit(1);
  }
}

const currentFile = fileURLToPath(import.meta.url);
const entryArg = process.argv[1] ? resolve(process.argv[1]) : "";
const isMainModule = Boolean(entryArg) && (
  process.platform === "win32"
    ? entryArg.toLowerCase() === currentFile.toLowerCase()
    : entryArg === currentFile
);
if (isMainModule) {
  main().catch((err) => {
    console.error("❌ Falha inesperada:", err);
    process.exit(1);
  });
}
