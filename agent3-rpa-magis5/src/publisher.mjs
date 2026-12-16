
async function ensureBluetoothAndRfSetToNo(page) {
  try {
    // 1. Procura por qualquer elemento ou label contendo bluetooth, wi-fi ou rf
    await page.evaluate(() => {
      const allLabels = Array.from(document.querySelectorAll('label, div, span'));
      for (const el of allLabels) {
        const txt = (el.innerText || '').toLowerCase();
        if (txt.includes('bluetooth') || txt.includes('wi-fi') || txt.includes('rf') || txt.includes('frequência') || txt.includes('frequencia')) {
          // Acha o container mais próximo
          let container = el.closest('.form-group, .row, .col, .card, div');
          if (container) {
            // Se for um select nativo
            const select = container.querySelector('select');
            if (select) {
              const options = Array.from(select.options);
              const optNao = options.find(o => o.text.trim().toLowerCase() === 'não' || o.text.trim().toLowerCase() === 'nao' || o.value.toLowerCase() === 'não' || o.value.toLowerCase() === 'nao' || o.value === '0');
              if (optNao) {
                select.value = optNao.value;
                select.dispatchEvent(new Event('change', { bubbles: true }));
                select.dispatchEvent(new Event('input', { bubbles: true }));
              }
            }

            // Se for um select customizado (Select2, Tagify, Bootstrap-select, etc)
            const customSelect = container.querySelector('.select2-selection, .dropdown-toggle, [role="combobox"]');
            if (customSelect) {
              customSelect.click();
            }

            // Se for um input de texto
            const input = container.querySelector('input[type="text"], input:not([type="hidden"])');
            if (input && !input.value) {
              input.value = 'Não';
              input.dispatchEvent(new Event('change', { bubbles: true }));
              input.dispatchEvent(new Event('input', { bubbles: true }));
            }
          }
        }
      }
    });

    // Se abriu dropdown customizado (ex: select2), clica na opção 'Não'
    const optDropdown = page.locator('.select2-results__option:has-text("Não"), .dropdown-item:has-text("Não"), li:has-text("Não")').first();
    if (await optDropdown.isVisible().catch(() => false)) {
      await optDropdown.click().catch(() => {});
    }

    // 2. Garante via Playwright v-model em todos os campos field_* (obrigatórios ou opcionais) de Bluetooth / Wi-Fi / RF
    const fichaFields = page.locator('input[id*="field_"], select[id*="field_"]');
    const fCount = await fichaFields.count().catch(() => 0);
    for (let f = 0; f < fCount; f++) {
      const field = fichaFields.nth(f);
      if (!(await field.isVisible().catch(() => false))) continue;
      const meta = await field.evaluate((el) => {
        let p = el.parentElement;
        let lblTxt = "";
        for (let i = 0; i < 5 && p; i++) {
          const lbl = p.querySelector("label");
          if (lbl && lbl.innerText && lbl.innerText.trim()) {
            lblTxt = lbl.innerText.trim();
            break;
          }
          p = p.parentElement;
        }
        return { tagName: el.tagName, value: el.value || "", label: lblTxt };
      }).catch(() => ({ tagName: "", value: "", label: "" }));

      const normLbl = (meta.label || "")
        .toLowerCase()
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "");
      if (
        normLbl.includes("bluetooth") ||
        normLbl.includes("wi-fi") ||
        normLbl.includes("wifi") ||
        normLbl.includes("radio frequencia") ||
        normLbl.includes("radiofrequencia") ||
        /\brf\b/.test(normLbl)
      ) {
        if (meta.tagName === "SELECT") {
          await field.selectOption({ label: "Não" }).catch(() => field.selectOption("Não").catch(() => field.selectOption("0").catch(() => {})));
        } else if (!meta.value || meta.value.trim() === "") {
          await field.fill("Não").catch(() => {});
          await field.dispatchEvent("input").catch(() => {});
          await field.dispatchEvent("change").catch(() => {});
        }
      }
    }

    console.log('  • [RF/Bluetooth] Varredura e marcação "Não" executada com sucesso.');
  } catch (err) {
    console.warn('  ⚠️ Aviso ao tentar preencher Bluetooth/RF:', err.message);
  }
}

/**
 * Envia um arquivo de imagem para um componente Dropzone.js da Magis5 de forma resiliente:
 * 1) Usa `el.dropzone.hiddenFileInput` (anexado ao document.body pelo Dropzone.js) via atributo temporário;
 * 2) Tenta input[type="file"] interno do próprio container;
 * 3) Tenta clique + waitForEvent('filechooser') com proteção contra null/timeout;
 * 4) Tenta fallback por índice global de input[type="file"] na página.
 */
async function uploadFileToDropzone(page, dropzoneLocator, filePath, { listContainer = null, fallbackInputIndex = -1, waitMs = 1700 } = {}) {
  const countItems = async () => {
    if (!listContainer) return -1;
    return await listContainer.locator('.m-portlet--sortable').count().catch(() => -1);
  };

  const beforeCount = await countItems();
  const uid = `dz_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

  // Estratégia 1: Referência direta `el.dropzone.hiddenFileInput` do Dropzone.js (em document.body) ou input interno
  if (await dropzoneLocator.count().catch(() => 0) > 0) {
    const tagged = await dropzoneLocator.first().evaluate((el, attrVal) => {
      const inp =
        (el && el.dropzone && el.dropzone.hiddenFileInput) ||
        (el && el.querySelector && el.querySelector('input[type="file"], .dz-hidden-input'));
      if (inp) {
        inp.setAttribute('data-zapee-dz-input', attrVal);
        return true;
      }
      return false;
    }, uid).catch(() => false);

    if (tagged) {
      try {
        const taggedInput = page.locator(`[data-zapee-dz-input="${uid}"]`).first();
        await taggedInput.setInputFiles(filePath);
        await page.waitForTimeout(waitMs);
        const afterCount = await countItems();
        if (beforeCount < 0 || afterCount > beforeCount) {
          return true;
        }
      } catch (_) {
        // Segue para próxima estratégia
      } finally {
        await page.evaluate((attrVal) => {
          const n = document.querySelector(`[data-zapee-dz-input="${attrVal}"]`);
          if (n) n.removeAttribute('data-zapee-dz-input');
        }, uid).catch(() => {});
      }
    }
  }

  // Estratégia 2: Clique no Dropzone aguardando filechooser com catch seguro (nunca lança erro de null.setFiles)
  if (await dropzoneLocator.count().catch(() => 0) > 0) {
    try {
      await dropzoneLocator.first().scrollIntoViewIfNeeded().catch(() => {});
      await page.waitForTimeout(250);
      const clickable = dropzoneLocator.first().locator('.dz-message, p, i').first();
      const targetClick = (await clickable.isVisible().catch(() => false)) ? clickable : dropzoneLocator.first();
      const [fileChooser] = await Promise.all([
        page.waitForEvent('filechooser', { timeout: 4500 }).catch(() => null),
        targetClick.click({ force: true }).catch(() => {}),
      ]);
      if (fileChooser) {
        await fileChooser.setFiles(filePath);
        await page.waitForTimeout(waitMs);
        const afterCount = await countItems();
        if (beforeCount < 0 || afterCount > beforeCount) {
          return true;
        }
      }
    } catch (_) {
      // Segue para fallback por índice
    }
  }

  // Estratégia 3: Fallback pelo input[type="file"] correspondente na página (ex.: .dz-hidden-input no final do body)
  if (fallbackInputIndex >= 0) {
    try {
      const targetFileInput = page.locator('input[type="file"], input.dz-hidden-input').nth(fallbackInputIndex);
      if (await targetFileInput.count().catch(() => 0) > 0) {
        await targetFileInput.setInputFiles(filePath);
        await page.waitForTimeout(waitMs);
        const afterCount = await countItems();
        if (beforeCount < 0 || afterCount > beforeCount) {
          return true;
        }
      }
    } catch (_) {}
  }

  return false;
}

async function clearMagis5ImageContainer(page, listEl) {
  let guard = 0;
  let cnt = await listEl.locator('.m-portlet--sortable').count().catch(() => 0);
  while (cnt > 0 && guard < 15) {
    guard++;
    const delBtn = listEl.locator('.btn-light-danger, button:has(i.flaticon-delete)').first();
    if (await delBtn.isVisible().catch(() => false)) {
      await delBtn.click({ force: true }).catch(() => {});
      await page.waitForTimeout(300);
      const swalConfirm = page.locator('.swal2-confirm');
      if (await swalConfirm.isVisible().catch(() => false)) {
        await swalConfirm.click().catch(() => {});
        await page.waitForTimeout(300);
      }
    } else {
      break;
    }
    cnt = await listEl.locator('.m-portlet--sortable').count().catch(() => 0);
  }
  return cnt;
}

import path, { join, resolve, basename } from "node:path";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { readdir } from "node:fs/promises";
import xlsx from "xlsx";
import {
  MAGIS5_BASE_URL,
  FIXED_DIMENSIONS,
  SCREENSHOTS_DIR,
  DOWNLOADS_DIR,
  ACTION_TIMEOUT_MS,
} from "./config.mjs";
import { validateProduct } from "./checkpoint.mjs";
import { resolveAllProductImages, resolveVariantImage, resolveLocalImage, ensure1x1Image } from "./image_resolver.mjs";
import { generateFriendlyModel } from "../../agent2-enricher/schemas.mjs";
import { getCategoryRule, CATEGORIAS_OFICIAIS } from "../../agent2-enricher/category_rules.mjs";
import { getSeoTitleLimits } from "../../agent2-enricher/seo_title_rules.mjs";
import { loadSankhyaCodeMap } from "../../agent2-enricher/multi_model_generator.mjs";

/**
 * Mapeia qualquer peso informado para a opção mais próxima da pré-seleção da Shopee/Magis5:
 * 10g, 20g, 30g, 50g, 100g, 150g, 200g, 250g, 300g, 500g, 750g, 1kg, 1.5kg, 2kg, 3kg, 5kg
 *
 * @param {string|number} rawWeight
 * @returns {string}
 */
export function getClosestShopeeWeight(rawWeight) {
  if (!rawWeight) return "10g";
  const str = String(rawWeight).toLowerCase().trim().replace(",", ".");
  const isKg = str.includes("kg");
  const numMatch = str.match(/[\d.]+/);
  if (!numMatch) return "10g";

  let targetGrams = parseFloat(numMatch[0]);
  if (isKg) targetGrams *= 1000;

  const options = [
    { label: "10g", grams: 10 },
    { label: "20g", grams: 20 },
    { label: "30g", grams: 30 },
    { label: "50g", grams: 50 },
    { label: "100g", grams: 100 },
    { label: "150g", grams: 150 },
    { label: "200g", grams: 200 },
    { label: "250g", grams: 250 },
    { label: "300g", grams: 300 },
    { label: "500g", grams: 500 },
    { label: "750g", grams: 750 },
    { label: "1kg", grams: 1000 },
    { label: "1.5kg", grams: 1500 },
    { label: "2kg", grams: 2000 },
    { label: "3kg", grams: 3000 },
    { label: "5kg", grams: 5000 },
  ];

  let closest = options[0];
  let minDiff = Math.abs(options[0].grams - targetGrams);

  for (let i = 1; i < options.length; i++) {
    const diff = Math.abs(options[i].grams - targetGrams);
    if (diff < minDiff) {
      minDiff = diff;
      closest = options[i];
    }
  }

  return closest.label;
}

function normalizeLocalImagePath(p, sku = null) {
  return resolveLocalImage(p, sku);
}

/**
 * Remove estritamente qualquer menção ao código SKU, códigos internos ou referências
 * do texto da descrição antes de enviar ao Magis5 / Shopee.
 *
 * @param {string} desc - Texto original da descrição
 * @param {object} product - Objeto do produto
 * @returns {string} Descrição limpa sem SKU
 */
export function sanitizeDescription(desc, product = {}) {
  if (!desc) return "";
  let text = String(desc);
  const sku = product?.sku ? String(product.sku).trim() : "";

  // 1. Remove linhas que declaram explicitamente o SKU / Código / Referência
  text = text.replace(/^[ \t]*(?:-|\*)*[ \t]*(?:SKU|C[oó]digo(?: do Produto)?|Refer[eê]ncia|Ref)[ \t]*:[ \t]*[^\r\n]+[\r\n]*/gmi, "");

  // 2. Se a linha do Modelo tiver apenas o SKU bruto (ex: "- Modelo: C02829"), substitui pelo nome do modelo comercial
  if (sku) {
    const friendly = (product.modelo && product.modelo !== sku) ? product.modelo : "BRK Especial";
    const escapedSku = sku.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    text = text.replace(new RegExp(`^([ \\t]*-[ \\t]*Modelo[ \\t]*:[ \\t]*)${escapedSku}[ \\t]*$`, "gmi"), `$1${friendly}`);
    
    // 3. Remove o SKU se estiver em parênteses ou colchetes: ex: "São Bento Medalhão (C02830)" -> "São Bento Medalhão"
    text = text.replace(new RegExp(`[ \\t]*[\\(\\[]${escapedSku}[\\)\\]]`, "gi"), "");
  }

  // 4. Remove qualquer código alfanumérico que esteja em parênteses na linha de Modelo (ex: "- Modelo: Algo (C02830)")
  text = text.replace(/([ \t]*-[ \t]*Modelo[ \t]*:[ \t]*[^\r\n\(]+)[ \t]*\([A-Za-z0-9_-]+\)/gi, "$1");

  // 5. Remove qualquer menção residual do SKU exato isolado
  if (sku) {
    const escapedSku = sku.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    text = text.replace(new RegExp(`\\b${escapedSku}\\b`, "gi"), "");
    // Limpa parênteses vazios resultantes "()"
    text = text.replace(/[ \t]*\(\s*\)/g, "");
  }

  // 6. REGRA CRÍTICA: NUNCA colocar tamanho na descrição (remover menções e tabelas de medidas)
  text = text.replace(/^[ \t]*(?:-|\*)*[ \t]*Tamanho[ \t]*:[^\r\n]*[\r\n]*/gmi, "");
  text = text.replace(/\bTamanho\s*:\s*(?:Variado|[A-Z0-9\s,\/()\-]+(?=\n|$))/gmi, "");
  text = text.replace(/Tabela de Medidas[^\n]*:?[\s\S]*?(?=(?:Nossa Estampa|Garantia|Diferenciais|Cuidados|\n\n\n|$))/gi, "");
  text = text.replace(/^[ \t]*(?:Masculino|Feminino|Infantil)?[ \t]*Tamanho[ \t]*[A-Z0-9 ]+:[^\r\n]*[\r\n]*/gmi, "");

  return text.trim();
}

/**
 * Coleta os caminhos absolutos das imagens locais válidas para o produto.
 *
 * @param {object} product
 * @returns {Promise<string[]>}
 */
export async function resolveProductImages(product) {
  let images = resolveAllProductImages(product);

  if (Array.isArray(product?.excluded_images) && product.excluded_images.length > 0 && images.length > 0) {
    const excludedSet = new Set(
      product.excluded_images
        .map(item => String(item || "").replace(/\\/g, "/").split("/").pop().toLowerCase())
        .filter(Boolean)
    );
    const filtered = images.filter(imgPath => {
      const base = String(imgPath || "").replace(/\\/g, "/").split("/").pop().toLowerCase();
      return !excludedSet.has(base);
    });
    images = filtered.length > 0 ? filtered : [images[0]];
  }

  // DIRETRIZ: Sempre assegura fotos na proporção 1:1 (quadradas 1200x1200) para o Magis5
  const images1x1 = [];
  for (const img of images) {
    const square = await ensure1x1Image(img);
    if (square) images1x1.push(square);
  }
  return images1x1;
}

/**
 * Resolve a primeira foto oficial para a variação (Regra: preencher todas as variações com a primeira foto).
 * Sempre assegura a versão na proporção 1:1 (quadrada 1200x1200).
 *
 * @param {object} product
 * @param {object} variant
 * @param {string[]} imageFiles
 * @returns {Promise<string|null>}
 */
export async function resolveVariationImage(product, variant, imageFiles = []) {
  const vImg = resolveVariantImage(product, variant, imageFiles);
  if (vImg) {
    return await ensure1x1Image(vImg);
  }
  return null;
}

/**
 * Classifica respostas HTTP da Magis5 ao salvar um produto/rascunho para distinguir
 * sucesso real (`POST /variations/insert` 200) de conflito real de SKU ou erro.
 *
 * @param {{ method?: string, url?: string, status?: number, bodyText?: string }} resp
 * @returns {{ isSaveEndpoint: boolean, savedOk: boolean, alreadyExists: boolean, serverError: string | null }}
 */
export function classifyMagis5SaveResponse({ method = "", url = "", status = 0, bodyText = "" } = {}) {
  const meth = String(method || "").trim().toUpperCase();
  const u = String(url || "");
  if (meth !== "POST" && meth !== "PUT") {
    return { isSaveEndpoint: false, savedOk: false, alreadyExists: false, serverError: null };
  }

  const isSaveEndpoint = /\/variations\/(?:insert|update|save)|\/save\b|\/insert\b/i.test(u);
  if (!isSaveEndpoint && status < 400) {
    return { isSaveEndpoint: false, savedOk: false, alreadyExists: false, serverError: null };
  }

  const rawBody = String(bodyText || "").trim();
  const cleanBody = rawBody
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();

  let parsedJson = null;
  if (rawBody.startsWith("{") || rawBody.startsWith("[")) {
    try {
      parsedJson = JSON.parse(rawBody);
    } catch {}
  }

  const jsonObj = parsedJson && !Array.isArray(parsedJson) ? parsedJson : null;
  const jsonStatusUpper = String(jsonObj?.status || "").toUpperCase();
  const hasExplicitJsonOk = Boolean(
    jsonObj &&
      (jsonStatusUpper === "OK" ||
        jsonObj.success === true ||
        (typeof jsonObj.id === "number" && jsonObj.id > 0))
  );
  const hasExplicitJsonError = Boolean(
    jsonObj &&
      (jsonStatusUpper === "ERROR" ||
        jsonStatusUpper === "ERRO" ||
        jsonStatusUpper === "FAIL" ||
        jsonObj.success === false ||
        Boolean(jsonObj.error) ||
        (Array.isArray(jsonObj.errors) && jsonObj.errors.length > 0))
  );

  const hasDuplicatePhrase =
    /\bsku\s+ja\s+(?:esta\s+)?cadastrado\b|\bja\s+(?:esta\s+|encontra(?:-se)?\s+)?cadastrado\b|\bduplicad[oa]\b/.test(
      cleanBody
    );

  if (isSaveEndpoint && status >= 200 && status < 300 && !hasExplicitJsonError && !hasDuplicatePhrase) {
    return { isSaveEndpoint: true, savedOk: true, alreadyExists: false, serverError: null };
  }

  if ((status >= 400 || hasExplicitJsonError || (isSaveEndpoint && !hasExplicitJsonOk)) && hasDuplicatePhrase) {
    return { isSaveEndpoint: true, savedOk: false, alreadyExists: true, serverError: "SKU_ALREADY_EXISTS" };
  }

  if (isSaveEndpoint && (status >= 400 || hasExplicitJsonError)) {
    const serverError = jsonObj?.message || jsonObj?.error || rawBody.slice(0, 200) || `HTTP ${status}`;
    return { isSaveEndpoint: true, savedOk: false, alreadyExists: false, serverError };
  }

  return { isSaveEndpoint, savedOk: false, alreadyExists: false, serverError: null };
}

/**
 * Realiza o preenchimento completo e upload do produto no Magis5 via Playwright.
 *
 * @param {import('playwright').Page} page
 * @param {object} product
 * @param {{ dryRun?: boolean, integrationName?: string }} options
 * @returns {Promise<{ success: boolean, dryRun: boolean, screenshot: string, sku: string }>}
 */
export async function publishProductToMagis5(page, product, options = {}) {
  const { dryRun = true, integrationName = "Shopee" } = options;
  const sku = product.sku;

  console.log(`\n───────────────────────────────────────────────────`);
  console.log(`📦 Processando Produto: [${sku}] ${product.titulo_shopee?.substring(0, 50)}...`);
  console.log(`   Modo: ${dryRun ? "🛡️ DRY-RUN (Simulação segura)" : "🚀 PRODUÇÃO (Publicação real)"}`);
  console.log(`   Código Sankhya: ${product.cod_sankhya || "N/A"}`);
  console.log(`───────────────────────────────────────────────────`);

  // 1. Validação de Pré-Voo
  const validation = validateProduct(product);
  if (!validation.valid) {
    throw new Error(`Falha no checkpoint do produto ${sku}: ${validation.errors.join("; ")}`);
  }

const maxShopeeTitleLen = getSeoTitleLimits(product).maxHard;

function enforceMaxShopeeTitle(t, prod = product) {
  if (!t) return "";
  const clean = String(t).trim().replace(/\s+/g, " ");
  const limit = getSeoTitleLimits(prod).maxHard;
  if (clean.length <= limit) return clean;
  const cut = clean.slice(0, limit);
  const lastSpace = cut.lastIndexOf(" ");
  return (lastSpace > 30 ? cut.slice(0, lastSpace) : cut).trim();
}

  // Monitoramento ativo de respostas do Magis5 e console do navegador
  let serverInsertOk = false;
  let lastServerInsertError = "";
  const onPageError = (err) => {
    console.error(`  🔥 [UNCAUGHT PAGE ERROR] ${err.message}\n${err.stack || ""}`);
  };
  const onConsole = (msg) => {
    if (msg.type() === "error" || msg.type() === "warning") {
      console.log(`  [BROWSER CONSOLE] ${msg.type()}: ${msg.text()}`);
    }
  };
  const onResponse = async (res) => {
    const url = res.url();
    if (url.includes("variation") || url.includes("save") || url.includes("product") || url.includes("shopee") || url.includes("insert")) {
      const status = res.status();
      const method = res.request().method();
      if (status >= 400 || url.includes("save") || url.includes("variation.php") || url.includes("insert")) {
        let bodyText = "";
        try {
          bodyText = await res.text();
          const classified = classifyMagis5SaveResponse({ method, url, status, bodyText });
          if (classified.savedOk) {
            serverInsertOk = true;
            lastServerInsertError = "";
          } else if (!serverInsertOk && classified.alreadyExists) {
            lastServerInsertError = "SKU_ALREADY_EXISTS";
          } else if (!serverInsertOk && classified.serverError && !lastServerInsertError) {
            lastServerInsertError = classified.serverError;
          }
          if (bodyText.length > 500) bodyText = bodyText.substring(0, 500) + "...";
        } catch (_) {}
        console.log(`  [NETWORK] ${method} ${url} -> Status: ${status} | Body: ${bodyText}`);
      }
    }
  };

  page.on("pageerror", onPageError);
  page.on("console", onConsole);
  page.on("response", onResponse);

  try {
  // 2. Resolver imagens locais no disco
  const imageFiles = await resolveProductImages(product);
  console.log(`📸 Imagens locais encontradas: ${imageFiles.length}`);

  // 3. Navegar para a tela de criação de produtos com variações
  const createUrl = `${MAGIS5_BASE_URL}/v2/admin/product/variations/variation.php`;
  console.log(`🌐 Navegando para tela de criação Shopee: ${createUrl}`);
  await page.addInitScript(() => {
    window.isBase64 = function(e, n) {
      if (typeof e !== 'string') return false;
      if (!e) return !(n && n.allowEmpty === false);
      if (e.startsWith('data:')) {
        const commaIdx = e.indexOf(',');
        if (commaIdx === -1) return false;
        const header = e.slice(0, commaIdx);
        if (!header.includes(';base64')) return false;
        const data = e.slice(commaIdx + 1);
        return data.length % 4 === 0 && !/[^A-Za-z0-9+/=]/.test(data);
      }
      return e.length % 4 === 0 && !/[^A-Za-z0-9+/=]/.test(e);
    };
  }).catch(() => {});
  await page.goto(createUrl, { waitUntil: "networkidle" });

  // 4. Selecionar o Marketplace "Shopee" e clicar em "Prosseguir"
  console.log("🛒 Selecionando Marketplace Shopee...");
  const mpButton = page.locator('button[data-id="marketplaces"]');
  await mpButton.waitFor({ state: "visible", timeout: ACTION_TIMEOUT_MS });
  await mpButton.click();
  await page.waitForTimeout(300);

  const shopeeItem = page.locator('.dropdown-menu.show a:has-text("Shopee"), .dropdown-menu.show .dropdown-item:has-text("Shopee")').first();
  await shopeeItem.click();
  await page.waitForTimeout(300);

  const prosseguirBtn = page.locator('button:has-text("Prosseguir")').first();
  await prosseguirBtn.click();
  await page.waitForTimeout(2000);

  // 5. Preenchimento dos Dados Gerais
  console.log("📝 Preenchendo campos do anúncio...");

  // SKU Principal (ou Sankhya se produto simples)
  const skuEl = page.locator('#sku, input[name="sku"]').first();
  if (await skuEl.isVisible().catch(() => false)) {
    await skuEl.fill(product.sku);
    // Dispara change + blur imediatamente para que o auto-preenchimento assíncrono do Magis5
    // rode ANTES de preenchermos o #title (evitando sobrescrever/concatenar título acima do limite SEO)
    await skuEl.dispatchEvent("input").catch(() => {});
    await skuEl.dispatchEvent("change").catch(() => {});
    await skuEl.press("Tab").catch(() => {});
    await skuEl.evaluate((el) => el.blur()).catch(() => {});
    console.log(`  • SKU: ${product.sku}`);
    await page.waitForTimeout(3000);
    await page.waitForLoadState("networkidle", { timeout: 4000 }).catch(() => {});
  }

  // Título Shopee (respeita limite @Analista por perfil: 100c facas, 110c camisas, 120c geral)
  const titleEl = page.locator('#title');
  const safeShopeeTitle = enforceMaxShopeeTitle(product.titulo_shopee, product);
  if (await titleEl.isVisible().catch(() => false)) {
    await titleEl.fill("").catch(() => {});
    await titleEl.fill(safeShopeeTitle, { timeout: 10000 }).catch(async () => {
      await titleEl.click({ force: true, noWaitAfter: true }).catch(() => {});
      await titleEl.fill("");
      await titleEl.fill(safeShopeeTitle);
    });
    await titleEl.dispatchEvent('input').catch(() => {});
    await titleEl.dispatchEvent('change').catch(() => {});
    await titleEl.evaluate((el) => el.blur()).catch(() => {});
    console.log(`  • Título Shopee (${safeShopeeTitle.length} carac): "${safeShopeeTitle}"`);
  }

  // Condição (Novo)
  const condSelect = page.locator('#condition, select[name="condition"]').first();
  if (await condSelect.isVisible().catch(() => false)) {
    await condSelect.selectOption("new").catch(() => {});
  }

  // Marca
  if (product.marca && product.marca !== "N/A") {
    const brandEl = page.locator('#brand, input[name="brand"]').first();
    if (await brandEl.isVisible().catch(() => false)) {
      await brandEl.fill(product.marca);
      console.log(`  • Marca: ${product.marca}`);
    }
  }

  // Modelo (REGRA: NUNCA colocar SKU no modelo - usar características como 'FUSION AZUL', etc.)
  const friendlyModel = generateFriendlyModel(
    product.sku,
    product.titulo_shopee,
    product.atributos?.estampa,
    product.modelo
  );
  if (friendlyModel && friendlyModel !== "N/A") {
    const modelEl = page.locator('#model, input[name="model"]').first();
    if (await modelEl.isVisible().catch(() => false)) {
      await modelEl.fill(friendlyModel);
      console.log(`  • Modelo comercial: ${friendlyModel}`);
    }
  }

  // Dimensões e Peso Fixos (Regra de Negócio: 3x20x30 cm | 0.250 kg)
  console.log(`  • Medidas: ${FIXED_DIMENSIONS.altura_cm}×${FIXED_DIMENSIONS.largura_cm}×${FIXED_DIMENSIONS.comprimento_cm} cm | ${FIXED_DIMENSIONS.peso_kg} kg`);
  const heightEl = page.locator('#height');
  const widthEl = page.locator('#width');
  const lengthEl = page.locator('#length');
  const weightEl = page.locator('#weight');

  if (await heightEl.isVisible().catch(() => false)) await heightEl.fill(String(FIXED_DIMENSIONS.altura_cm));
  if (await widthEl.isVisible().catch(() => false)) await widthEl.fill(String(FIXED_DIMENSIONS.largura_cm));
  if (await lengthEl.isVisible().catch(() => false)) await lengthEl.fill(String(FIXED_DIMENSIONS.comprimento_cm));
  if (await weightEl.isVisible().catch(() => false)) await weightEl.fill(String(FIXED_DIMENSIONS.peso_kg));

  // Descrição
  const descEl = page.locator('#description, textarea[name="description"]').first();
  if (await descEl.isVisible().catch(() => false)) {
    const cleanDesc = sanitizeDescription(product.descricao, product);
    await descEl.fill(cleanDesc);
    console.log(`  • Descrição rica preenchida sem SKU (${cleanDesc.length} caracteres)`);
  }

  // 6. Seleção de Categorias Encadeadas (com mapeamento de sinônimos e resolução automática)
  let resolvedCategory = "";
  let isCamisa = false;
  const matchedRule = getCategoryRule(product);

  if (matchedRule && matchedRule.categoria) {
    let cat = matchedRule.categoria;
    if (typeof matchedRule.resolveCategory === "function") {
      const normalizedHeader = `${product.titulo_shopee || ""} ${product.modelo || ""}`
        .toLowerCase()
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .trim();
      cat = matchedRule.resolveCategory(normalizedHeader, product.sku || "");
    }
    resolvedCategory = cat;
    isCamisa = matchedRule.id === "camisas";
  } else if (product.categoria_sugerida) {
    let catPath = product.categoria_sugerida
      .replace(/Animais de Estimação/gi, "Animais Domésticos")
      .replace(/Esportes e Lazer/gi, "Esportes e Atividades ao Ar Livre")
      .replace(/Artigos para Cães/gi, "Cães")
      .replace(/Cachorros/gi, "Cães");

    // Para calçados/sandálias masculinas, garante a árvore oficial padrão da Shopee
    const titleAndSku = `${product.titulo_shopee || ""} ${product.modelo || ""} ${product.sku || ""}`.toLowerCase();
    const isFootwear = /sand[aá]lia|chinelo|babuche|croc|clog|tamanco|\bslides?\b|sapato|cal[çc]ado/i.test(titleAndSku) || /colt|brave|boaonda/i.test(product.sku || "");
    const isFem = /feminin|mulher|starfem|flowf|baby\s*look/i.test(titleAndSku) || /bl$/i.test(product.sku || "") || /bl_/i.test(product.sku || "") || /bl/i.test(product.sku || "");
    const isInfantil = (/\binfantil\b|\binfantis\b|\bcrian[çc]a\b|\bkids\b|\bjuvenil\b/i.test(product.titulo_shopee || "") || /inf$/i.test(product.sku || "") || /i$/i.test(product.sku || "")) && !isFem && !/masculin/i.test(product.titulo_shopee || "");

    if (isFootwear && !isFem) {
      catPath = "Sapatos Masculinos > Sandalia e Chinelos > Chinelos";
    }

    // Para produtos de vestuário (camisas, camisetas, baby look), define a categoria padrão oficial
    isCamisa = !isFootwear && (
      /camisa|camiseta|baby\s*look|manga\s*longa|manga\s*curta/i.test(`${product.titulo_shopee || ""} ${product.modelo || ""}`) ||
      /^(?:c0|cax|fusion|cbt|cmb|apc|adv)/i.test(product.sku || "")
    );
    if (isCamisa) {
      if (isInfantil) {
        catPath = "Moda Infantil > Roupas Infantis > Blusas";
      } else if (isFem) {
        catPath = "Roupas Femininas > Blusas > Camisas e Blusas";
      } else {
        const isAlgodao = /algod[aã]o/i.test(`${product.titulo_shopee || ""} ${product.modelo || ""} ${product.atributos?.material || ""}`);
        catPath = isAlgodao
          ? "Roupas Masculinas > Blusas > Camisetas"
          : "Roupas Masculinas > Blusas > Camisas";
      }
    }

    // Para produtos de pesca (excluindo calçados e vestuário), garante a árvore oficial da Shopee
    const isFishing = !isFootwear && !isCamisa && /pesca|isca|linha|anzol|vara|carretilha|molinete|snap|chumbada/i.test(
      `${product.titulo_shopee || ""} ${product.modelo || ""} ${product.categoria_sugerida || ""}`
    );
    if (isFishing && !catPath.includes("Pescaria")) {
      catPath = "Esportes e Atividades ao Ar Livre > Equipamentos Esportivos e Recreação ao Ar Livre > Pescaria > " +
        (catPath.split(">").pop().trim() || "Acessórios de Pesca");
    }

    // Para Varas de pesca, garante a subcategoria oficial da Shopee (Varas e Molinetes de Pesca)
    if (!/suporte|salva\s*vara|porta\s*vara/i.test(titleAndSku) && (/\bvara\b|blank|\bvaras\b/i.test(titleAndSku) || catPath.toLowerCase().includes("varas"))) {
      catPath = "Esportes e Atividades ao Ar Livre > Equipamentos Esportivos e Recreação ao Ar Livre > Pescaria > Varas e Molinetes de Pesca";
    }

    resolvedCategory = catPath;
  }

  if (resolvedCategory) {
    const catPath = resolvedCategory;
    console.log(`📂 Configurando Categoria Shopee: ${catPath}`);
    const catParts = catPath.split(">").map(p => p.trim()).filter(Boolean);

    const normalizeText = (t) =>
      (t || "")
        .toLowerCase()
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .trim();

    for (let c = 0; c < catParts.length; c++) {
      const part = catParts[c];
      const normPart = normalizeText(part);

      // Aguarda até o select do nível atual carregar opções
      let curSelect = page.locator('.card:has-text("Categorias") select:visible').last();
      if (!(await curSelect.isVisible().catch(() => false))) break;

      // Aguarda opções chegarem via AJAX se ainda estiver vazio
      let validOptions = [];
      for (let w = 0; w < 6; w++) {
        const options = await curSelect.locator("option").evaluateAll((nodes) =>
          nodes.map((n) => ({ value: n.value, text: n.innerText.trim() }))
        ).catch(() => []);
        validOptions = options.filter(
          (o) => o.value && !o.text.toLowerCase().includes("selecione")
        );
        if (validOptions.length > 0) break;
        await page.waitForTimeout(400);
      }

      if (validOptions.length === 0) break;

      let matched = null;
      // 1. Match exato
      matched = validOptions.find((o) => normalizeText(o.text) === normPart);

      // 2. Substring (um contém o outro)
      if (!matched) {
        matched = validOptions.find(
          (o) =>
            normalizeText(o.text).includes(normPart) ||
            normPart.includes(normalizeText(o.text))
        );
      }

      // 3. Match por palavras-chave relevantes
      if (!matched) {
        const words = normPart
          .split(/\s+/)
          .filter((w) => w.length > 3 && !["para", "com", "sem", "sobre", "equipamentos", "artigos"].includes(w));
        for (const w of words) {
          matched = validOptions.find((o) => normalizeText(o.text).includes(w));
          if (matched) break;
        }
      }

      if (matched) {
        await curSelect.selectOption({ value: matched.value });
        console.log(`  • Nível ${c + 1} (${matched.text}): selecionado`);
        await page.waitForTimeout(1200);
      } else {
        console.warn(`  ⚠️ Subcategoria "${part}" não encontrada diretamente no nível ${c + 1}, tentando próximo...`);
      }
    }

    // Se ainda restar um select com opções pendentes (ex: subcategoria folha não finalizada), seleciona a melhor opção
    for (let r = 0; r < 3; r++) {
      const pendingSelect = page.locator('.card:has-text("Categorias") select:visible').last();
      if (!(await pendingSelect.isVisible().catch(() => false))) break;

      const currentSelectedText = await pendingSelect.evaluate(
        (el) => el.options[el.selectedIndex]?.text || ""
      ).catch(() => "");

      if (currentSelectedText.toLowerCase().includes("selecione")) {
        // Aguarda opções carregarem
        let validLeaf = [];
        for (let w = 0; w < 5; w++) {
          const leafOpts = await pendingSelect.locator("option").evaluateAll((nodes) =>
            nodes.map((n) => ({ value: n.value, text: n.innerText.trim() }))
          ).catch(() => []);
          validLeaf = leafOpts.filter((o) => o.value && !o.text.toLowerCase().includes("selecione"));
          if (validLeaf.length > 0) break;
          await page.waitForTimeout(400);
        }

        if (validLeaf.length > 0) {
          // 1) Tenta achar alguma opção com palavra-chave do título ou da subcategoria pretendida
          // 2) Se não houver match semântico, prefere "Outros"/"Outras" (nunca cair em "Bastões de Caminhada" para fonte/cooler!)
          // 3) Último recurso: primeira opção válida
          const normTitle = normalizeText(`${product.titulo_shopee || ""} ${catParts[catParts.length - 1] || ""}`);
          const titleKeywords = normTitle
            .split(/\s+/)
            .filter((w) => w.length > 3 && !["para", "com", "sem", "sobre", "portatil", "portateis"].includes(w));
          const keywordLeaf =
            validLeaf.find((o) => normTitle.includes(normalizeText(o.text))) ||
            validLeaf.find((o) => {
              const no = normalizeText(o.text);
              return titleKeywords.some((kw) => no.includes(kw));
            });
          const outrosLeaf =
            validLeaf.find((o) => /^outros?$|^outras?$/i.test(normalizeText(o.text))) ||
            validLeaf.find((o) => /\boutros?\b|\boutras?\b/i.test(normalizeText(o.text)));
          const bestLeaf = keywordLeaf || outrosLeaf || validLeaf[0];
          console.log(`  • Selecionando subcategoria final necessária: ${bestLeaf.text}`);
          await pendingSelect.selectOption({ value: bestLeaf.value });
          await page.waitForTimeout(1200);
        } else {
          break;
        }
      } else {
        break;
      }
    }

    // Clicar em "Gerar ficha técnica"
    console.log("⚙️ Gerando Ficha Técnica...");
    await page.waitForTimeout(1000);
    await ensureBluetoothAndRfSetToNo(page); // 1

    // Garante resposta "Não" para campos de Rádio Frequência / Bluetooth / Wi-Fi obrigatórios
    await page.waitForTimeout(1500);
    try {
      const rfLabels = page.locator('label:has-text("bluetoo"), label:has-text("Radio"), label:has-text("Frequência"), label:has-text("Frequencia"), label:has-text("RF")');
      const rfCount = await rfLabels.count();
      for (let r = 0; r < rfCount; r++) {
        const lbl = rfLabels.nth(r);
        if (await lbl.isVisible().catch(() => false)) {
          const parentBox = lbl.locator('xpath=..');
          const sel = parentBox.locator('select').first();
          const inp = parentBox.locator('input').first();
          if (await sel.isVisible().catch(() => false)) {
            await sel.selectOption({ label: "Não" }).catch(() => sel.selectOption("Não").catch(() => {}));
            console.log('  • Informações Obrigatórias (Bluetooth/RF): selecionado "Não"');
          } else if (await inp.isVisible().catch(() => false)) {
            await inp.fill("Não");
            console.log('  • Informações Obrigatórias (Bluetooth/RF): preenchido "Não"');
          }
        }
      }
    } catch (e) {
      console.warn("  ⚠️ Falha ao preencher RF:", e.message);
    }

    const btnFicha = page.locator('button:has-text("Gerar ficha técnica")').first();
    if (await btnFicha.isVisible().catch(() => false)) {
      const waitForDatasheetFields = async (maxChecks = 14) => {
        for (let f = 0; f < maxChecks; f++) {
          const cnt = await page.locator('input[id*="field_"], select[id*="field_"]').count().catch(() => 0);
          if (cnt > 0) return cnt;
          await page.waitForTimeout(500);
        }
        return 0;
      };

      for (let attempt = 1; attempt <= 2; attempt++) {
        let enabled = await btnFicha.isEnabled().catch(() => false);
        for (let w = 0; w < 10 && !enabled; w++) {
          await page.waitForTimeout(500);
          enabled = await btnFicha.isEnabled().catch(() => false);
        }
        if (!enabled) {
          console.warn("  ⚠️ Botão 'Gerar ficha técnica' permaneceu desabilitado, prosseguindo...");
          break;
        }
        await btnFicha.click().catch(() => {});
        const fieldsLoaded = await waitForDatasheetFields(24);
        if (fieldsLoaded > 0) {
          console.log(`  • Ficha técnica gerada com sucesso (${fieldsLoaded} campo(s) carregado(s) na tentativa ${attempt}).`);
          break;
        }
        if (attempt === 1) {
          console.warn("  ⚠️ Ficha técnica demorou/falhou via AJAX na 1ª tentativa. Retentando 'Gerar ficha técnica'...");
          await ensureBluetoothAndRfSetToNo(page);
          await page.waitForTimeout(1000);
        } else {
          console.warn("  ⚠️ Ficha técnica não retornou campos após 2 tentativas.");
        }
      }
    }
  }

  // 7. Preenchimento da Ficha Técnica com Atributos Enriquecidos
  const atributos = product.atributos || {};
  if (Object.keys(atributos).length > 0) {
    // Garantir que as seções de Informações Obrigatórias e Opcionais estejam abertas
    try {
      const sampleOptional = page.locator('input[id*="field_optional_"], select[id*="field_optional_"]').first();
      const isOptVisible = await sampleOptional.isVisible().catch(() => false);
      if (!isOptVisible) {
        console.log("📂 Seção 'Informações opcionais' está recolhida. Expandindo...");
        const optHeader = page.locator('.card-header:has-text("Informações opcionais"), #accordionOptionalAttributes .card-header').first();
        if (await optHeader.isVisible().catch(() => false)) {
          await optHeader.click();
          await page.waitForTimeout(800);
        }
      } else {
        console.log("📂 Seção 'Informações opcionais' já está expandida.");
      }

      const sampleMandatory = page.locator('input[id*="field_mandatory_"], input[id*="field_required_"]').first();
      if ((await sampleMandatory.count().catch(() => 0)) > 0) {
        const isMandVisible = await sampleMandatory.isVisible().catch(() => false);
        if (!isMandVisible) {
          console.log("📂 Seção 'Informações obrigatórias' está recolhida. Expandindo...");
          const mandHeader = page.locator('.card-header:has-text("Informações obrigatórias")').first();
          if (await mandHeader.isVisible().catch(() => false)) {
            await mandHeader.click();
            await page.waitForTimeout(800);
          }
        }
      }
    } catch (e) {
      console.warn("  ⚠️ Falha ao verificar visibilidade das seções da Ficha Técnica:", e.message);
    }

    console.log(`📋 Preenchendo campos da Ficha Técnica (${Object.keys(atributos).length} atributos)...`);

    const normalize = (str) =>
      (str || "")
        .toLowerCase()
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/compimento/g, "comprimento")
        .replace(/[^a-z0-9]/g, "");

    const fichaFields = page.locator('input[id*="field_"], select[id*="field_"]');
    const fCount = await fichaFields.count();

    for (let f = 0; f < fCount; f++) {
      const field = fichaFields.nth(f);
      if (!(await field.isVisible().catch(() => false))) continue;

      const labelText = await field.evaluate((el) => {
        let parent = el.parentElement;
        for (let i = 0; i < 4 && parent; i++) {
          const lbl = parent.querySelector("label");
          if (lbl && lbl.innerText.trim()) return lbl.innerText.trim();
          parent = parent.parentElement;
        }
        return "";
      });

      if (!labelText) continue;
      const normLabel = normalize(labelText);

      // Regra Obrigatória: Contém Bluetooth, Wi-Fi e/ou RF? -> Sempre Não
      if (normLabel.includes("bluetooth") || normLabel.includes("wifi") || normLabel.includes("rf") || normLabel.includes("radiofrequencia")) {
        const tagName = await field.evaluate((el) => el.tagName);
        if (tagName === "SELECT") {
          await field.selectOption({ label: "Não" }).catch(() => field.selectOption("Não").catch(() => field.selectOption("0").catch(() => {})));
        } else {
          await field.fill("Não");
          await field.dispatchEvent('input').catch(() => {});
          await field.dispatchEvent('change').catch(() => {});
        }
        console.log(`  • ${labelText}: Não (Regra RF/Bluetooth Obrigatória)`);
        continue;
      }

      // Prioridade: Regras específicas de campos em branco por categoria (ex: Almofadas)
      const isExplicitlyBlank =
        matchedRule?.blankFields?.some((b) => normLabel === b || normLabel.includes(b)) ||
        (matchedRule?.id === "almofada" && (
          normLabel.includes("quantidadeporpacote") ||
          normLabel.includes("quantidadepacote") ||
          normLabel.includes("estofado") ||
          normLabel.includes("funcionalidades") ||
          normLabel.includes("estilo") ||
          normLabel.includes("produtopersonalizado") ||
          normLabel.includes("instrucoesdecuidados") ||
          normLabel.includes("weave") ||
          normLabel.includes("cushion") ||
          normLabel.includes("montagem")
        ));

      if (isExplicitlyBlank) {
        await field.fill("");
        const fieldId = await field.getAttribute("id");
        if (fieldId) {
          const unitId = fieldId.replace("field_optional_", "unit_");
          const unitSelect = page.locator(`#${unitId}`);
          if (await unitSelect.isVisible().catch(() => false)) {
            await unitSelect.selectOption("").catch(() => {});
          }
        }
        console.log(`  • ${labelText}: [DEIXADO EM BRANCO - REGRA ${matchedRule?.nome || "ESPECÍFICA"}]`);
        continue;
      }

      // Regra 1: "no tamanho do pacote sempre deixar em branco"
      if (normLabel.includes("tamanhodopacote") || normLabel.includes("tamanhopacote") || (normLabel.includes("pacote") && normLabel.includes("tamanho"))) {
        await field.fill("");
        const fieldId = await field.getAttribute("id");
        if (fieldId) {
          const unitId = fieldId.replace("field_optional_", "unit_");
          const unitSelect = page.locator(`#${unitId}`);
          if (await unitSelect.isVisible().catch(() => false)) {
            await unitSelect.selectOption("").catch(() => {});
          }
        }
        console.log(`  • ${labelText}: [DEIXADO EM BRANCO]`);
        continue;
      }

      // Regra 4: "na quantidade por pacote sempre colocar número inteiro, nunca colocar string sempre número"
      if (
        normLabel === "quantidadeporpacote" ||
        normLabel.includes("quantidadeporpacote") ||
        normLabel.includes("quantidadepacote") ||
        (normLabel.includes("quantidade") && normLabel.includes("pacote") && !normLabel.includes("tamanho"))
      ) {
        const rawVal = atributos.quantidade_por_pacote ?? atributos.quantidade_da_embalagem ?? atributos.quantidade ?? 1;
        const intVal = parseInt(String(rawVal).replace(/\D/g, ""), 10) || 1;
        await field.click({ force: true });
        await field.fill(String(intVal));
        console.log(`  • ${labelText}: ${intVal} (número inteiro)`);
        continue;
      }

      // Regra 5: "quantidade da embalagem" também sempre como número inteiro
      if (
        normLabel === "quantidadedaembalagem" ||
        normLabel.includes("quantidadedaembalagem") ||
        (normLabel.includes("quantidade") && normLabel.includes("embalagem"))
      ) {
        const rawVal = atributos.quantidade_da_embalagem ?? atributos.quantidade_por_pacote ?? atributos.quantidade ?? 1;
        const intVal = parseInt(String(rawVal).replace(/\D/g, ""), 10) || 1;
        await field.click({ force: true });
        await field.fill(String(intVal));
        console.log(`  • ${labelText}: ${intVal} (número inteiro)`);
        continue;
      }

      // Regra: Blusa Cropped (sempre 'Não' para camisas)
      if (normLabel.includes("blusacropped") || normLabel.includes("cropped")) {
        const cropVal = atributos.blusa_cropped || "Não";
        const tagName = await field.evaluate((el) => el.tagName);
        if (tagName === "SELECT") {
          await field.selectOption({ label: cropVal }).catch(() => field.selectOption(cropVal).catch(() => {}));
        } else {
          await field.fill(cropVal);
        }
        console.log(`  • ${labelText}: ${cropVal}`);
        continue;
      }

      // Regra: Plus Size ('Não' por padrão para modelagem regular feminina)
      if (normLabel.includes("plussize")) {
        const psVal = atributos.plus_size || "Não";
        const tagName = await field.evaluate((el) => el.tagName);
        if (tagName === "SELECT") {
          await field.selectOption({ label: psVal }).catch(() => field.selectOption(psVal).catch(() => {}));
        } else {
          await field.fill(psVal);
        }
        console.log(`  • ${labelText}: ${psVal}`);
        continue;
      }

      // Regra: Pequeno / Estações do ano / Comprimento da parte de cima: deixar em branco por padrão
      if (normLabel === "pequeno" || normLabel.includes("estacoesdoano") || normLabel.includes("comprimentodapartedecima")) {
        const customVal = atributos[normLabel] || "";
        if (customVal) {
          await field.fill(customVal);
          console.log(`  • ${labelText}: ${customVal}`);
        } else {
          await field.fill("");
          console.log(`  • ${labelText}: [DEIXADO EM BRANCO]`);
        }
        continue;
      }

      // Regra Infantil: Se for roupa infantil (Moda Infantil), deixar em branco: Gola, Compimento da Manga, Dimensões do Produto, Idade recomendada
      const isProductInfantil = resolvedCategory && resolvedCategory.includes("Moda Infantil");
      if (isProductInfantil) {
        if (
          normLabel === "gola" ||
          normLabel.includes("compimentodamanga") ||
          normLabel.includes("comprimentodamanga") ||
          normLabel.includes("idaderecomendada") ||
          normLabel.includes("dimensoesdoproduto")
        ) {
          await field.fill("");
          console.log(`  • ${labelText}: [DEIXADO EM BRANCO - Padrão Infantil]`);
          continue;
        }
      }

      // Regra Geral: Dimensões do produto e Idade recomendada deixar em branco a menos que fornecido explicitamente
      if (normLabel.includes("idaderecomendada") || normLabel.includes("dimensoesdoproduto")) {
        const customVal = atributos[normLabel] || "";
        if (customVal) {
          await field.fill(customVal);
          console.log(`  • ${labelText}: ${customVal}`);
        } else {
          await field.fill("");
          console.log(`  • ${labelText}: [DEIXADO EM BRANCO]`);
        }
        continue;
      }

      // Regra Modelo na Ficha Técnica: NUNCA colocar o SKU; colocar a palavra-chave core
      if (normLabel === "modelo") {
        let modelVal = atributos.modelo || product.modelo || "";
        const isSkuFormat = /^[A-Z0-9_\-]{4,15}$/i.test(modelVal) && (modelVal === product.sku || modelVal === product.parent_sku);
        if (!modelVal || isSkuFormat || modelVal === "N/A" || modelVal === "Multi-Modelos") {
          modelVal = isCamisa ? (product.titulo_shopee?.toLowerCase().includes("baby") ? "Baby Look UV50+" : "Manga Longa UV50+") : generateFriendlyModel(product.sku, product.titulo_shopee, atributos.estampa, "");
        }
        if (modelVal) {
          await field.fill(modelVal);
          console.log(`  • ${labelText} (Ficha Técnica): ${modelVal}`);
          continue;
        }
      }

      for (const [attrKey, attrVal] of Object.entries(atributos)) {
        const normKey = normalize(attrKey);
        if (normLabel.includes(normKey) || normKey.includes(normLabel)) {
          // Se for tamanho do pacote, ignorar
          if (normKey.includes("tamanhodopacote") || normKey.includes("tamanhopacote")) {
            await field.fill("");
            console.log(`  • ${labelText}: [DEIXADO EM BRANCO]`);
            break;
          }

          // Regra 2: "no comprimento colocar somente o número e selecionar 'cm' na escala ao lado" (NÃO aplicar para manga!)
          if ((normLabel.includes("comprimento") || normKey.includes("comprimento")) && !normLabel.includes("manga") && !normKey.includes("manga")) {
            const numStr = String(attrVal).replace(",", ".").match(/[\d.]+/)?.[0] || String(attrVal);
            await field.fill(numStr);
            console.log(`  • ${labelText}: ${numStr} (somente o número)`);

            const fieldId = await field.getAttribute("id");
            if (fieldId) {
              const unitId = fieldId.replace("field_optional_", "unit_");
              const unitSelect = page.locator(`#${unitId}`);
              if (await unitSelect.isVisible().catch(() => false)) {
                await unitSelect.selectOption("cm").catch(() => {});
                console.log(`    ↳ Escala de Comprimento selecionada: "cm"`);
              }
            }
            break;
          }

          // Regra 3: "no campo 'Peso do Produto' sempre aproxima para o peso mais proximo que estiver na pré seleção"
          if (normLabel.includes("pesodoproduto") || normKey.includes("pesodoproduto")) {
            const closestWeight = getClosestShopeeWeight(attrVal);
            await field.click({ force: true });
            await field.fill(closestWeight);
            await page.waitForTimeout(400);
            const ttOption = page.locator(`.tt-suggestion:has-text("${closestWeight}")`).first();
            if (await ttOption.isVisible().catch(() => false)) {
              await ttOption.click();
            } else {
              await field.press("Enter");
            }
            console.log(`  • ${labelText}: ${attrVal} -> aproximado para pré-seleção: "${closestWeight}"`);
            break;
          }

          // Regra 4: "quantidade por pacote sempre número inteiro"
          if (normLabel.includes("quantidadeporpacote") || normKey.includes("quantidadeporpacote")) {
            const intVal = parseInt(String(attrVal).replace(/\D/g, ""), 10) || 1;
            await field.fill(String(intVal));
            console.log(`  • ${labelText}: ${intVal} (número inteiro)`);
            break;
          }

          const tagName = await field.evaluate((el) => el.tagName);
          if (tagName === "SELECT") {
            const valStr = String(attrVal);
            let matched = false;
            try {
              await field.selectOption({ label: valStr });
              matched = true;
            } catch {
              try {
                await field.selectOption(valStr);
                matched = true;
              } catch {
                const options = await field.locator('option').all();
                for (const opt of options) {
                  const optText = (await opt.innerText()).trim();
                  if (normalize(optText) === normalize(valStr)) {
                    const optVal = await opt.getAttribute('value');
                    await field.selectOption(optVal);
                    matched = true;
                    break;
                  }
                }
              }
            }
            if (!matched) {
              console.warn(`  ⚠️ Campo '${labelText}': valor '${valStr}' não encontrado entre as opções disponíveis do formulário.`);
            }
                    } else {
            await field.click().catch(() => {});
            await field.fill(String(attrVal));
            await field.dispatchEvent('input').catch(() => {});
            await field.dispatchEvent('change').catch(() => {});
            await field.evaluate((el) => el.blur()).catch(() => {});
          }
          console.log(`  • ${labelText}: ${attrVal}`);
          break;
        }
      }
    }

    // Verificação de garantia extra para Quantidade por Pacote
    try {
      const qppInputs = page.locator('label:has-text("Quantidade por Pacote")').locator('xpath=..//input');
      const qppCount = await qppInputs.count();
      for (let i = 0; i < qppCount; i++) {
        const inp = qppInputs.nth(i);
        const currVal = (await inp.inputValue().catch(() => "")) || "";
        if (!currVal.trim()) {
          const rawVal = atributos.quantidade_por_pacote ?? 1;
          const intVal = parseInt(String(rawVal).replace(/\D/g, ""), 10) || 1;
          await inp.fill(String(intVal));
          console.log(`  • [Garantia] Quantidade por Pacote preenchido com: ${intVal}`);
        }
      }
    } catch (_) {}
  }

  await ensureBluetoothAndRfSetToNo(page); // 2
  // 8. Upload de Fotos Gerais do Produto (Imagens Gerais Shopee - Capa e Galeria)
  console.log(`📸 Configurando Imagens Gerais do produto (Capa e Galeria)...`);
  const generalImagesContainer = page.locator('#parent_images');
  const generalDropzone = page.locator('#list_image');
  
  if (await generalImagesContainer.count() > 0) {
    let generalCount = await generalImagesContainer.locator('.m-portlet--sortable').count();
    console.log(`  • Imagens gerais existentes: ${generalCount}`);

    const generalPhotos = (Array.isArray(imageFiles) && imageFiles.length > 0)
      ? imageFiles.filter(f => existsSync(f))
      : (Array.isArray(product.imagens) ? product.imagens.filter(f => existsSync(f)) : []);

    if (generalCount > 0 && generalPhotos.length > 0) {
      console.log(`  • Limpando ${generalCount} foto(s) geral(is) pré-carregada(s) no Magis5 para priorizar galeria oficial...`);
      generalCount = await clearMagis5ImageContainer(page, generalImagesContainer);
    }

    if (generalCount === 0 && generalPhotos.length > 0) {
      const photosToUpload = generalPhotos.slice(0, 9);
      console.log(`  • Enviando ${photosToUpload.length} foto(s) para a Galeria Geral Shopee: ${photosToUpload.map(p => path.basename(p)).join(', ')}`);
      for (let g = 0; g < photosToUpload.length; g++) {
        const photoPath = photosToUpload[g];
        try {
          const uploadedOk = await uploadFileToDropzone(page, generalDropzone, photoPath, {
            listContainer: generalImagesContainer,
            fallbackInputIndex: 0,
            waitMs: 1600,
          });
          if (!uploadedOk) {
            console.warn(`  ⚠️ Upload da imagem geral ${g + 1} (${path.basename(photoPath)}) não confirmou miniatura no container.`);
          }
        } catch (err) {
          console.warn(`  ⚠️ Falha ao subir imagem geral ${g + 1} (${path.basename(photoPath)}): ${err.message}`);
        }
      }
    }
    const finalGenCount = await generalImagesContainer.locator('.m-portlet--sortable').count();
    console.log(`  ✓ Total de Imagens Gerais do produto = ${finalGenCount}/9 foto(s).`);
  }

  // 9. Configuração das Variações
  console.log(`🎨 Configurando seção de Variações...`);

  const hasMultiAttributes = product.is_multi_model || (Array.isArray(product.atributos_magis5) && product.atributos_magis5.length > 1);
  let variationsToCreate = [];

  if (hasMultiAttributes) {
    const attrConfigs = product.atributos_magis5 || [
      {
        nome: "Modelo",
        valores: Array.from(new Set(product.variacoes.map(v => v.modelo_nome || v.modelo))).filter(Boolean),
      },
      {
        nome: "Tamanho",
        valores: Array.from(new Set(product.variacoes.map(v => v.tamanho))).filter(Boolean),
      },
    ];

    console.log(`  • Modo Multi-Atributos detectado (${attrConfigs.length} atributos: ${attrConfigs.map(a => a.nome).join(" x ")})`);

    // 1º Atributo: Modelo (com nomes comerciais, nunca SKU)
    const firstAttr = attrConfigs[0];
    const attrInput0 = page.locator('input#attribute, input[placeholder*="Cor, Tamanho"]').first();
    if (await attrInput0.isVisible().catch(() => false)) {
      await attrInput0.fill(firstAttr.nome || 'Modelo');
      console.log(`  • 1º Atributo definido como: "${firstAttr.nome || 'Modelo'}"`);
      await page.waitForTimeout(300);
    }

    const tagifyInput0 = page.locator('.tagify__input').first();
    if (await tagifyInput0.isVisible().catch(() => false)) {
      for (const val of firstAttr.valores) {
        console.log(`    - Inserindo modelo comercial: "${val}"`);
        await tagifyInput0.click();
        await page.keyboard.type(val);
        await page.keyboard.press('Enter');
        await page.waitForTimeout(200);
      }
    }

    // 2º Atributo (apenas se o produto possuir 2 atributos, ex: Modelo + Tamanho; Bandanas têm apenas 1 atributo: Modelo)
    const secondAttr = attrConfigs[1];
    const hasSecondAttr = Boolean(secondAttr && Array.isArray(secondAttr.valores) && secondAttr.valores.length > 0);
    if (hasSecondAttr) {
      // Clica em "+ Adicionar atributo" para abrir a 2ª linha
      const addAttrBtn = page.locator('a:has-text("Adicionar atributo"), button:has-text("Adicionar atributo")').first();
      if (await addAttrBtn.isVisible().catch(() => false)) {
        console.log('  • Clicando em "+ Adicionar atributo"...');
        await addAttrBtn.click();
        await page.waitForTimeout(600);
      }

      const attrInput1 = page.locator('input#attribute, input[placeholder*="Cor, Tamanho"]').nth(1);
      if (await attrInput1.isVisible().catch(() => false)) {
        await attrInput1.fill(secondAttr.nome || 'Tamanho');
        console.log(`  • 2º Atributo definido como: "${secondAttr.nome || 'Tamanho'}"`);
        await page.waitForTimeout(300);
      }

      const tagifyInput1 = page.locator('.tagify__input').nth(1);
      if (await tagifyInput1.isVisible().catch(() => false)) {
        for (const val of secondAttr.valores) {
          console.log(`    - Inserindo tamanho: "${val}"`);
          await tagifyInput1.click();
          await page.keyboard.type(val);
          await page.keyboard.press('Enter');
          await page.waitForTimeout(200);
        }
      }
    }

    // Carrega mapa de Códigos Sankhya das planilhas importadas
    const sankhyaMap = loadSankhyaCodeMap();

    // Lista de variações para preenchimento de SKU Sankhya
    variationsToCreate = product.variacoes.map((v) => {
      const vSku = String(v.sku || '').trim().toUpperCase();
      const resolvedSankhya = (v.cod_sankhya && /^\d+$/.test(String(v.cod_sankhya).trim()))
        ? String(v.cod_sankhya).trim()
        : (sankhyaMap[vSku] || (product.cod_sankhya && /^\d+$/.test(String(product.cod_sankhya).trim()) ? String(product.cod_sankhya).trim() : ''));

      const defaultVarName = hasSecondAttr
        ? `${v.modelo_nome || v.modelo} - ${v.tamanho}`
        : `${v.modelo_nome || v.modelo || vSku}`;

      return {
        nome: String(v.nome || defaultVarName).trim(),
        sku: vSku,
        cod_sankhya: resolvedSankhya || vSku,
        preco: v.preco_sem_promocao ?? product.preco_sem_promocao ?? product.preco?.preco_sem_promocao ?? v.preco_atual ?? 0,
        foto: v.imagens?.[0] || '',
      };
    });
  } else {
    // Modo 1 atributo clássico
    const sankhyaMap = loadSankhyaCodeMap();
    const attrInput = page.locator('#attribute');
    if (await attrInput.isVisible().catch(() => false)) {
      const isSizeVar = isCamisa || (Array.isArray(product.variacoes) && product.variacoes.some(v => /^(?:pp|p|m|g|gg|g[1-5]|xxg|exg|egg|xg|eg|\d{2}\/\d{2})$/i.test(v.nome || "")));
      const attrName = isSizeVar ? "Tamanho" : "modelo";
      await attrInput.fill(attrName);
      console.log(`  • Atributo definido como: "${attrName}"`);
      await page.waitForTimeout(300);
    }

    if (Array.isArray(product.variacoes) && product.variacoes.length > 0) {
      variationsToCreate = product.variacoes.map((v) => {
        const vSku = String(v.sku || '').trim().toUpperCase();
        const resolvedSankhya = (v.cod_sankhya && /^\d+$/.test(String(v.cod_sankhya).trim()))
          ? String(v.cod_sankhya).trim()
          : (sankhyaMap[vSku] || (product.cod_sankhya && /^\d+$/.test(String(product.cod_sankhya).trim()) ? String(product.cod_sankhya).trim() : ''));

        return {
          nome: String(v.nome || v.sku?.replace(product.sku + '_', '') || v.sku || 'Padrão').trim(),
          sku: vSku,
          cod_sankhya: resolvedSankhya || vSku,
          preco: v.preco_sem_promocao ?? product.preco_sem_promocao ?? product.preco?.preco_sem_promocao ?? v.preco_atual ?? v.preco_com_promocao ?? 0,
        };
      });
    } else {
      const pSku = String(product.sku || '').trim().toUpperCase();
      const resolvedSankhya = (product.cod_sankhya && /^\d+$/.test(String(product.cod_sankhya).trim()))
        ? String(product.cod_sankhya).trim()
        : (sankhyaMap[pSku] || pSku);

      variationsToCreate = [
        {
          nome: String(product.modelo || 'Padrão').trim(),
          sku: pSku,
          cod_sankhya: resolvedSankhya,
          preco: product.preco_sem_promocao ?? product.preco?.preco_sem_promocao ?? product.preco_atual ?? product.preco_com_promocao ?? 0,
        },
      ];
    }

    const tagifyInput = page.locator('.input-tags, [id^="variationTagify"], .tagify__input').first();
    if (await tagifyInput.isVisible().catch(() => false)) {
      for (const v of variationsToCreate) {
        console.log(`  • Inserindo variação: "${v.nome}"`);
        await tagifyInput.click();
        await page.keyboard.type(v.nome);
        await page.keyboard.press('Enter');
        await page.waitForTimeout(300);
      }
    }
  }

  // Clica em "Gerar lista de variações"
  console.log('⚙️ Clicando em "Gerar lista de variações"...');
  const btnGenVar = page.locator('button:has-text("Gerar lista de variações")');
  if (await btnGenVar.isVisible().catch(() => false)) {
    await btnGenVar.click();
    await page.waitForTimeout(3000);
  }

  // Preenche preço geral no cabeçalho e marca "Mesmo preço para todas variações"
  const targetCommonPrice = variationsToCreate[0]?.preco || product.preco_sem_promocao || product.preco?.preco_sem_promocao || 0;
  if (targetCommonPrice > 0) {
    const priceNum = typeof targetCommonPrice === 'number' ? targetCommonPrice : parseFloat(String(targetCommonPrice).replace(',', '.'));
    const cents = Math.round(priceNum * 100).toString();
    const commonPriceEl = page.locator('#commonVariationPrice');
    if (await commonPriceEl.isVisible().catch(() => false)) {
      await commonPriceEl.scrollIntoViewIfNeeded();
      await commonPriceEl.click({ force: true });
      await commonPriceEl.pressSequentially(cents, { delay: 50 });
      await page.waitForTimeout(300);
      console.log(`  • Preço de venda geral preenchido no cabeçalho (sem promoção): R$ ${priceNum.toFixed(2)}`);
    }

    const samePriceCheckbox = page.locator('.checkbox:has-text("Mesmo preço para todas variações") input[type="checkbox"], label:has-text("Mesmo preço para todas variações") input[type="checkbox"]').first();
    if (await samePriceCheckbox.isVisible().catch(() => false)) {
      const isChecked = await samePriceCheckbox.isChecked().catch(() => false);
      if (!isChecked) {
        await samePriceCheckbox.check({ force: true }).catch(async () => {
          await page.locator('label:has-text("Mesmo preço para todas variações")').first().click().catch(() => {});
        });
        console.log('  • Caixinha "Mesmo preço para todas variações" selecionada.');
      }
    } else {
      const samePriceLabel = page.locator('label:has-text("Mesmo preço para todas variações"), .checkbox:has-text("Mesmo preço para todas variações")').first();
      if (await samePriceLabel.isVisible().catch(() => false)) {
        await samePriceLabel.click().catch(() => {});
        console.log('  • Label "Mesmo preço para todas variações" clicado.');
      }
    }
    await page.waitForTimeout(500);
  }

  // Preenche o código do Sankhya no campo SKU da variação gerada
  for (let i = 0; i < variationsToCreate.length; i++) {
    const v = variationsToCreate[i];
    const skuInput = page.locator(`#variationSKU-${i}`);
    if (await skuInput.isVisible().catch(() => false)) {
      let rawCandidate = (v.cod_sankhya && /^\d{1,16}$/.test(String(v.cod_sankhya).trim()))
        ? String(v.cod_sankhya).trim()
        : ((product.cod_sankhya && /^\d{1,16}$/.test(String(product.cod_sankhya).trim()))
          ? String(product.cod_sankhya).trim()
          : (v.sku || product.sku || ""));
      const skuVal = String(rawCandidate).trim().slice(0, 16);
      if (skuVal) {
        await skuInput.scrollIntoViewIfNeeded();
        await skuInput.fill(skuVal);
        // Dispara change + blur imediatamente em cada variação (crítico para produtos de 1 variação,
        // onde nenhum campo subsequente tirava o foco de #variationSKU-0 até o momento do upload/Salvar!)
        await skuInput.dispatchEvent("input").catch(() => {});
        await skuInput.dispatchEvent("change").catch(() => {});
        await skuInput.evaluate((el) => el.blur()).catch(() => {});
        console.log(`  • Variação ${i} (${v.nome}): SKU preenchido com código do Sankhya/SKU: "${skuVal}"`);
        await page.waitForTimeout(500);
      }
    }

    // Garante preço preenchido na linha
    const pInput = page.locator(`#variationPrice-${i}`);
    if (await pInput.isVisible().catch(() => false)) {
      const curPrice = await pInput.inputValue();
      if (!curPrice || curPrice.includes("0,00") || curPrice.includes("0.00")) {
        const priceNum = typeof v.preco === 'number' ? v.preco : parseFloat(String(v.preco).replace(',', '.'));
        const cents = Math.round(priceNum * 100).toString();
        await pInput.scrollIntoViewIfNeeded();
        await pInput.click({ force: true });
        await pInput.pressSequentially(cents, { delay: 50 });
        await page.waitForTimeout(200);
      }
    }

    // Garante estoque preenchido na linha se o campo for editável
    const stockInput = page.locator(`#variationStock-${i}`);
    if (await stockInput.isVisible().catch(() => false)) {
      const isEnabled = await stockInput.isEnabled().catch(() => false);
      if (isEnabled) {
        const curStock = await stockInput.inputValue().catch(() => "0");
        if (!curStock || curStock === "0") {
          const rawStock = v.estoque ?? v.qtd ?? v.saldo ?? 10;
          const targetStock = parseInt(String(rawStock).replace(/\D/g, ""), 10) || 10;
          await stockInput.scrollIntoViewIfNeeded();
          await stockInput.fill(String(targetStock));
          console.log(`  • Variação ${i} (${v.nome}): Estoque inicial definido como: ${targetStock}`);
          await page.waitForTimeout(200);
        }
      } else {
        console.log(`  • Variação ${i} (${v.nome}): Campo de estoque desabilitado pelo Magis5 (gerenciado por integração).`);
      }
    }
  }

  // Sanitização estrita dos campos SKU de variação: garante apenas o código Sankhya limpo e dispara blur
  await page.evaluate(({ expectedList, fallbackCod, fallbackSku }) => {
    expectedList.forEach((v, idx) => {
      const el = document.querySelector(`#variationSKU-${idx}`);
      const rawCandidate = (v.cod_sankhya && /^\d{1,16}$/.test(String(v.cod_sankhya).trim()))
        ? String(v.cod_sankhya).trim()
        : ((fallbackCod && /^\d{1,16}$/.test(String(fallbackCod).trim()))
          ? String(fallbackCod).trim()
          : (v.sku || fallbackSku || ""));
      const cleanCod = String(rawCandidate).trim().slice(0, 16);
      if (el && cleanCod) {
        if (el.value !== cleanCod) {
          el.value = cleanCod;
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
        }
        el.blur();
      }
    });
  }, { expectedList: variationsToCreate, fallbackCod: product.cod_sankhya || "", fallbackSku: product.sku || "" });

  // Aguarda o AJAX assíncrono do Magis5 importar eventuais fotos antigas da variação ANTES de limparmos e enviarmos 1/1
  await page.waitForTimeout(3500);
  await page.waitForLoadState("networkidle", { timeout: 5000 }).catch(() => {});

  // 10. Imagens das Variações (Shopee exige estritamente no máximo 1 foto por modelo)
  console.log(`🖼️ Configurando fotos das variações...`);

  const varImagesLists = page.locator('#parent_images_variation');
  const dropzones = page.locator('#list_variation_image');
  const totalDropzones = await varImagesLists.count();
  console.log(`  • Detectadas ${totalDropzones} seção(ões) de imagens de variação.`);

  const itemsToUploadPhotos = product.is_multi_model && Array.isArray(product.modelos_info)
    ? product.modelos_info
    : variationsToCreate.slice(0, totalDropzones);

  const resolvedVarPhotos = [];
  for (let i = 0; i < Math.min(totalDropzones, itemsToUploadPhotos.length); i++) {
    const item = itemsToUploadPhotos[i];
    const listEl = varImagesLists.nth(i);
    const dz = dropzones.nth(i);
    const varPhoto = item.foto ? await ensure1x1Image(item.foto) : await resolveVariationImage(product, item, imageFiles);
    resolvedVarPhotos[i] = varPhoto;

    if (await listEl.count() > 0) {
      let currentCount = await listEl.locator('.m-portlet--sortable').count();
      const itemName = item.nome || item.sku || i;
      console.log(`  • Variação/Modelo ${i} (${itemName}): ${currentCount} foto(s) detectada(s).`);

      if (currentCount > 0) {
        console.log(`  • Limpando ${currentCount} foto(s) existentes da variação ${i} para padronizar com a 1ª foto...`);
        currentCount = await clearMagis5ImageContainer(page, listEl);
      }

      if (currentCount === 0 && varPhoto && existsSync(varPhoto)) {
        console.log(`  • Variação/Modelo ${i} (${itemName}): Enviando foto oficial: ${path.basename(varPhoto)}`);
        try {
          const uploadedOk = await uploadFileToDropzone(page, dz, varPhoto, {
            listContainer: listEl,
            fallbackInputIndex: i + 1,
            waitMs: 2000,
          });
          if (!uploadedOk) {
            console.warn(`  ⚠️ Upload da foto da variação ${i} (${itemName}) não confirmou miniatura no container.`);
          }
        } catch (err) {
          console.warn(`  ⚠️ Falha no upload da foto da variação ${i} (${itemName}): ${err.message}`);
        }
      }

      const finalCount = await listEl.locator('.m-portlet--sortable').count();
      console.log(`  ✓ Variação/Modelo ${i} (${itemName}): Total parcial = ${finalCount}/1 foto(s).`);
    }
  }

  // 10.1 Guarda Final Pré-Salvar / Pré-DryRun:
  // Garante que nenhum AJAX tardio do Magis5:
  //   (a) injetou fotos extras nas variações (ex: 5/1 ou 3/1 que bloqueia o Salvar),
  //   (b) sobrescreveu/concatenou o #title acima do limite oficial do perfil,
  //   (c) deixou a Ficha Técnica vazia por timeout de rede.
  await page.waitForTimeout(1800);
  await page.waitForLoadState("networkidle", { timeout: 3500 }).catch(() => {});

  for (let i = 0; i < Math.min(totalDropzones, itemsToUploadPhotos.length); i++) {
    const listEl = varImagesLists.nth(i);
    const dz = dropzones.nth(i);
    const varPhoto = resolvedVarPhotos[i];
    if ((await listEl.count().catch(() => 0)) > 0) {
      let countNow = await listEl.locator('.m-portlet--sortable').count().catch(() => 0);
      if (countNow > 1) {
        console.warn(`  ⚠️ [GUARDA 1/1] AJAX tardio do Magis5 injetou fotos extras na variação ${i} (${countNow}/1). Limpando e padronizando para 1/1...`);
        await clearVariationContainer(listEl);
        if (varPhoto && existsSync(varPhoto)) {
          await uploadFileToDropzone(page, dz, varPhoto, {
            listContainer: listEl,
            fallbackInputIndex: i + 1,
            waitMs: 2000,
          }).catch(() => {});
        }
        // Caso ainda haja >1 miniatura, remove as excedentes do fim até restar estritamente 1
        let safety = 0;
        while ((await listEl.locator('.m-portlet--sortable').count().catch(() => 0)) > 1 && safety < 10) {
          safety++;
          const lastDel = listEl.locator('.btn-light-danger, button:has(i.flaticon-delete)').last();
          if (!(await lastDel.isVisible().catch(() => false))) break;
          await lastDel.click({ force: true }).catch(() => {});
          await page.waitForTimeout(300);
          const swalConfirm = page.locator('.swal2-confirm');
          if (await swalConfirm.isVisible().catch(() => false)) {
            await swalConfirm.click().catch(() => {});
            await page.waitForTimeout(300);
          }
        }
        countNow = await listEl.locator('.m-portlet--sortable').count().catch(() => 0);
        console.log(`  ✓ [GUARDA 1/1] Variação ${i} normalizada para ${countNow}/1 foto(s).`);
      } else if (countNow === 0 && varPhoto && existsSync(varPhoto)) {
        await uploadFileToDropzone(page, dz, varPhoto, {
          listContainer: listEl,
          fallbackInputIndex: i + 1,
          waitMs: 2000,
        }).catch(() => {});
      }
    }
  }

  const finalTitleEl = page.locator('#title');
  if (await finalTitleEl.isVisible().catch(() => false)) {
    const curVal = await finalTitleEl.inputValue().catch(() => "");
    if (!curVal || curVal.trim() === "" || curVal.length > maxShopeeTitleLen || curVal.trim() !== safeShopeeTitle) {
      console.log(`  ⚠️ [GUARDA TÍTULO] Ajustando #title de "${curVal}" (${curVal.length} carac) -> "${safeShopeeTitle}" (${safeShopeeTitle.length} carac)`);
      await finalTitleEl.click({ force: true }).catch(() => {});
      await finalTitleEl.fill("").catch(() => {});
      await finalTitleEl.fill(safeShopeeTitle);
      await finalTitleEl.dispatchEvent('input').catch(() => {});
      await finalTitleEl.dispatchEvent('change').catch(() => {});
      await finalTitleEl.evaluate((el) => el.blur()).catch(() => {});
      await page.waitForTimeout(500);
    }
  }

  if (resolvedCategory) {
    const dsCount = await page.locator('input[id*="field_"], select[id*="field_"]').count().catch(() => 0);
    if (dsCount === 0) {
      const btnFichaRetry = page.locator('button:has-text("Gerar ficha técnica")').first();
      if ((await btnFichaRetry.isVisible().catch(() => false)) && (await btnFichaRetry.isEnabled().catch(() => false))) {
        console.warn("  ⚠️ [GUARDA FICHA TÉCNICA] Nenhum atributo carregado; acionando 'Gerar ficha técnica' antes de prosseguir...");
        await btnFichaRetry.click().catch(() => {});
        for (let f = 0; f < 14; f++) {
          if ((await page.locator('input[id*="field_"], select[id*="field_"]').count().catch(() => 0)) > 0) break;
          await page.waitForTimeout(500);
        }
        await ensureBluetoothAndRfSetToNo(page);
      }
    }
  }

  // 11. Modo Dry-Run vs Publicação Real
  const timestamp = Date.now();
  if (dryRun) {
    const screenshotPath = join(SCREENSHOTS_DIR, `dryrun-${sku}-${timestamp}.png`);
    await page.screenshot({ path: screenshotPath, fullPage: true });
    console.log(`\n🛡️ [DRY-RUN] Simulação concluída com sucesso!`);
    console.log(`📸 Screenshot comprobatório salvo em: ${screenshotPath}`);
    return {
      success: true,
      dryRun: true,
      screenshot: screenshotPath,
      sku,
    };
  }

  // Patch de proteção contra o bug de RegExp do Magis5 comum.js (RangeError: Maximum call stack size exceeded em isBase64 ao serializar imagens)
  await page.evaluate(() => {
    window.isBase64 = function(e, n) {
      if (typeof e !== 'string') return false;
      if (!e) return !(n && n.allowEmpty === false);
      if (e.startsWith('data:')) {
        const commaIdx = e.indexOf(',');
        if (commaIdx === -1) return false;
        const header = e.slice(0, commaIdx);
        if (!header.includes(';base64')) return false;
        const data = e.slice(commaIdx + 1);
        return data.length % 4 === 0 && !/[^A-Za-z0-9+/=]/.test(data);
      }
      return e.length % 4 === 0 && !/[^A-Za-z0-9+/=]/.test(e);
    };
  }).catch(() => {});

  // Salvamento do Rascunho no Magis5
  console.log("💾 Clicando no botão Salvar para gravar o rascunho no Magis5...");
  const saveBtn = page.locator('button:has-text("Salvar")').first();
  await saveBtn.scrollIntoViewIfNeeded().catch(() => {});
  await page.waitForTimeout(500);

  // Checagem de campos com erro de validação HTML5 antes de clicar
  const preInvalid = await page.evaluate(() => {
    return Array.from(document.querySelectorAll(':invalid, .is-invalid, input[aria-invalid="true"]')).map(el => ({
      tag: el.tagName, id: el.id, name: el.name, msg: el.validationMessage, html: el.outerHTML.slice(0, 120)
    }));
  }).catch(() => []);
  if (preInvalid.length > 0) {
    console.log("  ⚠️ [VALIDAÇÃO PRÉ-SALVAR] Campos inválidos:", JSON.stringify(preInvalid));
  }

  // Diagnóstico detalhado das validações internas do Magis5
  const diag = await page.evaluate(() => {
    const v = window.variations;
    const res = {};
    try { res.validarCampos = typeof validarCampos === 'function' ? validarCampos() : 'N/A'; } catch (e) { res.validarCamposErr = e.message; }
    try { res.verifyRequiredField = typeof verifyRequiredField === 'function' ? verifyRequiredField("[data-required-field]") : 'N/A'; } catch (e) { res.verifyRequiredFieldErr = e.message; }
    try { res.valMkts = v && typeof v.validateSelectedMarketplacesAndCategories === 'function' ? v.validateSelectedMarketplacesAndCategories() : 'N/A'; } catch (e) { res.valMktsErr = e.message; }
    try { res.valDataSheet = v && typeof v.validateRequiredDataSheetFields === 'function' ? v.validateRequiredDataSheetFields() : 'N/A'; } catch (e) { res.valDataSheetErr = e.message; }
    try { res.valVars = v && typeof v.validateVariationsRequiredFields === 'function' ? v.validateVariationsRequiredFields() : 'N/A'; } catch (e) { res.valVarsErr = e.message; }
    try {
      if (v && typeof v.buildFormPayload === 'function') {
        const p = v.buildFormPayload();
        res.payloadOk = true;
        res.imagesCount = p?.images ? p.images.length : 0;
        res.variationsCount = p?.variations ? p.variations.length : 0;
      }
    } catch (e) {
      res.payloadError = e.message;
      res.payloadStack = e.stack;
    }
    return res;
  }).catch((e) => ({ evalErr: e.message }));
  console.log("  🔍 [DIAGNÓSTICO VUE/MAGIS5]:", JSON.stringify(diag));

  serverInsertOk = false;
  lastServerInsertError = "";

  // Executa o salvamento acionando handleSubmitForm do Vue; só clica em Salvar como fallback se não disparar
  let triggeredViaVue = false;
  try {
    triggeredViaVue = await page.evaluate(() => {
      if (window.variations && typeof window.variations.handleSubmitForm === 'function') {
        window.variations.handleSubmitForm();
        return true;
      }
      return false;
    });
  } catch (err) {
    console.warn("  ⚠️ Erro ao chamar window.variations.handleSubmitForm():", err.message);
  }

  if (triggeredViaVue) {
    await page.waitForTimeout(1500);
  }

  if (!triggeredViaVue || (!serverInsertOk && !lastServerInsertError && page.url().includes("variation.php"))) {
    try {
      await saveBtn.click({ force: true });
    } catch {
      await page.evaluate(() => {
        const btns = Array.from(document.querySelectorAll('button'));
        const btn = btns.find(b => b.innerText && b.innerText.includes('Salvar'));
        if (btn) btn.click();
      }).catch(() => {});
    }
  }

  const capturedToastSet = new Set();
  const collectVisibleAlerts = async () => {
    const texts = await page
      .locator('.toast-message, .toast, .swal2-html-container, .swal2-title, .alert-danger, .invalid-feedback')
      .evaluateAll((els) =>
        els
          .filter((el) => {
            const st = window.getComputedStyle(el);
            return st && st.display !== "none" && st.visibility !== "hidden";
          })
          .map((e) => (e.innerText || "").trim())
          .filter(Boolean)
      )
      .catch(() => []);
    for (const t of texts) {
      if (!t.includes("algumas contas não permitem definir preços diferentes")) {
        capturedToastSet.add(t);
      }
    }
  };

  await page.waitForTimeout(1000);
  await collectVisibleAlerts();

  const postInvalid = await page.evaluate(() => {
    return Array.from(document.querySelectorAll(':invalid, .is-invalid, input[aria-invalid="true"], .has-error, .text-danger')).map(el => ({
      tag: el.tagName, id: el.id, name: el.name, msg: el.validationMessage || el.innerText, html: el.outerHTML.slice(0, 120)
    }));
  }).catch(() => []);
  if (postInvalid.length > 0) {
    console.log("  ⚠️ [VALIDAÇÃO PÓS-SALVAR] Campos inválidos:", JSON.stringify(postInvalid));
  }

  // Aguarda confirmação ou redirecionamento da Magis5 (até 25 segundos), priorizando resposta 200 OK / redirect
  let isSaved = false;
  for (let w = 0; w < 25; w++) {
    const currUrl = page.url();
    if (serverInsertOk || currUrl.includes("consult.php") || currUrl.includes("index.php") || !currUrl.includes("variation.php")) {
      isSaved = true;
      if (currUrl.includes("variation.php")) {
        await page.waitForURL((u) => !u.href.includes("variation.php"), { timeout: 6000 }).catch(() => {});
      }
      break;
    }
    if (lastServerInsertError === "SKU_ALREADY_EXISTS") {
      console.log(`⚡ [RESPOSTA IMEDIATA MAGIS5] Detectado que o SKU já está cadastrado em outro produto. Avançando sem esperar timeout.`);
      break;
    }
    await page.waitForTimeout(1000);
    await collectVisibleAlerts();
  }

  const screenshotPath = join(SCREENSHOTS_DIR, `draft-${sku}-${timestamp}.png`);
  try {
    await page.screenshot({ path: screenshotPath, fullPage: true, timeout: 5000 });
  } catch (err) {
    console.warn(`[SCREENSHOT] Aviso ao salvar screenshot final: ${err.message}`);
  }

  await collectVisibleAlerts();
  const toastTexts = Array.from(capturedToastSet);

  if (!isSaved) {
    if (lastServerInsertError === "SKU_ALREADY_EXISTS") {
      const errMsg = `SKU já cadastrado em outro produto na Magis5. Exclua o produto/rascunho existente que contém os códigos Sankhya do ${sku} antes de recadastrar.`;
      console.error(`❌ [CONFLITO DE SKU] ${errMsg}`);
      return {
        success: false,
        error: errMsg,
        alreadyExists: true,
        screenshot: screenshotPath,
        sku,
      };
    }

    const errorMsg = toastTexts.join(" | ") || "Magis5 não redirecionou (erro de validação na tela)";
    console.error(`❌ [FALHA NO SALVAMENTO] O Magis5 recusou salvar o rascunho do SKU ${sku}: ${errorMsg}`);
    return {
      success: false,
      error: errorMsg,
      screenshot: screenshotPath,
      sku,
    };
  }

  console.log(`✅ Anúncio/Rascunho salvo com sucesso no Magis5! Redirecionado para a listagem. Screenshot: ${screenshotPath}`);

  return {
    success: true,
    dryRun: false,
    screenshot: screenshotPath,
    sku,
  };
  } finally {
    page.off("pageerror", onPageError);
    page.off("console", onConsole);
    page.off("response", onResponse);
  }
}


