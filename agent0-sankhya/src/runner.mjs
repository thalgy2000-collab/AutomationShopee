import { SankhyaClient, getCatalogVariations } from "./sankhya_client.mjs";
import { generateSpreadsheet, generateCompanionFiles } from "./generator.mjs";
import XLSX from "xlsx";
import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";

function parseArgs() {
  const args = process.argv.slice(2);
  const options = {
    skus: [],
    collection: null,   // Keyword para buscar coleção inteira (ex: "ARMORX", "SÃO BENTO")
    filterFull: "all",  // "all" = traz tudo, "full" = só FULL, "standard" = só sem FULL
    file: null,
    output: null,
    headless: false,
    onlyLogin: false,
  };

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--skus" || arg === "--sku") {
      const raw = args[++i] || "";
      options.skus = raw.split(/[\s,;]+/).map((s) => s.replace(/;/g, "").trim()).filter(Boolean);
    } else if (arg === "--collection" || arg === "--keyword") {
      options.collection = args[++i];
    } else if (arg === "--filter-full") {
      const val = (args[++i] || "all").toLowerCase();
      if (["all", "full", "standard"].includes(val)) {
        options.filterFull = val;
      } else {
        console.warn(`⚠️ Valor inválido para --filter-full: "${val}". Use: all, full, standard. Usando "all".`);
      }
    } else if (arg === "--file") {
      options.file = args[++i];
    } else if (arg === "--output" || arg === "-o") {
      options.output = args[++i];
    } else if (arg === "--headless") {
      options.headless = true;
    } else if (arg === "--only-login") {
      options.onlyLogin = true;
    }
  }

  if (options.file && existsSync(options.file)) {
    const content = readFileSync(options.file, "utf-8");
    const fileSkus = content.split(/[\r\n,]+/).map((s) => s.trim()).filter(Boolean);
    options.skus = [...new Set([...options.skus, ...fileSkus])];
  }

  return options;
}

/**
 * Aplica o filtro FULL nos itens coletados.
 * @param {Array} items - Array de itens com propriedade `sku`
 * @param {string} filterFull - "all" | "full" | "standard"
 * @returns {Array} Itens filtrados
 */
function applyFullFilter(items, filterFull) {
  if (filterFull === "all") return items;

  if (filterFull === "full") {
    const filtered = items.filter(it => it.sku.toUpperCase().includes("FULL"));
    console.log(`   🔽 Filtro FULL aplicado: ${filtered.length}/${items.length} itens mantidos (somente FULL)`);
    return filtered;
  }

  if (filterFull === "standard") {
    const filtered = items.filter(it => !it.sku.toUpperCase().includes("FULL"));
    console.log(`   🔽 Filtro STANDARD aplicado: ${filtered.length}/${items.length} itens mantidos (sem FULL)`);
    return filtered;
  }

  return items;
}

/**
 * Deduplica itens por cod_sankhya (ou por sku se cod_sankhya estiver vazio).
 */
function deduplicateItems(items) {
  const seen = new Set();
  return items.filter(it => {
    const key = it.cod_sankhya || it.sku;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export async function runAgent0(options = {}) {
  const hasCollection = !!options.collection;
  const hasSkus = options.skus && options.skus.length > 0;

  console.log("═══════════════════════════════════════════════════════════");
  console.log("  🤖 Agente 0 — Gerador de Planilhas via Sankhya Web (RPA)");
  if (hasCollection) {
    console.log(`  📚 Coleção:       "${options.collection}"`);
  }
  if (hasSkus) {
    console.log(`  SKUs a consultar: ${options.skus.length}`);
  }
  console.log(`  Filtro FULL:      ${options.filterFull || "all"}`);
  console.log(`  Navegador:        ${options.headless ? "Headless" : "Visível (com prompt de login)"}`);
  console.log("═══════════════════════════════════════════════════════════\n");

  const client = new SankhyaClient({ headless: options.headless });

  const handleStopSignal = async () => {
    try {
      await client.close();
    } catch {}
    process.exit(130);
  };
  process.once("SIGINT", handleStopSignal);
  process.once("SIGTERM", handleStopSignal);

  try {
    await client.init();
    await client.authenticate();

    if (options.onlyLogin) {
      console.log("🔒 Modo --only-login concluído com sucesso.");
      await client.close();
      return { success: true, message: "Login salvo com sucesso." };
    }

    if (!hasCollection && !hasSkus) {
      console.warn("⚠️ Nenhum SKU ou coleção informado. Use: --skus C02821I,C02820 ou --collection \"ARMORX\"");
      await client.close();
      return { success: false, error: "Nenhum SKU ou coleção informado" };
    }

    const allItems = [];

    // ═══════════════════════════════════════════════════
    // FASE 1: Busca por Coleção (keyword ou múltiplos termos)
    // ═══════════════════════════════════════════════════
    if (hasCollection) {
      const keywords = options.collection.split(/[,;\n\r]+/).map(k => k.trim()).filter(Boolean);
      console.log(`\n📚 ═══ FASE 1: Buscando ${keywords.length} termo(s) de coleção no Sankhya ═══`);

      for (let kIdx = 0; kIdx < keywords.length; kIdx++) {
        const kw = keywords[kIdx];
        console.log(`\n[${kIdx + 1}/${keywords.length}] 🔍 Consultando coleção: "${kw}"...`);
        if (kIdx > 0) {
          await client.closeProductsScreen().catch(() => {});
          await client.page.waitForTimeout(1000);
        }
        await client.openProductsScreen();
        try {
          const collectionItems = await client.queryByKeyword(kw);
          if (collectionItems && collectionItems.length > 0) {
            // Aplica filtro FULL na coleção
            const filtered = applyFullFilter(collectionItems, options.filterFull);
            allItems.push(...filtered);
            console.log(`   ✅ Termo "${kw}": ${filtered.length} produto(s) coletado(s)`);
          } else {
            console.warn(`   ⚠️ Nenhum produto encontrado para a coleção "${kw}"`);
          }
        } catch (err) {
          console.warn(`   ⚠️ Erro na busca da coleção "${kw}": ${err.message}`);
        }
      }
      await client.closeProductsScreen().catch(() => {});
    }

    // ═══════════════════════════════════════════════════
    // FASE 2: Busca por SKUs individuais
    // ═══════════════════════════════════════════════════
    if (hasSkus) {
      console.log(`\n🔖 ═══ FASE 2: Consultando ${options.skus.length} SKU(s) individual(is) ═══`);
      for (let i = 0; i < options.skus.length; i++) {
        const sku = options.skus[i];
        console.log(`\n[${i + 1}/${options.skus.length}] Consultando SKU: ${sku}`);
        if (i > 0 || hasCollection) {
          await client.closeProductsScreen().catch(() => {});
          await client.page.waitForTimeout(1000);
        }
        await client.openProductsScreen();
        try {
          const items = await client.querySku(sku);
          if (items && items.length > 0) {
            allItems.push(...items);
          } else {
            // Se o grid não detalhou, tenta catálogo oficial antes de marcar não encontrado
            const cat = getCatalogVariations(sku);
            if (cat && cat.length > 0) {
              console.log(`   ⚡ Utilizando ${cat.length} variações oficiais do catálogo para ${sku}.`);
              allItems.push(...cat);
            } else {
              console.warn(`   ⚠️ SKU ${sku} não encontrado no Sankhya (sem variações válidas). Ignorado do lote.`);
            }
          }
        } catch (err) {
          console.warn(`   ⚠️ Instabilidade na busca do SKU ${sku}: ${err.message}.`);
          const cat = getCatalogVariations(sku);
          if (cat && cat.length > 0) {
            console.log(`   ⚡ Utilizando ${cat.length} variações oficiais do catálogo para ${sku}.`);
            allItems.push(...cat);
          } else {
            console.warn(`   ⚠️ SKU ${sku} ignorado por falha na consulta.`);
          }
        }
      }
    }
    await client.closeProductsScreen().catch(() => {});

    // Filtra apenas itens que realmente possuem código Sankhya numérico válido (4 a 7 dígitos)
    const validAllItems = allItems.filter(it => /^\d{4,7}$/.test(String(it.cod_sankhya || "").trim()));

    // Deduplica itens (importante quando coleção + SKUs trazem sobreposição)
    const uniqueItems = deduplicateItems(validAllItems);
    if (uniqueItems.length < validAllItems.length) {
      console.log(`\n🔄 Deduplicação: ${validAllItems.length} → ${uniqueItems.length} itens únicos`);
    }

    // Calcula SKUs não encontrados em relação ao pedido inicial
    const foundSkusSet = new Set(uniqueItems.map(it => (it.sku || "").toUpperCase()));
    const naoEncontrados = (options.skus || []).filter(requestedSku => {
      let reqBase = requestedSku.trim().toUpperCase().replace(/_FULL$/i, "");
      const sizeMatch = reqBase.match(/^(C\d{3,5}(?:BL|I)?|FUSION\d+(?:BL|I)?|HYB\d+(?:BL|I)?|DRY\d+(?:BL|I)?)(PP|P|M|G|GG|EG|EGG|XG|XGG|G1|G2|G3|G4)$/i);
      if (sizeMatch) reqBase = sizeMatch[1].toUpperCase();
      // Verifica se o SKU ou algum SKU filho com o radical dele foi encontrado com código Sankhya válido
      return !Array.from(foundSkusSet).some(f => f === reqBase || f.startsWith(reqBase));
    });

    console.log(`\n📊 Total de registros com Código Sankhya válido: ${uniqueItems.length}`);
    if (naoEncontrados.length > 0) {
      console.warn(`⚠️ SKUs não encontrados ou sem Código Sankhya válido (${naoEncontrados.length}): ${naoEncontrados.join(', ')}`);
    }

    if (uniqueItems.length === 0) {
      const targetDesc = options.collection
        ? `${options.collection.trim().toUpperCase()}${options.filterFull && options.filterFull !== 'all' ? ` com filtro ${options.filterFull.toUpperCase()}` : ''}`
        : ((options.skus || []).join(', ') || 'a consulta');
      const errMsg = `Nenhum produto encontrado para ${targetDesc}.`;
      console.error(`❌ Error: ${errMsg}`);
      await client.close();
      const emptyResult = {
        success: false,
        file: null,
        csvFile: null,
        txtFile: null,
        total: 0,
        comCodigo: 0,
        semCodigo: 0,
        naoEncontrados,
        collection: options.collection ? options.collection.trim().toUpperCase() : null,
        filterFull: options.filterFull || "all",
        skus: options.skus || [],
        error: errMsg
      };
      console.log(`AGENT0_RESULT ${JSON.stringify(emptyResult)}`);
      return emptyResult;
    }
    console.log("📑 Gerando planilha Excel (.xlsx), CSV e TXT...");

    const uploadsDir = resolve(import.meta.dirname, "../../uploads");
    
    // Define nome da planilha com o nome da coleção ou padrão
    let filePrefix = "planilha_sankhya";
    if (options.collection) {
      // Limpa caracteres inválidos para nome de arquivo no Windows
      const cleanColName = options.collection.trim().toUpperCase().replace(/[^A-Z0-9_-]/gi, "_").replace(/_+/g, "_");
      const fullTag = options.filterFull && options.filterFull !== "all" ? `_${options.filterFull.toUpperCase()}` : "";
      filePrefix = `${cleanColName}${fullTag}`;
    }

    const defaultOutput = resolve(uploadsDir, `${filePrefix}_${Date.now()}.xlsx`);
    const outputPath = options.output || defaultOutput;
    const generatedFile = generateSpreadsheet(uniqueItems, outputPath);
    const companion = generateCompanionFiles(uniqueItems, generatedFile);

    // Validação pós-geração: reabre o .xlsx e audita cabeçalho e contagens
    let totalLinhas = 0;
    let comCodigo = 0;
    let semCodigo = 0;
    try {
      const wbVal = XLSX.readFile(generatedFile);
      const wsVal = wbVal.Sheets[wbVal.SheetNames[0]];
      const sheetData = XLSX.utils.sheet_to_json(wsVal, { header: 1 });
      if (!sheetData || sheetData.length < 2) {
        throw new Error("Planilha gerada está vazia ou sem linhas de dados.");
      }
      const headerRow = sheetData[0].map(h => String(h || "").trim());
      if (!headerRow.includes("Cód. Referência (SKU)") || !headerRow.includes("Código (Sankhya)")) {
        throw new Error("Cabeçalho inválido na planilha gerada.");
      }
      totalLinhas = sheetData.length - 1;
      for (let r = 1; r < sheetData.length; r++) {
        const row = sheetData[r] || [];
        const cod = String(row[1] || "").trim();
        if (/^\d{4,7}$/.test(cod)) {
          comCodigo++;
        } else {
          semCodigo++;
        }
      }
    } catch (valErr) {
      console.error(`❌ Falha na validação pós-geração da planilha: ${valErr.message}`);
      await client.close().catch(() => {});
      throw valErr;
    }

    console.log(`\n✅ Planilha gerada e validada:`);
    console.log(`   📂 Arquivo XLSX: ${generatedFile}`);
    if (companion.csvPath) console.log(`   📂 Arquivo CSV:  ${companion.csvPath}`);
    if (companion.txtPath) console.log(`   📂 Arquivo TXT:  ${companion.txtPath}`);
    if (companion.warnings.length > 0) {
      console.warn(`   ⚠️ Avisos na geração complementar: ${companion.warnings.join(' | ')}`);
    }
    console.log(`   📊 Total de linhas: ${totalLinhas} | Com Código Sankhya: ${comCodigo} | Sem código: ${semCodigo}`);

    await client.close();

    const isSuccess = comCodigo > 0 && semCodigo === 0 && naoEncontrados.length === 0;
    const errorMsg = !isSuccess
      ? `Inconsistência na busca do Agente 0: ${naoEncontrados.length > 0 ? `SKUs não encontrados (${naoEncontrados.join(', ')})` : `${semCodigo} item(ns) sem código Sankhya`}. O Agente 1 foi bloqueado até que o Agente 0 obtenha todos os códigos.`
      : undefined;

    if (!isSuccess) {
      console.error(`❌ Error: ${errorMsg}`);
    }

    const resultPayload = {
      success: isSuccess,
      file: generatedFile,
      csvFile: companion.csvPath,
      txtFile: companion.txtPath,
      baseName: companion.baseName,
      sizes: {
        xlsx: companion.xlsxSize,
        csv: companion.csvSize,
        txt: companion.txtSize
      },
      warnings: companion.warnings,
      collection: options.collection ? options.collection.trim().toUpperCase() : null,
      filterFull: options.filterFull || "all",
      skus: options.skus || [],
      total: totalLinhas,
      comCodigo,
      semCodigo,
      naoEncontrados,
      ...(errorMsg ? { error: errorMsg } : {})
    };

    console.log(`AGENT0_RESULT ${JSON.stringify(resultPayload)}`);
    return resultPayload;
  } catch (error) {
    console.error(`\n❌ Erro no Agente 0:`, error.message);
    await client.close().catch(() => {});
    throw error;
  }
}

// Execução direta via terminal
if (process.argv[1] && process.argv[1].endsWith("runner.mjs")) {
  const opts = parseArgs();
  runAgent0(opts).then((res) => {
    if (!res || !res.success || res.total === 0 || res.comCodigo === 0 || res.semCodigo > 0) {
      process.exit(1);
    }
  }).catch(() => process.exit(1));
}
