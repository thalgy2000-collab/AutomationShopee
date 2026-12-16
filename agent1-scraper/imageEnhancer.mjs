import sharp from 'sharp';
import fs from 'fs';
import path from 'path';
import {
  enquadrar3x4,
  enquadrar1x1,
  validateFramedProductImage,
  FRAME_CONFIG,
  REFRAME_MANIFEST_FILENAME,
} from './image3x4.mjs';

/**
 * 🎨 Leonardo Da Vinci — Módulo de Pós-Processamento Fotográfico (Estúdio & Realismo)
 *
 * Responsabilidades:
 * 1. Backup obrigatório e imutável das fotos originais em subpasta `originals/` antes de qualquer edição.
 * 2. Idempotência via manifesto `.leonardo_manifest.json` para nunca recomprimir/degradar fotos já tratadas.
 * 3. Conformidade Shopee: saída JPG (MozJPEG 94%, 4:4:4), 900x1200 (3:4) na raiz e 3x4/, e 1200x1200 em 1x1/.
 * 4. Preservação estrita do fundo #FFFFFF (255,255,255): nitidez aplicada apenas nos pixels internos da camisa,
 *    sem normalize global e sem halo nas bordas.
 */

export const DEFAULT_STUDIO_PROFILE = 'sharp-studio';
export const MANIFEST_FILENAME = '.leonardo_manifest.json';
export const ORIGINALS_DIRNAME = 'originals';
export const SHOPEE_DIMENSION = 1200;
export const SHOPEE_3X4_W = FRAME_CONFIG.width3x4;
export const SHOPEE_3X4_H = FRAME_CONFIG.height3x4;

const studioProfiles = new Map();

export function registerStudioProfile(profileName, handler) {
  if (!profileName || typeof handler !== 'function') {
    throw new Error('registerStudioProfile requer nome válido e função handler.');
  }
  studioProfiles.set(profileName, handler);
}

/**
 * Aplica nitidez adaptativa exclusivamente na região interna do produto,
 * mantendo 100% dos pixels de fundo e a borda de transição em #FFFFFF puro (255,255,255) sem halo.
 */
async function sharpenProductPreservingPureWhiteBg(framedBuffer, quality = FRAME_CONFIG.jpegQuality, options = {}) {
  const preserveStudioGrayBg = Boolean(options.preserveStudioGrayBg);
  const { data: baseRaw, info } = await sharp(framedBuffer)
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const w = info.width;
  const h = info.height;
  const c = info.channels;

  // Gera versão levemente nítida (sem normalize e sem alterar brilho do branco)
  const { data: sharpRaw } = await sharp(framedBuffer)
    .removeAlpha()
    .sharpen({
      sigma: 0.9,
      m1: 0.5,
      m2: 2.0,
      x1: 3.0,
      y2: 8.0,
      y3: 15.0,
    })
    .raw()
    .toBuffer({ resolveWithObject: true });

  // Identifica máscara de fundo branco (qualquer pixel com R,G,B >= 250)
  const isBg = new Uint8Array(w * h);
  for (let i = 0, p = 0; i < baseRaw.length; i += c, p++) {
    if (baseRaw[i] >= 250 && baseRaw[i + 1] >= 250 && baseRaw[i + 2] >= 250) {
      isBg[p] = 1;
    }
  }

  const outRaw = Buffer.from(baseRaw);

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = y * w + x;
      const i = p * c;

      // Se for fundo branco puro na imagem enquadrada, garante exatamente 255,255,255 (exceto quando preservando gradiente cinza de estúdio)
      if (isBg[p] === 1) {
        if (!preserveStudioGrayBg && baseRaw[i] >= 252 && baseRaw[i + 1] >= 252 && baseRaw[i + 2] >= 252) {
          outRaw[i] = 255;
          outRaw[i + 1] = 255;
          outRaw[i + 2] = 255;
        }
        continue;
      }

      // Verifica se está a pelo menos 2px de distância do fundo branco para evitar halo de sharpen na silhueta
      let nearBg = false;
      for (let dy = -2; dy <= 2 && !nearBg; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= h) {
          nearBg = true;
          break;
        }
        for (let dx = -2; dx <= 2; dx++) {
          const nx = x + dx;
          if (nx < 0 || nx >= w || isBg[ny * w + nx] === 1) {
            nearBg = true;
            break;
          }
        }
      }

      if (!nearBg) {
        // Aplica nitidez suave mantendo fidelidade de cor (diferença limitada a ±4 por canal)
        for (let ch = 0; ch < 3; ch++) {
          const origV = baseRaw[i + ch];
          const sharpV = sharpRaw[i + ch];
          const delta = Math.max(-4, Math.min(4, sharpV - origV));
          outRaw[i + ch] = Math.max(0, Math.min(255, Math.round(origV + delta * 0.5)));
        }
      }
    }
  }

  return await sharp(outRaw, { raw: { width: w, height: h, channels: c } })
    .jpeg({
      quality,
      chromaSubsampling: '4:4:4',
      mozjpeg: true,
    })
    .toBuffer();
}

async function applySharpStudioProfile(pipeline, metadata, options = {}) {
  const inputBuffer = await pipeline.toBuffer();
  const is1x1Target = Boolean(options.is1x1Target);
  const fileName = options.fileName || '';

  const framed = is1x1Target
    ? await enquadrar1x1(inputBuffer, { fileName, quality: FRAME_CONFIG.jpegQuality })
    : await enquadrar3x4(inputBuffer, { fileName, quality: FRAME_CONFIG.jpegQuality });

  const preserveStudioGrayBg =
    framed.modeUsed === 'studio_gray_preserved' ||
    framed.modeUsed === 'fallback_complex_scene_review';

  const enhancedBuf = await sharpenProductPreservingPureWhiteBg(
    framed.buffer,
    FRAME_CONFIG.jpegQuality,
    { preserveStudioGrayBg }
  );
  return {
    buffer: enhancedBuf,
    framedInfo: framed,
  };
}

studioProfiles.set(DEFAULT_STUDIO_PROFILE, applySharpStudioProfile);

function loadManifest(dirPath) {
  const manifestPath = path.join(dirPath, MANIFEST_FILENAME);
  try {
    if (fs.existsSync(manifestPath)) {
      const raw = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      if (raw && typeof raw === 'object' && raw.files && typeof raw.files === 'object') {
        return raw;
      }
    }
  } catch {}
  return { version: 2, updatedAt: null, files: {} };
}

function saveManifest(dirPath, manifest) {
  const manifestPath = path.join(dirPath, MANIFEST_FILENAME);
  try {
    manifest.updatedAt = new Date().toISOString();
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
  } catch {}
}

/**
 * Verifica se a pasta do SKU foi baixada originalmente da Shopify via `fonte.json`.
 */
function isShopifySkuDir(skuDirPath) {
  if (!skuDirPath) return false;
  try {
    const fontePath = path.join(skuDirPath, 'fonte.json');
    if (!fs.existsSync(fontePath)) return false;
    const data = JSON.parse(fs.readFileSync(fontePath, 'utf8'));
    return String(data?.fonte || '').trim().toLowerCase() === 'shopify';
  } catch {
    return false;
  }
}

/**
 * Verifica se a pasta do SKU é de camisa/vestuário (Shopify, Mercado Livre ou qualquer outra fonte),
 * para preservar o enquadramento 1200x1200 full-fill (~95% do quadro) na raiz e em 1x1/.
 */
function isShirtSkuDir(skuDirPath) {
  if (!skuDirPath) return false;
  const folderName = path.basename(skuDirPath);
  if (/^(?:C0\d|CAX|FUSION|CBT|CMB|APC|ADV|HYB|CCP)/i.test(folderName)) {
    return true;
  }
  try {
    const fontePath = path.join(skuDirPath, 'fonte.json');
    if (fs.existsSync(fontePath)) {
      const data = JSON.parse(fs.readFileSync(fontePath, 'utf8'));
      const text = `${data?.titulo || ''} ${data?.sku || ''} ${data?.modelo || ''} ${data?.categoria || ''}`;
      if (/\b(?:camisa|camiseta|baby\s*look|manga\s*(?:longa|curta)|regata|polo|blusa)\b/i.test(text)) {
        return true;
      }
    }
  } catch {}
  return false;
}

function shouldKeepRoot1x1(skuDirPath) {
  return isShopifySkuDir(skuDirPath) || isShirtSkuDir(skuDirPath);
}

/**
 * Garante que a foto original seja copiada para `<dir>/originals/<filename>` antes de qualquer alteração.
 * Nunca sobrescreve um backup já existente em `originals/` para preservar a foto 100% original.
 */
function ensureOriginalBackup(inputPath) {
  const dir = path.dirname(inputPath);
  const fileName = path.basename(inputPath);
  const originalsDir = path.join(dir, ORIGINALS_DIRNAME);
  if (!fs.existsSync(originalsDir)) {
    fs.mkdirSync(originalsDir, { recursive: true });
  }
  const backupPath = path.join(originalsDir, fileName);
  if (!fs.existsSync(backupPath)) {
    fs.copyFileSync(inputPath, backupPath);
  }
  return backupPath;
}

/**
 * Verifica se a imagem já foi tratada anteriormente (idempotência).
 */
export function isImageAlreadyEnhanced(inputPath, profile = DEFAULT_STUDIO_PROFILE) {
  try {
    if (!fs.existsSync(inputPath)) return false;
    const dir = path.dirname(inputPath);
    const fileName = path.basename(inputPath);
    const stat = fs.statSync(inputPath);
    const manifest = loadManifest(dir);
    const entry = manifest.files[fileName];
    if (!entry || !entry.enhanced) return false;
    if (entry.profile && entry.profile !== profile) return false;
    if (entry.sizeAfter === stat.size) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Melhora e enquadra uma imagem de produto preservando fundo #FFFFFF puro e 100% de fidelidade da camisa.
 */
export async function enhanceImage(inputPath, outputPath = null, options = {}) {
  try {
    if (!fs.existsSync(inputPath)) {
      return { success: false, error: 'File not found' };
    }

    const targetOut = outputPath || inputPath;
    const profileName = options.profile || DEFAULT_STUDIO_PROFILE;
    const profileHandler = studioProfiles.get(profileName) || applySharpStudioProfile;
    const parentFolder = path.basename(path.dirname(targetOut));
    const is1x1Target = Boolean(
      options.is1x1Target ||
      parentFolder === '1x1' ||
      (parentFolder !== '3x4' && shouldKeepRoot1x1(path.dirname(targetOut)))
    );

    if (!options.force && targetOut === inputPath && isImageAlreadyEnhanced(inputPath, profileName)) {
      const targetW = is1x1Target ? SHOPEE_DIMENSION : SHOPEE_3X4_W;
      const targetH = is1x1Target ? SHOPEE_DIMENSION : SHOPEE_3X4_H;
      const manifest = loadManifest(path.dirname(inputPath));
      const entry = manifest.files[path.basename(inputPath)] || {};
      let isValidExisting = false;
      if (entry.modeUsed === 'studio_gray_preserved') {
        const metaExisting = await sharp(inputPath).metadata().catch(() => null);
        isValidExisting = Boolean(metaExisting && metaExisting.width === targetW && metaExisting.height === targetH);
      } else {
        const check = await validateFramedProductImage(inputPath, {
          width: targetW,
          height: targetH,
          fullFill1x1: is1x1Target,
          bottomAnchored: Boolean(entry.bottomAnchored),
        });
        isValidExisting = check.valid;
      }
      if (isValidExisting) {
        const stat = fs.statSync(inputPath);
        return {
          success: true,
          skipped: true,
          sizeBefore: entry.sizeBefore || stat.size,
          sizeAfter: stat.size,
          dimensions: entry.dimensions || `${targetW}x${targetH}`,
          profile: profileName,
          modeUsed: entry.modeUsed || null,
          needsManualReview: Boolean(entry.needsManualReview),
        };
      }
    }

    // 1. Backup obrigatório antes de tocar no arquivo original
    const backupPath = ensureOriginalBackup(inputPath);

    // Lê sempre a partir do backup original (se já existir) para evitar degradação cumulativa
    const sourceForProcessing = fs.existsSync(backupPath) ? backupPath : inputPath;
    const statBefore = fs.statSync(sourceForProcessing);
    const imageBuffer = fs.readFileSync(sourceForProcessing);
    const metadata = await sharp(imageBuffer).metadata();

    const pipeline = sharp(imageBuffer);
    const handlerRes = await profileHandler(pipeline, metadata, {
      ...options,
      is1x1Target,
      fileName: path.basename(inputPath),
    });

    const outputBuffer = Buffer.isBuffer(handlerRes)
      ? handlerRes
      : (handlerRes?.buffer ? handlerRes.buffer : await handlerRes.toBuffer());

    const framedInfo = handlerRes?.framedInfo || {};
    const outMetadata = await sharp(outputBuffer).metadata();

    fs.writeFileSync(targetOut, outputBuffer);
    const statAfter = fs.statSync(targetOut);
    const finalDimensions = `${outMetadata.width || SHOPEE_3X4_W}x${outMetadata.height || SHOPEE_3X4_H}`;

    const outDir = path.dirname(targetOut);
    const outFile = path.basename(targetOut);
    const manifest = loadManifest(outDir);
    manifest.files[outFile] = {
      enhanced: true,
      profile: profileName,
      modeUsed: framedInfo.modeUsed || null,
      sizeBefore: statBefore.size,
      sizeAfter: statAfter.size,
      dimensions: finalDimensions,
      needsManualReview: Boolean(framedInfo.needsManualReview),
      reviewReason: framedInfo.reviewReason || null,
      bottomAnchored: Boolean(framedInfo.bottomAnchored),
      backupPath: path.relative(outDir, backupPath),
      enhancedAt: new Date().toISOString(),
    };
    saveManifest(outDir, manifest);

    return {
      success: true,
      skipped: false,
      sizeBefore: statBefore.size,
      sizeAfter: statAfter.size,
      dimensions: finalDimensions,
      backupPath,
      profile: profileName,
      modeUsed: framedInfo.modeUsed || null,
      needsManualReview: Boolean(framedInfo.needsManualReview),
      reviewReason: framedInfo.reviewReason || null,
    };
  } catch (err) {
    return {
      success: false,
      error: err.message,
    };
  }
}

function isDirOrLinkDir(parentDir, entry) {
  if (entry.isDirectory()) return true;
  if (entry.isSymbolicLink()) {
    try {
      return fs.statSync(path.join(parentDir, entry.name)).isDirectory();
    } catch {
      return false;
    }
  }
  return false;
}

function matchesSkuFolder(folderName, skuFilterList) {
  if (!skuFilterList || skuFilterList.length === 0) return true;
  const upperFolder = folderName.toUpperCase();
  for (const rawSku of skuFilterList) {
    const clean = rawSku.trim().toUpperCase();
    if (!clean) continue;
    if (upperFolder === clean) return true;
    if (upperFolder.startsWith(clean)) return true;
    const withoutSize = clean.replace(/-(PP|P|M|G|GG|XG|G1|G2|G3|G4|EG|U|UN|\d{1,2})$/i, '');
    if (withoutSize && (upperFolder === withoutSize || upperFolder.startsWith(withoutSize))) {
      return true;
    }
  }
  return false;
}

/**
 * Processa todas as imagens de um diretório de downloads (sincronizando raiz 900x1200, `3x4/` 900x1200 e `1x1/` 1200x1200),
 * ignorando pastas `originals/` e respeitando idempotência.
 */
export async function enhanceDirectory(dirPath, options = {}) {
  const results = {
    totalProcessed: 0,
    totalSkipped: 0,
    totalErrors: 0,
    totalSavedBytes: 0,
    skusTreated: [],
    skusManualReview: [],
    profile: options.profile || DEFAULT_STUDIO_PROFILE,
    details: [],
  };

  if (!fs.existsSync(dirPath)) {
    console.warn(`⚠️ Diretório não encontrado: ${dirPath}`);
    return results;
  }

  const rawSkuFilter = options.skuFilter || options.sku || null;
  const skuFilterList = rawSkuFilter
    ? (Array.isArray(rawSkuFilter) ? rawSkuFilter : String(rawSkuFilter).split(',')).map((s) => s.trim()).filter(Boolean)
    : [];
  const limit = options.limit ? parseInt(options.limit, 10) : null;

  const filesToProcess = [];
  const touchedSkus = new Set();
  const reviewSkus = new Set();

  function collectImagesFromSkuDir(skuDirPath, skuName) {
    const rootEntries = fs.readdirSync(skuDirPath, { withFileTypes: true });
    const seenNames = new Set();

    for (const entry of rootEntries) {
      if (entry.isFile() && /\.(jpe?g|png|webp)$/i.test(entry.name) && !entry.name.startsWith('.')) {
        const fullPath = path.join(skuDirPath, entry.name);
        filesToProcess.push({ path: fullPath, sku: skuName, skuDir: skuDirPath, fileName: entry.name });
        seenNames.add(entry.name.toLowerCase());
      }
    }

    const dir1x1 = path.join(skuDirPath, '1x1');
    if (fs.existsSync(dir1x1) && fs.statSync(dir1x1).isDirectory()) {
      const entries1x1 = fs.readdirSync(dir1x1, { withFileTypes: true });
      for (const entry of entries1x1) {
        if (
          entry.isFile() &&
          /\.(jpe?g|png|webp)$/i.test(entry.name) &&
          !entry.name.startsWith('.') &&
          !seenNames.has(entry.name.toLowerCase())
        ) {
          filesToProcess.push({
            path: path.join(dir1x1, entry.name),
            sku: skuName,
            skuDir: skuDirPath,
            fileName: entry.name,
            onlyIn1x1: true,
          });
        }
      }
    }
  }

  const directEntries = fs.readdirSync(dirPath, { withFileTypes: true });
  const hasDirectImages = directEntries.some((e) => e.isFile() && /\.(jpe?g|png|webp)$/i.test(e.name));
  const hasDirect1x1 = directEntries.some((e) => isDirOrLinkDir(dirPath, e) && e.name === '1x1');
  if (hasDirectImages || hasDirect1x1) {
    const folderSku = path.basename(dirPath);
    if (matchesSkuFolder(folderSku, skuFilterList)) {
      collectImagesFromSkuDir(dirPath, folderSku);
    }
  } else {
    for (const entry of directEntries) {
      if (!isDirOrLinkDir(dirPath, entry)) continue;
      if (entry.name === ORIGINALS_DIRNAME || entry.name === '3x4' || entry.name.startsWith('.')) continue;

      const subPath = path.join(dirPath, entry.name);
      const subEntries = fs.readdirSync(subPath, { withFileTypes: true });
      const subHasImages = subEntries.some((e) => e.isFile() && /\.(jpe?g|png|webp)$/i.test(e.name));
      const subHas1x1 = subEntries.some((e) => isDirOrLinkDir(subPath, e) && e.name === '1x1');

      if (subHasImages || subHas1x1) {
        if (matchesSkuFolder(entry.name, skuFilterList)) {
          collectImagesFromSkuDir(subPath, entry.name);
        }
      } else {
        for (const grandEntry of subEntries) {
          if (!isDirOrLinkDir(subPath, grandEntry)) continue;
          if (grandEntry.name === ORIGINALS_DIRNAME || grandEntry.name === '3x4' || grandEntry.name.startsWith('.')) continue;
          if (matchesSkuFolder(grandEntry.name, skuFilterList)) {
            collectImagesFromSkuDir(path.join(subPath, grandEntry.name), grandEntry.name);
          }
        }
      }
    }
  }

  let targetFiles = filesToProcess;
  if (limit && limit > 0) {
    targetFiles = targetFiles.slice(0, limit);
  }

  console.log(
    `🎨 [Leonardo Da Vinci • Estúdio] Iniciando tratamento (${results.profile}) em ${targetFiles.length} arquivo(s)...`
  );

  for (const item of targetFiles) {
    const file = item.path;
    const relName = path.relative(dirPath, file);
    const keepRoot1x1 = Boolean(item.onlyIn1x1 || (item.skuDir && shouldKeepRoot1x1(item.skuDir)));
    const res = await enhanceImage(file, file, { ...options, is1x1Target: keepRoot1x1 });

    if (res.success) {
      if (res.needsManualReview) {
        reviewSkus.add(item.sku);
      }
      if (!item.onlyIn1x1 && item.skuDir && item.fileName) {
        try {
          const dir3x4 = path.join(item.skuDir, '3x4');
          const dir1x1 = path.join(item.skuDir, '1x1');
          if (!fs.existsSync(dir3x4)) fs.mkdirSync(dir3x4, { recursive: true });
          if (!fs.existsSync(dir1x1)) fs.mkdirSync(dir1x1, { recursive: true });

          const target3x4 = path.join(dir3x4, item.fileName);
          const target1x1 = path.join(dir1x1, item.fileName);

          const ensureSubOriginalBackup = (subDir, targetSubFile) => {
            if (fs.existsSync(targetSubFile)) {
              ensureOriginalBackup(targetSubFile);
            } else if (res.backupPath && fs.existsSync(res.backupPath)) {
              const origSubDir = path.join(subDir, ORIGINALS_DIRNAME);
              if (!fs.existsSync(origSubDir)) fs.mkdirSync(origSubDir, { recursive: true });
              const origSubFile = path.join(origSubDir, item.fileName);
              if (!fs.existsSync(origSubFile)) {
                fs.copyFileSync(res.backupPath, origSubFile);
              }
            }
          };

          if (keepRoot1x1) {
            // SKU da Shopify: raiz (01.jpg...) já é 1200x1200 full-fill -> sincroniza idêntica em 1x1/ e mantém 3x4/ em 900x1200
            if (!res.skipped || !fs.existsSync(target1x1)) {
              fs.copyFileSync(file, target1x1);
              const st1x1 = fs.statSync(target1x1);
              const manifest1x1 = loadManifest(dir1x1);
              manifest1x1.files[item.fileName] = {
                enhanced: true,
                profile: res.profile || results.profile,
                modeUsed: res.modeUsed || null,
                sizeBefore: res.sizeBefore,
                sizeAfter: st1x1.size,
                dimensions: `${SHOPEE_DIMENSION}x${SHOPEE_DIMENSION}`,
                enhancedAt: new Date().toISOString(),
              };
              saveManifest(dir1x1, manifest1x1);
            }

            ensureSubOriginalBackup(dir3x4, target3x4);
            if (!res.skipped || !fs.existsSync(target3x4)) {
              const srcBuf = fs.readFileSync(res.backupPath && fs.existsSync(res.backupPath) ? res.backupPath : file);
              const framed3x4 = await enquadrar3x4(srcBuf, { fileName: item.fileName });
              const sharp3x4 = await sharpenProductPreservingPureWhiteBg(framed3x4.buffer, FRAME_CONFIG.jpegQuality, {
                preserveStudioGrayBg: framed3x4.modeUsed === 'studio_gray_preserved' || framed3x4.modeUsed === 'fallback_complex_scene_review',
              });
              fs.writeFileSync(target3x4, sharp3x4);
              const st3x4 = fs.statSync(target3x4);
              const manifest3x4 = loadManifest(dir3x4);
              manifest3x4.files[item.fileName] = {
                enhanced: true,
                profile: res.profile || results.profile,
                modeUsed: framed3x4.modeUsed || null,
                sizeBefore: res.sizeBefore,
                sizeAfter: st3x4.size,
                dimensions: `${SHOPEE_3X4_W}x${SHOPEE_3X4_H}`,
                enhancedAt: new Date().toISOString(),
              };
              saveManifest(dir3x4, manifest3x4);
            }
          } else {
            // Demais fontes: copia raiz 900x1200 para 3x4/ e gera 1x1/ (1200x1200 full-fill)
            if (!res.skipped || !fs.existsSync(target3x4)) {
              fs.copyFileSync(file, target3x4);
            }

            ensureSubOriginalBackup(dir1x1, target1x1);
            if (!res.skipped || !fs.existsSync(target1x1)) {
              const srcBuf = fs.readFileSync(res.backupPath && fs.existsSync(res.backupPath) ? res.backupPath : file);
              const framed1x1 = await enquadrar1x1(srcBuf, { fileName: item.fileName });
              const sharp1x1 = await sharpenProductPreservingPureWhiteBg(framed1x1.buffer, FRAME_CONFIG.jpegQuality, {
                preserveStudioGrayBg: framed1x1.modeUsed === 'studio_gray_preserved' || framed1x1.modeUsed === 'fallback_complex_scene_review',
              });
              fs.writeFileSync(target1x1, sharp1x1);
              const st1x1 = fs.statSync(target1x1);
              const manifest1x1 = loadManifest(dir1x1);
              manifest1x1.files[item.fileName] = {
                enhanced: true,
                profile: res.profile || results.profile,
                modeUsed: framed1x1.modeUsed || null,
                sizeBefore: res.sizeBefore,
                sizeAfter: st1x1.size,
                dimensions: `${SHOPEE_DIMENSION}x${SHOPEE_DIMENSION}`,
                enhancedAt: new Date().toISOString(),
              };
              saveManifest(dir1x1, manifest1x1);
            }
          }
        } catch {}
      }

      touchedSkus.add(item.sku);
      if (res.skipped) {
        results.totalSkipped++;
        console.log(`   ⏭️ ${relName}: Já tratada anteriormente (${res.dimensions}) [idempotente]`);
      } else {
        results.totalProcessed++;
        const diffKB = ((res.sizeAfter - res.sizeBefore) / 1024).toFixed(1);
        const sign = diffKB > 0 ? '+' : '';
        console.log(`   ✨ ${relName}: Tratada (${res.dimensions}) [${sign}${diffKB} KB] (backup salvo em originals/)`);
      }
      results.details.push({ file: relName, sku: item.sku, ...res });
    } else {
      results.totalErrors++;
      console.error(`   ❌ Erro em ${relName}: ${res.error}`);
      results.details.push({ file: relName, sku: item.sku, ...res });
    }
  }

  results.skusTreated = Array.from(touchedSkus);
  results.skusManualReview = Array.from(reviewSkus);
  return results;
}

/**
 * Restaura as fotos originais a partir dos backups locais em `originals/` e limpa os manifestos
 * `.leonardo_manifest.json` e `.reframe_manifest.json` (na raiz, `1x1/` e `3x4/`).
 */
export function restoreFromLocalOriginals(dirPath, options = {}) {
  const summary = {
    restoredFiles: 0,
    restoredSkus: [],
    missingBackupSkus: [],
    errors: 0,
  };

  if (!fs.existsSync(dirPath)) {
    return summary;
  }

  const rawSkuFilter = options.skuFilter || options.sku || null;
  const skuFilterList = rawSkuFilter
    ? (Array.isArray(rawSkuFilter) ? rawSkuFilter : String(rawSkuFilter).split(',')).map((s) => s.trim()).filter(Boolean)
    : [];

  const restoredSkuSet = new Set();

  function cleanManifestsInFolder(folderPath) {
    for (const mf of [MANIFEST_FILENAME, REFRAME_MANIFEST_FILENAME]) {
      const mp = path.join(folderPath, mf);
      if (fs.existsSync(mp)) {
        try {
          fs.unlinkSync(mp);
        } catch {}
      }
    }
  }

  function restoreFolderFromItsOriginals(folderPath, skuName, fallbackOriginalsDir = null) {
    const localOrigDir = path.join(folderPath, ORIGINALS_DIRNAME);
    const sourceOrigDir =
      fs.existsSync(localOrigDir) && fs.statSync(localOrigDir).isDirectory()
        ? localOrigDir
        : fallbackOriginalsDir && fs.existsSync(fallbackOriginalsDir)
          ? fallbackOriginalsDir
          : null;

    let restoredHere = 0;
    if (sourceOrigDir) {
      const files = fs.readdirSync(sourceOrigDir, { withFileTypes: true });
      for (const f of files) {
        if (f.isFile() && /\.(jpe?g|png|webp)$/i.test(f.name)) {
          try {
            const src = path.join(sourceOrigDir, f.name);
            const dest = path.join(folderPath, f.name);
            fs.copyFileSync(src, dest);
            summary.restoredFiles++;
            restoredHere++;
          } catch (err) {
            summary.errors++;
            console.error(`   ❌ Falha ao restaurar ${f.name} em ${skuName}: ${err.message}`);
          }
        }
      }
    }

    cleanManifestsInFolder(folderPath);
    return restoredHere;
  }

  function processSkuDirectory(skuDirPath, skuName) {
    const rootOriginals = path.join(skuDirPath, ORIGINALS_DIRNAME);
    let count = 0;
    count += restoreFolderFromItsOriginals(skuDirPath, skuName);

    const dir1x1 = path.join(skuDirPath, '1x1');
    if (fs.existsSync(dir1x1) && fs.statSync(dir1x1).isDirectory()) {
      count += restoreFolderFromItsOriginals(dir1x1, skuName, rootOriginals);
    }

    const dir3x4 = path.join(skuDirPath, '3x4');
    if (fs.existsSync(dir3x4) && fs.statSync(dir3x4).isDirectory()) {
      restoreFolderFromItsOriginals(dir3x4, skuName, rootOriginals);
    }

    if (count > 0) {
      restoredSkuSet.add(skuName);
      console.log(`   🔄 [${skuName}] ${count} arquivo(s) restaurado(s) do backup local originals/.`);
    } else {
      summary.missingBackupSkus.push(skuName);
    }
  }

  // Suporta quando dirPath já é diretamente a pasta de um SKU (ex.: downloads/C0/C02849BL)
  const directEntries = fs.readdirSync(dirPath, { withFileTypes: true });
  const isDirectSkuFolder =
    directEntries.some((e) => isDirOrLinkDir(dirPath, e) && e.name === ORIGINALS_DIRNAME) ||
    (directEntries.some((e) => e.isFile() && /\.(jpe?g|png|webp)$/i.test(e.name)) &&
      directEntries.some((e) => isDirOrLinkDir(dirPath, e) && e.name === '1x1'));

  if (isDirectSkuFolder) {
    const folderSku = path.basename(dirPath);
    if (matchesSkuFolder(folderSku, skuFilterList)) {
      processSkuDirectory(dirPath, folderSku);
    }
    summary.restoredSkus = Array.from(restoredSkuSet);
    return summary;
  }

  for (const entry of directEntries) {
    if (!isDirOrLinkDir(dirPath, entry)) continue;
    if (entry.name === ORIGINALS_DIRNAME || entry.name === '3x4' || entry.name.startsWith('.')) continue;

    const subPath = path.join(dirPath, entry.name);
    const subEntries = fs.readdirSync(subPath, { withFileTypes: true });
    const isSkuFolder =
      subEntries.some((e) => e.isFile() && /\.(jpe?g|png|webp)$/i.test(e.name)) ||
      subEntries.some((e) => isDirOrLinkDir(subPath, e) && (e.name === '1x1' || e.name === ORIGINALS_DIRNAME));

    if (isSkuFolder) {
      if (matchesSkuFolder(entry.name, skuFilterList)) {
        processSkuDirectory(subPath, entry.name);
      }
    } else {
      for (const grand of subEntries) {
        if (!isDirOrLinkDir(subPath, grand)) continue;
        if (grand.name === ORIGINALS_DIRNAME || grand.name === '3x4' || grand.name.startsWith('.')) continue;
        if (matchesSkuFolder(grand.name, skuFilterList)) {
          processSkuDirectory(path.join(subPath, grand.name), grand.name);
        }
      }
    }
  }

  summary.restoredSkus = Array.from(restoredSkuSet);
  return summary;
}
