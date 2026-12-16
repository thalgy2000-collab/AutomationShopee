import { existsSync, readdirSync, statSync, readFileSync } from "node:fs";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { resolve, join, basename, dirname } from "node:path";
import { DOWNLOADS_DIR } from "./config.mjs";
import { enquadrar3x4, enquadrar1x1, sharp, SHOPEE_3X4_WIDTH, SHOPEE_3X4_HEIGHT } from "../../agent1-scraper/image3x4.mjs";

let _cachedSubdirs = null;
function getSubdirs() {
  if (_cachedSubdirs) return _cachedSubdirs;
  const subs = ["", "Planilha", "Revenda", join("Revenda", "Full"), "São Bento", "SaoBento"];
  try {
    if (existsSync(DOWNLOADS_DIR)) {
      const entries = readdirSync(DOWNLOADS_DIR, { withFileTypes: true });
      for (const entry of entries) {
        if (
          entry.isDirectory() &&
          entry.name !== "originals" &&
          entry.name !== "1x1" &&
          entry.name !== "3x4" &&
          !entry.name.startsWith(".") &&
          !subs.includes(entry.name)
        ) {
          subs.push(entry.name);
        }
      }
    }
  } catch {}
  _cachedSubdirs = subs;
  return subs;
}

/**
 * Garante que a imagem esteja no padrão oficial Shopee 3:4 (900x1200 #FFFFFF) ou 1:1 (1200x1200).
 * Se a imagem já for 900x1200 (3:4) ou 1200x1200 (1:1), retorna o próprio caminho sem recriar.
 * Caso contrário, enquadra no padrão 3:4 (900x1200 #FFFFFF) sem desfoque e sem sombra.
 *
 * @param {string} filePath - Caminho físico da imagem no disco
 * @returns {Promise<string>} Caminho da imagem pronta para upload
 */
export async function ensure1x1Image(filePath) {
  if (!filePath || !existsSync(filePath)) return filePath;

  const dir = dirname(filePath);
  const file = basename(filePath);
  const isAiPhoto =
    /[\\/]ai_model[\\/]/i.test(filePath) ||
    /_ai_\d+\.(?:png|jpe?g|webp)$/i.test(file);

  // Verifica se o arquivo apontado (ou equivalente na raiz/3x4) já é 900x1200 (3:4) ou 1:1
  try {
    const metaOrig = await sharp(filePath).metadata();
    if (
      (metaOrig.width === SHOPEE_3X4_WIDTH && metaOrig.height === SHOPEE_3X4_HEIGHT) ||
      metaOrig.width === metaOrig.height
    ) {
      return filePath;
    }

    const buf = await readFile(filePath);
    const outJpgFile = /\.(?:png|webp|jpe?g)$/i.test(file)
      ? file.replace(/\.(?:png|webp|jpe?g)$/i, ".jpg")
      : `${file}.jpg`;
    const target3x4 = basename(dir) === "3x4"
      ? join(dir, outJpgFile)
      : join(dir, "3x4", outJpgFile);

    let outBuf;
    if (isAiPhoto) {
      outBuf = await sharp(buf)
        .rotate()
        .resize(SHOPEE_3X4_WIDTH, SHOPEE_3X4_HEIGHT, {
          fit: "cover",
          position: "north",
          kernel: sharp.kernel.lanczos3,
        })
        .jpeg({ quality: 92, mozjpeg: true })
        .toBuffer();
      console.log(`  🖼️ [3:4 IA Full-Bleed] Foto humanizada enquadrada em 900x1200 (.jpg): ${outJpgFile}`);
    } else {
      const framed = await enquadrar3x4(buf);
      outBuf = framed.buffer;
      console.log(`  🖼️ [3:4 Auto-Frame] Foto enquadrada em 3:4 (900x1200 #FFFFFF): ${outJpgFile}`);
    }

    await mkdir(dirname(target3x4), { recursive: true });
    await writeFile(target3x4, outBuf);
    return target3x4;
  } catch (err) {
    console.warn(`  ⚠️ [Auto-Frame] Falha ao validar/enquadrar ${file}: ${err.message}. Mantendo original.`);
    return filePath;
  }
}

/**
 * Normaliza e localiza um arquivo de imagem física no disco de maneira resiliente.
 * Suporta caminhos salvos antigos, divergências de subpastas e barras Windows/Unix.
 * Prioriza a foto 900x1200 (3:4 #FFFFFF) na raiz do SKU ou em 3x4/.
 *
 * @param {string} declaredPath - Caminho declarado no JSON
 * @param {string} [parentSku] - SKU pai opcional para fallback
 * @returns {string|null} Caminho absoluto se existir ou null
 */
export function resolveLocalImage(declaredPath, parentSku = null) {
  if (!declaredPath) return null;

  const clean = declaredPath.replace(/\\/g, "/");
  const fileName = basename(clean);
  const rawDirName = basename(dirname(clean));
  const folderName = (rawDirName === "1x1" || rawDirName === "3x4" || rawDirName === "originals")
    ? basename(dirname(dirname(clean)))
    : rawDirName;

  const subdirs = getSubdirs();

  // Se o caminho declarado apontava para 1x1/01.jpg mas existe 01.jpg na raiz do SKU (900x1200 3:4), prioriza a raiz
  if (rawDirName === "1x1" || rawDirName === "3x4") {
    const parentRootCandidate = join(dirname(dirname(declaredPath)), fileName);
    if (existsSync(parentRootCandidate)) return resolve(parentRootCandidate);
  }

  // Se o próprio caminho declarado existe na raiz do SKU
  if (existsSync(declaredPath)) {
    return resolve(declaredPath);
  }

  // 1. Tenta correspondência com folderName/fileName em todas as subpastas conhecidas (prioriza raiz 900x1200, depois 3x4/, depois 1x1/, depois originals/)
  for (const sub of subdirs) {
    const cand = join(DOWNLOADS_DIR, sub, folderName, fileName);
    if (existsSync(cand)) return resolve(cand);
    const cand3x4 = join(DOWNLOADS_DIR, sub, folderName, "3x4", fileName);
    if (existsSync(cand3x4)) return resolve(cand3x4);
    const cand1x1 = join(DOWNLOADS_DIR, sub, folderName, "1x1", fileName);
    if (existsSync(cand1x1)) return resolve(cand1x1);
    const candOrig = join(DOWNLOADS_DIR, sub, folderName, "originals", fileName);
    if (existsSync(candOrig)) return resolve(candOrig);
  }

  // 2. Tenta com parentSku/fileName (prioriza raiz 900x1200, depois 3x4/, depois 1x1/, depois originals/)
  if (parentSku) {
    for (const sub of subdirs) {
      const cand = join(DOWNLOADS_DIR, sub, parentSku, fileName);
      if (existsSync(cand)) return resolve(cand);
      const cand3x4 = join(DOWNLOADS_DIR, sub, parentSku, "3x4", fileName);
      if (existsSync(cand3x4)) return resolve(cand3x4);
      const cand1x1 = join(DOWNLOADS_DIR, sub, parentSku, "1x1", fileName);
      if (existsSync(cand1x1)) return resolve(cand1x1);
      const candOrig = join(DOWNLOADS_DIR, sub, parentSku, "originals", fileName);
      if (existsSync(candOrig)) return resolve(candOrig);
    }
  }

  // 3. Tenta extrair a parte após downloads/ caso não tenha subpasta
  const dMatch = clean.match(/downloads\/(.+)$/i);
  if (dMatch) {
    const relPart = dMatch[1];
    for (const sub of subdirs) {
      const cand = join(DOWNLOADS_DIR, sub, relPart);
      if (existsSync(cand)) return resolve(cand);
      const cand3x4 = join(dirname(cand), "3x4", basename(cand));
      if (existsSync(cand3x4)) return resolve(cand3x4);
      const cand1x1 = join(dirname(cand), "1x1", basename(cand));
      if (existsSync(cand1x1)) return resolve(cand1x1);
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
  const subdirs = getSubdirs();

  // 0. Inclui fotos ambientadas IA em ai_model/approved/ e diretamente em ai_model/ (exceto rejeitadas/falhas)
  const targetSkusForAi = [sku, ...(product.variacoes || []).map(v => v.sku)].filter(Boolean);
  const addedAiFiles = new Set();
  for (const s of targetSkusForAi) {
    for (const sub of subdirs) {
      const aiBaseDir = join(DOWNLOADS_DIR, sub, s, "ai_model");
      const approvedDir = join(aiBaseDir, "approved");
      if (existsSync(approvedDir)) {
        try {
          const afs = readdirSync(approvedDir).filter(f => /\.(jpe?g|png|webp)$/i.test(f)).sort();
          for (const f of afs) {
            const lower = f.toLowerCase();
            if (addedAiFiles.has(lower)) continue;
            addedAiFiles.add(lower);
            images.add(resolve(join(approvedDir, f)));
          }
        } catch {}
      }

      if (existsSync(aiBaseDir)) {
        try {
          const blockedAiFiles = new Set();
          const manifestPath = join(aiBaseDir, "ai_manifest.json");
          if (existsSync(manifestPath)) {
            try {
              const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
              if (Array.isArray(manifest?.images)) {
                for (const item of manifest.images) {
                  if (item?.file && (item.status === "rejeitada" || item.status === "falha")) {
                    blockedAiFiles.add(String(item.file).toLowerCase());
                  }
                }
              }
            } catch {}
          }

          const rawAiFiles = readdirSync(aiBaseDir)
            .filter(f => /\.(jpe?g|png|webp)$/i.test(f))
            .sort();
          for (const f of rawAiFiles) {
            const lower = f.toLowerCase();
            if (addedAiFiles.has(lower) || blockedAiFiles.has(lower)) continue;
            const fullCandidate = join(aiBaseDir, f);
            try {
              if (!statSync(fullCandidate).isFile()) continue;
            } catch {
              continue;
            }
            addedAiFiles.add(lower);
            images.add(resolve(fullCandidate));
          }
        } catch {}
      }
    }
  }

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

  // 3. Varredura direta em pastas vinculadas aos SKUs (prioriza raiz 900x1200 3:4 #FFFFFF)
  if (images.size === 0) {
    const targetSkus = [sku, ...(product.variacoes || []).map(v => v.sku)].filter(Boolean);
    const subdirs = getSubdirs();
    for (const s of targetSkus) {
      for (const sub of subdirs) {
        const targetDir = join(DOWNLOADS_DIR, sub, s);
        if (existsSync(targetDir)) {
          try {
            if (statSync(targetDir).isDirectory()) {
              const files = readdirSync(targetDir).filter(f => /\.(jpe?g|png|webp)$/i.test(f)).sort();
              if (files.length > 0) {
                for (const f of files) {
                  images.add(resolve(join(targetDir, f)));
                }
              } else {
                const dir3x4 = join(targetDir, "3x4");
                if (existsSync(dir3x4)) {
                  const files3x4 = readdirSync(dir3x4).filter(f => /\.(jpe?g|png|webp)$/i.test(f)).sort();
                  for (const f of files3x4) {
                    images.add(resolve(join(dir3x4, f)));
                  }
                }
              }
            }
          } catch {}
        }
      }
    }
  }

  return filterExcludedImages(Array.from(images), product);
}

/**
 * Filtra imagens excluídas pelo operador no card interativo (`product.excluded_images`),
 * garantindo pelo menos 1 imagem de fallback caso todas tenham sido desmarcadas acidentalmente.
 */
export function filterExcludedImages(imgList, productOrExcluded) {
  if (!Array.isArray(imgList) || imgList.length === 0) return [];
  const excludedRaw = Array.isArray(productOrExcluded)
    ? productOrExcluded
    : (Array.isArray(productOrExcluded?.excluded_images) ? productOrExcluded.excluded_images : []);
  if (excludedRaw.length === 0) return imgList;

  const excludedSet = new Set(
    excludedRaw
      .map(item => basename(String(item || "").replace(/\\/g, "/")).toLowerCase())
      .filter(Boolean)
  );
  if (excludedSet.size === 0) return imgList;

  const filtered = imgList.filter(imgPath => {
    const base = basename(String(imgPath || "").replace(/\\/g, "/")).toLowerCase();
    return !excludedSet.has(base);
  });

  return filtered.length > 0 ? filtered : [imgList[0]];
}

/**
 * Resolve a imagem oficial de uma variação (priorizando 01.jpg 900x1200 na raiz da própria variação).
 *
 * @param {object} product
 * @param {object} variant
 * @param {string[]} [productImages]
 * @returns {string|null}
 */
export function resolveVariantImage(product, variant, productImages = []) {
  const excludedSet = new Set(
    (Array.isArray(product?.excluded_images) ? product.excluded_images : [])
      .map(item => basename(String(item || "").replace(/\\/g, "/")).toLowerCase())
      .filter(Boolean)
  );
  const isAllowed = (p) => !p || !excludedSet.has(basename(String(p).replace(/\\/g, "/")).toLowerCase());

  // 1. Primeira foto das imagens da variação (que não tenha sido excluída)
  if (Array.isArray(variant?.imagens) && variant.imagens.length > 0) {
    for (const p of variant.imagens) {
      const found = resolveLocalImage(p, product.sku);
      if (found && isAllowed(found)) return found;
    }
  }

  // 2. Se a variação tem pasta própria no disco, busca a 01.jpg na raiz (900x1200 3:4 #FFFFFF)
  if (variant?.sku) {
    const subdirs = getSubdirs();
    for (const sub of subdirs) {
      const targetDir = join(DOWNLOADS_DIR, sub, variant.sku);
      if (existsSync(targetDir)) {
        try {
          const files = readdirSync(targetDir)
            .filter(f => /\.(jpe?g|png|webp)$/i.test(f) && !excludedSet.has(f.toLowerCase()))
            .sort();
          if (files.length > 0) {
            const first = files.find(f => f.startsWith("01")) || files[0];
            return resolve(join(targetDir, first));
          }
          const dir3x4 = join(targetDir, "3x4");
          if (existsSync(dir3x4)) {
            const files3x4 = readdirSync(dir3x4)
              .filter(f => /\.(jpe?g|png|webp)$/i.test(f) && !excludedSet.has(f.toLowerCase()))
              .sort();
            if (files3x4.length > 0) {
              const first3x4 = files3x4.find(f => f.startsWith("01")) || files3x4[0];
              return resolve(join(dir3x4, first3x4));
            }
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
