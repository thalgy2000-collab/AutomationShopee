/**
 * agent1-scraper/mercadolivre.mjs
 * Fallback seguro e auditável do Peter Parker (Agente 1) para anúncios próprios no Mercado Livre.
 *
 * Regras inegociáveis:
 * - SEM API oficial do Mercado Livre e sem pedir credenciais do ML.
 * - Descoberta em camadas: (1) mercadolivre_map.csv -> (2) consulta segura no Magis5 (com trava .magis5_session.lock).
 * - Leitura da página pública via Playwright sem login no ML, 1 página por vez, ritmo lento.
 * - NUNCA contorna captcha, login ou verificação de conta: para o SKU com erro explícito e segue o lote.
 * - NUNCA aceita anúncios de outros vendedores (validação estrita contra lojas BRK).
 */

import { readFile, writeFile, rename, unlink, mkdir, readdir, stat } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { resolve, dirname, join, extname } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "csv-parse/sync";
import { stringify } from "csv-stringify/sync";
import * as XLSX from "xlsx";
import { SOURCE_CONFIG } from "./source_config.mjs";
import { parseFlexibleCsv } from "../agent2-enricher/csv_utils.mjs";
import { extractParentSku, extractBaseTitle } from "../agent2-enricher/grouping.mjs";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const PLAYWRIGHT_MODULE_PATH = resolve(
  SCRIPT_DIR,
  "../agent3-rpa-magis5/node_modules/playwright/index.mjs"
);

const MAP_COLUMNS = ["sku", "mlb_id", "url", "seller", "title", "price", "updated_at"];
const DOWNLOADS_BASE_DIR = resolve(SCRIPT_DIR, "./downloads");

export function buildNormalizedPriceInfo(currentPriceRaw, originalPriceRaw = 0, extra = {}) {
  const currentPrice = Number(currentPriceRaw) || 0;
  const originalPrice = Number(originalPriceRaw) || 0;
  if (currentPrice <= 0 && originalPrice <= 0) return null;

  const finalCurrent = currentPrice > 0 ? currentPrice : originalPrice;
  const hasPromo = originalPrice > finalCurrent && finalCurrent > 0;
  return {
    preco_sem_promocao: hasPromo ? originalPrice : finalCurrent,
    preco_com_promocao: hasPromo ? finalCurrent : null,
    preco_atual: finalCurrent,
    em_promocao: hasPromo,
    desconto_percentual: hasPromo ? Math.round(((originalPrice - finalCurrent) / originalPrice) * 100) : 0,
    ...extra,
  };
}

const STOPWORDS_PT = new Set([
  "de", "da", "do", "das", "dos", "para", "com", "sem", "por", "em", "na", "no", "nas", "nos",
  "um", "uma", "e", "ou", "a", "o", "as", "os", "kit", "un", "und", "unidade", "unidades", "brk",
]);

let sharedMlBrowser = null;
let sharedMlContext = null;
let mlPagesOpenedInRun = 0;
let lastMlPageFinishedAt = 0;
let currentBackoffMultiplier = 1;
let mlSequentialChain = Promise.resolve();

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function loadPlaywrightChromium() {
  try {
    const mod = await import(`file:///${PLAYWRIGHT_MODULE_PATH.replace(/\\/g, "/")}`);
    return mod.chromium;
  } catch (primaryErr) {
    try {
      const fallbackMod = await import("playwright");
      return fallbackMod.chromium;
    } catch (secondaryErr) {
      throw new Error(
        `Playwright não encontrado (${primaryErr.message} / ${secondaryErr.message})`
      );
    }
  }
}

export function normalizeTextForMatch(str) {
  return String(str || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, " ")
    .trim();
}

export function normalizeMlbId(rawIdOrUrl) {
  if (!rawIdOrUrl) return "";
  const str = String(rawIdOrUrl).trim();
  // Evita confundir MLBU (user product catalog ID) com MLB (item ID do anúncio)
  const itemFilterMatch = str.match(/item_id[:=](MLB-?\d{6,15})/i);
  if (itemFilterMatch) {
    return itemFilterMatch[1].replace(/-/g, "").toUpperCase();
  }
  const directMatch = str.match(/\bMLB-?(\d{6,15})\b/i);
  if (directMatch) {
    return `MLB${directMatch[1]}`;
  }
  return "";
}

export function buildCanonicalMlbUrl(mlbId, existingUrl = "") {
  const cleanUrl = String(existingUrl || "").trim();
  if (/^https?:\/\/(?:(?:produto|www)\.mercadolivre\.com\.br|127\.0\.0\.1(?::\d+)?|localhost(?::\d+)?)\//i.test(cleanUrl)) {
    return cleanUrl;
  }
  const normId = normalizeMlbId(mlbId);
  if (!normId) return "";
  const digits = normId.replace(/^MLB/i, "");
  return `https://produto.mercadolivre.com.br/MLB-${digits}`;
}

export function normalizeMapSkuKey(sku) {
  if (!sku) return "";
  let s = String(sku).trim().toUpperCase();
  s = s.replace(/_(?:FULL|SHOPEE|ML|MAGIS5|BRK|OUT|OUTLET)$/i, "");
  return s;
}

/**
 * Calcula similaridade léxica entre título do anúncio ML e título bruto do ERP/Sankhya.
 */
export function computeTitleSimilarity(erpTitle, mlTitle) {
  const cleanErp = normalizeTextForMatch(erpTitle);
  const cleanMl = normalizeTextForMatch(mlTitle);
  if (!cleanErp || !cleanMl) return 1;

  const tokenize = (txt) =>
    txt
      .split(/\s+/)
      .filter((w) => w.length >= 3 && !STOPWORDS_PT.has(w.toLowerCase()) && !/^\d+$/.test(w));

  const erpTokens = Array.from(new Set(tokenize(cleanErp)));
  const mlTokens = new Set(tokenize(cleanMl));

  // Se o título do ERP for apenas código/sigla curta (< 2 palavras descritivas), não penaliza
  if (erpTokens.length < 2) return 1;
  if (mlTokens.size === 0) return 0;

  let hits = 0;
  for (const t of erpTokens) {
    if (mlTokens.has(t)) {
      hits++;
      continue;
    }
    // Permite prefixo/radical de 5+ letras (ex.: BANDANA / BANDANAS, CAMISA / CAMISETA)
    const stem = t.slice(0, 5);
    if (stem.length >= 5 && Array.from(mlTokens).some((m) => m.startsWith(stem) || stem.startsWith(m.slice(0, 5)))) {
      hits += 0.85;
    }
  }

  return Math.min(1, hits / erpTokens.length);
}

/**
 * Valida se o vendedor extraído pertence estritamente às lojas aceitas da BRK.
 */
export function isAcceptedBrkSeller(
  sellerName,
  sellerId,
  acceptedSellers = SOURCE_CONFIG.mercadolivre.acceptedSellers,
  acceptedSellerIds = SOURCE_CONFIG.mercadolivre.acceptedSellerIds
) {
  const idStr = sellerId !== undefined && sellerId !== null ? String(sellerId).trim() : "";
  if (idStr && Array.isArray(acceptedSellerIds) && acceptedSellerIds.map(String).includes(idStr)) {
    return true;
  }

  const normSeller = normalizeTextForMatch(sellerName);
  if (!normSeller) return false;

  for (const allowed of acceptedSellers || []) {
    const normAllowed = normalizeTextForMatch(allowed);
    if (!normAllowed) continue;
    if (
      normSeller === normAllowed ||
      normSeller.startsWith(`${normAllowed} `) ||
      normSeller.endsWith(` ${normAllowed}`) ||
      normSeller.includes(` ${normAllowed} `)
    ) {
      return true;
    }
  }
  return false;
}

async function atomicWriteText(filePath, content) {
  await mkdir(dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  try {
    await writeFile(tmpPath, content, "utf-8");
    await rename(tmpPath, filePath);
  } catch (err) {
    if (existsSync(tmpPath)) {
      await unlink(tmpPath).catch((unlinkErr) => {
        console.warn(`  ⚠️ [ML-MAP] Falha ao remover temporário ${tmpPath}: ${unlinkErr.message}`);
      });
    }
    throw err;
  }
}

/**
 * Carrega o mapa local agent1-scraper/mercadolivre_map.csv.
 */
export async function loadMercadoLivreMap(mapFilePath = SOURCE_CONFIG.mercadolivre.mapFile) {
  const bySku = new Map();
  const rows = [];

  if (!existsSync(mapFilePath)) {
    return { bySku, rows };
  }

  const raw = await readFile(mapFilePath, "utf-8");
  if (!raw.trim()) {
    return { bySku, rows };
  }

  const parsed = parse(raw, {
    columns: true,
    skip_empty_lines: true,
    relax_column_count: true,
    trim: true,
    bom: true,
  });

  for (const row of parsed) {
    const rawSku = row.sku || row.SKU || row.codigo || row.Codigo || "";
    const skuKey = normalizeMapSkuKey(rawSku);
    if (!skuKey) continue;

    const rawMlb = row.mlb_id || row.MLB_ID || row.mlb || row.MLB || row.id || "";
    const rawUrl = row.url || row.URL || row.link || "";
    const mlbId = normalizeMlbId(rawMlb) || normalizeMlbId(rawUrl);
    const url = buildCanonicalMlbUrl(mlbId, rawUrl);

    if (!mlbId && !url) continue;

    const rawPriceStr = String(row.price || row.preco || "").replace(",", ".").trim();
    const numPrice = rawPriceStr ? parseFloat(rawPriceStr) : 0;

    const entry = {
      sku: skuKey,
      mlb_id: mlbId,
      url,
      seller: String(row.seller || row.vendedor || "").trim(),
      title: String(row.title || row.titulo || "").trim(),
      price: !Number.isNaN(numPrice) && numPrice > 0 ? Number(numPrice.toFixed(2)) : "",
      updated_at: String(row.updated_at || "").trim(),
    };
    rows.push(entry);
    bySku.set(skuKey, entry);
  }

  return { bySku, rows };
}

/**
 * Busca um SKU (ou seu SKU base/pai) no mapa local.
 */
export async function findInMercadoLivreMap(
  sku,
  parentSku = "",
  mapFilePath = SOURCE_CONFIG.mercadolivre.mapFile,
  extraCandidates = []
) {
  const { bySku } = await loadMercadoLivreMap(mapFilePath);
  const candidates = [
    String(sku || "").trim().toUpperCase(),
    normalizeMapSkuKey(sku),
    String(parentSku || "").trim().toUpperCase(),
    normalizeMapSkuKey(parentSku),
  ].filter(Boolean);

  // Também testa base antes de "_" (ex.: T677_UN -> T677)
  const baseBeforeUnderscore = normalizeMapSkuKey(sku).split("_")[0];
  if (baseBeforeUnderscore && !candidates.includes(baseBeforeUnderscore)) {
    candidates.push(baseBeforeUnderscore);
  }

  for (const extra of extraCandidates || []) {
    const k = normalizeMapSkuKey(extra);
    if (k && !candidates.includes(k)) candidates.push(k);
  }

  for (const key of candidates) {
    if (bySku.has(key)) {
      return { ...bySku.get(key), matchedKey: key };
    }
  }
  return null;
}

/**
 * Insere ou atualiza um mapeamento em mercadolivre_map.csv de forma atômica.
 */
export async function upsertMercadoLivreMapEntry(
  entry,
  mapFilePath = SOURCE_CONFIG.mercadolivre.mapFile
) {
  const skuKey = normalizeMapSkuKey(entry.sku);
  if (!skuKey) throw new Error("SKU vazio ao gravar em mercadolivre_map.csv");

  const mlbId = normalizeMlbId(entry.mlb_id || entry.url);
  const url = buildCanonicalMlbUrl(mlbId, entry.url);
  if (!mlbId && !url) {
    throw new Error(`MLB ID/URL inválidos ao gravar SKU ${skuKey} em mercadolivre_map.csv`);
  }

  const { rows } = await loadMercadoLivreMap(mapFilePath);
  const idx = rows.findIndex((r) => normalizeMapSkuKey(r.sku) === skuKey);
  const prevRow = idx >= 0 ? rows[idx] : null;
  const rawEntryPrice =
    entry.price !== undefined && entry.price !== null && entry.price !== ""
      ? parseFloat(String(entry.price).replace(",", "."))
      : NaN;
  const finalPrice =
    !Number.isNaN(rawEntryPrice) && rawEntryPrice > 0
      ? Number(rawEntryPrice.toFixed(2))
      : prevRow?.price || "";

  const updatedRow = {
    sku: skuKey,
    mlb_id: mlbId,
    url,
    seller: String(entry.seller || prevRow?.seller || "").trim(),
    title: String(entry.title || prevRow?.title || "").trim(),
    price: finalPrice,
    updated_at: entry.updated_at || new Date().toISOString(),
  };

  if (idx >= 0) {
    rows[idx] = updatedRow;
  } else {
    rows.push(updatedRow);
  }

  const csvOut = stringify(rows, { header: true, columns: MAP_COLUMNS });
  await atomicWriteText(mapFilePath, csvOut);
  return updatedRow;
}

/**
 * Importa em lote uma planilha (.xlsx, .xls ou .csv) exportada dos relatórios de anúncios do Magis5
 * (ex.: generalReport.php?id=35 ou id=39) para popular mercadolivre_map.csv sem navegar tela a tela.
 */
export async function importMagis5ReportToMap(
  reportPath,
  mapFilePath = SOURCE_CONFIG.mercadolivre.mapFile
) {
  const absReport = resolve(reportPath);
  if (!existsSync(absReport)) {
    throw new Error(`Planilha de relatório Magis5 não encontrada: ${absReport}`);
  }

  const ext = extname(absReport).toLowerCase();
  let rawRows = [];
  if (ext === ".xlsx" || ext === ".xls") {
    const wb = XLSX.readFile(absReport);
    const firstSheet = wb.SheetNames[0];
    rawRows = XLSX.utils.sheet_to_json(wb.Sheets[firstSheet], { defval: "" });
  } else {
    const content = await readFile(absReport, "utf-8");
    rawRows = parseFlexibleCsv(content, { normalizeRows: false });
  }

  const { bySku } = await loadMercadoLivreMap(mapFilePath);
  let imported = 0;
  let skipped = 0;

  for (const r of rawRows) {
    const keys = Object.keys(r);
    const pick = (regex) => {
      const k = keys.find((col) => regex.test(normalizeTextForMatch(col)));
      return k ? String(r[k] ?? "").trim() : "";
    };

    const rawSku = pick(/^(SKU|SKU DO PRODUTO|CODIGO|CODIGO SANKHYA|REFERENCIA)$/);
    const rawChannelId = pick(/(MLB|ID NO CANAL|ID DO CANAL|CODIGO ANUNCIO|CODIGO NO CANAL|ID ANUNCIO)/);
    const rawUrl = pick(/(URL|LINK)/);
    const rawStatus = pick(/^(STATUS|SITUACAO)$/);
    const rawChannel = pick(/^(CANAL|CONTA|LOJA)$/);
    const rawTitle = pick(/(TITULO|DESCRICAO|NOME)/);

    if (rawStatus && /PAUSAD|INATIV|FECHAD|ARQUIVAD|CLOSED|PAUSED/i.test(rawStatus)) {
      skipped++;
      continue;
    }

    const mlbId = normalizeMlbId(rawChannelId) || normalizeMlbId(rawUrl);
    const skuKey = normalizeMapSkuKey(rawSku);
    if (!skuKey || !mlbId) {
      skipped++;
      continue;
    }

    bySku.set(skuKey, {
      sku: skuKey,
      mlb_id: mlbId,
      url: buildCanonicalMlbUrl(mlbId, rawUrl),
      seller: rawChannel || "BRK FILIAL (Oficial)",
      title: rawTitle,
      updated_at: new Date().toISOString(),
    });
    imported++;
  }

  const mergedRows = Array.from(bySku.values());
  const csvOut = stringify(mergedRows, { header: true, columns: MAP_COLUMNS });
  await atomicWriteText(mapFilePath, csvOut);

  return { imported, skipped, totalInMap: mergedRows.length, mapFilePath };
}

function isProcessRunning(pid) {
  if (!pid || Number.isNaN(Number(pid))) return false;
  try {
    process.kill(Number(pid), 0);
    return true;
  } catch (err) {
    return err.code === "EPERM";
  }
}

/**
 * Verifica se o Wall-E (agent3) ou Sonic (agent5) está com a trava global (.agent.lock) ativa.
 */
export function isOtherMagis5AgentActive(
  globalLockFile = SOURCE_CONFIG.mercadolivre.agentGlobalLockFile
) {
  if (!existsSync(globalLockFile)) return null;
  try {
    const data = JSON.parse(readFileSync(globalLockFile, "utf-8"));
    if (data?.pid && isProcessRunning(data.pid)) {
      if (data.agentId === "agent3" || data.agentId === "agent5") {
        return data;
      }
    }
    return null;
  } catch (err) {
    console.warn(`  ⚠️ [ML-LOCK] Aviso ao ler trava global ${globalLockFile}: ${err.message}`);
    return null;
  }
}

/**
 * Adquire trava leve exclusiva (.magis5_session.lock) para serializar consultas rápidas ao Magis5
 * sem conflitar com outras instâncias.
 */
async function withMagis5SessionLock(fn, timeoutMs = 25000) {
  const lockFile = SOURCE_CONFIG.mercadolivre.magis5LockFile;
  const started = Date.now();

  while (existsSync(lockFile)) {
    try {
      const raw = await readFile(lockFile, "utf-8");
      const parsed = JSON.parse(raw);
      const ageMs = Date.now() - Number(parsed.timestamp || 0);
      if (!parsed.pid || !isProcessRunning(parsed.pid) || ageMs > 120000) {
        await unlink(lockFile).catch((e) => {
          console.warn(`  ⚠️ [ML-LOCK] Não foi possível limpar trava órfã: ${e.message}`);
        });
        break;
      }
    } catch (readErr) {
      await unlink(lockFile).catch((unlinkErr) => {
        console.warn(`  ⚠️ [ML-LOCK] Limpeza de trava ilegível (${readErr.message}): ${unlinkErr.message}`);
      });
      break;
    }

    if (Date.now() - started > timeoutMs) {
      throw new Error(
        "Tempo esgotado aguardando liberação da trava de sessão do Magis5 (.magis5_session.lock)."
      );
    }
    await sleep(600);
  }

  await mkdir(dirname(lockFile), { recursive: true });
  await writeFile(
    lockFile,
    JSON.stringify({ pid: process.pid, owner: "agent1-mercadolivre", timestamp: Date.now() }),
    "utf-8"
  );

  try {
    return await fn();
  } finally {
    if (existsSync(lockFile)) {
      await unlink(lockFile).catch((err) => {
        console.warn(`  ⚠️ [ML-LOCK] Falha ao remover ${lockFile}: ${err.message}`);
      });
    }
  }
}

function readMagis5CredentialsFromEnv(envFile = SOURCE_CONFIG.mercadolivre.magis5EnvFile) {
  let email = process.env.MAGIS5_EMAIL || "";
  let password = process.env.MAGIS5_PASSWORD || "";
  if (email && password) return { email, password };

  if (!existsSync(envFile)) return { email: "", password: "" };
  try {
    const lines = readFileSync(envFile, "utf-8").split(/\r?\n/);
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eqIdx = trimmed.indexOf("=");
      if (eqIdx <= 0) continue;
      const key = trimmed.slice(0, eqIdx).trim();
      const val = trimmed.slice(eqIdx + 1).trim().replace(/^["']|["']$/g, "");
      if (key === "MAGIS5_EMAIL" && !email) email = val;
      if (key === "MAGIS5_PASSWORD" && !password) password = val;
    }
  } catch (err) {
    console.warn(`  ⚠️ [ML-MAGIS5] Não foi possível ler arquivo .env do Magis5: ${err.message}`);
  }
  return { email, password };
}

/**
 * Procura metadados auxiliares (cod_sankhya, ean, titulo_bruto) nos CSVs locais do Sankhya/uploads
 * quando o usuário envia apenas `--sku T677` pelo chat/CLI.
 */
export async function enrichSkuIdentifiersFromLocalCsvs(sku, baseItem = {}, allRecords = []) {
  const normTarget = normalizeMapSkuKey(sku);
  const codSankhyaSet = new Set();
  const childSkuSet = new Set();
  const eanSet = new Set();
  let erpTitle = String(baseItem.titulo_bruto || "").trim();

  // Se o próprio SKU consultado já parece um EAN/GTIN de 8-14 dígitos, inclui na lista de EANs
  if (/^\d{8,14}$/.test(normTarget)) {
    eanSet.add(normTarget);
  }

  const absorbRow = (row) => {
    if (!row || typeof row !== "object") return;
    const rawRowSku = String(row.sku || row.SKU || row.Referencia || row.referencia || "").trim();
    const rowSku = normalizeMapSkuKey(rawRowSku);
    if (!rowSku) return;

    const rawRowTitle = String(row.titulo_bruto || row.DESCRPROD || row.descricao || "").trim();
    const rowParent = normalizeMapSkuKey(extractParentSku(rowSku, rawRowTitle));
    const isExact = rowSku === normTarget;
    const isFamilyChild =
      !isExact &&
      normTarget.length >= 3 &&
      (rowParent === normTarget ||
        rowSku.startsWith(`${normTarget}_`) ||
        rowSku.startsWith(`${normTarget}-`));

    if (!isExact && !isFamilyChild) return;

    if (isFamilyChild) {
      childSkuSet.add(rowSku);
    }

    const cod = String(
      row.cod_sankhya || row.CODPROD || row.codprod || row["Código Sankhya"] || ""
    ).trim();
    if (cod && /^\d+$/.test(cod)) codSankhyaSet.add(cod);

    const ean = String(
      row.ean || row.EAN || row.gtin || row.GTIN || row.referencia_fornecedor || ""
    ).trim();
    if (ean && /^\d{8,14}$/.test(ean)) eanSet.add(ean);

    if (rawRowTitle && (!erpTitle || erpTitle.toUpperCase() === normTarget)) {
      erpTitle = extractBaseTitle(rawRowTitle, rawRowSku, normTarget) || rawRowTitle;
    }
  };

  absorbRow(baseItem);
  for (const rec of allRecords || []) absorbRow(rec);

  // Se ainda não achou cod_sankhya/ean, inspeciona .active_batch.json e os CSVs mais recentes em agent1-scraper/uploads
  if (codSankhyaSet.size === 0) {
    const csvCandidates = [];
    const activeBatchJson = resolve(SCRIPT_DIR, "../agent2-enricher/.active_batch.json");
    if (existsSync(activeBatchJson)) {
      try {
        const ab = JSON.parse(await readFile(activeBatchJson, "utf-8"));
        if (ab?.path) {
          const abPath = resolve(SCRIPT_DIR, "..", ab.path);
          if (existsSync(abPath) && /\.csv$/i.test(abPath)) {
            csvCandidates.push(abPath);
          }
        }
      } catch {}
    }

    const uploadDirs = [
      resolve(SCRIPT_DIR, "../uploads"),
      resolve(SCRIPT_DIR, "uploads"),
    ];
    const csvFiles = [];
    for (const uploadsDir of uploadDirs) {
      if (!existsSync(uploadsDir)) continue;
      try {
        const entries = await readdir(uploadsDir);
        for (const f of entries) {
          if (!/\.csv$/i.test(f)) continue;
          const full = join(uploadsDir, f);
          const st = await stat(full).catch(() => null);
          if (st?.isFile()) csvFiles.push({ full, mtimeMs: st.mtimeMs });
        }
      } catch (scanErr) {
        console.warn(`  ⚠️ [ML-MAGIS5] Aviso ao escanear uploads locais para ${sku}: ${scanErr.message}`);
      }
    }
    csvFiles.sort((a, b) => b.mtimeMs - a.mtimeMs);
    for (const fileInfo of csvFiles.slice(0, 20)) {
      if (!csvCandidates.includes(fileInfo.full)) csvCandidates.push(fileInfo.full);
    }

    for (const csvPath of csvCandidates) {
      const txt = await readFile(csvPath, "utf-8").catch(() => "");
      if (!txt || !txt.toUpperCase().includes(normTarget)) continue;
      const rows = parseFlexibleCsv(txt);
      for (const r of rows) absorbRow(r);
      if (codSankhyaSet.size > 0) break;
    }
  }

  return {
    codSankhyaList: Array.from(codSankhyaSet),
    childSkuList: Array.from(childSkuSet),
    eanList: Array.from(eanSet),
    erpTitle,
  };
}

export function extractMagis5ItemImages(it) {
  if (!it || typeof it !== "object") return [];
  const rawList = [];
  for (const field of ["images", "pictures", "photos"]) {
    if (Array.isArray(it[field])) rawList.push(...it[field]);
  }
  for (const field of ["image", "urlImage", "mainImage", "thumbnail"]) {
    if (it[field]) rawList.push(it[field]);
  }

  const results = [];
  const seenSrc = new Set();

  for (const entry of rawList) {
    const rawUrl = String(
      typeof entry === "string"
        ? entry
        : entry?.secure_url || entry?.url || entry?.src || ""
    ).trim();
    if (!rawUrl || !/^https?:\/\//i.test(rawUrl) && !rawUrl.startsWith("//")) continue;
    const normalizedOrig = rawUrl.startsWith("//") ? `https:${rawUrl}` : rawUrl;
    const isMlStatic = /mlstatic\.com/i.test(normalizedOrig);
    const isPureThumb = isMlStatic && /-(?:I|T)(?=-|\.)/i.test(normalizedOrig);

    let primary = normalizedOrig;
    const fallbacks = [];

    if (isMlStatic) {
      primary = normalizedOrig
        .replace(/D_Q_NP_(?:2X_)?/i, "D_NQ_NP_")
        .replace(/D_NQ_NP_2X_/i, "D_NQ_NP_")
        .replace(/-(?:O|F|B|L|C|V|I|T)(?=-|\.)/i, "-OO")
        .replace(/\.webp(?=$|\?)/i, ".jpg");

      const variantO = normalizedOrig
        .replace(/D_Q_NP_(?:2X_)?/i, "D_NQ_NP_")
        .replace(/D_NQ_NP_2X_/i, "D_NQ_NP_")
        .replace(/-(?:F|B|L|C|V|I|T)(?=-|\.)/i, "-O")
        .replace(/\.webp(?=$|\?)/i, ".jpg");

      if (variantO && variantO !== primary && !fallbacks.includes(variantO)) {
        fallbacks.push(variantO);
      }
      if (!isPureThumb && normalizedOrig !== primary && !fallbacks.includes(normalizedOrig)) {
        fallbacks.push(normalizedOrig);
      }
    }

    if (seenSrc.has(primary)) continue;
    seenSrc.add(primary);

    results.push({
      id: typeof entry === "object" && entry?.id ? String(entry.id) : "",
      src: primary,
      fallbackUrls: fallbacks,
      declaredWidth: Number(typeof entry === "object" ? entry?.width : 0) || 0,
      declaredHeight: Number(typeof entry === "object" ? entry?.height : 0) || 0,
    });
  }

  return results;
}

/**
 * Consulta leve via HTTP (cookies do session.json) na API /ordermanagement/channel/all do Magis5,
 * sem abrir janela Chromium nem disputar trava de navegador.
 */
export async function queryMagis5ChannelApiHttp({
  skuVal = "",
  eanVal = "",
  channels = [],
  sessionFile = SOURCE_CONFIG.mercadolivre.magis5SessionFile,
  baseUrl = SOURCE_CONFIG.mercadolivre.magis5BaseUrl,
} = {}) {
  if (!sessionFile || !existsSync(sessionFile)) {
    return { ok: false, authExpired: true, rows: [] };
  }

  let sessionData = null;
  try {
    sessionData = JSON.parse(readFileSync(sessionFile, "utf-8"));
  } catch {
    return { ok: false, authExpired: true, rows: [] };
  }

  const cookies = Array.isArray(sessionData?.cookies) ? sessionData.cookies : [];
  const nowSec = Date.now() / 1000;
  const validMagisCookies = cookies.filter((c) => {
    const dom = String(c?.domain || "");
    if (!/magis5\.com\.br$/i.test(dom)) return false;
    const exp = Number(c?.expires);
    if (Number.isFinite(exp) && exp > 0 && exp <= nowSec + 30) return false;
    return Boolean(c?.name && c?.value !== undefined);
  });

  const hasAppAuthCookie = validMagisCookies.some((c) => {
    const dom = String(c?.domain || "");
    const name = String(c?.name || "");
    return /app\.magis5\.com\.br$/i.test(dom) && !/^(?:_ga|_gid|_gcl|cw_)/i.test(name);
  });

  if (!hasAppAuthCookie) {
    return { ok: false, authExpired: true, rows: [] };
  }

  const cookieHeader = validMagisCookies.map((c) => `${c.name}=${c.value}`).join("; ");
  const cleanBase = String(baseUrl || SOURCE_CONFIG.mercadolivre.magis5BaseUrl).replace(/\/+$/, "");
  const endpoint = `${cleanBase}/ordermanagement/channel/all`;

  try {
    const resp = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        Referer: `${cleanBase}/v2/admin/product/published/consult.php`,
        Cookie: cookieHeader,
      },
      body: JSON.stringify({
        descriptionProvider: "",
        description: "",
        categoryId: "0",
        subCategoryId: "0",
        business: "",
        advertisement: "",
        freight: "-1",
        shippingMode: "",
        channels: Array.isArray(channels) ? channels : [],
        status: "",
        ean: String(eanVal || "").trim(),
        qtySalesFrom: "",
        qtySalesTo: "",
        sku: String(skuVal || "").trim(),
        findSkuBy: "productSku",
        updatePriceByInterface: "-1",
        isPromotionalPrice: "-1",
        page: 1,
        limit: 25,
      }),
      signal: AbortSignal.timeout(6000),
    });

    const respUrl = String(resp?.url || "");
    if (
      resp.status === 401 ||
      resp.status === 403 ||
      /autenticacao|login\.php/i.test(respUrl)
    ) {
      return { ok: false, authExpired: true, status: resp.status, rows: [] };
    }

    if (!resp.ok) {
      return { ok: false, authExpired: false, status: resp.status, rows: [] };
    }

    let data = null;
    if (typeof resp.text === "function") {
      const rawText = await resp.text();
      try {
        data = JSON.parse(rawText);
      } catch {
        return { ok: false, authExpired: true, status: resp.status, rows: [] };
      }
    } else if (typeof resp.json === "function") {
      data = await resp.json().catch(() => null);
    }

    if (!data || typeof data !== "object") {
      return { ok: false, authExpired: true, status: resp.status, rows: [] };
    }

    const rows = Array.isArray(data?.list?.[0]) ? data.list[0] : [];
    return { ok: true, authExpired: false, status: resp.status, rows };
  } catch {
    return { ok: false, authExpired: false, rows: [] };
  }
}

function collectShopifyHandlesFromMagisRows(allRows, seenShopifyHandles, shopifyHandleCandidates) {
  for (const row of allRows || []) {
    const ch = String(row?.channel || "").toLowerCase();
    if (!ch.includes("shopify")) continue;
    for (const u of row?.marketplaceUrls || []) {
      const href = String(u?.href || "");
      const m = href.match(/\/products\/([a-z0-9-]+)/i);
      if (!m) continue;
      const handle = m[1].toLowerCase();
      let domain = "https://brkfishing.com.br";
      if (/brkagro/i.test(href) || /agro/i.test(ch)) domain = "https://www.brkagro.com.br";
      else if (/brkmotors/i.test(href) || /motors/i.test(ch)) domain = "https://www.brkmotors.com.br";
      const key = `${domain}::${handle}`;
      if (!seenShopifyHandles.has(key)) {
        seenShopifyHandles.add(key);
        shopifyHandleCandidates.push({ domain, handle });
      }
    }
  }
}

function isOwnedMagisMlRow(it, channelIds = [], acceptedSellers = SOURCE_CONFIG.mercadolivre.acceptedSellers, acceptedSellerIds = SOURCE_CONFIG.mercadolivre.acceptedSellerIds) {
  const mlbId = normalizeMlbId(it?.MlId || it?.marketplaceUrls?.[0]?.id);
  if (!mlbId) return false;
  const ch = String(it?.channel || "").trim();
  const chId = String(it?.channelId || "").trim();
  if (/shopify|shopee|magalu|amazon|shein|tiktok/i.test(ch) && !/mercado\s*livre/i.test(ch)) {
    return false;
  }
  if (chId && channelIds.includes(chId)) return true;
  if (ch && channelIds.includes(ch)) return true;
  if (!ch && !chId) return true;
  if (/^ml(?:[-_]|$)|mercado\s*livre/i.test(ch)) return true;
  return isAcceptedBrkSeller(ch, it?.sellerId, acceptedSellers, acceptedSellerIds);
}

function evaluateMagisRows(queryResults, erpTitle, channelIds = []) {
  const shopifyHandleCandidates = [];
  const seenShopifyHandles = new Set();
  let bestInactiveHit = null;

  for (const { label, rows } of queryResults) {
    collectShopifyHandlesFromMagisRows(rows, seenShopifyHandles, shopifyHandleCandidates);

    const mlItems = (rows || []).filter((it) => isOwnedMagisMlRow(it, channelIds));
    if (mlItems.length === 0) continue;

    const ranked = mlItems
      .map((it) => {
        const mlbId = normalizeMlbId(it.MlId || it.marketplaceUrls?.[0]?.id);
        const rawItemStatus = String(it.status || "").trim();
        const isExplicitlyInactive = /pausad|inativ|fechad|arquivad|closed|paused|deactivated|bloquead|cancelad/i.test(
          rawItemStatus
        );
        const isActive =
          !isExplicitlyInactive &&
          (/^ativo$/i.test(rawItemStatus) ||
            (!rawItemStatus && String(it.channelStatus || "").toLowerCase() === "active"));
        const isOfficialFilial = /FILIAL/i.test(String(it.channel || ""));
        const titleSim = erpTitle ? computeTitleSimilarity(erpTitle, it.description || it.model || "") : 1;
        return { it, mlbId, isActive, isOfficialFilial, titleSim, matchedBy: label };
      })
      .sort((a, b) => {
        if (a.isActive !== b.isActive) return a.isActive ? -1 : 1;
        if (a.isOfficialFilial !== b.isOfficialFilial) return a.isOfficialFilial ? -1 : 1;
        return b.titleSim - a.titleSim;
      });

    const topActive = ranked.find((r) => r.isActive);
    if (topActive) {
      const { it, mlbId } = topActive;
      const href = it.marketplaceUrls?.[0]?.href || buildCanonicalMlbUrl(mlbId);
      return {
        found: true,
        isPausedInMagis5: false,
        mlbId,
        url: buildCanonicalMlbUrl(mlbId, href),
        seller: String(it.channel || "BRK FILIAL (Oficial)").replace(/^ml-/i, "").trim(),
        title: String(it.description || it.model || "").trim(),
        priceToSell: Number(it.priceToSell) || 0,
        priceOld: Number(it.priceOld) || 0,
        hasPromotion: Boolean(it.hasPromotion),
        brand: String(it.brand || "").trim(),
        model: String(it.model || "").trim(),
        ean: String(it.ean || "").trim(),
        ncm: String(it.ncm || "").trim(),
        magisImages: extractMagis5ItemImages(it),
        shopifyHandleCandidates,
        matchedBy: label,
      };
    }

    if (!bestInactiveHit && ranked[0]) {
      bestInactiveHit = ranked[0];
    }
  }

  if (bestInactiveHit) {
    const { it, mlbId } = bestInactiveHit;
    const href = it?.marketplaceUrls?.[0]?.href || buildCanonicalMlbUrl(mlbId);
    return {
      found: true,
      isPausedInMagis5: true,
      pausedStatus: it?.status || it?.channelStatus || "pausado",
      mlbId,
      url: buildCanonicalMlbUrl(mlbId, href),
      seller: String(it?.channel || "BRK FILIAL (Oficial)").replace(/^ml-/i, "").trim(),
      title: String(it?.description || it?.model || "").trim(),
      priceToSell: Number(it?.priceToSell) || 0,
      priceOld: Number(it?.priceOld) || 0,
      hasPromotion: Boolean(it?.hasPromotion),
      brand: String(it?.brand || "").trim(),
      model: String(it?.model || "").trim(),
      ean: String(it?.ean || "").trim(),
      ncm: String(it?.ncm || "").trim(),
      magisImages: extractMagis5ItemImages(it),
      shopifyHandleCandidates,
      matchedBy: `${bestInactiveHit.matchedBy} (pausado_magis5)`,
    };
  }

  return {
    found: false,
    errorCode: "ML_UNMAPPED",
    errorMessage: "SKU sem anúncio mapeado no mercadolivre_map.csv nem localizado nos canais Mercado Livre do Magis5",
    shopifyHandleCandidates,
  };
}

/**
 * Consulta segura ao Magis5 para descobrir o anúncio do Mercado Livre de um SKU.
 * Prioriza consulta HTTP leve via session.json (< 500ms, zero Chromium); só abre Playwright se a sessão expirou.
 */
export async function discoverListingInMagis5({
  sku,
  parentSku = "",
  codSankhyaList = [],
  childSkuList = [],
  eanList = [],
  erpTitle = "",
  options = {},
}) {
  const cfg = SOURCE_CONFIG.mercadolivre;
  const baseUrl = cfg.magis5BaseUrl.replace(/\/+$/, "");
  const consultUrl = `${baseUrl}/v2/admin/product/published/consult.php`;
  const importUrl = `${baseUrl}/v2/admin/product/import/consult.php`;
  const loginUrl = `${baseUrl}/v2/admin/autenticacao/login.php`;
  const channelIds = cfg.magis5Channels.map((c) => c.id);

  // Monta consultas ordenadas por especificidade: SKU exato -> SKU pai -> SKUs filhos -> cod_sankhya -> EAN
  const skuCandidates = Array.from(
    new Set(
      [
        String(sku || "").trim().toUpperCase(),
        normalizeMapSkuKey(sku),
        String(parentSku || "").trim().toUpperCase(),
        normalizeMapSkuKey(parentSku),
        ...childSkuList.slice(0, 8).map((c) => String(c).trim().toUpperCase()),
        ...codSankhyaList.slice(0, 15).map((c) => String(c).trim()),
      ].filter(Boolean)
    )
  );

  const queryPayloads = [
    ...skuCandidates.map((s) => ({ label: `sku=${s}`, sku: s, ean: "" })),
    ...eanList.map((e) => ({ label: `ean=${e}`, sku: "", ean: String(e).trim() })),
  ];

  // 1. Caminho Rápido HTTP (< 500ms, sem Chromium e sem disputa com Wall-E)
  const httpQueryResults = [];
  let httpAuthExpired = false;
  for (const q of queryPayloads) {
    const httpRes = await queryMagis5ChannelApiHttp({
      skuVal: q.sku,
      eanVal: q.ean,
      channels: [],
      sessionFile: cfg.magis5SessionFile,
      baseUrl,
    });
    if (httpRes.authExpired) {
      httpAuthExpired = true;
      break;
    }
    if (httpRes.ok && Array.isArray(httpRes.rows) && httpRes.rows.length > 0) {
      httpQueryResults.push({ label: q.label, rows: httpRes.rows });
      // Se já achou anúncio ML ativo da BRK nessa consulta específica, não precisa continuar consultando subvariações
      const partialEval = evaluateMagisRows([{ label: q.label, rows: httpRes.rows }], erpTitle, channelIds);
      if (partialEval.found && !partialEval.isPausedInMagis5) {
        return partialEval;
      }
    }
  }

  if (!httpAuthExpired && (!options.checkImportScreen || httpQueryResults.length > 0)) {
    const evalRes = evaluateMagisRows(httpQueryResults, erpTitle, channelIds);
    if (evalRes.found || !options.checkImportScreen) {
      return evalRes;
    }
  }

  // 2. Fallback Playwright apenas quando session.json está ausente/expirado (ou checkImportScreen explícito)
  return withMagis5SessionLock(async () => {
    const chromium = await loadPlaywrightChromium();
    const browser = await chromium.launch({ headless: true });
    try {
      const hasSession = existsSync(cfg.magis5SessionFile);
      let context = hasSession
        ? await browser.newContext({ storageState: cfg.magis5SessionFile })
        : await browser.newContext();
      let page = await context.newPage();
      page.setDefaultTimeout(20000);

      await page.goto(consultUrl, { waitUntil: "domcontentloaded", timeout: 25000 });
      await page.waitForTimeout(1200);

      // Se a sessão expirou, só renova se Wall-E / Sonic NÃO estiverem rodando
      if (page.url().includes("login") || page.url().includes("autenticacao")) {
        const activeAgent = isOtherMagis5AgentActive();
        if (activeAgent) {
          return {
            found: false,
            errorCode: "MAGIS5_SESSION_BUSY",
            errorMessage: `Sessão Magis5 expirada enquanto ${activeAgent.agentId} está ativo; consulta adiada para não derrubar a sessão do Wall-E.`,
          };
        }

        const { email, password } = readMagis5CredentialsFromEnv();
        if (!email || !password) {
          return {
            found: false,
            errorCode: "MAGIS5_NO_CREDENTIALS",
            errorMessage: "Sessão Magis5 expirada e credenciais não encontradas no .env do Magis5.",
          };
        }

        await page.close();
        await context.close();
        context = await browser.newContext();
        page = await context.newPage();
        page.setDefaultTimeout(20000);

        await page.goto(loginUrl, { waitUntil: "networkidle", timeout: 25000 }).catch(async (navErr) => {
          console.warn(`  ⚠️ [ML-MAGIS5] Login networkidle demorou (${navErr.message}); usando domcontentloaded...`);
          await page.goto(loginUrl, { waitUntil: "domcontentloaded", timeout: 25000 });
        });
        await page.waitForTimeout(800);

        const emailInput = page
          .locator('#login, input[type="email"], input[name="username"], input[name="email"], input[placeholder*="Email"]')
          .first();
        const passInput = page
          .locator('#password, input[type="password"], input[name="password"], input[placeholder*="Senha"]')
          .first();
        const submitBtn = page
          .locator('#kt_login_signin_submit, button[type="submit"]:has-text("Entrar"), button:has-text("Entrar")')
          .first();

        await emailInput.waitFor({ state: "visible", timeout: 15000 });
        await emailInput.fill(email);
        await passInput.waitFor({ state: "visible", timeout: 15000 });
        await passInput.fill(password);
        await submitBtn.click();

        await page.waitForURL(
          (u) => !u.href.includes("autenticacao") && !u.href.includes("login.php"),
          { timeout: 30000, waitUntil: "domcontentloaded" }
        );
        await page.waitForTimeout(1500);

        // Salva session.json de forma atômica somente se Wall-E continuar inativo
        if (!isOtherMagis5AgentActive()) {
          const stateObj = await context.storageState();
          await atomicWriteText(cfg.magis5SessionFile, JSON.stringify(stateObj, null, 2));
        }

        await page.goto(consultUrl, { waitUntil: "domcontentloaded", timeout: 25000 });
        await page.waitForTimeout(1200);
      }

      const pwQueryResults = [];
      for (const q of queryPayloads) {
        const resJson = await page.evaluate(
          async ({ skuVal, eanVal }) => {
            const body = {
              descriptionProvider: "",
              description: "",
              categoryId: "0",
              subCategoryId: "0",
              business: "",
              advertisement: "",
              freight: "-1",
              shippingMode: "",
              channels: [],
              status: "",
              ean: eanVal,
              qtySalesFrom: "",
              qtySalesTo: "",
              sku: skuVal,
              findSkuBy: "productSku",
              updatePriceByInterface: "-1",
              isPromotionalPrice: "-1",
              page: 1,
              limit: 25,
            };
            const resp = await fetch("/ordermanagement/channel/all", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(body),
            });
            if (!resp.ok) {
              return { httpError: resp.status };
            }
            return resp.json();
          },
          { skuVal: q.sku, eanVal: q.ean }
        );

        const rawList = Array.isArray(resJson?.list?.[0]) ? resJson.list[0] : [];
        if (rawList.length > 0) {
          pwQueryResults.push({ label: q.label, rows: rawList });
          const partialEval = evaluateMagisRows([{ label: q.label, rows: rawList }], erpTitle, channelIds);
          if (partialEval.found && !partialEval.isPausedInMagis5) {
            await context.close();
            return partialEval;
          }
        }
      }

      const evalAfterChannels = evaluateMagisRows(pwQueryResults, erpTitle, channelIds);
      if (evalAfterChannels.found && !evalAfterChannels.isPausedInMagis5) {
        await context.close();
        return evalAfterChannels;
      }

      // Fallback secundário opcional (somente quando checkImportScreen=true)
      let importInactiveHit = null;
      if (options.checkImportScreen) {
        const importCandidates = Array.from(
          new Set(
            [
              String(sku || "").trim().toUpperCase(),
              String(parentSku || "").trim().toUpperCase(),
              codSankhyaList[0] ? String(codSankhyaList[0]).trim() : "",
              childSkuList[0] ? String(childSkuList[0]).trim().toUpperCase() : "",
            ].filter(Boolean)
          )
        ).slice(0, 3);
        for (const s of importCandidates) {
          await page.goto(importUrl, { waitUntil: "domcontentloaded", timeout: 20000 });
          await page.waitForTimeout(1000);
          await page.evaluate(
            ({ channels, skuVal }) => {
              if (window.$ && window.$("#channels").length) {
                window.$("#channels").val(channels);
                if (typeof window.$("#channels").selectpicker === "function") {
                  window.$("#channels").selectpicker("refresh");
                }
                window.$("#channels").trigger("change");
              }
              const skuEl = Array.from(document.querySelectorAll("input#sku")).find(
                (el) => !el.closest(".modal")
              );
              if (skuEl) {
                skuEl.value = skuVal;
                skuEl.dispatchEvent(new Event("input", { bubbles: true }));
                skuEl.dispatchEvent(new Event("change", { bubbles: true }));
              }
              const btn = Array.from(document.querySelectorAll("button#submit")).find(
                (el) => !el.closest(".modal")
              );
              if (btn) btn.click();
            },
            { channels: channelIds, skuVal: s }
          );
          await page.waitForLoadState("domcontentloaded", { timeout: 10000 }).catch(() => {});
          await page.waitForTimeout(2500);

          const importHit = await page.evaluate(() => {
            const cards = Array.from(document.querySelectorAll('input#cprod[type="checkbox"]'));
            for (const cb of cards) {
              const id = cb.value;
              const card = document.getElementById(`product${id}`) || cb.closest(".card");
              if (!card) continue;
              const txt = card.innerText || "";
              const mlMatch = txt.match(/\bMLB-?\d{6,15}\b/i);
              const mlLink = Array.from(card.querySelectorAll("a")).find((a) =>
                /mercadolivre\.com\.br/i.test(a.href || "")
              );
              if (mlMatch || mlLink) {
                const statusTxt = card.querySelector("span.label")?.innerText?.trim() || "";
                const titleTxt =
                  card.querySelector("span.font-size-h5, h6, span.font-weight-bold")?.innerText?.trim() || "";
                return {
                  rawMlb: mlMatch ? mlMatch[0] : mlLink?.href || "",
                  href: mlLink?.href || "",
                  status: statusTxt,
                  title: titleTxt,
                };
              }
            }
            return null;
          });

          if (importHit) {
            const mlbId = normalizeMlbId(importHit.rawMlb) || normalizeMlbId(importHit.href);
            if (mlbId) {
              const isInactive = /pausad|fechad|inativ|arquivad/i.test(importHit.status || "");
              if (!isInactive) {
                await context.close();
                return {
                  found: true,
                  isPausedInMagis5: false,
                  mlbId,
                  url: buildCanonicalMlbUrl(mlbId, importHit.href),
                  seller: "BRK FILIAL (Oficial)",
                  title: importHit.title || "",
                  shopifyHandleCandidates: evalAfterChannels.shopifyHandleCandidates || [],
                  matchedBy: `import_sku=${s}`,
                };
              }
              if (!importInactiveHit) {
                importInactiveHit = {
                  found: true,
                  isPausedInMagis5: true,
                  pausedStatus: importHit.status || "pausado",
                  mlbId,
                  url: buildCanonicalMlbUrl(mlbId, importHit.href),
                  seller: "BRK FILIAL (Oficial)",
                  title: importHit.title || "",
                  magisImages: [],
                  shopifyHandleCandidates: evalAfterChannels.shopifyHandleCandidates || [],
                  matchedBy: `import_sku=${s} (pausado_magis5)`,
                };
              }
            }
          }
        }
      }

      await context.close();

      if (evalAfterChannels.found) {
        return evalAfterChannels;
      }
      if (importInactiveHit) {
        return importInactiveHit;
      }
      return evalAfterChannels;
    } finally {
      await browser.close();
    }
  });
}

async function getSharedPublicMlContext() {
  if (sharedMlBrowser && sharedMlContext) {
    return sharedMlContext;
  }
  const chromium = await loadPlaywrightChromium();
  const cfg = SOURCE_CONFIG.mercadolivre;

  try {
    sharedMlBrowser = await chromium.launch({
      channel: "chrome",
      headless: cfg.headless,
      args: ["--disable-blink-features=AutomationControlled"],
    });
  } catch (chromeLaunchErr) {
    console.warn(
      `  ⚠️ [ML-BROWSER] Chrome do sistema indisponível (${chromeLaunchErr.message}); usando Chromium padrão.`
    );
    sharedMlBrowser = await chromium.launch({
      headless: cfg.headless,
      args: ["--disable-blink-features=AutomationControlled"],
    });
  }

  // Contexto limpo e totalmente separado do Magis5 (zero cookies/sessão compartilhados)
  sharedMlContext = await sharedMlBrowser.newContext({
    locale: "pt-BR",
    viewport: { width: 1366, height: 850 },
  });
  return sharedMlContext;
}

export async function closeMercadoLivreBrowser() {
  try {
    if (sharedMlContext) {
      await sharedMlContext.close();
    }
  } catch (ctxErr) {
    console.warn(`  ⚠️ [ML-BROWSER] Aviso ao fechar contexto ML: ${ctxErr.message}`);
  } finally {
    sharedMlContext = null;
  }

  try {
    if (sharedMlBrowser) {
      await sharedMlBrowser.close();
    }
  } catch (brErr) {
    console.warn(`  ⚠️ [ML-BROWSER] Aviso ao fechar navegador ML: ${brErr.message}`);
  } finally {
    sharedMlBrowser = null;
  }
}

export function resetMercadoLivreRunCounters() {
  mlPagesOpenedInRun = 0;
  lastMlPageFinishedAt = 0;
  currentBackoffMultiplier = 1;
}

/**
 * Abre UMA página pública do Mercado Livre por vez em ritmo lento e extrai galeria + vendedor + status.
 */
export async function scrapePublicMercadoLivrePage({
  targetUrl,
  expectedMlbId = "",
  acceptedSellers = SOURCE_CONFIG.mercadolivre.acceptedSellers,
  acceptedSellerIds = SOURCE_CONFIG.mercadolivre.acceptedSellerIds,
  minShortSidePx = SOURCE_CONFIG.mercadolivre.minShortSidePx,
  allowPausedOwnedListing = false,
}) {
  // Garante execução estritamente sequencial (1 página por vez)
  const taskPromise = mlSequentialChain.then(async () => {
    const cfg = SOURCE_CONFIG.mercadolivre;

    if (mlPagesOpenedInRun >= cfg.maxPagesPerRun) {
      return {
        ok: false,
        errorCode: "ML_LIMIT_REACHED",
        errorMessage: `limite máximo de ${cfg.maxPagesPerRun} página(s) do Mercado Livre por execução atingido`,
      };
    }

    // Respeita pausa lenta + jitter + backoff entre páginas consecutivas
    if (lastMlPageFinishedAt > 0) {
      const targetWait =
        cfg.pageDelayMs * currentBackoffMultiplier + Math.floor(Math.random() * 900);
      const elapsed = Date.now() - lastMlPageFinishedAt;
      if (elapsed < targetWait) {
        await sleep(targetWait - elapsed);
      }
    }

    const context = await getSharedPublicMlContext();
    const page = await context.newPage();
    mlPagesOpenedInRun++;

    try {
      let mainStatus = 0;
      try {
        const resp = await page.goto(targetUrl, {
          waitUntil: "load",
          timeout: cfg.navigationTimeoutMs,
        });
        mainStatus = resp ? resp.status() : 0;
      } catch (navErr) {
        currentBackoffMultiplier = Math.min(4, currentBackoffMultiplier * 2);
        return {
          ok: false,
          errorCode: "ML_BLOCKED_OR_OFFLINE",
          errorMessage: `página do Mercado Livre inacessível ou fora do ar (${navErr.message}); tente mais tarde`,
        };
      }

      // Aguarda estabilizar eventual redirecionamento canônico UPP (/up/MLBU...)
      await page.waitForTimeout(2800);
      await page.waitForSelector("h1", { timeout: 6000 }).catch(() => {});

      if (mainStatus === 404 || mainStatus === 410) {
        return {
          ok: false,
          errorCode: "ML_REMOVED",
          errorMessage: `anúncio removido ou inexistente no Mercado Livre (HTTP ${mainStatus})`,
        };
      }

      if (mainStatus === 403 || mainStatus === 429 || mainStatus === 503) {
        currentBackoffMultiplier = Math.min(6, currentBackoffMultiplier * 2);
        return {
          ok: false,
          errorCode: "ML_BLOCKED",
          errorMessage: "Mercado Livre pediu verificação; use o mapa/manual ou tente mais tarde",
        };
      }

      let extracted = null;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          extracted = await page.evaluate(() => {
            const href = location.href;
            const bodyText = document.body?.innerText || "";

            // 1. Detecção explícita de bloqueio / verificação / login (NUNCA contornar)
            const blockedByUrl =
              /\/gz\/account-verification|\/security-check|\/login|\/soy-humano|\/captcha/i.test(href);
            const blockedByChallengeDom = Boolean(
              document.querySelector(
                '#captcha, .g-recaptcha[data-sitekey]:not([style*="visibility: hidden"]), form[action*="account-verification"], [data-testid*="captcha"]'
              )
            );
            if (blockedByUrl || blockedByChallengeDom) {
              return { blocked: true, finalUrl: href, pageTitle: document.title };
            }

            // 2. Estado inicial SSR (_n.ctx.r na arquitetura Nordic/UPP ou __PRELOADED_STATE__)
            const nCtx = window._n?.ctx?.r || null;
            let init =
              nCtx?.appProps?.pageProps?.initialState ||
              nCtx?.pageProps?.initialState ||
              null;

            if (!init) {
              const preEl = document.getElementById("__PRELOADED_STATE__");
              if (preEl && preEl.textContent) {
                try {
                  const parsed = JSON.parse(preEl.textContent);
                  init = parsed?.pageState?.initialState || parsed?.initialState || parsed;
                } catch {
                  init = null;
                }
              }
            }

            const comps = init?.components || {};
            const trackData = comps?.track?.melidata_event?.event_data || {};
            const gtmData = comps?.track?.gtm_event || {};
            const customDims = comps?.track?.analytics_event?.custom_dimensions || {};

            const actualItemId =
              trackData.item_id ||
              gtmData.itemId ||
              customDims["49"] ||
              (init?.id && /^MLB\d+$/i.test(init.id) ? init.id : "") ||
              "";

            const itemStatusDim = String(customDims["39"] || "").toLowerCase();
            const statusBannerText =
              comps?.item_status_short_description_message?.state === "VISIBLE"
                ? JSON.stringify(comps.item_status_short_description_message)
                : "";

            const isNotFoundDom =
              /Parece que esta p[áa]gina n[ãa]o existe/i.test(bodyText) && !comps?.gallery;
            const isPausedBanner =
              /An[úu]ncio pausado|Publica[çc][ãa]o pausada|An[úu]ncio finalizado/i.test(
                `${bodyText.slice(0, 1200)} ${statusBannerText}`
              );

            // Título do produto
            const title =
              comps?.header?.title ||
              comps?.header?.heading_label?.text ||
              document.querySelector("h1.ui-pdp-title, h1")?.innerText?.trim() ||
              "";

            // Vendedor (JSON + fallback DOM)
            const sellerSummary = comps?.seller_summary?.seller || {};
            const sellerHeaderComp = (comps?.seller_data?.components || []).find(
              (c) => c?.id === "seller_header"
            );
            const domSellerEl = document.querySelector(
              ".ui-pdp-seller__header__title, .ui-seller-data-header__title, [class*='seller-header'] span"
            );

            const sellerName =
              sellerSummary.name ||
              sellerHeaderComp?.title?.text ||
              trackData.seller_name ||
              customDims["120"] ||
              comps?.header_top_brand_up?.title?.text ||
              domSellerEl?.innerText?.trim() ||
              "";

            const sellerId =
              sellerSummary.id ||
              trackData.seller_id ||
              gtmData.sellerId ||
              customDims["119"] ||
              null;

            // Galeria de imagens na ordem exata do anúncio
            const galleryCfg = comps?.gallery?.picture_config || comps?.picture_config || {};
            const rawPics = Array.isArray(comps?.gallery?.pictures) ? comps.gallery.pictures : [];

            const buildUrlFromTpl = (tpl, pic) => {
              if (!tpl || !pic?.id) return "";
              return tpl
                .replace("{id}", pic.id)
                .replace("{sanitizedTitle}", pic.sanitized_title || "");
            };

            const structuredImages = rawPics.map((pic) => {
              const zoomOrig = buildUrlFromTpl(galleryCfg.template_zoom, pic);
              const zoom2x = buildUrlFromTpl(
                galleryCfg.template_zoom_2x || galleryCfg.template_2x,
                pic
              );
              const stdFull = buildUrlFromTpl(galleryCfg.template, pic);
              const urls = [zoomOrig, zoom2x, stdFull].filter(Boolean);
              return {
                id: pic.id || "",
                src: urls[0] || "",
                fallbackUrls: urls.slice(1),
                declaredWidth: Number(pic.width) || 0,
                declaredHeight: Number(pic.height) || 0,
              };
            });

            // Fallback DOM caso o JSON embutido mude
            const domImages = Array.from(
              document.querySelectorAll(".ui-pdp-gallery__figure img")
            )
              .map((img) => {
                const zoom = img.getAttribute("data-zoom") || "";
                const srcset = img.getAttribute("srcset") || "";
                const src = img.getAttribute("src") || "";
                let bestSrcset = "";
                if (srcset) {
                  const parts = srcset
                    .split(",")
                    .map((s) => s.trim().split(/\s+/)[0])
                    .filter(Boolean);
                  bestSrcset = parts[parts.length - 1] || "";
                }
                const primary = zoom || bestSrcset || src;
                if (!primary || /-R[.-]/i.test(primary)) return null;
                const upgradedOo = primary
                  .replace(/D_Q_NP_(?:2X_)?/i, "D_NQ_NP_")
                  .replace(/D_NQ_NP_2X_/i, "D_NQ_NP_")
                  .replace(/-(?:O|F|B|L|C|V)(?=-|\.)/i, "-OO")
                  .replace(/\.webp$/i, ".jpg");
                const candidates = Array.from(
                  new Set([upgradedOo, primary, bestSrcset, src].filter(Boolean))
                );
                return {
                  id: "",
                  src: candidates[0],
                  fallbackUrls: candidates.slice(1),
                  declaredWidth: Number(img.naturalWidth) || 0,
                  declaredHeight: Number(img.naturalHeight) || 0,
                };
              })
              .filter(Boolean);

            // Preço (JSON SSR + fallback DOM/meta)
            const parseDomMoney = (containerSel) => {
              const fracEl = document.querySelector(`${containerSel} .andes-money-amount__fraction`);
              if (!fracEl) return 0;
              const frac = String(fracEl.innerText || "").replace(/[^\d]/g, "");
              const centsEl = document.querySelector(`${containerSel} .andes-money-amount__cents`);
              const cents = centsEl ? String(centsEl.innerText || "").replace(/[^\d]/g, "") : "00";
              if (!frac) return 0;
              return parseFloat(`${frac}.${cents.padStart(2, "0")}`) || 0;
            };

            const metaPriceVal = parseFloat(
              document.querySelector('meta[itemprop="price"]')?.getAttribute("content") || "0"
            ) || 0;
            const currentPrice =
              Number(comps?.price?.price?.value) ||
              Number(trackData?.price) ||
              Number(gtmData?.localItemPrice) ||
              metaPriceVal ||
              parseDomMoney(".ui-pdp-price__second-line") ||
              0;

            const originalPrice =
              Number(comps?.price?.price?.original_value) ||
              Number(comps?.price?.original_price?.value) ||
              parseDomMoney(".ui-pdp-price__original-value") ||
              0;

            // Descrição completa do anúncio (JSON + fallback DOM)
            const descriptionText = String(
              comps?.description?.content ||
                document.querySelector(".ui-pdp-description__content")?.innerText ||
                ""
            ).trim();

            // Ficha técnica / características estruturadas (JSON + fallback DOM)
            const attributes = {};
            const collectSpecsArray = (specsArr) => {
              if (!Array.isArray(specsArr)) return;
              for (const group of specsArr) {
                if (!Array.isArray(group?.attributes)) continue;
                for (const attr of group.attributes) {
                  const key = String(attr?.id || attr?.name || "").trim();
                  const val = String(attr?.text || attr?.value || "").trim();
                  if (key && val && !attributes[key]) {
                    attributes[key] = val;
                  }
                }
              }
            };

            if (Array.isArray(comps?.highlighted_specs_attrs?.components)) {
              for (const sub of comps.highlighted_specs_attrs.components) {
                collectSpecsArray(sub?.specs);
              }
            }
            collectSpecsArray(comps?.technical_specifications?.specs);

            if (Object.keys(attributes).length === 0) {
              const rowsDom = document.querySelectorAll(
                ".andes-table tr, .ui-vpp-striped-specs__table tr"
              );
              for (const tr of rowsDom) {
                const cells = tr.querySelectorAll("th, td");
                if (cells.length >= 2) {
                  const k = String(cells[0]?.innerText || "").trim();
                  const v = String(cells[1]?.innerText || "").trim();
                  if (k && v && !attributes[k]) attributes[k] = v;
                }
              }
            }

            // Variações do anúncio (JSON pickers)
            const variations = [];
            const allPickers = [
              ...(Array.isArray(comps?.variations?.pickers) ? comps.variations.pickers : []),
              ...(Array.isArray(comps?.outside_variations?.pickers) ? comps.outside_variations.pickers : []),
            ];
            for (const picker of allPickers) {
              const pickerLabel = String(picker?.label?.text || picker?.id || "Variação")
                .replace(/:$/, "")
                .trim();
              const prods = Array.isArray(picker?.products) ? picker.products : [];
              for (const opt of prods) {
                const optName = String(
                  opt?.label?.text || opt?.option_label?.text || ""
                ).trim();
                if (!optName) continue;
                const optPrice = Number(opt?.price?.value) || 0;
                const isSel = opt?.decoration_type === "SELECTED";
                if (!variations.some((v) => v.tipo === pickerLabel && v.valor === optName)) {
                  variations.push({
                    tipo: pickerLabel,
                    valor: optName,
                    selecionado: isSel,
                    preco: optPrice > 0 ? optPrice : null,
                  });
                }
              }
            }

            // Se ainda não houver título nem galeria nem vendedor na página, verifica desafio invisível/intersticial
            const hasAnyProductEvidence = Boolean(
              title || structuredImages.length > 0 || domImages.length > 0
            );
            const looksLikeChallenge =
              !hasAnyProductEvidence &&
              /verifica[çc][ãa]o|seguran[çc]a|rob[ôo]|captcha|acesso negado|identidade/i.test(bodyText);

            return {
              blocked: looksLikeChallenge,
              isNotFoundDom,
              isPaused:
                isPausedBanner ||
                ["paused", "closed", "inactive", "under_review"].includes(itemStatusDim),
              itemStatusDim,
              finalUrl: href,
              actualItemId,
              title,
              sellerName,
              sellerId,
              currentPrice,
              originalPrice,
              description: descriptionText,
              attributes,
              variations,
              images: structuredImages.length > 0 ? structuredImages : domImages,
            };
          });
          break;
        } catch (evalErr) {
          if (attempt === 2) {
            throw evalErr;
          }
          await page.waitForTimeout(1500);
        }
      }

      if (!extracted || extracted.blocked) {
        currentBackoffMultiplier = Math.min(6, currentBackoffMultiplier * 2);
        return {
          ok: false,
          errorCode: "ML_BLOCKED",
          errorMessage: "Mercado Livre pediu verificação; use o mapa/manual ou tente mais tarde",
        };
      }

      currentBackoffMultiplier = 1;

      if (extracted.isNotFoundDom) {
        return {
          ok: false,
          errorCode: "ML_REMOVED",
          errorMessage: "anúncio não existe ou foi removido no Mercado Livre",
        };
      }

      const normExpected = normalizeMlbId(expectedMlbId);
      const normActual =
        normalizeMlbId(extracted.actualItemId) || normalizeMlbId(extracted.finalUrl);

      // Se a página mudou para outro MLB ID (ex.: catálogo trocou o ganhador para outro anúncio/vendedor porque o nosso pausou)
      if (normExpected && normActual && normExpected !== normActual) {
        return {
          ok: false,
          errorCode: "ML_REDIRECTED_OTHER_ITEM",
          errorMessage: `página do Mercado Livre mudou do anúncio esperado (${normExpected}) para outro anúncio (${normActual}) — provável anúncio pausado/substituído`,
        };
      }

      // Validação inegociável do vendedor BRK antes de aceitar galeria (inclusive em anúncios próprios pausados)
      const hasExplicitSeller = Boolean(String(extracted.sellerName || "").trim() || extracted.sellerId);
      const isBrkSeller = isAcceptedBrkSeller(
        extracted.sellerName,
        extracted.sellerId,
        acceptedSellers,
        acceptedSellerIds
      );

      if (hasExplicitSeller && !isBrkSeller) {
        return {
          ok: false,
          errorCode: "ML_WRONG_SELLER",
          errorMessage: `anúncio pertence a outro vendedor ("${extracted.sellerName || "desconhecido"}"${extracted.sellerId ? `, ID ${extracted.sellerId}` : ""}); uso bloqueado por segurança`,
        };
      }
      if (!hasExplicitSeller && !extracted.isPaused) {
        return {
          ok: false,
          errorCode: "ML_WRONG_SELLER",
          errorMessage: `anúncio pertence a outro vendedor ("${extracted.sellerName || "desconhecido"}"${extracted.sellerId ? `, ID ${extracted.sellerId}` : ""}); uso bloqueado por segurança`,
        };
      }

      // Pré-filtro de dimensões declaradas (a checagem real via Sharp também roda no download)
      const filteredImages = [];
      let skippedDeclaredSmall = 0;
      for (const img of extracted.images || []) {
        if (!img?.src) continue;
        if (img.declaredWidth > 0 && img.declaredHeight > 0) {
          const shortSide = Math.min(img.declaredWidth, img.declaredHeight);
          if (shortSide < minShortSidePx) {
            skippedDeclaredSmall++;
            continue;
          }
        }
        filteredImages.push(img);
      }

      if (extracted.isPaused) {
        const canRescueOwnedPaused =
          isBrkSeller ||
          (allowPausedOwnedListing && (!normExpected || !normActual || normExpected === normActual));

        if (!canRescueOwnedPaused || filteredImages.length === 0) {
          return {
            ok: false,
            errorCode: "ML_PAUSED",
            errorMessage: `anúncio ${normActual || normExpected || ""} está pausado ou finalizado no Mercado Livre`.trim(),
          };
        }

        console.log(
          `  ℹ️ [ML-PAUSADO-BRK] Resgatando ${filteredImages.length} foto(s) em alta resolução do anúncio próprio pausado ${normActual || normExpected || ""}`
        );
      } else if (filteredImages.length === 0) {
        return {
          ok: false,
          errorCode: "ML_NO_PHOTOS",
          errorMessage:
            skippedDeclaredSmall > 0
              ? `anúncio no Mercado Livre sem fotos acima do tamanho mínimo (${minShortSidePx}px)`
              : "anúncio no Mercado Livre sem fotos na galeria",
        };
      }

      const resolvedItemId = normActual || normExpected;
      const resolvedSellerName = extracted.sellerName || (extracted.isPaused ? "BRK FILIAL (Oficial)" : "");
      const priceInfo = buildNormalizedPriceInfo(
        extracted.currentPrice,
        extracted.originalPrice,
        { origem: "mercadolivre", itemId: resolvedItemId }
      );

      return {
        ok: true,
        isPausedListing: Boolean(extracted.isPaused),
        itemId: resolvedItemId,
        resolvedUrl: extracted.finalUrl,
        title: extracted.title,
        sellerName: resolvedSellerName,
        sellerId: extracted.sellerId,
        priceInfo,
        description: extracted.description || "",
        attributes: extracted.attributes || {},
        variations: extracted.variations || [],
        images: filteredImages,
        rawGalleryCount: (extracted.images || []).length,
        skippedDeclaredSmall,
      };
    } finally {
      lastMlPageFinishedAt = Date.now();
      await page.close().catch((closeErr) => {
        console.warn(`  ⚠️ [ML-BROWSER] Aviso ao fechar aba do ML: ${closeErr.message}`);
      });
    }
  });

  // Mantém a fila viva mesmo em caso de exceção inesperada
  mlSequentialChain = taskPromise.catch((err) => {
    console.warn(`  ⚠️ [ML-QUEUE] Exceção capturada na fila sequencial do ML: ${err.message}`);
  });

  return taskPromise;
}

/**
 * Ponto de entrada principal chamado pelo scraper.mjs quando o Shopify não resolveu o SKU
 * (ou quando `--fonte mercadolivre` foi forçado).
 *
 * Devolve o contrato padrão esperado pelo scraper:
 * `{ product: { images, title, _source: "mercadolivre", _itemId, _sourceUrl, ... }, errorCode, errorMessage }`
 */
export async function fetchProductFromMercadoLivre({
  sku,
  parentSku = "",
  item = {},
  allRecords = [],
  options = {},
}) {
  const cfg = SOURCE_CONFIG.mercadolivre;
  const mapFile = options.mapFile || cfg.mapFile;
  const acceptedSellers = options.acceptedSellers || cfg.acceptedSellers;
  const acceptedSellerIds = options.acceptedSellerIds || cfg.acceptedSellerIds;
  const minShortSidePx = options.minShortSidePx || cfg.minShortSidePx;

  // Enriquecimento de identificadores locais (cod_sankhya, ean, titulo_bruto)
  const localIds = await enrichSkuIdentifiersFromLocalCsvs(sku, item, allRecords);
  const erpTitle = localIds.erpTitle || item.titulo_bruto || "";

  // 1. Tenta o mapa local (mercadolivre_map.csv) primeiro (incluindo SKUs filhos e cod_sankhya da família)
  let discoveryMethod = "mapa_local";
  const extraMapKeys = [
    ...(localIds.childSkuList || []),
    ...(localIds.codSankhyaList || []),
  ];
  let mapped = await findInMercadoLivreMap(sku, parentSku, mapFile, extraMapKeys);
  let magisDiscoveryMeta = null;

  // 2. Se não estiver no mapa local, consulta automaticamente o Magis5 e persiste no mapa
  if (!mapped) {
    if (options.skipMagis5Discovery) {
      return {
        product: null,
        errorCode: "ML_UNMAPPED",
        errorMessage: "SKU sem anúncio mapeado em mercadolivre_map.csv",
      };
    }

    console.log(
      `  🔎 [ML] SKU ${sku} ausente no mercadolivre_map.csv. Consultando anúncios no Magis5...`
    );
    let magisRes;
    try {
      magisRes = await discoverListingInMagis5({
        sku,
        parentSku,
        codSankhyaList: localIds.codSankhyaList,
        childSkuList: localIds.childSkuList || [],
        eanList: localIds.eanList,
        erpTitle,
      });
    } catch (magisErr) {
      console.warn(`  ⚠️ [ML-MAGIS5] Falha na consulta automática do Magis5 para ${sku}: ${magisErr.message}`);
      return {
        product: null,
        errorCode: "MAGIS5_ERROR",
        errorMessage: `falha ao consultar Magis5 (${magisErr.message.split("\n")[0]})`,
      };
    }

    if (!magisRes.found) {
      return {
        product: null,
        errorCode: magisRes.errorCode || "ML_UNMAPPED",
        errorMessage:
          magisRes.errorMessage || "SKU sem anúncio mapeado no Mercado Livre / Magis5",
        shopifyHandleCandidates: magisRes.shopifyHandleCandidates || [],
      };
    }

    magisDiscoveryMeta = magisRes;
    discoveryMethod = `magis5 (${magisRes.matchedBy})`;
    mapped = await upsertMercadoLivreMapEntry(
      {
        sku: parentSku && options.mapByParentSku ? parentSku : sku,
        mlb_id: magisRes.mlbId,
        url: magisRes.url,
        seller: magisRes.seller,
        title: magisRes.title,
        price: magisRes.priceToSell || magisRes.priceOld || "",
      },
      mapFile
    );
    console.log(
      `  📌 [ML] Descoberto no Magis5 e salvo em mercadolivre_map.csv: ${sku} → ${mapped.mlb_id}`
    );
  } else {
    console.log(
      `  🗺️ [ML] Mapeamento local encontrado (${mapped.matchedKey}): ${mapped.mlb_id || mapped.url}`
    );
  }

  // 3. Abre a página pública do anúncio no Playwright (sem login) e valida vendedor + galeria
  const targetUrl = buildCanonicalMlbUrl(mapped.mlb_id, mapped.url);
  const allowPausedOwnedListing = Boolean(
    magisDiscoveryMeta || isAcceptedBrkSeller(mapped.seller, null, acceptedSellers, acceptedSellerIds)
  );
  let pageRes = await scrapePublicMercadoLivrePage({
    targetUrl,
    expectedMlbId: mapped.mlb_id,
    acceptedSellers,
    acceptedSellerIds,
    minShortSidePx,
    allowPausedOwnedListing,
  });

  // Se a página pública falhou por anúncio pausado/removido/sem fotos, mas veio do canal BRK no Magis5 com galeria interna, resgata!
  if (
    !pageRes.ok &&
    (pageRes.errorCode === "ML_PAUSED" || pageRes.errorCode === "ML_NO_PHOTOS" || pageRes.errorCode === "ML_REMOVED") &&
    Array.isArray(magisDiscoveryMeta?.magisImages) &&
    magisDiscoveryMeta.magisImages.length > 0
  ) {
    console.log(
      `  ♻️ [MAGIS5-GALERIA] Resgatando ${magisDiscoveryMeta.magisImages.length} foto(s) internas do catálogo Magis5 para ${mapped.mlb_id || sku}`
    );
    discoveryMethod = "magis5_galeria_interna";
    pageRes = {
      ok: true,
      isPausedListing: true,
      itemId: mapped.mlb_id,
      resolvedUrl: targetUrl,
      title: magisDiscoveryMeta.title || mapped.title || erpTitle || sku,
      sellerName: magisDiscoveryMeta.seller || mapped.seller || "BRK FILIAL (Oficial)",
      sellerId: null,
      priceInfo: buildNormalizedPriceInfo(magisDiscoveryMeta.priceToSell, magisDiscoveryMeta.priceOld, {
        origem: "mercadolivre_magis5",
        itemId: mapped.mlb_id,
      }),
      description: "",
      attributes: {},
      variations: [],
      images: magisDiscoveryMeta.magisImages,
      rawGalleryCount: magisDiscoveryMeta.magisImages.length,
      skippedDeclaredSmall: 0,
    };
  }

  if (!pageRes.ok) {
    return {
      product: null,
      errorCode: pageRes.errorCode,
      errorMessage: pageRes.errorMessage,
      itemId: mapped.mlb_id || null,
      shopifyHandleCandidates: magisDiscoveryMeta?.shopifyHandleCandidates || [],
    };
  }

  const finalItemId = pageRes.itemId || mapped.mlb_id;
  const resolvedPriceInfo =
    pageRes.priceInfo ||
    (magisDiscoveryMeta
      ? buildNormalizedPriceInfo(magisDiscoveryMeta.priceToSell, magisDiscoveryMeta.priceOld, {
          origem: "mercadolivre_magis5",
          itemId: finalItemId,
        })
      : null) ||
    (mapped.price
      ? buildNormalizedPriceInfo(mapped.price, 0, {
          origem: "mercadolivre_map",
          itemId: finalItemId,
        })
      : null);

  // Atualiza título, vendedor e preço reais verificados na página no mapa local
  if (!mapped.title || !mapped.seller || (!mapped.price && resolvedPriceInfo?.preco_atual)) {
    await upsertMercadoLivreMapEntry(
      {
        sku: mapped.sku || sku,
        mlb_id: finalItemId,
        url: mapped.url || targetUrl,
        seller: pageRes.sellerName || mapped.seller,
        title: pageRes.title || mapped.title,
        price: resolvedPriceInfo?.preco_atual || mapped.price || "",
      },
      mapFile
    ).catch((mapUpdateErr) => {
      console.warn(
        `  ⚠️ [ML-MAP] Aviso ao complementar metadados de ${sku} no mapa: ${mapUpdateErr.message}`
      );
    });
  }

  // 4. Confere similaridade entre título do anúncio ML e título do ERP/Sankhya
  let titleWarning = null;
  if (erpTitle && erpTitle.toUpperCase() !== String(sku).toUpperCase()) {
    const sim = computeTitleSimilarity(erpTitle, pageRes.title);
    if (sim < cfg.minTitleSimilarity) {
      const pct = Math.round(sim * 100);
      titleWarning = `título do anúncio ML ("${pageRes.title}") diverge do ERP ("${erpTitle}") [similaridade ${pct}%]`;
      console.warn(`  ⚠️ [ML-TÍTULO] [${sku}] ${titleWarning}`);
    }
  }

  const attrs = pageRes.attributes || {};
  const resolvedBrand =
    magisDiscoveryMeta?.brand ||
    attrs.Marca ||
    attrs.marca ||
    "";
  const resolvedModel =
    magisDiscoveryMeta?.model ||
    attrs.Modelo ||
    attrs.modelo ||
    "";

  const shopifyCompatibleVariants = (pageRes.variations || []).map((v, idx) => ({
    sku: idx === 0 ? sku : `${sku}_${v.valor}`,
    title: v.valor,
    option1: v.valor,
    price: v.preco || resolvedPriceInfo?.preco_atual || null,
    compare_at_price: resolvedPriceInfo?.em_promocao
      ? resolvedPriceInfo.preco_sem_promocao
      : null,
  }));

  return {
    product: {
      title: pageRes.title || mapped.title || erpTitle || sku,
      description: pageRes.description || "",
      body_html: pageRes.description || "",
      attributes: attrs,
      brand: resolvedBrand,
      model: resolvedModel,
      priceInfo: resolvedPriceInfo,
      variations: pageRes.variations || [],
      variants: shopifyCompatibleVariants,
      images: pageRes.images,
      _source: "mercadolivre",
      _sourceDomain: "mercadolivre.com.br",
      _itemId: finalItemId,
      _sourceUrl: targetUrl,
      _resolvedUrl: pageRes.resolvedUrl,
      _seller: pageRes.sellerName,
      _sellerId: pageRes.sellerId,
      _discoveryMethod: discoveryMethod,
      _isPausedListing: Boolean(pageRes.isPausedListing || magisDiscoveryMeta?.isPausedInMagis5),
      _rawGalleryCount: pageRes.rawGalleryCount,
      _skippedDeclaredSmall: pageRes.skippedDeclaredSmall || 0,
      _titleWarning: titleWarning,
    },
    shopifyHandleCandidates: magisDiscoveryMeta?.shopifyHandleCandidates || [],
    errorCode: null,
    errorMessage: null,
  };
}

/**
 * Localiza o manifesto <skuDir>/fonte.json de um SKU ou SKU pai em agent1-scraper/downloads/.
 */
export function findLocalSourceManifestSync(
  sku,
  parentSku = "",
  downloadsDir = DOWNLOADS_BASE_DIR
) {
  const keys = Array.from(
    new Set(
      [
        String(sku || "").trim(),
        String(sku || "").trim().toUpperCase(),
        normalizeMapSkuKey(sku),
        String(parentSku || "").trim(),
        String(parentSku || "").trim().toUpperCase(),
        normalizeMapSkuKey(parentSku),
      ].filter(Boolean)
    )
  );

  for (const k of keys) {
    const candidates = [
      join(downloadsDir, k, "fonte.json"),
      join(downloadsDir, k.slice(0, 2).toUpperCase(), k, "fonte.json"),
      join(downloadsDir, k.slice(0, 1).toUpperCase(), k, "fonte.json"),
    ];
    for (const manifestPath of candidates) {
      if (existsSync(manifestPath)) {
        try {
          const data = JSON.parse(readFileSync(manifestPath, "utf-8"));
          return { manifestPath, skuDir: dirname(manifestPath), data };
        } catch (err) {
          console.warn(`  ⚠️ [ML-MANIFEST] Manifesto inválido em ${manifestPath}: ${err.message}`);
        }
      }
    }
  }
  return null;
}

/**
 * Lê ou complementa todos os dados equivalentes ao Shopify a partir do Mercado Livre
 * (preço, descrição, ficha técnica/atributos, marca, modelo, variações e imagens)
 * quando o produto não está na Shopify.
 *
 * - Se `fonte.json` já existir e tiver `preco` + `descricaoAnuncio` + `atributosAnuncio`, retorna na hora (zero rede).
 * - Se `fonte.json` existir mas for antigo (sem `preco` ou sem `descricaoAnuncio`), ou se ainda não existir,
 *   consulta o Mercado Livre de forma segura, atualiza `fonte.json` no disco e fecha o navegador.
 */
export async function getOrFetchMercadoLivreMetadata(
  sku,
  parentSku = "",
  { downloadsDir = DOWNLOADS_BASE_DIR, forceRefresh = false } = {}
) {
  if (!SOURCE_CONFIG.mercadolivre.enabled) {
    return null;
  }

  const localFound = findLocalSourceManifestSync(sku, parentSku, downloadsDir);

  // Se o manifesto local diz explicitamente que o SKU veio da Shopify, não força ML
  if (localFound && localFound.data?.fonte === "shopify" && !forceRefresh) {
    return null;
  }

  // Cache completo em fonte.json -> retorno instantâneo sem abrir navegador
  if (
    localFound &&
    !forceRefresh &&
    localFound.data?.fonte === "mercadolivre" &&
    localFound.data?.preco?.preco_sem_promocao > 0 &&
    localFound.data?.descricaoAnuncio !== undefined &&
    localFound.data?.atributosAnuncio !== undefined
  ) {
    const d = localFound.data;
    return {
      source: "mercadolivre",
      fromCache: true,
      itemId: d.itemId || null,
      url: d.resolvedUrl || d.url || null,
      seller: d.vendedor || "BRK",
      title: d.tituloAnuncio || sku,
      description: d.descricaoAnuncio || "",
      attributes: d.atributosAnuncio || {},
      brand: d.marcaAnuncio || d.atributosAnuncio?.Marca || "",
      model: d.modeloAnuncio || d.atributosAnuncio?.Modelo || "",
      priceInfo: d.preco,
      variations: d.variacoesAnuncio || [],
      images: d.imagensOriginais || [],
      manifestPath: localFound.manifestPath,
    };
  }

  // Busca sob demanda no Mercado Livre (mapa local -> Magis5 -> página pública)
  try {
    const mlRes = await fetchProductFromMercadoLivre({
      sku,
      parentSku: parentSku || sku,
    });
    if (!mlRes?.product) {
      return null;
    }

    const p = mlRes.product;
    // Se já havia pasta do SKU com fonte.json (ex.: manifesto antigo sem preço/descrição), enriquece-o no disco!
    if (localFound?.manifestPath) {
      const updatedManifest = {
        ...localFound.data,
        preco: p.priceInfo || localFound.data?.preco || null,
        descricaoAnuncio: p.description ?? localFound.data?.descricaoAnuncio ?? "",
        atributosAnuncio: p.attributes ?? localFound.data?.atributosAnuncio ?? {},
        marcaAnuncio: p.brand || localFound.data?.marcaAnuncio || null,
        modeloAnuncio: p.model || localFound.data?.modeloAnuncio || null,
        variacoesAnuncio: p.variations || localFound.data?.variacoesAnuncio || [],
        atualizadoEm: new Date().toISOString(),
      };
      await atomicWriteText(
        localFound.manifestPath,
        JSON.stringify(updatedManifest, null, 2)
      ).catch((err) => {
        console.warn(`  ⚠️ [ML-MANIFEST] Falha ao atualizar ${localFound.manifestPath}: ${err.message}`);
      });
    }

    return {
      source: "mercadolivre",
      fromCache: false,
      itemId: p._itemId || null,
      url: p._resolvedUrl || p._sourceUrl || null,
      seller: p._seller || "BRK",
      title: p.title || sku,
      description: p.description || "",
      attributes: p.attributes || {},
      brand: p.brand || "",
      model: p.model || "",
      priceInfo: p.priceInfo || null,
      variations: p.variations || [],
      variants: p.variants || [],
      images: (p.images || []).map((img) => (typeof img === "string" ? img : img?.src || "")).filter(Boolean),
      rawImages: p.images || [],
      manifestPath: localFound?.manifestPath || null,
    };
  } finally {
    await closeMercadoLivreBrowser();
  }
}
