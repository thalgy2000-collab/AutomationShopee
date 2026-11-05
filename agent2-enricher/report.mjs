/**
 * report.mjs — Gerador de Relatório HTML de Validação
 *
 * Lê os JSONs gerados pelo enricher e as imagens originais do Agente 1
 * para criar um relatório visual interativo em HTML standalone.
 *
 * Uso:
 *   node report.mjs                    # gera relatorio.html
 *   node report.mjs --open             # gera e abre no browser
 */

import { readFile, writeFile, readdir, stat, mkdir } from "node:fs/promises";
import crypto from "node:crypto";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { parse } from "csv-parse/sync";
import sharp from "sharp";
import { calculateSeoAudit } from "./schemas.mjs";
import { extractParentSku, extractBaseTitle } from "./grouping.mjs";
import { fetchAndCacheShopifyPrices, getProductPrices } from "./shopify_prices.mjs";

import { fileURLToPath } from "node:url";
import { dirname } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PRODUTOS_DIR = resolve(__dirname, "./produtos");
const DOWNLOADS_DIR = resolve(__dirname, "../agent1-scraper/downloads");
const DEFAULT_CSV = resolve(__dirname, "../agent1-scraper/lote_d1fae5.csv");
const OUTPUT_HTML = resolve(__dirname, "./relatorio.html");
const SANKHYA_MAP_PATH = resolve(__dirname, "./sankhya_map.json");

/**
 * Carrega o mapa de SKU -> Código Sankhya
 */
async function loadSankhyaMap() {
  if (existsSync(SANKHYA_MAP_PATH)) {
    try {
      const content = await readFile(SANKHYA_MAP_PATH, "utf-8");
      return JSON.parse(content);
    } catch {}
  }
  return {};
}

/**
 * Converte uma imagem para base64 data URI para embedding no HTML.
 */
const THUMB_CACHE_DIR = resolve(__dirname, ".thumb_cache");
const inMemoryThumbCache = new Map();

/**
 * Converte uma imagem para base64 data URI para embedding no HTML (com cache em disco/memória).
 */
async function imageToDataUri(filePath) {
  try {
    const fileStat = await stat(filePath).catch(() => null);
    if (!fileStat) return null;

    const cacheKey = crypto.createHash("md5").update(`${filePath}:${fileStat.mtimeMs}:${fileStat.size}`).digest("hex");
    if (inMemoryThumbCache.has(cacheKey)) {
      return inMemoryThumbCache.get(cacheKey);
    }

    const cacheFile = join(THUMB_CACHE_DIR, `${cacheKey}.jpg`);
    if (existsSync(cacheFile)) {
      const cachedBuf = await readFile(cacheFile);
      const uri = `data:image/jpeg;base64,${cachedBuf.toString("base64")}`;
      inMemoryThumbCache.set(cacheKey, uri);
      return uri;
    }

    if (!existsSync(THUMB_CACHE_DIR)) {
      await mkdir(THUMB_CACHE_DIR, { recursive: true }).catch(() => {});
    }

    const thumbBuffer = await sharp(filePath)
      .resize(300, 300, { fit: "inside", withoutEnlargement: true })
      .jpeg({ quality: 75 })
      .toBuffer();

    await writeFile(cacheFile, thumbBuffer).catch(() => {});
    const uri = `data:image/jpeg;base64,${thumbBuffer.toString("base64")}`;
    inMemoryThumbCache.set(cacheKey, uri);
    return uri;
  } catch {
    try {
      const buffer = await readFile(filePath);
      if (buffer.length < 100000) {
        return `data:image/jpeg;base64,${buffer.toString("base64")}`;
      }
    } catch {}
    return null;
  }
}

/**
 * Carrega os dados do CSV para mapear título original por SKU e por Código Pai.
 */
async function loadCsvData(csvPath) {
  if (!existsSync(csvPath)) return {};
  const content = await readFile(csvPath, "utf-8");
  const records = parse(content, { columns: true, skip_empty_lines: true, trim: true, bom: true });
  const map = {};
  for (const r of records) {
    map[r.sku] = r;
    const pSku = extractParentSku(r.sku);
    if (pSku) {
      if (!map[pSku]) {
        map[pSku] = {
          ...r,
          sku: pSku,
          titulo_bruto: extractBaseTitle(r.titulo_bruto),
          status: r.status,
          cor: r.cor,
        };
      }
      if (r.status === "publicado" || r.status === "concluido" || r.cor === "#83E28E" || r.cor === "#47D359") {
        map[pSku].status = "concluido";
        map[pSku].cor = r.cor || "#83E28E";
      }
    }
  }
  return map;
}

/**
 * Carrega todos os JSONs de produtos.
 */
async function loadProducts() {
  if (!existsSync(PRODUTOS_DIR)) return [];

  const files = (await readdir(PRODUTOS_DIR))
    .filter((f) => f.endsWith(".json"))
    .sort();

  const products = [];
  for (const file of files) {
    try {
      const content = await readFile(join(PRODUTOS_DIR, file), "utf-8");
      products.push(JSON.parse(content));
    } catch (err) {
      console.error(`Erro ao ler ${file}: ${err.message}`);
    }
  }
  return products;
}

/**
 * Carrega até 3 imagens de um produto (ou suas variações) como data URIs para embedding.
 */
async function loadProductImages(product, maxImages = 3) {
  if (process.env.NO_EMBED_IMAGES === "1" || process.env.VERCEL || process.argv.includes("--no-images") || process.argv.includes("--light")) {
    return [];
  }
  const images = [];

  // 1. Tentar carregar de product.imagens
  if (Array.isArray(product.imagens) && product.imagens.length > 0) {
    for (const p of product.imagens.slice(0, maxImages)) {
      if (existsSync(p)) {
        const dataUri = await imageToDataUri(p);
        if (dataUri) images.push(dataUri);
      }
    }
    if (images.length > 0) return images;
  }

  // 2. Tentar carregar de product.variacoes
  if (Array.isArray(product.variacoes) && product.variacoes.length > 0) {
    for (const v of product.variacoes) {
      if (Array.isArray(v.imagens) && v.imagens.length > 0) {
        const p = v.imagens[0];
        if (existsSync(p)) {
          const dataUri = await imageToDataUri(p);
          if (dataUri && !images.includes(dataUri)) images.push(dataUri);
        }
      }
      if (images.length >= maxImages) break;
    }
    if (images.length > 0) return images;
  }

  // 3. Fallback: buscar na pasta downloads/{sku} ou em subpastas categorizadas (ex: downloads/CAX/{sku})
  let targetSkuDir = join(DOWNLOADS_DIR, product.sku);
  if (!existsSync(targetSkuDir)) {
    try {
      const catEntries = await readdir(DOWNLOADS_DIR, { withFileTypes: true });
      for (const cat of catEntries) {
        if (cat.isDirectory()) {
          const cand = join(DOWNLOADS_DIR, cat.name, product.sku);
          if (existsSync(cand)) {
            targetSkuDir = cand;
            break;
          }
        }
      }
    } catch {}
  }

  if (existsSync(targetSkuDir)) {
    const entries = await readdir(targetSkuDir, { withFileTypes: true });
    const directFiles = entries
      .filter((e) => e.isFile() && e.name.toLowerCase().endsWith(".jpg"))
      .sort((a, b) => a.name.localeCompare(b.name))
      .slice(0, maxImages);

    for (const file of directFiles) {
      const dataUri = await imageToDataUri(join(targetSkuDir, file.name));
      if (dataUri) images.push(dataUri);
    }

    if (images.length === 0) {
      const subdirs = entries.filter((e) => e.isDirectory());
      for (const sub of subdirs) {
        try {
          const subFiles = (await readdir(join(targetSkuDir, sub.name)))
            .filter((f) => f.toLowerCase().endsWith(".jpg"))
            .sort();
          if (subFiles.length > 0) {
            const dataUri = await imageToDataUri(join(targetSkuDir, sub.name, subFiles[0]));
            if (dataUri && !images.includes(dataUri)) images.push(dataUri);
          }
        } catch {}
        if (images.length >= maxImages) break;
      }
    }
  }

  return images;
}

/**
 * Gera o HTML do relatório.
 */
export async function generateReport(
  produtosDir = PRODUTOS_DIR,
  downloadsDir = DOWNLOADS_DIR,
  csvPath = DEFAULT_CSV
) {
  console.log("Carregando dados e catálogo de preços da Shopify...");

  const products = await loadProducts();
  const csvData = await loadCsvData(csvPath);
  const priceCache = await fetchAndCacheShopifyPrices();
  const sankhyaMap = await loadSankhyaMap();

  if (products.length === 0) {
    console.log("Nenhum produto encontrado em ./produtos/");
    return;
  }

  console.log(`${products.length} produtos encontrados. Gerando relatório...`);

  // Carrega imagens para cada produto (limite de 3 por produto para não explodir o HTML)
  const productCards = [];
  for (let i = 0; i < products.length; i++) {
    const p = products[i];
    const images = await loadProductImages(p);
    const csvRow = csvData[p.sku] || {};

    let codSankhya = p.cod_sankhya || csvRow.cod_sankhya || sankhyaMap[p.sku] || "";
    if (Array.isArray(p.variacoes)) {
      p.variacoes.forEach((v) => {
        if (!v.cod_sankhya) {
          v.cod_sankhya = (csvData[v.sku] && csvData[v.sku].cod_sankhya) || sankhyaMap[v.sku] || "";
        }
      });
      if (!codSankhya) {
        const vCodes = p.variacoes.map((v) => v.cod_sankhya).filter(Boolean);
        if (vCodes.length > 0) codSankhya = vCodes.join(", ");
      }
    }

    let preco = p.preco;
    if (!preco) {
      const priceInfo = getProductPrices(priceCache, p.sku);
      if (priceInfo) {
        preco = {
          preco_sem_promocao: priceInfo.preco_sem_promocao ?? null,
          preco_com_promocao: priceInfo.preco_com_promocao ?? null,
          preco_atual: priceInfo.preco_atual ?? null,
          em_promocao: Boolean(priceInfo.em_promocao),
          desconto_percentual: priceInfo.desconto_percentual || 0,
        };
      }
    }

    const isPublished = Boolean(p.is_published) || p.status === 'publicado' || p.status === 'concluido' || Boolean(p.shopee_product_id) ||
      csvRow.status === 'publicado' || csvRow.status === 'concluido' || csvRow.cor === '#83E28E' || csvRow.cor === '#47D359' ||
      (Array.isArray(p.variacoes) && p.variacoes.some(v => v.is_published || csvData[v.sku]?.status === 'publicado' || csvData[v.sku]?.status === 'concluido' || csvData[v.sku]?.cor === '#83E28E' || csvData[v.sku]?.cor === '#47D359'));

    productCards.push({
      ...p,
      is_published: isPublished,
      cod_sankhya: codSankhya,
      preco,
      _images: images,
      _tituloOriginal: csvRow.titulo_bruto || "N/A"
    });

    if ((i + 1) % 10 === 0) {
      console.log(`  Processando imagens: ${i + 1}/${products.length}...`);
    }
  }

  const html = buildHtml(productCards);
  let reportWritten = false;
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      await writeFile(OUTPUT_HTML, html, "utf-8");
      reportWritten = true;
      break;
    } catch (_) {
      await new Promise(r => setTimeout(r, 200 * (attempt + 1)));
    }
  }
  if (!reportWritten) {
    try {
      const tmpPath = `${OUTPUT_HTML}.${Date.now()}.tmp`;
      await writeFile(tmpPath, html, "utf-8");
      const { rename } = await import("node:fs/promises");
      await rename(tmpPath, OUTPUT_HTML);
    } catch (_) {}
  }
  console.log(`Relatório salvo em: ${OUTPUT_HTML}`);

  // Sincroniza também com a raiz do projeto (para onde os painéis HTML apontam /relatorio.html)
  const rootReportPath = resolve(__dirname, "../relatorio.html");
  try {
    await writeFile(rootReportPath, html, "utf-8");
    console.log(`Relatório raiz sincronizado em: ${rootReportPath}`);
  } catch (err) {
    console.warn(`Aviso: Falha ao sincronizar relatório na raiz: ${err.message}`);
  }

  return OUTPUT_HTML;
}

/**
 * Constrói o HTML completo do relatório.
 */
function buildHtml(products) {
  // Garante que cada produto possui auditoria de SEO calculada
  products.forEach((p) => {
    if (typeof p.seo_score !== "number" || !Array.isArray(p.seo_checklist)) {
      const audit = calculateSeoAudit(p);
      p.seo_score = audit.score;
      p.seo_checklist = audit.checklist;
    }
  });

  const totalProducts = products.length;
  const totalPublished = products.filter((p) => p.is_published).length;
  const totalPending = totalProducts - totalPublished;
  const totalPromo = products.filter((p) => p.preco && p.preco.em_promocao).length;
  const avgSeo =
    totalProducts > 0
      ? Math.round(products.reduce((acc, p) => acc + (p.seo_score || 0), 0) / totalProducts)
      : 0;
  const now = new Date().toLocaleString("pt-BR");

  const cardsHtml = products
    .map((p, idx) => buildProductCard(p, idx))
    .join("\n");

  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Relatório de Validação — Agente 2 | BRK</title>
  <link rel="icon" type="image/svg+xml" href="/favicon.svg">
  <link rel="alternate icon" type="image/png" href="/favicon.png">
  <link rel="shortcut icon" href="/favicon.ico">
  <style>
    :root {
      --brand: #EE4D2D;
      --brand-hover: #D73211;
      --brand-soft: #FFF3F0;
      --bg-page: #F5F5F5;
      --bg-primary: #F5F5F5;
      --bg-card: #FFFFFF;
      --bg-card-hover: #FAFAFA;
      --bg-section: #FAFAFA;
      --text-primary: #222222;
      --text-secondary: #757575;
      --text-disabled: #BBBBBB;
      --text-muted: #757575;
      --success: #26AA99;
      --success-soft: #E8F7F4;
      --warning: #FF9F00;
      --warning-soft: #FFF6E5;
      --error: #D0011B;
      --error-soft: #FFEFEF;
      --info: #2673DD;
      --info-soft: #EDF4FF;
      --accent-blue: #2673DD;
      --accent-green: #26AA99;
      --accent-red: #D0011B;
      --accent-amber: #FF9F00;
      --accent-purple: #757575;
      --border: #EAEAEA;
      --border-light: #E0E0E0;
      --shadow: 0 1px 2px rgba(0, 0, 0, 0.04);
      --radius: 4px;
      --radius-sm: 2px;
      --transition: all 0.15s ease;
    }

    * { margin: 0; padding: 0; box-sizing: border-box; }

    body {
      font-family: 'Roboto', 'Helvetica Neue', Arial, 'Segoe UI', system-ui, -apple-system, sans-serif;
      background: var(--bg-page);
      color: var(--text-primary);
      line-height: 1.5;
      min-height: 100vh;
      font-size: 14px;
      -webkit-font-smoothing: antialiased;
    }

    /* ── Header (Shopee Seller Center Top Bar) ────────── */
    .header {
      background: var(--bg-card);
      border-top: 3px solid var(--brand);
      border-bottom: 1px solid var(--border);
      padding: 12px 24px;
      position: sticky;
      top: 0;
      z-index: 100;
      box-shadow: 0 1px 4px rgba(0, 0, 0, 0.04);
    }

    .header-content {
      max-width: 1400px;
      margin: 0 auto;
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 16px;
      flex-wrap: wrap;
    }

    .header-left {
      display: flex;
      align-items: baseline;
      gap: 12px;
      flex-wrap: wrap;
    }

    .header h1 {
      font-size: 18px;
      font-weight: 600;
      color: var(--text-primary);
      letter-spacing: -0.01em;
    }

    .header-meta {
      color: var(--text-secondary);
      font-size: 13px;
      display: flex;
      align-items: center;
      gap: 8px;
    }

    .header-meta-count {
      background: var(--brand-soft);
      color: var(--brand);
      font-weight: 600;
      padding: 2px 8px;
      border-radius: var(--radius-sm);
      font-size: 12px;
    }

    .header-actions {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }

    .header-nav-link {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 6px 12px;
      background: var(--bg-card);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      color: var(--text-secondary);
      text-decoration: none;
      font-weight: 500;
      font-size: 13px;
      transition: var(--transition);
    }

    .header-nav-link:hover {
      border-color: #CCCCCC;
      color: var(--text-primary);
      background: var(--bg-section);
    }

    /* ── Stats Strip (Seller Center KPI Cards) ────────── */
    .stats-section {
      max-width: 1400px;
      margin: 16px auto 12px;
      padding: 0 24px;
    }

    .stats-bar {
      display: grid;
      grid-template-columns: repeat(6, 1fr);
      gap: 12px;
    }

    .stat {
      background: var(--bg-card);
      border: 1px solid var(--border);
      border-top: 2px solid var(--border-light);
      border-radius: var(--radius);
      padding: 12px 16px;
      display: flex;
      flex-direction: column;
      gap: 4px;
      box-shadow: var(--shadow);
    }

    .stat-label {
      font-size: 12px;
      color: var(--text-secondary);
      font-weight: 400;
    }

    .stat-number {
      font-weight: 600;
      font-size: 20px;
      line-height: 1.2;
      color: var(--text-primary);
    }

    .stat--total { border-top-color: var(--brand); }
    .stat--total .stat-number { color: var(--text-primary); }
    .stat--published { border-top-color: var(--success); }
    .stat--published .stat-number { color: var(--success); }
    .stat--pending { border-top-color: var(--warning); }
    .stat--pending .stat-number { color: var(--warning); }
    .stat--promo { border-top-color: var(--brand); }
    .stat--promo .stat-number { color: var(--brand); }
    .stat--edited { border-top-color: var(--info); }
    .stat--edited .stat-number { color: var(--info); }
    .stat--seo { border-top-color: #CCCCCC; }
    .stat--seo .stat-number { color: var(--text-primary); }

    /* ── Toolbar / Filter Tabs & Search ───────────────── */
    .toolbar-wrap {
      max-width: 1400px;
      margin: 0 auto 12px;
      padding: 0 24px;
    }

    .toolbar {
      background: var(--bg-card);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      padding: 10px 16px;
      display: flex;
      gap: 10px;
      align-items: center;
      flex-wrap: wrap;
      box-shadow: var(--shadow);
    }

    .search-wrap {
      position: relative;
      flex: 1;
      min-width: 240px;
      max-width: 380px;
    }

    .search-icon {
      position: absolute;
      left: 10px;
      top: 50%;
      transform: translateY(-50%);
      width: 15px;
      height: 15px;
      color: var(--text-secondary);
      pointer-events: none;
    }

    .search-box {
      width: 100%;
      background: var(--bg-card);
      border: 1px solid var(--border-light);
      border-radius: var(--radius);
      padding: 7px 12px 7px 32px;
      color: var(--text-primary);
      font-size: 13px;
      outline: none;
      transition: var(--transition);
    }

    .search-box:focus {
      border-color: var(--brand);
    }

    .search-box::placeholder { color: var(--text-disabled); }

    .filter-tabs {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
    }

    .filter-btn {
      background: var(--bg-card);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      padding: 6px 14px;
      color: #555555;
      font-size: 13px;
      font-weight: 500;
      cursor: pointer;
      transition: var(--transition);
      line-height: 1.4;
    }

    .filter-btn:hover {
      border-color: var(--brand);
      color: var(--brand);
    }

    .filter-btn.active {
      background: var(--brand-soft);
      border-color: var(--brand);
      color: var(--brand);
      font-weight: 600;
    }

    .filter-btn[data-filter="expand"] {
      margin-left: auto;
      background: var(--bg-section);
      color: var(--text-secondary);
      border-color: var(--border-light);
    }

    .filter-btn[data-filter="expand"]:hover {
      color: var(--text-primary);
      border-color: #BBBBBB;
      background: #EFEFEF;
    }

    /* ── Product Cards List ───────────────────────────── */
    .cards-container {
      max-width: 1400px;
      margin: 0 auto;
      padding: 0 24px 48px;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }

    .product-card {
      background: var(--bg-card);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      overflow: hidden;
      transition: border-color 0.15s ease;
      box-shadow: var(--shadow);
      content-visibility: auto;
      contain-intrinsic-size: 0 76px;
    }

    .product-card:hover {
      border-color: #D5D5D5;
    }

    .product-card.open {
      content-visibility: visible;
      border-color: #CCCCCC;
    }

    .product-card.approved { border-left: 3px solid var(--success); }
    .product-card.rejected { border-left: 3px solid var(--error); opacity: 0.72; }
    .product-card.published { border-left: 3px solid var(--success); }
    .product-card.edited { border-left: 3px solid var(--brand); }

    /* ── Card Header (Collapsed Seller Center Row) ────── */
    .card-header {
      padding: 10px 16px;
      display: flex;
      justify-content: space-between;
      align-items: center;
      cursor: pointer;
      user-select: none;
      gap: 14px;
      min-height: 76px;
      background: var(--bg-card);
    }

    .card-header:hover {
      background: var(--bg-card-hover);
    }

    .card-header-main {
      display: flex;
      align-items: center;
      min-width: 0;
      flex: 1;
      gap: 12px;
    }

    .card-thumb-wrap {
      width: 56px;
      height: 56px;
      border-radius: var(--radius);
      border: 1px solid var(--border);
      background: #FFFFFF;
      flex-shrink: 0;
      display: flex;
      align-items: center;
      justify-content: center;
      overflow: hidden;
    }

    .card-thumb {
      width: 100%;
      height: 100%;
      object-fit: contain;
      background: #FFFFFF;
      display: block;
    }

    .card-thumb-placeholder {
      color: var(--text-disabled);
      font-size: 11px;
      text-align: center;
      line-height: 1.1;
    }

    .card-id-col {
      display: flex;
      flex-direction: column;
      gap: 2px;
      min-width: 168px;
      max-width: 200px;
      flex-shrink: 0;
    }

    .card-sku {
      font-family: 'Roboto Mono', 'Consolas', monospace;
      font-weight: 600;
      font-size: 13px;
      color: var(--text-primary);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .card-submeta {
      font-size: 11px;
      color: var(--text-secondary);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .card-title-col {
      flex: 1;
      min-width: 0;
      display: flex;
      flex-direction: column;
      gap: 3px;
    }

    .card-titulo-preview {
      color: var(--text-primary);
      font-size: 14px;
      font-weight: 500;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .card-title-sub {
      display: flex;
      align-items: center;
      gap: 8px;
      font-size: 12px;
      color: var(--text-secondary);
    }

    .card-meta-right {
      display: flex;
      align-items: center;
      gap: 10px;
      flex-shrink: 0;
    }

    .card-actions {
      display: flex;
      gap: 6px;
      align-items: center;
      flex-shrink: 0;
    }

    .card-chevron {
      color: var(--text-secondary);
      width: 20px;
      height: 20px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      transition: transform 0.2s ease;
      flex-shrink: 0;
      margin-left: 2px;
    }

    .product-card.open .card-chevron {
      transform: rotate(180deg);
      color: var(--brand);
    }

    /* ── Action Buttons ───────────────────────────────── */
    .btn-approve, .btn-reject {
      border: 1px solid var(--border-light);
      background: var(--bg-card);
      color: var(--text-secondary);
      border-radius: var(--radius);
      padding: 5px 10px;
      font-size: 12px;
      font-weight: 500;
      cursor: pointer;
      transition: var(--transition);
    }

    .btn-approve:hover, .btn-approve.active {
      background: var(--success-soft);
      border-color: var(--success);
      color: var(--success);
      font-weight: 600;
    }

    .btn-reject:hover, .btn-reject.active {
      background: var(--error-soft);
      border-color: var(--error);
      color: var(--error);
      font-weight: 600;
    }

    .btn-status-toggle {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 5px 10px;
      border-radius: var(--radius);
      font-size: 12px;
      font-weight: 500;
      cursor: pointer;
      transition: var(--transition);
      border: 1px solid var(--border-light);
      background: var(--bg-card);
      color: var(--text-secondary);
    }

    .btn-status-toggle.is-published {
      background: var(--success-soft);
      border-color: #BCE8E2;
      color: var(--success);
    }

    .btn-status-toggle.is-published:hover {
      border-color: var(--success);
    }

    .btn-status-toggle.is-pending {
      background: var(--warning-soft);
      border-color: #FFE2B3;
      color: var(--warning);
    }

    .btn-status-toggle.is-pending:hover {
      border-color: var(--warning);
    }

    .btn-save-card {
      background: var(--brand);
      border: 1px solid var(--brand);
      color: #FFFFFF;
      border-radius: var(--radius);
      padding: 5px 10px;
      font-size: 12px;
      font-weight: 500;
      cursor: pointer;
      transition: var(--transition);
      display: none;
    }

    .btn-save-card.visible { display: inline-flex; align-items: center; gap: 4px; }
    .btn-save-card:hover { background: var(--brand-hover); border-color: var(--brand-hover); }
    .btn-save-card.saved {
      background: var(--success-soft);
      border-color: var(--success);
      color: var(--success);
    }

    .btn-download-card {
      background: var(--bg-card);
      border: 1px solid var(--border-light);
      color: var(--text-secondary);
      border-radius: var(--radius);
      padding: 5px 9px;
      font-size: 12px;
      font-weight: 500;
      cursor: pointer;
      transition: var(--transition);
    }

    .btn-download-card:hover {
      border-color: var(--brand);
      color: var(--brand);
      background: var(--brand-soft);
    }

    .btn-export-all {
      background: var(--bg-card);
      border: 1px solid var(--brand);
      border-radius: var(--radius);
      padding: 6px 14px;
      color: var(--brand);
      font-size: 13px;
      font-weight: 500;
      cursor: pointer;
      transition: var(--transition);
    }

    .btn-export-all:hover {
      background: var(--brand-soft);
    }

    .btn-export-batch {
      background: var(--brand);
      border: 1px solid var(--brand);
      border-radius: var(--radius);
      padding: 6px 14px;
      color: #FFFFFF;
      font-size: 13px;
      font-weight: 500;
      cursor: pointer;
      transition: var(--transition);
    }

    .btn-export-batch:hover {
      background: var(--brand-hover);
      border-color: var(--brand-hover);
    }

    /* ── Card Body (Expanded 2-Column Layout) ─────────── */
    .card-body {
      display: none;
      padding: 20px;
      border-top: 1px solid var(--border);
      background: var(--bg-card);
    }

    .card-body.open {
      display: grid;
      grid-template-columns: 280px 1fr;
      gap: 20px;
      align-items: start;
    }

    /* ── Image Gallery ────────────────────────────────── */
    .gallery {
      display: flex;
      flex-direction: column;
      gap: 10px;
    }

    .gallery-main {
      width: 100%;
      aspect-ratio: 1;
      background: #FFFFFF;
      border-radius: var(--radius);
      overflow: hidden;
      display: flex;
      align-items: center;
      justify-content: center;
      border: 1px solid var(--border);
    }

    .gallery-main img {
      width: 100%;
      height: 100%;
      object-fit: contain;
    }

    .gallery-thumbs {
      display: flex;
      gap: 6px;
      overflow-x: auto;
      padding-bottom: 2px;
    }

    .gallery-thumbs img {
      width: 52px;
      height: 52px;
      object-fit: cover;
      border-radius: var(--radius);
      border: 1px solid var(--border);
      cursor: pointer;
      opacity: 0.75;
      transition: var(--transition);
      background: #FFFFFF;
    }

    .gallery-thumbs img:hover,
    .gallery-thumbs img.active {
      opacity: 1;
      border: 2px solid var(--brand);
    }

    /* ── Product Details Sections ─────────────────────── */
    .details {
      display: flex;
      flex-direction: column;
      gap: 12px;
      min-width: 0;
    }

    .detail-section {
      background: var(--bg-section);
      border-radius: var(--radius);
      padding: 14px 16px;
      border: 1px solid var(--border);
    }

    .detail-label {
      font-size: 12px;
      text-transform: uppercase;
      letter-spacing: 0.03em;
      color: var(--text-secondary);
      margin-bottom: 6px;
      font-weight: 600;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }

    .detail-value {
      color: var(--text-primary);
      font-size: 14px;
      word-break: break-word;
    }

    .detail-value.title-seo {
      font-size: 15px;
      font-weight: 600;
      color: var(--text-primary);
      background: #FFFFFF;
      border: 1px solid var(--border-light);
      padding: 8px 12px;
      border-radius: var(--radius);
    }

    .detail-value.title-original {
      color: var(--text-secondary);
      font-size: 12px;
      margin-top: 6px;
    }

    .char-counter {
      font-size: 12px;
      color: var(--text-secondary);
      margin-top: 4px;
    }

    .char-counter.over-limit {
      color: var(--error);
      font-weight: 600;
    }

    /* ── Badges (Discreet Seller Center Tags) ─────────── */
    .badge {
      display: inline-flex;
      align-items: center;
      padding: 2px 8px;
      border-radius: var(--radius-sm);
      font-size: 12px;
      font-weight: 500;
      line-height: 1.4;
      white-space: nowrap;
    }

    .badge--published,
    .badge--green {
      background: var(--success-soft);
      color: var(--success);
    }

    .badge--pending,
    .badge--amber {
      background: var(--warning-soft);
      color: var(--warning);
    }

    .badge--red,
    .badge--promo {
      background: var(--error-soft);
      color: var(--error);
      font-weight: 600;
    }

    .badge--blue {
      background: var(--info-soft);
      color: var(--info);
    }

    .badge--neutral,
    .badge--purple,
    .badge--llama {
      background: #F0F0F0;
      color: var(--text-secondary);
    }

    /* ── Alternative Titles (A/B Testing) ─────────────── */
    .alt-titles {
      display: flex;
      flex-direction: column;
      gap: 6px;
      margin-top: 4px;
    }

    .alt-title-item {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 12px;
      background: #FFFFFF;
      border: 1px solid var(--border);
      border-radius: var(--radius);
      padding: 8px 12px;
      font-size: 13px;
      color: var(--text-primary);
    }

    .alt-title-item:hover {
      border-color: #CCCCCC;
    }

    .alt-title-text {
      flex: 1;
      font-weight: 400;
    }

    .btn-use-alt {
      background: #FFFFFF;
      border: 1px solid var(--brand);
      color: var(--brand);
      border-radius: var(--radius);
      padding: 4px 10px;
      font-size: 12px;
      font-weight: 500;
      cursor: pointer;
      white-space: nowrap;
      transition: var(--transition);
    }

    .btn-use-alt:hover {
      background: var(--brand-soft);
    }

    /* ── Price Badges & Section ───────────────────────── */
    .card-price-badge {
      display: inline-flex;
      align-items: baseline;
      gap: 6px;
      padding: 2px 0;
      font-size: 13px;
      flex-shrink: 0;
    }

    .card-price-badge .price-old {
      text-decoration: line-through;
      color: #999999;
      font-size: 12px;
    }

    .card-price-badge .price-current {
      color: var(--brand);
      font-weight: 600;
      font-size: 14px;
    }

    .card-price-badge .price-regular {
      color: var(--text-primary);
      font-weight: 600;
      font-size: 14px;
    }

    .price-section-box {
      background: var(--bg-section);
      border: 1px solid var(--border);
    }

    .price-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(160px, 1fr));
      gap: 10px;
      margin-top: 4px;
    }

    .price-box {
      background: #FFFFFF;
      border: 1px solid var(--border);
      border-radius: var(--radius);
      padding: 10px 12px;
    }

    .price-box-label {
      font-size: 11px;
      text-transform: uppercase;
      color: var(--text-secondary);
      margin-bottom: 4px;
      display: block;
    }

    .price-val {
      font-size: 15px;
      font-weight: 600;
      color: var(--text-primary);
    }

    .price-val.promo-highlight {
      color: var(--brand);
    }

    /* ── SEO Audit Checklist (Compact Inline Strip) ───── */
    .seo-checklist {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
      gap: 8px;
      margin-top: 6px;
    }

    .seo-check-item {
      display: flex;
      align-items: flex-start;
      gap: 8px;
      padding: 8px 10px;
      border-radius: var(--radius);
      background: #FFFFFF;
      border: 1px solid var(--border);
      font-size: 12px;
    }

    .seo-check-item.passed {
      border-left: 3px solid var(--success);
    }

    .seo-check-item.failed {
      border-left: 3px solid var(--warning);
    }

    .seo-check-icon {
      font-size: 13px;
      line-height: 1.2;
      flex-shrink: 0;
      font-weight: 700;
    }

    .seo-check-item.passed .seo-check-icon { color: var(--success); }
    .seo-check-item.failed .seo-check-icon { color: var(--warning); }

    .seo-check-content {
      display: flex;
      flex-direction: column;
      gap: 2px;
    }

    .seo-check-title {
      font-weight: 600;
      color: var(--text-primary);
    }

    .seo-check-desc {
      color: var(--text-secondary);
      font-size: 11px;
    }

    /* ── Attributes Grid ──────────────────────────────── */
    .attrs-grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
      gap: 8px;
    }

    .attr-item {
      display: flex;
      flex-direction: column;
      gap: 2px;
      font-size: 13px;
      padding: 6px 10px;
      background: #FFFFFF;
      border: 1px solid var(--border);
      border-radius: var(--radius);
    }

    .attr-key { color: var(--text-secondary); font-size: 11px; }
    .attr-val { color: var(--text-primary); font-weight: 500; }

    /* ── Editable Fields ──────────────────────────────── */
    .editable {
      cursor: text;
      border-radius: var(--radius-sm);
      padding: 3px 6px;
      margin: -3px -6px;
      border: 1px solid transparent;
      transition: var(--transition);
      outline: none;
    }

    .editable:hover {
      border-color: #CCCCCC;
      background: #FFFFFF;
    }

    .editable:focus {
      border-color: var(--brand);
      background: #FFFFFF;
      box-shadow: 0 0 0 2px rgba(238, 77, 45, 0.12);
    }

    .editable.modified {
      border-color: var(--brand);
      background: var(--brand-soft);
    }

    .edit-hint {
      font-size: 11px;
      color: var(--text-disabled);
      font-weight: 400;
      text-transform: none;
      letter-spacing: 0;
    }

    /* ── Editable Keyword Tags ────────────────────────── */
    .editable-tags {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      align-items: center;
    }

    .editable-tag {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      background: #FFFFFF;
      border: 1px solid var(--border-light);
      border-radius: var(--radius-sm);
      padding: 2px 8px;
    }

    .editable-tag .badge {
      background: transparent;
      color: var(--text-primary);
      padding: 0;
      font-weight: 400;
    }

    .editable-tag .remove-tag {
      cursor: pointer;
      color: var(--text-secondary);
      font-size: 12px;
      line-height: 1;
      padding-left: 2px;
    }

    .editable-tag .remove-tag:hover { color: var(--error); }

    .add-tag-btn {
      background: #FFFFFF;
      border: 1px dashed var(--brand);
      border-radius: var(--radius-sm);
      color: var(--brand);
      font-size: 12px;
      font-weight: 500;
      padding: 3px 10px;
      cursor: pointer;
      transition: var(--transition);
    }

    .add-tag-btn:hover {
      background: var(--brand-soft);
    }

    .desc-box {
      background: #FFFFFF;
      border: 1px solid var(--border);
      border-radius: var(--radius);
      padding: 10px 12px;
      max-height: 260px;
      overflow-y: auto;
      font-size: 13px;
      line-height: 1.6;
      white-space: pre-wrap;
    }

    /* ── Responsive ───────────────────────────────────── */
    @media (max-width: 1024px) {
      .stats-bar {
        grid-template-columns: repeat(3, 1fr);
      }
    }

    @media (max-width: 768px) {
      .card-body.open {
        grid-template-columns: 1fr;
      }
      .stats-bar {
        grid-template-columns: repeat(2, 1fr);
      }
      .stats-section, .toolbar-wrap, .cards-container { padding-left: 12px; padding-right: 12px; }
      .header { padding: 12px; }
    }
  </style>
</head>
<body>
  <div class="header">
    <div class="header-content">
      <div class="header-left">
        <h1>Relatório de Validação</h1>
        <div class="header-meta">
          <span>Agente 2 · BRK</span>
          <span>·</span>
          <span class="header-meta-count">${totalProducts} anúncios</span>
          <span>·</span>
          <span>Atualizado em ${now}</span>
        </div>
      </div>
      <div class="header-actions">
        <a href="/painel.html" target="_blank" class="header-nav-link">Painel Principal</a>
        <a href="/roadmap.html" target="_blank" class="header-nav-link">Roadmap</a>
        <button class="btn-export-all" onclick="exportAllJsons()" title="Baixa cada JSON individualmente">Exportar JSONs</button>
        <button class="btn-export-batch" onclick="exportBatchJson()" title="Baixa um único arquivo consolidado com todos os produtos">Exportar lote</button>
      </div>
    </div>
  </div>

  <div class="stats-section">
    <div class="stats-bar">
      <div class="stat stat--total">
        <span class="stat-label">Total de anúncios</span>
        <span class="stat-number" id="stat-total">${totalProducts}</span>
      </div>
      <div class="stat stat--published">
        <span class="stat-label">Publicados</span>
        <span class="stat-number" id="stat-published">${totalPublished}</span>
      </div>
      <div class="stat stat--pending">
        <span class="stat-label">À publicar</span>
        <span class="stat-number" id="stat-pending">${totalPending}</span>
      </div>
      <div class="stat stat--promo">
        <span class="stat-label">Promoções</span>
        <span class="stat-number" id="stat-promo">${totalPromo}</span>
      </div>
      <div class="stat stat--edited">
        <span class="stat-label">Editados</span>
        <span class="stat-number" id="stat-edited">0</span>
      </div>
      <div class="stat stat--seo">
        <span class="stat-label">Média SEO</span>
        <span class="stat-number" id="stat-avg-seo">${avgSeo}/100</span>
      </div>
    </div>
  </div>

  <div class="toolbar-wrap">
    <div class="toolbar">
      <div class="filter-tabs">
        <button class="filter-btn active" data-filter="all" onclick="setFilter('all')">Todos (${totalProducts})</button>
        <button class="filter-btn" data-filter="published" onclick="setFilter('published')">Publicados (${totalPublished})</button>
        <button class="filter-btn" data-filter="pending" onclick="setFilter('pending')">À publicar (${totalPending})</button>
        <button class="filter-btn" data-filter="promo" onclick="setFilter('promo')">Promoções (${totalPromo})</button>
        <button class="filter-btn" data-filter="edited" onclick="setFilter('edited')">Editados (0)</button>
      </div>
      <div class="search-wrap">
        <svg class="search-icon" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8">
          <circle cx="9" cy="9" r="6"></circle>
          <path d="M13.5 13.5L17 17" stroke-linecap="round"></path>
        </svg>
        <input type="text" class="search-box" id="searchBox"
               placeholder="Buscar por SKU, código Sankhya, título ou marca...">
      </div>
      <button class="filter-btn" data-filter="expand" onclick="toggleAll()">Expandir todos</button>
    </div>
  </div>

  <div class="cards-container" id="cardsContainer">
    ${cardsHtml}
  </div>

  <script>
    // Hidrata imagem principal e primeira thumb a partir da miniatura do header (evita duplicar base64 no HTML)
    document.querySelectorAll('.product-card').forEach((card, idx) => {
      const cardThumb = document.getElementById('card-thumb-' + idx);
      if (!cardThumb) return;
      const src = cardThumb.getAttribute('src');
      if (!src) return;
      const mainImg = document.getElementById('main-img-' + idx);
      if (mainImg && !mainImg.getAttribute('src')) mainImg.src = src;
      const thumb0 = document.getElementById('thumb-' + idx + '-0');
      if (thumb0 && !thumb0.getAttribute('src')) thumb0.src = src;
    });

    // Estado persistido no localStorage
    const STATE_KEY = 'agente2_validation_state';

    function loadState() {
      try {
        return JSON.parse(localStorage.getItem(STATE_KEY) || '{}');
      } catch { return {}; }
    }

    function saveState(state) {
      localStorage.setItem(STATE_KEY, JSON.stringify(state));
    }

    // Inicializa estado
    const state = loadState();
    document.querySelectorAll('.product-card').forEach(card => {
      const sku = card.dataset.sku;
      if (state[sku] === 'approved') {
        card.classList.add('approved');
        const appBtn = card.querySelector('.btn-approve');
        if (appBtn) appBtn.classList.add('active');
      } else if (state[sku] === 'rejected') {
        card.classList.add('rejected');
        const rejBtn = card.querySelector('.btn-reject');
        if (rejBtn) rejBtn.classList.add('active');
      }
    });

    // Toggle card body
    function toggleCard(idx) {
      const body = document.getElementById('body-' + idx);
      if (!body) return;
      const card = body.closest('.product-card');
      body.classList.toggle('open');
      if (card) card.classList.toggle('open');
    }

    // ── Edits tracking ──────────────────────────────────
    const EDITS_KEY = 'agente2_edits';
    const edits = loadEdits();

    function loadEdits() {
      try { return JSON.parse(localStorage.getItem(EDITS_KEY) || '{}'); }
      catch { return {}; }
    }

    function saveEdits() {
      localStorage.setItem(EDITS_KEY, JSON.stringify(edits));
    }

    // Called when any editable field changes
    function onFieldEdit(sku, field, element) {
      if (!edits[sku]) edits[sku] = {};
      const card = document.querySelector('[data-sku="' + sku + '"]');

      if (field === 'palavras_chave') {
        if (card) {
          const kwEls = card.querySelectorAll('[data-keyword]');
          edits[sku]['palavras_chave'] = Array.from(kwEls).map(el => el.innerText.trim()).filter(Boolean);
        }
      } else {
        const val = element.innerText.trim();
        edits[sku][field] = val;
        element.classList.add('modified');
      }
      saveEdits();

      // Show save button
      if (card) {
        card.classList.add('edited');
        const saveBtn = card.querySelector('.btn-save-card');
        if (saveBtn) { saveBtn.classList.add('visible'); saveBtn.classList.remove('saved'); saveBtn.textContent = 'Salvar'; }
      }

      // Update char counter for title
      if (field === 'titulo_shopee') {
        const val = element.innerText.trim();
        const counter = document.getElementById('charcount-' + sku);
        if (counter) {
          const len = val.length;
          counter.textContent = len + '/120 caracteres';
          counter.classList.toggle('over-limit', len > 120);
        }
        // Update header preview
        if (card) {
          const preview = card.querySelector('.card-titulo-preview');
          if (preview) preview.textContent = val;
        }
      }
      updateStats();
    }

    // Called when promotional or regular price is edited
    function onPriceEdit(sku, field, element) {
      if (!edits[sku]) edits[sku] = {};
      const card = document.querySelector('[data-sku="' + sku + '"]');
      const val = element.innerText.trim();
      edits[sku][field] = val;
      element.classList.add('modified');
      saveEdits();

      if (card) {
        card.classList.add('edited');
        const saveBtn = card.querySelector('.btn-save-card');
        if (saveBtn) { saveBtn.classList.add('visible'); saveBtn.classList.remove('saved'); saveBtn.textContent = 'Salvar'; }

        const semPromoEl = card.querySelector('[data-field="preco_sem_promocao"]');
        const comPromoEl = card.querySelector('[data-field="preco_com_promocao"]');
        const parsePrice = (el) => {
          if (!el) return null;
          const num = parseFloat(el.innerText.replace(/[^\d.,]/g, '').replace(',', '.'));
          return isNaN(num) ? null : num;
        };
        const semPromo = parsePrice(semPromoEl);
        const comPromo = parsePrice(comPromoEl);
        const isPromo = semPromo !== null && comPromo !== null && semPromo > comPromo;
        const discount = isPromo ? Math.round(((semPromo - comPromo) / semPromo) * 100) : 0;

        card.dataset.promo = isPromo ? 'true' : 'false';

        const statusEl = document.getElementById('promo-status-' + sku);
        if (statusEl) {
          statusEl.innerHTML = isPromo
            ? '<span class="badge badge--promo">Em promoção</span>'
            : '<span class="badge badge--neutral">Preço regular</span>';
        }
        const discEl = document.getElementById('promo-discount-' + sku);
        if (discEl) {
          discEl.style.color = isPromo ? 'var(--error)' : 'var(--text-secondary)';
          discEl.textContent = isPromo ? '-' + discount + '% (R$ ' + (semPromo - comPromo).toFixed(2).replace('.', ',') + ')' : 'Sem desconto';
        }

        const headerBadge = card.querySelector('.card-price-badge');
        if (headerBadge && semPromo !== null) {
          if (isPromo && comPromo !== null) {
            headerBadge.innerHTML = '<span class="price-old">R$ ' + semPromo.toFixed(2).replace('.', ',') + '</span> <span class="price-current">R$ ' + comPromo.toFixed(2).replace('.', ',') + '</span> <span class="badge badge--promo">-' + discount + '%</span>';
          } else {
            headerBadge.innerHTML = '<span class="price-regular">R$ ' + semPromo.toFixed(2).replace('.', ',') + '</span>';
          }
        }
      }
      updateStats();
    }

    // Restore saved edits on load
    function restoreEdits() {
      for (const [sku, fields] of Object.entries(edits)) {
        const card = document.querySelector('[data-sku="' + sku + '"]');
        if (!card) continue;
        card.classList.add('edited');

        for (const [field, val] of Object.entries(fields)) {
          if (field.startsWith('attr_')) {
            const attrKey = field.substring(5);
            const el = card.querySelector('[data-attr-key="' + attrKey + '"]');
            if (el) {
              el.innerText = val;
              el.classList.add('modified');
            }
          } else if (field === 'palavras_chave' && Array.isArray(val)) {
            const skuSafe = sku.replace(/[^a-zA-Z0-9]/g, '_');
            const container = card.querySelector('.kw-container-' + skuSafe);
            if (container) {
              const addBtn = container.querySelector('.add-tag-btn');
              container.querySelectorAll('.editable-tag').forEach(t => t.remove());
              val.forEach(k => {
                const span = document.createElement('span');
                span.className = 'editable-tag';
                const badge = document.createElement('span');
                badge.className = 'badge modified';
                badge.setAttribute('data-keyword', '');
                badge.contentEditable = 'true';
                badge.textContent = k;
                badge.oninput = () => onFieldEdit(sku, 'palavras_chave', badge);
                const rm = document.createElement('span');
                rm.className = 'remove-tag';
                rm.textContent = '×';
                rm.onclick = () => { span.remove(); onFieldEdit(sku, 'palavras_chave', null); };
                span.appendChild(badge);
                span.appendChild(rm);
                container.insertBefore(span, addBtn);
              });
            }
          } else {
            const el = card.querySelector('[data-field="' + field + '"]');
            if (el) {
              el.innerText = val;
              el.classList.add('modified');
            }
            if (field === 'titulo_shopee') {
              const preview = card.querySelector('.card-titulo-preview');
              if (preview) preview.textContent = val;
              const counter = document.getElementById('charcount-' + sku);
              if (counter) {
                counter.textContent = val.length + '/120 caracteres';
                counter.classList.toggle('over-limit', val.length > 120);
              }
            }
          }
        }
        const saveBtn = card.querySelector('.btn-save-card');
        if (saveBtn) { saveBtn.classList.add('visible'); saveBtn.textContent = 'Salvo'; saveBtn.classList.add('saved'); }
      }
    }
    restoreEdits();

    // Save card edits confirmation
    function saveCard(sku, event) {
      if (event) event.stopPropagation();
      const btn = event ? event.target : document.querySelector('[data-sku="' + sku + '"] .btn-save-card');
      if (btn) {
        btn.textContent = 'Salvo';
        btn.classList.add('saved');
      }
      saveEdits();
      updateStats();
    }

    // Helper: download blob
    function downloadBlob(content, filename) {
      const blob = new Blob([content], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    }

    // Export single JSON
    function getCardData(sku) {
      const card = document.querySelector('[data-sku="' + sku + '"]');
      if (!card) return null;

      const get = (f) => {
        const el = card.querySelector('[data-field="' + f + '"]');
        return el ? el.innerText.trim() : '';
      };

      // Collect attributes
      const attrEls = card.querySelectorAll('[data-attr-key]');
      const atributos = {};
      attrEls.forEach(el => {
        const key = el.dataset.attrKey;
        atributos[key] = el.innerText.trim();
      });

      // Collect keywords
      const kwEls = card.querySelectorAll('[data-keyword]');
      const palavras_chave = [];
      kwEls.forEach(el => palavras_chave.push(el.innerText.trim()));

      // Collect preco
      const precoRaw = JSON.parse(card.dataset.preco || '{}');
      const semPromoEl = card.querySelector('[data-field="preco_sem_promocao"]');
      const comPromoEl = card.querySelector('[data-field="preco_com_promocao"]');
      const parsePrice = (el, fallback) => {
        if (!el) return fallback;
        const num = parseFloat(el.innerText.replace(/[^\d.,]/g, '').replace(',', '.'));
        return isNaN(num) ? fallback : num;
      };

      const preco_sem_promocao = parsePrice(semPromoEl, precoRaw.preco_sem_promocao ?? null);
      const preco_com_promocao = parsePrice(comPromoEl, precoRaw.preco_com_promocao ?? null);
      const em_promocao = preco_sem_promocao !== null && preco_com_promocao !== null && preco_sem_promocao > preco_com_promocao;
      const desconto_percentual = em_promocao ? Math.round(((preco_sem_promocao - preco_com_promocao) / preco_sem_promocao) * 100) : 0;

      const preco = {
        preco_sem_promocao,
        preco_com_promocao: em_promocao ? preco_com_promocao : null,
        preco_atual: em_promocao ? preco_com_promocao : preco_sem_promocao,
        em_promocao,
        desconto_percentual
      };

      return {
        sku,
        cod_sankhya: card.dataset.codSankhya || '',
        titulo_shopee: get('titulo_shopee'),
        marca: get('marca'),
        modelo: get('modelo'),
        categoria_sugerida: get('categoria_sugerida'),
        preco,
        descricao: get('descricao'),
        atributos,
        variacoes: JSON.parse(card.dataset.variacoes || '[]'),
        titulos_alternativos: JSON.parse(card.dataset.titulosAlternativos || '[]'),
        seo_score: parseInt(card.dataset.seoScore || '0', 10),
        seo_checklist: JSON.parse(card.dataset.seoChecklist || '[]'),
        medidas: JSON.parse(card.dataset.medidas || '{"altura_cm":3,"largura_cm":20,"comprimento_cm":30,"peso_kg":0.25}'),
        palavras_chave,
        imagens: JSON.parse(card.dataset.imagens || '[]')
      };
    }

    // Use alternative title for A/B testing
    function useAltTitle(sku, btn) {
      const item = btn.closest('.alt-title-item');
      const textEl = item ? item.querySelector('.alt-title-text') : null;
      if (!textEl) return;
      const newTitle = textEl.innerText.trim();

      const card = document.querySelector('[data-sku="' + sku + '"]');
      if (!card) return;

      const titleField = card.querySelector('[data-field="titulo_shopee"]');
      if (titleField) {
        titleField.innerText = newTitle;
        onFieldEdit(sku, 'titulo_shopee', titleField);
      }

      btn.textContent = 'Aplicado';
      btn.style.background = 'var(--success-soft)';
      btn.style.borderColor = 'var(--success)';
      btn.style.color = 'var(--success)';
      setTimeout(() => {
        btn.textContent = 'Usar este';
        btn.style.background = '';
        btn.style.borderColor = '';
        btn.style.color = '';
      }, 2000);
    }

    // Download single JSON for a specific card
    function exportSingleJson(sku, event) {
      if (event) event.stopPropagation();
      const data = getCardData(sku);
      if (!data) return;
      downloadBlob(JSON.stringify(data, null, 2), sku + '.json');
    }

    // Export all JSONs as individual downloads
    function exportAllJsons() {
      const cards = document.querySelectorAll('.product-card');
      let count = 0;
      cards.forEach(card => {
        const sku = card.dataset.sku;
        const data = getCardData(sku);
        if (data) {
          downloadBlob(JSON.stringify(data, null, 2), sku + '.json');
          count++;
        }
      });
      alert(count + ' arquivos JSON exportados. Mova os arquivos baixados para a pasta agent2-enricher/produtos/ para atualizar os originais.');
    }

    // Export batch JSON (all products consolidated)
    function exportBatchJson() {
      const cards = document.querySelectorAll('.product-card');
      const all = [];
      cards.forEach(card => {
        const sku = card.dataset.sku;
        const data = getCardData(sku);
        if (data) all.push(data);
      });
      downloadBlob(JSON.stringify(all, null, 2), 'produtos_consolidados.json');
      alert('Arquivo "produtos_consolidados.json" com ' + all.length + ' produtos exportado com sucesso.');
    }

    // Add keyword
    function addKeyword(sku) {
      const val = prompt('Digite a nova palavra-chave:');
      if (!val || !val.trim()) return;
      const card = document.querySelector('[data-sku="' + sku + '"]');
      const container = card.querySelector('.kw-container-' + sku.replace(/[^a-zA-Z0-9]/g, '_'));
      if (!container) return;

      const span = document.createElement('span');
      span.className = 'editable-tag';
      const badge = document.createElement('span');
      badge.className = 'badge modified';
      badge.setAttribute('data-keyword', '');
      badge.contentEditable = 'true';
      badge.textContent = val.trim();
      badge.oninput = () => onFieldEdit(sku, 'palavras_chave', badge);
      const rm = document.createElement('span');
      rm.className = 'remove-tag';
      rm.textContent = '×';
      rm.onclick = () => { span.remove(); onFieldEdit(sku, 'palavras_chave', null); };
      span.appendChild(badge);
      span.appendChild(rm);

      const addBtn = container.querySelector('.add-tag-btn');
      container.insertBefore(span, addBtn);
      onFieldEdit(sku, 'palavras_chave', badge);
    }

    // Remove keyword
    function removeKw(el, sku) {
      el.parentElement.remove();
      onFieldEdit(sku, 'palavras_chave', null);
    }

    // Approve/Reject
    function approve(sku, event) {
      if (event) event.stopPropagation();
      const card = document.querySelector('[data-sku="' + sku + '"]');
      if (!card) return;
      const wasApproved = card.classList.contains('approved');

      card.classList.remove('approved', 'rejected');
      const appBtn = card.querySelector('.btn-approve');
      if (appBtn) appBtn.classList.remove('active');
      const rejBtn = card.querySelector('.btn-reject');
      if (rejBtn) rejBtn.classList.remove('active');

      if (!wasApproved) {
        card.classList.add('approved');
        if (appBtn) appBtn.classList.add('active');
        state[sku] = 'approved';
      } else {
        delete state[sku];
      }

      saveState(state);
      updateStats();
    }

    function reject(sku, event) {
      if (event) event.stopPropagation();
      const card = document.querySelector('[data-sku="' + sku + '"]');
      if (!card) return;
      const wasRejected = card.classList.contains('rejected');

      card.classList.remove('approved', 'rejected');
      const appBtn = card.querySelector('.btn-approve');
      if (appBtn) appBtn.classList.remove('active');
      const rejBtn = card.querySelector('.btn-reject');
      if (rejBtn) rejBtn.classList.remove('active');

      if (!wasRejected) {
        card.classList.add('rejected');
        if (rejBtn) rejBtn.classList.add('active');
        state[sku] = 'rejected';
      } else {
        delete state[sku];
      }

      saveState(state);
      updateStats();
    }

    // ── Status Manual (Publicado / À publicar) ───────────
    const STATUS_KEY = 'agente2_status_overrides';

    function loadStatusOverrides() {
      try { return JSON.parse(localStorage.getItem(STATUS_KEY) || '{}'); }
      catch { return {}; }
    }

    function saveStatusOverrides(overrides) {
      localStorage.setItem(STATUS_KEY, JSON.stringify(overrides));
    }

    function restoreStatusOverrides() {
      const overrides = loadStatusOverrides();
      for (const [sku, st] of Object.entries(overrides)) {
        const card = document.querySelector('[data-sku="' + sku + '"]');
        if (!card) continue;
        if (card.dataset.published === 'true') continue;
        const isPub = st === 'publicado';
        const skuSafe = sku.replace(/[^a-zA-Z0-9]/g, '_');
        card.dataset.published = isPub ? 'true' : 'false';
        card.classList.toggle('published', isPub);

        const btn = document.getElementById('status-btn-' + skuSafe);
        if (btn) {
          btn.classList.toggle('is-published', isPub);
          btn.classList.toggle('is-pending', !isPub);
          const txt = btn.querySelector('.status-text');
          if (txt) txt.textContent = isPub ? 'Publicado' : 'À publicar';
          else btn.textContent = isPub ? 'Publicado' : 'À publicar';
        }

        const badge = document.getElementById('status-badge-' + skuSafe);
        if (badge) {
          badge.className = 'badge ' + (isPub ? 'badge--published' : 'badge--pending');
          badge.textContent = isPub ? 'Publicado' : 'À publicar';
        }
      }
    }

    async function toggleStatus(sku, event) {
      if (event) event.stopPropagation();
      const card = document.querySelector('[data-sku="' + sku + '"]');
      if (!card) return;

      const skuSafe = sku.replace(/[^a-zA-Z0-9]/g, '_');
      const currentIsPub = card.dataset.published === 'true';
      const nextIsPub = !currentIsPub;
      const nextStatus = nextIsPub ? 'publicado' : 'pendente';

      // 1. Atualiza visual do card imediatamente
      card.dataset.published = nextIsPub ? 'true' : 'false';
      card.classList.toggle('published', nextIsPub);

      // 2. Atualiza botão de status
      const btn = document.getElementById('status-btn-' + skuSafe);
      if (btn) {
        btn.classList.toggle('is-published', nextIsPub);
        btn.classList.toggle('is-pending', !nextIsPub);
        const txt = btn.querySelector('.status-text');
        if (txt) txt.textContent = nextIsPub ? 'Publicado' : 'À publicar';
        else btn.textContent = nextIsPub ? 'Publicado' : 'À publicar';
      }

      // 3. Atualiza badge no cabeçalho do card
      const badge = document.getElementById('status-badge-' + skuSafe);
      if (badge) {
        badge.className = 'badge ' + (nextIsPub ? 'badge--published' : 'badge--pending');
        badge.textContent = nextIsPub ? 'Publicado' : 'À publicar';
      }

      // 4. Persiste no localStorage
      const overrides = loadStatusOverrides();
      overrides[sku] = nextStatus;
      saveStatusOverrides(overrides);

      // 5. Envia para o servidor local (atualiza CSV e produtos/{sku}.json)
      try {
        fetch('/api/status', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sku, status: nextStatus })
        }).then(res => res.json()).then(data => {
          if (data && data.success) {
            console.log('Status sincronizado no CSV e JSON para ' + sku + ': ' + nextStatus);
          }
        }).catch(err => {
          console.warn('Aviso: servidor local offline ou sem rota /api/status', err);
        });
      } catch (e) {}

      // 6. Atualiza contadores e reaplica filtros
      updateStats();
      applyFilterAndSearch();
    }

    // Stats update
    function updateStats() {
      const cards = document.querySelectorAll('.product-card');
      let published = 0, pending = 0, rejected = 0, promo = 0, editedCount = 0;
      cards.forEach(c => {
        if (c.dataset.published === 'true') published++;
        else pending++;
        if (c.classList.contains('rejected')) rejected++;
        if (c.dataset.promo === 'true') promo++;
        if (c.classList.contains('edited')) editedCount++;
      });
      const pubEl = document.getElementById('stat-published');
      if (pubEl) pubEl.textContent = published;
      const pendEl = document.getElementById('stat-pending');
      if (pendEl) pendEl.textContent = pending;
      const promoEl = document.getElementById('stat-promo');
      if (promoEl) promoEl.textContent = promo;
      const editEl = document.getElementById('stat-edited');
      if (editEl) editEl.textContent = editedCount;
      const rejEl = document.getElementById('stat-rejected');
      if (rejEl) rejEl.textContent = rejected;

      // Atualiza textos das abas
      const totalBtn = document.querySelector('.filter-btn[data-filter="all"]');
      if (totalBtn) totalBtn.textContent = 'Todos (' + cards.length + ')';
      const pubBtn = document.querySelector('.filter-btn[data-filter="published"]');
      if (pubBtn) pubBtn.textContent = 'Publicados (' + published + ')';
      const pendBtn = document.querySelector('.filter-btn[data-filter="pending"]');
      if (pendBtn) pendBtn.textContent = 'À publicar (' + pending + ')';
      const promoBtn = document.querySelector('.filter-btn[data-filter="promo"]');
      if (promoBtn) promoBtn.textContent = 'Promoções (' + promo + ')';
      const editBtn = document.querySelector('.filter-btn[data-filter="edited"]');
      if (editBtn) editBtn.textContent = 'Editados (' + editedCount + ')';
    }

    // Filter & Search unificados
    let currentFilter = 'all';

    function applyFilterAndSearch() {
      const q = (document.getElementById('searchBox')?.value || '').toLowerCase().trim();
      document.querySelectorAll('.product-card').forEach(card => {
        const isPub = card.dataset.published === 'true';
        const isRej = card.classList.contains('rejected');
        const isEdited = card.classList.contains('edited');
        const isPromo = card.dataset.promo === 'true';

        // 1. Validar aba/filtro ativo
        let matchesFilter = true;
        if (currentFilter === 'published') {
          matchesFilter = isPub;
        } else if (currentFilter === 'pending') {
          matchesFilter = !isPub;
        } else if (currentFilter === 'rejected') {
          matchesFilter = isRej;
        } else if (currentFilter === 'edited') {
          matchesFilter = isEdited;
        } else if (currentFilter === 'promo') {
          matchesFilter = isPromo;
        }

        // 2. Validar termo de busca (SKU, Sankhya, Título, etc.)
        let matchesSearch = true;
        if (q) {
          const sku = (card.dataset.sku || '').toLowerCase();
          const sankhya = (card.dataset.codSankhya || '').toLowerCase();
          const text = card.textContent.toLowerCase();
          matchesSearch = sku.includes(q) || sankhya.includes(q) || text.includes(q);
        }

        card.style.display = (matchesFilter && matchesSearch) ? '' : 'none';
      });
    }

    // Evento da busca
    const searchInput = document.getElementById('searchBox');
    if (searchInput) {
      searchInput.addEventListener('input', applyFilterAndSearch);
    }

    // Inicialização de status e filtros
    restoreStatusOverrides();
    updateStats();
    applyFilterAndSearch();

    // Evento dos botões de filtro
    function setFilter(filter) {
      currentFilter = filter;
      document.querySelectorAll('.filter-btn').forEach(b => b.classList.remove('active'));
      const activeBtn = document.querySelector('[data-filter="' + filter + '"]');
      if (activeBtn) activeBtn.classList.add('active');
      applyFilterAndSearch();
    }

    // Toggle All
    let allExpanded = false;
    function toggleAll() {
      allExpanded = !allExpanded;
      document.querySelectorAll('.card-body').forEach(b => {
        const card = b.closest('.product-card');
        if (allExpanded) {
          b.classList.add('open');
          if (card) card.classList.add('open');
        } else {
          b.classList.remove('open');
          if (card) card.classList.remove('open');
        }
      });
      const btn = document.querySelector('[data-filter="expand"]');
      if (btn) btn.textContent = allExpanded ? 'Recolher todos' : 'Expandir todos';
    }

    // Gallery thumbnail click
    function selectThumb(cardIdx, imgIdx) {
      const mainImg = document.getElementById('main-img-' + cardIdx);
      const thumb = document.getElementById('thumb-' + cardIdx + '-' + imgIdx);
      if (mainImg && thumb) {
        mainImg.src = thumb.src;
        document.querySelectorAll('#thumbs-' + cardIdx + ' img').forEach(t => t.classList.remove('active'));
        thumb.classList.add('active');
      }
    }
  </script>
</body>
</html>`;
}

/**
 * Constrói o HTML de um card de produto.
 */
function buildProductCard(product, idx) {
  const sku = escHtml(product.sku || "???");
  const skuSafe = sku.replace(/[^a-zA-Z0-9]/g, '_');
  const isPublished = Boolean(product.is_published);
  const codSankhya = escHtml(product.cod_sankhya || "");
  const tituloShopee = escHtml(product.titulo_shopee || "N/A");
  const tituloOriginal = escHtml(product._tituloOriginal || "N/A");
  const marca = escHtml(product.marca || "N/A");
  const modelo = escHtml(product.modelo || "N/A");
  const categoria = escHtml(product.categoria_sugerida || "N/A");
  const descricao = escHtml(product.descricao || "N/A");
  const charCount = (product.titulo_shopee || "").length;

  // Preços Shopify
  const preco = product.preco || null;
  const precoSemPromo = preco && preco.preco_sem_promocao !== null ? Number(preco.preco_sem_promocao) : null;
  const precoComPromo = preco && preco.preco_com_promocao !== null ? Number(preco.preco_com_promocao) : null;
  const emPromocao = Boolean(preco && preco.em_promocao);
  const descontoPercentual = preco && typeof preco.desconto_percentual === "number" && preco.desconto_percentual > 0
    ? preco.desconto_percentual
    : (precoSemPromo && precoComPromo && precoSemPromo > precoComPromo
        ? Math.round(((precoSemPromo - precoComPromo) / precoSemPromo) * 100)
        : 0);

  const fmtMoeda = (v) => (v !== null && v !== undefined && !isNaN(v) ? `R$ ${Number(v).toFixed(2).replace('.', ',')}` : 'N/A');

  let priceHeaderBadge = '';
  if (precoSemPromo !== null) {
    if (emPromocao && precoComPromo !== null) {
      priceHeaderBadge = `<div class="card-price-badge" title="Preço promocional: De ${fmtMoeda(precoSemPromo)} por ${fmtMoeda(precoComPromo)}"><span class="price-old">${fmtMoeda(precoSemPromo)}</span><span class="price-current">${fmtMoeda(precoComPromo)}</span><span class="badge badge--promo">-${descontoPercentual}%</span></div>`;
    } else {
      priceHeaderBadge = `<div class="card-price-badge" title="Preço regular"><span class="price-regular">${fmtMoeda(precoSemPromo)}</span></div>`;
    }
  }

  // Imagens (images[0] fica em #card-thumb-idx e hidrata #main-img-idx e #thumb-idx-0 via JS para não triplicar base64)
  const images = product._images || [];
  const mainImage = images[0] || "";
  const thumbsHtml = images
    .map(
      (img, i) =>
        `<img id="thumb-${idx}-${i}" ${i === 0 ? "" : `src="${img}"`} alt="Foto ${i + 1}" loading="lazy" decoding="async"
              class="${i === 0 ? "active" : ""}"
              onclick="selectThumb(${idx}, ${i})">`
    )
    .join("");

  // Atributos — editáveis com rótulos da Ficha Técnica Shopee
  const ATTR_LABELS = {
    pais_de_origem: "País de Origem",
    peso_do_produto: "Peso do Produto",
    duracao_da_garantia: "Duração da Garantia",
    material: "Material",
    estampa: "Estampa",
    condicao: "Condição",
    comprimento: "Comprimento",
    dimensoes_do_produto: "Dimensões do Produto (sem embalagem)",
    quantidade_da_embalagem: "Qtd. da Embalagem",
    tamanho_do_pacote: "Tamanho do Pacote",
    produto_personalizado: "Produto Personalizado",
    quantidade_por_pacote: "Qtd. por Pacote",
    tipo_isca: "Tipo de Isca / Ação",
    flutuabilidade: "Flutuabilidade",
  };

  const formatAttrKey = (k) => ATTR_LABELS[k] || k.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());

  const atributos = product.atributos || {};
  const attrsHtml = Object.entries(atributos)
    .map(
      ([k, v]) => `<div class="attr-item">
        <span class="attr-key">${escHtml(formatAttrKey(k))}</span>
        <span class="attr-val editable" contenteditable="true" data-attr-key="${escHtml(k)}"
              oninput="onFieldEdit('${sku}', 'attr_${escHtml(k)}', this)">${escHtml(String(v))}</span>
      </div>`
    )
    .join("");

  // Variações — dados armazenados como JSON para export
  const variacoes = product.variacoes || [];
  const isParentGroup = variacoes.length > 0;
  const variacoesJson = JSON.stringify(variacoes).replace(/"/g, '&quot;');
  const varHtml = isParentGroup
    ? variacoes.map((v) => {
        const nome = v.nome || (v.valor ? `${v.tipo ? v.tipo + ': ' : ''}${v.valor}` : (typeof v === 'string' ? v : ''));
        const skuTag = v.sku ? `<span style="font-size:11px; color:var(--text-secondary); margin-left:4px;">(${escHtml(v.sku)})</span>` : '';
        const vSankhya = v.cod_sankhya ? escHtml(String(v.cod_sankhya)) : '';
        const sankhyaTag = vSankhya ? `<span style="font-size:11px; color:var(--info); font-weight:500; margin-left:5px;">Sankhya #${vSankhya}</span>` : '';
        const vHasPromo = v.em_promocao && v.preco_com_promocao;
        const vPriceNum = v.preco_com_promocao ?? v.preco_sem_promocao;
        const vPriceTag = vPriceNum !== null && vPriceNum !== undefined
          ? `<span style="font-size:12px; color:${vHasPromo ? 'var(--brand)' : 'var(--text-primary)'}; font-weight:600; margin-left:6px;">${fmtMoeda(vPriceNum)}</span>`
          : '';
        return `<span class="badge badge--neutral" style="border:1px solid var(--border);">${escHtml(nome)}${skuTag}${sankhyaTag}${vPriceTag}</span>`;
      }).join(" ")
    : '<span style="color: var(--text-secondary); font-size: 13px;">Sem variações (Produto simples)</span>';

  // Palavras-chave — editáveis e removíveis
  const keywords = product.palavras_chave || [];
  const kwHtml = keywords.map((k) =>
    `<span class="editable-tag"><span class="badge" data-keyword contenteditable="true"
      oninput="onFieldEdit('${sku}', 'palavras_chave', this)">${escHtml(k)}</span><span class="remove-tag" onclick="removeKw(this, '${sku}')">×</span></span>`
  ).join("");

  // Medidas
  const medidas = product.medidas || {};
  const medidasHtml = `${medidas.altura_cm || 0} × ${medidas.largura_cm || 0} × ${medidas.comprimento_cm || 0} cm · ${medidas.peso_kg || 0} kg`;
  const medidasJson = JSON.stringify(medidas).replace(/"/g, '&quot;');

  // Imagens JSON para export
  const imagensJson = JSON.stringify(product.imagens || []).replace(/"/g, '&quot;');

  // SEO Score e Auditoria (discreto se >= 70, destaque vermelho se < 70)
  const seoScore = typeof product.seo_score === "number" ? product.seo_score : 85;
  const seoChecklist = Array.isArray(product.seo_checklist) ? product.seo_checklist : [];
  const seoBadgeClass = seoScore < 70 ? "badge--red" : "badge--neutral";

  const checklistHtml = seoChecklist.map((c) => {
    const cleanReason = escHtml(String(c.reason || "")).replace(/✅/g, "✓").replace(/❌|⚠️/g, "!");
    return `
    <div class="seo-check-item ${c.passed ? "passed" : "failed"}">
      <span class="seo-check-icon">${c.passed ? "✓" : "!"}</span>
      <div class="seo-check-content">
        <span class="seo-check-title">${escHtml(c.item)} (${c.score}/${c.maxScore})</span>
        <span class="seo-check-desc">${cleanReason}</span>
      </div>
    </div>
  `;
  }).join("");

  // Títulos alternativos (A/B testing)
  const titulosAlternativos = Array.isArray(product.titulos_alternativos) ? product.titulos_alternativos : [];
  const altTitlesHtml = titulosAlternativos.map((t) => `
    <div class="alt-title-item">
      <span class="alt-title-text">${escHtml(t)}</span>
      <button class="btn-use-alt" onclick="useAltTitle('${sku}', this)">Usar este</button>
    </div>
  `).join("");

  const submetaParts = [];
  if (codSankhya) submetaParts.push(`Sankhya #${codSankhya}`);
  if (isParentGroup) submetaParts.push(`${variacoes.length} ${variacoes.length === 1 ? "variação" : "variações"}`);
  const submetaText = submetaParts.length > 0 ? submetaParts.join(" · ") : "Produto simples";

  return `
    <div class="product-card ${isPublished ? 'published' : ''}" data-sku="${sku}" data-published="${isPublished ? 'true' : 'false'}" data-cod-sankhya="${codSankhya}" data-promo="${emPromocao ? 'true' : 'false'}" data-preco="${JSON.stringify(preco || {}).replace(/"/g, '&quot;')}" data-variacoes="${variacoesJson}" data-medidas="${medidasJson}" data-imagens="${imagensJson}" data-titulos-alternativos="${JSON.stringify(titulosAlternativos).replace(/"/g, '&quot;')}" data-seo-score="${seoScore}" data-seo-checklist="${JSON.stringify(seoChecklist).replace(/"/g, '&quot;')}">
      <div class="card-header" onclick="toggleCard(${idx})">
        <div class="card-header-main">
          <div class="card-thumb-wrap">
            ${mainImage
              ? `<img class="card-thumb" id="card-thumb-${idx}" src="${mainImage}" alt="${sku}" loading="lazy" decoding="async">`
              : `<span class="card-thumb-placeholder">Sem<br>foto</span>`}
          </div>
          <div class="card-id-col">
            <span class="card-sku" title="${sku}">${sku}</span>
            <span class="card-submeta" title="${submetaText}">${submetaText}</span>
          </div>
          <div class="card-title-col">
            <span class="card-titulo-preview">${tituloShopee}</span>
          </div>
        </div>
        <div class="card-meta-right">
          ${priceHeaderBadge}
          <span class="badge ${isPublished ? 'badge--published' : 'badge--pending'}" id="status-badge-${skuSafe}" style="display:none;">${isPublished ? 'Publicado' : 'À publicar'}</span>
          <span class="badge ${seoBadgeClass}" title="Pontuação de qualidade SEO">SEO ${seoScore}</span>
        </div>
        <div class="card-actions" onclick="event.stopPropagation()">
          <button class="btn-save-card" onclick="saveCard('${sku}', event)" title="Salvar alterações">Salvar</button>
          <button class="btn-status-toggle ${isPublished ? 'is-published' : 'is-pending'}" id="status-btn-${skuSafe}" onclick="toggleStatus('${sku}', event)" title="Alternar entre Publicado e À publicar">
            <span class="status-text">${isPublished ? 'Publicado' : 'À publicar'}</span>
          </button>
          <button class="btn-approve" onclick="approve('${sku}', event)" title="Aprovar anúncio">Aprovar</button>
          <button class="btn-reject" onclick="reject('${sku}', event)" title="Rejeitar anúncio">Rejeitar</button>
          <button class="btn-download-card" onclick="exportSingleJson('${sku}', event)" title="Baixar JSON deste produto">JSON</button>
        </div>
        <span class="card-chevron" id="chevron-${idx}">
          <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2">
            <path d="M5 7.5L10 12.5L15 7.5" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
        </span>
      </div>
      <div class="card-body" id="body-${idx}">
        ${images.length > 0 ? `
        <div class="gallery">
          <div class="gallery-main">
            <img id="main-img-${idx}" alt="${sku}" loading="lazy" decoding="async">
          </div>
          ${images.length > 1 ? `<div class="gallery-thumbs" id="thumbs-${idx}">${thumbsHtml}</div>` : ""}
        </div>` : `<div class="gallery" style="display:flex; flex-direction:column; align-items:center; justify-content:center; background:var(--bg-section); border:1px dashed var(--border-light); border-radius:var(--radius); padding:32px 16px; color:var(--text-secondary); text-align:center; min-height:220px;">
          <div style="font-size:13px; font-weight:600; color:var(--text-primary);">${sku}</div>
          <div style="font-size:12px; color:var(--text-secondary); margin-top:4px;">Foto no ERP Sankhya / Shopee</div>
        </div>`}

        <div class="details">
          <div class="detail-section">
            <div class="detail-label">
              <span>Título Principal (Shopee)</span>
              <span class="edit-hint">Clique no título para editar</span>
            </div>
            <div class="detail-value title-seo editable" contenteditable="true" data-field="titulo_shopee"
                 oninput="onFieldEdit('${sku}', 'titulo_shopee', this)">${tituloShopee}</div>
            <div style="display:flex; justify-content:space-between; align-items:center; margin-top:6px; gap:12px; flex-wrap:wrap;">
              <div class="detail-value title-original" style="margin-top:0;">Original fornecedor: ${tituloOriginal}</div>
              <div class="char-counter" id="charcount-${sku}" style="margin-top:0;">${charCount}/120 caracteres</div>
            </div>
          </div>

          ${titulosAlternativos.length > 0 ? `
          <div class="detail-section">
            <div class="detail-label">
              <span>Títulos Alternativos (Sugestões IA)</span>
              <span class="edit-hint">Clique em "Usar este" para aplicar</span>
            </div>
            <div class="alt-titles">
              ${altTitlesHtml}
            </div>
          </div>` : ''}

          <div class="detail-section price-section-box">
            <div class="detail-label">
              <span>Preços e Promoção</span>
              <span class="edit-hint">Valores editáveis</span>
            </div>
            <div class="price-grid">
              <div class="price-box">
                <span class="price-box-label">Preço sem promoção (De)</span>
                <div class="detail-value editable price-val" contenteditable="true" data-field="preco_sem_promocao"
                     oninput="onPriceEdit('${sku}', 'preco_sem_promocao', this)">
                  ${fmtMoeda(precoSemPromo)}
                </div>
              </div>
              <div class="price-box">
                <span class="price-box-label">Preço com promoção (Por)</span>
                <div class="detail-value editable price-val ${emPromocao ? 'promo-highlight' : ''}" contenteditable="true" data-field="preco_com_promocao"
                     oninput="onPriceEdit('${sku}', 'preco_com_promocao', this)">
                  ${precoComPromo !== null ? fmtMoeda(precoComPromo) : 'Sem promoção'}
                </div>
              </div>
              <div class="price-box">
                <span class="price-box-label">Status promocional</span>
                <div class="detail-value" id="promo-status-${sku}">
                  ${emPromocao 
                    ? `<span class="badge badge--promo">Em promoção</span>` 
                    : `<span class="badge badge--neutral">Preço regular</span>`}
                </div>
              </div>
              <div class="price-box">
                <span class="price-box-label">Desconto aplicado</span>
                <div class="detail-value" id="promo-discount-${sku}" style="font-weight: 600; color: ${emPromocao ? 'var(--error)' : 'var(--text-secondary)'};">
                  ${emPromocao ? `-${descontoPercentual}% (${fmtMoeda(precoSemPromo - precoComPromo)})` : 'Sem desconto'}
                </div>
              </div>
            </div>
          </div>

          <div class="detail-section" style="display:grid; grid-template-columns: auto 1fr 1fr 1.5fr; gap: 12px; align-items: start;">
            <div>
              <div class="detail-label"><span>Cód. Sankhya</span></div>
              <div class="detail-value" style="font-weight:600; color:var(--text-primary); padding-top:2px;">
                ${codSankhya ? `#${codSankhya}` : 'N/A'}
              </div>
            </div>
            <div>
              <div class="detail-label"><span>Marca</span> <span class="edit-hint">editável</span></div>
              <div class="detail-value editable" contenteditable="true" data-field="marca"
                   oninput="onFieldEdit('${sku}', 'marca', this)">${marca}</div>
            </div>
            <div>
              <div class="detail-label"><span>Modelo</span> <span class="edit-hint">editável</span></div>
              <div class="detail-value editable" contenteditable="true" data-field="modelo"
                   oninput="onFieldEdit('${sku}', 'modelo', this)">${modelo}</div>
            </div>
            <div>
              <div class="detail-label"><span>Categoria sugerida</span> <span class="edit-hint">editável</span></div>
              <div class="detail-value editable" contenteditable="true" data-field="categoria_sugerida"
                   style="font-size:13px;"
                   oninput="onFieldEdit('${sku}', 'categoria_sugerida', this)">${categoria}</div>
            </div>
          </div>

          <div class="detail-section">
            <div class="detail-label">
              <span>Descrição do Anúncio</span>
              <span class="edit-hint">Clique para editar</span>
            </div>
            <div class="detail-value editable desc-box" contenteditable="true" data-field="descricao"
                 oninput="onFieldEdit('${sku}', 'descricao', this)">${descricao}</div>
          </div>

          <div class="detail-section">
            <div class="detail-label">
              <span>Ficha Técnica / Atributos</span>
              <span class="edit-hint">Clique no valor para editar</span>
            </div>
            <div class="attrs-grid">${attrsHtml || '<span style="color: var(--text-secondary)">Nenhum atributo informado</span>'}</div>
          </div>

          <div class="detail-section" style="display:grid; grid-template-columns: 1.3fr 1fr; gap: 16px;">
            <div>
              <div class="detail-label">
                <span>Palavras-chave</span>
                <span class="edit-hint">Editáveis</span>
              </div>
              <div class="editable-tags kw-container-${skuSafe}">
                ${kwHtml || '<span style="color: var(--text-secondary)">Nenhuma</span>'}
                <button class="add-tag-btn" onclick="addKeyword('${sku}')">+ Adicionar</button>
              </div>
            </div>
            <div>
              <div class="detail-label"><span>Variações e Embalagem</span></div>
              <div style="display:flex; flex-direction:column; gap:6px;">
                <div style="display:flex; flex-wrap:wrap; gap:4px;">${varHtml}</div>
                <div style="font-size:12px; color:var(--text-secondary);">Medidas: <strong style="color:var(--text-primary); font-weight:500;">${medidasHtml}</strong></div>
              </div>
            </div>
          </div>

          <div class="detail-section">
            <div class="detail-label">
              <span>Checklist de Qualidade SEO</span>
              <span class="badge ${seoBadgeClass}">Pontuação: ${seoScore}/100</span>
            </div>
            <div class="seo-checklist">
              ${checklistHtml}
            </div>
          </div>
        </div>
      </div>
    </div>`;
}

/**
 * Escapa HTML para prevenir XSS.
 */
function escHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

// ─────────────────────────────────────────────────────────────────────────────
// CLI: executa diretamente se chamado como script
// ─────────────────────────────────────────────────────────────────────────────

const isMainModule = process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.url.replace("file:///", "").replace("file://", ""));

// Sempre executa quando rodado diretamente
if (process.argv[1] && (process.argv[1].endsWith("report.mjs") || process.argv[1].endsWith("report"))) {
  generateReport().then(() => {
    if (process.argv.includes("--open")) {
      import("node:child_process").then(({ exec }) => {
        exec(`start ${OUTPUT_HTML}`);
      });
    }
  });
}
