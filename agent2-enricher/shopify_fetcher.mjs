/**
 * shopify_fetcher.mjs — Busca e Download sob demanda nos 3 sites oficiais da BRK
 * - BRK Fishing (https://brkfishing.com.br)
 * - BRK Agro (https://www.brkagro.com.br)
 * - BRK Motors (https://www.brkmotors.com.br)
 */

import { writeFile, mkdir } from "node:fs/promises";
import { existsSync, readdirSync } from "node:fs";
import { resolve, join } from "node:path";

export const SHOPIFY_DOMAINS = [
  { name: "BRK Fishing", url: "https://brkfishing.com.br" },
  { name: "BRK Agro", url: "https://www.brkagro.com.br" },
  { name: "BRK Motors", url: "https://www.brkmotors.com.br" },
];

const USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

function slugifyShopifyHandle(str) {
  return String(str || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/**
 * Busca produto por SKU ou termo nos 3 sites da BRK
 */
export async function fetchProductFromAnyStore(sku) {
  const cleanSku = String(sku).trim();
  const searchSku = cleanSku.includes("_") ? cleanSku.split("_")[0] : cleanSku;

  for (const store of SHOPIFY_DOMAINS) {
    try {
      const suggestUrl = `${store.url}/search/suggest.json?q=${encodeURIComponent(searchSku)}&resources[type]=product`;
      const res = await fetch(suggestUrl, {
        headers: { "User-Agent": USER_AGENT },
        signal: AbortSignal.timeout(6000),
      });

      if (!res.ok) continue;

      const data = await res.json();
      const products = data?.resources?.results?.products || [];
      if (products.length === 0) continue;

      // Encontrou o produto na loja atual! Busca detalhes completos via handle
      const cand = products[0];
      const handle = cand.handle;
      try {
        const productRes = await fetch(`${store.url}/products/${handle}.js`, {
          headers: { "User-Agent": USER_AGENT },
          signal: AbortSignal.timeout(6000),
        });

        if (productRes.ok) {
          const product = await productRes.json();
          if (product) {
            product._sourceName = store.name;
            product._sourceDomain = store.url;
            return product;
          }
        }
      } catch {}

      // Fallback via coleções quando /products/{handle}.js retorna HTTP 429 (Cloudflare/Shopify)
      const slugs = (Array.isArray(cand.tags) ? cand.tags : [])
        .map(slugifyShopifyHandle)
        .filter(Boolean);
      if (cand.type) {
        const ts = slugifyShopifyHandle(cand.type);
        if (ts && !slugs.includes(ts)) slugs.push(ts);
      }

      for (const slug of slugs) {
        try {
          const colRes = await fetch(`${store.url}/collections/${slug}/products.json?limit=250`, {
            headers: { "User-Agent": USER_AGENT },
            signal: AbortSignal.timeout(8000),
          });
          if (!colRes.ok) continue;
          const colData = await colRes.json();
          const found = (colData?.products || []).find((p) => p.handle === handle || (cand.id && p.id === cand.id));
          if (found) {
            return {
              ...found,
              images: (found.images || []).map((img) => (typeof img === "string" ? img : img?.src || "")).filter(Boolean),
              _sourceName: store.name,
              _sourceDomain: store.url,
            };
          }
        } catch {}
      }

      // Fallback final com os dados do suggest.json
      if (cand.image || cand.featured_image?.url) {
        return {
          id: cand.id,
          title: cand.title,
          handle: cand.handle,
          body_html: cand.body || "",
          images: [cand.image || cand.featured_image?.url],
          variants: [{ sku: cleanSku, price: cand.price, compare_at_price: cand.compare_at_price_max }],
          _sourceName: store.name,
          _sourceDomain: store.url,
        };
      }
    } catch (err) {
      // Continua para o próximo site se der erro ou timeout
    }
  }

  return null;
}

/**
 * Baixa as imagens de um produto da Shopify para um diretório local em alta resolução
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

  for (let i = 0; i < images.length; i++) {
    let rawUrl = images[i];
    let fullUrl = rawUrl.startsWith("//") ? `https:${rawUrl}` : rawUrl;
    // Remove redimensionamento da Shopify para pegar a imagem original máxima
    fullUrl = fullUrl.replace(/(_\d+x\d+|\.compact|\.medium|\.large|\.grande)\./g, ".");

    try {
      const res = await fetch(fullUrl, {
        headers: { "User-Agent": USER_AGENT },
        signal: AbortSignal.timeout(10000),
      });
      if (!res.ok) continue;

      const buffer = Buffer.from(await res.arrayBuffer());
      const fileName = `foto_${String(i + 1).padStart(2, "0")}.jpg`;
      const filePath = join(destDir, fileName);
      await writeFile(filePath, buffer);
      downloadedPaths.push(filePath);
    } catch (err) {
      console.error(`Erro ao baixar imagem ${i + 1} de ${product.title}:`, err.message);
    }
  }

  return downloadedPaths;
}
