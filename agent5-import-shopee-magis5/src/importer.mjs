import { resolve } from "node:path";
import {
  MAGIS5_IMPORT_URL,
  SHOPEE_CHANNELS,
  DEFAULT_WAREHOUSE,
  SELECTORS,
  SCREENSHOTS_DIR,
  ACTION_TIMEOUT_MS,
} from "./config.mjs";

/**
 * Navega até a página de importação de anúncios.
 */
export async function navigateToImportPage(page) {
  console.log(`🌐 Acessando tela de importação: ${MAGIS5_IMPORT_URL}`);
  await page.goto(MAGIS5_IMPORT_URL, { waitUntil: "networkidle" });
  await page.waitForLoadState("domcontentloaded");
}

/**
 * Dispara o modal "Baixar anúncios para importação" para a conta Shopee selecionada.
 * Garante que a opção de preencher o SKU com o do marketplace esteja ATIVA.
 */
export async function syncChannelAds(page, channelKey = "filial") {
  const channelConfig = SHOPEE_CHANNELS[channelKey] || SHOPEE_CHANNELS.filial;
  console.log(`\n🔄 Iniciando sincronização da Shopee com a Magis5: ${channelConfig.name}...`);

  // Clica no botão "Baixar anúncios para importação"
  const syncBtn = page.locator(SELECTORS.syncModalBtn).first();
  await syncBtn.waitFor({ state: "visible", timeout: ACTION_TIMEOUT_MS });
  await syncBtn.click();

  // Aguarda modal abrir
  const modal = page.locator(SELECTORS.syncModal);
  await modal.waitFor({ state: "visible", timeout: ACTION_TIMEOUT_MS });

  // Seleciona canal
  console.log(`Selecionando canal: ${channelConfig.name} (${channelConfig.value})`);
  await page.selectOption(SELECTORS.syncChannelSelect, channelConfig.value);

  // Ativa preenchimento de SKU do marketplace (Sim = true)
  console.log("Configurando 'Preencher o campo SKU que está no marketplace' = Sim");
  await page.selectOption(SELECTORS.syncFillSkuSelect, "true");

  await page.waitForTimeout(500);

  // Clica no botão Sim para sincronizar
  console.log("Submetendo solicitação de sincronização...");
  const confirmBtn = page.locator(SELECTORS.syncConfirmBtn);
  await confirmBtn.click();

  // Aguarda resposta / fechamento do modal
  await page.waitForTimeout(3000);
  const screenshotPath = resolve(SCREENSHOTS_DIR, `sync_${channelKey}_${Date.now()}.png`);
  await page.screenshot({ path: screenshotPath });
  console.log(`✅ Sincronização disparada com sucesso! Screenshot salva: ${screenshotPath}`);
}

/**
 * Filtra a listagem de anúncios pelo canal selecionado.
 */
export async function filterChannelAds(page, channelKey = "filial") {
  const channelConfig = SHOPEE_CHANNELS[channelKey] || SHOPEE_CHANNELS.filial;
  console.log(`\n🔍 Filtrando listagem para o canal: ${channelConfig.name}...`);

  await page.evaluate((channelVal) => {
    // Configura o valor no select 'channels' do Magis5
    if (window.$ && $('#channels').length) {
      $('#channels').val([channelVal]);
      if (typeof $('#channels').selectpicker === 'function') {
        $('#channels').selectpicker('refresh');
      }
      $('#channels').trigger('change');
    }
  }, channelConfig.value);

  await page.waitForTimeout(500);

  // Clica em Buscar
  const searchBtn = page.locator(SELECTORS.searchBtn);
  await Promise.all([
    page.waitForNavigation({ waitUntil: "networkidle" }).catch(() => {}),
    searchBtn.click(),
  ]);

  await page.waitForTimeout(2000);

  // Coleta dados dos itens encontrados
  const report = await page.evaluate(() => {
    const text = document.body.innerText;
    const match = text.match(/Selecionar (\d+) registro\(s\)/);
    const totalCount = match ? parseInt(match[1], 10) : 0;

    const checkboxes = Array.from(document.querySelectorAll('input#cprod[type="checkbox"]'));
    const items = checkboxes.map((cb) => {
      const id = cb.value;
      const skuInput = document.querySelector(`#sku${id}`);
      const brandInput = document.querySelector(`#brand${id}`);
      const warehouseSelect = document.querySelector(`#wareHouseSelect${id}`);
      const parent = cb.closest('.card-body') || cb.parentElement?.parentElement;
      const titleEl = parent ? parent.querySelector('a, h6, span.font-weight-bold') : null;

      return {
        id,
        title: titleEl ? titleEl.innerText.trim() : '',
        sku: skuInput ? skuInput.value.trim() : '',
        brand: brandInput ? brandInput.value.trim() : '',
        warehouse: warehouseSelect ? warehouseSelect.value : '',
      };
    });

    return {
      totalCount,
      visibleCount: items.length,
      items,
    };
  });

  console.log(`📊 Total de anúncios disponíveis para importação: ${report.totalCount} (Visíveis na tela: ${report.visibleCount})`);
  return report;
}

/**
 * Sanitiza e preenche campos vazios obrigatórios (Depósito e SKU) nos cards visíveis.
 */
export async function sanitizeAndPrepareItems(page) {
  console.log("\n🛠️ Verificando e preenchendo campos obrigatórios dos itens...");

  const updateResult = await page.evaluate((defaultWarehouse) => {
    const checkboxes = Array.from(document.querySelectorAll('input#cprod[type="checkbox"]'));
    let fixedWarehouses = 0;
    let missingSkus = 0;

    checkboxes.forEach((cb) => {
      const id = cb.value;
      const skuInput = document.querySelector(`#sku${id}`);
      const warehouseSelect = document.querySelector(`#wareHouseSelect${id}`);

      // Validação de depósito
      if (warehouseSelect && !warehouseSelect.value) {
        warehouseSelect.value = defaultWarehouse;
        $(warehouseSelect).trigger('change');
        fixedWarehouses++;
      }

      // Validação de SKU
      if (!skuInput || !skuInput.value.trim()) {
        missingSkus++;
      }
    });

    return {
      total: checkboxes.length,
      fixedWarehouses,
      missingSkus,
    };
  }, DEFAULT_WAREHOUSE);

  console.log(`✔️ Itens processados: ${updateResult.total}`);
  if (updateResult.fixedWarehouses > 0) {
    console.log(`📦 Depósitos padrão aplicados: ${updateResult.fixedWarehouses}`);
  }
  if (updateResult.missingSkus > 0) {
    console.log(`⚠️ Atenção: ${updateResult.missingSkus} item(ns) estão sem SKU preenchido.`);
  }

  return updateResult;
}

/**
 * Seleciona todos os anúncios e clica em Importar.
 */
export async function executeImport(page, { dryRun = false } = {}) {
  console.log("\n🚀 Preparando envio da importação...");

  // Selecionar todos os itens
  const selectAll = page.locator('button.bs-select-all, a:has-text("Selecionar Todos")').first();
  if (await selectAll.isVisible()) {
    console.log("Clicando em 'Selecionar Todos'...");
    await selectAll.click();
    await page.waitForTimeout(500);
  } else {
    // Fallback: marca todos os checkboxes diretamente
    console.log("Marcando checkboxes diretamente...");
    await page.evaluate(() => {
      document.querySelectorAll('input#cprod[type="checkbox"]').forEach(cb => {
        cb.checked = true;
        $(cb).trigger('change');
      });
    });
  }

  // Dispara a abertura do modal de importação com resiliência
  console.log("Abrindo modal de confirmação de importação...");
  await page.evaluate(() => {
    if (window.$ && $('#alertModal').length) {
      $('#alertModal').modal('show');
    } else {
      const el = document.querySelector('#import');
      if (el) el.click();
    }
  });

  // Aguarda modal de alerta abrir
  const modal = page.locator(SELECTORS.importModal);
  await modal.waitFor({ state: "visible", timeout: ACTION_TIMEOUT_MS });

  if (dryRun) {
    console.log("\n🛡️ [DRY-RUN] Simulação ativa. O botão 'Sim' NÃO foi clicado para preservar os dados.");
    const dryPath = resolve(SCREENSHOTS_DIR, `dryrun_import_${Date.now()}.png`);
    await page.screenshot({ path: dryPath });
    console.log(`📸 Screenshot de auditoria salva: ${dryPath}`);

    // Fecha o modal
    const closeBtn = modal.locator('button:has-text("Não"), .close').first();
    await closeBtn.click().catch(() => {});
    return { success: true, dryRun: true };
  }

  // PRODUÇÃO: Confirma importação
  console.log("⚠️ CONFIRMANDO IMPORTAÇÃO EM PRODUÇÃO (Clicando em 'Sim')...");
  const confirmBtn = page.locator(SELECTORS.importConfirmBtn);
  await confirmBtn.click();

  // Aguarda tempo de processamento
  console.log("⏳ Aguardando conclusão do processamento da Magis5...");
  await page.waitForTimeout(6000);

  const donePath = resolve(SCREENSHOTS_DIR, `imported_success_${Date.now()}.png`);
  await page.screenshot({ path: donePath });
  console.log(`✅ Importação concluída! Screenshot salva: ${donePath}`);

  return { success: true, dryRun: false };
}

/**
 * Baixa e importa um anúncio específico pelo ID da Shopee.
 */
export async function importSingleAd(page, channelKey = "filial", channelId) {
  return importMultipleAds(page, channelKey, [channelId]);
}

/**
 * Baixa e importa múltiplos anúncios específicos por lista de IDs da Shopee.
 */
export async function importMultipleAds(page, channelKey = "filial", channelIds = []) {
  const channelConfig = SHOPEE_CHANNELS[channelKey] || SHOPEE_CHANNELS.filial;
  const list = Array.isArray(channelIds) ? channelIds : [channelIds];
  console.log(`\n🎯 Processando lote de ${list.length} anúncio(s) específico(s) da Shopee para ${channelConfig.name}...`);

  for (let i = 0; i < list.length; i++) {
    const channelId = String(list[i]).trim();
    if (!channelId) continue;
    console.log(`\n[${i + 1}/${list.length}] Solicitando download do anúncio ID: ${channelId}...`);

    try {
      const singleBtn = page.locator(SELECTORS.singleModalBtn).first();
      await singleBtn.waitFor({ state: "visible", timeout: ACTION_TIMEOUT_MS });
      await singleBtn.click();

      const modal = page.locator(SELECTORS.singleModal);
      await modal.waitFor({ state: "visible", timeout: ACTION_TIMEOUT_MS });

      await page.selectOption(SELECTORS.singleChannelSelect, channelConfig.value);
      await page.fill(SELECTORS.singleIdInput, String(channelId));

      await page.waitForTimeout(500);

      const confirmBtn = page.locator(SELECTORS.singleConfirmBtn);
      await confirmBtn.click();

      await page.waitForTimeout(3000);
      const screenshotPath = resolve(SCREENSHOTS_DIR, `single_${channelId}_${Date.now()}.png`);
      await page.screenshot({ path: screenshotPath }).catch(() => {});
      console.log(`✅ Solicitação de download do anúncio ${channelId} enviada! Screenshot: ${screenshotPath}`);
    } catch (err) {
      console.error(`⚠️ Erro ao solicitar download do ID ${channelId}:`, err.message);
    }
  }

  // Efetivação na fila da Magis5
  console.log(`\n🔍 Verificando fila de importação para efetivar o(s) anúncio(s) solicitado(s)...`);
  await page.goto(MAGIS5_IMPORT_URL, { waitUntil: "networkidle" });
  await page.waitForTimeout(3000);
  const report = await filterChannelAds(page, channelKey);

  if (report.totalCount > 0 || report.visibleCount > 0) {
    await sanitizeAndPrepareItems(page);
    await executeImport(page, { dryRun: false });
    console.log(`🎉 Anúncios baixados e importados com sucesso para o catálogo Magis5!`);
  } else {
    console.log(`ℹ️ Anúncios enfileirados para sincronização na Magis5.`);
  }
}
