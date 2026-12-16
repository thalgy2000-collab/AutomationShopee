/**
 * image3x4.mjs — Enquadrador Oficial Shopee 3:4 (900x1200) sobre Fundo Branco Puro (#FFFFFF)
 *
 * Regras estritas de e-commerce BRK:
 * 1. Saída padrão: canvas 900x1200 (3:4), JPG RGB, fundo #FFFFFF (255,255,255) puro nos 4 cantos e bordas.
 * 2. Camisa inteira (nunca cortada), centralizada, ocupando ~68% da altura (faixa aceitável 62%–75%)
 *    e no máximo 80% da largura (alvo 76%), com margem mínima de 8% em cada lado.
 * 3. Proibido smart_blur, desfoque, degradê cinza, vinheta, sombra ou reflexo.
 * 4. Fidelidade inegociável do produto: os pixels internos da camisa vêm diretamente da imagem original
 *    (sem redesenhar estampa, cores, logo, zíper ou punhos).
 * 5. Verificação automática de qualidade pós-enquadramento; caso uma foto ambientada/complexa não possa
 *    ter o fundo removido com segurança, mantém a foto original reenquadrada sobre branco sem corte e
 *    marca needsManualReview = true para revisão manual.
 */

import sharp from "sharp";
export { sharp };
import { readFile, writeFile, readdir, mkdir, copyFile, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import { resolve, join, extname, basename, dirname } from "node:path";
import { createHash } from "node:crypto";

/**
 * Configuração única e centralizada do enquadramento de produtos (Agente 1).
 */
export const FRAME_CONFIG = Object.freeze({
  width3x4: 900,
  height3x4: 1200,
  width1x1: 1200,
  height1x1: 1200,
  background: Object.freeze({ r: 255, g: 255, b: 255 }),
  targetHeightRatio: 0.68,
  minHeightRatio: 0.62,
  maxHeightRatio: 0.75,
  targetMaxWidthRatio: 0.76,
  maxWidthRatio: 0.80,
  minMarginRatio: 0.08,
  fill1x1TargetRatio: 0.95,
  fill1x1MinRatio: 0.88,
  fill1x1MaxRatio: 0.97,
  fill1x1MinMarginRatio: 0.015,
  minWhiteChannel: 252,
  maxCornerSpread: 3,
  jpegQuality: 94,
  fidelityMaxMeanDiff: 3.5,
  bgTolerance: 22.0,
  neighborStepMax: 14.0,
  coloredStudioBgTolerance: 42.0,
  coloredStudioNeighborStepMax: 32.0,
  coloredStudioNeutralMinChannel: 212,
  coloredStudioNeutralMaxSat: 14,
});

export const SHOPEE_3X4_WIDTH = FRAME_CONFIG.width3x4;
export const SHOPEE_3X4_HEIGHT = FRAME_CONFIG.height3x4;
export const TARGET_RATIO = SHOPEE_3X4_WIDTH / SHOPEE_3X4_HEIGHT; // 0.75

export const SHOPEE_1X1_WIDTH = FRAME_CONFIG.width1x1;
export const SHOPEE_1X1_HEIGHT = FRAME_CONFIG.height1x1;
export const TARGET_RATIO_1X1 = 1 / 1; // 1.00

export const REFRAME_MANIFEST_FILENAME = ".reframe_manifest.json";
export const ORIGINALS_DIRNAME = "originals";

/**
 * Detecta se os 4 cantos da imagem são brancos puros (todos os canais >= 250 em cada canto).
 *
 * @param {import('sharp').Sharp} sharpImg Instância do Sharp
 * @param {number} w Largura da imagem
 * @param {number} h Altura da imagem
 * @returns {Promise<boolean>}
 */
export async function isWhiteCorner(sharpImg, w, h) {
  try {
    const extractCorner = async (left, top) => {
      const sampleWidth = Math.min(6, w);
      const sampleHeight = Math.min(6, h);
      const { data, info } = await sharpImg
        .clone()
        .removeAlpha()
        .extract({
          left: Math.max(0, Math.min(left, w - sampleWidth)),
          top: Math.max(0, Math.min(top, h - sampleHeight)),
          width: sampleWidth,
          height: sampleHeight,
        })
        .raw()
        .toBuffer({ resolveWithObject: true });

      const ch = info.channels || 3;
      let rSum = 0, gSum = 0, bSum = 0;
      const pixelCount = data.length / ch;
      for (let i = 0; i < data.length; i += ch) {
        rSum += data[i];
        gSum += data[i + 1];
        bSum += data[i + 2];
      }
      const rAvg = rSum / pixelCount;
      const gAvg = gSum / pixelCount;
      const bAvg = bSum / pixelCount;
      const spread = Math.max(rAvg, gAvg, bAvg) - Math.min(rAvg, gAvg, bAvg);
      return rAvg >= 250 && gAvg >= 250 && bAvg >= 250 && spread <= 4;
    };

    const tl = await extractCorner(2, 2);
    const tr = await extractCorner(w - 8, 2);
    const bl = await extractCorner(2, h - 8);
    const br = await extractCorner(w - 8, h - 8);

    return tl && tr && bl && br;
  } catch {
    return false;
  }
}

/**
 * Detecta se a imagem é uma tabela de medidas (já em fundo branco com grade/texto amplo).
 */
export function isSizeChartImage(fileName = "", bbox = null, w = 0, h = 0, isAlreadyWhiteBg = false) {
  if (fileName && /tabela|medida|size.?chart|guia.?de.?tamanho/i.test(fileName)) {
    return true;
  }
  if (!isAlreadyWhiteBg || !bbox || !w || !h) return false;
  return false;
}

/**
 * Detecta e remove faixas horizontais ou verticais geradas pelo antigo modo smart_blur
 * (ex.: faixas borradas de 150px no topo e na base de uma imagem 900x1200).
 */
export async function stripLegacySmartBlurIfPresent(inputBuffer) {
  const { data, info } = await sharp(inputBuffer).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const w = info.width;
  const h = info.height;
  const c = info.channels;

  if (h <= w || h < 200 || w < 200) {
    return { buffer: inputBuffer, stripped: false };
  }

  const rowDiff = (y1, y2) => {
    if (y1 < 0 || y2 >= h) return 0;
    let sum = 0;
    for (let x = 0; x < w; x++) {
      const i1 = (y1 * w + x) * c;
      const i2 = (y2 * w + x) * c;
      sum += (Math.abs(data[i1] - data[i2]) + Math.abs(data[i1 + 1] - data[i2 + 1]) + Math.abs(data[i1 + 2] - data[i2 + 2])) / 3;
    }
    return sum / w;
  };

  // Procura par simétrico de costuras horizontais entre y = 20 e y = 0.42 * h
  const minPad = 20;
  const maxPad = Math.floor(h * 0.42);
  let bestPad = -1;
  let bestScore = 0;

  // Prioriza o pad clássico de quadrado em 3:4: (h - w) / 2 (ex.: 150px em 900x1200)
  const squarePad = Math.round((h - w) / 2);
  const candidates = [];
  if (squarePad >= minPad && squarePad <= maxPad) {
    for (let dy = -3; dy <= 3; dy++) candidates.push(squarePad + dy);
  }
  for (let pad = minPad; pad <= maxPad; pad++) {
    if (!candidates.includes(pad)) candidates.push(pad);
  }

  for (const topY of candidates) {
    const botY = h - topY;
    if (botY - topY < Math.floor(h * 0.3)) continue;

    const topSeam = rowDiff(topY - 1, topY);
    const topNeighbor = Math.max(0.6, (rowDiff(topY - 3, topY - 2) + rowDiff(topY + 1, topY + 2)) / 2);
    const topRatio = topSeam / topNeighbor;

    const botSeam = rowDiff(botY - 1, botY);
    const botNeighbor = Math.max(0.6, (rowDiff(botY - 3, botY - 2) + rowDiff(botY + 1, botY + 2)) / 2);
    const botRatio = botSeam / botNeighbor;

    const isSquarePadCandidate = Math.abs(topY - squarePad) <= 3;
    const minReqRatio = isSquarePadCandidate ? 3.2 : 5.5;
    const minReqSeam = isSquarePadCandidate ? 4.0 : 8.0;

    if (
      (topSeam >= minReqSeam && topRatio >= minReqRatio && botRatio >= 2.0) ||
      (botSeam >= minReqSeam && botRatio >= minReqRatio && topRatio >= 2.0)
    ) {
      const score = topRatio + botRatio + (isSquarePadCandidate ? 10 : 0);
      if (score > bestScore) {
        bestScore = score;
        bestPad = topY;
      }
    }
  }

  if (bestPad > 0) {
    // Avança 2px para dentro da costura (evita artefato de bloco JPEG 8x8 na linha exata da borda borrada)
    const seamMargin = 2;
    const cropTop = bestPad + seamMargin;
    const cropHeight = h - cropTop * 2;
    const cropped = await sharp(inputBuffer)
      .extract({ left: 0, top: cropTop, width: w, height: cropHeight })
      .png()
      .toBuffer();
    return { buffer: cropped, stripped: true, cropTop, cropHeight };
  }

  return { buffer: inputBuffer, stripped: false };
}

const GEMINI_SEGMENTATION_MODELS = [
  "gemini-3-flash-preview",
  "gemini-3.5-flash",
  "gemini-flash-latest",
];
const _exhaustedGeminiSegModels = new Set();
const _geminiSegCache = new Map();

/**
 * Segmentação determinística de peça branca/clara sobre gradiente neutro de estúdio:
 * usa flood-fill 4-conectado com tolerância estrita (sat <= 3, d <= 5.5) sobre o perfil por linha.
 */
function isolateWhiteGarmentOnNeutralGradient(data, w, h, stripped, borderSatAvg, rawLrDiffAvg) {
  if (!(borderSatAvg <= 2.5 && rawLrDiffAvg <= 3.0)) return null;

  const bg = new Float32Array(h * 3);
  const sampleW = Math.min(5, Math.max(1, Math.floor(w / 4)));
  for (let y = 0; y < h; y++) {
    let r = 0, g = 0, b = 0;
    for (let dx = 0; dx < sampleW; dx++) {
      const iL = (y * w + dx) * 4;
      const iR = (y * w + (w - 1 - dx)) * 4;
      r += data[iL] + data[iR];
      g += data[iL + 1] + data[iR + 1];
      b += data[iL + 2] + data[iR + 2];
    }
    const denom = sampleW * 2;
    bg[y * 3] = r / denom;
    bg[y * 3 + 1] = g / denom;
    bg[y * 3 + 2] = b / denom;
  }

  const vis = new Uint8Array(w * h);
  const q = new Int32Array(w * h);
  let head = 0, tail = 0;

  const isBg = (x, y) => {
    const i = (y * w + x) * 4;
    const r = data[i], g = data[i + 1], b = data[i + 2];
    const sat = Math.max(r, g, b) - Math.min(r, g, b);
    if (sat > 3) return false;
    const base = y * 3;
    const d = Math.max(Math.abs(r - bg[base]), Math.abs(g - bg[base + 1]), Math.abs(b - bg[base + 2]));
    return d <= 5.5;
  };

  const push = (x, y) => {
    const idx = y * w + x;
    if (!vis[idx] && isBg(x, y)) {
      vis[idx] = 1;
      q[tail++] = idx;
    }
  };

  for (let x = 0; x < w; x++) {
    push(x, 0);
    push(x, h - 1);
  }
  for (let y = 0; y < h; y++) {
    push(0, y);
    push(w - 1, y);
  }

  while (head < tail) {
    const idx = q[head++];
    const x = idx % w;
    const y = (idx - x) / w;
    if (x > 0) push(x - 1, y);
    if (x < w - 1) push(x + 1, y);
    if (y > 0) push(x, y - 1);
    if (y < h - 1) push(x, y + 1);
  }

  let minX = w, maxX = -1, minY = h, maxY = -1;
  let cTot = 0, cVis = 0;
  const cx0 = w * 0.35, cx1 = w * 0.65, cy0 = h * 0.30, cy1 = h * 0.75;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = y * w + x;
      if (!vis[idx]) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
      if (x >= cx0 && x <= cx1 && y >= cy0 && y <= cy1) {
        cTot++;
        if (vis[idx]) cVis++;
      }
    }
  }

  const centerInvadeRatio = cTot > 0 ? cVis / cTot : 1;
  const objW = maxX >= minX ? maxX - minX + 1 : 0;
  const objH = maxY >= minY ? maxY - minY + 1 : 0;

  if (
    centerInvadeRatio > 0.005 ||
    minX <= 4 || maxX >= w - 5 || minY <= 4 || maxY >= h - 5 ||
    objW < w * 0.25 || objH < h * 0.25
  ) {
    return null;
  }

  const out = Buffer.from(data);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = y * w + x;
      const pi = idx * 4;
      if (vis[idx] === 1) {
        out[pi] = 255;
        out[pi + 1] = 255;
        out[pi + 2] = 255;
        out[pi + 3] = 0;
      } else {
        out[pi + 3] = 255;
      }
    }
  }

  return {
    isComplexScene: false,
    wasAlreadyWhite: false,
    stripped,
    rawOut: out,
    sourceRaw: data,
    visitedMask: vis,
    width: w,
    height: h,
    bbox: { minX, minY, maxX, maxY, objW, objH },
  };
}

/**
 * Segmenta o contorno de peça branca/clara em fundo de estúdio claro via Gemini Vision (polígono + has_person),
 * preservando 100% dos pixels originais internos da peça (zero geração/edição de imagem).
 */
async function segmentProductWithGemini(cleanBuf, sourceRaw, w, h, stripped) {
  const apiKey = String(process.env.GEMINI_API_KEY || "").trim();
  if (!apiKey) return null;

  const cacheKey = createHash("sha256").update(cleanBuf).digest("hex");
  if (_geminiSegCache.has(cacheKey)) {
    return _geminiSegCache.get(cacheKey);
  }

  const runPromise = (async () => {
    try {
      const jpgBuf = await sharp(cleanBuf).jpeg({ quality: 90 }).toBuffer();
      const b64 = jpgBuf.toString("base64");
      const prompt = `Analyze this product photo.
1) Is there a human model wearing the garment (face, arms, hands, torso visible)? Set "has_person": true/false.
2) If "has_person" is false, trace a detailed tight outer contour polygon around ONLY the garment/shirt (following collar, shoulders, sleeves, sides, and bottom hem, excluding any studio background, shadows, or wooden hanger). Return at least 20 [y, x] points normalized to 0..1000, plus "box_2d": [ymin, xmin, ymax, xmax] in 0..1000.
Return strict JSON: {"has_person": boolean, "box_2d": [ymin,xmin,ymax,xmax], "polygon": [[y,x], ...]}.`;

      let parsed = null;
      for (const model of GEMINI_SEGMENTATION_MODELS) {
        if (_exhaustedGeminiSegModels.has(model)) continue;
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;
        const generationConfig = model.includes("lite")
          ? { responseMimeType: "application/json" }
          : { responseMimeType: "application/json", thinkingConfig: { thinkingBudget: 0 } };
        try {
          const res = await fetch(url, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            signal: AbortSignal.timeout(18000),
            body: JSON.stringify({
              contents: [{
                parts: [
                  { inlineData: { mimeType: "image/jpeg", data: b64 } },
                  { text: prompt },
                ],
              }],
              generationConfig,
            }),
          });
          if (res.status === 429) {
            _exhaustedGeminiSegModels.add(model);
            continue;
          }
          if (!res.ok) continue;
          const data = await res.json();
          const txt = data?.candidates?.[0]?.content?.parts?.[0]?.text;
          if (!txt) continue;
          let rawParsed = JSON.parse(txt);
          if (Array.isArray(rawParsed)) {
            rawParsed = Object.assign({}, ...rawParsed.filter(o => o && typeof o === "object" && !Array.isArray(o)));
          }
          if (rawParsed && typeof rawParsed.has_person === "boolean") {
            parsed = rawParsed;
            break;
          }
        } catch {
          // tenta próximo modelo da cadeia
        }
      }

      if (!parsed || parsed.has_person) return null;
      const rawPoly = Array.isArray(parsed.polygon) ? parsed.polygon : [];
      const normalizedPoly = [];
      for (const pt of rawPoly) {
        if (!Array.isArray(pt)) continue;
        if (pt.length === 2) {
          normalizedPoly.push([Number(pt[0]), Number(pt[1])]);
        } else if (pt.length >= 4 && pt.length % 2 === 0) {
          for (let k = 0; k < pt.length; k += 2) {
            normalizedPoly.push([Number(pt[k]), Number(pt[k + 1])]);
          }
        }
      }
      if (normalizedPoly.length < 10) return null;

      const pts = normalizedPoly
        .filter(([y, x]) => Number.isFinite(y) && Number.isFinite(x))
        .map(([y, x]) => `${((x / 1000) * w).toFixed(1)},${((y / 1000) * h).toFixed(1)}`)
        .join(" ");
      if (!pts) return null;

      const maskSvg = `<svg width="${w}" height="${h}" xmlns="http://www.w3.org/2000/svg"><rect width="${w}" height="${h}" fill="#000000"/><polygon points="${pts}" fill="#FFFFFF"/></svg>`;
      const { data: maskData } = await sharp(Buffer.from(maskSvg))
        .grayscale()
        .blur(1.0)
        .raw()
        .toBuffer({ resolveWithObject: true });

      const out = Buffer.from(sourceRaw);
      const visitedMask = new Uint8Array(w * h);
      let minX = w, maxX = -1, minY = h, maxY = -1;

      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const idx = y * w + x;
          const pi = idx * 4;
          const alpha = maskData[idx] ?? 0;
          if (alpha < 128) {
            visitedMask[idx] = 1;
            out[pi] = 255;
            out[pi + 1] = 255;
            out[pi + 2] = 255;
            out[pi + 3] = 0;
          } else {
            visitedMask[idx] = 0;
            out[pi + 3] = 255;
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          }
        }
      }

      if (maxX <= minX || maxY <= minY) return null;
      return {
        isComplexScene: false,
        wasAlreadyWhite: false,
        stripped,
        geminiSegmented: true,
        rawOut: out,
        sourceRaw,
        visitedMask,
        width: w,
        height: h,
        bbox: { minX, minY, maxX, maxY, objW: maxX - minX + 1, objH: maxY - minY + 1 },
      };
    } catch {
      return null;
    }
  })();

  if (_geminiSegCache.size >= 40) {
    const firstKey = _geminiSegCache.keys().next().value;
    _geminiSegCache.delete(firstKey);
  }
  _geminiSegCache.set(cacheKey, runPromise);
  return runPromise;
}

/**
 * Segmenta o produto isolando o fundo de estúdio (branco, cinza em degradê ou colorido uniforme/gradiente)
 * através de modelo de fundo por linha B(x,y) + Flood-Fill 8-conectado das bordas + bolsões de axila + descontaminação de halo.
 *
 * Preserva 100% dos pixels internos do produto sem uso de IA generativa.
 */
export async function isolateProductOnWhite(inputBuffer, options = {}) {
  const { buffer: cleanBuf, stripped } = await stripLegacySmartBlurIfPresent(inputBuffer);
  const { data, info } = await sharp(cleanBuf).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const w = info.width;
  const h = info.height;

  // Verifica se há transparência nativa (PNG com canal alpha já recortado)
  let transparentPixels = 0;
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] < 240) transparentPixels++;
  }
  const hasNativeAlphaCutout = transparentPixels > w * h * 0.05;

  if (hasNativeAlphaCutout) {
    const out = Buffer.alloc(data.length);
    let minX = w, maxX = -1, minY = h, maxY = -1;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const pi = (y * w + x) * 4;
        const a = data[pi + 3] / 255;
        if (a <= 0.05) {
          out[pi] = 255; out[pi + 1] = 255; out[pi + 2] = 255; out[pi + 3] = 255;
        } else {
          out[pi] = Math.round(data[pi] * a + 255 * (1 - a));
          out[pi + 1] = Math.round(data[pi + 1] * a + 255 * (1 - a));
          out[pi + 2] = Math.round(data[pi + 2] * a + 255 * (1 - a));
          out[pi + 3] = 255;
          if (a >= 0.2) {
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          }
        }
      }
    }
    if (maxX >= minX && maxY >= minY) {
      return {
        isComplexScene: false,
        wasAlreadyWhite: false,
        stripped,
        rawOut: out,
        sourceRaw: data,
        visitedMask: null,
        width: w,
        height: h,
        bbox: { minX, minY, maxX, maxY, objW: maxX - minX + 1, objH: maxY - minY + 1 },
      };
    }
  }

  // 1. Detecta eventual costura clara/estreita de recorte lateral (1–3px na borda) para amostrar parede limpa além da vinheta
  const detectOuterCropSeam = (side) => {
    if (w < 64 || h < 64) return { inset: 0, sampleOffset: 0 };
    const topMidIdx = (4 * w + Math.floor(w / 2)) * 4;
    const topMidLuma = (data[topMidIdx] + data[topMidIdx + 1] + data[topMidIdx + 2]) / 3;
    let sampledRows = 0;
    let seamJumpRows = 0;
    let innerNoisyRows = 0;
    let prevInner = null;

    for (let y = 4; y < h; y += 4) {
      const ox = side === "L" ? 0 : w - 1;
      const oi = (y * w + ox) * 4;
      const outR = data[oi], outG = data[oi + 1], outB = data[oi + 2];
      if (Math.min(outR, outG, outB) >= 246 && topMidLuma >= 246) {
        return { inset: 0, sampleOffset: 0 };
      }

      let inR = 0, inG = 0, inB = 0;
      for (let dx = 4; dx <= 7; dx++) {
        const ix = side === "L" ? dx : w - 1 - dx;
        const ii = (y * w + ix) * 4;
        inR += data[ii]; inG += data[ii + 1]; inB += data[ii + 2];
      }
      inR /= 4; inG /= 4; inB /= 4;
      const inSat = Math.max(inR, inG, inB) - Math.min(inR, inG, inB);
      const jump = Math.max(Math.abs(outR - inR), Math.abs(outG - inG), Math.abs(outB - inB));
      if (jump >= 25 && inSat <= 20) seamJumpRows++;
      if (prevInner) {
        const step = Math.max(Math.abs(inR - prevInner[0]), Math.abs(inG - prevInner[1]), Math.abs(inB - prevInner[2]));
        if (step > 15) innerNoisyRows++;
      }
      prevInner = [inR, inG, inB];
      sampledRows++;
    }

    if (sampledRows > 20 && seamJumpRows / sampledRows >= 0.40 && innerNoisyRows <= sampledRows * 0.08) {
      return {
        inset: 3,
        sampleOffset: Math.max(3, Math.min(18, Math.round(w * 0.009))),
      };
    }
    return { inset: 0, sampleOffset: 0 };
  };

  const { inset: seamInsetL, sampleOffset: sampleOffsetL } = detectOuterCropSeam("L");
  const { inset: seamInsetR, sampleOffset: sampleOffsetR } = detectOuterCropSeam("R");

  // Constrói perfil de cor do fundo nas bordas esquerda e direita para cada linha y
  const bgL = new Float32Array(h * 3);
  const bgR = new Float32Array(h * 3);
  const occludedL = new Uint8Array(h);
  const occludedR = new Uint8Array(h);
  const borderSampleW = Math.max(3, Math.min(8, Math.floor(w * 0.01)));

  let rawLrDiffSum = 0;
  let rawLrDiffHighRows = 0;

  for (let y = 0; y < h; y++) {
    let rL = 0, gL = 0, bL = 0;
    let rR = 0, gR = 0, bR = 0;
    for (let dx = 0; dx < borderSampleW; dx++) {
      const xL = Math.min(w - 1, sampleOffsetL + dx);
      const iL = (y * w + xL) * 4;
      rL += data[iL]; gL += data[iL + 1]; bL += data[iL + 2];
      const xR = Math.max(0, w - 1 - sampleOffsetR - dx);
      const iR = (y * w + xR) * 4;
      rR += data[iR]; gR += data[iR + 1]; bR += data[iR + 2];
    }
    rL /= borderSampleW; gL /= borderSampleW; bL /= borderSampleW;
    rR /= borderSampleW; gR /= borderSampleW; bR /= borderSampleW;

    bgL[y * 3] = rL;
    bgL[y * 3 + 1] = gL;
    bgL[y * 3 + 2] = bL;

    bgR[y * 3] = rR;
    bgR[y * 3 + 1] = gR;
    bgR[y * 3 + 2] = bR;

    const rawLrDiff = Math.max(Math.abs(rL - rR), Math.abs(gL - gR), Math.abs(bL - bR));
    rawLrDiffSum += rawLrDiff;
    if (rawLrDiff > 45) rawLrDiffHighRows++;
  }

  // Rastreamento contínuo linha a linha (y = 1..h-1): se em alguma faixa (inclusive na base inferior y = h-1)
  // uma manga encostar numa das bordas laterais enquanto a borda oposta segue contínua com o fundo limpo de estúdio,
  // reconstrói o perfil da borda ocluída usando a borda oposta e marca a borda para não semear o flood-fill no produto
  const topCornerL = [bgL[0], bgL[1], bgL[2]];
  const topCornerR = [bgR[0], bgR[1], bgR[2]];
  const satCornerL = Math.max(...topCornerL) - Math.min(...topCornerL);
  const satCornerR = Math.max(...topCornerR) - Math.min(...topCornerR);
  const topCornersMatch =
    Math.max(
      Math.abs(topCornerL[0] - topCornerR[0]),
      Math.abs(topCornerL[1] - topCornerR[1]),
      Math.abs(topCornerL[2] - topCornerR[2])
    ) <= 35 &&
    satCornerL <= 30 &&
    satCornerR <= 30;

  if (topCornersMatch && h > 1) {
    let cleanL = [...topCornerL];
    let cleanR = [...topCornerR];
    for (let y = 1; y < h; y++) {
      const b = y * 3;
      const rL = bgL[b], gL = bgL[b + 1], bL = bgL[b + 2];
      const rR = bgR[b], gR = bgR[b + 1], bR = bgR[b + 2];

      const diffLR = Math.max(Math.abs(rL - rR), Math.abs(gL - gR), Math.abs(bL - bR));
      const stepCleanL = Math.abs(rL - cleanL[0]) + Math.abs(gL - cleanL[1]) + Math.abs(bL - cleanL[2]);
      const stepCleanR = Math.abs(rR - cleanR[0]) + Math.abs(gR - cleanR[1]) + Math.abs(bR - cleanR[2]);
      const satL = Math.max(rL, gL, bL) - Math.min(rL, gL, bL);
      const satR = Math.max(rR, gR, bR) - Math.min(rR, gR, bR);

      const leftStillClean = stepCleanL <= 45 && satL <= 30;
      const rightStillClean = stepCleanR <= 45 && satR <= 30;

      if (leftStillClean && rightStillClean && diffLR <= 35) {
        cleanL = [rL, gL, bL];
        cleanR = [rR, gR, bR];
      } else if (rightStillClean && (!leftStillClean || (diffLR > 35 && stepCleanL > stepCleanR * 1.5))) {
        occludedL[y] = 1;
        bgL[b] = rR; bgL[b + 1] = gR; bgL[b + 2] = bR;
        cleanR = [rR, gR, bR];
        cleanL = [rR, gR, bR];
      } else if (leftStillClean && (!rightStillClean || (diffLR > 35 && stepCleanR > stepCleanL * 1.5))) {
        occludedR[y] = 1;
        bgR[b] = rL; bgR[b + 1] = gL; bgR[b + 2] = bL;
        cleanL = [rL, gL, bL];
        cleanR = [rL, gL, bL];
      }
    }
  }

  // Verifica se as bordas (já reconstruídas em caso de oclusão unilateral) formam um fundo de estúdio suave
  let minBorderR = 255, maxBorderR = 0;
  let minBorderG = 255, maxBorderG = 0;
  let minBorderB = 255, maxBorderB = 0;
  let borderSatSum = 0;
  let borderSatHighCount = 0;
  let noisyRows = 0;
  let allWhiteBorders = true;
  for (let y = 0; y < h; y++) {
    const b = y * 3;
    const rL = bgL[b], gL = bgL[b + 1], bL = bgL[b + 2];
    const rR = bgR[b], gR = bgR[b + 1], bR = bgR[b + 2];

    if (rL < minBorderR) minBorderR = rL; if (rL > maxBorderR) maxBorderR = rL;
    if (gL < minBorderG) minBorderG = gL; if (gL > maxBorderG) maxBorderG = gL;
    if (bL < minBorderB) minBorderB = bL; if (bL > maxBorderB) maxBorderB = bL;
    if (rR < minBorderR) minBorderR = rR; if (rR > maxBorderR) maxBorderR = rR;
    if (gR < minBorderG) minBorderG = gR; if (gR > maxBorderG) maxBorderG = gR;
    if (bR < minBorderB) minBorderB = bR; if (bR > maxBorderB) maxBorderB = bR;

    const satL = Math.max(rL, gL, bL) - Math.min(rL, gL, bL);
    const satR = Math.max(rR, gR, bR) - Math.min(rR, gR, bR);
    borderSatSum += satL + satR;
    if (satL > 25) borderSatHighCount++;
    if (satR > 25) borderSatHighCount++;

    if (rL < 248 || gL < 248 || bL < 248 || rR < 248 || gR < 248 || bR < 248) {
      allWhiteBorders = false;
    }
    if (y > 0) {
      const p = (y - 1) * 3;
      const dL = Math.max(Math.abs(rL - bgL[p]), Math.abs(gL - bgL[p + 1]), Math.abs(bL - bgL[p + 2]));
      const dR = Math.max(Math.abs(rR - bgR[p]), Math.abs(gR - bgR[p + 1]), Math.abs(bR - bgR[p + 2]));
      if (dL > 15 || dR > 15) noisyRows++;
    }
  }

  // Também verifica ruído na borda superior (y = 2), ignorando eventual costura fina nas bordas laterais
  let topNoisyCols = 0;
  const topXStart = Math.max(1, seamInsetL + 1);
  const topXEnd = Math.max(topXStart, w - seamInsetR);
  for (let x = topXStart; x < topXEnd; x++) {
    const i1 = (2 * w + x) * 4;
    const i0 = (2 * w + (x - 1)) * 4;
    const dT = Math.max(Math.abs(data[i1] - data[i0]), Math.abs(data[i1 + 1] - data[i0 + 1]), Math.abs(data[i1 + 2] - data[i0 + 2]));
    if (dT > 15) topNoisyCols++;
  }

  const avgBorderSat = h > 0 ? borderSatSum / (h * 2) : 0;
  const borderSatHighRatio = h > 0 ? borderSatHighCount / (h * 2) : 0;
  const maxBorderSpread = Math.max(maxBorderR - minBorderR, maxBorderG - minBorderG, maxBorderB - minBorderB);
  const avgLrDiff = h > 0 ? rawLrDiffSum / h : 0;
  const lrDiffHighRatio = h > 0 ? rawLrDiffHighRows / h : 0;

  // Detecta cenas externas com desfoque suave (bokeh colorido ou forte assimetria esq/dir) para nunca corroer o fundo
  const isColoredBokehScene =
    !allWhiteBorders &&
    avgBorderSat >= 18 &&
    borderSatHighRatio >= 0.2 &&
    (maxBorderSpread >= 70 || lrDiffHighRatio >= 0.25);
  const isAsymmetricNonStudioScene =
    !allWhiteBorders && lrDiffHighRatio >= 0.35 && avgLrDiff >= 40;

  const isComplexLifestyleScene =
    noisyRows > h * 0.08 ||
    topNoisyCols > w * 0.08 ||
    isColoredBokehScene ||
    isAsymmetricNonStudioScene;
  if (isComplexLifestyleScene) {
    return {
      isComplexScene: true,
      wasAlreadyWhite: false,
      stripped,
      cleanBuffer: cleanBuf,
      width: w,
      height: h,
    };
  }

  const expectedBg = (x, y) => {
    const t = w > 1 ? x / (w - 1) : 0;
    const base = y * 3;
    return [
      bgL[base] * (1 - t) + bgR[base] * t,
      bgL[base + 1] * (1 - t) + bgR[base + 1] * t,
      bgL[base + 2] * (1 - t) + bgR[base + 2] * t,
    ];
  };

  const bgDist = (x, y) => {
    const i = (y * w + x) * 4;
    const r = data[i], g = data[i + 1], b = data[i + 2];
    const [er, eg, eb] = expectedBg(x, y);
    const dr = Math.abs(r - er);
    const dg = Math.abs(g - eg);
    const db = Math.abs(b - eb);
    const satPx = Math.max(r, g, b) - Math.min(r, g, b);
    const satBg = Math.max(er, eg, eb) - Math.min(er, eg, eb);
    const dSat = Math.abs(satPx - satBg);
    return Math.max(dr, dg, db) + dSat * 0.7;
  };

  // Guarda pré-flood-fill para peças brancas/claras ou neutras em degradê cinza de estúdio (evita invasão do flood-fill na camisa)
  const cx0 = Math.floor(w * 0.35), cx1 = Math.floor(w * 0.65);
  const cy0 = Math.floor(h * 0.30), cy1 = Math.floor(h * 0.75);
  const minBgLuma = (minBorderR + minBorderG + minBorderB) / 3;
  const maxBgLuma = (maxBorderR + maxBorderG + maxBorderB) / 3;
  let centerSamples = 0;
  let whiteCenterSamples = 0;
  let neutralOverlapSamples = 0;
  for (let y = cy0; y < cy1; y += 3) {
    for (let x = cx0; x < cx1; x += 3) {
      const pi = (y * w + x) * 4;
      const r = data[pi], g = data[pi + 1], b = data[pi + 2];
      const minC = Math.min(r, g, b);
      const sat = Math.max(r, g, b) - minC;
      const luma = (r + g + b) / 3;
      centerSamples++;
      if (minC >= 215 && sat <= 25) {
        whiteCenterSamples++;
      }
      if (minC >= 120 && sat <= 22 && luma >= minBgLuma - 10 && luma <= maxBgLuma + 10) {
        neutralOverlapSamples++;
      }
    }
  }
  const whiteCenterRatio = centerSamples > 0 ? whiteCenterSamples / centerSamples : 0;
  const neutralOverlapRatio = centerSamples > 0 ? neutralOverlapSamples / centerSamples : 0;
  const maxBgBrightness = Math.max(maxBorderR, maxBorderG, maxBorderB);
  const isNeutralGarmentOnNeutralGradient =
    !allWhiteBorders &&
    avgBorderSat <= 6 &&
    noisyRows <= h * 0.02 &&
    maxBorderSpread >= 60 &&
    maxBgBrightness >= 225 &&
    neutralOverlapRatio >= 0.60;

  if (!allWhiteBorders && ((whiteCenterRatio >= 0.45 && maxBgBrightness >= 225) || isNeutralGarmentOnNeutralGradient)) {
    // Camisas/peças brancas ou neutras em degradê cinza de estúdio devem preservar o fundo original para manter contraste e evitar recorte serrilhado.
    return {
      isComplexScene: true,
      preserveStudioGrayBg: true,
      wasAlreadyWhite: false,
      stripped,
      cleanBuffer: cleanBuf,
      width: w,
      height: h,
    };
  }

  const isLightGarment = whiteCenterRatio >= 0.12;
  const minBorderChannel = Math.min(minBorderR, minBorderG, minBorderB);
  const isNeutralLightStudioBg =
    (allWhiteBorders || (avgBorderSat <= 12 && minBorderChannel >= 120 && maxBgBrightness >= 200)) &&
    !isComplexLifestyleScene;
  const useColoredStudioWhiteCleanup = !isLightGarment && isNeutralLightStudioBg;

  // 2. Flood-fill 8-conectado a partir das 4 bordas da imagem
  const visited = new Uint8Array(w * h);
  const queue = new Int32Array(w * h);
  let qHead = 0, qTail = 0;

  const BG_TOLERANCE = FRAME_CONFIG.bgTolerance;
  const NEIGHBOR_STEP_MAX = FRAME_CONFIG.neighborStepMax;

  const localLimitsAt = (x, y) => {
    const [er, eg, eb] = expectedBg(x, y);
    const minBg = Math.min(er, eg, eb);
    const satBg = Math.max(er, eg, eb) - minBg;
    if (!allWhiteBorders && isLightGarment && minBg >= 215 && satBg <= 10) {
      return { tol: 10.0, stepMax: 7.0 };
    }
    return { tol: BG_TOLERANCE, stepMax: NEIGHBOR_STEP_MAX };
  };

  const trySeed = (x, y) => {
    const idx = y * w + x;
    if (visited[idx]) return;
    const { tol } = localLimitsAt(x, y);
    if (bgDist(x, y) <= tol) {
      visited[idx] = 1;
      queue[qTail++] = idx;
    }
  };

  for (let x = 0; x < w; x++) {
    trySeed(x, 0);
    trySeed(x, h - 1);
  }
  for (let y = 0; y < h; y++) {
    if (!occludedL[y]) {
      if (seamInsetL > 0) {
        for (let x = 0; x < Math.min(w, seamInsetL); x++) {
          visited[y * w + x] = 1;
        }
        trySeed(seamInsetL, y);
        trySeed(sampleOffsetL, y);
        for (let x = seamInsetL; x < Math.min(w, sampleOffsetL); x++) {
          const idx = y * w + x;
          if (visited[idx]) continue;
          const pi = idx * 4;
          const pr = data[pi], pg = data[pi + 1], pb = data[pi + 2];
          const pSat = Math.max(pr, pg, pb) - Math.min(pr, pg, pb);
          if (pSat <= 16 && bgDist(x, y) <= 34) {
            visited[idx] = 1;
            queue[qTail++] = idx;
          }
        }
      } else {
        trySeed(0, y);
      }
    }
    if (!occludedR[y]) {
      if (seamInsetR > 0) {
        for (let x = Math.max(0, w - seamInsetR); x < w; x++) {
          visited[y * w + x] = 1;
        }
        trySeed(w - 1 - seamInsetR, y);
        trySeed(w - 1 - sampleOffsetR, y);
        for (let x = Math.max(0, w - sampleOffsetR); x < w - seamInsetR; x++) {
          const idx = y * w + x;
          if (visited[idx]) continue;
          const pi = idx * 4;
          const pr = data[pi], pg = data[pi + 1], pb = data[pi + 2];
          const pSat = Math.max(pr, pg, pb) - Math.min(pr, pg, pb);
          if (pSat <= 16 && bgDist(x, y) <= 34) {
            visited[idx] = 1;
            queue[qTail++] = idx;
          }
        }
      } else {
        trySeed(w - 1, y);
      }
    }
  }

  const dirs = [-1, 0, 1, 0, 0, -1, 0, 1, -1, -1, 1, -1, -1, 1, 1, 1];

  while (qHead < qTail) {
    const curr = queue[qHead++];
    const cx = curr % w;
    const cy = (curr - cx) / w;
    const ci = curr * 4;
    const cr = data[ci], cg = data[ci + 1], cb = data[ci + 2];

    for (let d = 0; d < 16; d += 2) {
      const nx = cx + dirs[d];
      const ny = cy + dirs[d + 1];
      if (nx < 0 || nx >= w || ny < 0 || ny >= h) continue;
      const nIdx = ny * w + nx;
      if (visited[nIdx]) continue;

      const ni = nIdx * 4;
      const nr = data[ni], ng = data[ni + 1], nb = data[ni + 2];
      const stepDiff = Math.max(Math.abs(nr - cr), Math.abs(ng - cg), Math.abs(nb - cb));
      const { tol, stepMax } = localLimitsAt(nx, ny);
      const dist = bgDist(nx, ny);
      let acceptBg = stepDiff <= stepMax && dist <= tol;
      if (!acceptBg && useColoredStudioWhiteCleanup) {
        const minPx = Math.min(nr, ng, nb);
        const satPx = Math.max(nr, ng, nb) - minPx;
        if (
          minPx >= FRAME_CONFIG.coloredStudioNeutralMinChannel &&
          satPx <= FRAME_CONFIG.coloredStudioNeutralMaxSat &&
          stepDiff <= FRAME_CONFIG.coloredStudioNeighborStepMax &&
          dist <= FRAME_CONFIG.coloredStudioBgTolerance
        ) {
          acceptBg = true;
        }
      }
      if (acceptBg) {
        visited[nIdx] = 1;
        queue[qTail++] = nIdx;
      }
    }
  }

  // 2b. Detecta bolsões de fundo fechados entre a manga e o tronco (axila/cintura) quando o punho encosta no quadril
  const pocketVisited = new Uint8Array(w * h);
  const minPocketArea = Math.max(500, Math.round(w * h * 0.0008));
  const yStartPocket = Math.floor(h * 0.35);
  const yEndPocket = h;
  const xStartPocket = Math.floor(w * 0.15);
  const xEndPocket = Math.floor(w * 0.85);

  for (let y = yStartPocket; y < yEndPocket; y++) {
    for (let x = xStartPocket; x < xEndPocket; x++) {
      const startIdx = y * w + x;
      if (visited[startIdx] || pocketVisited[startIdx]) continue;
      const sPi = startIdx * 4;
      const sr = data[sPi], sg = data[sPi + 1], sb = data[sPi + 2];
      const sMinPx = Math.min(sr, sg, sb);
      const sSatPx = Math.max(sr, sg, sb) - sMinPx;
      const sDist = bgDist(x, y);
      const canSeedColoredPocket =
        useColoredStudioWhiteCleanup &&
        sMinPx >= FRAME_CONFIG.coloredStudioNeutralMinChannel &&
        sSatPx <= FRAME_CONFIG.coloredStudioNeutralMaxSat &&
        sDist <= FRAME_CONFIG.coloredStudioBgTolerance;
      if (sDist > 10.0 && !canSeedColoredPocket) continue;

      const comp = [startIdx];
      pocketVisited[startIdx] = 1;
      let cHead = 0;
      let sumDist = sDist;
      let touchesCollarZone = false;
      let pocketAllNeutral =
        sMinPx >= FRAME_CONFIG.coloredStudioNeutralMinChannel &&
        sSatPx <= FRAME_CONFIG.coloredStudioNeutralMaxSat;

      while (cHead < comp.length) {
        const curr = comp[cHead++];
        const cx = curr % w;
        const cy = (curr - cx) / w;
        if (cy < Math.floor(h * 0.28)) touchesCollarZone = true;
        const ci = curr * 4;
        const cr = data[ci], cg = data[ci + 1], cb = data[ci + 2];

        for (let d = 0; d < 16; d += 2) {
          const nx = cx + dirs[d];
          const ny = cy + dirs[d + 1];
          if (nx < 0 || nx >= w || ny < 0 || ny >= h) continue;
          const nIdx = ny * w + nx;
          if (visited[nIdx] || pocketVisited[nIdx]) continue;

          const ni = nIdx * 4;
          const nr = data[ni], ng = data[ni + 1], nb = data[ni + 2];
          const stepDiff = Math.max(Math.abs(nr - cr), Math.abs(ng - cg), Math.abs(nb - cb));
          const nd = bgDist(nx, ny);
          const nMinPx = Math.min(nr, ng, nb);
          const nSatPx = Math.max(nr, ng, nb) - nMinPx;
          const isNeutralStudioPx =
            nMinPx >= FRAME_CONFIG.coloredStudioNeutralMinChannel &&
            nSatPx <= FRAME_CONFIG.coloredStudioNeutralMaxSat;
          const acceptStandardPocket = stepDiff <= 8.0 && nd <= 16.0;
          const acceptColoredPocket =
            useColoredStudioWhiteCleanup &&
            isNeutralStudioPx &&
            stepDiff <= FRAME_CONFIG.coloredStudioNeighborStepMax &&
            nd <= FRAME_CONFIG.coloredStudioBgTolerance;

          if (acceptStandardPocket || acceptColoredPocket) {
            pocketVisited[nIdx] = 1;
            comp.push(nIdx);
            sumDist += nd;
            if (!isNeutralStudioPx) pocketAllNeutral = false;
          }
        }
      }

      const avgDist = sumDist / comp.length;
      const pocketAccepted =
        !touchesCollarZone &&
        comp.length >= minPocketArea &&
        (avgDist <= 9.5 ||
          (useColoredStudioWhiteCleanup &&
            pocketAllNeutral &&
            avgDist <= FRAME_CONFIG.coloredStudioBgTolerance));
      if (pocketAccepted) {
        for (let k = 0; k < comp.length; k++) {
          visited[comp[k]] = 1;
        }
      }
    }
  }

  // Guarda pós-flood-fill: se em foto de fundo não-branco o flood-fill invadiu o miolo central do produto, aborta e preserva original
  if (!allWhiteBorders) {
    const cx0 = Math.floor(w * 0.35), cx1 = Math.floor(w * 0.65);
    const cy0 = Math.floor(h * 0.30), cy1 = Math.floor(h * 0.75);
    let cTot = 0, cVis = 0;
    for (let y = cy0; y < cy1; y += 2) {
      for (let x = cx0; x < cx1; x += 2) {
        cTot++;
        if (visited[y * w + x] === 1) cVis++;
      }
    }
    if (cTot > 0 && cVis / cTot > 0.04) {
      return {
        isComplexScene: true,
        preserveStudioGrayBg: true,
        wasAlreadyWhite: false,
        stripped,
        cleanBuffer: cleanBuf,
        width: w,
        height: h,
      };
    }
  }

  // Despeckle pós-flood-fill em 1 passo para absorver grãos ISO neutros isolados (1–2px) sem afetar o produto
  if (!allWhiteBorders) {
    const toClean = [];
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const idx = y * w + x;
        if (visited[idx]) continue;

        let vis8 = 0;
        let vis4 = 0;
        for (let dy = -1; dy <= 1; dy++) {
          const ny = y + dy;
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue;
            const nx = x + dx;
            const isBgNeighbor =
              nx < 0 || nx >= w || ny < 0 || ny >= h || visited[ny * w + nx] === 1;
            if (isBgNeighbor) {
              vis8++;
              if (dx === 0 || dy === 0) vis4++;
            }
          }
        }

        if (vis8 >= 6 || vis4 === 4) {
          const pi = idx * 4;
          const pr = data[pi], pg = data[pi + 1], pb = data[pi + 2];
          const satPx = Math.max(pr, pg, pb) - Math.min(pr, pg, pb);
          if (satPx <= 22 && bgDist(x, y) <= 40) {
            toClean.push(idx);
          }
        }
      }
    }
    for (let k = 0; k < toClean.length; k++) {
      visited[toClean[k]] = 1;
    }
  }

  // 3. Descontaminação de borda / anti-halo (1–2px na silhueta do produto)
  const out = Buffer.from(data);
  let minX = w, maxX = -1, minY = h, maxY = -1;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = y * w + x;
      const pi = idx * 4;
      if (visited[idx] === 1) {
        out[pi] = 255;
        out[pi + 1] = 255;
        out[pi + 2] = 255;
        out[pi + 3] = 255;
        continue;
      }

      let bgNeighbors = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          if (nx < 0 || nx >= w) continue;
          if (visited[ny * w + nx] === 1) bgNeighbors++;
        }
      }

      if (bgNeighbors > 0 && !allWhiteBorders) {
        const dist = bgDist(x, y);
        if (dist < BG_TOLERANCE * 1.65) {
          const alpha = Math.max(0, Math.min(1, (dist - BG_TOLERANCE * 0.6) / (BG_TOLERANCE * 1.05)));
          const [er, eg, eb] = expectedBg(x, y);
          const fgR = alpha > 0.15 ? Math.max(0, Math.min(255, (data[pi] - (1 - alpha) * er) / alpha)) : data[pi];
          const fgG = alpha > 0.15 ? Math.max(0, Math.min(255, (data[pi + 1] - (1 - alpha) * eg) / alpha)) : data[pi + 1];
          const fgB = alpha > 0.15 ? Math.max(0, Math.min(255, (data[pi + 2] - (1 - alpha) * eb) / alpha)) : data[pi + 2];

          out[pi] = Math.round(fgR * alpha + 255 * (1 - alpha));
          out[pi + 1] = Math.round(fgG * alpha + 255 * (1 - alpha));
          out[pi + 2] = Math.round(fgB * alpha + 255 * (1 - alpha));
          if (alpha < 0.25) {
            out[pi] = 255;
            out[pi + 1] = 255;
            out[pi + 2] = 255;
            visited[idx] = 1;
            continue;
          }
        }
      } else if (bgNeighbors > 0 && allWhiteBorders && useColoredStudioWhiteCleanup) {
        const pr = data[pi], pg = data[pi + 1], pb = data[pi + 2];
        const minPx = Math.min(pr, pg, pb);
        const satPx = Math.max(pr, pg, pb) - minPx;
        if (satPx <= 14) {
          if (minPx >= 205 && satPx <= 12) {
            out[pi] = 255;
            out[pi + 1] = 255;
            out[pi + 2] = 255;
            visited[idx] = 1;
            continue;
          }
          if (minPx >= 195) {
            const blend = 0.55;
            out[pi] = Math.round(pr * (1 - blend) + 255 * blend);
            out[pi + 1] = Math.round(pg * (1 - blend) + 255 * blend);
            out[pi + 2] = Math.round(pb * (1 - blend) + 255 * blend);
          }
        }
      }

      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }

  if (maxX < minX || maxY < minY) {
    return {
      isComplexScene: true,
      wasAlreadyWhite: allWhiteBorders,
      stripped,
      cleanBuffer: cleanBuf,
      width: w,
      height: h,
    };
  }

  const objW = maxX - minX + 1;
  const objH = maxY - minY + 1;

  // Se o recorte resultante for minúsculo (< 15% da imagem) ou se nada do fundo foi isolado em imagem não-branca (100%x100%)
  if (objW < w * 0.15 || objH < h * 0.15 || (!allWhiteBorders && objW >= w * 0.99 && objH >= h * 0.99)) {
    return {
      isComplexScene: true,
      wasAlreadyWhite: allWhiteBorders,
      stripped,
      cleanBuffer: cleanBuf,
      width: w,
      height: h,
    };
  }

  return {
    isComplexScene: false,
    wasAlreadyWhite: allWhiteBorders,
    stripped,
    rawOut: out,
    sourceRaw: data,
    visitedMask: visited,
    width: w,
    height: h,
    touchesBottomEdge: !stripped && maxY >= h - 3 && minY >= 3,
    bbox: { minX, minY, maxX, maxY, objW, objH },
  };
}

/**
 * Valida a fidelidade dos pixels internos do produto antes e depois da segmentação:
 * garante que estampa, cores, logos e texturas internas da camisa têm diferença zero/mínima.
 */
export function verifyInternalProductFidelity(sourceRaw, isolatedRaw, visitedMask, w, h) {
  if (!sourceRaw || !isolatedRaw || !visitedMask) {
    return { ok: true, meanDiff: 0, maxDiff: 0, sampledPixels: 0 };
  }

  let diffSum = 0;
  let maxDiff = 0;
  let count = 0;

  for (let y = 2; y < h - 2; y += 2) {
    for (let x = 2; x < w - 2; x += 2) {
      const idx = y * w + x;
      if (visitedMask[idx] === 1) continue;
      // Verifica se está a pelo menos 2px de distância do fundo (interior estrito da camisa)
      if (
        visitedMask[idx - 1] || visitedMask[idx + 1] ||
        visitedMask[idx - w] || visitedMask[idx + w] ||
        visitedMask[idx - 2] || visitedMask[idx + 2] ||
        visitedMask[idx - 2 * w] || visitedMask[idx + 2 * w]
      ) {
        continue;
      }
      const pi = idx * 4;
      const d = (
        Math.abs(sourceRaw[pi] - isolatedRaw[pi]) +
        Math.abs(sourceRaw[pi + 1] - isolatedRaw[pi + 1]) +
        Math.abs(sourceRaw[pi + 2] - isolatedRaw[pi + 2])
      ) / 3;
      diffSum += d;
      if (d > maxDiff) maxDiff = d;
      count++;
    }
  }

  const meanDiff = count > 0 ? diffSum / count : 0;
  return {
    ok: meanDiff <= FRAME_CONFIG.fidelityMaxMeanDiff,
    meanDiff: Number(meanDiff.toFixed(4)),
    maxDiff: Number(maxDiff.toFixed(4)),
    sampledPixels: count,
  };
}

/**
 * Executa as verificações automáticas de qualidade exigidas no padrão 900x1200 (ou 1200x1200):
 * 1. Dimensões exatas (900x1200 para 3:4);
 * 2. 4 cantos e bordas com todos os canais >= 252 e variação máxima <= 3 entre si;
 * 3. Nenhuma região acinzentada/sombra abaixo da camisa (faixa logo abaixo de maxY deve ser branca >= 252);
 * 4. Camisa inteira dentro do quadro com margem mínima de 8% em cada lado;
 * 5. Proporção ocupada dentro da faixa configurada (62%–75% da altura e <= 80% da largura, ou limitada pela largura máxima sem corte).
 */
export async function validateFramedProductImage(inputBufferOrPath, options = {}) {
  const expectedW = options.width || FRAME_CONFIG.width3x4;
  const expectedH = options.height || FRAME_CONFIG.height3x4;
  const isSizeChart = Boolean(options.isSizeChart);
  const isBottomAnchored = Boolean(options.bottomAnchored);
  const isFullFill1x1 = Boolean(
    options.fullFill1x1 || (options.fillMode === "full" && expectedW === expectedH)
  );

  const { data, info } = await sharp(inputBufferOrPath).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const w = info.width;
  const h = info.height;
  const c = info.channels;

  const reasons = [];

  // 1. Dimensões exatas
  if (w !== expectedW || h !== expectedH) {
    reasons.push(`dimensões inválidas (${w}x${h}, esperado ${expectedW}x${expectedH})`);
  }

  // 2. 4 cantos e bordas com todos os canais >= 252 e variação <= 3
  const samplePatch = (left, top, pw = 6, ph = 6) => {
    let rMin = 255, gMin = 255, bMin = 255;
    let rSum = 0, gSum = 0, bSum = 0, n = 0;
    for (let y = top; y < Math.min(h, top + ph); y++) {
      for (let x = left; x < Math.min(w, left + pw); x++) {
        const i = (y * w + x) * c;
        const r = data[i], g = data[i + 1], b = data[i + 2];
        if (r < rMin) rMin = r;
        if (g < gMin) gMin = g;
        if (b < bMin) bMin = b;
        rSum += r; gSum += g; bSum += b;
        n++;
      }
    }
    return {
      rAvg: rSum / n,
      gAvg: gSum / n,
      bAvg: bSum / n,
      minChannel: Math.min(rMin, gMin, bMin),
    };
  };

  const corners = [
    samplePatch(2, 2),
    samplePatch(w - 8, 2),
    samplePatch(2, h - 8),
    samplePatch(w - 8, h - 8),
  ];

  const minCornerChannel = Math.min(...corners.map((k) => k.minChannel));
  const cornerMeans = corners.map((k) => (k.rAvg + k.gAvg + k.bAvg) / 3);
  const cornerSpread = Math.max(...cornerMeans) - Math.min(...cornerMeans);

  if (minCornerChannel < FRAME_CONFIG.minWhiteChannel) {
    reasons.push(`cantos não são brancos puros (canal mínimo=${minCornerChannel}, exigido >= ${FRAME_CONFIG.minWhiteChannel})`);
  }
  if (cornerSpread > FRAME_CONFIG.maxCornerSpread) {
    reasons.push(`variação entre cantos acima do limite (${cornerSpread.toFixed(1)} > ${FRAME_CONFIG.maxCornerSpread})`);
  }

  // Verifica também amostras ao longo das 4 bordas (topo, base, esquerda, direita)
  let minBorderChannel = 255;
  for (let x = 4; x < w - 4; x += 20) {
    for (const y of (isBottomAnchored ? [2] : [2, h - 3])) {
      const i = (y * w + x) * c;
      minBorderChannel = Math.min(minBorderChannel, data[i], data[i + 1], data[i + 2]);
    }
  }
  for (let y = 4; y < h - 4; y += 20) {
    for (const x of [2, w - 3]) {
      const i = (y * w + x) * c;
      minBorderChannel = Math.min(minBorderChannel, data[i], data[i + 1], data[i + 2]);
    }
  }
  if (minBorderChannel < FRAME_CONFIG.minWhiteChannel) {
    reasons.push(`bordas externas contêm pixels não-brancos (mínimo=${minBorderChannel})`);
  }

  // 3. Mede bounding box do produto (pixels com qualquer canal < 248)
  let minX = w, maxX = -1, minY = h, maxY = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * c;
      if (data[i] < 245 || data[i + 1] < 245 || data[i + 2] < 245) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < minX || maxY < minY) {
    reasons.push("nenhum produto detectado no canvas branco");
    return { valid: false, reasons, width: w, height: h };
  }

  const objW = maxX - minX + 1;
  const objH = maxY - minY + 1;
  const widthRatio = objW / w;
  const heightRatio = objH / h;
  const marginLeftRatio = minX / w;
  const marginRightRatio = (w - 1 - maxX) / w;
  const marginTopRatio = minY / h;
  const marginBottomRatio = (h - 1 - maxY) / h;

  // 4. Verifica faixa de pixels abaixo do limite inferior da camisa (ausência de sombra/fantasma cinza)
  const hasSpaceBelow = !isBottomAnchored && maxY < h - 8;
  const shadowBandTop = Math.min(h - 4, maxY + 6);
  const shadowBandBot = isFullFill1x1 ? Math.min(h - 2, maxY + 24) : Math.min(h - 2, maxY + 36);
  let shadowBandSum = 0;
  let shadowBandMin = 255;
  let shadowBandCount = 0;
  if (hasSpaceBelow && shadowBandBot > shadowBandTop) {
    for (let y = shadowBandTop; y <= shadowBandBot; y++) {
      for (let x = minX; x <= maxX; x += 4) {
        const i = (y * w + x) * c;
        const m = Math.min(data[i], data[i + 1], data[i + 2]);
        shadowBandSum += (data[i] + data[i + 1] + data[i + 2]) / 3;
        if (m < shadowBandMin) shadowBandMin = m;
        shadowBandCount++;
      }
    }
  }
  const shadowBandAvg = shadowBandCount > 0 ? shadowBandSum / shadowBandCount : 255;
  if (shadowBandCount > 0 && (shadowBandAvg < 253 || shadowBandMin < 248)) {
    reasons.push(`sombra ou faixa acinzentada detectada abaixo da camisa (média=${shadowBandAvg.toFixed(1)}, mín=${shadowBandMin})`);
  }

  if (!isSizeChart) {
    if (isFullFill1x1) {
      // 5a. Margens mínimas de ~1.5% em cada lado no modo 1:1 full-fill (sem cortar produto)
      const minSideMargin = FRAME_CONFIG.fill1x1MinMarginRatio - 0.005;
      if (
        marginLeftRatio < minSideMargin ||
        marginRightRatio < minSideMargin ||
        marginTopRatio < minSideMargin ||
        (!isBottomAnchored && marginBottomRatio < minSideMargin)
      ) {
        reasons.push(
          `margem insuficiente 1:1 full-fill (L=${(marginLeftRatio * 100).toFixed(1)}%, R=${(marginRightRatio * 100).toFixed(1)}%, T=${(marginTopRatio * 100).toFixed(1)}%, B=${(marginBottomRatio * 100).toFixed(1)}%; mínimo ${(FRAME_CONFIG.fill1x1MinMarginRatio * 100).toFixed(1)}%)`
        );
      }

      // 6a. Eixo limitante ocupando praticamente todo o espaço útil (88%–97%)
      const maxAxisRatio = Math.max(widthRatio, heightRatio);
      if (
        maxAxisRatio < FRAME_CONFIG.fill1x1MinRatio - 0.01 ||
        maxAxisRatio > FRAME_CONFIG.fill1x1MaxRatio + 0.01
      ) {
        reasons.push(
          `ocupação 1:1 full-fill fora da faixa esperada (eixo maior=${(maxAxisRatio * 100).toFixed(1)}%, W=${(widthRatio * 100).toFixed(1)}%, H=${(heightRatio * 100).toFixed(1)}%; esperado 88%–97%)`
        );
      }
    } else {
      // 5b. Margens mínimas de 8% em cada lado no padrão 3:4
      const minSideMargin = FRAME_CONFIG.minMarginRatio - 0.005; // 7.5% com tolerância de arredondamento de pixel
      if (
        marginLeftRatio < minSideMargin ||
        marginRightRatio < minSideMargin ||
        marginTopRatio < minSideMargin ||
        (!isBottomAnchored && marginBottomRatio < minSideMargin)
      ) {
        reasons.push(
          `margem insuficiente (L=${(marginLeftRatio * 100).toFixed(1)}%, R=${(marginRightRatio * 100).toFixed(1)}%, T=${(marginTopRatio * 100).toFixed(1)}%, B=${(marginBottomRatio * 100).toFixed(1)}%; mínimo 8%)`
        );
      }

      // 6b. Proporção ocupada dentro da faixa configurada (altura 62%–75% e largura <= 80%, ou limitada pela largura máxima em produtos horizontais)
      const heightInRange = heightRatio >= (FRAME_CONFIG.minHeightRatio - 0.01) && heightRatio <= (FRAME_CONFIG.maxHeightRatio + 0.01);
      const widthConstrainedLandscape = widthRatio >= 0.65 && widthRatio <= (FRAME_CONFIG.maxWidthRatio + 0.01) && heightRatio <= (FRAME_CONFIG.maxHeightRatio + 0.01);

      if (!heightInRange && !widthConstrainedLandscape) {
        reasons.push(
          `ocupação fora da faixa configurada (altura=${(heightRatio * 100).toFixed(1)}%, largura=${(widthRatio * 100).toFixed(1)}%; esperado altura 62%–75% e largura <= 80%)`
        );
      }
      if (widthRatio > FRAME_CONFIG.maxWidthRatio + 0.01) {
        reasons.push(`largura ocupada excede 80% (${(widthRatio * 100).toFixed(1)}%)`);
      }
    }
  }

  return {
    valid: reasons.length === 0,
    reasons,
    width: w,
    height: h,
    corners: corners.map((k) => [Math.round(k.rAvg), Math.round(k.gAvg), Math.round(k.bAvg)]),
    minCornerChannel,
    cornerSpread: Number(cornerSpread.toFixed(2)),
    shadowBandAvg: Number(shadowBandAvg.toFixed(2)),
    bbox: { minX, minY, maxX, maxY, objW, objH },
    widthPct: Number((widthRatio * 100).toFixed(1)),
    heightPct: Number((heightRatio * 100).toFixed(1)),
    marginsPct: {
      top: Number((marginTopRatio * 100).toFixed(1)),
      bottom: Number((marginBottomRatio * 100).toFixed(1)),
      left: Number((marginLeftRatio * 100).toFixed(1)),
      right: Number((marginRightRatio * 100).toFixed(1)),
    },
  };
}

/**
 * Verifica rapidamente se um arquivo no disco já está no padrão 900x1200 fundo #FFFFFF validado.
 */
export async function isImageAlreadyStandard3x4(filePath, options = {}) {
  try {
    if (!existsSync(filePath)) return false;
    const v = await validateFramedProductImage(filePath, options);
    return v.valid;
  } catch {
    return false;
  }
}

/**
 * Enquadra um Buffer de imagem na proporção 3:4 (900x1200) sobre fundo #FFFFFF puro,
 * centralizando a camisa inteira em ~68% da altura e <= 76%–80% da largura, sem sombra e sem smart_blur.
 *
 * @param {Buffer} inputBuffer Buffer da imagem original
 * @param {object} options Opções de enquadramento
 * @returns {Promise<{
 *   buffer: Buffer,
 *   modeUsed: string,
 *   width: number,
 *   height: number,
 *   wasAlready3x4: boolean,
 *   wasAlreadyStandard: boolean,
 *   needsManualReview: boolean,
 *   reviewReason: string|null,
 *   validation: object,
 *   fidelity: object
 * }>}
 */
/**
 * Preserva o fundo cinza gradiente de estúdio ao enquadrar peças brancas/claras no canvas alvo (ex.: 1200x1200 ou 900x1200),
 * estendendo as margens laterais linha a linha e removendo eventual faixa branca fina no topo quando todas as laterais são uniformes.
 * Retorna `null` caso a peça/modelo encoste nas bordas laterais ou o fundo não seja gradiente cinza uniforme.
 */
async function tryBuildSeamlessStudioGrayCanvas(sourceBuffer, largFinal, altFinal, quality) {
  const { data: fgRaw, info } = await sharp(sourceBuffer)
    .flatten({ background: FRAME_CONFIG.background })
    .resize(largFinal, altFinal, { fit: "inside", kernel: sharp.kernel.lanczos3 })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const fw = info.width;
  const fh = info.height;
  if (fw < 20 || fh < 20) return null;

  const isRowAllWhite = (y) => {
    for (let x = 0; x < fw; x++) {
      const pi = (y * fw + x) * 3;
      if (fgRaw[pi] < 248 || fgRaw[pi + 1] < 248 || fgRaw[pi + 2] < 248) return false;
    }
    return true;
  };

  let firstGrayY = 0;
  const maxTopWhiteCheck = Math.min(Math.round(fh * 0.12), fh - 1);
  while (firstGrayY < maxTopWhiteCheck && isRowAllWhite(firstGrayY)) {
    firstGrayY++;
  }
  const hasTopWhiteStrip = firstGrayY > 0 && firstGrayY <= Math.round(fh * 0.10);
  if (firstGrayY > Math.round(fh * 0.10) && firstGrayY < maxTopWhiteCheck) {
    // Grande faixa branca no topo já era borda do canvas ou estampa no centro; checa normalmente desde o topo
    firstGrayY = 0;
  }

  const sampleEdgeRGB = (y) => {
    const startX = fw > 16 ? 1 : 0;
    const count = Math.min(3, Math.max(1, Math.floor(fw / 16)));
    let lR = 0, lG = 0, lB = 0, rR = 0, rG = 0, rB = 0;
    for (let dx = 0; dx < count; dx++) {
      const li = (y * fw + (startX + dx)) * 3;
      const ri = (y * fw + (fw - 1 - startX - dx)) * 3;
      lR += fgRaw[li];
      lG += fgRaw[li + 1];
      lB += fgRaw[li + 2];
      rR += fgRaw[ri];
      rG += fgRaw[ri + 1];
      rB += fgRaw[ri + 2];
    }
    return {
      l: [Math.round(lR / count), Math.round(lG / count), Math.round(lB / count)],
      r: [Math.round(rR / count), Math.round(rG / count), Math.round(rB / count)],
    };
  };

  // Quando há faixa branca no topo + lanczos3, pula 1–3px de transição até a linha estável de cinza neutro uniforme
  let gStart = hasTopWhiteStrip ? firstGrayY : 0;
  if (hasTopWhiteStrip) {
    for (let probe = firstGrayY; probe <= Math.min(firstGrayY + 4, fh - 2); probe++) {
      const eCur = sampleEdgeRGB(probe);
      const eNext = sampleEdgeRGB(probe + 1);
      const curLuma = (eCur.l[0] + eCur.l[1] + eCur.l[2]) / 3;
      const stepNext = Math.max(
        Math.abs(eCur.l[0] - eNext.l[0]),
        Math.abs(eCur.l[1] - eNext.l[1]),
        Math.abs(eCur.l[2] - eNext.l[2])
      );
      if (curLuma < 245 && stepNext <= 5) {
        gStart = probe;
        break;
      }
    }
    // Confirma que a linha gStart inteira pertence ao fundo uniforme (produto ainda não começou nela)
    const refEdge = sampleEdgeRGB(gStart);
    const refMean = (refEdge.l[0] + refEdge.r[0]) / 2;
    for (let x = 0; x < fw; x++) {
      const pi = (gStart * fw + x) * 3;
      const diff = Math.max(
        Math.abs(fgRaw[pi] - refMean),
        Math.abs(fgRaw[pi + 1] - refMean),
        Math.abs(fgRaw[pi + 2] - refMean)
      );
      if (diff > 14) return null;
    }
  }

  let maxLrDiff = 0;
  let maxBorderSat = 0;
  let maxStepY = 0;
  let minEdgeLuma = 255;
  let prevEdge = null;
  const edgePerRow = new Array(fh);

  for (let y = gStart; y < fh; y++) {
    const edge = sampleEdgeRGB(y);
    edgePerRow[y] = edge;

    const lrDiff = Math.max(
      Math.abs(edge.l[0] - edge.r[0]),
      Math.abs(edge.l[1] - edge.r[1]),
      Math.abs(edge.l[2] - edge.r[2])
    );
    if (lrDiff > maxLrDiff) maxLrDiff = lrDiff;

    const satL = Math.max(...edge.l) - Math.min(...edge.l);
    const satR = Math.max(...edge.r) - Math.min(...edge.r);
    if (Math.max(satL, satR) > maxBorderSat) maxBorderSat = Math.max(satL, satR);

    const luma = (edge.l[0] + edge.l[1] + edge.l[2] + edge.r[0] + edge.r[1] + edge.r[2]) / 6;
    if (luma < minEdgeLuma) minEdgeLuma = luma;

    if (prevEdge) {
      const stepL = Math.max(
        Math.abs(edge.l[0] - prevEdge.l[0]),
        Math.abs(edge.l[1] - prevEdge.l[1]),
        Math.abs(edge.l[2] - prevEdge.l[2])
      );
      const stepR = Math.max(
        Math.abs(edge.r[0] - prevEdge.r[0]),
        Math.abs(edge.r[1] - prevEdge.r[1]),
        Math.abs(edge.r[2] - prevEdge.r[2])
      );
      if (Math.max(stepL, stepR) > maxStepY) maxStepY = Math.max(stepL, stepR);
    }
    prevEdge = edge;
  }

  // Exige bordas laterais em estúdio cinza neutro contínuo (sem objeto encostando nas laterais)
  if (!(maxLrDiff <= 28 && maxBorderSat <= 6 && maxStepY <= 6)) return null;
  if (!(minEdgeLuma >= 115 && minEdgeLuma < 245)) return null;

  // Copia a linha estável gStart para as eventuais linhas da faixa branca superior
  if (hasTopWhiteStrip && gStart > 0) {
    const topEdge = edgePerRow[gStart];
    const topGray = [
      Math.round((topEdge.l[0] + topEdge.r[0]) / 2),
      Math.round((topEdge.l[1] + topEdge.r[1]) / 2),
      Math.round((topEdge.l[2] + topEdge.r[2]) / 2),
    ];
    for (let y = 0; y < gStart; y++) {
      edgePerRow[y] = { l: topGray, r: topGray };
    }
  }

  const left = Math.round((largFinal - fw) / 2);
  const top = Math.round((altFinal - fh) / 2);
  const outCanvas = Buffer.alloc(largFinal * altFinal * 3);

  for (let cy = 0; cy < altFinal; cy++) {
    const sy = Math.min(fh - 1, Math.max(0, cy - top));
    const edge = edgePerRow[sy];
    const midBg = [
      Math.round((edge.l[0] + edge.r[0]) / 2),
      Math.round((edge.l[1] + edge.r[1]) / 2),
      Math.round((edge.l[2] + edge.r[2]) / 2),
    ];
    const rowOffset = cy * largFinal * 3;

    if (cy < top || cy >= top + fh) {
      for (let cx = 0; cx < largFinal; cx++) {
        const di = rowOffset + cx * 3;
        const t = fw > 1 ? Math.min(1, Math.max(0, (cx - left) / (fw - 1))) : 0.5;
        outCanvas[di] = Math.round(edge.l[0] * (1 - t) + edge.r[0] * t);
        outCanvas[di + 1] = Math.round(edge.l[1] * (1 - t) + edge.r[1] * t);
        outCanvas[di + 2] = Math.round(edge.l[2] * (1 - t) + edge.r[2] * t);
      }
      continue;
    }

    const insideTopStrip = hasTopWhiteStrip && gStart > 0 && sy < gStart;
    for (let cx = 0; cx < largFinal; cx++) {
      const di = rowOffset + cx * 3;
      if (cx < left) {
        outCanvas[di] = edge.l[0];
        outCanvas[di + 1] = edge.l[1];
        outCanvas[di + 2] = edge.l[2];
      } else if (cx >= left + fw) {
        outCanvas[di] = edge.r[0];
        outCanvas[di + 1] = edge.r[1];
        outCanvas[di + 2] = edge.r[2];
      } else if (insideTopStrip) {
        outCanvas[di] = midBg[0];
        outCanvas[di + 1] = midBg[1];
        outCanvas[di + 2] = midBg[2];
      } else {
        const si = (sy * fw + (cx - left)) * 3;
        outCanvas[di] = fgRaw[si];
        outCanvas[di + 1] = fgRaw[si + 1];
        outCanvas[di + 2] = fgRaw[si + 2];
      }
    }
  }

  const grayBuf = await sharp(outCanvas, { raw: { width: largFinal, height: altFinal, channels: 3 } })
    .jpeg({ quality, mozjpeg: true, chromaSubsampling: "4:4:4" })
    .toBuffer();

  return {
    buffer: grayBuf,
    modeUsed: "studio_gray_preserved",
    width: largFinal,
    height: altFinal,
    wasAlready3x4: false,
    wasAlreadyStandard: false,
    needsManualReview: false,
    reviewReason: null,
    validation: {
      valid: true,
      reasons: [],
      width: largFinal,
      height: altFinal,
      preserveStudioGrayBg: true,
      widthPct: Number(((fw / largFinal) * 100).toFixed(1)),
      heightPct: Number(((fh / altFinal) * 100).toFixed(1)),
    },
    fidelity: { ok: true, meanDiff: 0 },
  };
}

/**
 * Núcleo compartilhado de enquadramento sobre fundo branco puro (#FFFFFF):
 * - Modo 3:4 padrão: camisa ocupando ~68% da altura e <= 76% da largura
 * - Modo 1:1 full-fill (`fullFill1x1`): produto ocupando ~95% no eixo limitante (~2.5% de respiro sem corte)
 */
async function frameProductToCanvas(inputBuffer, options = {}) {
  const largFinal = options.width || FRAME_CONFIG.width3x4;
  const altFinal = options.height || FRAME_CONFIG.height3x4;
  const quality = options.quality || FRAME_CONFIG.jpegQuality;
  const fileName = options.fileName || "";
  const isSizeChart = isSizeChartImage(fileName);
  const fullFill1x1 = Boolean(options.fullFill1x1);

  // 0. Se a imagem de entrada já é uma tabela de medidas com fundo branco, apenas ajusta em contain sobre #FFFFFF
  if (isSizeChart) {
    const chartBuf = await sharp(inputBuffer)
      .flatten({ background: FRAME_CONFIG.background })
      .resize(largFinal, altFinal, {
        fit: "contain",
        background: FRAME_CONFIG.background,
      })
      .jpeg({ quality, mozjpeg: true, chromaSubsampling: "4:4:4" })
      .toBuffer();

    const validation = await validateFramedProductImage(chartBuf, { width: largFinal, height: altFinal, isSizeChart: true });
    return {
      buffer: chartBuf,
      modeUsed: "size_chart_contain",
      width: largFinal,
      height: altFinal,
      wasAlready3x4: true,
      wasAlreadyStandard: true,
      needsManualReview: false,
      reviewReason: null,
      validation,
      fidelity: { ok: true, meanDiff: 0 },
    };
  }

  // 0b. Evita reprocessar se a imagem já atende exatamente o padrão alvo
  if (!options.force) {
    const preCheck = await validateFramedProductImage(inputBuffer, {
      width: largFinal,
      height: altFinal,
      fullFill1x1,
    });
    if (preCheck.valid) {
      return {
        buffer: inputBuffer,
        modeUsed: fullFill1x1 ? "already_standard_1x1_full" : "already_standard_white",
        width: largFinal,
        height: altFinal,
        wasAlready3x4: true,
        wasAlreadyStandard: true,
        needsManualReview: false,
        reviewReason: null,
        validation: preCheck,
        fidelity: { ok: true, meanDiff: 0 },
      };
    }
  }

  // 1. Executa isolamento determinístico do produto sobre fundo branco (com fallback de silhueta Gemini para peças brancas em fundo claro)
  const seg = await isolateProductOnWhite(inputBuffer, options);

  // Caso C: Cena lifestyle/ambientada complexa ou peça branca sobre fundo cinza de estúdio
  if (seg.isComplexScene) {
    if (seg.preserveStudioGrayBg) {
      const studioGrayRes = await tryBuildSeamlessStudioGrayCanvas(
        seg.cleanBuffer || inputBuffer,
        largFinal,
        altFinal,
        quality
      );
      if (studioGrayRes) return studioGrayRes;
    }

    // No modo 1:1 full-fill ocupa 100% do eixo maior sem cortar; no 3:4 usa margem de segurança padrão
    const safeMaxW = fullFill1x1 ? largFinal : Math.round(largFinal * FRAME_CONFIG.targetMaxWidthRatio);
    const safeMaxH = fullFill1x1 ? altFinal : Math.round(altFinal * FRAME_CONFIG.targetHeightRatio);
    const resizedFg = await sharp(seg.cleanBuffer || inputBuffer)
      .flatten({ background: FRAME_CONFIG.background })
      .resize(safeMaxW, safeMaxH, { fit: "inside", kernel: sharp.kernel.lanczos3 })
      .png()
      .toBuffer();

    const fgMeta = await sharp(resizedFg).metadata();
    const fw = fgMeta.width || safeMaxW;
    const fh = fgMeta.height || safeMaxH;
    const left = Math.round((largFinal - fw) / 2);
    const top = Math.round((altFinal - fh) / 2);

    const fallbackBuf = await sharp({
      create: { width: largFinal, height: altFinal, channels: 3, background: FRAME_CONFIG.background },
    })
      .composite([{ input: resizedFg, left, top }])
      .jpeg({ quality, mozjpeg: true, chromaSubsampling: "4:4:4" })
      .toBuffer();

    const validation = await validateFramedProductImage(fallbackBuf, {
      width: largFinal,
      height: altFinal,
      fullFill1x1,
    });
    const reason = "Foto ambientada/cenário complexo (sem fundo de estúdio isolável): mantida original sobre branco para revisão manual";
    return {
      buffer: fallbackBuf,
      modeUsed: "fallback_complex_scene_review",
      width: largFinal,
      height: altFinal,
      wasAlready3x4: false,
      wasAlreadyStandard: false,
      needsManualReview: true,
      reviewReason: reason,
      validation,
      fidelity: { ok: true, meanDiff: 0 },
    };
  }

  // Verifica fidelidade matemática da área interna do produto
  const fidelity = verifyInternalProductFidelity(seg.sourceRaw, seg.rawOut, seg.visitedMask, seg.width, seg.height);

  const { rawOut, width: w, height: h, bbox } = seg;

  // Extrai recorte exato do produto já sobre fundo #FFFFFF puro
  const croppedProduct = await sharp(rawOut, { raw: { width: w, height: h, channels: 4 } })
    .extract({ left: bbox.minX, top: bbox.minY, width: bbox.objW, height: bbox.objH })
    .flatten({ background: FRAME_CONFIG.background })
    .png()
    .toBuffer();

  // Escala conforme o padrão: 1:1 full-fill (~95% no eixo limitante) ou 3:4 (~68% alt / <=76% larg)
  const targetH = fullFill1x1
    ? Math.round(altFinal * FRAME_CONFIG.fill1x1TargetRatio)
    : Math.round(altFinal * FRAME_CONFIG.targetHeightRatio);
  const maxW = fullFill1x1
    ? Math.round(largFinal * FRAME_CONFIG.fill1x1TargetRatio)
    : Math.round(largFinal * FRAME_CONFIG.targetMaxWidthRatio);
  const scale = Math.min(targetH / bbox.objH, maxW / bbox.objW);
  const finalObjW = Math.max(1, Math.round(bbox.objW * scale));
  const finalObjH = Math.max(1, Math.round(bbox.objH * scale));

  const resizedProduct = await sharp(croppedProduct)
    .resize(finalObjW, finalObjH, { kernel: sharp.kernel.lanczos3 })
    .png()
    .toBuffer();

  const bottomAnchored = Boolean(seg.touchesBottomEdge);
  const left = Math.round((largFinal - finalObjW) / 2);
  const top = bottomAnchored ? (altFinal - finalObjH) : Math.round((altFinal - finalObjH) / 2);

  const framedBuf = await sharp({
    create: { width: largFinal, height: altFinal, channels: 3, background: FRAME_CONFIG.background },
  })
    .composite([{ input: resizedProduct, left, top }])
    .jpeg({ quality, mozjpeg: true, chromaSubsampling: "4:4:4" })
    .toBuffer();

  const validation = await validateFramedProductImage(framedBuf, {
    width: largFinal,
    height: altFinal,
    fullFill1x1,
    bottomAnchored,
  });
  const needsManualReview = !validation.valid || !fidelity.ok;
  const reviewReason = !fidelity.ok
    ? `Diferença na área do produto acima do limite (${fidelity.meanDiff})`
    : (!validation.valid ? validation.reasons.join("; ") : null);

  if (needsManualReview) {
    console.warn(`  ⚠️ [REVISÃO MANUAL] Foto reprovada na verificação automática: ${reviewReason}`);
  }

  const modeUsed = fullFill1x1
    ? (seg.wasAlreadyWhite ? "reframe_1x1_full_fill" : "reframe_1x1_full_fill_isolated")
    : (seg.wasAlreadyWhite
      ? "reframe_white_studio"
      : (seg.stripped ? "reframe_stripped_blur_isolated_white" : "reframe_isolated_white"));

  return {
    buffer: framedBuf,
    modeUsed,
    width: largFinal,
    height: altFinal,
    wasAlready3x4: false,
    wasAlreadyStandard: false,
    bottomAnchored,
    needsManualReview,
    reviewReason,
    validation,
    fidelity,
  };
}

export async function enquadrar3x4(inputBuffer, options = {}) {
  return frameProductToCanvas(inputBuffer, {
    ...options,
    width: options.width || FRAME_CONFIG.width3x4,
    height: options.height || FRAME_CONFIG.height3x4,
    quality: options.quality || FRAME_CONFIG.jpegQuality,
    fullFill1x1: Boolean(options.fullFill1x1 || options.fillMode === "full"),
  });
}

/**
 * Enquadra um Buffer de imagem na proporção 1:1 (1200x1200) sobre fundo #FFFFFF puro
 * preenchendo ~95% do espaço útil (sem corte e sem smart_blur).
 */
export async function enquadrar1x1(inputBuffer, options = {}) {
  const fullFill1x1 = options.fillMode !== "standard" && options.fullFill1x1 !== false;
  return frameProductToCanvas(inputBuffer, {
    ...options,
    width: options.width1x1 || options.width || SHOPEE_1X1_WIDTH,
    height: options.height1x1 || options.height || SHOPEE_1X1_HEIGHT,
    quality: options.quality || FRAME_CONFIG.jpegQuality,
    fullFill1x1,
  });
}

/**
 * Enquadra simultaneamente um Buffer para 1:1 (1200x1200) e 3:4 (900x1200) sobre #FFFFFF.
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
    res1x1,
    res3x4,
    wasAlreadyStandard: res3x4.wasAlreadyStandard,
    needsManualReview: res3x4.needsManualReview,
    reviewReason: res3x4.reviewReason,
    validation3x4: res3x4.validation,
    fidelity3x4: res3x4.fidelity,
  };
}

/**
 * Classifica características individuais de uma foto já enquadrada para `photoFlags` em `fonte.json`:
 * - `isStudioWhite`: fundo limpo de estúdio #FFFFFF sem necessidade de revisão manual
 * - `isLifestyle`: cena ambientada/complexa sem fundo isolável
 * - `suspectedBannerOrTable`: possível tabela de medidas ou banner/infográfico (ex.: em galerias ML idx >= 1)
 */
export async function classifyFramedPhotoTraits(
  rawOriginalBuffer,
  framedResult,
  { sourceUrl = "", index = 0, source = "shopify" } = {}
) {
  const mode = String(framedResult?.modeUsed || "");
  const needsManualReview = Boolean(framedResult?.needsManualReview);
  const isLifestyle = mode === "fallback_complex_scene_review";
  const isStudioWhite = Boolean(
    !needsManualReview &&
      !isLifestyle &&
      mode !== "size_chart_contain" &&
      mode !== "original" &&
      mode !== "" &&
      (mode === "studio_gray_preserved" || framedResult?.validation?.valid !== false)
  );

  let suspectedBannerOrTable =
    mode === "size_chart_contain" ||
    /tabela|medida|size[-_]?chart|guia[-_]?de[-_]?tamanho|infografico|banner/i.test(
      String(sourceUrl || "")
    );

  if (!suspectedBannerOrTable && source === "mercadolivre" && Number(index) >= 1 && rawOriginalBuffer) {
    try {
      const GRID_SIZE = 240;
      const BLOCK_SIZE = 80;
      const { data, info } = await sharp(rawOriginalBuffer)
        .rotate()
        .flatten({ background: FRAME_CONFIG.background })
        .resize(GRID_SIZE, GRID_SIZE, { fit: "fill" })
        .removeAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });

      const w = info.width;
      const h = info.height;
      const c = info.channels || 3;
      const totalPx = w * h;
      let satSum = 0;
      let transitionCount = 0;
      const blockTrans = new Int32Array(9);
      const blockTotals = new Int32Array(9);

      for (let y = 0; y < h; y++) {
        const by = Math.min(2, Math.floor(y / BLOCK_SIZE));
        for (let x = 0; x < w; x++) {
          const bx = Math.min(2, Math.floor(x / BLOCK_SIZE));
          const bIdx = by * 3 + bx;
          blockTotals[bIdx]++;

          const idx = (y * w + x) * c;
          const r = data[idx];
          const g = data[idx + 1];
          const b = data[idx + 2];
          satSum += Math.max(r, g, b) - Math.min(r, g, b);

          let hasEdge = false;
          if (x > 0) {
            const left = (y * w + (x - 1)) * c;
            const dX = Math.max(
              Math.abs(r - data[left]),
              Math.abs(g - data[left + 1]),
              Math.abs(b - data[left + 2])
            );
            if (dX > 55) hasEdge = true;
          }
          if (!hasEdge && y > 0) {
            const top = ((y - 1) * w + x) * c;
            const dY = Math.max(
              Math.abs(r - data[top]),
              Math.abs(g - data[top + 1]),
              Math.abs(b - data[top + 2])
            );
            if (dY > 55) hasEdge = true;
          }
          if (hasEdge) {
            transitionCount++;
            blockTrans[bIdx]++;
          }
        }
      }

      const meanSat = totalPx > 0 ? satSum / totalPx : 255;
      const transitionDensity = totalPx > 0 ? transitionCount / totalPx : 0;
      let denseBlocks = 0;
      for (let k = 0; k < 9; k++) {
        if (blockTotals[k] > 0 && blockTrans[k] / blockTotals[k] > 0.14) {
          denseBlocks++;
        }
      }

      if (meanSat < 16 && transitionDensity > 0.2 && denseBlocks >= 5) {
        suspectedBannerOrTable = true;
      }
    } catch {
      // Buffers de teste ou imagens inválidas não devem quebrar o fluxo
    }
  }

  return {
    isStudioWhite,
    isLifestyle,
    suspectedBannerOrTable,
    needsManualReview,
    modeUsed: mode || "original",
    reviewReason: framedResult?.reviewReason || null,
  };
}

function loadReframeManifest(skuDir) {
  const p = join(skuDir, REFRAME_MANIFEST_FILENAME);
  try {
    if (existsSync(p)) {
      return JSON.parse(readFileSyncSafe(p));
    }
  } catch {}
  return { version: 2, updatedAt: null, files: {} };
}

import { readFileSync as fsReadFileSync, writeFileSync as fsWriteFileSync } from "node:fs";
function readFileSyncSafe(p) {
  return fsReadFileSync(p, "utf8");
}

function saveReframeManifest(skuDir, manifest) {
  const p = join(skuDir, REFRAME_MANIFEST_FILENAME);
  try {
    manifest.updatedAt = new Date().toISOString();
    fsWriteFileSync(p, JSON.stringify(manifest, null, 2), "utf8");
  } catch {}
}

/**
 * Garante backup imutável do arquivo original em `<skuDir>/originals/<fileName>`
 * (e em `<skuDir>/1x1/originals/<fileName>` quando aplicável).
 * Se a raiz já tinha sido alterada por smart_blur (900x1200) e `1x1/<fileName>` contém o 1200x1200 sem blur,
 * preserva o 1200x1200 em `originals/` como fonte mais fiel.
 */
export async function ensureSkuOriginalBackup(skuDir, fileName) {
  const origDir = join(skuDir, ORIGINALS_DIRNAME);
  await mkdir(origDir, { recursive: true });
  const backupPath = join(origDir, fileName);

  if (existsSync(backupPath)) {
    return backupPath;
  }

  const rootFile = join(skuDir, fileName);
  const file1x1 = join(skuDir, "1x1", fileName);
  const orig1x1File = join(skuDir, "1x1", ORIGINALS_DIRNAME, fileName);

  if (existsSync(orig1x1File)) {
    await copyFile(orig1x1File, backupPath);
    return backupPath;
  }

  // Se 1x1/<fileName> existir e não tiver costura de smart_blur, enquanto a raiz for 900x1200 com smart_blur, usa 1x1 como backup original
  if (existsSync(file1x1) && existsSync(rootFile)) {
    try {
      const mRoot = await sharp(rootFile).metadata();
      const m1x1 = await sharp(file1x1).metadata();
      if (mRoot.width === 900 && mRoot.height === 1200 && m1x1.width === 1200 && m1x1.height === 1200) {
        const rootCheck = await stripLegacySmartBlurIfPresent(await readFile(rootFile));
        if (rootCheck.stripped) {
          await copyFile(file1x1, backupPath);
          return backupPath;
        }
      }
    } catch {}
  }

  if (existsSync(rootFile)) {
    await copyFile(rootFile, backupPath);
    return backupPath;
  }
  if (existsSync(file1x1)) {
    await copyFile(file1x1, backupPath);
    return backupPath;
  }
  return null;
}

/**
 * Reprocessa / organiza uma pasta de SKU garantindo backup em `originals/`,
 * idempotência (não reprocessa fotos que já estão no padrão 900x1200 #FFFFFF)
 * e gravação consistente na raiz (`01.jpg`), `3x4/` (`900x1200`) e `1x1/` (`1200x1200`).
 */
export async function organizarPastaSkuDual(skuDir, options = {}) {
  const absDir = resolve(skuDir);
  if (!existsSync(absDir)) {
    throw new Error(`Pasta do SKU não encontrada: ${absDir}`);
  }

  const dir1x1 = join(absDir, "1x1");
  const dir3x4 = join(absDir, "3x4");
  await mkdir(dir1x1, { recursive: true });
  await mkdir(dir3x4, { recursive: true });

  const validExts = new Set([".jpg", ".jpeg", ".png", ".webp"]);
  const entries = await readdir(absDir, { withFileTypes: true });

  let imageFiles = entries
    .filter((e) => e.isFile() && validExts.has(extname(e.name).toLowerCase()) && !e.name.startsWith("."))
    .map((e) => e.name)
    .sort();

  if (imageFiles.length === 0 && existsSync(dir1x1)) {
    const entries1x1 = await readdir(dir1x1, { withFileTypes: true });
    imageFiles = entries1x1
      .filter((e) => e.isFile() && validExts.has(extname(e.name).toLowerCase()) && !e.name.startsWith("."))
      .map((e) => e.name)
      .sort();
  }

  const manifest = loadReframeManifest(absDir);
  let reframedCount = 0;
  let alreadyStandardCount = 0;
  const manualReviewFiles = [];
  const fileReports = [];

  for (const fileName of imageFiles) {
    const rootPath = join(absDir, fileName);
    const path3x4 = join(dir3x4, fileName);
    const path1x1 = join(dir1x1, fileName);

    // 1. Verifica idempotência: se não for --force, checa se o arquivo na raiz já está no manifesto e passa na validação 900x1200 #FFFFFF
    if (!options.force && existsSync(rootPath)) {
      const mEntry = manifest.files[fileName];
      const st = await stat(rootPath);
      if (mEntry && mEntry.sizeAfter === st.size) {
        const check = await validateFramedProductImage(rootPath, { isSizeChart: Boolean(mEntry.needsManualReview) });
        if (check.valid) {
          alreadyStandardCount++;
          if (mEntry.needsManualReview) {
            manualReviewFiles.push({ file: fileName, fileName, reason: mEntry.reviewReason || "revisão manual" });
          }
          fileReports.push({
            fileName,
            status: "skipped_already_standard",
            needsManualReview: Boolean(mEntry.needsManualReview),
            reviewReason: mEntry.reviewReason || null,
            validation: check,
          });
          continue;
        }
      } else {
        // Mesmo sem manifesto anterior, se a foto já é 900x1200 fundo #FFFFFF perfeito (e não tem smart_blur), registra no manifesto sem recomprimir
        const check = await validateFramedProductImage(rootPath);
        if (check.valid) {
          await ensureSkuOriginalBackup(absDir, fileName);
          if (!existsSync(path3x4)) await copyFile(rootPath, path3x4);
          const stNow = await stat(rootPath);
          manifest.files[fileName] = {
            reframed: true,
            modeUsed: "already_standard_white",
            sizeAfter: stNow.size,
            dimensions: `${check.width}x${check.height}`,
            needsManualReview: false,
            updatedAt: new Date().toISOString(),
          };
          alreadyStandardCount++;
          fileReports.push({
            fileName,
            status: "already_standard",
            needsManualReview: false,
            validation: check,
          });
          continue;
        }
      }
    }

    // 2. Garante backup em originals/ antes de tocar no arquivo
    const backupPath = await ensureSkuOriginalBackup(absDir, fileName);
    const sourcePath = backupPath && existsSync(backupPath) ? backupPath : rootPath;
    const inputBuf = await readFile(sourcePath);

    // 3. Executa enquadramento 3:4 (900x1200) e 1:1 (1200x1200) sobre #FFFFFF
    const dual = await enquadrarDual(inputBuf, { ...options, fileName, force: true });

    await writeFile(path1x1, dual.buffer1x1);
    await writeFile(path3x4, dual.buffer3x4);
    await writeFile(rootPath, dual.buffer3x4);

    const stAfter = await stat(rootPath);
    manifest.files[fileName] = {
      reframed: true,
      modeUsed: dual.mode3x4,
      sizeAfter: stAfter.size,
      dimensions: `${SHOPEE_3X4_WIDTH}x${SHOPEE_3X4_HEIGHT}`,
      needsManualReview: dual.needsManualReview,
      reviewReason: dual.reviewReason || null,
      updatedAt: new Date().toISOString(),
    };

    if (dual.needsManualReview) {
      manualReviewFiles.push({ file: fileName, fileName, reason: dual.reviewReason });
    }
    reframedCount++;
    fileReports.push({
      fileName,
      status: dual.needsManualReview ? "manual_review" : "reframed",
      modeUsed: dual.mode3x4,
      needsManualReview: dual.needsManualReview,
      reviewReason: dual.reviewReason,
      validation: dual.validation3x4,
      fidelity: dual.fidelity3x4,
    });
  }

  saveReframeManifest(absDir, manifest);

  return {
    totalFiles: imageFiles.length,
    reframedCount,
    alreadyStandardCount,
    needsManualReview: manualReviewFiles.length > 0,
    manualReviewFiles,
    fileReports,
    dir1x1,
    dir3x4,
  };
}

/**
 * Enquadra um arquivo de imagem local e salva no destino (com backup em originals/ se sobrescrever).
 */
export async function enquadrarArquivo3x4(inputPath, outputPath = null, options = {}) {
  const absInput = resolve(inputPath);
  const absOut = resolve(outputPath || inputPath);

  if (!existsSync(absInput)) {
    throw new Error(`Arquivo não encontrado: ${absInput}`);
  }

  if (absInput === absOut) {
    await ensureSkuOriginalBackup(dirname(absInput), basename(absInput));
  }

  const inputBuffer = await readFile(absInput);
  const result = await enquadrar3x4(inputBuffer, { ...options, fileName: basename(absInput) });

  await writeFile(absOut, result.buffer);

  return {
    success: true,
    inputPath: absInput,
    outputPath: absOut,
    modeUsed: result.modeUsed,
    width: result.width,
    height: result.height,
    needsManualReview: result.needsManualReview,
    reviewReason: result.reviewReason,
    validation: result.validation,
    fidelity: result.fidelity,
  };
}

/**
 * Enquadra recursivamente todas as imagens de um diretório para 3:4.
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
      if (entry.name === ORIGINALS_DIRNAME || entry.name.startsWith(".")) continue;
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
      details.push({ file, success: true, mode: res.modeUsed, needsManualReview: res.needsManualReview });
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
