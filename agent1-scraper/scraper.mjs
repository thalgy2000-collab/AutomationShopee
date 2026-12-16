/**
 * Agente 1 — Scraper BRK Fishing com Otimização de Imagens (Opção A - Sharp.js)
 *
 * 1. Lê a planilha de produtos (lote_d1fae5.csv ou fornecida via --input)
 * 2. Busca cada produto na API pública da Shopify da BRK Fishing
 * 3. Baixa todas as imagens em alta resolução
 * 4. Aplica etapa de APRIMORAMENTO DE QUALIDADE (Opção A - Sharp.js):
 *    - Nitidez adaptativa
 *    - Realce de saturação e brilho
 *    - Normalização de contraste
 *    - Recompressão MozJPEG em alta qualidade (92%)
 * 5. Salva na pasta downloads/{sku}/
 * 6. Atualiza o CSV de lote com status "scraped"
 */

import { readFile, writeFile, mkdir, readdir, cp, rename, unlink, stat, rm } from "node:fs/promises";
import { existsSync, symlinkSync, realpathSync } from "node:fs";
import { createHash } from "node:crypto";
import { resolve, join, basename, extname, dirname, relative } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { parse } from "csv-parse/sync";
import { stringify } from "csv-stringify/sync";
import { parseFlexibleCsv } from "../agent2-enricher/csv_utils.mjs";
import { extractParentSku, extractVariationSuffix, extractBaseTitle } from "../agent2-enricher/grouping.mjs";
import { setupLockAutoRelease } from "../agent2-enricher/lock_manager.mjs";
import {
  enquadrar3x4,
  enquadrar1x1,
  enquadrarDual,
  organizarPastaSkuDual,
  classifyFramedPhotoTraits,
  ORIGINALS_DIRNAME,
  REFRAME_MANIFEST_FILENAME,
} from "./image3x4.mjs";
import {
  SOURCE_CONFIG,
  SOURCE_MANIFEST_FILENAME,
  resolveActiveSources,
} from "./source_config.mjs";
import {
  fetchProductFromMercadoLivre,
  closeMercadoLivreBrowser,
  resetMercadoLivreRunCounters,
  importMagis5ReportToMap,
  enrichSkuIdentifiersFromLocalCsvs,
} from "./mercadolivre.mjs";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const DEFAULT_INPUT = resolve(SCRIPT_DIR, "lote_d1fae5.csv");
const DOWNLOADS_DIR = resolve(SCRIPT_DIR, "downloads");
const USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

function isShopifyOrBrkUrl(url) {
  return /cdn\.shopify\.com|\/cdn\/shop\/|brkfishing\.com\.br|brkagro\.com\.br|brkmotors\.com\.br/i.test(String(url || ""));
}

export function buildImageFetchHeaders(url, omitUserAgent = false) {
  const headers = {
    Accept: "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
  };
  if (!omitUserAgent && !isShopifyOrBrkUrl(url)) {
    headers["User-Agent"] = USER_AGENT;
  }
  return headers;
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

const CLOTHING_SIZES = new Set([
  "PP", "P", "M", "G", "GG", "XG", "XXG", "EXG", "EGG", "EG",
  "G1", "G2", "G3", "G4", "G5",
  "1", "2", "4", "6", "8", "10", "12", "14", "16", "INFANTIL"
]);

const EXPLICIT_EQUIPMENT_TITLE_RE =
  /^(?:VARA|CARRETILHA|MOLINETE|ISCA|ANZOL|LINHA|FACA|CANIVETE|CUTELO|CHAIRA|LANTERNA|BASTAO|BASTÃO|CHAPEU|CHAPÉU|BONE|BONÉ|BOTA|BOTINA|OCULOS|ÓCULOS|ALICATE|ESTOJO|BOLSA|CAIXA|SUPORTE)\b/i;

const CLOTHING_TEXT_RE =
  /\b(?:CAMISA|CAMISETA|BABY\s*LOOK|REGATA|MANGA\s+LONGA|MANGA\s+CURTA|POLO|CROPPED|BLUSA|VESTUARIO|VESTUÁRIO|ROUPA|MOLETOM|JAQUETA|CAL[ÇC]A|BERMUDA)\b/i;

const BRK_CLOTHING_SKU_PREFIX_RE =
  /^(?:C0|CAX|FUSION|ADV|CMB|CCPBR|OC|HYB|RAGLAN|SM)\d+/i;

/**
 * Detecta se o item pertence de fato à categoria de vestuário (camisas/blusas/calças BRK),
 * bloqueando equipamentos como varas, facas, chapéus, bonés e iscas.
 */
export function isClothingItem(item = {}, sku = "") {
  const title = String(item?.titulo_bruto || item?.title || "").trim();
  const classif = String(item?.classificacao || "").trim();
  const checkSku = String(sku || item?.sku || "").trim().toUpperCase();

  if (title && EXPLICIT_EQUIPMENT_TITLE_RE.test(title)) {
    return false;
  }

  if (CLOTHING_TEXT_RE.test(title) || CLOTHING_TEXT_RE.test(classif)) {
    return true;
  }

  if (checkSku && BRK_CLOTHING_SKU_PREFIX_RE.test(checkSku)) {
    return true;
  }

  return false;
}

/**
 * Detecta se o item é uma camisa / vestuário com variação de tamanho.
 */
export function isShirtOrClothingSize(item, parentSku, variation) {
  const itemSku = String(item?.sku || "").trim().toUpperCase();
  const normParent = String(parentSku || "").trim().toUpperCase();
  if (!normParent || !itemSku || normParent === itemSku) {
    return false;
  }

  if (!isClothingItem(item, normParent || itemSku)) {
    return false;
  }

  const isSize = Boolean(variation && CLOTHING_SIZES.has(String(variation).trim().toUpperCase()));
  return Boolean(isSize || BRK_CLOTHING_SKU_PREFIX_RE.test(normParent || itemSku));
}

export function getCollectionNameFromFilename(filename) {
  if (!filename) return "";
  let base = basename(filename, extname(filename));
  base = base.replace(/_\d{10,}$/, "");
  base = base.replace(/_+sankhya(_+.*)?$/i, "");
  base = base.replace(/_\d{10,}$/, "");

  if (base.toLowerCase().startsWith("lote_") || base.toLowerCase() === "lote") {
    return "";
  }

  const words = base.split(/[_\s-]+/).filter(Boolean);
  if (words.length === 0) return "";

  return words
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
    .join("");
}

function parseArgs() {
  const args = process.argv.slice(2);
  let inputFile = DEFAULT_INPUT;
  let limit = null;
  let targetSku = null;
  let collection = null;
  let retryErrors = false;
  let resize3x4 = true;
  let reframe = false;
  let force = false;
  let targetDir = null;
  let forcedSource = null;
  let disableMercadoLivre = false;
  let importMapFile = null;
  let mlMapFile = null;

  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--input") {
      const parts = [];
      i++;
      while (i < args.length && !args[i].startsWith("--")) {
        parts.push(args[i]);
        i++;
      }
      inputFile = parts.join(" ").replace(/^["']|["']$/g, "");
      i--;
    } else if (args[i] === "--collection" && args[i + 1]) {
      collection = args[i + 1].replace(/^["']|["']$/g, "").trim();
      i++;
    } else if (args[i] === "--limit" && args[i + 1]) {
      limit = parseInt(args[i + 1], 10);
      i++;
    } else if ((args[i] === "--sku" || args[i] === "--skus") && args[i + 1]) {
      targetSku = args[i + 1];
      i++;
    } else if ((args[i] === "--dir" || args[i + 1]) && (args[i] === "--dir" || args[i] === "-d")) {
      targetDir = resolve(args[i + 1].replace(/^["']|["']$/g, "").trim());
      i++;
    } else if ((args[i] === "--fonte" || args[i] === "--source") && args[i + 1]) {
      forcedSource = args[i + 1].replace(/^["']|["']$/g, "").trim().toLowerCase();
      if (forcedSource === "ml") forcedSource = "mercadolivre";
      i++;
    } else if (args[i] === "--sem-mercadolivre" || args[i] === "--no-mercadolivre" || args[i] === "--disable-ml") {
      disableMercadoLivre = true;
    } else if (args[i] === "--importar-mapa" && args[i + 1]) {
      importMapFile = args[i + 1].replace(/^["']|["']$/g, "").trim();
      i++;
    } else if (args[i] === "--mapa-ml" && args[i + 1]) {
      mlMapFile = resolve(args[i + 1].replace(/^["']|["']$/g, "").trim());
      i++;
    } else if (args[i] === "--retry-errors" || args[i] === "--retry") {
      retryErrors = true;
    } else if (args[i] === "--no-3x4" || args[i] === "--disable-3x4") {
      resize3x4 = false;
    } else if (args[i] === "--reframe" || args[i] === "--reenquadrar") {
      reframe = true;
    } else if (args[i] === "--force") {
      force = true;
    }
  }

  return {
    inputFile: resolve(inputFile),
    limit,
    targetSku,
    collection,
    retryErrors,
    resize3x4,
    reframe,
    force,
    targetDir,
    forcedSource,
    disableMercadoLivre,
    importMapFile,
    mlMapFile,
  };
}

export function getModelCategory(skuOrModel) {
  if (!skuOrModel) return "OUTROS";
  const up = String(skuOrModel).trim().toUpperCase();
  if (up.startsWith("C0")) return "C0";
  if (up.startsWith("CAX")) return "CAX";
  if (up.startsWith("FUSION")) return "FUSION";
  if (up.startsWith("ADV")) return "ADV";
  if (up.startsWith("BA")) return "BA";
  if (up.startsWith("BT")) return "BT";
  if (up.startsWith("CI")) return "CI";
  if (up.startsWith("CMB")) return "CMB";
  if (up.startsWith("CCPBR")) return "CCPBR";
  if (up.startsWith("CPT")) return "CPT";
  if (up.startsWith("CR")) return "CR";
  if (up.startsWith("T") && /^T\d/i.test(up)) return "T";
  if (up.startsWith("ISCA")) return "ISCA";
  if (up.startsWith("ANZOL")) return "ANZOL";
  if (up.startsWith("CALCA") || up.startsWith("CALÇA")) return "CALCAS";
  if (up.startsWith("SANDALIA")) return "CALCADOS";
  if (up.startsWith("OC")) return "OC";
  if (up.startsWith("RAGLAN")) return "RAGLAN";
  if (up.startsWith("SM")) return "SM";
  return "OUTROS";
}

export async function countValidPhotosInDir(dirPath) {
  if (!dirPath || !existsSync(dirPath)) return 0;
  const checkSub = async (p) => {
    if (!existsSync(p)) return [];
    try {
      const entries = await readdir(p);
      const valid = [];
      for (const f of entries) {
        if (!/\.(jpe?g|png|webp)$/i.test(f)) continue;
        try {
          const st = await stat(join(p, f));
          if (st.isFile() && st.size > 0) valid.push(f);
        } catch {}
      }
      return valid;
    } catch {
      return [];
    }
  };

  let rootFiles = await checkSub(dirPath);
  const sub1x1 = join(dirPath, "1x1");
  const files1x1 = await checkSub(sub1x1);

  // Se as fotos estavam apenas em 1x1/ de execução antiga, garante 01.jpg, 02.jpg... também na raiz da pasta
  if (rootFiles.length === 0 && files1x1.length > 0) {
    for (const f of files1x1) {
      try {
        await cp(join(sub1x1, f), join(dirPath, f));
      } catch {}
    }
    rootFiles = await checkSub(dirPath);
  }
  return Math.max(rootFiles.length, files1x1.length);
}

export async function findExistingModelDir(baseDir, sku, parentSku, allowParentReuse = false) {
  const candidates = [
    join(baseDir, sku),
    join(baseDir, getModelCategory(sku), sku),
  ];
  if (allowParentReuse && parentSku && parentSku !== sku) {
    candidates.push(join(baseDir, parentSku));
    candidates.push(join(baseDir, getModelCategory(parentSku), parentSku));
  }

  for (const cand of candidates) {
    const count = await countValidPhotosInDir(cand);
    if (count > 0) return cand;
  }
  return null;
}

export async function readSourceManifest(dirPath) {
  if (!dirPath || !existsSync(dirPath)) return null;
  const manifestPath = join(dirPath, SOURCE_MANIFEST_FILENAME);
  if (!existsSync(manifestPath)) return null;
  try {
    const raw = await readFile(manifestPath, "utf-8");
    return JSON.parse(raw);
  } catch (err) {
    console.warn(`  ⚠️ [FONTE] Aviso ao ler ${manifestPath}: ${err.message}`);
    return null;
  }
}

export async function writeSourceManifest(dirPath, payload) {
  await mkdir(dirPath, { recursive: true });
  const manifestPath = join(dirPath, SOURCE_MANIFEST_FILENAME);
  const tmpPath = `${manifestPath}.tmp.${process.pid}.${Date.now()}`;
  const serialized = JSON.stringify(payload, null, 2);
  await writeFile(tmpPath, serialized, "utf-8");
  await rename(tmpPath, manifestPath);
  return manifestPath;
}

const SHOPIFY_DOMAINS = SOURCE_CONFIG.shopify.domains;
const SHOPIFY_INDEX_FILE = resolve(SCRIPT_DIR, "shopify_sku_index.json");
const SHOPIFY_INDEX_TTL_MS = 12 * 60 * 60 * 1000;

// Cache em memória durante a execução do script: normalParentCode -> { product, ambiguous, notFound, sourceDomain }
const parentProductCache = new Map();
const collectionCatalogCache = new Map();

// Contadores de requisições de rede
let totalShopifyRequests = 0;

/**
 * Ordena os domínios Shopify conforme pistas do título/SKU (Agro, Motors ou Fishing primeiro).
 */
export function prioritizeShopifyDomains(sku = "", rawTitle = "", domains = SHOPIFY_DOMAINS) {
  const list = Array.isArray(domains) ? domains.filter(Boolean) : [];
  if (list.length <= 1) return list;
  const hay = String(`${sku || ""} ${rawTitle || ""}`)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");

  let preferredMatcher = /brkfishing/i;
  if (/\b(agro|chapeu|botina|bota|country|rodeio|cavalo|nelore|fazend|pecuar|boiadeir|sertanej|vaquejad|trator)\b/i.test(hay)) {
    preferredMatcher = /brkagro/i;
  } else if (/\b(moto|motocicl|motors|balaclava|capacete|trilha|off\s*road|enduro|motocross|grau)\b/i.test(hay)) {
    preferredMatcher = /brkmotors/i;
  }

  const preferred = list.filter((d) => preferredMatcher.test(d));
  const rest = list.filter((d) => !preferredMatcher.test(d));
  return [...preferred, ...rest];
}

function shouldUseDiskShopifyIndex(explicitPath = null) {
  if (explicitPath) return true;
  return !process.env.NODE_TEST_CONTEXT;
}

async function readShopifyIndexEntry(keys = [], explicitPath = null) {
  if (!shouldUseDiskShopifyIndex(explicitPath)) return null;
  const indexPath = explicitPath || SHOPIFY_INDEX_FILE;
  if (!existsSync(indexPath)) return null;
  try {
    const raw = JSON.parse(await readFile(indexPath, "utf-8"));
    const entries = raw?.entries || {};
    const now = Date.now();
    for (const key of keys) {
      const k = String(key || "").trim().toUpperCase();
      if (!k || !entries[k]) continue;
      const item = entries[k];
      const updatedMs = Date.parse(item.updatedAt || "");
      if (item.domain && item.handle && updatedMs > 0 && now - updatedMs <= SHOPIFY_INDEX_TTL_MS) {
        return { domain: item.domain, handle: item.handle, matchedKey: k };
      }
    }
  } catch {}
  return null;
}

async function writeShopifyIndexEntries(keys = [], domain, handle, explicitPath = null) {
  if (!shouldUseDiskShopifyIndex(explicitPath) || !domain || !handle) return;
  const cleanKeys = Array.from(
    new Set(keys.map((k) => String(k || "").trim().toUpperCase()).filter((k) => k.length >= 3))
  );
  if (cleanKeys.length === 0) return;
  const indexPath = explicitPath || SHOPIFY_INDEX_FILE;
  try {
    let payload = { version: 1, entries: {} };
    if (existsSync(indexPath)) {
      try {
        const parsed = JSON.parse(await readFile(indexPath, "utf-8"));
        if (parsed && typeof parsed.entries === "object") {
          payload.entries = parsed.entries;
        }
      } catch {}
    }
    const nowIso = new Date().toISOString();
    const nowMs = Date.now();
    for (const [k, v] of Object.entries(payload.entries)) {
      const ts = Date.parse(v?.updatedAt || "");
      if (!ts || nowMs - ts > SHOPIFY_INDEX_TTL_MS * 2) {
        delete payload.entries[k];
      }
    }
    for (const k of cleanKeys) {
      payload.entries[k] = { domain, handle, updatedAt: nowIso };
    }
    const tmpPath = `${indexPath}.tmp.${process.pid}.${nowMs}`;
    await writeFile(tmpPath, JSON.stringify(payload, null, 2), "utf-8");
    await rename(tmpPath, indexPath);
  } catch {}
}

/**
 * Validação estrita de correspondência entre produto Shopify e SKU/PAI/EAN/Filhos alvo.
 */
export function matchesShopifyVariantStrict(
  fullProduct,
  cleanSku,
  normTargetParent,
  extraIdentifiers = {}
) {
  const variants = Array.isArray(fullProduct?.variants) ? fullProduct.variants : [];
  const targetSku = String(cleanSku || "").trim().toUpperCase();
  const stripSuffix = (s) =>
    String(s || "")
      .trim()
      .toUpperCase()
      .replace(/_(?:FULL|PADRAO|PADRÃO|STANDARD|SHOPEE|ML|MAGIS5|BRK|OUT|OUTLET)$/i, "");
  const eans = new Set(
    (extraIdentifiers?.eans || []).map((e) => String(e || "").trim().toUpperCase()).filter(Boolean)
  );
  const childSkus = new Set(
    (extraIdentifiers?.childSkus || []).map((c) => stripSuffix(c)).filter(Boolean)
  );

  const exactVariantMatch = variants.some((v) => {
    const vSku = String(v?.sku || "").trim().toUpperCase();
    const vSkuClean = stripSuffix(vSku);
    const vBar = String(v?.barcode || "").trim().toUpperCase();
    return (
      (targetSku && (vSku === targetSku || vSkuClean === targetSku)) ||
      (vBar && ((targetSku && vBar === targetSku) || eans.has(vBar))) ||
      (vSkuClean && childSkus.has(vSkuClean))
    );
  });

  const parentCodeMatch = variants.some((v) => {
    const vSku = String(v?.sku || "").trim();
    if (!vSku || !normTargetParent) return false;
    return normalizeParentCode(vSku) === normTargetParent;
  });

  return {
    matched: Boolean(exactVariantMatch || parentCodeMatch),
    exactVariantMatch: Boolean(exactVariantMatch),
    parentCodeMatch: Boolean(parentCodeMatch),
  };
}

const TITLE_QUERY_STOPWORDS = new Set([
  "de", "da", "do", "das", "dos", "para", "com", "sem", "por", "em", "na", "no", "nas", "nos",
  "um", "uma", "e", "ou", "a", "o", "as", "os", "kit", "un", "und", "unidade", "unidades",
  "cor", "cores", "tamanho", "tam", "modelo", "mod", "ref", "cod", "ean", "brk", "fishing", "agro", "motors"
]);

const GENERIC_LEAD_WORDS = new Set([
  "isca", "iscas", "artificial", "artificiais", "vara", "varas", "pesca",
  "camisa", "camiseta", "blusa", "regata", "manga", "longa", "curta",
  "masculina", "masculino", "feminina", "feminino", "infantil", "unissex",
  "protecao", "solar", "uv50", "uv"
]);

export function extractShopifyTitleQueryCandidates(rawTitle = "", sku = "", fallbackParentSku = null) {
  const cleanTitle = String(rawTitle || "").trim();
  const upperSku = String(sku || "").trim().toUpperCase();
  if (!cleanTitle || cleanTitle.toUpperCase() === upperSku) return [];

  let base = cleanTitle;
  try {
    base = extractBaseTitle(cleanTitle, sku, fallbackParentSku) || cleanTitle;
  } catch {}

  const cleaned = String(base)
    .replace(/\b\d{8,14}\b/g, " ")
    .replace(new RegExp(`\\b${upperSku.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "gi"), " ")
    .replace(/\b(?:cor|cores|tam|tamanhos?)\b\s*:?\s*[\p{L}\p{N}/_-]+.*$/iu, " ")
    .replace(/\s+-\s+.*$/, "")
    .replace(/[^\p{L}\p{N}\s.]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();

  const words = cleaned
    .split(/\s+/)
    .filter((w) => w.length >= 2 && !TITLE_QUERY_STOPWORDS.has(w.toLowerCase()));

  if (words.length < 2) return [];

  const specificWords = words.filter((w) => {
    const norm = w
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase();
    return !GENERIC_LEAD_WORDS.has(norm);
  });

  if (specificWords.length >= 2) {
    const qModel =
      specificWords.length > 3
        ? specificWords.slice(-3).join(" ")
        : specificWords.join(" ");
    const qFull = specificWords.slice(0, 5).join(" ");
    return Array.from(new Set([qModel, qFull].filter((q) => q && q.length >= 4)));
  }

  const q1 = words.slice(0, 4).join(" ");
  return q1 && q1.length >= 4 ? [q1] : [];
}

/**
 * Normaliza o código pai para chave canônica de comparação:
 * Remove canais (_FULL, _SHOPEE, etc.) e sufixos de tamanho colados ou separados por hífen/underscore.
 */
export function normalizeParentCode(sku, rawTitle = "") {
  if (!sku) return "";
  let s = String(sku).trim().replace(/_(?:FULL|PADRAO|PADRÃO|STANDARD|SHOPEE|ML|MAGIS5|BRK|OUT|OUTLET)$/i, "");
  s = s.replace(/[-_](PP|P|M|G|GG|XG|XXG|EXG|EGG|EG|XL|XXL|XXXL|2XL|3XL|G[1-5]|[0-9]{1,2})$/i, "");
  const p = extractParentSku(s, rawTitle);
  return (p || s).toUpperCase();
}

function slugifyShopifyHandle(str) {
  if (!str) return "";
  return String(str)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function normalizeJsonProductFormat(p) {
  if (!p) return null;
  const normalizedImages = (p.images || [])
    .map((img) => (typeof img === "string" ? img : img?.src || img?.url || ""))
    .filter(Boolean);
  return {
    ...p,
    images: normalizedImages,
  };
}

/**
 * Converte preço retornado pela Shopify:
 * - `/products/{handle}.js` retorna número inteiro em centavos (ex.: `22990` -> `229.90`)
 * - `/products.json` / `/collections/.../products.json` retorna string decimal (ex.: `"229.90"` -> `229.90`)
 */
function parseShopifyMoneyValue(raw) {
  if (raw === null || raw === undefined || raw === "") return 0;
  if (typeof raw === "number") {
    return Number.isFinite(raw) ? Math.round(raw) / 100 : 0;
  }
  const str = String(raw).trim();
  if (!str) return 0;
  if (str.includes(".")) {
    const parsed = parseFloat(str);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  const cents = parseFloat(str);
  return Number.isFinite(cents) ? Math.round(cents) / 100 : 0;
}

function stripHtmlToText(html) {
  if (!html) return "";
  return String(html)
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, "\n")
    .replace(/<li[^>]*>/gi, "• ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Extrai preço normalizado e metadados ricos de um produto Shopify para persistir em `fonte.json`
 * (essencial para itens sem estoque ausentes em `/products.json` e `/search/suggest.json`).
 */
export function extractShopifyPriceAndMeta(product, targetSku = "") {
  if (!product) return { priceInfo: null, description: null, attributes: null };
  const cleanSku = String(targetSku || "").trim().toUpperCase();
  const variants = Array.isArray(product.variants) ? product.variants : [];
  const matchedVariant =
    variants.find((v) => {
      const vSku = String(v?.sku || "").trim().toUpperCase();
      const vSkuClean = vSku.replace(/_(?:FULL|PADRAO|PADRÃO|SHOPEE|ML|MAGIS5|BRK|OUT|OUTLET)$/i, "");
      const vBar = String(v?.barcode || "").trim().toUpperCase();
      return vSku === cleanSku || vSkuClean === cleanSku || (vBar && vBar === cleanSku);
    }) || variants[0] || null;

  let priceInfo = null;
  const rawPrice = matchedVariant?.price ?? product.price;
  const rawCompare = matchedVariant?.compare_at_price ?? product.compare_at_price;
  const price = parseShopifyMoneyValue(rawPrice);
  const compareAt = parseShopifyMoneyValue(rawCompare);
  if (price > 0) {
    const hasPromo = compareAt > price && compareAt > 0;
    priceInfo = {
      preco_sem_promocao: Number((hasPromo ? compareAt : price).toFixed(2)),
      preco_com_promocao: hasPromo ? Number(price.toFixed(2)) : null,
      preco_atual: Number(price.toFixed(2)),
      em_promocao: hasPromo,
      desconto_percentual: hasPromo ? Math.round(((compareAt - price) / compareAt) * 100) : 0,
      origem: product._sourceDomain || "shopify",
    };
  }

  const rawBody = product.body_html || product.description || "";
  const description = stripHtmlToText(rawBody) || null;

  const attributes = {};
  if (product.vendor) attributes.Marca = String(product.vendor).trim();
  if (product.product_type) attributes.Tipo = String(product.product_type).trim();
  if (matchedVariant?.barcode) attributes.EAN = String(matchedVariant.barcode).trim();
  const tagsArr = Array.isArray(product.tags)
    ? product.tags
    : String(product.tags || "")
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean);
  const cleanTags = tagsArr.filter((t) => !/bling|tiny|sankhya|magis|ajustar|estoque/i.test(t));
  if (cleanTags.length > 0) attributes.Tags = cleanTags.slice(0, 12).join(", ");

  return {
    priceInfo,
    description,
    attributes: Object.keys(attributes).length > 0 ? attributes : null,
  };
}

/**
 * Consulta diretamente `/products/{handle}.js` com validação estrita de SKU/barcode/pai nas variantes.
 * Resolve produtos sem estoque (`available: false`) que a Shopify omite de `/search/suggest.json`.
 */
async function tryFetchShopifyByHandles(
  domainHandlePairs,
  normTargetParent,
  cleanSku,
  extraIdentifiers = {}
) {
  for (const { domain, handle } of domainHandlePairs) {
    if (!domain || !handle || handle.length < 3) continue;
    await sleep(100);
    totalShopifyRequests++;
    const jsUrl = `${domain}/products/${handle}.js`;
    const t0 = Date.now();
    try {
      const res = await fetch(jsUrl, {
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(6000),
      });
      const dur = Date.now() - t0;
      if (!res.ok) continue;

      const rawProd = await res.json();
      const fullProduct = normalizeJsonProductFormat(rawProd);
      if (!fullProduct || !Array.isArray(fullProduct.variants)) continue;

      const matchCheck = matchesShopifyVariantStrict(
        fullProduct,
        cleanSku,
        normTargetParent,
        extraIdentifiers
      );

      if (matchCheck.matched) {
        console.log(
          `  ✅ [SHOPIFY HANDLE .JS] ${jsUrl} (${dur}ms) — SKU ${cleanSku} confirmado na variante (${(fullProduct.images || []).length} fotos)`
        );
        fullProduct._sourceDomain = domain;
        fullProduct._exactVariant = matchCheck.exactVariantMatch;
        fullProduct._discoveryMethod = "shopify_handle_js";
        return fullProduct;
      }
    } catch {}
  }
  return null;
}

/**
 * Obtém o JSON completo do produto priorizando `/products/{handle}.js` (4 KB, ~150ms)
 * e recorrendo a `/collections/{slug}/products.json` somente em HTTP 429/5xx, sem varrer /products.json.
 */
async function fetchFullProductWithFallback(domain, cand, normTargetParent, cleanSku) {
  if (!cand || !cand.handle) return { fullProduct: null, networkError: null };

  let lastErr = null;
  const suggestImg = cand.image || cand.featured_image?.url || "";
  const imgFileBase = suggestImg ? basename(suggestImg.split("?")[0], extname(suggestImg.split("?")[0])).toUpperCase() : "";
  const imgParent = imgFileBase ? normalizeParentCode(imgFileBase) : "";
  const escapedParent = normTargetParent.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const embeddedSkuRegex = new RegExp(`(?:^|[-_/\\s])(${escapedParent})(?:PP|P|M|G|GG|XG|XXG|EXG|EGG|EG|G[1-5]|BL|I|[0-9]{1,2})?(?:[-_/.\\s?]|$)`, "i");
  const matchesTarget =
    (imgFileBase && (imgFileBase === normTargetParent || imgParent === normTargetParent)) ||
    (suggestImg && embeddedSkuRegex.test(suggestImg)) ||
    embeddedSkuRegex.test(cand.url || "") ||
    embeddedSkuRegex.test(cand.title || "") ||
    embeddedSkuRegex.test(cand.handle || "") ||
    embeddedSkuRegex.test(cand.body || "");

  // 1. Prioridade absoluta: endpoint leve /products/{handle}.js (4 KB) com 1 retry curto em HTTP 429
  const jsUrl = `${domain}/products/${cand.handle}.js`;
  let needCollectionFallback = false;

  for (let attempt = 1; attempt <= 2; attempt++) {
    await sleep(attempt === 1 ? 80 : 900);
    totalShopifyRequests++;
    const tProduct0 = Date.now();
    try {
      const productRes = await fetch(jsUrl, {
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(6000),
      });
      const durProd = Date.now() - tProduct0;
      console.log(`  🌐 [HTTP ${productRes.status}] ${jsUrl} (${durProd}ms)`);

      if (productRes.ok) {
        const fullProduct = normalizeJsonProductFormat(await productRes.json());
        return { fullProduct, networkError: null };
      }

      if (productRes.status === 404) {
        break;
      }

      if (productRes.status === 429 || productRes.status >= 500) {
        lastErr = `HTTP ${productRes.status} em ${jsUrl}`;
        needCollectionFallback = true;
        if (attempt === 1 && productRes.status === 429) {
          console.warn(`  ⚠️ [HTTP 429] Em ${jsUrl}; repetindo em 900ms...`);
          continue;
        }
        break;
      }

      break;
    } catch (err) {
      const msg = err?.name === "TimeoutError" ? `timeout em ${jsUrl}` : `${err.message} em ${jsUrl}`;
      if (matchesTarget) lastErr = msg;
      console.warn(`  ⚠️ [ERRO REDE] ${msg}`);
      needCollectionFallback = true;
      break;
    }
  }

  // 2. Fallback restrito a até 2 slugs específicos de coleção apenas se .js sofreu 429 ou 5xx
  if (needCollectionFallback) {
    const ignoredTagPattern = /bling|tiny|sankhya|magis|ajustar|estoque|promocao|promo|full|outlet|^c0\d+/i;
    const genericSlugs = new Set(["camisa-master", "prazo-producao", "mais-vendidos"]);
    const specificSlugs = [];
    const fallbackSlugs = [];

    const rawTags = Array.isArray(cand.tags) ? cand.tags : [];
    for (const tag of rawTags) {
      if (ignoredTagPattern.test(String(tag))) continue;
      const slug = slugifyShopifyHandle(tag);
      if (!slug) continue;
      if (genericSlugs.has(slug)) {
        if (!fallbackSlugs.includes(slug)) fallbackSlugs.push(slug);
      } else if (!specificSlugs.includes(slug)) {
        specificSlugs.push(slug);
      }
    }
    if (cand.type) {
      const typeSlug = slugifyShopifyHandle(cand.type);
      if (typeSlug && !specificSlugs.includes(typeSlug) && !fallbackSlugs.includes(typeSlug)) {
        specificSlugs.push(typeSlug);
      }
    }

    const orderedSlugs = [...specificSlugs, ...fallbackSlugs].slice(0, 2);
    for (const slug of orderedSlugs) {
      const cacheKey = `${domain}::col::${slug}::p1`;
      let colProducts = collectionCatalogCache.get(cacheKey);
      if (!colProducts) {
        await sleep(180);
        totalShopifyRequests++;
        const colUrl = `${domain}/collections/${slug}/products.json?limit=250&page=1`;
        try {
          const r = await fetch(colUrl, {
            headers: { Accept: "application/json" },
            signal: AbortSignal.timeout(8000),
          });
          if (r.ok) {
            const data = await r.json();
            colProducts = Array.isArray(data?.products) ? data.products : [];
            collectionCatalogCache.set(cacheKey, colProducts);
          } else {
            if (r.status === 429) lastErr = `HTTP 429 em ${colUrl}`;
            colProducts = [];
            if (r.status !== 429) collectionCatalogCache.set(cacheKey, []);
          }
        } catch (colErr) {
          lastErr = colErr?.message || lastErr;
          colProducts = [];
        }
      }

      const found = colProducts.find((p) => p.handle === cand.handle || (cand.id && p.id === cand.id));
      if (found) {
        console.log(`  ✅ [COLEÇÃO JSON] Produto ${cand.handle} obtido via /collections/${slug}/products.json (${(found.images || []).length} fotos)`);
        return { fullProduct: normalizeJsonProductFormat(found), networkError: null };
      }
    }
  }

  // 3. Fallback do suggest.json: se a imagem ou URL/título do candidato contiver o código pai confirmado
  if (suggestImg && matchesTarget) {
    console.log(`  ✅ [FALLBACK SUGGEST] Usando imagem oficial retornada pelo suggest.json para ${normTargetParent}`);
    return {
      fullProduct: {
        id: cand.id,
        title: cand.title,
        handle: cand.handle,
        body_html: cand.body || "",
        vendor: cand.vendor || "",
        product_type: cand.type || "",
        tags: cand.tags || [],
        images: [suggestImg],
        variants: [{ sku: cleanSku, price: cand.price, compare_at_price: cand.compare_at_price_max }],
      },
      networkError: null,
    };
  }

  return { fullProduct: null, networkError: lastErr };
}

/**
 * Busca produto na API da BRK Fishing, BRK Agro ou BRK Motors com casamento estrito por código pai / EAN / variantes.
 * Nunca casa por prefixo ("C02883" não casa com "C02883BL" nem "C02883I").
 */
export async function fetchProductFromShopify(sku, fallbackParentSku = null, rawTitle = "", options = {}) {
  const normTargetParent = normalizeParentCode(fallbackParentSku || sku, rawTitle);
  const cleanSku = String(sku).trim().toUpperCase();
  const explicitIndexPath = options?.indexFilePath || null;

  // Verifica cache em memória por código pai
  if (!options?.bypassMemCache && parentProductCache.has(normTargetParent)) {
    const cached = parentProductCache.get(normTargetParent);
    if (cached.ambiguous) {
      return { product: null, ambiguous: true, networkError: false, fromCache: true };
    }
    if (cached.notFound) {
      return { product: null, notFound: true, networkError: false, fromCache: true };
    }
    return { product: cached.product, ambiguous: false, networkError: false, fromCache: true };
  }

  // Enriquecimento leve de identificadores locais (EAN, filhos, título ERP) quando fora de suíte unitária mockada
  let localIds = { eanList: [], childSkuList: [], erpTitle: String(rawTitle || "").trim() };
  if (!options?.skipLocalCsvEnrich && (!process.env.NODE_TEST_CONTEXT || options?.allowLocalCsvInTest)) {
    try {
      const enriched = await enrichSkuIdentifiersFromLocalCsvs(cleanSku, { sku: cleanSku, titulo_bruto: rawTitle });
      if (enriched) localIds = enriched;
    } catch {}
  }

  const extraIdentifiers = {
    eans: Array.from(new Set([...(options?.eans || []), ...(localIds.eanList || [])])),
    childSkus: Array.from(new Set([...(options?.childSkus || []), ...(localIds.childSkuList || [])])),
  };
  const resolvedTitleForHints =
    localIds?.erpTitle && localIds.erpTitle.toUpperCase() !== cleanSku
      ? localIds.erpTitle
      : String(rawTitle || "").trim();

  const orderedDomains = prioritizeShopifyDomains(cleanSku, resolvedTitleForHints, SHOPIFY_DOMAINS);

  const persistHitToIndex = async (prod) => {
    if (!prod || !prod._sourceDomain || !prod.handle) return;
    const keys = [cleanSku, normTargetParent, ...(extraIdentifiers.eans || [])];
    for (const v of prod.variants || []) {
      if (v?.sku) keys.push(String(v.sku).trim());
      if (v?.barcode) keys.push(String(v.barcode).trim());
    }
    await writeShopifyIndexEntries(keys, prod._sourceDomain, prod.handle, explicitIndexPath);
  };

  // 0. Lookup no índice persistente em disco (TTL 12h): 1 único GET em /products/{handle}.js
  const indexHit = await readShopifyIndexEntry([cleanSku, normTargetParent, ...(extraIdentifiers.eans || [])], explicitIndexPath);
  if (indexHit) {
    const indexedProd = await tryFetchShopifyByHandles(
      [{ domain: indexHit.domain, handle: indexHit.handle }],
      normTargetParent,
      cleanSku,
      extraIdentifiers
    );
    if (indexedProd) {
      indexedProd._discoveryMethod = "shopify_disk_index_js";
      parentProductCache.set(normTargetParent, { product: indexedProd });
      return { product: indexedProd, ambiguous: false, networkError: false, fromDiskIndex: true };
    }
  }

  let lastNetworkError = null;

  const searchSuggestAcrossDomains = async (termsToTry) => {
    for (const searchTerm of termsToTry) {
      for (const domain of orderedDomains) {
        await sleep(120);

        let attempt = 0;
        let backoffMs = 1000;
        const maxAttempts = 3;

        while (attempt < maxAttempts) {
          attempt++;
          const suggestUrl = `${domain}/search/suggest.json?q=${encodeURIComponent(searchTerm)}&resources[type]=product`;
          const t0 = Date.now();
          totalShopifyRequests++;

          try {
            const res = await fetch(suggestUrl, {
              headers: { Accept: "application/json" },
              signal: AbortSignal.timeout(6000),
            });
            const dur = Date.now() - t0;
            console.log(`  🌐 [HTTP ${res.status}] ${domain} (${dur}ms) - busca: "${searchTerm}"`);

            if (res.status === 429) {
              console.warn(`  ⚠️ Rate limit (429) em ${domain}. Backoff aguardando ${backoffMs}ms...`);
              await sleep(backoffMs);
              backoffMs *= 2;
              continue;
            }

            if (!res.ok) break;

            const data = await res.json();
            const rawProducts = data?.resources?.results?.products || [];
            if (rawProducts.length === 0) break;

            const candidateProducts = rawProducts.slice(0, 5);
            const matchedProducts = [];

            for (const cand of candidateProducts) {
              if (!cand.handle) continue;
              const { fullProduct, networkError } = await fetchFullProductWithFallback(domain, cand, normTargetParent, cleanSku);
              if (networkError) {
                lastNetworkError = networkError;
              }
              if (!fullProduct || !fullProduct.variants) continue;

              const matchCheck = matchesShopifyVariantStrict(
                fullProduct,
                cleanSku,
                normTargetParent,
                extraIdentifiers
              );

              if (matchCheck.matched) {
                fullProduct._sourceDomain = domain;
                fullProduct._exactVariant = matchCheck.exactVariantMatch;
                matchedProducts.push(fullProduct);
              }
            }

            if (matchedProducts.length > 0) {
              if (matchedProducts.length > 1) {
                const exactOnly = matchedProducts.filter((p) => p._exactVariant);
                if (exactOnly.length === 1) {
                  parentProductCache.set(normTargetParent, { product: exactOnly[0] });
                  await persistHitToIndex(exactOnly[0]);
                  return { product: exactOnly[0], ambiguous: false, networkError: false };
                }

                const requestedIsFull =
                  /_FULL$/i.test(String(sku || "").trim()) ||
                  /_FULL$/i.test(String(fallbackParentSku || "").trim());
                const requestedIsOut =
                  /_(?:OUT|OUTLET)$/i.test(String(sku || "").trim()) ||
                  /_(?:OUT|OUTLET)$/i.test(String(fallbackParentSku || "").trim());
                const hasFullVariantFn = (p) =>
                  (p?.variants || []).some((v) => /_FULL$/i.test(String(v?.sku || "")));
                const isOutletProduct = (p) => {
                  const vars = (p?.variants || []).filter((v) => String(v?.sku || "").trim());
                  const relevant = normTargetParent
                    ? vars.filter((v) => normalizeParentCode(v.sku) === normTargetParent)
                    : vars;
                  const targetVars = relevant.length > 0 ? relevant : vars;
                  return (
                    targetVars.length > 0 &&
                    targetVars.every((v) => /_(?:OUT|OUTLET)$/i.test(String(v.sku || "").trim()))
                  );
                };
                const acceptModalityWinner = async (chosen, modalityLabel) => {
                  console.log(
                    `  ℹ️ [DESEMPATE MODALIDADE SHOPIFY] ${matchedProducts.length} cadastros para ${normTargetParent} (${modalityLabel}). Selecionado: ${chosen.handle} (${(chosen.images || []).length} fotos)`
                  );
                  parentProductCache.set(normTargetParent, { product: chosen });
                  await persistHitToIndex(chosen);
                  return { product: chosen, ambiguous: false, networkError: false };
                };

                let candidates = matchedProducts;
                const fullMatches = candidates.filter((p) => hasFullVariantFn(p) === requestedIsFull);
                if (fullMatches.length > 0 && fullMatches.length < candidates.length) {
                  candidates = fullMatches;
                }
                if (candidates.length === 1) {
                  return acceptModalityWinner(candidates[0], requestedIsFull ? "FULL" : "normal");
                }

                const outMatches = candidates.filter((p) => isOutletProduct(p) === requestedIsOut);
                if (outMatches.length > 0 && outMatches.length < candidates.length) {
                  candidates = outMatches;
                }
                if (candidates.length === 1) {
                  return acceptModalityWinner(
                    candidates[0],
                    requestedIsOut ? "OUTLET" : "normal vs OUTLET"
                  );
                }

                const normTitle = (t) =>
                  String(t || "")
                    .normalize("NFD")
                    .replace(/[\u0300-\u036f]/g, "")
                    .toUpperCase()
                    .replace(/[^A-Z0-9]+/g, " ")
                    .trim();
                const normCoreModelTitle = (t) =>
                  normTitle(t)
                    .replace(/\b(ENVIO IMEDIATO|PRONTA ENTREGA|FULL|DE PESCA|DE MOTOCICLISMO|TERMICA|UNISSEX|MASCULINA|MASCULINO|AGRO|FISHING|MOTORS|COM PROTECAO SOLAR|COM PROTECAO|SOLAR|UV\s*50)\b/g, " ")
                    .replace(/\bTAMANHO\s+(?:PP|P|M|G|GG|XG|XXG|EXG|EGG|EG|XL|XXL|XXXL|2XL|3XL|G[1-5]|[0-9]{1,2})\b/g, " ")
                    .replace(/\s+/g, " ")
                    .trim();
                const baseHandle = (h) =>
                  String(h || "")
                    .toLowerCase()
                    .replace(/-envio-imediato(-\d+)?$/, "")
                    .replace(/-tamanho-(?:pp|p|m|g|gg|xg|xxg|exg|egg|eg|xl|xxl|xxxl|2xl|3xl|g[1-5]|[0-9]{1,2})(?:-\d+)?$/, "")
                    .replace(/-\d+$/, "");
                const extractImgStems = (prod) => {
                  const stems = new Set();
                  for (const u of prod.images || []) {
                    const rawUrl = String(typeof u === "string" ? u : u?.src || "").split("?")[0];
                    const base = basename(rawUrl, extname(rawUrl));
                    const stem = base.replace(/_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, "").toUpperCase();
                    if (stem && stem.length >= 4) stems.add(stem);
                  }
                  return stems;
                };

                const firstTitle = normTitle(candidates[0].title);
                const firstCoreTitle = normCoreModelTitle(candidates[0].title);
                const firstBaseHandle = baseHandle(candidates[0].handle);
                const firstStems = extractImgStems(candidates[0]);

                const areSameProductClones = candidates.every((p) => {
                  if (firstTitle && normTitle(p.title) === firstTitle) return true;
                  if (firstCoreTitle && normCoreModelTitle(p.title) === firstCoreTitle) return true;
                  if (firstBaseHandle && baseHandle(p.handle) === firstBaseHandle) return true;
                  const pStems = extractImgStems(p);
                  let sharedStems = 0;
                  for (const s of pStems) {
                    if (firstStems.has(s)) sharedStems++;
                  }
                  return sharedStems >= 2;
                });

                if (areSameProductClones) {
                  const isFullGradeHandle = (h) => !/\-tamanho\-[a-z0-9]+(?:-\d+)?$/i.test(String(h || ""));
                  const scored = [...candidates].sort((a, b) => {
                    const aHasSkuImg = (a.images || []).some((u) =>
                      String(typeof u === "string" ? u : u?.src || "")
                        .toUpperCase()
                        .includes(normTargetParent)
                    )
                      ? 1
                      : 0;
                    const bHasSkuImg = (b.images || []).some((u) =>
                      String(typeof u === "string" ? u : u?.src || "")
                        .toUpperCase()
                        .includes(normTargetParent)
                    )
                      ? 1
                      : 0;
                    if (aHasSkuImg !== bHasSkuImg) return bHasSkuImg - aHasSkuImg;

                    const aIsFull = hasFullVariantFn(a);
                    const bIsFull = hasFullVariantFn(b);
                    if (aIsFull !== bIsFull) {
                      return aIsFull === requestedIsFull ? -1 : 1;
                    }

                    const aIsOut = isOutletProduct(a);
                    const bIsOut = isOutletProduct(b);
                    if (aIsOut !== bIsOut) {
                      return aIsOut === requestedIsOut ? -1 : 1;
                    }

                    const aFullGrade = isFullGradeHandle(a.handle) ? 1 : 0;
                    const bFullGrade = isFullGradeHandle(b.handle) ? 1 : 0;
                    if (aFullGrade !== bFullGrade) return bFullGrade - aFullGrade;

                    const aCanonical = !/-\d+$/.test(String(a.handle || "")) ? 1 : 0;
                    const bCanonical = !/-\d+$/.test(String(b.handle || "")) ? 1 : 0;
                    if (aCanonical !== bCanonical) return bCanonical - aCanonical;

                    const varDiff = (b.variants?.length || 0) - (a.variants?.length || 0);
                    if (varDiff !== 0) return varDiff;

                    return (b.images?.length || 0) - (a.images?.length || 0);
                  });

                  const bestMatch = scored[0];
                  console.log(
                    `  ℹ️ [DESEMPATE SHOPIFY] ${candidates.length} cadastros clonados do mesmo produto (${normTargetParent}). Selecionado canônico: ${bestMatch.handle} (${(bestMatch.images || []).length} fotos)`
                  );
                  parentProductCache.set(normTargetParent, { product: bestMatch });
                  await persistHitToIndex(bestMatch);
                  return { product: bestMatch, ambiguous: false, networkError: false };
                }

                console.warn(`  ⚠️ Ambiguidade detectada para ${normTargetParent}: ${candidates.length} produtos casaram nos sites BRK.`);
                parentProductCache.set(normTargetParent, { ambiguous: true });
                return { product: null, ambiguous: true, networkError: false };
              }

              const singleMatch = matchedProducts[0];
              parentProductCache.set(normTargetParent, { product: singleMatch });
              await persistHitToIndex(singleMatch);
              return { product: singleMatch, ambiguous: false, networkError: false };
            }

            break;
          } catch (err) {
            lastNetworkError = err.message;
            if (attempt < maxAttempts) {
              console.warn(`  ⚠️ Falha na tentativa ${attempt}/${maxAttempts} para ${domain}: ${err.message}. Tentando novamente em ${backoffMs}ms...`);
              await sleep(backoffMs);
              backoffMs *= 2;
            }
          }
        }
      }
    }
    return null;
  };

  // Fase 1: Busca por código pai, SKU exato, até 2 EANs e até 1 código filho conhecido
  const codeSearchTerms = Array.from(
    new Set(
      [
        normTargetParent,
        cleanSku,
        ...(extraIdentifiers.eans || []).slice(0, 2),
        ...(extraIdentifiers.childSkus || []).slice(0, 1),
      ].filter(Boolean)
    )
  );
  const codeHit = await searchSuggestAcrossDomains(codeSearchTerms);
  if (codeHit) return codeHit;

  // Fase 2: Busca complementar segura pelas palavras-chave nucleares do título ERP (ex: "Flat Core 103", "Chug Bug"),
  // mantendo obrigatória a validação estrita em variants[].sku / variants[].barcode / código pai.
  const titleQueryTerms = extractShopifyTitleQueryCandidates(resolvedTitleForHints, cleanSku, fallbackParentSku)
    .filter((q) => !codeSearchTerms.includes(q));
  if (titleQueryTerms.length > 0) {
    const titleHit = await searchSuggestAcrossDomains(titleQueryTerms);
    if (titleHit) return titleHit;
  }

  // Fase 3: Fallback direto por slug `/products/{handle}.js` para produtos sem estoque (`available: false`)
  if (resolvedTitleForHints && resolvedTitleForHints.toUpperCase() !== cleanSku) {
    const slugCandidates = Array.from(
      new Set(
        [
          slugifyShopifyHandle(resolvedTitleForHints),
          slugifyShopifyHandle(extractBaseTitle(resolvedTitleForHints, cleanSku, fallbackParentSku)),
          resolvedTitleForHints.includes(" - ") ? slugifyShopifyHandle(resolvedTitleForHints.split(/\s+-\s+/)[0]) : "",
        ].filter((s) => s && s.length >= 4)
      )
    );

    const domainHandlePairs = [];
    for (const handle of slugCandidates) {
      for (const domain of orderedDomains) {
        domainHandlePairs.push({ domain, handle });
      }
    }

    const handleProduct = await tryFetchShopifyByHandles(
      domainHandlePairs,
      normTargetParent,
      cleanSku,
      extraIdentifiers
    );
    if (handleProduct) {
      parentProductCache.set(normTargetParent, { product: handleProduct });
      await persistHitToIndex(handleProduct);
      return { product: handleProduct, ambiguous: false, networkError: false };
    }
  }

  // Registra notFound no cache para não repetir buscas infrutíferas para o mesmo pai
  if (!lastNetworkError) {
    parentProductCache.set(normTargetParent, { notFound: true });
  }

  return {
    product: null,
    ambiguous: false,
    networkError: Boolean(lastNetworkError),
    errorDetail: lastNetworkError,
  };
}

async function atomicWriteFile(destFile, dataBuffer) {
  const tmpFile = `${destFile}.part.${process.pid}.${Date.now()}`;
  try {
    await writeFile(tmpFile, dataBuffer);
    const st = await stat(tmpFile);
    if (!st.isFile() || st.size === 0) {
      throw new Error(`Arquivo temporário gravado com 0 bytes (${basename(destFile)})`);
    }
    await rename(tmpFile, destFile);
  } catch (err) {
    try {
      if (existsSync(tmpFile)) await unlink(tmpFile);
    } catch {}
    throw err;
  }
}

/**
 * Baixa uma imagem com retry/backoff e fallback de URLs, converte WebP/PNG para JPG quando necessário,
 * valida tamanho mínimo e deduplicação por hash quando configurado, e gera as versões enquadradas (1:1 e 3:4).
 */
export async function downloadAndEnhanceImage(imgItem, destPath, options = {}) {
  const primaryUrl = typeof imgItem === "string" ? imgItem : (imgItem?.src || "");
  const fallbackList = Array.isArray(imgItem?.fallbackUrls) ? imgItem.fallbackUrls : [];
  const candidateUrls = Array.from(new Set([primaryUrl, ...fallbackList].filter(Boolean))).map((u) => {
    const withProto = u.startsWith("//") ? `https:${u}` : u;
    return withProto.replace(/(_\d+x\d+|\.compact|\.medium|\.large|\.grande)\./g, ".");
  });

  if (candidateUrls.length === 0) {
    throw new Error("URL de imagem vazia ou objeto inválido");
  }

  let rawBuffer = null;
  let usedUrl = candidateUrls[0];
  let lastFetchErr = null;

  for (const fullUrl of candidateUrls) {
    let omitUaForUrl = false;
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const reqHeaders = buildImageFetchHeaders(fullUrl, omitUaForUrl);
        const response = await fetch(fullUrl, {
          headers: reqHeaders,
          signal: AbortSignal.timeout(14000),
        });

        if (!response.ok) {
          if (response.status === 403 && reqHeaders["User-Agent"] && !omitUaForUrl) {
            omitUaForUrl = true;
            const retryRes = await fetch(fullUrl, {
              headers: buildImageFetchHeaders(fullUrl, true),
              signal: AbortSignal.timeout(14000),
            });
            if (retryRes.ok) {
              const retryBuf = Buffer.from(await retryRes.arrayBuffer());
              if (retryBuf && retryBuf.length > 0) {
                rawBuffer = retryBuf;
                usedUrl = fullUrl;
                lastFetchErr = null;
                break;
              }
            }
          }
          const httpErr = new Error(`HTTP ${response.status} em ${fullUrl}`);
          httpErr.httpStatus = response.status;
          throw httpErr;
        }

        const arrayBuffer = await response.arrayBuffer();
        const candidateBuf = Buffer.from(arrayBuffer);

        if (!candidateBuf || candidateBuf.length === 0) {
          throw new Error(`Imagem baixada com tamanho 0 bytes em ${fullUrl}`);
        }
        rawBuffer = candidateBuf;
        usedUrl = fullUrl;
        lastFetchErr = null;
        break;
      } catch (err) {
        lastFetchErr = err;
        // Se for 404/403 em URL candidata (ex.: -OO.jpg indisponível), passa logo para próxima variante (ex.: 2X .webp)
        if ((err.httpStatus === 404 || err.httpStatus === 403) && candidateUrls.length > 1) {
          break;
        }
        const waitMs = 500 * Math.pow(2, attempt - 1);
        console.warn(`  ⚠️ [DOWNLOAD] Falha ao baixar imagem (${fullUrl}) na tentativa ${attempt}/3: ${err.message}`);
        if (attempt < 3) await sleep(waitMs);
      }
    }
    if (rawBuffer) break;
  }

  if (!rawBuffer) {
    throw new Error(`Falha ao baixar imagem após tentativas: ${lastFetchErr?.message || candidateUrls[0]}`);
  }

  // Inspeciona metadados reais da imagem (dimensões e formato)
  let meta = {};
  try {
    meta = await sharp(rawBuffer).metadata();
  } catch (metaErr) {
    console.warn(`  ⚠️ [IMG-META] Aviso ao inspecionar metadados (${usedUrl}): ${metaErr.message}`);
  }
  const imgW = Number(meta.width) || 0;
  const imgH = Number(meta.height) || 0;
  const shortSide = Math.min(imgW, imgH);

  if (options.minShortSidePx && shortSide > 0 && shortSide < options.minShortSidePx) {
    return {
      skipped: true,
      skipReason: "small",
      width: imgW,
      height: imgH,
      sourceUrl: usedUrl,
    };
  }

  // Deduplicação por hash (bytes brutos + digest normalizado de pixels 64x64)
  if (options.seenHashes instanceof Set) {
    const rawHash = createHash("sha256").update(rawBuffer).digest("hex");
    let pixelHash = "";
    if (meta.format) {
      try {
        const normPixels = await sharp(rawBuffer)
          .rotate()
          .flatten({ background: "#FFFFFF" })
          .resize(64, 64, { fit: "fill" })
          .removeAlpha()
          .raw()
          .toBuffer();
        pixelHash = `px:${createHash("sha256").update(normPixels).digest("hex")}`;
      } catch (pxErr) {
        console.warn(`  ⚠️ [IMG-HASH] Aviso ao calcular hash perceptual: ${pxErr.message}`);
      }
    }

    if (options.seenHashes.has(rawHash) || (pixelHash && options.seenHashes.has(pixelHash))) {
      return {
        skipped: true,
        skipReason: "duplicate",
        width: imgW,
        height: imgH,
        sourceUrl: usedUrl,
      };
    }
    options.seenHashes.add(rawHash);
    if (pixelHash) options.seenHashes.add(pixelHash);
  }

  // Converte WebP/PNG/AVIF/GIF/TIFF para JPEG de alta fidelidade antes do pipeline padrão
  let buffer = rawBuffer;
  const fmt = String(meta.format || "").toLowerCase();
  if (fmt && fmt !== "jpeg" && fmt !== "jpg") {
    buffer = await sharp(rawBuffer)
      .rotate()
      .flatten({ background: "#FFFFFF" })
      .jpeg({ quality: 95, mozjpeg: true })
      .toBuffer();
  }

  // 0. Salva cópia da imagem original recém-baixada em <skuDir>/originals/ antes do enquadramento
  if (destPath) {
    try {
      const origDir = join(dirname(destPath), ORIGINALS_DIRNAME);
      await mkdir(origDir, { recursive: true });
      const origPath = join(origDir, basename(destPath));
      if (!existsSync(origPath) || options.force) {
        await atomicWriteFile(origPath, buffer);
      }
    } catch (origErr) {
      console.warn(`  ⚠️ Falha ao salvar backup em originals/ (${basename(destPath)}): ${origErr.message}`);
    }
  }

  const isShopifySource = (options.sourceName || "shopify") === "shopify";
  const prefer1x1FullFill = Boolean((isShopifySource || options.isShirt || options.fullFill1x1 === true) && options.fullFill1x1 !== false);

  // 1. Etapa 1:1 full-fill (1200x1200 fundo #FFFFFF ocupando ~95% do espaço útil)
  let buffer1x1 = null;
  let res1x1 = null;
  if (options.dest1x1 || prefer1x1FullFill) {
    try {
      res1x1 = await enquadrar1x1(buffer, {
        ...options,
        fillMode: prefer1x1FullFill ? "full" : (options.fillMode || "full"),
      });
      buffer1x1 = res1x1.buffer;
      if (options.dest1x1) {
        await atomicWriteFile(options.dest1x1, res1x1.buffer);
      }
    } catch (err) {
      console.warn(`  ⚠️ Falha ao enquadrar em 1:1 (${basename(options.dest1x1 || destPath || "")}): ${err.message}. Salvando original.`);
      buffer1x1 = buffer;
      if (options.dest1x1) {
        await atomicWriteFile(options.dest1x1, buffer);
      }
    }
  }

  // 2. Gera versão 3:4 (vertical 900x1200 fundo #FFFFFF) para compatibilidade
  let buffer3x4 = buffer;
  let res3x4 = null;
  if (options.resize3x4 !== false) {
    try {
      res3x4 = await enquadrar3x4(buffer, options);
      buffer3x4 = res3x4.buffer;
    } catch (err) {
      console.warn(`  ⚠️ Falha ao enquadrar em 3:4 (${basename(destPath || options.dest3x4 || "")}): ${err.message}. Mantendo original.`);
    }
  }

  if (options.dest3x4) {
    await atomicWriteFile(options.dest3x4, buffer3x4);
  }

  // 3. Salva no destino principal (raiz do SKU: 01.jpg, 02.jpg...):
  //    Para fotos da Shopify e camisas em geral, prioriza 1200x1200 full-fill ocupando todo o espaço útil; para demais itens mantém 3:4 (900x1200).
  const use1x1AsRoot = Boolean(prefer1x1FullFill && buffer1x1);
  if (destPath) {
    await atomicWriteFile(
      destPath,
      use1x1AsRoot ? buffer1x1 : (options.resize3x4 !== false ? buffer3x4 : (buffer1x1 || buffer))
    );
  }

  const primaryRes = (use1x1AsRoot && res1x1) ? res1x1 : (res3x4 || res1x1);
  const modeUsed = primaryRes?.modeUsed || "original";
  const traits = await classifyFramedPhotoTraits(buffer, primaryRes, {
    sourceUrl: usedUrl,
    index: options.photoIndex || 0,
    source: options.sourceName || "shopify",
  });
  return {
    skipped: false,
    sourceUrl: usedUrl,
    width: imgW,
    height: imgH,
    convertedFromFormat: fmt && fmt !== "jpeg" && fmt !== "jpg" ? fmt : null,
    modeUsed,
    reframed: modeUsed !== "already_3x4" && modeUsed !== "already_standard_1x1_full" && modeUsed !== "original",
    alreadyStandard: modeUsed === "already_3x4" || modeUsed === "already_standard_1x1_full" || Boolean(primaryRes?.wasAlreadyStandard),
    needsManualReview: Boolean(primaryRes?.needsManualReview || res3x4?.needsManualReview || res1x1?.needsManualReview),
    reviewReason: primaryRes?.reviewReason || res3x4?.reviewReason || res1x1?.reviewReason || null,
    qualityReport: primaryRes?.qualityReport || null,
    frame1x1: res1x1 ? {
      width: res1x1.width,
      height: res1x1.height,
      widthPct: res1x1.validation?.widthPct ?? null,
      heightPct: res1x1.validation?.heightPct ?? null,
      modeUsed: res1x1.modeUsed,
    } : null,
    traits,
  };
}

/**
 * Promove automaticamente uma foto limpa de estúdio (#FFFFFF) para `01.jpg` (capa Shopee)
 * quando a foto #1 original for ambientada/complexa, banner ou reprovada para capa.
 */
export async function promoteBestStudioCoverInSkuDir(skuDir, photoRecords = []) {
  if (!skuDir || !Array.isArray(photoRecords) || photoRecords.length < 2) {
    return { promoted: false, fromFile: null, toFile: null, records: photoRecords || [] };
  }

  const firstTraits = photoRecords[0]?.traits || {};
  const firstShouldBeReplaced = Boolean(
    firstTraits.isLifestyle ||
      firstTraits.needsManualReview ||
      firstTraits.suspectedBannerOrTable ||
      photoRecords[0]?.needsManualReview
  );
  if (!firstShouldBeReplaced || (firstTraits.isStudioWhite && !firstTraits.suspectedBannerOrTable)) {
    return { promoted: false, fromFile: null, toFile: null, records: photoRecords };
  }

  const maxSearch = Math.min(photoRecords.length, 6);
  let bestIdx = -1;
  for (let i = 1; i < maxSearch; i++) {
    const t = photoRecords[i]?.traits || {};
    if (t.isStudioWhite === true && !t.suspectedBannerOrTable && !t.needsManualReview) {
      bestIdx = i;
      break;
    }
  }

  if (bestIdx < 1) {
    return { promoted: false, fromFile: null, toFile: null, records: photoRecords };
  }

  const oldNames = photoRecords.map(
    (rec, idx) => rec?.fileName || `${String(idx + 1).padStart(2, "0")}.jpg`
  );
  const rotatedSource = [
    photoRecords[bestIdx],
    ...photoRecords.slice(0, bestIdx),
    ...photoRecords.slice(bestIdx + 1),
  ];

  // Rotaciona os arquivos físicos afetados (índices 0..bestIdx) nas 4 pastas usando nomes temporários seguros
  const dirsToRotate = [
    skuDir,
    join(skuDir, "1x1"),
    join(skuDir, "3x4"),
    join(skuDir, ORIGINALS_DIRNAME),
  ];
  const stamp = `${process.pid}_${Date.now()}`;

  for (const dir of dirsToRotate) {
    if (!existsSync(dir)) continue;
    const tmpPaths = new Map();
    for (let oldIdx = 0; oldIdx <= bestIdx; oldIdx++) {
      const oldName = oldNames[oldIdx];
      const srcPath = join(dir, oldName);
      if (!existsSync(srcPath)) continue;
      const tmpPath = join(dir, `.tmp_rot_${stamp}_${oldIdx}${extname(oldName) || ".jpg"}`);
      await rename(srcPath, tmpPath);
      tmpPaths.set(oldIdx, tmpPath);
    }

    for (let oldIdx = 0; oldIdx <= bestIdx; oldIdx++) {
      const tmpPath = tmpPaths.get(oldIdx);
      if (!tmpPath) continue;
      const newSlot = oldIdx === bestIdx ? 0 : oldIdx + 1;
      const destName = oldNames[newSlot];
      await rename(tmpPath, join(dir, destName));
    }
  }

  const updatedRecords = rotatedSource.map((rec, idx) => ({
    ...rec,
    fileName: oldNames[idx],
    originalSlotBeforeCoverPromo: rec.fileName || oldNames[idx],
  }));

  console.log(
    `  🌟 [CAPA ESTÚDIO] Foto limpa ${oldNames[bestIdx]} (#FFFFFF) promovida automaticamente para ${oldNames[0]} (capa Shopee).`
  );

  return {
    promoted: true,
    fromFile: oldNames[bestIdx],
    toFile: oldNames[0],
    records: updatedRecords,
  };
}

/**
 * Reprocessa pastas já coletadas em downloads/ aplicando o novo enquadramento 3:4 (900x1200 #FFFFFF)
 * com backup obrigatório em originals/ e idempotência por manifesto (.reframe_manifest.json).
 */
async function reframeExistingFolders({ targetSku, targetDir, collection, force }) {
  console.log("═══════════════════════════════════════════════════════════════");
  console.log("  🖼️ AGENTE 1 — REPROCESSAMENTO DE FOTOS (--reframe 900x1200 #FFFFFF)");
  if (targetSku) console.log(`  SKUs alvo: ${targetSku}`);
  if (targetDir) console.log(`  Pasta alvo: ${targetDir}`);
  if (collection) console.log(`  Coleção: ${collection}`);
  if (force) console.log(`  Modo forçado (--force): reprocessa mesmo se já no manifesto`);
  console.log("═══════════════════════════════════════════════════════════════\n");

  const baseDir = collection ? join(DOWNLOADS_DIR, collection) : DOWNLOADS_DIR;
  const candidateDirs = [];

  if (targetDir) {
    if (existsSync(targetDir)) candidateDirs.push(targetDir);
  } else if (targetSku) {
    const rawSkus = targetSku.split(/[,;\s]+/).map(s => s.trim().toUpperCase()).filter(Boolean);
    for (const singleSku of rawSkus) {
      const parentSku = extractParentSku(singleSku, singleSku);
      const found = await findExistingModelDir(baseDir, singleSku, parentSku, true)
        || (!collection ? await findExistingModelDir(DOWNLOADS_DIR, singleSku, parentSku, true) : null);
      if (found) {
        candidateDirs.push({ dir: found, requestedSku: singleSku });
      } else {
        console.warn(`⚠️ Pasta não encontrada em downloads/ para o SKU: ${singleSku}`);
      }
    }
  } else if (existsSync(baseDir)) {
    const topEntries = await readdir(baseDir, { withFileTypes: true });
    for (const ent of topEntries) {
      if (!ent.isDirectory()) continue;
      if (ent.name === "1x1" || ent.name === "3x4" || ent.name === ORIGINALS_DIRNAME) continue;
      const fullPath = join(baseDir, ent.name);
      const subEntries = await readdir(fullPath, { withFileTypes: true }).catch(() => []);
      const hasDirectImages = subEntries.some(e => e.isFile() && /\.(jpe?g|png|webp)$/i.test(e.name));
      if (hasDirectImages) {
        candidateDirs.push({ dir: fullPath, requestedSku: ent.name });
      } else {
        for (const sub of subEntries) {
          if (sub.isDirectory() && sub.name !== "1x1" && sub.name !== "3x4" && sub.name !== ORIGINALS_DIRNAME) {
            const subPath = join(fullPath, sub.name);
            const subFiles = await readdir(subPath, { withFileTypes: true }).catch(() => []);
            if (subFiles.some(e => e.isFile() && /\.(jpe?g|png|webp)$/i.test(e.name))) {
              candidateDirs.push({ dir: subPath, requestedSku: sub.name });
            }
          }
        }
      }
    }
  }

  // Deduplica por caminho físico real (evita reprocessar junctions de tamanho/categoria várias vezes)
  const seenPhysicalDirs = new Map(); // realPath -> res
  let fotosReenquadradas = 0;
  let fotosJaNoPadrao = 0;
  let skusComFotos = 0;
  const skusRevisaoManualMap = new Map();
  const skuResults = [];

  for (const item of candidateDirs) {
    const dir = typeof item === "string" ? item : item.dir;
    const skuLabel = typeof item === "string" ? basename(item) : (item.requestedSku || basename(item));
    let realDir = dir;
    try {
      realDir = realpathSync(dir);
    } catch {}

    let res = seenPhysicalDirs.get(realDir);
    if (!res) {
      console.log(`📁 Processando pasta: ${skuLabel} (${relative(DOWNLOADS_DIR, realDir) || basename(realDir)})`);
      res = await organizarPastaSkuDual(realDir, { force });
      seenPhysicalDirs.set(realDir, res);
      fotosReenquadradas += res.reframedCount || 0;
      fotosJaNoPadrao += res.alreadyStandardCount || 0;
      console.log(
        `  ✅ ${skuLabel}: ${res.reframedCount} reenquadrada(s), ${res.alreadyStandardCount} já no padrão` +
        (res.needsManualReview ? ` | ⚠️ REVISAR MANUALMENTE (${res.manualReviewFiles.map(m => m.file).join(", ")})` : "")
      );
    } else {
      console.log(`  🔗 ${skuLabel}: compartilha pasta física já processada (${basename(realDir)})`);
    }

    if (res.totalFiles > 0) {
      skusComFotos++;
      if (res.needsManualReview) {
        const reason = res.manualReviewFiles.map(m => `${m.file}: ${m.reason}`).join("; ");
        skusRevisaoManualMap.set(skuLabel, reason);
      }
      const relFolder = `downloads/${relative(DOWNLOADS_DIR, dir).replace(/\\/g, "/")}`;
      skuResults.push({
        sku: skuLabel,
        status: "ok",
        qtd_fotos: res.totalFiles,
        fotos_reenquadradas: res.reframedCount || 0,
        fotos_ja_no_padrao: res.alreadyStandardCount || 0,
        revisar_manualmente: Boolean(res.needsManualReview),
        motivo_revisao: res.needsManualReview ? res.manualReviewFiles.map(m => `${m.file}: ${m.reason}`).join("; ") : null,
        pasta: relFolder,
        motivo_erro: null,
        fromCache: true,
        titulo: skuLabel,
      });
    }
  }

  const skusRevisaoManual = Array.from(skusRevisaoManualMap.entries()).map(([sku, motivo]) => ({ sku, motivo }));
  const resultPayload = {
    totalLote: candidateDirs.length,
    processados: candidateDirs.length,
    comFotos: skusComFotos,
    scraped: skusComFotos,
    reutilizados: skusComFotos,
    naoEncontrados: [],
    semFotos: [],
    errosRede: [],
    ambiguos: [],
    pendentesRestantes: 0,
    baixadosNovos: 0,
    erros: 0,
    pendentesEncontrados: candidateDirs.length,
    totalRequisicoesRede: 0,
    fotosReenquadradas,
    fotosJaNoPadrao,
    skusRevisaoManual,
    items: skuResults,
  };

  console.log("\n═══════════════════════════════════════════════════════════════");
  console.log(`  🏁 Reenquadramento 3:4 (900x1200 #FFFFFF) concluído!`);
  console.log(`  📸 Fotos reenquadradas: ${fotosReenquadradas} | Já estavam no padrão: ${fotosJaNoPadrao}`);
  if (skusRevisaoManual.length > 0) {
    console.log(`  ⚠️ SKUs marcados para revisão manual (${skusRevisaoManual.length}): ${skusRevisaoManual.map(s => s.sku).join(", ")}`);
  }
  console.log("═══════════════════════════════════════════════════════════════\n");

  console.log(`AGENT1_RESULT ${JSON.stringify(resultPayload)}`);
  process.exit(skusComFotos > 0 ? 0 : 2);
}

async function purgeOldImagesInSkuDir(skuDir) {
  if (!skuDir || !existsSync(skuDir)) return;
  const subDirs = [skuDir, join(skuDir, "1x1"), join(skuDir, "3x4"), join(skuDir, ORIGINALS_DIRNAME)];
  for (const sub of subDirs) {
    if (!existsSync(sub)) continue;
    const files = await readdir(sub).catch((err) => {
      console.warn(`  ⚠️ [LIMPEZA] Aviso ao listar ${sub}: ${err.message}`);
      return [];
    });
    for (const f of files) {
      if (/\.(jpe?g|png|webp)$/i.test(f) || f === REFRAME_MANIFEST_FILENAME) {
        await unlink(join(sub, f)).catch((err) => {
          console.warn(`  ⚠️ [LIMPEZA] Aviso ao remover ${f}: ${err.message}`);
        });
      }
    }
  }
}

async function main() {
  setupLockAutoRelease("agent1");
  resetMercadoLivreRunCounters();
  const {
    inputFile,
    limit,
    targetSku,
    collection: argCollection,
    retryErrors,
    resize3x4,
    reframe,
    force,
    targetDir,
    forcedSource,
    disableMercadoLivre,
    importMapFile,
    mlMapFile,
  } = parseArgs();

  if (importMapFile) {
    const importedRes = await importMagis5ReportToMap(
      importMapFile,
      mlMapFile || SOURCE_CONFIG.mercadolivre.mapFile
    );
    console.log(
      `✅ Mapa Mercado Livre atualizado (${importedRes.mapFilePath}): ${importedRes.imported} anúncio(s) importado(s), ${importedRes.skipped} ignorado(s), total no mapa: ${importedRes.totalInMap}.`
    );
    return;
  }

  if (reframe) {
    await reframeExistingFolders({ targetSku, targetDir, collection: argCollection, force });
    return;
  }

  const activeSources = resolveActiveSources({ forcedSource, disableMercadoLivre });

  console.log("═══════════════════════════════════════════════════════════════");
  console.log("  🎣 AGENTE 1 — SCRAPER COM ENQUADRAMENTO DUAL (1:1 & 3:4)");
  console.log(`  Arquivo de entrada: ${inputFile}`);
  console.log(`  Fontes ativas: ${activeSources.join(" → ")}${forcedSource ? ` (forçada: ${forcedSource})` : ""}`);
  if (limit) console.log(`  Limite: ${limit} produtos`);
  if (targetSku) console.log(`  SKU específico: ${targetSku}`);
  console.log(`  Subpastas: 1x1 (1200x1200) e 3x4 (900x1200) ativadas`);
  console.log("═══════════════════════════════════════════════════════════════\n");

  let records = [];
  if (existsSync(inputFile)) {
    try {
      const csvContent = await readFile(inputFile, "utf-8");
      records = parseFlexibleCsv(csvContent);
    } catch (csvReadErr) {
      console.warn(`⚠️ [SCRAPER] Aviso ao ler CSV (${inputFile}): ${csvReadErr.message}`);
    }
  }

  const collection = argCollection || (targetSku ? "" : (records[0]?.colecao || ""));
  const targetBaseDir = collection ? join(DOWNLOADS_DIR, collection) : DOWNLOADS_DIR;
  await mkdir(targetBaseDir, { recursive: true });

  if (collection) {
    console.log(`📁 Coleção / Pasta de Destino: ${targetBaseDir}\n`);
  }

  let pendentes = [];
  if (targetSku) {
    const rawSkus = targetSku.split(/[,;\s]+/).map(s => s.trim().toUpperCase()).filter(Boolean);
    console.log(`🎯 SKUs alvo informados para download (${rawSkus.length}): ${rawSkus.join(", ")}`);
    for (const singleSku of rawSkus) {
      // No modo --sku, se o código exato existir no CSV usa seus metadados;
      // se o CSV tiver variações filhas da família (ex: DANCARINA95_COR1, FLATCORE103_44), herda título/cod_sankhya/classificação do grupo
      const exactMatch = records.filter(r => String(r.sku || "").trim().toUpperCase() === singleSku);
      if (exactMatch.length > 0) {
        pendentes.push(...exactMatch);
      } else {
        const familyMatch = records.filter(r => {
          const rSku = String(r.sku || "").trim().toUpperCase();
          if (!rSku) return false;
          const rParent = extractParentSku(rSku, r.titulo_bruto || "").toUpperCase();
          return rParent === singleSku || rSku.startsWith(`${singleSku}_`) || rSku.startsWith(`${singleSku}-`);
        });
        if (familyMatch.length > 0) {
          const firstVar = familyMatch[0];
          pendentes.push({
            sku: singleSku,
            titulo_bruto: firstVar.titulo_bruto || singleSku,
            cod_sankhya: firstVar.cod_sankhya || "",
            classificacao: firstVar.classificacao || "",
          });
        } else {
          pendentes.push({ sku: singleSku, titulo_bruto: singleSku });
        }
      }
    }
    // Remove duplicatas mantendo a ordem
    pendentes = Array.from(new Map(pendentes.map(p => [p.sku, p])).values());
  } else {
    if (records.length === 0) {
      console.error(`❌ Arquivo de lote não encontrado ou vazio: ${inputFile}`);
      process.exit(1);
    }
    if (retryErrors) {
      pendentes = records.filter(r => r.status === "pendente" || !r.status || (typeof r.status === "string" && r.status.startsWith("erro")));
    } else {
      pendentes = records.filter(r => r.status === "pendente" || !r.status);
    }
  }

  // Contadores e detalhes estruturados por SKU para o relatório AGENT1_RESULT
  let totalPendentesEncontrados = pendentes.length;
  let sucessos = 0;
  let reutilizados = 0;
  let erros = 0;
  let fotosReenquadradas = 0;
  let fotosJaNoPadrao = 0;
  const skusRevisaoManualMap = new Map(); // sku -> motivo
  const reframedPhysicalDirs = new Map(); // realPath -> organizarPastaSkuDual result
  const naoEncontrados = [];
  const errosRede = [];
  const semFotos = [];
  const ambiguos = [];
  const outroVendedor = [];
  const bloqueiosMl = [];
  const contagemPorFonte = { shopify: 0, mercadolivre: 0, cache: 0 };
  const skuResults = [];

  if (pendentes.length === 0) {
    const totalRecords = records.length;
    const scrapedCount = records.filter(r => r.status === "scraped").length;
    const errorCount = records.filter(r => typeof r.status === "string" && r.status.startsWith("erro")).length;
    const otherCount = totalRecords - scrapedCount - errorCount;

    console.log("═══════════════════════════════════════════════════════════════");
    console.log("ℹ️ Nenhum produto pendente para download no lote atual.");
    console.log(`   Total no arquivo: ${totalRecords}`);
    console.log(`   Já baixados (scraped): ${scrapedCount}`);
    console.log(`   Com erro anteriormente: ${errorCount}`);
    if (otherCount > 0) console.log(`   Outros status: ${otherCount}`);
    if (errorCount > 0) {
      console.log("👉 Dica: Para reprocessar os produtos que falharam, use a opção '--retry-errors'.");
    }
    console.log("═══════════════════════════════════════════════════════════════\n");

    const zeroResult = {
      totalLote: totalRecords,
      processados: 0,
      comFotos: scrapedCount,
      scraped: scrapedCount,
      reutilizados: 0,
      naoEncontrados: [],
      semFotos: [],
      errosRede: [],
      ambiguos: [],
      pendentesRestantes: 0,
      baixadosNovos: 0,
      erros: errorCount,
      pendentesEncontrados: 0,
      totalRequisicoesRede: 0,
      fotosReenquadradas: 0,
      fotosJaNoPadrao: 0,
      skusRevisaoManual: [],
      items: []
    };
    console.log(`AGENT1_RESULT ${JSON.stringify(zeroResult)}`);
    process.exit(scrapedCount > 0 && errorCount === 0 ? 0 : (scrapedCount > 0 ? 3 : 2));
  }

  if (limit && limit > 0) {
    pendentes = pendentes.slice(0, limit);
  }

  console.log(`Encontrados ${pendentes.length} produtos para processar nesta execução.\n`);

  const downloadedShirtModels = new Map(); // parentSku -> { sourceDir, sku, count, titulo_bruto, classificacao }

  for (let i = 0; i < pendentes.length; i++) {
    const item = pendentes[i];
    const sku = item.sku;
    const progresso = `[${i + 1}/${pendentes.length}]`;

    const parentSku = extractParentSku(sku, item.titulo_bruto || "");
    const variation = extractVariationSuffix(sku, item.titulo_bruto || "");

    // Se já baixamos o modelo pai nesta execução e o item veio do --sku sem título/classificação, herda metadados da camisa
    if (parentSku && downloadedShirtModels.has(parentSku)) {
      const cachedParent = downloadedShirtModels.get(parentSku);
      if (!item.titulo_bruto || item.titulo_bruto === sku) {
        item.titulo_bruto = cachedParent.titulo_bruto || item.titulo_bruto;
      }
      if (!item.classificacao && cachedParent.classificacao) {
        item.classificacao = cachedParent.classificacao;
      }
    }

    let isShirtSize = isShirtOrClothingSize(item, parentSku, variation);
    const categoryFolder = getModelCategory(parentSku || sku);
    const skuDir = collection ? join(targetBaseDir, sku) : join(DOWNLOADS_DIR, sku);
    // Estrutura unificada canônica: novas coletas vão exclusivamente para downloads/<sku>/ (evitando duplicatas em downloads/<CAT>/<sku>/)
    const catSkuDir = null;
    const displayRelativeFolder = collection
      ? `downloads/${collection}/${sku}`
      : `downloads/${sku}`;

    // REGRA 1: Se for variação de tamanho da mesma camisa e já baixamos uma variação deste modelo nesta execução
    if (isShirtSize && downloadedShirtModels.has(parentSku)) {
      const parentInfo = downloadedShirtModels.get(parentSku);
      console.log(`${progresso} 👕 [REGRA CAMISA] ${sku} (Tamanho ${variation || 'variação'}): Fotos já baixadas via ${parentInfo.sku} (${parentSku}). Reutilizando imagens sem baixar novamente.`);

      try {
        if (!existsSync(skuDir)) {
          await mkdir(dirname(skuDir), { recursive: true });
          try {
            symlinkSync(parentInfo.sourceDir, skuDir, "junction");
          } catch (symErr) {
            console.warn(`  ⚠️ [JUNCTION] Fallback para cópia física (${sku}): ${symErr.message}`);
            await cp(parentInfo.sourceDir, skuDir, { recursive: true });
          }
        }
        if (catSkuDir && !existsSync(catSkuDir)) {
          try {
            await mkdir(dirname(catSkuDir), { recursive: true });
            symlinkSync(skuDir, catSkuDir, "junction");
          } catch (symCatErr) {
            console.warn(`  ⚠️ [JUNCTION] Fallback cópia categoria (${sku}): ${symCatErr.message}`);
            await cp(skuDir, catSkuDir, { recursive: true });
          }
        }
        const validCount = await countValidPhotosInDir(skuDir);
        const parentFonte = parentInfo.fonte || "shopify";
        if (parentInfo.revisarManualmente && parentInfo.motivoRevisao) {
          skusRevisaoManualMap.set(sku, parentInfo.motivoRevisao);
        }
        contagemPorFonte.cache++;
        item.status = "scraped";
        sucessos++;
        reutilizados++;
        skuResults.push({
          sku,
          status: "cache",
          qtd_fotos: validCount || parentInfo.count || 0,
          pasta: displayRelativeFolder,
          motivo_erro: null,
          fromCache: true,
          reusedFromSku: parentInfo.sku,
          fonte: parentFonte,
          mlb_id: parentInfo.mlbId || null,
          fonte_dominio: parentInfo.fonteDominio || null,
          fonte_url: parentInfo.fonteUrl || null,
          revisar_manualmente: Boolean(parentInfo.revisarManualmente),
          motivo_revisao: parentInfo.motivoRevisao || null,
          titulo: item.titulo_bruto || sku
        });
      } catch (linkErr) {
        console.warn(`  ⚠️ Falha ao vincular imagens para ${sku}: ${linkErr.message}`);
      }

      if (records.length > 0 && existsSync(inputFile)) {
        try {
          const updatedCsv = stringify(records, { header: true, columns: Object.keys(records[0]) });
          await writeFile(inputFile, updatedCsv, "utf-8");
        } catch (csvErr) {
          console.error(`⚠️ [SCRAPER] Erro ao salvar progresso no CSV (${inputFile}):`, csvErr.message);
        }
      }
      continue;
    }

    // REGRA 2: Se fotos para este SKU (ou modelo pai se for camisa) já existem no disco de execuções anteriores
    let existingImagesDir = !force
      ? await findExistingModelDir(targetBaseDir, sku, parentSku, isShirtSize)
      : null;
    if (!force && !existingImagesDir && !collection) {
      existingImagesDir = await findExistingModelDir(DOWNLOADS_DIR, sku, parentSku, isShirtSize);
    }

    // Se o usuário forçou explicitamente --fonte <shopify|mercadolivre> e a pasta antiga não tem fonte.json da mesma fonte, refaz a busca
    let existingSourceManifest = existingImagesDir ? await readSourceManifest(existingImagesDir) : null;
    if (
      existingImagesDir &&
      forcedSource &&
      forcedSource !== "auto" &&
      (!existingSourceManifest || existingSourceManifest.fonte !== forcedSource)
    ) {
      console.log(
        `${progresso} 🔄 Fonte "${forcedSource}" forçada via CLI e pasta local sem manifesto correspondente (${existingSourceManifest?.fonte || "legado"}); buscando na fonte solicitada...`
      );
      existingImagesDir = null;
      existingSourceManifest = null;
    }

    if (existingImagesDir) {
      const cachedPhotoCount = await countValidPhotosInDir(existingImagesDir);
      const cachedFonte = existingSourceManifest?.fonte || "shopify";
      const cachedMlbId = existingSourceManifest?.itemId || null;
      console.log(
        `${progresso} ⚡ [CACHE LOCAL] ${cachedPhotoCount} foto(s) para ${sku} já existem no disco em ${basename(existingImagesDir)}${existingSourceManifest ? ` (fonte: ${cachedFonte}${cachedMlbId ? ` · ${cachedMlbId}` : ""})` : ""}. Verificando padrão 3:4 (900x1200 #FFFFFF)...`
      );
      try {
        let realExisting = existingImagesDir;
        try {
          realExisting = realpathSync(existingImagesDir);
        } catch (rpErr) {
          console.warn(`  ⚠️ [REALPATH] Aviso em ${existingImagesDir}: ${rpErr.message}`);
        }

        let frameRes = reframedPhysicalDirs.get(realExisting);
        if (!frameRes && resize3x4 !== false) {
          frameRes = await organizarPastaSkuDual(realExisting, { force });
          reframedPhysicalDirs.set(realExisting, frameRes);
          fotosReenquadradas += frameRes.reframedCount || 0;
          fotosJaNoPadrao += frameRes.alreadyStandardCount || 0;
        }
        const reviewReasons = [];
        if (frameRes?.needsManualReview) {
          reviewReasons.push(frameRes.manualReviewFiles.map(m => `${m.file}: ${m.reason}`).join("; "));
        }
        if ((cachedFonte === "mercadolivre" && !existingSourceManifest?.photoFlags) || existingSourceManifest?.revisarFotos) {
          reviewReasons.push("revisar fotos (origem Mercado Livre)");
        }
        if (existingSourceManifest?.avisoTitulo) {
          reviewReasons.push(existingSourceManifest.avisoTitulo);
        }
        const combinedReviewReason = reviewReasons.length > 0 ? reviewReasons.join(" | ") : null;
        if (combinedReviewReason) {
          skusRevisaoManualMap.set(sku, combinedReviewReason);
          console.warn(`  ⚠️ [${sku}] Marcado para REVISÃO MANUAL: ${combinedReviewReason}`);
        }

        if (!existsSync(skuDir)) {
          await mkdir(dirname(skuDir), { recursive: true });
          try {
            symlinkSync(existingImagesDir, skuDir, "junction");
          } catch (symErr) {
            console.warn(`  ⚠️ [JUNCTION] Fallback para cópia física (${sku}): ${symErr.message}`);
            await cp(existingImagesDir, skuDir, { recursive: true });
          }
        }
        if (catSkuDir && !existsSync(catSkuDir)) {
          try {
            await mkdir(dirname(catSkuDir), { recursive: true });
            symlinkSync(skuDir, catSkuDir, "junction");
          } catch (symCatErr) {
            console.warn(`  ⚠️ [JUNCTION] Fallback cópia categoria (${sku}): ${symCatErr.message}`);
            await cp(skuDir, catSkuDir, { recursive: true });
          }
        }
        if (isShirtSize) {
          downloadedShirtModels.set(parentSku, {
            sourceDir: existingImagesDir,
            sku,
            count: cachedPhotoCount,
            titulo_bruto: item.titulo_bruto,
            classificacao: item.classificacao,
            fonte: cachedFonte,
            mlbId: cachedMlbId,
            fonteDominio: existingSourceManifest?.dominio || null,
            fonteUrl: existingSourceManifest?.url || null,
            revisarManualmente: Boolean(combinedReviewReason),
            motivoRevisao: combinedReviewReason,
          });
        }
        contagemPorFonte.cache++;
        item.status = "scraped";
        sucessos++;
        reutilizados++;
        skuResults.push({
          sku,
          status: "cache",
          qtd_fotos: cachedPhotoCount,
          fotos_reenquadradas: frameRes?.reframedCount || 0,
          fotos_ja_no_padrao: frameRes?.alreadyStandardCount || 0,
          revisar_manualmente: Boolean(combinedReviewReason),
          motivo_revisao: combinedReviewReason,
          pasta: displayRelativeFolder,
          motivo_erro: null,
          fromCache: true,
          reusedFromSku: null,
          fonte: cachedFonte,
          mlb_id: cachedMlbId,
          fonte_dominio: existingSourceManifest?.dominio || null,
          fonte_url: existingSourceManifest?.url || null,
          titulo: item.titulo_bruto || sku
        });

        if (records.length > 0 && existsSync(inputFile)) {
          try {
            const updatedCsv = stringify(records, { header: true, columns: Object.keys(records[0]) });
            await writeFile(inputFile, updatedCsv, "utf-8");
          } catch (csvErr) {
            console.error(`⚠️ [SCRAPER] Erro ao salvar progresso no CSV (${inputFile}):`, csvErr.message);
          }
        }
        continue;
      } catch (cacheErr) {
        console.warn(`  ⚠️ Falha ao vincular imagens do cache local para ${sku}: ${cacheErr.message}`);
      }
    }

    // Caso contrário: percorre a cadeia configurada de fontes (ex.: shopify -> mercadolivre)
    console.log(`${progresso} 🔍 Buscando produto (${activeSources.join(" → ")}): ${sku} - ${item.titulo_bruto || ""}`);

    try {
      let resolvedProduct = null;
      let shopifyFailureInfo = null;
      let mlFailureInfo = null;

      for (const sourceName of activeSources) {
        if (sourceName === "shopify") {
          const searchRes = await fetchProductFromShopify(sku, parentSku, item.titulo_bruto || "");
          const shopifyData = searchRes?.product;

          if (shopifyData && Array.isArray(shopifyData.images) && shopifyData.images.length > 0) {
            const domainHost = String(shopifyData._sourceDomain || "")
              .replace(/^https?:\/\//i, "")
              .replace(/^www\./i, "");
            resolvedProduct = {
              ...shopifyData,
              _source: "shopify",
              _sourceDomain: domainHost || shopifyData._sourceDomain,
              _itemId: null,
              _sourceUrl: shopifyData.handle
                ? `${shopifyData._sourceDomain}/products/${shopifyData.handle}`
                : shopifyData._sourceDomain,
              _fromMemCache: Boolean(searchRes.fromCache),
            };
            // Regra inegociável: se o Shopify resolveu com fotos, NÃO consulta o Mercado Livre!
            break;
          }

          if (shopifyData && (!shopifyData.images || shopifyData.images.length === 0)) {
            shopifyFailureInfo = { type: "sem_fotos", message: "sem fotos cadastradas no Shopify" };
            console.warn(
              `${progresso} ⚠️ SKU ${sku} encontrado na Shopify porém sem fotos cadastradas${activeSources.includes("mercadolivre") ? "; acionando fallback Mercado Livre..." : "."}`
            );
          } else if (searchRes?.ambiguous) {
            shopifyFailureInfo = {
              type: "ambiguo",
              message: "produto ambíguo na Shopify (múltiplos modelos distintos coincidem com o SKU)",
            };
            console.warn(`${progresso} ⚠️ Múltiplos produtos distintos casaram com ${sku} na Shopify.`);
            break;
          } else if (searchRes?.networkError) {
            const detail = searchRes.errorDetail || "falha de conexão";
            shopifyFailureInfo = {
              type: "rede",
              message: /429/.test(detail)
                ? `HTTP 429 na Shopify (${detail})`
                : (/timeout/i.test(detail) ? `timeout na Shopify (${detail})` : `falha de rede na Shopify (${detail})`),
            };
            console.warn(`${progresso} ⚠️ Erro de rede ao consultar Shopify (${detail}).`);
          } else {
            shopifyFailureInfo = { type: "nao_encontrado", message: "produto não encontrado no Shopify" };
            if (activeSources.includes("mercadolivre")) {
              console.log(`${progresso} ↪️ Não encontrado nos sites Shopify BRK; consultando fallback Mercado Livre...`);
            }
          }
        } else if (sourceName === "mercadolivre") {
          const mlRes = await fetchProductFromMercadoLivre({
            sku,
            parentSku,
            item,
            allRecords: records,
            options: {
              mapFile: mlMapFile || SOURCE_CONFIG.mercadolivre.mapFile,
            },
          });

          // Se o Magis5 revelou handles da Shopify (seja por item sem estoque OU em conjunto com anúncio pausado no ML),
          // prioriza Shopify antes de usar fotos pausadas do ML!
          let rescuedViaShopifyHandle = false;
          if (
            Array.isArray(mlRes?.shopifyHandleCandidates) &&
            mlRes.shopifyHandleCandidates.length > 0 &&
            (!mlRes?.product || mlRes.product._isPausedListing)
          ) {
            const normTargetParent = normalizeParentCode(parentSku || sku, item.titulo_bruto || "");
            const cleanSkuUpper = String(sku).trim().toUpperCase();
            const recoveredShopify = await tryFetchShopifyByHandles(
              mlRes.shopifyHandleCandidates,
              normTargetParent,
              cleanSkuUpper
            );
            if (recoveredShopify && Array.isArray(recoveredShopify.images) && recoveredShopify.images.length > 0) {
              const domainHost = String(recoveredShopify._sourceDomain || "")
                .replace(/^https?:\/\//i, "")
                .replace(/^www\./i, "");
              resolvedProduct = {
                ...recoveredShopify,
                _source: "shopify",
                _sourceDomain: domainHost || recoveredShopify._sourceDomain,
                _itemId: null,
                _sourceUrl: recoveredShopify.handle
                  ? `${recoveredShopify._sourceDomain}/products/${recoveredShopify.handle}`
                  : recoveredShopify._sourceDomain,
                _discoveryMethod: "magis5_shopify_handle_js",
                _fromMemCache: false,
              };
              parentProductCache.set(normTargetParent, { product: recoveredShopify });
              rescuedViaShopifyHandle = true;
              break;
            }
          }

          if (!rescuedViaShopifyHandle && mlRes?.product && Array.isArray(mlRes.product.images) && mlRes.product.images.length > 0) {
            resolvedProduct = mlRes.product;
            break;
          }
          mlFailureInfo = mlRes || {
            errorCode: "ML_UNMAPPED",
            errorMessage: "SKU sem anúncio mapeado no Mercado Livre",
          };
        }
      }

      // Se nenhuma fonte resolveu o produto com fotos, classifica o erro de forma explícita e distinta
      if (!resolvedProduct) {
        let errReason = "produto não encontrado no site";

        if (mlFailureInfo) {
          const code = mlFailureInfo.errorCode;
          const mlMsg = mlFailureInfo.errorMessage || "falha no Mercado Livre";
          const prefix = activeSources.includes("shopify") ? "não encontrado no Shopify; " : "";

          if (code === "ML_WRONG_SELLER") {
            errReason = `${prefix}${mlMsg}`;
            outroVendedor.push(sku);
          } else if (code === "ML_BLOCKED" || code === "ML_BLOCKED_OR_OFFLINE" || code === "ML_LIMIT_REACHED") {
            errReason = mlMsg;
            bloqueiosMl.push(sku);
            errosRede.push(sku);
          } else if (code === "ML_NO_PHOTOS") {
            errReason = `${prefix}${mlMsg}`;
            semFotos.push(sku);
          } else if (code === "ML_PAUSED" || code === "ML_REMOVED" || code === "ML_REDIRECTED_OTHER_ITEM") {
            errReason = `${prefix}${mlMsg}`;
            naoEncontrados.push(sku);
          } else if (code === "ML_UNMAPPED") {
            errReason = activeSources.includes("shopify")
              ? "não encontrado no Shopify nem no Mercado Livre (SKU sem anúncio mapeado)"
              : `SKU sem anúncio mapeado (${mlMsg})`;
            naoEncontrados.push(sku);
          } else {
            errReason = `${prefix}${mlMsg}`;
            errosRede.push(sku);
          }
        } else if (shopifyFailureInfo) {
          errReason = shopifyFailureInfo.message;
          if (shopifyFailureInfo.type === "ambiguo") ambiguos.push(sku);
          else if (shopifyFailureInfo.type === "rede") errosRede.push(sku);
          else if (shopifyFailureInfo.type === "sem_fotos") semFotos.push(sku);
          else naoEncontrados.push(sku);
        } else {
          naoEncontrados.push(sku);
        }

        console.warn(`${progresso} ❌ [${sku}] ${errReason}`);
        item.status = `erro: ${errReason}`;
        erros++;
        skuResults.push({
          sku,
          status: "erro",
          qtd_fotos: 0,
          pasta: null,
          motivo_erro: errReason,
          fromCache: false,
          fonte: null,
          mlb_id: mlFailureInfo?.itemId || null,
          titulo: item.titulo_bruto || sku
        });
        continue;
      }

      const isFromMl = resolvedProduct._source === "mercadolivre";
      if (isFromMl) {
        console.log(
          `${progresso} 🟡 Encontrado no Mercado Livre (${resolvedProduct._itemId} · vendedor: "${resolvedProduct._seller}" · via ${resolvedProduct._discoveryMethod}) — "${resolvedProduct.title || sku}"`
        );
      } else {
        console.log(
          `${progresso} 🌐 Encontrado em: ${resolvedProduct._sourceDomain}${resolvedProduct._fromMemCache ? " (via cache)" : ""} — "${resolvedProduct.title || sku}"`
        );
      }

      const originalErpTitle = item.titulo_bruto || "";

      // Para SKUs fora do CSV (modo --sku), enriquece titulo_bruto e classificacao com os dados reais da fonte
      // para que isShirtOrClothingSize() e a regra de camisa funcionem exatamente como no lote CSV
      if (!item.titulo_bruto || item.titulo_bruto.toUpperCase() === sku.toUpperCase()) {
        item.titulo_bruto = resolvedProduct.title || item.titulo_bruto;
      }
      if (!item.classificacao) {
        const tagsStr = Array.isArray(resolvedProduct.tags) ? resolvedProduct.tags.join(" ") : String(resolvedProduct.tags || "");
        item.classificacao = [resolvedProduct.product_type || "", tagsStr].filter(Boolean).join(" ").trim();
      }
      isShirtSize = isShirtOrClothingSize(item, parentSku, variation);
      const isClothingProduct = isShirtSize || isClothingItem(item, parentSku || sku);

      const images = resolvedProduct.images || [];
      if (images.length === 0) {
        const errReason = isFromMl ? "sem fotos na galeria do Mercado Livre" : "sem fotos cadastradas no site";
        console.warn(`${progresso} ⚠️ SKU ${sku} sem imagens disponíveis (${errReason}).`);
        item.status = `erro: ${errReason}`;
        semFotos.push(sku);
        erros++;
        skuResults.push({
          sku,
          status: "erro",
          qtd_fotos: 0,
          pasta: null,
          motivo_erro: errReason,
          fromCache: false,
          fonte: resolvedProduct._source,
          mlb_id: resolvedProduct._itemId || null,
          titulo: item.titulo_bruto || sku
        });
        continue;
      }

      // Se estamos sobrescrevendo pasta antiga (--force ou --fonte forçada), limpa imagens antigas antes
      if (existsSync(skuDir)) {
        await purgeOldImagesInSkuDir(skuDir);
      }

      await mkdir(skuDir, { recursive: true });

      // Cria subpastas 1x1 e 3x4 dentro da pasta do SKU
      const dir1x1 = join(skuDir, "1x1");
      const dir3x4 = join(skuDir, "3x4");
      await mkdir(dir1x1, { recursive: true });
      await mkdir(dir3x4, { recursive: true });

      const maxPhotosLimit = isFromMl ? SOURCE_CONFIG.mercadolivre.maxPhotosPerSku : images.length;
      const minShortSidePx = isFromMl ? SOURCE_CONFIG.mercadolivre.minShortSidePx : 0;
      const seenHashes = new Set();

      console.log(
        `${progresso} 📥 Baixando até ${Math.min(images.length, maxPhotosLimit)} foto(s) para ${sku} (${isFromMl ? `Mercado Livre ${resolvedProduct._itemId}` : `Shopify ${resolvedProduct._sourceDomain}`}): salvando em ${isFromMl ? "raiz (900x1200 #FFFFFF) + 1:1 (1200x1200) e 3:4 (900x1200)" : "raiz + 1:1 (1200x1200 full-fill #FFFFFF) e 3:4 (900x1200)"}...`
      );

      let downloadedForSku = 0;
      let reframedForSku = 0;
      let alreadyStandardForSku = 0;
      let skippedSmallForSku = Number(resolvedProduct._skippedDeclaredSmall || 0);
      let skippedDuplicateForSku = 0;
      let photoRecordsForSku = [];
      const manualReviewPhotosForSku = [];
      const failedPhotosForSku = [];

      for (let idx = 0; idx < images.length; idx++) {
        if (downloadedForSku >= maxPhotosLimit) {
          console.log(`  ℹ️ [${sku}] Limite de ${maxPhotosLimit} fotos atingido; ignorando ${images.length - idx} restante(s).`);
          break;
        }

        const imgItem = images[idx];
        const nextFileIndex = downloadedForSku + 1;
        const numStr = String(nextFileIndex).padStart(2, "0");
        const destRoot = join(skuDir, `${numStr}.jpg`);
        const dest1x1 = join(dir1x1, `${numStr}.jpg`);
        const dest3x4 = join(dir3x4, `${numStr}.jpg`);

        try {
          const dlRes = await downloadAndEnhanceImage(imgItem, destRoot, {
            resize3x4,
            dest1x1,
            dest3x4,
            force: true,
            minShortSidePx,
            seenHashes,
            photoIndex: idx,
            isShirt: isShirtSize,
            sourceName: resolvedProduct._source || "shopify",
          });

          if (dlRes?.skipped) {
            if (dlRes.skipReason === "small") {
              skippedSmallForSku++;
              console.log(
                `  ⏭️ [${sku}] Foto ${idx + 1} ignorada por tamanho menor que ${minShortSidePx}px (${dlRes.width}x${dlRes.height})`
              );
            } else if (dlRes.skipReason === "duplicate") {
              skippedDuplicateForSku++;
              console.log(`  ⏭️ [${sku}] Foto ${idx + 1} ignorada por ser duplicada (hash idêntico)`);
            }
            continue;
          }

          downloadedForSku++;
          const srcUrl = dlRes.sourceUrl || (typeof imgItem === "string" ? imgItem : imgItem?.src);
          photoRecordsForSku.push({
            fileName: `${numStr}.jpg`,
            sourceUrl: srcUrl,
            needsManualReview: Boolean(dlRes?.needsManualReview),
            reviewReason: dlRes?.reviewReason || null,
            alreadyStandard: Boolean(dlRes?.alreadyStandard),
            traits: dlRes?.traits || {
              isStudioWhite: !dlRes?.needsManualReview,
              isLifestyle: false,
              suspectedBannerOrTable: false,
              needsManualReview: Boolean(dlRes?.needsManualReview),
              modeUsed: dlRes?.modeUsed || "original",
              reviewReason: dlRes?.reviewReason || null,
            },
          });

          if (dlRes?.alreadyStandard) {
            alreadyStandardForSku++;
            fotosJaNoPadrao++;
          } else {
            reframedForSku++;
            fotosReenquadradas++;
          }
        } catch (imgErr) {
          console.error(`  ❌ [${sku}] Falha na foto candidata #${idx + 1}: ${imgErr.message}`);
          failedPhotosForSku.push({ index: idx + 1, file: `${numStr}.jpg`, error: imgErr.message });
        }
      }

      if (downloadedForSku === 0) {
        // Nenhuma imagem válida pôde ser salva -> remove pasta vazia e reporta erro explícito
        try {
          await rm(skuDir, { recursive: true, force: true });
        } catch (rmErr) {
          console.warn(`  ⚠️ [LIMPEZA] Falha ao remover pasta vazia ${skuDir}: ${rmErr.message}`);
        }
        const errReason =
          skippedSmallForSku > 0 && failedPhotosForSku.length === 0
            ? `sem fotos válidas acima de ${minShortSidePx}px (${skippedSmallForSku} descartada(s))`
            : `falha ao baixar imagens (${failedPhotosForSku[0]?.error || "sem fotos válidas"})`;
        item.status = `erro: ${errReason}`;
        if (skippedSmallForSku > 0 && failedPhotosForSku.length === 0) {
          semFotos.push(sku);
        } else {
          errosRede.push(sku);
        }
        erros++;
        skuResults.push({
          sku,
          status: "erro",
          qtd_fotos: 0,
          pasta: null,
          motivo_erro: errReason,
          fromCache: false,
          fonte: resolvedProduct._source,
          mlb_id: resolvedProduct._itemId || null,
          titulo: item.titulo_bruto || sku
        });
        continue;
      }

      // Promove foto de estúdio #FFFFFF para capa 01.jpg caso a 1ª foto seja ambientada/reprovada
      const coverPromoRes = await promoteBestStudioCoverInSkuDir(skuDir, photoRecordsForSku);
      photoRecordsForSku = coverPromoRes.records;

      const savedSourceUrls = photoRecordsForSku.map((r) => r.sourceUrl);
      const savedFileNames = photoRecordsForSku.map((r) => r.fileName);
      const photoFlags = {};
      let anySuspectedBannerOrTable = false;

      photoRecordsForSku.forEach((rec, posIdx) => {
        const tr = rec.traits || {};
        if (tr.suspectedBannerOrTable) anySuspectedBannerOrTable = true;
        photoFlags[rec.fileName] = {
          isStudioWhite: Boolean(tr.isStudioWhite),
          isLifestyle: Boolean(tr.isLifestyle),
          suspectedBannerOrTable: Boolean(tr.suspectedBannerOrTable),
          needsManualReview: Boolean(tr.needsManualReview),
          reason: tr.reviewReason || rec.reviewReason || null,
        };
        if (posIdx === 0 && (tr.needsManualReview || tr.isLifestyle || !tr.isStudioWhite)) {
          manualReviewPhotosForSku.push({
            file: rec.fileName,
            reason: tr.reviewReason || rec.reviewReason || "capa fora do padrão de estúdio #FFFFFF",
          });
        } else if (tr.suspectedBannerOrTable) {
          manualReviewPhotosForSku.push({
            file: rec.fileName,
            reason: "possível banner/tabela de medidas detectada",
          });
        }
      });

      if (isFromMl && resolvedProduct._titleWarning) {
        manualReviewPhotosForSku.push({
          file: "titulo_ml",
          reason: resolvedProduct._titleWarning,
        });
      }

      const coverNeedsReview = Boolean(
        photoRecordsForSku[0]?.traits?.needsManualReview ||
          photoRecordsForSku[0]?.traits?.isLifestyle ||
          photoRecordsForSku[0]?.traits?.isStudioWhite === false
      );
      const shouldReviewPhotos = Boolean(
        coverNeedsReview || anySuspectedBannerOrTable || resolvedProduct._titleWarning
      );

      if (manualReviewPhotosForSku.length > 0) {
        const reasonStr = manualReviewPhotosForSku.map(m => `${m.file}: ${m.reason}`).join("; ");
        skusRevisaoManualMap.set(sku, reasonStr);
        console.warn(`  ⚠️ [${sku}] Marcado para REVISÃO MANUAL: ${reasonStr}`);
      }

      // Grava manifesto auditável por SKU (<skuDir>/fonte.json)
      const shopifyRichMeta = !isFromMl ? extractShopifyPriceAndMeta(resolvedProduct, sku) : null;
      const sourceManifestPayload = {
        sku,
        parentSku: parentSku || sku,
        fonte: resolvedProduct._source,
        dominio: resolvedProduct._sourceDomain || null,
        itemId: resolvedProduct._itemId || null,
        url: resolvedProduct._sourceUrl || null,
        resolvedUrl: resolvedProduct._resolvedUrl || resolvedProduct._sourceUrl || null,
        vendedor: resolvedProduct._seller || "BRK",
        sellerId: resolvedProduct._sellerId || null,
        descoberta: resolvedProduct._discoveryMethod || (isFromMl ? "mercadolivre" : "shopify_api"),
        tituloAnuncio: resolvedProduct.title || item.titulo_bruto || sku,
        tituloErp: originalErpTitle || null,
        avisoTitulo: resolvedProduct._titleWarning || null,
        preco: resolvedProduct.priceInfo || shopifyRichMeta?.priceInfo || null,
        descricaoAnuncio: isFromMl ? (resolvedProduct.description ?? null) : (shopifyRichMeta?.description ?? null),
        atributosAnuncio: resolvedProduct.attributes ?? shopifyRichMeta?.attributes ?? null,
        marcaAnuncio: resolvedProduct.brand || resolvedProduct.vendor || null,
        modeloAnuncio: resolvedProduct.model || null,
        variacoesAnuncio: resolvedProduct.variations || null,
        revisarFotos: shouldReviewPhotos,
        capaPromovida: coverPromoRes.promoted
          ? { de: coverPromoRes.fromFile, para: coverPromoRes.toFile }
          : null,
        photoFlags,
        qtdFotosSalvas: downloadedForSku,
        qtdFotosGaleriaBruta: resolvedProduct._rawGalleryCount || images.length,
        ignoradasPequenas: skippedSmallForSku,
        ignoradasDuplicadas: skippedDuplicateForSku,
        imagensOriginais: savedSourceUrls,
        arquivosSalvos: savedFileNames,
        coletadoEm: new Date().toISOString(),
      };
      await writeSourceManifest(skuDir, sourceManifestPayload);

      // Vincula a pasta de categoria (ex: downloads/C0/<sku>) à pasta do SKU (desativado por padrão na estrutura unificada)
      if (catSkuDir && catSkuDir !== skuDir && !existsSync(catSkuDir)) {
        try {
          await mkdir(dirname(catSkuDir), { recursive: true });
          symlinkSync(skuDir, catSkuDir, "junction");
        } catch (symErr) {
          console.warn(`  ⚠️ [JUNCTION] Fallback cópia categoria (${sku}): ${symErr.message}`);
          await cp(skuDir, catSkuDir, { recursive: true }).catch((cpErr) => {
            console.warn(`  ⚠️ [CP] Falha ao copiar para ${catSkuDir}: ${cpErr.message}`);
          });
        }
      }

      // Se for camisa (com ou sem sufixo de tamanho), vincula também à pasta do código pai para reutilização pelas variações
      if ((isShirtSize || isClothingProduct) && parentSku) {
        const parentDir = collection ? join(targetBaseDir, parentSku) : join(DOWNLOADS_DIR, parentSku);
        if (parentSku !== sku && !existsSync(parentDir)) {
          try {
            symlinkSync(skuDir, parentDir, "junction");
          } catch (symParentErr) {
            console.warn(`  ⚠️ [JUNCTION] Fallback cópia modelo pai (${parentSku}): ${symParentErr.message}`);
            await cp(skuDir, parentDir, { recursive: true });
          }
        }
        const combinedRev = manualReviewPhotosForSku.length > 0
          ? manualReviewPhotosForSku.map(m => `${m.file}: ${m.reason}`).join("; ")
          : null;
        downloadedShirtModels.set(parentSku, {
          sourceDir: skuDir,
          sku,
          count: downloadedForSku,
          titulo_bruto: item.titulo_bruto,
          classificacao: item.classificacao,
          fonte: resolvedProduct._source,
          mlbId: resolvedProduct._itemId || null,
          fonteDominio: resolvedProduct._sourceDomain || null,
          fonteUrl: resolvedProduct._sourceUrl || null,
          revisarManualmente: Boolean(combinedRev),
          motivoRevisao: combinedRev,
        });
        console.log(`   📌 [REGRA CAMISA] Fotos salvas para o modelo ${parentSku} ("${item.titulo_bruto}"). Próximos tamanhos deste modelo reutilizarão estas fotos automaticamente.`);
      }

      if (isFromMl) {
        contagemPorFonte.mercadolivre++;
      } else {
        contagemPorFonte.shopify++;
      }

      console.log(
        `${progresso} ✅ ${downloadedForSku} foto(s) salvas e validadas com sucesso em ${displayRelativeFolder}/ [fonte: ${isFromMl ? `Mercado Livre (${resolvedProduct._itemId})` : `Shopify (${resolvedProduct._sourceDomain})`}] (${reframedForSku} reenquadrada(s), ${alreadyStandardForSku} já no padrão${skippedSmallForSku > 0 ? `, ${skippedSmallForSku} pequena(s) ignorada(s)` : ""}${skippedDuplicateForSku > 0 ? `, ${skippedDuplicateForSku} duplicada(s) removida(s)` : ""})`
      );
      item.status = "scraped";
      sucessos++;
      skuResults.push({
        sku,
        status: failedPhotosForSku.length > 0 ? "parcial" : "ok",
        qtd_fotos: downloadedForSku,
        fotos_reenquadradas: reframedForSku,
        fotos_ja_no_padrao: alreadyStandardForSku,
        revisar_manualmente: manualReviewPhotosForSku.length > 0,
        motivo_revisao: manualReviewPhotosForSku.length > 0 ? manualReviewPhotosForSku.map(m => `${m.file}: ${m.reason}`).join("; ") : null,
        total_fotos_site: images.length,
        ignoradas_pequenas: skippedSmallForSku,
        ignoradas_duplicadas: skippedDuplicateForSku,
        fotos_falharam: failedPhotosForSku,
        pasta: displayRelativeFolder,
        motivo_erro: failedPhotosForSku.length > 0 ? `${failedPhotosForSku.length} foto(s) falharam (${failedPhotosForSku.map(f => f.file).join(", ")})` : null,
        fromCache: false,
        fonte: resolvedProduct._source,
        mlb_id: resolvedProduct._itemId || null,
        fonte_dominio: resolvedProduct._sourceDomain || null,
        fonte_url: resolvedProduct._sourceUrl || null,
        vendedor: resolvedProduct._seller || null,
        descoberta: resolvedProduct._discoveryMethod || null,
        aviso_titulo: resolvedProduct._titleWarning || null,
        titulo: item.titulo_bruto || sku
      });
    } catch (err) {
      console.error(`${progresso} ❌ Erro ao processar ${sku}:`, err.message);
      try {
        if (existsSync(skuDir) && (await countValidPhotosInDir(skuDir)) === 0) {
          await rm(skuDir, { recursive: true, force: true });
        }
      } catch (cleanupErr) {
        console.warn(`  ⚠️ [LIMPEZA] Aviso ao limpar pasta de erro (${skuDir}): ${cleanupErr.message}`);
      }
      item.status = `erro: ${err.message}`;
      erros++;
      skuResults.push({
        sku,
        status: "erro",
        qtd_fotos: 0,
        pasta: null,
        motivo_erro: err.message,
        fromCache: false,
        fonte: null,
        mlb_id: null,
        titulo: item.titulo_bruto || sku
      });
    }

    // Salva progresso incremental no CSV se houver registros
    if (records.length > 0 && existsSync(inputFile)) {
      try {
        const updatedCsv = stringify(records, { header: true, columns: Object.keys(records[0]) });
        await writeFile(inputFile, updatedCsv, "utf-8");
      } catch (csvErr) {
        console.error(`⚠️ [SCRAPER] Erro ao salvar progresso no CSV (${inputFile}):`, csvErr.message);
      }
    }

    await sleep(300);
  }

  await closeMercadoLivreBrowser();

  const scrapedNovo = sucessos - reutilizados;
  const pendentesRestantes = records.filter(r => r.status === "pendente" || !r.status).length;
  const pendentesAlvoRestantes = pendentes.filter(r => r.status === "pendente" || !r.status).length;
  const totalLote = targetSku ? pendentes.length : records.length;
  const skusRevisaoManual = Array.from(skusRevisaoManualMap.entries()).map(([sku, motivo]) => ({ sku, motivo }));

  const resultPayload = {
    totalLote,
    processados: pendentes.length,
    comFotos: sucessos,
    scraped: sucessos,
    reutilizados,
    naoEncontrados,
    semFotos,
    errosRede,
    ambiguos,
    outroVendedor,
    bloqueiosMl,
    contagemPorFonte,
    fontesAtivas: activeSources,
    pendentesRestantes: targetSku ? pendentesAlvoRestantes : pendentesRestantes,
    baixadosNovos: scrapedNovo,
    erros,
    pendentesEncontrados: totalPendentesEncontrados,
    totalRequisicoesRede: totalShopifyRequests,
    fotosReenquadradas,
    fotosJaNoPadrao,
    skusRevisaoManual,
    items: skuResults
  };

  console.log("\n═══════════════════════════════════════════════════════════════");
  console.log(`  🎉 Concluído! Com fotos: ${sucessos} (Novos baixados: ${scrapedNovo}, Reutilizados/Cache: ${reutilizados}) | Erros: ${erros} | Pendentes restantes: ${resultPayload.pendentesRestantes}`);
  console.log(`  📦 Fontes utilizadas: Shopify=${contagemPorFonte.shopify} | Mercado Livre=${contagemPorFonte.mercadolivre} | Cache=${contagemPorFonte.cache}`);
  console.log(`  🖼️ Enquadramento 3:4 (900x1200 #FFFFFF): ${fotosReenquadradas} reenquadrada(s), ${fotosJaNoPadrao} já no padrão` + (skusRevisaoManual.length > 0 ? ` | ⚠️ Revisão manual (${skusRevisaoManual.length}): ${skusRevisaoManual.map(s => s.sku).join(", ")}` : ""));
  console.log(`  🌐 Total de requisições Shopify realizadas: ${totalShopifyRequests}`);
  console.log("═══════════════════════════════════════════════════════════════\n");

  console.log(`AGENT1_RESULT ${JSON.stringify(resultPayload)}`);

  // Códigos de saída fiéis contratuais:
  // 0: 100% de sucesso sem erros nos itens processados
  // 3: Sucesso parcial (parte obteve fotos, mas houve erros nos itens processados)
  // 2: Zero SKUs obtiveram fotos (falha total)
  const effectivePendingRemaining = targetSku ? pendentesAlvoRestantes : pendentesRestantes;
  if (sucessos === 0) {
    process.exit(2);
  } else if (erros > 0 || effectivePendingRemaining > 0) {
    process.exit(3);
  } else {
    process.exit(0);
  }
}

const isDirectRun = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isDirectRun) {
  main().catch(async (err) => {
    await closeMercadoLivreBrowser();
    console.error("❌ Erro fatal no scraper:", err);
    process.exit(1);
  });
}

