import { resolve, join } from "node:path";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import {
  MAGIS5_IMPORT_URL,
  SHOPEE_CHANNELS,
  STOCK_TYPE_CONFIG,
  FORBIDDEN_WAREHOUSE_MATCHES,
  SELECTORS,
  SCREENSHOTS_DIR,
  PRODUTOS_DIR,
  ACTION_TIMEOUT_MS,
} from "./config.mjs";

/**
 * Normaliza texto para comparação insensível a maiúsculas/minúsculas e acentos.
 */
export function normalizeText(str) {
  return String(str || "")
    .trim()
    .toUpperCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

/**
 * Carrega índice dos produtos de agent2-enricher/produtos/*.json
 * para vincular cards do Magis5 (por SKU pai, cod_sankhya de variação ou shopee_product_id).
 */
export function loadProductsIndex() {
  const bySku = new Map();
  const byShopeeId = new Map();
  const bySankhyaCode = new Map();
  const byTitle = new Map();

  if (!existsSync(PRODUTOS_DIR)) {
    return { bySku, byShopeeId, bySankhyaCode, byTitle };
  }

  const files = readdirSync(PRODUTOS_DIR).filter((f) => f.endsWith(".json"));
  for (const file of files) {
    const fullPath = join(PRODUTOS_DIR, file);
    try {
      const data = JSON.parse(readFileSync(fullPath, "utf-8"));
      const sku = String(data.sku || file.replace(/\.json$/i, "")).trim().toUpperCase();
      if (!sku) continue;

      const entry = { sku, filePath: fullPath, data };
      bySku.set(sku, entry);

      if (data.shopee_product_id) {
        byShopeeId.set(String(data.shopee_product_id).trim(), entry);
      }
      if (data.cod_sankhya) {
        bySankhyaCode.set(String(data.cod_sankhya).trim().toUpperCase(), entry);
      }
      if (Array.isArray(data.variacoes)) {
        for (const v of data.variacoes) {
          const code = String(v.cod_sankhya || v.sku_sankhya || v.sku || "").trim().toUpperCase();
          if (code) bySankhyaCode.set(code, entry);
        }
      }
      if (data.titulo_shopee) {
        byTitle.set(normalizeText(data.titulo_shopee), entry);
      }
    } catch {
      // Ignora arquivo JSON malformado
    }
  }

  return { bySku, byShopeeId, bySankhyaCode, byTitle };
}

/**
 * Persiste tipo_estoque e valores confirmados no JSON do produto em agent2-enricher/produtos/<sku>.json
 */
export function saveProductStockDecision(sku, tipoEstoque, extra = {}, index = null) {
  const cleanSku = String(sku || "").trim().toUpperCase();
  if (!cleanSku) return false;

  const idx = index || loadProductsIndex();
  const existing = idx.bySku.get(cleanSku) || idx.bySankhyaCode.get(cleanSku);
  const targetPath = existing ? existing.filePath : join(PRODUTOS_DIR, `${cleanSku}.json`);

  if (!existsSync(targetPath)) {
    return false;
  }

  try {
    const data = JSON.parse(readFileSync(targetPath, "utf-8"));
    data.tipo_estoque = tipoEstoque;
    if (extra.deposito_magis5) data.deposito_magis5 = extra.deposito_magis5;
    if (extra.vendido_forma_diversa !== undefined) data.vendido_forma_diversa = extra.vendido_forma_diversa;
    if (extra.shopeeAdId && !data.shopee_product_id) data.shopee_product_id = extra.shopeeAdId;
    data.sonic_updated_at = new Date().toISOString();
    writeFileSync(targetPath, JSON.stringify(data, null, 2), "utf-8");
    return true;
  } catch (err) {
    console.warn(`⚠️ Não foi possível atualizar ${targetPath}: ${err.message}`);
    return false;
  }
}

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

  const syncBtn = page.locator(SELECTORS.syncModalBtn).first();
  await syncBtn.waitFor({ state: "visible", timeout: ACTION_TIMEOUT_MS });
  await syncBtn.click();

  const modal = page.locator(SELECTORS.syncModal);
  await modal.waitFor({ state: "visible", timeout: ACTION_TIMEOUT_MS });

  console.log(`Selecionando canal: ${channelConfig.name} (${channelConfig.value})`);
  await page.selectOption(SELECTORS.syncChannelSelect, channelConfig.value);

  console.log("Configurando 'Preencher o campo SKU que está no marketplace' = Sim");
  await page.selectOption(SELECTORS.syncFillSkuSelect, "true");

  await page.waitForTimeout(500);

  console.log("Submetendo solicitação de sincronização...");
  const confirmBtn = page.locator(SELECTORS.syncConfirmBtn);
  await confirmBtn.click();

  await page.waitForTimeout(3000);
  const screenshotPath = resolve(SCREENSHOTS_DIR, `sync_${channelKey}_${Date.now()}.png`);
  await page.screenshot({ path: screenshotPath });
  console.log(`✅ Sincronização disparada com sucesso! Screenshot salva: ${screenshotPath}`);
}

/**
 * Filtra a listagem de anúncios pelo canal selecionado e coleta todos os cards e seletores reais.
 */
export async function filterChannelAds(
  page,
  channelKey = "filial",
  { explicitSku = null, targetAdIds = [] } = {}
) {
  const channelConfig = SHOPEE_CHANNELS[channelKey] || SHOPEE_CHANNELS.filial;
  const singleChannelId =
    Array.isArray(targetAdIds) && targetAdIds.length === 1 ? String(targetAdIds[0]).trim() : "";

  console.log(
    `\n🔍 Filtrando listagem para o canal: ${channelConfig.name}${
      singleChannelId ? ` (ID do canal de venda: ${singleChannelId})` : ""
    }...`
  );

  await page.evaluate(
    ({ channelVal, filterAdId }) => {
      if (window.$ && $("#channels").length) {
        $("#channels").val([channelVal]);
        if (typeof $("#channels").selectpicker === "function") {
          $("#channels").selectpicker("refresh");
        }
        $("#channels").trigger("change");
      }
      const filterIdInput = document.querySelector('input#channelId:not(#m_modal_2 input#channelId)');
      if (filterIdInput) {
        filterIdInput.value = filterAdId || "";
        filterIdInput.dispatchEvent(new Event("input", { bubbles: true }));
        filterIdInput.dispatchEvent(new Event("change", { bubbles: true }));
      }
    },
    { channelVal: channelConfig.value, filterAdId: singleChannelId }
  );

  await page.waitForTimeout(500);

  const searchBtn = page.locator(SELECTORS.searchBtn);
  await Promise.all([
    page.waitForNavigation({ waitUntil: "networkidle" }).catch(() => {}),
    searchBtn.click(),
  ]);

  await page.waitForTimeout(2000);

  const report = await page.evaluate(() => {
    const text = document.body.innerText;
    const match = text.match(/Selecionar (\d+) registro\(s\)/);
    const totalCount = match ? parseInt(match[1], 10) : 0;

    const checkboxes = Array.from(document.querySelectorAll('input#cprod[type="checkbox"]'));
    const items = checkboxes.map((cb) => {
      const id = cb.value;
      const card = document.getElementById(`product${id}`) || cb.closest(".card") || cb.parentElement?.parentElement;
      const titleEl = card ? card.querySelector("span.font-size-h5, a, h6, span.font-weight-bold") : null;
      const shopeeLink = card ? card.querySelector('a[href*="shopee.com.br/product/"]') : null;
      const copyBtn = card ? card.querySelector('button[onclick*="copyTextToClipBoard"]') : null;
      let shopeeAdId = shopeeLink ? shopeeLink.innerText.trim() : "";
      if (!shopeeAdId && copyBtn) {
        const m = copyBtn.getAttribute("onclick")?.match(/copyTextToClipBoard\(['"]([^'"]+)['"]\)/);
        if (m) shopeeAdId = m[1];
      }
      const statusLabel = card ? card.querySelector("span.label") : null;
      const varSpan = card ? Array.from(card.querySelectorAll("span")).find((s) => s.innerText.includes("Variacao:")) : null;

      const skuInput = document.getElementById(`sku${id}`);
      const eanInput = document.getElementById(`ean${id}`);
      const kitInput = document.getElementById(`kitQuantity${id}`);
      const brandInput = document.getElementById(`brand${id}`);
      const diversaSelect = document.getElementById(`isProductOnChannelLocked${id}`);
      const warehouseSelect = document.getElementById(`wareHouseSelect${id}`);

      return {
        id,
        shopeeAdId,
        status: statusLabel ? statusLabel.innerText.trim() : "",
        title: titleEl ? titleEl.innerText.trim() : "",
        variacao: varSpan ? varSpan.innerText.replace(/\s+/g, " ").trim() : "",
        sku: skuInput ? skuInput.value.trim() : "",
        ean: eanInput ? eanInput.value.trim() : "",
        kitQuantity: kitInput ? kitInput.value.trim() : "",
        brand: brandInput ? brandInput.value.trim() : "",
        vendidoDiversaValue: diversaSelect ? diversaSelect.value : "",
        vendidoDiversaText:
          diversaSelect && diversaSelect.selectedOptions[0]
            ? diversaSelect.selectedOptions[0].text.trim()
            : "",
        warehouse: warehouseSelect ? warehouseSelect.value : "",
        warehouseText:
          warehouseSelect && warehouseSelect.selectedOptions[0]
            ? warehouseSelect.selectedOptions[0].text.trim()
            : "",
      };
    });

    return {
      totalCount,
      visibleCount: items.length,
      items,
    };
  });

  // Agrupa os cards por anúncio (Shopee Ad ID ou SKU Pai) e enriquece com dados de produtos/<sku>.json
  const index = loadProductsIndex();
  const groupsMap = new Map();

  for (const item of report.items) {
    const groupId = item.shopeeAdId || item.sku || item.id;
    if (!groupsMap.has(groupId)) {
      groupsMap.set(groupId, {
        groupId,
        shopeeAdId: item.shopeeAdId || "",
        title: item.title || "",
        status: item.status || "",
        cards: [],
        cardIds: [],
      });
    }
    const g = groupsMap.get(groupId);
    g.cards.push(item);
    g.cardIds.push(item.id);
    if (!g.title && item.title) g.title = item.title;
  }

  const adGroups = [];
  for (const g of groupsMap.values()) {
    let matchedEntry = null;
    if (g.shopeeAdId && index.byShopeeId.has(g.shopeeAdId)) {
      matchedEntry = index.byShopeeId.get(g.shopeeAdId);
    }
    if (!matchedEntry) {
      for (const c of g.cards) {
        const cSku = String(c.sku || "").trim().toUpperCase();
        if (!cSku) continue;
        if (index.bySku.has(cSku)) {
          matchedEntry = index.bySku.get(cSku);
          break;
        }
        if (index.bySankhyaCode.has(cSku)) {
          matchedEntry = index.bySankhyaCode.get(cSku);
          break;
        }
      }
    }
    if (!matchedEntry && g.title) {
      const normTitle = normalizeText(g.title);
      if (index.byTitle.has(normTitle)) {
        matchedEntry = index.byTitle.get(normTitle);
      }
    }
    if (!matchedEntry && explicitSku) {
      const cleanExp = String(explicitSku).trim().toUpperCase();
      if (index.bySku.has(cleanExp)) {
        matchedEntry = index.bySku.get(cleanExp);
      }
    }

    const firstNonEmptyCardSku = g.cards.map((c) => c.sku).find(Boolean) || "";
    const resolvedSku =
      matchedEntry?.sku ||
      (explicitSku && g.cards.length > 0 ? String(explicitSku).trim().toUpperCase() : "") ||
      firstNonEmptyCardSku ||
      (g.shopeeAdId ? `SHOPEE_${g.shopeeAdId}` : `ITEM_${g.groupId}`);

    const savedTipoRaw = matchedEntry?.data?.tipo_estoque
      ? normalizeText(matchedEntry.data.tipo_estoque).toLowerCase()
      : null;
    const savedTipoEstoque =
      savedTipoRaw === "fabricacao" || savedTipoRaw === "revenda" ? savedTipoRaw : null;

    adGroups.push({
      ...g,
      sku: resolvedSku,
      cardSkus: g.cards.map((c) => c.sku).filter(Boolean),
      hasValidSku: g.cards.some((c) => Boolean(c.sku && c.sku.trim())),
      savedTipoEstoque,
      productTitle: matchedEntry?.data?.titulo_shopee || g.title || resolvedSku,
    });
  }

  report.adGroups = adGroups;
  console.log(`📊 Total de anúncios na tela: ${report.totalCount} cards (${adGroups.length} anúncio(s) agrupado(s))`);
  return report;
}

/**
 * Seleciona os anúncios-alvo para importação (filtrando por Shopee Ad IDs, SKU ou fila válida).
 */
export function selectTargetAdGroups(report, { targetAdIds = [], targetSkus = [] } = {}) {
  const allGroups = report.adGroups || [];
  const cleanIds = new Set(targetAdIds.map((id) => String(id).trim()).filter(Boolean));
  const cleanSkus = new Set(targetSkus.map((s) => String(s).trim().toUpperCase()).filter(Boolean));

  if (cleanIds.size > 0 || cleanSkus.size > 0) {
    return allGroups.filter((g) => {
      if (g.shopeeAdId && cleanIds.has(g.shopeeAdId)) return true;
      if (cleanSkus.has(String(g.sku).toUpperCase())) return true;
      if (g.cardSkus.some((cs) => cleanSkus.has(String(cs).toUpperCase()))) return true;
      return false;
    });
  }

  // Modo fila geral: seleciona apenas anúncios que possuem SKU preenchido nos cards
  return allGroups.filter((g) => g.hasValidSku);
}

/**
 * Resolve o tipo_estoque ("revenda" | "fabricacao") de cada anúncio do lote,
 * combinando decisões enviadas pelo operador e decisões já salvas em produtos/<sku>.json.
 */
export function resolveBatchStockDecisions(adGroups, { stockTypesMap = {}, forceAsk = false } = {}) {
  const resolved = new Map();
  const pendingGroups = [];

  // Normaliza chaves do mapa recebido
  const normalizedMap = {};
  for (const [k, v] of Object.entries(stockTypesMap || {})) {
    const normVal = normalizeText(v).toLowerCase();
    if (normVal === "fabricacao" || normVal === "revenda") {
      normalizedMap[String(k).trim().toUpperCase()] = normVal;
    }
  }

  for (const group of adGroups) {
    const skuKey = String(group.sku || "").trim().toUpperCase();
    const idKey = String(group.shopeeAdId || "").trim().toUpperCase();
    const cardSkuHit = (group.cardSkus || [])
      .map((s) => String(s).trim().toUpperCase())
      .find((s) => normalizedMap[s]);

    const explicitChoice =
      normalizedMap[skuKey] ||
      (idKey ? normalizedMap[idKey] : null) ||
      (cardSkuHit ? normalizedMap[cardSkuHit] : null) ||
      normalizedMap["*"] ||
      normalizedMap["ALL"] ||
      null;

    if (explicitChoice) {
      resolved.set(group.groupId, {
        tipo_estoque: explicitChoice,
        source: "operator",
      });
      continue;
    }

    if (!forceAsk && group.savedTipoEstoque) {
      console.log(
        `♻️ [CACHE] Reaproveitando tipo_estoque="${group.savedTipoEstoque}" já salvo em produtos/${group.sku}.json`
      );
      resolved.set(group.groupId, {
        tipo_estoque: group.savedTipoEstoque,
        source: "saved_json",
      });
      continue;
    }

    pendingGroups.push({
      sku: group.sku,
      shopeeAdId: group.shopeeAdId,
      title: group.productTitle || group.title || group.sku,
      variationsCount: group.cardIds.length,
      cardSkus: group.cardSkus,
      savedTipoEstoque: group.savedTipoEstoque || null,
    });
  }

  return {
    allResolved: pendingGroups.length === 0,
    resolved,
    pendingGroups,
  };
}

/**
 * Aplica "Depósito" e "Vendido de forma diversa" no Magis5 conforme a decisão do usuário
 * ("revenda" ou "fabricacao"), faz releitura de verificação no DOM e salva nos JSONs.
 *
 * Regras estritas:
 * - Seleção pelo texto visível da opção (case/accent-insensitive), NUNCA por índice fixo.
 * - FABRICAÇÃO -> Vendido de forma diversa = "Sim" e Depósito = "sankhya - FABRICACAO".
 * - REVENDA    -> Depósito = "sankhya - ESTOQUE REVENDA" e Vendido de forma diversa = "Não"
 *                 (se estiver diferente de "Não" na tela, corrige para "Não" e registra aviso no log).
 * - Se o anúncio tiver variações (múltiplos cards), aplica a mesma escolha em todas as variações.
 * - NUNCA altera SKU, EAN, Qtde. Kit ou Marca, e NUNCA seleciona "sankhya - OUTLET".
 * - Faz releitura do DOM antes de importar. Se falhar ou ficar em "Selecione...", aborta com erro claro.
 */
export async function applyStockTypeAndVerify(page, targetAdGroups, resolvedDecisionsMap) {
  console.log("\n🛠️ Aplicando 'Depósito' e 'Vendido de forma diversa' no Magis5 com verificação de releitura...");

  const index = loadProductsIndex();
  const confirmedAds = [];
  const verifiedCardIds = [];

  for (const group of targetAdGroups) {
    const decisionObj = resolvedDecisionsMap.get(group.groupId);
    const tipoEstoque = decisionObj?.tipo_estoque;
    const cfg = tipoEstoque ? STOCK_TYPE_CONFIG[tipoEstoque] : null;

    if (!cfg) {
      throw new Error(
        `Bloqueio de segurança: O anúncio SKU "${group.sku}" (ID Shopee: ${group.shopeeAdId || "N/A"}) não possui definição de tipo_estoque ("revenda" ou "fabricacao"). Nenhum anúncio pode ser importado sem resposta.`
      );
    }

    // Verifica se todos os cards do anúncio possuem SKU preenchido
    for (const card of group.cards) {
      if (!card.sku || !card.sku.trim()) {
        throw new Error(
          `Bloqueio de importação: O card #product${card.id} do anúncio "${group.sku}" está com o campo SKU vazio na tela do Magis5.`
        );
      }
    }

    // Screenshot ANTES do preenchimento do primeiro card do anúncio
    const firstCardLoc = page.locator(`#product${group.cardIds[0]}`).first();
    const beforeShotPath = resolve(SCREENSHOTS_DIR, `before_${group.sku}_${cfg.tipo_estoque}_${Date.now()}.png`);
    try {
      await firstCardLoc.scrollIntoViewIfNeeded({ timeout: 5000 }).catch(() => {});
    } catch {}
    await page.screenshot({ path: beforeShotPath }).catch(() => {});

    let lastVerifiedWarehouseText = "";
    let lastVerifiedDiversaText = "";

    for (const cardId of group.cardIds) {
      const cardResult = await page.evaluate(
        ({ id, expectedWarehouseMatch, expectedDiversaLabel, forbiddenMatches, tipo }) => {
          const norm = (s) =>
            String(s || "")
              .trim()
              .toUpperCase()
              .normalize("NFD")
              .replace(/[\u0300-\u036f]/g, "");

          const skuEl = document.getElementById(`sku${id}`);
          const eanEl = document.getElementById(`ean${id}`);
          const kitEl = document.getElementById(`kitQuantity${id}`);
          const brandEl = document.getElementById(`brand${id}`);
          const diversaSelect = document.getElementById(`isProductOnChannelLocked${id}`);
          const warehouseSelect = document.getElementById(`wareHouseSelect${id}`);

          if (!warehouseSelect) {
            return {
              ok: false,
              error: `Select de Depósito (#wareHouseSelect${id}) não encontrado no DOM para o item ${id}.`,
            };
          }
          if (!diversaSelect) {
            return {
              ok: false,
              error: `Select 'Vendido de forma diversa' (#isProductOnChannelLocked${id}) não encontrado no DOM para o item ${id}.`,
            };
          }

          // Snapshot dos campos que NÃO podem ser alterados
          const immutableBefore = {
            sku: skuEl ? skuEl.value : null,
            ean: eanEl ? eanEl.value : null,
            kit: kitEl ? kitEl.value : null,
            brand: brandEl ? brandEl.value : null,
          };

          const warehouseOptions = Array.from(warehouseSelect.options).map((o) => ({
            value: o.value,
            text: o.text.trim(),
            normText: norm(o.text),
          }));

          const diversaOptions = Array.from(diversaSelect.options).map((o) => ({
            value: o.value,
            text: o.text.trim(),
            normText: norm(o.text),
          }));

          // Busca opção de Depósito pelo texto visível (proibindo OUTLET e "Selecione...")
          const targetWarehouseOpt = warehouseOptions.find((o) => {
            if (!o.value || o.normText.includes("SELECIONE")) return false;
            if (forbiddenMatches.some((f) => o.normText.includes(norm(f)))) return false;
            return o.normText.includes(norm(expectedWarehouseMatch));
          });

          if (!targetWarehouseOpt) {
            return {
              ok: false,
              error: `Opção de depósito contendo "${expectedWarehouseMatch}" não encontrada em #wareHouseSelect${id}. Opções disponíveis na tela: [${warehouseOptions
                .map((o) => `"${o.text}" (value="${o.value}")`)
                .join(", ")}]`,
            };
          }

          // Verifica estado anterior de "Vendido de forma diversa"
          const prevDiversaOpt = diversaSelect.selectedOptions[0];
          const prevDiversaText = prevDiversaOpt ? prevDiversaOpt.text.trim() : "";
          const prevDiversaNorm = norm(prevDiversaText);
          let warningLog = null;

          if (tipo === "revenda" && prevDiversaNorm !== norm("Não") && prevDiversaNorm !== "NAO") {
            warningLog = `Card #${id} (SKU ${immutableBefore.sku}) de REVENDA estava com "Vendido de forma diversa" = "${prevDiversaText || diversaSelect.value}". Corrigindo obrigatoriamente para "Não".`;
          }

          const targetDiversaOpt = diversaOptions.find(
            (o) => o.normText === norm(expectedDiversaLabel)
          );

          if (!targetDiversaOpt) {
            return {
              ok: false,
              error: `Opção "${expectedDiversaLabel}" não encontrada em #isProductOnChannelLocked${id}. Opções disponíveis na tela: [${diversaOptions
                .map((o) => `"${o.text}" (value="${o.value}")`)
                .join(", ")}]`,
            };
          }

          // Aplica valores nos selects e dispara onchange -> updateExtraFields(id)
          warehouseSelect.value = targetWarehouseOpt.value;
          diversaSelect.value = targetDiversaOpt.value;

          if (window.$) {
            window.$(warehouseSelect).trigger("change");
            window.$(diversaSelect).trigger("change");
          } else {
            warehouseSelect.dispatchEvent(new Event("change", { bubbles: true }));
            diversaSelect.dispatchEvent(new Event("change", { bubbles: true }));
          }

          if (typeof window.updateExtraFields === "function") {
            window.updateExtraFields(id);
          }

          return {
            ok: true,
            warningLog,
            immutableBefore,
            appliedWarehouseValue: targetWarehouseOpt.value,
            appliedWarehouseText: targetWarehouseOpt.text,
            appliedDiversaValue: targetDiversaOpt.value,
            appliedDiversaText: targetDiversaOpt.text,
          };
        },
        {
          id: cardId,
          expectedWarehouseMatch: cfg.warehouseTextMatch,
          expectedDiversaLabel: cfg.vendidoDiversaLabel,
          forbiddenMatches: FORBIDDEN_WAREHOUSE_MATCHES,
          tipo: cfg.tipo_estoque,
        }
      );

      if (!cardResult.ok) {
        throw new Error(`❌ [ERRO DE PREENCHIMENTO MAGIS5] SKU ${group.sku}: ${cardResult.error}`);
      }

      if (cardResult.warningLog) {
        console.warn(`⚠️ [AVISO REVENDA] ${cardResult.warningLog}`);
      }

      // Aguarda propagação do AJAX updateExtraFields(id) e faz RELEITURA DE VERIFICAÇÃO no DOM
      await page.waitForTimeout(350);

      const readback = await page.evaluate(
        ({ id, expectedWarehouseMatch, expectedDiversaLabel, forbiddenMatches, immutableBefore }) => {
          const norm = (s) =>
            String(s || "")
              .trim()
              .toUpperCase()
              .normalize("NFD")
              .replace(/[\u0300-\u036f]/g, "");

          const skuEl = document.getElementById(`sku${id}`);
          const eanEl = document.getElementById(`ean${id}`);
          const kitEl = document.getElementById(`kitQuantity${id}`);
          const brandEl = document.getElementById(`brand${id}`);
          const diversaSelect = document.getElementById(`isProductOnChannelLocked${id}`);
          const warehouseSelect = document.getElementById(`wareHouseSelect${id}`);

          const whOpt = warehouseSelect?.selectedOptions?.[0];
          const whText = whOpt ? whOpt.text.trim() : "";
          const whVal = warehouseSelect ? warehouseSelect.value : "";

          const divOpt = diversaSelect?.selectedOptions?.[0];
          const divText = divOpt ? divOpt.text.trim() : "";
          const divVal = diversaSelect ? diversaSelect.value : "";

          const allWhOptions = warehouseSelect
            ? Array.from(warehouseSelect.options).map((o) => o.text.trim())
            : [];

          // 1. Verifica se Depósito ficou vazio ou em "Selecione..." ou em OUTLET ou divergente
          if (!whVal || !whText || norm(whText).includes("SELECIONE")) {
            return {
              ok: false,
              error: `Releitura falhou no card #${id}: Depósito permaneceu em "${whText || "vazio"}". Opções disponíveis: [${allWhOptions.join(", ")}]`,
            };
          }
          if (forbiddenMatches.some((f) => norm(whText).includes(norm(f)))) {
            return {
              ok: false,
              error: `Releitura falhou no card #${id}: Depósito proibido selecionado ("${whText}").`,
            };
          }
          if (!norm(whText).includes(norm(expectedWarehouseMatch))) {
            return {
              ok: false,
              error: `Releitura falhou no card #${id}: Depósito lido "${whText}" não corresponde ao esperado ("${expectedWarehouseMatch}"). Opções disponíveis: [${allWhOptions.join(", ")}]`,
            };
          }

          // 2. Verifica se "Vendido de forma diversa" bate com o esperado
          if (norm(divText) !== norm(expectedDiversaLabel)) {
            return {
              ok: false,
              error: `Releitura falhou no card #${id}: "Vendido de forma diversa" lido "${divText}" (value="${divVal}") difere do esperado "${expectedDiversaLabel}".`,
            };
          }

          // 3. Verifica integridade de SKU, EAN, Qtde. Kit e Marca
          const immutableAfter = {
            sku: skuEl ? skuEl.value : null,
            ean: eanEl ? eanEl.value : null,
            kit: kitEl ? kitEl.value : null,
            brand: brandEl ? brandEl.value : null,
          };
          if (
            immutableAfter.sku !== immutableBefore.sku ||
            immutableAfter.ean !== immutableBefore.ean ||
            immutableAfter.kit !== immutableBefore.kit ||
            immutableAfter.brand !== immutableBefore.brand
          ) {
            return {
              ok: false,
              error: `Releitura falhou no card #${id}: Campos imutáveis (SKU/EAN/Kit/Marca) sofreram alteração indevida.`,
            };
          }

          return {
            ok: true,
            warehouseValue: whVal,
            warehouseText: whText,
            diversaValue: divVal,
            diversaText: divText,
            sku: immutableAfter.sku,
          };
        },
        {
          id: cardId,
          expectedWarehouseMatch: cfg.warehouseTextMatch,
          expectedDiversaLabel: cfg.vendidoDiversaLabel,
          forbiddenMatches: FORBIDDEN_WAREHOUSE_MATCHES,
          immutableBefore: cardResult.immutableBefore,
        }
      );

      if (!readback.ok) {
        throw new Error(`❌ [FALHA NA RELEITURA DOM MAGIS5] SKU ${group.sku}: ${readback.error}`);
      }

      lastVerifiedWarehouseText = readback.warehouseText;
      lastVerifiedDiversaText = readback.diversaText;
      verifiedCardIds.push(cardId);
    }

    // Screenshot DEPOIS do preenchimento e verificação do anúncio
    const afterShotPath = resolve(SCREENSHOTS_DIR, `after_${group.sku}_${cfg.tipo_estoque}_${Date.now()}.png`);
    await page.screenshot({ path: afterShotPath }).catch(() => {});

    // Persiste a decisão no JSON do produto (produtos/<sku>.json)
    saveProductStockDecision(
      group.sku,
      cfg.tipo_estoque,
      {
        deposito_magis5: lastVerifiedWarehouseText,
        vendido_forma_diversa: lastVerifiedDiversaText,
        shopeeAdId: group.shopeeAdId,
      },
      index
    );

    const confirmationText = `${group.sku} · ${cfg.displayLabel} → Depósito: ${lastVerifiedWarehouseText} · Vendido de forma diversa: ${lastVerifiedDiversaText}`;
    const confirmationPayload = {
      sku: group.sku,
      shopeeAdId: group.shopeeAdId,
      title: group.productTitle || group.title,
      tipo_estoque: cfg.tipo_estoque,
      displayLabel: cfg.displayLabel,
      deposito: lastVerifiedWarehouseText,
      vendido_forma_diversa: lastVerifiedDiversaText,
      variationsCount: group.cardIds.length,
      beforeScreenshot: beforeShotPath,
      afterScreenshot: afterShotPath,
      message: confirmationText,
    };
    confirmedAds.push(confirmationPayload);

    console.log(`✅ ${confirmationText} (${group.cardIds.length} card(s)/variação(ões) verificada(s))`);
    console.log(`SONIC_IMPORT_CONFIRMED ${JSON.stringify(confirmationPayload)}`);
  }

  return {
    confirmedAds,
    verifiedCardIds,
  };
}

/**
 * Compatibilidade legada: mantida caso chamada externamente, mas agora exige decisões válidas.
 */
export async function sanitizeAndPrepareItems(page, targetAdGroups = [], resolvedDecisionsMap = new Map()) {
  return applyStockTypeAndVerify(page, targetAdGroups, resolvedDecisionsMap);
}

/**
 * Marca os itens validados (usando 'Selecionar Todos' #selectAll quando todos os itens da tela
 * pertencem ao lote validado, ou marcando cada checkbox #cprod validado) e clica em Importar.
 */
export async function executeImport(page, { dryRun = false, verifiedCardIds = [] } = {}) {
  console.log("\n🚀 Preparando envio da importação...");

  if (!Array.isArray(verifiedCardIds) || verifiedCardIds.length === 0) {
    throw new Error(
      "Bloqueio de segurança: Nenhum card foi verificado com Depósito e 'Vendido de forma diversa' válidos. Importação cancelada."
    );
  }

  // Verifica se todos os cards visíveis na tela estão na lista de verificados.
  // Se sim, aciona o checkbox #selectAll ("Selecionar Todos") e garante todos os #cprod marcados.
  const selectionInfo = await page.evaluate((targetIds) => {
    const allowed = new Set(targetIds.map((x) => String(x)));
    const allCbs = Array.from(document.querySelectorAll('input#cprod[type="checkbox"]'));
    const allVisibleAreAllowed =
      allCbs.length > 0 && allCbs.every((cb) => allowed.has(String(cb.value)));

    const selectAllEl = document.getElementById("selectAll");
    const selectAllRecordsEl = document.getElementById("selectAllRecords");
    if (selectAllRecordsEl) {
      selectAllRecordsEl.checked = false;
    }

    if (allVisibleAreAllowed && selectAllEl) {
      if (!selectAllEl.checked) {
        selectAllEl.click();
      }
      selectAllEl.checked = true;
    } else if (selectAllEl) {
      selectAllEl.checked = false;
    }

    let count = 0;
    for (const cb of allCbs) {
      const shouldCheck = allowed.has(String(cb.value));
      if (cb.checked !== shouldCheck) {
        cb.checked = shouldCheck;
        if (window.$) window.$(cb).trigger("change");
      }
      if (shouldCheck) count++;
    }

    return {
      checkedCount: count,
      totalVisible: allCbs.length,
      usedSelectAll: Boolean(allVisibleAreAllowed && selectAllEl),
    };
  }, verifiedCardIds);

  if (selectionInfo.usedSelectAll) {
    console.log(
      `☑️ 'Selecionar Todos' (#selectAll) acionado: ${selectionInfo.checkedCount}/${selectionInfo.totalVisible} card(s) selecionado(s).`
    );
  } else {
    console.log(
      `☑️ Checkboxes marcados para importação: ${selectionInfo.checkedCount} card(s) verificado(s) (de ${selectionInfo.totalVisible} visíveis).`
    );
  }

  const selectedShotPath = resolve(SCREENSHOTS_DIR, `selected_before_import_${Date.now()}.png`);
  await page.screenshot({ path: selectedShotPath }).catch(() => {});
  console.log(`📸 Screenshot com itens selecionados salva: ${selectedShotPath}`);

  console.log("Abrindo menu de ações (⋮) e clicando em 'Importar' (#import)...");
  await page.evaluate(() => {
    const importLink = document.querySelector("a#import");
    const dropdownContainer = importLink ? importLink.closest(".dropdown") : null;
    const toggleBtn = dropdownContainer
      ? dropdownContainer.querySelector('[data-toggle="dropdown"], button, a.btn')
      : null;
    if (toggleBtn) {
      toggleBtn.click();
    }
    if (importLink) {
      importLink.click();
    }
    if (window.$ && $("#alertModal").length && !$("#alertModal").hasClass("show")) {
      $("#alertModal").modal("show");
    }
  });

  const modal = page.locator(SELECTORS.importModal);
  await modal.waitFor({ state: "visible", timeout: ACTION_TIMEOUT_MS });

  if (dryRun) {
    console.log("\n🛡️ [DRY-RUN] Simulação ativa. O botão 'Sim' NÃO foi clicado para preservar os dados.");
    const dryPath = resolve(SCREENSHOTS_DIR, `dryrun_import_${Date.now()}.png`);
    await page.screenshot({ path: dryPath });
    console.log(`📸 Screenshot de auditoria salva: ${dryPath}`);

    const closeBtn = modal.locator('button:has-text("Não"), .close').first();
    await closeBtn.click().catch(() => {});
    return { success: true, dryRun: true, screenshot: dryPath, selectedScreenshot: selectedShotPath };
  }

  console.log("⚠️ CONFIRMANDO IMPORTAÇÃO EM PRODUÇÃO (Clicando em 'Sim')...");
  const confirmBtn = page.locator(SELECTORS.importConfirmBtn);
  await confirmBtn.click();

  console.log("⏳ Aguardando conclusão do processamento da Magis5...");
  await page.waitForTimeout(6000);

  const donePath = resolve(SCREENSHOTS_DIR, `imported_success_${Date.now()}.png`);
  await page.screenshot({ path: donePath });
  console.log(`✅ Importação concluída! Screenshot salva: ${donePath}`);

  return { success: true, dryRun: false, screenshot: donePath, selectedScreenshot: selectedShotPath };
}

/**
 * Baixa e importa um anúncio específico pelo ID da Shopee.
 */
export async function importSingleAd(page, channelKey = "filial", channelId, options = {}) {
  return importMultipleAds(page, channelKey, [channelId], options);
}

/**
 * Baixa e importa múltiplos anúncios específicos por lista de IDs da Shopee,
 * respeitando a verificação obrigatória de Revenda vs. Fabricação antes de importar.
 */
export async function importMultipleAds(
  page,
  channelKey = "filial",
  channelIds = [],
  { stockTypesMap = {}, forceAsk = false, dryRun = false, explicitSku = null, skipDownload = false } = {}
) {
  const channelConfig = SHOPEE_CHANNELS[channelKey] || SHOPEE_CHANNELS.filial;
  const list = (Array.isArray(channelIds) ? channelIds : [channelIds])
    .map((id) => String(id).trim())
    .filter(Boolean);

  console.log(`\n🎯 Processando lote de ${list.length} anúncio(s) específico(s) da Shopee para ${channelConfig.name}...`);

  if (!skipDownload) {
    for (let i = 0; i < list.length; i++) {
      const channelId = list[i];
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
  }

  console.log(`\n🔍 Verificando fila de importação para efetivar o(s) anúncio(s) solicitado(s)...`);
  await page.goto(MAGIS5_IMPORT_URL, { waitUntil: "networkidle" });
  await page.waitForTimeout(2500);
  const report = await filterChannelAds(page, channelKey, { explicitSku, targetAdIds: list });

  const targetGroups = selectTargetAdGroups(report, {
    targetAdIds: list,
    targetSkus: explicitSku ? [explicitSku] : [],
  });

  if (targetGroups.length === 0) {
    console.log(`ℹ️ Os anúncios solicitados (${list.join(", ")}) ainda estão sendo sincronizados na fila da Magis5 ou não foram exibidos na listagem.`);
    return { status: "empty_queue", confirmedAds: [] };
  }

  const decisionState = resolveBatchStockDecisions(targetGroups, { stockTypesMap, forceAsk });
  if (!decisionState.allResolved) {
    const payload = {
      channel: channelKey,
      targetAdIds: list,
      explicitSku: explicitSku || null,
      dryRun: Boolean(dryRun),
      items: decisionState.pendingGroups,
    };
    console.log(`SONIC_NEED_STOCK_TYPE ${JSON.stringify(payload)}`);
    return { status: "waiting_user", pendingGroups: decisionState.pendingGroups };
  }

  const { confirmedAds, verifiedCardIds } = await applyStockTypeAndVerify(
    page,
    targetGroups,
    decisionState.resolved
  );
  await executeImport(page, { dryRun, verifiedCardIds });
  console.log(`🎉 Anúncios verificados e importados com sucesso para o catálogo Magis5!`);
  return { status: "imported", confirmedAds, verifiedCardIds };
}
