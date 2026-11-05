import { chromium } from "playwright";
import { getAuthenticatedContext } from "./auth.mjs";
import {
  navigateToImportPage,
  syncChannelAds,
  filterChannelAds,
  selectTargetAdGroups,
  resolveBatchStockDecisions,
  applyStockTypeAndVerify,
  executeImport,
  importMultipleAds,
} from "./importer.mjs";
import { findShopeeAdId, getLastAgent3Sku } from "./shopee_resolver.mjs";
import { HEADLESS, SHOPEE_CHANNELS } from "./config.mjs";

function parseArgs() {
  const args = process.argv.slice(2);
  const options = {
    channel: "filial",
    sync: false,
    import: false,
    all: false,
    dryRun: false,
    headed: !HEADLESS,
    single: null,
    ids: null,
    sku: null,
    lastAgent3: false,
    stockTypes: {},
    forceAsk: false,
    skipDownload: false,
  };

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--channel" && args[i + 1]) {
      options.channel = args[++i].toLowerCase();
    } else if (arg === "--sync") {
      options.sync = true;
    } else if (arg === "--import") {
      options.import = true;
    } else if (arg === "--all") {
      options.all = true;
    } else if (arg === "--dry-run") {
      options.dryRun = true;
    } else if (arg === "--headed") {
      options.headed = true;
    } else if (arg === "--headless") {
      options.headed = false;
    } else if (arg === "--single" && args[i + 1]) {
      options.single = args[++i].trim();
    } else if (arg === "--ids" && args[i + 1]) {
      options.ids = args[++i].trim();
    } else if (arg === "--sku" && args[i + 1]) {
      options.sku = args[++i].trim();
    } else if (arg === "--last-agent3" || arg === "--last" || arg === "--latest") {
      options.lastAgent3 = true;
    } else if (arg === "--stock-types" && args[i + 1]) {
      try {
        options.stockTypes = JSON.parse(args[++i]);
      } catch {
        options.stockTypes = {};
      }
    } else if (arg === "--force-ask") {
      options.forceAsk = true;
    } else if (arg === "--skip-download") {
      options.skipDownload = true;
    }
  }

  // Se nenhuma ação for especificada, e não for single/ids/sku/lastAgent3, faz o filtro e importação
  if (
    !options.sync &&
    !options.import &&
    !options.all &&
    !options.single &&
    !options.ids &&
    !options.sku &&
    !options.lastAgent3
  ) {
    options.import = true;
  }

  return options;
}

async function main() {
  const opts = parseArgs();

  console.log("=================================================");
  console.log("🤖 AGENTE 5 — IMPORTADOR SHOPEE PARA MAGIS5");
  console.log("=================================================");
  console.log(`📌 Canal Selecionado: ${SHOPEE_CHANNELS[opts.channel]?.name || opts.channel}`);
  console.log(`🖥️  Modo: ${opts.headed ? "Visível (Headed)" : "Headless"}`);
  console.log(`🛡️  Dry-Run: ${opts.dryRun ? "ATIVADO (Modo seguro)" : "DESATIVADO (Produção)"}`);

  let targetAdIds = [];
  if (opts.ids) {
    targetAdIds = opts.ids.split(/[\s,;\n\r]+/).map((s) => s.trim()).filter(Boolean);
  } else if (opts.single) {
    targetAdIds = opts.single.split(/[\s,;\n\r]+/).map((s) => s.trim()).filter(Boolean);
  }

  let resolvedTargetSku = opts.sku ? opts.sku.toUpperCase() : null;

  if (targetAdIds.length === 0 && (opts.sku || opts.lastAgent3)) {
    let targetSku = opts.sku;
    if (!targetSku && opts.lastAgent3) {
      console.log("🔍 Identificando o último SKU cadastrado pelo Agente 3...");
      targetSku = getLastAgent3Sku();
      if (!targetSku) {
        throw new Error("Nenhum SKU recente publicado pelo Agente 3 foi encontrado no histórico.");
      }
      console.log(`🎯 Último produto do Agente 3 localizado: SKU ${targetSku}`);
    }
    resolvedTargetSku = String(targetSku).trim().toUpperCase();

    console.log(`🌐 Buscando ID do anúncio na Shopee para o SKU: ${resolvedTargetSku}...`);
    const resolveResult = await findShopeeAdId(resolvedTargetSku, { headed: opts.headed });

    if (resolveResult.success && resolveResult.adId) {
      targetAdIds = [resolveResult.adId];
      console.log(`\n🎉 ID do anúncio obtido com sucesso: ${resolveResult.adId} (Origem: ${resolveResult.source})`);
    } else {
      throw new Error(resolveResult.error || `Não foi possível obter o ID do anúncio para o SKU ${resolvedTargetSku}`);
    }
  }

  console.log("-------------------------------------------------");

  const browser = await chromium.launch({
    headless: !opts.headed,
    args: ["--no-sandbox", "--disable-setuid-sandbox"],
  });

  try {
    const { page } = await getAuthenticatedContext(browser);
    await navigateToImportPage(page);

    // 1. Caso de importação de anúncio(s) específico(s) (por ID direto, lista de IDs ou descoberto via SKU)
    if (targetAdIds.length > 0) {
      console.log(`🎯 Iniciando fluxo de importação para ${targetAdIds.length} anúncio(s): ${targetAdIds.join(", ")}`);
      const res = await importMultipleAds(page, opts.channel, targetAdIds, {
        stockTypesMap: opts.stockTypes,
        forceAsk: opts.forceAsk,
        dryRun: opts.dryRun,
        explicitSku: resolvedTargetSku,
        skipDownload: opts.skipDownload,
      });

      if (res.status === "waiting_user") {
        console.log("⏳ Aguardando definição do operador (Revenda vs. Fabricação) na Sala dos Agentes...");
        process.exitCode = 4;
        return;
      }

      console.log(`SONIC_RESULT ${JSON.stringify({ success: true, confirmedAds: res.confirmedAds || [], dryRun: opts.dryRun })}`);
      console.log("\n🎉 Processo de importação específica concluído com sucesso!");
      return;
    }

    // 2. Sincronização prévia (se solicitado ou flag --all)
    if (opts.sync || opts.all) {
      await syncChannelAds(page, opts.channel);
      if (!opts.import && !opts.all) {
        console.log("\n🎉 Sincronização concluída com êxito!");
        return;
      }
      console.log("⏳ Aguardando 10 segundos para a Magis5 registrar a sincronização...");
      await page.waitForTimeout(10000);
      await navigateToImportPage(page);
    }

    // 3. Efetivação da Importação em lote
    if (opts.import || opts.all) {
      const report = await filterChannelAds(page, opts.channel);
      const targetGroups = selectTargetAdGroups(report, {
        targetSkus: resolvedTargetSku ? [resolvedTargetSku] : [],
      });

      if (targetGroups.length === 0) {
        console.log("\nℹ️ Nenhum anúncio pendente com SKU preenchido foi encontrado para importação neste canal.");
        console.log("💡 Dica: Execute com '--sync' para buscar novos anúncios da Shopee primeiro:");
        console.log(`   node src/runner.mjs --channel ${opts.channel} --sync`);
        return;
      }

      const decisionState = resolveBatchStockDecisions(targetGroups, {
        stockTypesMap: opts.stockTypes,
        forceAsk: opts.forceAsk,
      });

      if (!decisionState.allResolved) {
        const payload = {
          channel: opts.channel,
          targetAdIds: targetGroups.map((g) => g.shopeeAdId).filter(Boolean),
          explicitSku: resolvedTargetSku || null,
          dryRun: Boolean(opts.dryRun),
          items: decisionState.pendingGroups,
        };
        console.log(`SONIC_NEED_STOCK_TYPE ${JSON.stringify(payload)}`);
        console.log("⏳ Aguardando definição do operador (Revenda vs. Fabricação) na Sala dos Agentes...");
        process.exitCode = 4;
        return;
      }

      const { confirmedAds, verifiedCardIds } = await applyStockTypeAndVerify(
        page,
        targetGroups,
        decisionState.resolved
      );
      await executeImport(page, { dryRun: opts.dryRun, verifiedCardIds });
      console.log(`SONIC_RESULT ${JSON.stringify({ success: true, confirmedAds, dryRun: opts.dryRun })}`);
    }

    console.log("\n🎉 Processo concluído com êxito!");
  } catch (error) {
    console.error("\n❌ Erro durante a execução do Agente 5:", error);
    process.exitCode = 1;
  } finally {
    await browser.close();
  }
}

main();
