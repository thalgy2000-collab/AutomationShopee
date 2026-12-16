/**
 * shopify_fetcher.mjs — Busca e Download sob demanda nos 3 sites oficiais da BRK
 * - BRK Fishing (https://brkfishing.com.br)
 * - BRK Agro (https://www.brkagro.com.br)
 * - BRK Motors (https://www.brkmotors.com.br)
 */

import { writeFile, mkdir } from "node:fs/promises";
import { existsSync, readdirSync } from "node:fs";
import { resolve, join, basename } from "node:path";
import sharp from "sharp";
import { extractParentSku, extractBaseTitle } from "./grouping.mjs";
import {
  getOrFetchMercadoLivreMetadata,
  enrichSkuIdentifiersFromLocalCsvs,
} from "../agent1-scraper/mercadolivre.mjs";
import { extractShopifyPriceAndMeta } from "../agent1-scraper/scraper.mjs";

export const SHOPIFY_DOMAINS = [
  { name: "BRK Fishing", url: "https://brkfishing.com.br" },
  { name: "BRK Agro", url: "https://www.brkagro.com.br" },
  { name: "BRK Motors", url: "https://www.brkmotors.com.br" },
];

const USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

function isShopifyOrBrkUrl(url) {
  return /cdn\.shopify\.com|\/cdn\/shop\/|brkfishing\.com\.br|brkagro\.com\.br|brkmotors\.com\.br/i.test(String(url || ""));
}

function slugifyShopifyHandle(str) {
  return String(str || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function normalizeSkuForMatch(s) {
  return String(s || "")
    .trim()
    .toUpperCase()
    .replace(/_(?:FULL|PADRAO|PADRÃO|STANDARD|SHOPEE|ML|MAGIS5|BRK|OUT|OUTLET)$/i, "");
}

function productMatchesTargetSku(product, cleanUpper, normTargetParent) {
  if (!product || !Array.isArray(product.variants)) return false;
  return product.variants.some((v) => {
    const vSku = String(v?.sku || "").trim().toUpperCase();
    const vSkuClean = normalizeSkuForMatch(vSku);
    const vBar = String(v?.barcode || "").trim().toUpperCase();
    const vParent = normalizeSkuForMatch(extractParentSku(vSkuClean));
    return (
      vSku === cleanUpper ||
      vSkuClean === cleanUpper ||
      (vBar && vBar === cleanUpper) ||
      (vParent && vParent === normTargetParent)
    );
  });
}

/**
 * Busca produto por SKU (com verificação estrita de variante + fallback por slug `.js` para itens sem estoque) nos 3 sites da BRK
 */
export async function fetchProductFromAnyStore(sku, rawTitle = "") {
  const cleanSku = String(sku || "").trim();
  const cleanUpper = normalizeSkuForMatch(cleanSku);
  const normTargetParent = normalizeSkuForMatch(extractParentSku(cleanUpper, rawTitle) || cleanSku);
  const searchTerms = Array.from(new Set([normTargetParent, cleanUpper].filter(Boolean)));

  for (const searchTerm of searchTerms) {
    for (const store of SHOPIFY_DOMAINS) {
      try {
        const suggestUrl = `${store.url}/search/suggest.json?q=${encodeURIComponent(searchTerm)}&resources[type]=product`;
        const res = await fetch(suggestUrl, {
          headers: { Accept: "application/json" },
          signal: AbortSignal.timeout(6000),
        });

        if (!res.ok) continue;

        const data = await res.json();
        const products = (data?.resources?.results?.products || []).slice(0, 5);
        if (products.length === 0) continue;

        for (const cand of products) {
          const handle = cand?.handle;
          if (!handle) continue;

          try {
            const productRes = await fetch(`${store.url}/products/${handle}.js`, {
              headers: { Accept: "application/json" },
              signal: AbortSignal.timeout(6000),
            });

            if (productRes.ok) {
              const product = await productRes.json();
              if (product && productMatchesTargetSku(product, cleanUpper, normTargetParent)) {
                product.images = (product.images || [])
                  .map((img) => (typeof img === "string" ? img : img?.src || img?.url || ""))
                  .filter(Boolean);
                product._source = "shopify";
                product._sourceName = store.name;
                product._sourceDomain = store.url;
                return product;
              }
              continue;
            }
          } catch {}

          // Fallback via coleções quando /products/{handle}.js retorna HTTP 429 (Cloudflare/Shopify)
          const ignoredTagPattern = /bling|tiny|sankhya|magis|ajustar|estoque|promocao|promo|full|outlet|^c0\d+/i;
          const slugs = (Array.isArray(cand.tags) ? cand.tags : [])
            .filter((t) => !ignoredTagPattern.test(String(t)))
            .map(slugifyShopifyHandle)
            .filter(Boolean);
          if (cand.type) {
            const ts = slugifyShopifyHandle(cand.type);
            if (ts && !slugs.includes(ts)) slugs.push(ts);
          }

          for (const slug of slugs) {
            try {
              await new Promise((r) => setTimeout(r, 450));
              const colRes = await fetch(`${store.url}/collections/${slug}/products.json?limit=250`, {
                headers: { Accept: "application/json" },
                signal: AbortSignal.timeout(8000),
              });
              if (!colRes.ok) continue;
              const colData = await colRes.json();
              const found = (colData?.products || []).find((p) => p.handle === handle || (cand.id && p.id === cand.id));
              if (found && productMatchesTargetSku(found, cleanUpper, normTargetParent)) {
                return {
                  ...found,
                  images: (found.images || []).map((img) => (typeof img === "string" ? img : img?.src || "")).filter(Boolean),
                  _source: "shopify",
                  _sourceName: store.name,
                  _sourceDomain: store.url,
                };
              }
            } catch {}
          }
        }
      } catch {
        // Continua para o próximo site se der erro ou timeout
      }
    }
  }

  // Fallback direto por slug `/products/{handle}.js` para itens sem estoque omitidos pela busca da Shopify
  let titleForHandle = String(rawTitle || "").trim();
  if (!titleForHandle || titleForHandle.toUpperCase() === cleanUpper) {
    try {
      const localIds = await enrichSkuIdentifiersFromLocalCsvs(cleanUpper, { sku: cleanUpper, titulo_bruto: titleForHandle });
      if (localIds?.erpTitle && localIds.erpTitle.toUpperCase() !== cleanUpper) {
        titleForHandle = localIds.erpTitle;
      }
    } catch {}
  }

  if (titleForHandle && titleForHandle.toUpperCase() !== cleanUpper) {
    const slugCandidates = Array.from(
      new Set(
        [
          slugifyShopifyHandle(titleForHandle),
          slugifyShopifyHandle(extractBaseTitle(titleForHandle, cleanUpper, normTargetParent)),
          titleForHandle.includes(" - ") ? slugifyShopifyHandle(titleForHandle.split(/\s+-\s+/)[0]) : "",
        ].filter((s) => s && s.length >= 4)
      )
    );
    for (const handle of slugCandidates) {
      for (const store of SHOPIFY_DOMAINS) {
        try {
          const productRes = await fetch(`${store.url}/products/${handle}.js`, {
            headers: { Accept: "application/json" },
            signal: AbortSignal.timeout(6000),
          });
          if (!productRes.ok) continue;
          const product = await productRes.json();
          if (product && productMatchesTargetSku(product, cleanUpper, normTargetParent)) {
            product.images = (product.images || [])
              .map((img) => (typeof img === "string" ? img : img?.src || img?.url || ""))
              .filter(Boolean);
            product._source = "shopify";
            product._sourceName = store.name;
            product._sourceDomain = store.url;
            return product;
          }
        } catch {}
      }
    }
  }

  // Fallback automático para o anúncio oficial da BRK no Mercado Livre quando não existir na Shopify
  try {
    const parentSku = normTargetParent || cleanUpper;
    const mlMeta = await getOrFetchMercadoLivreMetadata(cleanSku, parentSku);
    if (mlMeta && Array.isArray(mlMeta.images) && mlMeta.images.length > 0) {
      return {
        id: mlMeta.itemId || cleanSku,
        title: mlMeta.title || cleanSku,
        description: mlMeta.description || "",
        body_html: mlMeta.description || "",
        attributes: mlMeta.attributes || {},
        brand: mlMeta.brand || "",
        model: mlMeta.model || "",
        priceInfo: mlMeta.priceInfo || null,
        images: mlMeta.images,
        variants:
          Array.isArray(mlMeta.variants) && mlMeta.variants.length > 0
            ? mlMeta.variants
            : [
                {
                  sku: cleanSku,
                  title: "Padrão",
                  price: mlMeta.priceInfo?.preco_atual || null,
                  compare_at_price: mlMeta.priceInfo?.em_promocao
                    ? mlMeta.priceInfo.preco_sem_promocao
                    : null,
                },
              ],
        _source: "mercadolivre",
        _sourceName: `Mercado Livre (${mlMeta.itemId || "BRK Oficial"})`,
        _sourceDomain: "mercadolivre.com.br",
        _itemId: mlMeta.itemId || null,
        _sourceUrl: mlMeta.url || null,
        _seller: mlMeta.seller || "BRK",
      };
    }
  } catch (mlErr) {
    console.warn(`  ⚠️ [ML-FETCHER] Falha no fallback Mercado Livre para ${cleanSku}: ${mlErr.message}`);
  }

  return null;
}

/**
 * Baixa as imagens de um produto (Shopify ou Mercado Livre) para um diretório local em alta resolução
 */
export async function downloadProductImages(product, destDir, maxImages = 6) {
  await mkdir(destDir, { recursive: true });

  // Se a pasta já tiver imagens baixadas, reaproveita
  if (existsSync(destDir)) {
    const existing = readdirSync(destDir).filter((f) => /\.(jpe?g|png|webp)$/i.test(f));
    if (existing.length > 0) {
      return existing.map((f) => join(destDir, f));
    }
  }

  const images = (product.images || []).slice(0, maxImages);
  const downloadedPaths = [];
  const savedFileNames = [];
  const savedUrls = [];

  for (let i = 0; i < images.length; i++) {
    const rawImg = images[i];
    let rawUrl = typeof rawImg === "string" ? rawImg : rawImg?.src || "";
    if (!rawUrl) continue;
    let fullUrl = rawUrl.startsWith("//") ? `https:${rawUrl}` : rawUrl;
    // Remove redimensionamento da Shopify para pegar a imagem original máxima
    fullUrl = fullUrl.replace(/(_\d+x\d+|\.compact|\.medium|\.large|\.grande)\./g, ".");

    try {
      const baseHeaders = { Accept: "image/avif,image/webp,image/apng,image/*,*/*;q=0.8" };
      if (!isShopifyOrBrkUrl(fullUrl)) {
        baseHeaders["User-Agent"] = USER_AGENT;
      }
      let res = await fetch(fullUrl, {
        headers: baseHeaders,
        signal: AbortSignal.timeout(10000),
      });
      if (res.status === 403 && baseHeaders["User-Agent"]) {
        res = await fetch(fullUrl, {
          headers: { Accept: "image/avif,image/webp,image/apng,image/*,*/*;q=0.8" },
          signal: AbortSignal.timeout(10000),
        });
      }
      if (!res.ok) continue;

      const rawBuffer = Buffer.from(await res.arrayBuffer());
      const jpgBuffer = await sharp(rawBuffer).jpeg({ quality: 92 }).toBuffer();
      const fileName = `${String(i + 1).padStart(2, "0")}.jpg`;
      const filePath = join(destDir, fileName);
      await writeFile(filePath, jpgBuffer);
      downloadedPaths.push(filePath);
      savedFileNames.push(fileName);
      savedUrls.push(fullUrl);
    } catch (err) {
      console.error(`Erro ao baixar imagem ${i + 1} de ${product.title}:`, err.message);
    }
  }

  if (downloadedPaths.length > 0) {
    const manifestPath = join(destDir, "fonte.json");
    if (!existsSync(manifestPath)) {
      const skuName = basename(destDir);
      const isMl = product._source === "mercadolivre";
      const shopifyRichMeta = !isMl ? extractShopifyPriceAndMeta(product, skuName) : null;
      const manifestPayload = {
        sku: skuName,
        parentSku: skuName,
        fonte: isMl ? "mercadolivre" : "shopify",
        dominio: isMl
          ? "mercadolivre.com.br"
          : String(product._sourceDomain || "brkfishing.com.br").replace(/^https?:\/\//i, "").replace(/^www\./i, ""),
        itemId: product._itemId || null,
        url: product._sourceUrl || (product.handle && product._sourceDomain ? `${product._sourceDomain}/products/${product.handle}` : null),
        resolvedUrl: product._sourceUrl || null,
        vendedor: product._seller || "BRK",
        tituloAnuncio: product.title || skuName,
        preco: product.priceInfo || shopifyRichMeta?.priceInfo || null,
        descricaoAnuncio: isMl ? (product.description ?? "") : (shopifyRichMeta?.description ?? ""),
        atributosAnuncio: product.attributes ?? shopifyRichMeta?.attributes ?? {},
        marcaAnuncio: product.brand || product.vendor || null,
        modeloAnuncio: product.model || null,
        revisarFotos: isMl,
        qtdFotosSalvas: downloadedPaths.length,
        imagensOriginais: savedUrls,
        arquivosSalvos: savedFileNames,
        coletadoEm: new Date().toISOString(),
      };
      await writeFile(manifestPath, JSON.stringify(manifestPayload, null, 2), "utf-8").catch((err) => {
        console.warn(`  ⚠️ [FETCHER] Falha ao gravar fonte.json em ${destDir}: ${err.message}`);
      });
    }
  }

  return downloadedPaths;
}
