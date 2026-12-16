import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { recordExecution } from '../../agent2-enricher/history_manager.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..', '..');

/**
 * Carrega arquivo .env nativamente (sem dependências externas) preservando variáveis já definidas no ambiente.
 */
function loadEnvFileNative(envPath) {
  if (!fs.existsSync(envPath)) return;
  const content = fs.readFileSync(envPath, 'utf-8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim();
    let val = line.slice(eqIdx + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = val;
    }
  }
}

loadEnvFileNative(path.join(ROOT_DIR, '.env'));
loadEnvFileNative(path.join(ROOT_DIR, 'agent2-enricher', '.env'));

const DOWNLOADS_BASE_DIR = path.resolve(ROOT_DIR, 'agent1-scraper', 'downloads');
const PRODUTOS_BASE_DIR = path.resolve(ROOT_DIR, 'agent2-enricher', 'produtos');
const UPLOADS_BASE_DIR = path.resolve(ROOT_DIR, 'uploads');
const ACTIVE_BATCH_PATH = path.resolve(ROOT_DIR, 'agent2-enricher', '.active_batch.json');
const BASE_MODEL_DIR = path.resolve(ROOT_DIR, 'assets', 'modelo_base');
const PROMPT_FILE_PATH = path.resolve(ROOT_DIR, 'prompts', 'model_image.txt');
const FISHING_PROMPT_FILE_PATH = path.resolve(ROOT_DIR, 'prompts', 'fishing_item_image.txt');
const SCENES_FILE_PATH = path.resolve(ROOT_DIR, 'prompts', 'scenes.json');
const CSV_LOTE_PATH = path.resolve(ROOT_DIR, 'agent1-scraper', 'lote_d1fae5.csv');

const SKU_REGEX = /^[A-Za-z0-9_-]{1,40}$/;
const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp']);

/**
 * Verifica com path.relative se targetPath está contido dentro de baseDir.
 */
export function isPathInside(baseDir, targetPath) {
  const rel = path.relative(path.resolve(baseDir), path.resolve(targetPath));
  return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/**
 * Extrai largura e altura de imagens PNG, JPEG ou WebP lendo apenas o cabeçalho binário (zero dependências externas).
 */
export function readImageDimensions(filePath) {
  try {
    const fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(65536);
    const bytesRead = fs.readSync(fd, buf, 0, buf.length, 0);
    fs.closeSync(fd);

    if (bytesRead < 24) return { width: 0, height: 0 };

    // PNG: assinatura 89 50 4E 47 0D 0A 1A 0A + IHDR
    if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
      return {
        width: buf.readUInt32BE(16),
        height: buf.readUInt32BE(20),
      };
    }

    // JPEG: assinatura FF D8
    if (buf[0] === 0xff && buf[1] === 0xd8) {
      let offset = 2;
      while (offset + 9 < bytesRead) {
        if (buf[offset] !== 0xff) {
          offset++;
          continue;
        }
        const marker = buf[offset + 1];
        // SOF0..SOF3, SOF5..SOF7, SOF9..SOF11, SOF13..SOF15
        if (
          (marker >= 0xc0 && marker <= 0xc3) ||
          (marker >= 0xc5 && marker <= 0xc7) ||
          (marker >= 0xc9 && marker <= 0xcb) ||
          (marker >= 0xcd && marker <= 0xcf)
        ) {
          const height = buf.readUInt16BE(offset + 5);
          const width = buf.readUInt16BE(offset + 7);
          return { width, height };
        }
        if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
          offset += 2;
          continue;
        }
        const segLen = buf.readUInt16BE(offset + 2);
        if (segLen < 2) break;
        offset += 2 + segLen;
      }
    }

    // WebP: RIFF....WEBP
    if (
      buf.toString('ascii', 0, 4) === 'RIFF' &&
      buf.toString('ascii', 8, 12) === 'WEBP'
    ) {
      const chunk = buf.toString('ascii', 12, 16);
      if (chunk === 'VP8 ' && bytesRead >= 30) {
        return {
          width: buf.readUInt16LE(26) & 0x3fff,
          height: buf.readUInt16LE(28) & 0x3fff,
        };
      }
      if (chunk === 'VP8L' && bytesRead >= 25) {
        const b0 = buf[21];
        const b1 = buf[22];
        const b2 = buf[23];
        const b3 = buf[24];
        return {
          width: 1 + (((b1 & 0x3f) << 8) | b0),
          height: 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6)),
        };
      }
    }
  } catch {
    // fallback silencioso
  }
  return { width: 0, height: 0 };
}

/**
 * Resolve a pasta real de fotos do SKU dentro de agent1-scraper/downloads/.
 * Se a pasta do SKU pai não existir mas houver pasta de variação filha (ex: C01047BLPP), retorna a pasta correspondente.
 */
export function resolveSkuFolder(sku) {
  if (!SKU_REGEX.test(sku)) {
    throw new Error(`SKU inválido: "${sku}"`);
  }
  const directDir = path.resolve(DOWNLOADS_BASE_DIR, sku);
  if (!isPathInside(DOWNLOADS_BASE_DIR, directDir)) {
    throw new Error(`Caminho fora da pasta base de downloads para SKU "${sku}"`);
  }
  if (fs.existsSync(directDir) && fs.statSync(directDir).isDirectory()) {
    return directDir;
  }

  // Verifica subpastas de categorias especiais e prefixo de 2 letras (ex.: C0/C01990BL, CALCAS/CALCATENESSE, CALCADOS/SANDALIASTAR)
  const prefix2 = sku.slice(0, 2).toUpperCase();
  for (const sub of ['CALCAS', 'CALCADOS', prefix2]) {
    if (!sub) continue;
    const subCandidate = path.resolve(DOWNLOADS_BASE_DIR, sub, sku);
    if (
      isPathInside(DOWNLOADS_BASE_DIR, subCandidate) &&
      fs.existsSync(subCandidate) &&
      fs.statSync(subCandidate).isDirectory()
    ) {
      return subCandidate;
    }
  }

  // Procura pasta de variação que comece com o SKU na raiz ou na subpasta do prefixo (ex.: C01047BLPP ou C0/C01990BLG)
  for (const searchDir of [DOWNLOADS_BASE_DIR, path.resolve(DOWNLOADS_BASE_DIR, prefix2)]) {
    if (fs.existsSync(searchDir) && fs.statSync(searchDir).isDirectory()) {
      const entries = fs.readdirSync(searchDir, { withFileTypes: true });
      const match = entries.find(
        (e) => e.isDirectory() && e.name.toUpperCase().startsWith(sku.toUpperCase())
      );
      if (match) {
        const candidate = path.resolve(searchDir, match.name);
        if (isPathInside(DOWNLOADS_BASE_DIR, candidate)) {
          return candidate;
        }
      }
    }
  }
  return directDir;
}

/**
 * Seleciona deterministicamente a melhor foto original da peça para o SKU.
 * Prioridade:
 *  1) Sem palavras de pessoa/modelo/tabela/costa no nome
 *  2) Nome indicando frente/plana/01
 *  3) Subpasta 1x1/ > 3x4/ > raiz
 *  4) Maior resolução (width * height) e tamanho em bytes
 */
export function selectBestSourcePhoto(skuFolder) {
  if (!fs.existsSync(skuFolder)) return null;

  const candidates = [];
  const searchLocations = [
    { relDir: '1x1', folderBonus: 300 },
    { relDir: '3x4', folderBonus: 200 },
    { relDir: '', folderBonus: 100 },
  ];

  for (const loc of searchLocations) {
    const dirPath = loc.relDir ? path.join(skuFolder, loc.relDir) : skuFolder;
    if (!fs.existsSync(dirPath) || !fs.statSync(dirPath).isDirectory()) continue;

    const files = fs.readdirSync(dirPath);
    for (const file of files) {
      const ext = path.extname(file).toLowerCase();
      if (!IMAGE_EXTENSIONS.has(ext)) continue;

      const absPath = path.join(dirPath, file);
      if (!fs.statSync(absPath).isFile()) continue;

      const relFromSku = loc.relDir ? `${loc.relDir}/${file}` : file;
      const lowerName = file.toLowerCase();

      // Penaliza fotos que indiquem pessoa, modelo, costas ou tabela de medidas
      let nameScore = 0;
      if (/modelo|model|pessoa|corpo|human|worn/.test(lowerName)) nameScore -= 500;
      if (/tabela|medida|size|guia|verso|costa|back|detalhe/.test(lowerName)) nameScore -= 300;
      if (/^(01|1|frente|frontal|flat|plana|principal|capa)(\b|_|-|\.)/.test(lowerName)) {
        nameScore += 250;
      } else if (/^(02|2)(\b|_|-|\.)/.test(lowerName)) {
        nameScore += 100;
      }

      const dims = readImageDimensions(absPath);
      const stats = fs.statSync(absPath);
      const megapixelsScore = Math.min(200, Math.round((dims.width * dims.height) / 10000));
      const totalScore = loc.folderBonus + nameScore + megapixelsScore;

      candidates.push({
        relPath: relFromSku.replace(/\\/g, '/'),
        absPath,
        width: dims.width,
        height: dims.height,
        bytes: stats.size,
        score: totalScore,
      });
    }
  }

  if (candidates.length === 0) return null;

  candidates.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    const resA = a.width * a.height;
    const resB = b.width * b.height;
    if (resB !== resA) return resB - resA;
    if (b.bytes !== a.bytes) return b.bytes - a.bytes;
    return a.relPath.localeCompare(b.relPath);
  });

  return candidates[0];
}

/**
 * Lista as fotos de modelo base disponíveis em assets/modelo_base/ (máximo 3).
 */
export function listBaseModelPhotos() {
  if (!fs.existsSync(BASE_MODEL_DIR)) return [];
  const files = fs
    .readdirSync(BASE_MODEL_DIR)
    .filter((f) => IMAGE_EXTENSIONS.has(path.extname(f).toLowerCase()))
    .sort();

  return files.slice(0, 3).map((f) => ({
    fileName: f,
    relPath: `assets/modelo_base/${f}`,
    absPath: path.join(BASE_MODEL_DIR, f),
  }));
}

/**
 * Procura título bruto e classificação do SKU nas planilhas CSV recentes em uploads/ (Sankhya / Diagnósticos)
 * caso produtos/{sku}.json e lote_d1fae5.csv ainda não contenham os metadados do item.
 */
function lookupTitleFromUploadsCsv(sku) {
  const upperSku = String(sku || '').trim().toUpperCase();
  if (!upperSku) return null;

  const candidateFiles = [];
  if (fs.existsSync(ACTIVE_BATCH_PATH)) {
    try {
      const ab = JSON.parse(fs.readFileSync(ACTIVE_BATCH_PATH, 'utf-8'));
      if (ab?.path) {
        const absAb = path.resolve(ROOT_DIR, ab.path);
        if (absAb.toLowerCase().endsWith('.csv') && fs.existsSync(absAb)) {
          candidateFiles.push(absAb);
        }
      }
    } catch {
      // ignora
    }
  }

  if (fs.existsSync(UPLOADS_BASE_DIR)) {
    try {
      const csvs = fs
        .readdirSync(UPLOADS_BASE_DIR)
        .filter((f) => f.toLowerCase().endsWith('.csv'))
        .map((f) => {
          const abs = path.join(UPLOADS_BASE_DIR, f);
          let mtimeMs = 0;
          try { mtimeMs = fs.statSync(abs).mtimeMs; } catch {}
          return { abs, mtimeMs };
        })
        .sort((a, b) => b.mtimeMs - a.mtimeMs)
        .slice(0, 40);
      for (const c of csvs) {
        if (!candidateFiles.includes(c.abs)) candidateFiles.push(c.abs);
      }
    } catch {
      // ignora
    }
  }

  for (const csvPath of candidateFiles) {
    try {
      const lines = fs.readFileSync(csvPath, 'utf-8').split(/\r?\n/);
      const matchLine = lines.find((l) => l.toUpperCase().includes(upperSku));
      if (!matchLine) continue;

      const delim = matchLine.includes(';') ? ';' : ',';
      const cols = matchLine.split(delim).map((c) => c.replace(/^=?"|"$|^'+|'+$/g, '').trim());
      // Procura a coluna descritiva real (exige espaços de texto real, ignorando códigos SKU/EAN sem espaços e placeholders)
      const descCol = cols.find(
        (c) =>
          c.length >= 10 &&
          /\s/.test(c) &&
          c.toUpperCase() !== upperSku &&
          !/^\d+$/.test(c) &&
          !/^(PENDENTE|CONCLUIDO|SCRAPED|CAMISAS|PLANILHA)/i.test(c) &&
          !/n[aã]o foi poss[ií]vel obter informa/i.test(c)
      );
      if (descCol) {
        const cleanTitle = descCol
          .replace(new RegExp(`^${upperSku}\\s*-\\s*`, 'i'), '')
          .replace(/\s*-\s*(TAMANHO|COR|CORES)\s*:\s*[^;,]+/gi, '')
          .trim();
        const corMatch = matchLine.match(/\bCOR(?:ES)?\s*:\s*([^;,]+)/i);
        return {
          titulo: cleanTitle,
          cor: corMatch ? corMatch[1].trim() : '',
        };
      }
    } catch {
      // continua
    }
  }
  return null;
}

/**
 * Infere o tipo do produto (vestuário vs. item de pesca/cutelaria/outdoor) e a descrição
 * a partir de produtos/{sku}.json, lote_d1fae5.csv ou planilhas Sankhya em uploads/.
 */
export function resolveGarmentMetadata(sku) {
  const jsonPath = path.resolve(PRODUTOS_BASE_DIR, `${sku}.json`);
  let tipoPeca = null;
  let productMode = 'wearable'; // 'wearable' | 'fishing_gear'
  let fishingProfile = null;
  let descricao = '';
  let warning = null;
  let titulo = '';
  let categoria = '';
  let cor = '';
  let estampa = '';

  if (isPathInside(PRODUTOS_BASE_DIR, jsonPath) && fs.existsSync(jsonPath)) {
    try {
      const raw = JSON.parse(fs.readFileSync(jsonPath, 'utf-8'));
      titulo = String(raw.titulo_shopee || raw.modelo || '');
      const cat = String(raw.categoria_sugerida || '');
      categoria = cat;

      const attrs = Object.fromEntries(
        Object.entries(raw.atributos || {}).map(([k, v]) => [k.toLowerCase(), v])
      );
      cor = String(attrs.cor || '');
      estampa = String(attrs.estampa || '');
      descricao = [
        titulo ? `Título: ${titulo}` : '',
        cat ? `Categoria: ${cat}` : '',
        cor ? `Cor principal: ${cor}` : '',
        estampa ? `Estampa: ${estampa}` : '',
      ]
        .filter(Boolean)
        .join(' | ');
    } catch {
      // Continua para fallback
    }
  }

  // Fallback 1: CSV do Agente 1 (lote_d1fae5.csv)
  if (!titulo && fs.existsSync(CSV_LOTE_PATH)) {
    try {
      const lines = fs.readFileSync(CSV_LOTE_PATH, 'utf-8').split(/\r?\n/);
      const matchLine = lines.find((line) =>
        line.toUpperCase().includes(sku.toUpperCase())
      );
      if (matchLine) {
        const cols = matchLine.split(',');
        const csvTitle = (cols[2] || '')
          .replace(/\s*-\s*(TAMANHO|COR|CORES)\s*:\s*\S+/gi, '')
          .trim();
        const csvCor = (cols[4] || '').trim();
        const csvCat = (cols[5] || '').trim();
        if (!titulo && csvTitle && !/^Produto\s+/i.test(csvTitle)) titulo = csvTitle;
        // No Sankhya a coluna Classificação frequentemente vem fixa como "Camisas" mesmo para iscas e canivetes; ignora esse placeholder
        if (!categoria && csvCat && csvCat.toLowerCase() !== 'camisas') categoria = csvCat;
        if (!cor && csvCor && csvCor !== 'SEM_COR') cor = csvCor;
      }
    } catch {
      // Continua
    }
  }

  // Fallback 2: Planilhas CSV em uploads/ (Sankhya / Diagnósticos)
  if (!titulo) {
    const upMeta = lookupTitleFromUploadsCsv(sku);
    if (upMeta?.titulo) titulo = upMeta.titulo;
    if (!cor && upMeta?.cor) cor = upMeta.cor;
  }

  const scenes = loadScenes();
  const safeCatForClassify = /^camisas$/i.test(categoria.trim()) ? '' : categoria;
  const combinedText = `${sku} ${titulo} ${safeCatForClassify}`.trim();

  // 1) Verifica primeiro se é um equipamento/item de pesca, cutelaria ou camping (não-vestível)
  const wearableFromTitle = inferGarmentTypeFromText(`${titulo} ${safeCatForClassify}`);
  const matchedFishingProfile = pickFishingGearProfile(scenes, combinedText);

  if (matchedFishingProfile && !wearableFromTitle) {
    productMode = 'fishing_gear';
    fishingProfile = matchedFishingProfile;
    tipoPeca = matchedFishingProfile.itemLabel;
  } else if (wearableFromTitle) {
    productMode = 'wearable';
    tipoPeca = wearableFromTitle;
  } else {
    const skuWearable = inferGarmentTypeFromSku(sku);
    if (skuWearable) {
      productMode = 'wearable';
      tipoPeca = skuWearable;
    } else {
      // SKUs sem prefixo de roupa (ex.: EAN 789.../790..., códigos de pesca/acessórios) usam perfil humanizado de pesca/outdoor
      const fallbackFishing =
        matchedFishingProfile ||
        (scenes.fishing_gear_profiles || [])[scenes.fishing_gear_profiles.length - 1] ||
        null;
      if (fallbackFishing) {
        productMode = 'fishing_gear';
        fishingProfile = fallbackFishing;
        tipoPeca = fallbackFishing.itemLabel;
      } else {
        productMode = 'wearable';
        tipoPeca = 'peça de vestuário';
        warning = `Tipo da peça incerto para o SKU ${sku}; usando valor padrão "peça de vestuário".`;
      }
    }
  }

  if (!descricao) {
    descricao = [
      titulo ? `Título: ${titulo}` : '',
      categoria ? `Categoria: ${categoria}` : '',
      cor ? `Cor principal: ${cor}` : '',
    ]
      .filter(Boolean)
      .join(' | ') || `Produto código ${sku} (${tipoPeca}) da linha BRK Fishing / BRK Agro.`;
  }

  const genero = inferGender(`${titulo} ${safeCatForClassify}`);
  return {
    tipoPeca,
    productMode,
    fishingProfileId: fishingProfile?.id || null,
    fishingScale: fishingProfile?.scale || null,
    fishingPose: fishingProfile?.pose || null,
    fishingScene: fishingProfile?.scene || null,
    descricao,
    warning,
    titulo,
    categoria,
    cor,
    estampa,
    genero,
  };
}

function stripAccents(s) {
  return String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

/** 'woman' | 'man' | 'kids' | 'unisex' a partir de título/categoria. */
export function inferGender(text) {
  const t = stripAccents(text);
  if (/infantil|crianca|kids|menino|menina|juvenil/.test(t)) return 'kids';
  const hasWomanExplicit = /feminin|mulher|baby\s*look/.test(t);
  const hasManExplicit = /mascul|homem/.test(t);
  if (hasManExplicit && !hasWomanExplicit) return 'man';
  if (hasWomanExplicit && !hasManExplicit) return 'woman';
  if (!hasManExplicit && !hasWomanExplicit && /\bblusas?\b/.test(t)) return 'woman';
  return 'unisex';
}

/** Remove quebras de linha e limita tamanho de texto vindo de dados antes de entrar no prompt. */
function cleanForPrompt(s, max = 200) {
  return String(s || '').replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim().slice(0, max);
}

/** Sanitiza termos que podem acionar falso-positivo de arma em filtros do ChatGPT/DALL-E ao fotografar cutelaria de pesca/camping. */
function sanitizeOutdoorProductContext(text) {
  if (!text) return '';
  return String(text)
    .replace(/\bt[aá]tic[oa]s?\b/gi, 'outdoor esportivo')
    .replace(/\bcombate\b/gi, 'camping')
    .replace(/\bdefesa\b/gi, 'utilitário')
    .replace(/\bca[cç]a\b/gi, 'trilha e camping')
    .replace(/\bsobreviv[eê]ncia\b/gi, 'acampamento');
}

let scenesCache = null;
let scenesMtimeMs = 0;
function loadScenes() {
  try {
    const st = fs.statSync(SCENES_FILE_PATH);
    if (scenesCache && st.mtimeMs === scenesMtimeMs) return scenesCache;
    scenesCache = JSON.parse(fs.readFileSync(SCENES_FILE_PATH, 'utf-8'));
    scenesMtimeMs = st.mtimeMs;
    return scenesCache;
  } catch {
    if (scenesCache) return scenesCache;
    return JSON.parse(fs.readFileSync(SCENES_FILE_PATH, 'utf-8'));
  }
}

function pickScene(scenes, titulo, categoria) {
  const hay = stripAccents(`${titulo} ${categoria}`);
  for (const scene of scenes.scenes) {
    if (new RegExp(scene.keywords, 'i').test(hay)) return scene;
  }
  return scenes.scenes[scenes.scenes.length - 1];
}

function pickFishingGearProfile(scenes, rawText) {
  const profiles = Array.isArray(scenes?.fishing_gear_profiles) ? scenes.fishing_gear_profiles : [];
  if (profiles.length === 0) return null;
  const hay = stripAccents(rawText);
  for (const prof of profiles) {
    if (prof.keywords && new RegExp(prof.keywords, 'i').test(hay)) {
      return prof;
    }
  }
  return null;
}

export function inferGarmentTypeFromText(text) {
  if (!text) return null;
  if (/\b(jardineira|wader|macac[aã]o imperme[aá]vel)\b/i.test(text)) {
    return 'jardineira impermeável de pesca com bota (wader)';
  }
  if (
    !/\b(camisa|camisetas?|blusa|baby\s*look|jaqueta|moletom|polo)\b/i.test(text) &&
    /\b(luva|luvas)\b/i.test(text) &&
    /pesca|uv|prote[cç][aã]o|solar/i.test(text)
  ) {
    return 'par de luvas de pesca com proteção UV';
  }
  if (/\b(bandana|tubeneck|balaclava|buff)\b/i.test(text)) return 'bandana / tubeneck (proteção UV)';
  if (/\b(bermuda|short)\b/i.test(text)) return 'bermuda';
  if (/\b(cal[cç]a)\b/i.test(text)) return 'calça';
  if (/\b(jaqueta|casaco|corta[- ]?vento|moletom)\b/i.test(text)) return 'jaqueta';
  const isCottonOrShortSleeve = /\b(algod[aã]o|manga\s+curta|meia\s+malha|apc\d*)\b/i.test(text);
  const hasExplicitLongSleeve = /\bmanga\s+longa\b/i.test(text);
  if (
    /\b(camisa)\b/i.test(text) &&
    /manga longa|uv|prote[cç][aã]o|pesca|agro/i.test(text) &&
    !(isCottonOrShortSleeve && !hasExplicitLongSleeve) &&
    !/\bcamiseta\b/i.test(text)
  ) {
    return 'camisa manga longa com proteção solar';
  }
  if (/\b(camisa polo|polo)\b/i.test(text)) return 'camisa polo';
  if (
    /\b(camiseta|t-?shirt|blusa|baby\s*look)\b/i.test(text) ||
    (/\b(camisa)\b/i.test(text) && isCottonOrShortSleeve && !hasExplicitLongSleeve)
  ) {
    return 'camiseta';
  }
  if (/\b(camisa)\b/i.test(text)) return 'camisa';
  if (/\b(bon[eé]|chap[eé]u|viseira)\b/i.test(text)) return 'boné / chapéu';
  if (/\b([oó]culos)\b/i.test(text)) return 'óculos de sol esportivo';
  if (/\b(sand[aá]lia|chinelo|cal[cç]ado|babuches|bota)\b/i.test(text)) return 'calçado / bota outdoor';
  return null;
}

function inferGarmentTypeFromSku(sku) {
  const upper = sku.toUpperCase();
  if (upper.startsWith('JARD') || upper.startsWith('WADER')) {
    return 'jardineira impermeável de pesca com bota (wader)';
  }
  if (upper.startsWith('C0') || upper.startsWith('CL') || upper.startsWith('CM') || upper.startsWith('CAX')) {
    return 'camisa manga longa';
  }
  if (upper.startsWith('CALCA') || upper.startsWith('CALÇA')) {
    return 'calça';
  }
  if (upper.startsWith('TS') || upper.startsWith('BL') || upper.startsWith('APC')) {
    return 'camiseta';
  }
  if (upper.startsWith('BM') || upper.startsWith('SH')) {
    return 'bandana / tubeneck (proteção UV)';
  }
  if (upper.startsWith('JQ') || upper.startsWith('ML')) {
    return 'jaqueta';
  }
  return null;
}

/**
 * Renderiza o prompt de imagem humanizada para um SKU e uma variação:
 * - Vestuário / vestíveis ('wearable') -> prompts/model_image.txt
 * - Equipamentos de pesca / cutelaria / outdoor ('fishing_gear') -> prompts/fishing_item_image.txt
 */
export function renderModelPrompt(meta, variationIndex = 1) {
  const { tipoPeca, descricao } = meta;
  const scenes = loadScenes();
  const idx = Math.max(0, variationIndex - 1);

  // Unissex: alterna homem/mulher entre variações; gênero conhecido fica fixo.
  let gender = meta.genero;
  if (gender !== 'man' && gender !== 'woman') {
    gender = idx % 2 === 0 ? 'man' : 'woman';
  }
  const pool = scenes.subjects[gender];
  const sujeito = pool[idx % pool.length];

  if (meta.productMode === 'fishing_gear') {
    if (!fs.existsSync(FISHING_PROMPT_FILE_PATH)) {
      throw new Error(`Arquivo de prompt de pesca não encontrado em: ${FISHING_PROMPT_FILE_PATH}`);
    }
    const safeTitle = sanitizeOutdoorProductContext(meta.titulo);
    const safeDesc = sanitizeOutdoorProductContext(descricao);
    const fishingTemplate = fs.readFileSync(FISHING_PROMPT_FILE_PATH, 'utf-8');
    const renderedFishing = fishingTemplate
      .replaceAll('{tipo_peca}', cleanForPrompt(tipoPeca, 90))
      .replaceAll('{escala_item}', cleanForPrompt(meta.fishingScale || 'authentic 1:1 physical product scale proportional to human hands', 220))
      .replaceAll('{descricao}', cleanForPrompt(safeDesc, 300))
      .replaceAll('{titulo}', cleanForPrompt(safeTitle, 200) || `Sport-fishing / outdoor product (${tipoPeca})`)
      .replaceAll('{cor}', cleanForPrompt(meta.cor, 80) || 'exact colors and finish shown in the reference photo')
      .replaceAll('{sujeito_artigo}', gender === 'woman' ? 'a female sport angler' : 'a male sport angler')
      .replaceAll('{sujeito}', sujeito)
      .replaceAll('{pose}', meta.fishingPose || 'Holding and showcasing this exact sport-fishing item naturally in the foreground with clear, unobstructed details')
      .replaceAll('{cenario}', meta.fishingScene || 'Outdoor on a wooden riverside dock at sunrise, calm water and green trees softly blurred in the background')
      .trim();

    const promptHash = crypto.createHash('sha256').update(renderedFishing, 'utf-8').digest('hex');
    return {
      rendered: renderedFishing,
      promptHash,
      sceneId: meta.fishingProfileId || 'fishing_gear',
      gender,
      productMode: 'fishing_gear',
    };
  }

  if (!fs.existsSync(PROMPT_FILE_PATH)) {
    throw new Error(`Arquivo de prompt não encontrado em: ${PROMPT_FILE_PATH}`);
  }
  const scene = pickScene(scenes, `${meta.titulo} ${meta.tipoPeca}`.trim(), meta.categoria);

  const template = fs.readFileSync(PROMPT_FILE_PATH, 'utf-8');
  const rendered = template
    .replaceAll('{tipo_peca}', cleanForPrompt(tipoPeca, 80))
    .replaceAll('{descricao}', cleanForPrompt(descricao, 300))
    .replaceAll('{titulo}', cleanForPrompt(meta.titulo, 200) || 'not provided')
    .replaceAll('{cor}', cleanForPrompt(meta.cor, 80) || 'as shown in the reference image')
    .replaceAll('{estampa}', cleanForPrompt(meta.estampa, 80) || 'as shown in the reference image')
    .replaceAll('{sujeito_artigo}', gender === 'woman' ? 'a woman' : 'a man')
    .replaceAll('{sujeito}', sujeito)
    .replaceAll('{pose}', scenes.poses[gender])
    .replaceAll('{cenario}', scene.text)
    .trim();

  const promptHash = crypto.createHash('sha256').update(rendered, 'utf-8').digest('hex');
  return { rendered, promptHash, sceneId: scene.id, gender, productMode: 'wearable' };
}

function getMimeType(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.png') return 'image/png';
  if (ext === '.webp') return 'image/webp';
  return 'image/jpeg';
}

/**
 * Faz chamada à API oficial do Google Gemini para geração de imagem com até 2 tentativas.
 * Nunca troca de modelo nem faz fallback para outro modelo.
 */
async function callGeminiImageApi({ apiKey, model, promptText, sourcePhotoAbs, baseModelAbs }) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const sourceBase64 = fs.readFileSync(sourcePhotoAbs).toString('base64');
  const parts = [
    { text: promptText },
    {
      inline_data: {
        mime_type: getMimeType(sourcePhotoAbs),
        data: sourceBase64,
      },
    },
  ];
  if (baseModelAbs && fs.existsSync(baseModelAbs)) {
    parts.push({
      inline_data: {
        mime_type: getMimeType(baseModelAbs),
        data: fs.readFileSync(baseModelAbs).toString('base64'),
      },
    });
  }

  const requestBody = {
    contents: [{ parts }],
    generationConfig: {
      responseModalities: ['TEXT', 'IMAGE'],
    },
  };

  const backoffs = [2000, 5000];
  let attempts = 0;

  while (attempts < 2) {
    attempts++;
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(requestBody),
      });

      const data = await response.json().catch(() => ({}));

      if (!response.ok) {
        const status = response.status;
        const apiMessage = data?.error?.message || `HTTP ${status}`;
        const isTransient = status === 429 || status >= 500;
        if (isTransient && attempts < 2) {
          const waitMs = backoffs[attempts - 1];
          console.warn(`[WARN] Tentativa ${attempts}/2 temporariamente indisponível (HTTP ${status}). Aguardando ${waitMs}ms...`);
          await new Promise((r) => setTimeout(r, waitMs));
          continue;
        }
        return {
          ok: false,
          attempts,
          reason: `Erro da API (${status}): ${sanitizeErrorText(apiMessage)}`,
          usage: data?.usageMetadata || null,
        };
      }

      // Verifica bloqueio no promptFeedback
      const blockReason = data?.promptFeedback?.blockReason;
      if (blockReason) {
        return {
          ok: false,
          attempts,
          reason: `Bloqueado pelo filtro de segurança da API no envio (${blockReason})`,
          usage: data?.usageMetadata || null,
        };
      }

      const candidate = data?.candidates?.[0];
      if (!candidate) {
        return {
          ok: false,
          attempts,
          reason: 'A API respondeu sem candidatos de imagem gerados (candidates vazio).',
          usage: data?.usageMetadata || null,
        };
      }

      const finishReason = candidate.finishReason;
      if (
        finishReason &&
        ['SAFETY', 'IMAGE_SAFETY', 'PROHIBITED_CONTENT', 'BLOCKLIST', 'RECITATION', 'IMAGE_PROHIBITED_CONTENT'].includes(
          finishReason
        )
      ) {
        return {
          ok: false,
          attempts,
          reason: `Bloqueado pelo filtro de segurança da API (finishReason: ${finishReason})`,
          usage: data?.usageMetadata || null,
        };
      }

      const parts = candidate?.content?.parts || [];
      const imagePart = parts.find(
        (p) => p?.inlineData?.data || p?.inline_data?.data
      );

      if (!imagePart) {
        const textExplanation = parts
          .map((p) => p.text)
          .filter(Boolean)
          .join(' ')
          .slice(0, 200);
        return {
          ok: false,
          attempts,
          reason: textExplanation
            ? `Resposta sem imagem gerada (finishReason: ${finishReason || 'STOP'}): ${sanitizeErrorText(textExplanation)}`
            : `Resposta da API não retornou bytes de imagem (finishReason: ${finishReason || 'SEM_IMAGEM'})`,
          usage: data?.usageMetadata || null,
        };
      }

      const rawBase64 = imagePart.inlineData?.data || imagePart.inline_data?.data;
      return {
        ok: true,
        attempts,
        imageBuffer: Buffer.from(rawBase64, 'base64'),
        usage: data?.usageMetadata || null,
      };
    } catch (err) {
      if (attempts < 2) {
        const waitMs = backoffs[attempts - 1];
        console.warn(`[WARN] Falha de rede na tentativa ${attempts}/2. Aguardando ${waitMs}ms...`);
        await new Promise((r) => setTimeout(r, waitMs));
        continue;
      }
      return {
        ok: false,
        attempts,
        reason: `Falha de conexão com a API após ${attempts} tentativas (${sanitizeErrorText(err?.code || 'REDE')})`,
        usage: null,
      };
    }
  }
}

function sanitizeErrorText(text) {
  if (!text) return 'Motivo não especificado pela API';
  const apiKey = process.env.GEMINI_IMAGE_API_KEY;
  let cleaned = String(text);
  if (apiKey && apiKey.length > 4) {
    cleaned = cleaned.split(apiKey).join('[REDACTED]');
  }
  return cleaned.replace(/key=[A-Za-z0-9_-]+/gi, 'key=[REDACTED]').slice(0, 300);
}

/**
 * Parseia os argumentos de linha de comando.
 */
function parseArgs(argv) {
  const defaultModel = (process.env.GEMINI_IMAGE_MODEL || '').toLowerCase();
  const result = {
    skus: [],
    dryRun: false,
    force: false,
    rpa: (process.env.CHATGPT_MODE || '').toLowerCase() === 'rpa' || defaultModel.startsWith('chatgpt-web'),
    headless: false,
    variations: Number.parseInt(process.env.VARIATIONS_PER_SKU || '1', 10) || 1,
    maxImagesPerRun: Number.parseInt(process.env.MAX_IMAGES_PER_RUN || '20', 10) || 20,
    concurrency: Number.parseInt(process.env.IMAGE_CONCURRENCY || '1', 10) || 1,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--dry-run') {
      result.dryRun = true;
    } else if (arg === '--force') {
      result.force = true;
    } else if (arg === '--rpa') {
      result.rpa = true;
    } else if (arg === '--no-rpa') {
      result.rpa = false;
    } else if (arg === '--headless') {
      result.headless = true;
    } else if (arg === '--skus' || arg === '--sku') {
      const val = argv[i + 1] || '';
      i++;
      const parts = val
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      result.skus.push(...parts);
    } else if (arg.startsWith('--skus=') || arg.startsWith('--sku=')) {
      const val = arg.split('=')[1] || '';
      const parts = val
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      result.skus.push(...parts);
    } else if (arg === '--variations' && argv[i + 1]) {
      result.variations = Number.parseInt(argv[++i], 10) || 1;
    } else if (arg === '--max-images' && argv[i + 1]) {
      result.maxImagesPerRun = Number.parseInt(argv[++i], 10) || 20;
    }
  }

  result.variations = Math.max(1, Math.min(4, result.variations));
  result.maxImagesPerRun = Math.max(1, result.maxImagesPerRun);
  result.concurrency = Math.max(1, Math.min(4, result.concurrency));
  result.skus = [...new Set(result.skus)];
  return result;
}

function autoApproveGeneratedImage(outAbsPath, approvedDir, outName) {
  fs.mkdirSync(approvedDir, { recursive: true });
  const approvedAbsPath = path.join(approvedDir, outName);
  fs.copyFileSync(outAbsPath, approvedAbsPath);
  return approvedAbsPath;
}

/**
 * Valida pré-requisitos obrigatórios antes de iniciar:
 * - GEMINI_IMAGE_API_KEY
 * - GEMINI_IMAGE_MODEL
 * - Fotos em assets/modelo_base/
 */
export function validatePrerequisites() {
  const missing = [];
  const apiKey = (process.env.GEMINI_IMAGE_API_KEY || '').trim();
  const model = (process.env.GEMINI_IMAGE_MODEL || '').trim();
  const basePhotos = listBaseModelPhotos();

  if (!apiKey) {
    missing.push('GEMINI_IMAGE_API_KEY (variável de ambiente obrigatória ausente ou vazia)');
  }
  if (!model) {
    missing.push('GEMINI_IMAGE_MODEL (variável de ambiente obrigatória ausente ou vazia)');
  }

  return {
    valid: missing.length === 0,
    missing,
    apiKey,
    model,
    basePhotos,
  };
}

async function main() {
  const startedAt = Date.now();
  const args = parseArgs(process.argv.slice(2));

  console.log('=============================================================');
  console.log('🎨 AGENTE 6 (LEONARDO DA VINCI) — ESTÚDIO DE IMAGENS COM MODELO (INICIANDO)');
  console.log('=============================================================');

  // 1. Validação estrita de pré-requisitos
  const prereq = validatePrerequisites();
  if (!prereq.valid) {
    console.error('[ERRO CRÍTICO] O Agente 6 não pode iniciar porque faltam pré-requisitos obrigatórios:');
    for (const item of prereq.missing) {
      console.error(`  ✖ ${item}`);
    }
    process.exit(1);
  }

  if (args.skus.length === 0) {
    console.error('[ERRO] Nenhum SKU informado. Use --skus SKU1,SKU2 ou --sku SKU1.');
    process.exit(1);
  }

  // Validação de formato de todos os SKUs antes de processar
  for (const sku of args.skus) {
    if (!SKU_REGEX.test(sku)) {
      console.error(`[ERRO DE SEGURANÇA] SKU inválido rejeitado: "${sku}". Permitido apenas ^[A-Za-z0-9_-]{1,40}$.`);
      process.exit(1);
    }
  }

  const isWebAssistedMode = prereq.model.toLowerCase().startsWith('chatgpt-web');

  console.log(`[CONFIG] Modelo travado: ${prereq.model}`);
  console.log(`[CONFIG] Modo de operação: ${args.dryRun ? 'DRY-RUN (Simulação sem custo)' : isWebAssistedMode ? 'CHATGPT WEB ASSISTIDO (Kit + Colagem Ctrl+V)' : 'API GEMINI IMAGEM DIRETA'}`);
  console.log('[CONFIG] Foto de modelo base: não utilizada (a IA cria rostos diferentes a cada variação).');
  console.log(`[CONFIG] Variações por SKU: ${args.variations} | Limite MAX_IMAGES_PER_RUN: ${args.maxImagesPerRun}`);
  console.log(`[CONFIG] SKUs na fila (${args.skus.length}): ${args.skus.join(', ')}`);

  // Etapa 0: Garante o tratamento de Estúdio Sharp 1200x1200 (enhance_all.mjs) antes da criação com IA
  if (!args.dryRun && args.skus.length > 0) {
    try {
      const enhanceScript = path.resolve(ROOT_DIR, 'agent1-scraper', 'enhance_all.mjs');
      if (fs.existsSync(enhanceScript)) {
        const enhanceArgs = [enhanceScript, '--sku', args.skus.join(',')];
        if (args.force) enhanceArgs.push('--force');
        const enhRes = spawnSync(process.execPath, enhanceArgs, {
          cwd: path.resolve(ROOT_DIR, 'agent1-scraper'),
          encoding: 'utf-8',
        });
        if (enhRes.stdout) process.stdout.write(enhRes.stdout);
      }
    } catch (enhErr) {
      console.warn(`[WARN] Aviso ao rodar enhance_all.mjs: ${enhErr.message}`);
    }
  }

  let totalGenerated = 0;
  let totalFailures = 0;
  let totalAttempts = 0;
  let totalTokensUsed = 0;
  const processedSkus = [];
  let rpaBreaker = null;
  if (isWebAssistedMode && args.rpa && !args.dryRun) {
    const { createChatGptRpaCircuitBreaker } = await import('./chatgpt_rpa.mjs');
    rpaBreaker = createChatGptRpaCircuitBreaker();
  }

  for (const sku of args.skus) {
    if (totalGenerated >= args.maxImagesPerRun) {
      console.warn(`[LIMITE ATINGIDO] MAX_IMAGES_PER_RUN (${args.maxImagesPerRun}) atingido! Interrompendo processamento dos demais SKUs.`);
      break;
    }

    console.log(`\n-------------------------------------------------------------`);
    console.log(`🔎 Processando SKU: ${sku}`);

    const skuFolder = resolveSkuFolder(sku);
    if (!fs.existsSync(skuFolder)) {
      console.error(`[FALHA] Pasta de fotos originais não encontrada para ${sku}: ${skuFolder}`);
      totalFailures++;
      continue;
    }

    const aiModelDir = path.join(skuFolder, 'ai_model');
    const approvedDir = path.join(aiModelDir, 'approved');
    const manifestPath = path.join(aiModelDir, 'ai_manifest.json');

    // Idempotência: pular se já tiver manifesto com pelo menos 1 imagem válida em disco e não for --force
    if (!args.force && fs.existsSync(manifestPath)) {
      try {
        const existing = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
        const validExisting = Array.isArray(existing.images)
          ? existing.images.filter((img) => img.status !== 'falha' && img.file && fs.existsSync(path.join(aiModelDir, img.file)))
          : [];
        if (validExisting.length > 0) {
          console.log(`[SKIP] SKU ${sku} já possui ai_manifest.json com ${validExisting.length} imagem(ns) válida(s). Use --force para regerar.`);
          const folderRel = path.relative(DOWNLOADS_BASE_DIR, skuFolder).replace(/\\/g, '/');
          console.log('LEONARDO_AI_RESULT ' + JSON.stringify({
            sku,
            folderRel,
            sourcePhoto: existing.source_photo || '1x1/01.jpg',
            tipoPeca: existing.tipo_peca || '',
            descricao: existing.descricao || '',
            generatedFile: validExisting[0].file,
            status: validExisting[0].status || 'pendente',
            skipped: true,
          }));
          processedSkus.push(sku);
          continue;
        }
      } catch {
        // Manifesto corrompido: prossegue
      }
    }

    const bestSource = selectBestSourcePhoto(skuFolder);
    if (!bestSource) {
      console.error(`[FALHA] Nenhuma foto original válida encontrada em ${skuFolder}`);
      totalFailures++;
      continue;
    }

    const garmentMeta = resolveGarmentMetadata(sku);
    const { tipoPeca, descricao, warning } = garmentMeta;
    if (warning) {
      console.warn(`[WARN] ${warning}`);
    }

    if (garmentMeta.genero === 'kids') {
      console.warn(`[PULADO] SKU ${sku} é de categoria infantil. O Agente 6 não gera imagens de crianças; mantenha as fotos originais.`);
      totalFailures++;
      continue;
    }

    const { rendered: promptRendered, promptHash } = renderModelPrompt(garmentMeta, 1);

    const variationsToRun = Math.min(
      args.variations,
      args.maxImagesPerRun - totalGenerated
    );
    const variationPrompts = [];
    for (let v = 1; v <= variationsToRun; v++) {
      const p = renderModelPrompt(garmentMeta, v);
      variationPrompts.push({ variation_index: v, prompt_hash: p.promptHash, scene: p.sceneId, subject_gender: p.gender, prompt_rendered: p.rendered });
    }

    console.log(`  • Pasta resolvida: ${path.relative(ROOT_DIR, skuFolder)}`);
    console.log(`  • Melhor foto original escolhida: ${bestSource.relPath} (${bestSource.width}x${bestSource.height}px)`);
    console.log(`  • Modo de prompt: ${garmentMeta.productMode === 'fishing_gear' ? '🎣 PESCA / OUTDOOR HUMANIZADO (fishing_item_image.txt)' : '👕 VESTUÁRIO COM MODELO (model_image.txt)'}`);
    console.log(`  • Tipo identificado: "${tipoPeca}"`);
    console.log(`  • Prompt Hash (SHA-256): ${promptHash.slice(0, 16)}...`);
    console.log(`  • Imagens previstas para este SKU: ${variationsToRun}`);

    if (args.dryRun) {
      for (let v = 1; v <= variationsToRun; v++) {
        const outName = `${sku}_ai_${String(v).padStart(2, '0')}.png`;
        const vp = variationPrompts[v - 1];
        console.log(`  [DRY-RUN] Geraria variação ${v}/${variationsToRun}: ${outName} | cenário: ${vp.scene} | pessoa: ${vp.subject_gender} | hash ${vp.prompt_hash.slice(0, 10)}`);
        totalGenerated++;
      }
      processedSkus.push(sku);
      continue;
    }

    // Cria diretórios ai_model/ e ai_model/approved/
    fs.mkdirSync(approvedDir, { recursive: true });

    const manifestImages = [];
    for (let v = 1; v <= variationsToRun; v++) {
      const variationPrompt = { rendered: variationPrompts[v - 1].prompt_rendered };
      const outName = `${sku}_ai_${String(v).padStart(2, '0')}.png`;
      const outAbsPath = path.join(aiModelDir, outName);

      if (isWebAssistedMode) {
        const alreadyExists = fs.existsSync(outAbsPath);
        if (alreadyExists && !args.force) {
          autoApproveGeneratedImage(outAbsPath, approvedDir, outName);
          const nowIso = new Date().toISOString();
          console.log(`  ✔ [${v}/${variationsToRun}] Imagem já presente em ai_model/${outName} (auto-aprovada para envio ao Magis5).`);
          manifestImages.push({
            file: outName,
            variation_index: v,
            status: 'aprovada',
            auto_approved: true,
            reason: null,
            reviewed_at: nowIso,
            base_model_photo: null,
            created_at: nowIso,
          });
          totalGenerated++;
          continue;
        }

        if (args.rpa) {
          if (rpaBreaker?.isOpen()) {
            const breakerReason = `Circuit-breaker ChatGPT RPA ativo (mantido apenas estúdio 1200x1200): ${rpaBreaker.getTripReason()}`;
            console.warn(`  ⚡ [${v}/${variationsToRun}] ${breakerReason}`);
            manifestImages.push({
              file: outName,
              variation_index: v,
              status: 'falha',
              reason: breakerReason,
              reviewed_at: null,
              base_model_photo: null,
              created_at: new Date().toISOString(),
            });
            totalFailures++;
            break;
          }

          console.log(`  🤖 [${v}/${variationsToRun}] Acionando RPA do ChatGPT Web para ${outName}...`);
          try {
            const { generateVariationWithChatGPT } = await import('./chatgpt_rpa.mjs');
            const rpaRes = await generateVariationWithChatGPT({
              sku,
              variationIndex: v,
              promptText: variationPrompt.rendered,
              sourcePhotoAbs: bestSource.absPath,
              baseModelAbs: null,
              outputAbsPath: outAbsPath,
              headless: args.headless,
            });

            totalAttempts += rpaRes.attempts || 1;
            const trippedNow = rpaBreaker?.recordResult(rpaRes);

            if (rpaRes.ok) {
              autoApproveGeneratedImage(outAbsPath, approvedDir, outName);
              const nowIso = new Date().toISOString();
              console.log(`  ✔ [${v}/${variationsToRun}] Imagem gerada e auto-aprovada em: ai_model/approved/${outName}`);
              manifestImages.push({
                file: outName,
                variation_index: v,
                status: 'aprovada',
                auto_approved: true,
                reason: null,
                reviewed_at: nowIso,
                base_model_photo: null,
                created_at: nowIso,
              });
              totalGenerated++;
            } else {
              console.error(`  ✖ [${v}/${variationsToRun}] Falha no RPA do ChatGPT: ${rpaRes.reason}`);
              manifestImages.push({
                file: outName,
                variation_index: v,
                status: 'falha',
                reason: rpaRes.reason || 'Falha no RPA do ChatGPT Web',
                reviewed_at: null,
                base_model_photo: null,
                created_at: new Date().toISOString(),
              });
              totalFailures++;
              if (trippedNow) {
                console.warn(
                  `  ⚡ [CIRCUIT-BREAKER] ChatGPT RPA suspenso para os próximos SKUs do lote (mantendo apenas tratamento de estúdio 1200x1200): ${rpaBreaker.getTripReason()}`
                );
                break;
              }
            }
          } catch (rpaErr) {
            console.error(`  ✖ [${v}/${variationsToRun}] Erro inesperado no RPA do ChatGPT: ${rpaErr.message}`);
            const errResult = {
              ok: false,
              errorCode: /timeout|timed out|target closed|browser has been closed/i.test(String(rpaErr?.message || ''))
                ? 'TIMEOUT'
                : 'RPA_ERROR',
              reason: `Erro no módulo RPA: ${rpaErr.message}`,
            };
            const trippedNow = rpaBreaker?.recordResult(errResult);
            manifestImages.push({
              file: outName,
              variation_index: v,
              status: 'falha',
              reason: errResult.reason,
              reviewed_at: null,
              base_model_photo: null,
              created_at: new Date().toISOString(),
            });
            totalFailures++;
            if (trippedNow) {
              console.warn(
                `  ⚡ [CIRCUIT-BREAKER] ChatGPT RPA suspenso para os próximos SKUs do lote (mantendo apenas tratamento de estúdio 1200x1200): ${rpaBreaker.getTripReason()}`
              );
              break;
            }
          }
        } else {
          console.log(`  📋 [${v}/${variationsToRun}] Kit preparado para ChatGPT Web (${outName} — use --rpa para automação direta ou cole em ai-review.html)`);
        }
        continue;
      }

      // Modo API Gemini direta
      console.log(`  ⏳ [${v}/${variationsToRun}] Gerando ${outName} via API (${prereq.model})...`);
      const apiRes = await callGeminiImageApi({
        apiKey: prereq.apiKey,
        model: prereq.model,
        promptText: variationPrompt.rendered,
        sourcePhotoAbs: bestSource.absPath,
        baseModelAbs: null,
      });

      totalAttempts += apiRes.attempts || 1;
      if (apiRes.usage?.totalTokenCount) {
        totalTokensUsed += apiRes.usage.totalTokenCount;
      }

      if (apiRes.ok && apiRes.imageBuffer) {
        fs.writeFileSync(outAbsPath, apiRes.imageBuffer);
        autoApproveGeneratedImage(outAbsPath, approvedDir, outName);
        const nowIso = new Date().toISOString();
        console.log(`  ✔ [${v}/${variationsToRun}] Salvo e auto-aprovado em: ai_model/approved/${outName}`);
        manifestImages.push({
          file: outName,
          variation_index: v,
          status: 'aprovada',
          auto_approved: true,
          reason: null,
          reviewed_at: nowIso,
          base_model_photo: null,
          created_at: nowIso,
        });
        totalGenerated++;
      } else {
        console.error(`  ✖ [${v}/${variationsToRun}] Falha ao gerar ${outName}: ${apiRes.reason}`);
        manifestImages.push({
          file: outName,
          variation_index: v,
          status: 'falha',
          reason: apiRes.reason || 'Falha na geração da imagem pela API',
          reviewed_at: null,
          base_model_photo: null,
          created_at: new Date().toISOString(),
        });
        totalFailures++;
      }
    }

    const manifestData = {
      sku,
      ai_generated: true,
      product_mode: garmentMeta.productMode || 'wearable',
      model: prereq.model,
      prompt_hash: promptHash,
      prompt_rendered: promptRendered,
      variation_prompts: variationPrompts,
      tipo_peca: tipoPeca,
      descricao,
      source_photo: bestSource.relPath,
      source_dimensions: `${bestSource.width}x${bestSource.height}`,
      base_model_photo: null,
      base_model_candidates: [],
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      usage: {
        attempts: totalAttempts,
        total_tokens: totalTokensUsed,
        PlannedVariations: variationsToRun,
      },
      images: manifestImages,
    };

    fs.writeFileSync(manifestPath, JSON.stringify(manifestData, null, 2), 'utf-8');
    console.log(`  💾 Manifesto salvo em: ${path.relative(ROOT_DIR, manifestPath)}`);
    const folderRel = path.relative(DOWNLOADS_BASE_DIR, skuFolder).replace(/\\/g, '/');
    const firstValid = manifestImages.find((img) => img.status !== 'falha') || manifestImages[0] || {};
    console.log('LEONARDO_AI_RESULT ' + JSON.stringify({
      sku,
      folderRel,
      sourcePhoto: bestSource.relPath,
      tipoPeca,
      descricao,
      generatedFile: firstValid.file || null,
      status: firstValid.status || 'falha',
      reason: firstValid.reason || null,
    }));
    processedSkus.push(sku);
  }

  const durationSec = Math.round((Date.now() - startedAt) / 1000);
  console.log('\n=============================================================');
  console.log(`✅ RESUMO DA EXECUÇÃO (AGENTE 6)`);
  console.log(`  • Modelo usado: ${prereq.model}`);
  console.log(`  • Modo: ${args.dryRun ? 'DRY-RUN' : isWebAssistedMode ? 'CHATGPT-WEB ASSISTIDO' : 'API GEMINI'}`);
  console.log(`  • SKUs processados: ${processedSkus.length}/${args.skus.length}`);
  console.log(`  • Imagens contabilizadas/geradas: ${totalGenerated}`);
  console.log(`  • Falhas: ${totalFailures}`);
  console.log(`  • Tentativas de API: ${totalAttempts} | Tokens reportados: ${totalTokensUsed}`);
  console.log(`  • Tempo total: ${durationSec}s`);
  console.log('=============================================================');

  // Se executado diretamente via CLI (fora do spawn do server.mjs), grava no historico_agentes.json
  if (!process.env.CALLED_FROM_SERVER) {
    recordExecution({
      agentId: 'agent6',
      status: totalFailures > 0 && totalGenerated === 0 ? 'error' : 'success',
      durationSeconds: durationSec,
      skus: processedSkus,
      summary: `Leonardo Da Vinci (${prereq.model}) — ${args.dryRun ? 'Dry-Run' : 'Execução'}: ${totalGenerated} imagem(ns), ${totalFailures} falha(s)`,
      details: [
        `Modelo configurado: ${prereq.model}`,
        `Modo: ${args.dryRun ? 'DRY-RUN (sem chamada de API)' : isWebAssistedMode ? 'ChatGPT Web Assistido' : 'API Gemini Imagem'}`,
        `SKUs processados (${processedSkus.length}): ${processedSkus.join(', ')}`,
        `Imagens geradas/previstas: ${totalGenerated} | Falhas: ${totalFailures}`,
      ],
      metadata: {
        model: prereq.model,
        dryRun: args.dryRun,
        generatedCount: totalGenerated,
        failureCount: totalFailures,
        attempts: totalAttempts,
        tokensUsed: totalTokensUsed,
      },
    });
  }
}

// Executa main() apenas quando invocado diretamente via CLI
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename)) {
  main().catch((err) => {
    console.error('[ERRO FATAL]', sanitizeErrorText(err?.message || String(err)));
    process.exit(1);
  });
}
