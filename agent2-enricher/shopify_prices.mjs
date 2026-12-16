/**
 * shopify_prices.mjs — Busca e Mapeia Preços (Normal e Promocional) da Shopify BRK Fishing
 *
 * Mapeia:
 * - preco_original (Preço sem promoção / Preço cheio)
 * - preco_promocional (Preço com promoção / Preço atual com desconto)
 * - em_promocao (boolean)
 */

import { readFile, writeFile, rename, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import { resolve, join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { extractParentSku, extractBaseTitle } from "./grouping.mjs";
import {
  findLocalSourceManifestSync,
  getOrFetchMercadoLivreMetadata,
  enrichSkuIdentifiersFromLocalCsvs,
} from "../agent1-scraper/mercadolivre.mjs";
import { extractShopifyPriceAndMeta } from "../agent1-scraper/scraper.mjs";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const CACHE_FILE = resolve(SCRIPT_DIR, "shopify_prices.json");
const SOURCES = [
  { name: "BRK Fishing", baseUrl: "https://brkfishing.com.br/products.json" },
  { name: "BRK Agro", baseUrl: "https://www.brkagro.com.br/products.json" },
  { name: "BRK Motors", baseUrl: "https://www.brkmotors.com.br/products.json" },
];
const PAGE_SIZE = 250;
export const DEFAULT_PRICE_CACHE_TTL_MS = 12 * 60 * 60 * 1000; // 12 horas
let backgroundPriceRefreshPromise = null;

/**
 * Baixa todos os produtos da Shopify (BRK Fishing, BRK Agro e BRK Motors) e constrói o mapa de preços por SKU e Código Pai.
 */
export async function fetchAndCacheShopifyPrices(forceRefresh = false) {
  if (!forceRefresh && existsSync(CACHE_FILE)) {
    try {
      const data = JSON.parse(await readFile(CACHE_FILE, "utf-8"));
      return data;
    } catch {
      // Se der erro ao ler cache, baixa novamente
    }
  }

  console.log("Baixando catálogo de preços da Shopify (BRK Fishing, BRK Agro e BRK Motors)...");
  const skuPrices = {};
  const parentPrices = {};

  for (const source of SOURCES) {
    let page = 1;
    console.log(`Buscando catálogo de ${source.name}...`);
    while (true) {
      const url = `${source.baseUrl}?limit=${PAGE_SIZE}&page=${page}`;
      let data;
      try {
        const res = await fetch(url, { signal: AbortSignal.timeout(12000) });
        if (!res.ok) break;
        data = await res.json();
      } catch (err) {
        console.error(`Erro ao buscar página ${page} de ${source.name}:`, err.message);
        break;
      }

      if (!data.products || data.products.length === 0) break;

      for (const p of data.products) {
        for (const v of p.variants) {
          if (!v.sku) continue;
          const cleanSku = v.sku.trim().toUpperCase();
          const price = parseFloat(v.price) || 0;
          const compareAt = v.compare_at_price ? parseFloat(v.compare_at_price) : 0;

          const hasPromo = compareAt > price && compareAt > 0;
          const priceInfo = {
            sku: cleanSku,
            titulo_shopify: p.title,
            fonte: source.name,
            preco_sem_promocao: hasPromo ? compareAt : price,
            preco_com_promocao: hasPromo ? price : null,
            preco_atual: price,
            em_promocao: hasPromo,
            desconto_percentual: hasPromo ? Math.round(((compareAt - price) / compareAt) * 100) : 0,
          };

          skuPrices[cleanSku] = priceInfo;

          // Mapeia também para o Código Pai
          const pSku = extractParentSku(cleanSku);
          if (pSku) {
            if (!parentPrices[pSku]) {
              parentPrices[pSku] = {
                parent_sku: pSku,
                variantes: [],
                min_preco: price,
                max_preco: price,
                em_promocao: hasPromo,
                preco_sem_promocao: hasPromo ? compareAt : price,
                preco_com_promocao: hasPromo ? price : null,
                preco_atual: price,
                desconto_percentual: hasPromo ? Math.round(((compareAt - price) / compareAt) * 100) : 0,
              };
            }
            const pGroup = parentPrices[pSku];
            pGroup.variantes.push(priceInfo);
            if (price < pGroup.min_preco) pGroup.min_preco = price;
            if (price > pGroup.max_preco) pGroup.max_preco = price;
            if (hasPromo) {
              pGroup.em_promocao = true;
              pGroup.preco_sem_promocao = compareAt;
              pGroup.preco_com_promocao = price;
              pGroup.preco_atual = price;
              pGroup.desconto_percentual = Math.round(((compareAt - price) / compareAt) * 100);
            } else if (!pGroup.desconto_percentual) {
              pGroup.desconto_percentual = 0;
            }
          }
        }
      }

      if (data.products.length < PAGE_SIZE) break;
      page++;
    }
  }

  // Só sobrescreve o cache se obteve dados válidos (evita zerar em queda de internet)
  if (Object.keys(skuPrices).length > 0) {
    const result = {
      atualizado_em: new Date().toISOString(),
      por_sku: skuPrices,
      por_pai: parentPrices,
    };
    const tmpFile = `${CACHE_FILE}.${Date.now()}.tmp`;
    await writeFile(tmpFile, JSON.stringify(result, null, 2), "utf-8");
    await rename(tmpFile, CACHE_FILE);
    console.log(`✅ ${Object.keys(skuPrices).length} variantes e ${Object.keys(parentPrices).length} produtos pai mapeados com preços!`);
    return result;
  }

  if (existsSync(CACHE_FILE)) {
    try {
      return JSON.parse(await readFile(CACHE_FILE, "utf-8"));
    } catch {}
  }
  return { atualizado_em: new Date().toISOString(), por_sku: {}, por_pai: {} };
}

/**
 * Verifica a idade do `shopify_prices.json` e atualiza em segundo plano caso esteja ausente ou vencido (> TTL).
 */
export async function refreshShopifyPricesInBackgroundIfStale(ttlMs = DEFAULT_PRICE_CACHE_TTL_MS) {
  if (backgroundPriceRefreshPromise) return backgroundPriceRefreshPromise;

  let isStale = true;
  if (existsSync(CACHE_FILE)) {
    try {
      const st = await stat(CACHE_FILE);
      let updatedAtMs = st.mtimeMs;
      try {
        const rawHead = (await readFile(CACHE_FILE, "utf-8")).slice(0, 300);
        const match = rawHead.match(/"atualizado_em"\s*:\s*"([^"]+)"/);
        if (match) {
          const parsedTs = Date.parse(match[1]);
          if (Number.isFinite(parsedTs)) updatedAtMs = parsedTs;
        }
      } catch {}
      isStale = Date.now() - updatedAtMs > ttlMs;
    } catch {
      isStale = true;
    }
  }

  if (!isStale) return { refreshed: false, reason: "fresh" };

  backgroundPriceRefreshPromise = (async () => {
    try {
      console.log("🔄 [ShopifyPrices] Cache ausente ou com mais de 12h — atualizando catálogo em segundo plano...");
      await fetchAndCacheShopifyPrices(true);
      return { refreshed: true };
    } catch (err) {
      console.warn(`⚠️ [ShopifyPrices] Falha ao atualizar cache em background: ${err.message}`);
      return { refreshed: false, error: err.message };
    } finally {
      backgroundPriceRefreshPromise = null;
    }
  })();

  return backgroundPriceRefreshPromise;
}

export const FUSION_FIXED_PRICE = 219.90;

/**
 * Regra de negócio do Agente 2: toda camisa cujo SKU contenha "FUSION"
 * recebe preço fixo de R$ 219,90, salvo itens explícitos de não-vestuário sem termos de camisa.
 */
export function isFusionShirtSku(sku, contextText = "") {
  const cleanSku = String(sku || "").trim().toUpperCase();
  if (!/FUSION/i.test(cleanSku)) return false;
  const combined = `${cleanSku} ${String(contextText || "")}`;
  const isNonShirtEquip = /\b(?:vara|molinete|carretilha|isca|anzol|faca|cutelo|canivete|bon[eé]|chap[eé]u|bandana|copo|garrafa|bota|cal[cç]a|bermuda|luva)\b/i.test(combined);
  const hasShirtTerm = /\b(?:camisa|camiseta|baby\s*look|blusa|hoodie|moletom|manga)\b/i.test(combined);
  if (isNonShirtEquip && !hasShirtTerm) return false;
  return true;
}

export function getFusionFixedPricePayload() {
  return {
    preco_sem_promocao: FUSION_FIXED_PRICE,
    preco_com_promocao: null,
    preco_atual: FUSION_FIXED_PRICE,
    em_promocao: false,
    desconto_percentual: 0,
    origem: "regra_fixa_fusion",
  };
}

/**
 * Obtém preços para um SKU específico ou Produto Pai.
 */
export function getProductPrices(priceCache, sku, contextText = "") {
  const clean = (sku || "").trim().toUpperCase();
  if (!clean) return null;

  // 0. Regra obrigatória do Agente 2: camisas com SKU contendo "FUSION" sempre custam R$ 219,90 (sobrepõe cache/Shopify/ML)
  if (isFusionShirtSku(clean, contextText)) {
    return getFusionFixedPricePayload();
  }

  if (!priceCache) return null;

  // 1. Tenta match exato de SKU
  if (priceCache.por_sku && priceCache.por_sku[clean]) {
    return priceCache.por_sku[clean];
  }

  // 2. Tenta match por Código Pai
  if (priceCache.por_pai && priceCache.por_pai[clean]) {
    return priceCache.por_pai[clean];
  }

  // 3. Tenta extrair pai
  const pSku = extractParentSku(clean);
  if (pSku && priceCache.por_pai && priceCache.por_pai[pSku]) {
    return priceCache.por_pai[pSku];
  }

  // 4. Preço padrão conforme regra de negócio (C0 / vestuário: 169.90)
  if (/^C0/i.test(clean) || /camisa|camiseta|baby\s*look|vestu[aá]rio/i.test(clean)) {
    return {
      preco_sem_promocao: 169.90,
      preco_com_promocao: null,
      preco_atual: 169.90,
      em_promocao: false,
      desconto_percentual: 0,
    };
  }

  // 5. Fallback síncrono do manifesto local do Mercado Livre (<skuDir>/fonte.json), quando o produto veio do ML
  const localManifest = findLocalSourceManifestSync(clean, pSku || "");
  if (localManifest?.data?.preco?.preco_sem_promocao > 0) {
    return localManifest.data.preco;
  }

  return null;
}

/**
 * Busca preço sob demanda na API Shopify para um único SKU ou pai,
 * com fallback automático para o anúncio oficial da BRK no Mercado Livre quando ausente na Shopify.
 */
export async function fetchSingleProductPrice(sku, contextText = "") {
  if (!sku) return null;
  const clean = sku.trim().toUpperCase();

  // 0. Regra obrigatória do Agente 2: camisas FUSION sempre recebem R$ 219,90
  if (isFusionShirtSku(clean, contextText)) {
    return getFusionFixedPricePayload();
  }

  const cleanNorm = clean.replace(/_(?:FULL|PADRAO|PADRÃO|STANDARD|SHOPEE|ML|MAGIS5|BRK|OUT|OUTLET)$/i, "");
  const pSku = extractParentSku(cleanNorm) || cleanNorm;

  // 0. Verifica primeiro o manifesto local `<skuDir>/fonte.json` (preço já confirmado pelo Scraper na Shopify ou ML)
  const localManifest = findLocalSourceManifestSync(clean, pSku);
  if (localManifest?.data?.preco?.preco_sem_promocao > 0) {
    return localManifest.data.preco;
  }

  const domains = [
    "https://brkfishing.com.br",
    "https://www.brkagro.com.br",
    "https://www.brkmotors.com.br",
  ];

  const slugify = (str) =>
    String(str || "")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");

  const matchesSkuVariant = (p) => {
    if (!p || !Array.isArray(p.variants)) return null;
    return (
      p.variants.find((v) => {
        const vSku = String(v?.sku || "").trim().toUpperCase();
        const vClean = vSku.replace(/_(?:FULL|PADRAO|PADRÃO|STANDARD|SHOPEE|ML|MAGIS5|BRK|OUT|OUTLET)$/i, "");
        const vBar = String(v?.barcode || "").trim().toUpperCase();
        return vSku === clean || vClean === cleanNorm || (vBar && vBar === cleanNorm) || extractParentSku(vClean) === pSku;
      }) || null
    );
  };

  for (const searchTerm of Array.from(new Set([pSku, cleanNorm].filter(Boolean)))) {
    for (const domain of domains) {
      try {
        const suggestUrl = `${domain}/search/suggest.json?q=${encodeURIComponent(searchTerm)}&resources[type]=product`;
        const res = await fetch(suggestUrl, { signal: AbortSignal.timeout(6000) });
        if (!res.ok) continue;
        const data = await res.json();
        const products = (data?.resources?.results?.products || []).slice(0, 5);
        if (products.length === 0) continue;

        for (const cand of products) {
          const handle = cand?.handle;
          if (!handle) continue;
          try {
            const productRes = await fetch(`${domain}/products/${handle}.js`, { signal: AbortSignal.timeout(6000) });
            if (productRes.ok) {
              const p = await productRes.json();
              if (p && matchesSkuVariant(p)) {
                p._sourceDomain = domain;
                const { priceInfo } = extractShopifyPriceAndMeta(p, cleanNorm);
                if (priceInfo?.preco_sem_promocao > 0) return priceInfo;
              }
            }
          } catch {}
        }
      } catch {
        // Ignora erro e tenta próximo domínio
      }
    }
  }

  // Fallback direto por slug `/products/{handle}.js` para itens sem estoque omitidos pela busca da Shopify
  try {
    const localIds = await enrichSkuIdentifiersFromLocalCsvs(cleanNorm, { sku: cleanNorm });
    if (localIds?.erpTitle && localIds.erpTitle.toUpperCase() !== cleanNorm) {
      const slugCandidates = Array.from(
        new Set([
          slugify(localIds.erpTitle),
          slugify(extractBaseTitle(localIds.erpTitle, cleanNorm, pSku)),
        ].filter((s) => s && s.length >= 4))
      );
      for (const handle of slugCandidates) {
        for (const domain of domains) {
          try {
            const productRes = await fetch(`${domain}/products/${handle}.js`, { signal: AbortSignal.timeout(6000) });
            if (!productRes.ok) continue;
            const p = await productRes.json();
            if (p && matchesSkuVariant(p)) {
              p._sourceDomain = domain;
              const { priceInfo } = extractShopifyPriceAndMeta(p, cleanNorm);
              if (priceInfo?.preco_sem_promocao > 0) return priceInfo;
            }
          } catch {}
        }
      }
    }
  } catch {}

  // Fallback Mercado Livre quando o produto não está publicado na Shopify
  try {
    const pSku = extractParentSku(clean) || "";
    const mlMeta = await getOrFetchMercadoLivreMetadata(clean, pSku);
    if (mlMeta?.priceInfo?.preco_sem_promocao > 0) {
      return {
        ...mlMeta.priceInfo,
        origem: mlMeta.itemId
          ? `mercadolivre (${mlMeta.itemId})`
          : "mercadolivre",
      };
    }
  } catch (mlErr) {
    console.warn(`  ⚠️ [ML-PRICE] Falha ao consultar preço no Mercado Livre para ${clean}: ${mlErr.message}`);
  }

  return null;
}

