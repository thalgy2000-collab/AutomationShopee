import { chromium } from "playwright";
import { join, resolve } from "node:path";
import { readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { parse } from "csv-parse/sync";
import { stringify } from "csv-stringify/sync";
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
  let limit = null;
  let headed = !HEADLESS;
  let publish = false;
  let inputFile = null;
  let onlyVaras = false;
  let force = false;

  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--sku" && args[i + 1]) {
      targetSku = args[i + 1];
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
    limit,
    headed,
    dryRun: !publish,
    inputFile,
    onlyVaras,
    force,
  };
}

async function main() {
  setupLockAutoRelease("agent3");
  const { targetSku, limit, headed, dryRun, inputFile, onlyVaras, force } = parseCliArgs();

  console.log("═══════════════════════════════════════════════════════════");
  console.log("  🤖 Agente 3 — RPA de Publicação Magis5 / Shopee");
  console.log(`  Modo:         ${dryRun ? "🛡️ DRY-RUN (Simulação Segura)" : "🚀 PRODUÇÃO (Salvamento Real)"}`);
  console.log(`  Navegador:    ${headed ? "Visível (Headed)" : "Headless"}`);
  if (targetSku) console.log(`  Filtro SKU:   ${targetSku}`);
  if (limit) console.log(`  Limite:       ${limit} produtos`);
  console.log("═══════════════════════════════════════════════════════════\n");

  // Carrega status da planilha de lote
  const activeCsvPath = inputFile ? resolve(inputFile) : CSV_PATH;
  let csvRecords = [];
  const csvMap = {};
  const allowedSkus = new Set();
  if (targetSku) {
    allowedSkus.add(targetSku);
    allowedSkus.add(targetSku.toUpperCase());
  }
  if (existsSync(activeCsvPath)) {
    const csvContent = await readFile(activeCsvPath, "utf-8");
    csvRecords = parse(csvContent, { columns: true, skip_empty_lines: true, trim: true, bom: true });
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

  // Se um targetSku específico foi informado, prioriza o produto diretamente do catálogo enriquecido
  if (targetSku) {
    const found = candidates.find((i) => i.sku.toUpperCase() === targetSku.toUpperCase());
    if (!found) {
      console.error(`❌ O SKU '${targetSku}' não foi encontrado na pasta de produtos enriquecidos (${PRODUTOS_DIR}) ou possui dados inválidos.`);
      process.exit(1);
    }
    candidates = [found];
  } else if (inputFile && csvRecords.length > 0) {
    // Se uma planilha / CSV foi especificado (e não há SKU único), filtra os produtos para corresponder ao lote!
    const allowedSkus = new Set();
    csvRecords.forEach((r) => {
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

    const batchCandidates = candidates.filter((i) => allowedSkus.has(i.sku) || allowedSkus.has(String(i.sku).toUpperCase()));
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

    if (isPublished && !force && !targetSku) {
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

  if (targetSku) {
    finalCandidates = toProcess.filter((i) => i.sku.toUpperCase() === targetSku.toUpperCase());
    if (finalCandidates.length === 0) {
      console.error(`❌ O SKU '${targetSku}' não encontrado na lista para processar.`);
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

  // 2. Inicializar o Navegador Playwright
  console.log("\n🚀 Inicializando navegador Chromium via Playwright...");
  const browser = await chromium.launch({
    headless: !headed,
    args: ["--start-maximized", "--no-sandbox"],
  });

  const results = {
    sucesso: [],
    erros: [],
  };

  try {
    // 3. Autenticação na Magis5
    const { context, page } = await getAuthenticatedContext(browser);

    // 4. Execução do RPA para cada produto
    for (let i = 0; i < finalCandidates.length; i++) {
      const item = finalCandidates[i];
      const progresso = `[${i + 1}/${finalCandidates.length}]`;
      console.log(`\n${progresso} Iniciando processamento do produto ${item.sku}...`);

      try {
        const isRevisaoCategoria = Boolean(item.product.revisao_categoria);
        const effectiveDryRun = dryRun || isRevisaoCategoria;

        if (isRevisaoCategoria) {
          console.warn(`⚠️ [DECISÃO D3] SKU ${item.sku} possui 'revisao_categoria: true' (${item.product.motivo_revisao_categoria || 'categoria incerta'}). Mantido como RASCUNHO seguro, sem publicação definitiva.`);
        }

        const res = await publishProductToMagis5(page, item.product, { dryRun: effectiveDryRun });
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
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ sku: item.sku, status: "publicado" }),
            });
          } catch {
            // Dashboard pode não estar rodando em background, segue normalmente
          }
        }
      } catch (err) {
        console.error(`❌ ${progresso} Erro ao processar SKU ${item.sku}: ${err.message}`);
        const errScreenshot = join(SCREENSHOTS_DIR, `erro-${item.sku}-${Date.now()}.png`);
        await page.screenshot({ path: errScreenshot, fullPage: true }).catch(() => {});
        results.erros.push({ sku: item.sku, erro: err.message, screenshot: errScreenshot });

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
            headers: { "Content-Type": "application/json" },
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

main().catch((err) => {
  console.error("❌ Falha inesperada:", err);
  process.exit(1);
});
