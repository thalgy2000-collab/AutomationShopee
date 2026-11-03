import { existsSync, readdirSync, statSync } from "node:fs";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { resolve, join, basename, dirname } from "node:path";
import { DOWNLOADS_DIR } from "./config.mjs";
import { enquadrar1x1, sharp } from "../../agent1-scraper/image3x4.mjs";

let _cachedSubdirs = null;
function getSubdirs() {
  if (_cachedSubdirs) return _cachedSubdirs;
  const subs = ["", "Planilha", "Revenda", join("Revenda", "Full"), "São Bento", "SaoBento"];
  try {
    if (existsSync(DOWNLOADS_DIR)) {
      const entries = readdirSync(DOWNLOADS_DIR, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.isDirectory() && !subs.includes(entry.name)) {
          subs.push(entry.name);
        }
      }
    }
  } catch {}
  _cachedSubdirs = subs;
  return subs;
}

/**
 * Garante que a imagem esteja estritamente na proporção 1:1 (quadrada, 1200x1200).
 * Se a imagem já for 1:1 ou já existir na subpasta 1x1/, retorna o caminho 1:1.
 * Se a imagem estiver em outra proporção (ex: 3:4), enquadra com fundo inteligente
 * (branco em estúdio ou blur artístico) e salva na subpasta 1x1/ para upload.
 *
 * @param {string} filePath - Caminho físico da imagem no disco
 * @returns {Promise<string>} Caminho da imagem 1:1
 */
export async function ensure1x1Image(filePath) {
  if (!filePath || !existsSync(filePath)) return filePath;

  const dir = dirname(filePath);
  const file = basename(filePath);

  // Se o caminho já for da subpasta 1x1, retorna direto
  if (basename(dir) === "1x1") {
    return filePath;
  }

  // Se já existe a versão na subpasta 1x1, valida proporção e retorna
  const target1x1 = join(dir, "1x1", file);
  if (existsSync(target1x1)) {
    try {
      const meta1x1 = await sharp(target1x1).metadata();
      if (meta1x1.width === meta1x1.height) {
        return target1x1;
      }
    } catch {}
  }

  // Verifica as dimensões da imagem de origem
  try {
    const metaOrig = await sharp(filePath).metadata();
    if (metaOrig.width === metaOrig.height) {
      return filePath;
    }

    // A imagem não é quadrada (ex: é 3:4 ou outra) -> Enquadra em 1:1 (1200x1200)
    const buf = await readFile(filePath);
    const { buffer: buf1x1 } = await enquadrar1x1(buf);
    await mkdir(join(dir, "1x1"), { recursive: true });
    await writeFile(target1x1, buf1x1);
    console.log(`  🖼️ [1:1 Auto-Frame] Foto enquadrada em 1:1 (1200x1200): ${file}`);
    return target1x1;
  } catch (err) {
    console.warn(`  ⚠️ [1:1 Auto-Frame] Falha ao enquadrar ${file} em 1:1: ${err.message}. Mantendo original.`);
    return filePath;
  }
}

/**
 * Normaliza e localiza um arquivo de imagem física no disco de maneira resiliente.
 * Suporta caminhos salvos antigos, divergências de subpastas e barras Windows/Unix.
 * Prioriza automaticamente versões na subpasta 1x1/.
 *
 * @param {string} declaredPath - Caminho declarado no JSON
 * @param {string} [parentSku] - SKU pai opcional para fallback
 * @returns {string|null} Caminho absoluto se existir ou null
 */
export function resolveLocalImage(declaredPath, parentSku = null) {
  if (!declaredPath) return null;

  const clean = declaredPath.replace(/\\/g, "/");
  const fileName = basename(clean);
  const folderName = basename(dirname(clean));

  const subdirs = getSubdirs();

  // Se o caminho declarado for um arquivo que está ou possui versão na subpasta 1x1/
  const direct1x1 = join(dirname(declaredPath), "1x1", fileName);
  if (existsSync(direct1x1)) return resolve(direct1x1);

  // Se o próprio caminho declarado existe (ex: já aponta para 1x1/)
  if (existsSync(declaredPath)) {
    return resolve(declaredPath);
  }

  // 1. Tenta correspondência com folderName/fileName em todas as subpastas conhecidas (prioriza 1x1)
  for (const sub of subdirs) {
    const cand1x1 = join(DOWNLOADS_DIR, sub, folderName, "1x1", fileName);
    if (existsSync(cand1x1)) return resolve(cand1x1);
    const cand3x4 = join(DOWNLOADS_DIR, sub, folderName, "3x4", fileName);
    if (existsSync(cand3x4)) return resolve(cand3x4);
    const cand = join(DOWNLOADS_DIR, sub, folderName, fileName);
    if (existsSync(cand)) return resolve(cand);
  }

  // 2. Tenta com parentSku/fileName (prioriza 1x1)
  if (parentSku) {
    for (const sub of subdirs) {
      const cand1x1 = join(DOWNLOADS_DIR, sub, parentSku, "1x1", fileName);
      if (existsSync(cand1x1)) return resolve(cand1x1);
      const cand3x4 = join(DOWNLOADS_DIR, sub, parentSku, "3x4", fileName);
      if (existsSync(cand3x4)) return resolve(cand3x4);
      const cand = join(DOWNLOADS_DIR, sub, parentSku, fileName);
      if (existsSync(cand)) return resolve(cand);
    }
  }

  // 3. Tenta extrair a parte após downloads/ caso não tenha subpasta
  const dMatch = clean.match(/downloads\/(.+)$/i);
  if (dMatch) {
    const relPart = dMatch[1];
    for (const sub of subdirs) {
      const cand = join(DOWNLOADS_DIR, sub, relPart);
      const cand1x1 = join(dirname(cand), "1x1", basename(cand));
      if (existsSync(cand1x1)) return resolve(cand1x1);
      const cand3x4 = join(dirname(cand), "3x4", basename(cand));
      if (existsSync(cand3x4)) return resolve(cand3x4);
      if (existsSync(cand)) return resolve(cand);
    }
  }

  return null;
}

/**
 * Coleta todos os caminhos válidos de imagens locais para o produto e suas variações.
 *
 * @param {object} product - Objeto de produto do Agente 2
 * @returns {string[]} Lista de caminhos absolutos válidos
 */
export function resolveAllProductImages(product) {
  const images = new Set();
  const sku = product.sku;

  // 1. Imagens declaradas na raiz
  if (Array.isArray(product.imagens)) {
    for (const p of product.imagens) {
      const found = resolveLocalImage(p, sku);
      if (found) images.add(found);
    }
  }

  // 2. Imagens declaradas nas variações
  if (Array.isArray(product.variacoes)) {
    for (const v of product.variacoes) {
      if (Array.isArray(v.imagens)) {
        for (const p of v.imagens) {
          const found = resolveLocalImage(p, sku);
          if (found) images.add(found);
        }
      }
    }
  }

  // 3. Varredura direta em pastas vinculadas aos SKUs
  if (images.size === 0) {
    const targetSkus = [sku, ...(product.variacoes || []).map(v => v.sku)].filter(Boolean);
    const subdirs = getSubdirs();
    for (const s of targetSkus) {
      for (const sub of subdirs) {
        const targetDir = join(DOWNLOADS_DIR, sub, s);
        if (existsSync(targetDir)) {
          try {
            if (statSync(targetDir).isDirectory()) {
              const dir1x1 = join(targetDir, "1x1");
              if (existsSync(dir1x1)) {
                const files1x1 = readdirSync(dir1x1).filter(f => /\.(jpe?g|png|webp)$/i.test(f));
                for (const f of files1x1) {
                  images.add(resolve(join(dir1x1, f)));
                }
              } else {
                const files = readdirSync(targetDir).filter(f => /\.(jpe?g|png|webp)$/i.test(f));
                for (const f of files) {
                  images.add(resolve(join(targetDir, f)));
                }
              }
            }
          } catch {}
        }
      }
    }
  }

  return Array.from(images);
}

/**
 * Resolve a imagem oficial de uma variação (priorizando 01.jpg da própria variação).
 *
 * @param {object} product
 * @param {object} variant
 * @param {string[]} [productImages]
 * @returns {string|null}
 */
export function resolveVariantImage(product, variant, productImages = []) {
  // 1. Primeira foto das imagens da variação
  if (Array.isArray(variant?.imagens) && variant.imagens.length > 0) {
    for (const p of variant.imagens) {
      const found = resolveLocalImage(p, product.sku);
      if (found) return found;
    }
  }

  // 2. Se a variação tem pasta própria no disco, busca a 01.jpg (priorizando subpasta 1x1/)
  if (variant?.sku) {
    const subdirs = getSubdirs();
    for (const sub of subdirs) {
      const targetDir = join(DOWNLOADS_DIR, sub, variant.sku);
      if (existsSync(targetDir)) {
        try {
          const dir1x1 = join(targetDir, "1x1");
          if (existsSync(dir1x1)) {
            const files1x1 = readdirSync(dir1x1).filter(f => /\.(jpe?g|png|webp)$/i.test(f));
            if (files1x1.length > 0) {
              const first1x1 = files1x1.find(f => f.startsWith("01")) || files1x1[0];
              return resolve(join(dir1x1, first1x1));
            }
          }
          const files = readdirSync(targetDir).filter(f => /\.(jpe?g|png|webp)$/i.test(f));
          if (files.length > 0) {
            const first = files.find(f => f.startsWith("01")) || files[0];
            return resolve(join(targetDir, first));
          }
        } catch {}
      }
    }
  }

  // 3. Fallback: primeira foto das imagens do produto geral
  if (productImages && productImages.length > 0) {
    return productImages[0];
  }

  return null;
}
