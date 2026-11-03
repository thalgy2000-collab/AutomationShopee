/**
 * image3x4.mjs — Enquadrador Inteligente Shopee 3:4 (900x1200)
 *
 * Baseado no Enquadrador Shopee 3:4 v5:
 * - Preserva 100% da imagem original completa (sem cortar textos nem ícones).
 * - Se os 4 cantos forem brancos (fundo branco de estúdio):
 *   Preenche topo/base com branco puro (#FFFFFF) e centraliza a imagem perfeitamente.
 * - Se os cantos NÃO forem brancos (fotos ambientadas / lifestyle):
 *   Aplica fundo suave artístico inteligente (desfoque suave 20px + leve escurecimento a 90%)
 *   e posiciona a imagem original 100% nítida e centralizada no primeiro plano.
 * - Converte e salva em MozJPEG alta definição (qualidade 92%).
 */

import sharp from "sharp";
export { sharp };
import { readFile, writeFile, stat, readdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { resolve, join, extname } from "node:path";

export const SHOPEE_3X4_WIDTH = 900;
export const SHOPEE_3X4_HEIGHT = 1200;
export const TARGET_RATIO = 3 / 4; // 0.75

export const SHOPEE_1X1_WIDTH = 1200;
export const SHOPEE_1X1_HEIGHT = 1200;
export const TARGET_RATIO_1X1 = 1 / 1; // 1.00

/**
 * Detecta se os 4 cantos da imagem são brancos (RGB médio > 235 em cada canto).
 *
 * @param {import('sharp').Sharp} sharpImg Instância do Sharp
 * @param {number} w Largura da imagem
 * @param {number} h Altura da imagem
 * @returns {Promise<boolean>}
 */
export async function isWhiteCorner(sharpImg, w, h) {
  try {
    const extractCorner = async (left, top) => {
      const sampleWidth = Math.min(3, w);
      const sampleHeight = Math.min(3, h);
      const { data } = await sharpImg.clone()
        .extract({
          left: Math.max(0, Math.min(left, w - sampleWidth)),
          top: Math.max(0, Math.min(top, h - sampleHeight)),
          width: sampleWidth,
          height: sampleHeight,
        })
        .raw()
        .toBuffer({ resolveWithObject: true });

      let sum = 0;
      const pixelCount = data.length / 3;
      for (let i = 0; i < data.length; i += 3) {
        sum += (data[i] + data[i + 1] + data[i + 2]) / 3;
      }
      return (sum / pixelCount) > 235;
    };

    const tl = await extractCorner(2, 2);
    const tr = await extractCorner(w - 5, 2);
    const bl = await extractCorner(2, h - 5);
    const br = await extractCorner(w - 5, h - 5);

    return tl && tr && bl && br;
  } catch (err) {
    return false;
  }
}

/**
 * Enquadra um Buffer de imagem na proporção 3:4 (900x1200).
 *
 * @param {Buffer} inputBuffer Buffer da imagem original
 * @param {object} options Opções de enquadramento
 * @param {number} [options.width=900] Largura final
 * @param {number} [options.height=1200] Altura final
 * @param {number} [options.quality=92] Qualidade MozJPEG
 * @param {string} [options.mode='auto'] 'auto', 'pad_white', 'smart_blur', 'crop_sides'
 * @returns {Promise<{ buffer: Buffer, modeUsed: string, width: number, height: number, wasAlready3x4: boolean }>}
 */
export async function enquadrar3x4(inputBuffer, options = {}) {
  const largFinal = options.width || SHOPEE_3X4_WIDTH;
  const altFinal = options.height || SHOPEE_3X4_HEIGHT;
  const quality = options.quality || 92;
  const forcedMode = options.mode || "auto";

  const sharpImg = sharp(inputBuffer);
  const meta = await sharpImg.metadata();
  const wOrig = meta.width || largFinal;
  const hOrig = meta.height || altFinal;

  const currentRatio = wOrig / hOrig;
  const targetRatio = largFinal / altFinal;

  // Se já estiver na proporção 3:4 (com tolerância de 1.5%)
  if (Math.abs(currentRatio - targetRatio) < 0.015) {
    const buffer = await sharp(inputBuffer)
      .resize(largFinal, altFinal, { fit: "inside" })
      .jpeg({ quality, mozjpeg: true, chromaSubsampling: "4:4:4" })
      .toBuffer();

    return {
      buffer,
      modeUsed: "passthrough_3x4",
      width: largFinal,
      height: altFinal,
      wasAlready3x4: true,
    };
  }

  // Modo corte lateral explícito
  if (forcedMode === "crop_sides") {
    let sW = wOrig;
    let sH = hOrig;
    let sX = 0;
    let sY = 0;

    if (currentRatio > targetRatio) {
      sW = Math.round(hOrig * targetRatio);
      sX = Math.round((wOrig - sW) / 2);
    } else {
      sH = Math.round(wOrig / targetRatio);
      sY = Math.round((hOrig - sH) / 2);
    }

    const buffer = await sharp(inputBuffer)
      .extract({ left: sX, top: sY, width: sW, height: sH })
      .resize(largFinal, altFinal)
      .jpeg({ quality, mozjpeg: true, chromaSubsampling: "4:4:4" })
      .toBuffer();

    return {
      buffer,
      modeUsed: "crop_sides",
      width: largFinal,
      height: altFinal,
      wasAlready3x4: false,
    };
  }

  // Verifica se o fundo nos cantos é branco
  const cantosBrancos = forcedMode === "pad_white"
    ? true
    : (forcedMode === "smart_blur" ? false : await isWhiteCorner(sharpImg, wOrig, hOrig));

  // 1. MODO FUNDO BRANCO: Centraliza com fundo #FFFFFF
  if (cantosBrancos) {
    const buffer = await sharp(inputBuffer)
      .resize(largFinal, altFinal, {
        fit: "contain",
        background: { r: 255, g: 255, b: 255 },
      })
      .jpeg({ quality, mozjpeg: true, chromaSubsampling: "4:4:4" })
      .toBuffer();

    return {
      buffer,
      modeUsed: "pad_white",
      width: largFinal,
      height: altFinal,
      wasAlready3x4: false,
    };
  }

  // 2. MODO SMART BLUR: Fundo desfocado artístico sem nenhum corte na foto
  const bg = await sharp(inputBuffer)
    .resize(largFinal, altFinal, { fit: "cover" })
    .blur(20)
    .modulate({ brightness: 0.90 })
    .toBuffer();

  const fg = await sharp(inputBuffer)
    .resize(largFinal, altFinal, { fit: "inside" })
    .toBuffer();

  const buffer = await sharp(bg)
    .composite([
      {
        input: fg,
        gravity: "centre",
      },
    ])
    .jpeg({ quality, mozjpeg: true, chromaSubsampling: "4:4:4" })
    .toBuffer();

  return {
    buffer,
    modeUsed: "smart_blur",
    width: largFinal,
    height: altFinal,
    wasAlready3x4: false,
  };
}

/**
 * Enquadra um Buffer de imagem na proporção 1:1 (1200x1200).
 *
 * @param {Buffer} inputBuffer Buffer da imagem original
 * @param {object} options Opções de enquadramento
 * @returns {Promise<{ buffer: Buffer, modeUsed: string, width: number, height: number, wasAlreadyRatio: boolean }>}
 */
export async function enquadrar1x1(inputBuffer, options = {}) {
  return enquadrar3x4(inputBuffer, {
    width: options.width1x1 || SHOPEE_1X1_WIDTH,
    height: options.height1x1 || SHOPEE_1X1_HEIGHT,
    quality: options.quality || 92,
    mode: options.mode || "auto",
    ...options,
  });
}

/**
 * Enquadra simultaneamente um Buffer para 1:1 (1200x1200) e 3:4 (900x1200).
 *
 * @param {Buffer} inputBuffer Buffer da imagem original
 * @param {object} options Opções de enquadramento
 * @returns {Promise<{ buffer1x1: Buffer, buffer3x4: Buffer, mode1x1: string, mode3x4: string }>}
 */
export async function enquadrarDual(inputBuffer, options = {}) {
  const [res1x1, res3x4] = await Promise.all([
    enquadrar1x1(inputBuffer, options),
    enquadrar3x4(inputBuffer, options),
  ]);
  return {
    buffer1x1: res1x1.buffer,
    buffer3x4: res3x4.buffer,
    mode1x1: res1x1.modeUsed,
    mode3x4: res3x4.modeUsed,
  };
}

/**
 * Enquadra e organiza uma pasta de SKU criando subpastas '1x1' e '3x4'.
 *
 * @param {string} skuDir Diretório do SKU (ex: downloads/C02883BLPP)
 * @param {object} [options={}]
 * @returns {Promise<{ totalFiles: number, dir1x1: string, dir3x4: string }>}
 */
export async function organizarPastaSkuDual(skuDir, options = {}) {
  const absDir = resolve(skuDir);
  if (!existsSync(absDir)) {
    throw new Error(`Pasta do SKU não encontrada: ${absDir}`);
  }

  const dir1x1 = join(absDir, "1x1");
  const dir3x4 = join(absDir, "3x4");
  const { mkdir: fsMkdir } = await import("node:fs/promises");
  await fsMkdir(dir1x1, { recursive: true });
  await fsMkdir(dir3x4, { recursive: true });

  const validExts = new Set([".jpg", ".jpeg", ".png", ".webp"]);
  const entries = await readdir(absDir, { withFileTypes: true });

  const rootImageFiles = entries
    .filter(e => e.isFile() && validExts.has(extname(e.name).toLowerCase()))
    .map(e => e.name);

  let processed = 0;
  for (const fileName of rootImageFiles) {
    const srcPath = join(absDir, fileName);
    const inputBuf = await readFile(srcPath);

    const dual = await enquadrarDual(inputBuf, options);
    await writeFile(join(dir1x1, fileName), dual.buffer1x1);
    await writeFile(join(dir3x4, fileName), dual.buffer3x4);
    // Mantém na raiz a versão 3:4 como padrão Shopee
    await writeFile(srcPath, dual.buffer3x4);
    processed++;
  }

  return { totalFiles: processed, dir1x1, dir3x4 };
}

/**
 * Enquadra um arquivo de imagem local e salva no destino.
 *
 * @param {string} inputPath Caminho do arquivo original
 * @param {string|null} [outputPath=null] Caminho de saída (se null, sobrescreve o original)
 * @param {object} [options={}] Opções adicionais
 * @returns {Promise<{success: boolean, inputPath: string, outputPath: string, modeUsed: string, width: number, height: number}>}
 */
export async function enquadrarArquivo3x4(inputPath, outputPath = null, options = {}) {
  const absInput = resolve(inputPath);
  const absOut = resolve(outputPath || inputPath);

  if (!existsSync(absInput)) {
    throw new Error(`Arquivo não encontrado: ${absInput}`);
  }

  const inputBuffer = await readFile(absInput);
  const result = await enquadrar3x4(inputBuffer, options);

  await writeFile(absOut, result.buffer);

  return {
    success: true,
    inputPath: absInput,
    outputPath: absOut,
    modeUsed: result.modeUsed,
    width: result.width,
    height: result.height,
  };
}

/**
 * Enquadra recursivamente todas as imagens de um diretório para 3:4.
 *
 * @param {string} dir Diretório base
 * @param {object} [options={}]
 * @returns {Promise<{totalProcessed: number, totalErrors: number, details: Array}>}
 */
export async function enquadrarPasta3x4(dir, options = {}) {
  const absDir = resolve(dir);
  if (!existsSync(absDir)) {
    throw new Error(`Diretório não encontrado: ${absDir}`);
  }

  const validExts = new Set([".jpg", ".jpeg", ".png", ".webp"]);
  const filesToProcess = [];

  async function walk(currentDir) {
    const entries = await readdir(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = join(currentDir, entry.name);
      if (entry.isDirectory()) {
        await walk(fullPath);
      } else if (entry.isFile() && validExts.has(extname(entry.name).toLowerCase())) {
        filesToProcess.push(fullPath);
      }
    }
  }

  await walk(absDir);

  let processed = 0;
  let errors = 0;
  const details = [];

  for (let i = 0; i < filesToProcess.length; i++) {
    const file = filesToProcess[i];
    try {
      const res = await enquadrarArquivo3x4(file, null, options);
      processed++;
      details.push({ file, success: true, mode: res.modeUsed });
      if (typeof options.onProgress === "function") {
        options.onProgress({ current: i + 1, total: filesToProcess.length, file, success: true, mode: res.modeUsed });
      }
    } catch (err) {
      errors++;
      details.push({ file, success: false, error: err.message });
      if (typeof options.onProgress === "function") {
        options.onProgress({ current: i + 1, total: filesToProcess.length, file, success: false, error: err.message });
      }
    }
  }

  return {
    totalProcessed: processed,
    totalErrors: errors,
    details,
  };
}
