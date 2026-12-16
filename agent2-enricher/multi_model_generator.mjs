/**
 * multi_model_generator.mjs — Gerador de Anúncios Multi-Modelo (Estrutura 1)
 *
 * Cria anúncios com múltiplos modelos/estampas e grade completa de tamanhos
 * sob um único SKU PAI unificado para o campo "Dados Gerais > SKU" da Magis5.
 *
 * Exemplo:
 * Modelos: [ADV256BL, ADV257BL, ADV341BL]
 * Tamanhos: [PP, P, M, G, GG, G1, G2]
 * Total: 3 x 7 = 21 variações vinculadas ao SKU Pai mestre.
 */

import { writeFile, readFile } from "node:fs/promises";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { stripSkusFromTitle, sanitizeDescription } from "./schemas.mjs";
import { sanitizeSeoTitle, auditSeoTitle } from "./seo_title_rules.mjs";
import { getProductPrices } from "./shopify_prices.mjs";
import { findLocalSourceManifestSync, findInMercadoLivreMap } from "../agent1-scraper/mercadolivre.mjs";
import xlsx from "xlsx";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: resolve(SCRIPT_DIR, ".env") });
dotenv.config();

const DOWNLOADS_DIR = resolve(SCRIPT_DIR, "../agent1-scraper/downloads");
const PRODUTOS_DIR = resolve(SCRIPT_DIR, "./produtos");
const SANKHYA_MAP_PATH = resolve(SCRIPT_DIR, "./sankhya_map.json");
const UPLOADS_DIR = resolve(SCRIPT_DIR, "../uploads");

/**
 * Carrega dinamicamente o mapa de SKU -> Código Sankhya
 */
export function loadSankhyaCodeMap() {
  let map = {};
  if (existsSync(SANKHYA_MAP_PATH)) {
    try {
      map = JSON.parse(readFileSync(SANKHYA_MAP_PATH, "utf-8"));
    } catch {}
  }
  if (existsSync(UPLOADS_DIR)) {
    try {
      const files = readdirSync(UPLOADS_DIR).filter(f => f.startsWith("planilha_sankhya") && f.endsWith(".xlsx"));
      for (const f of files) {
        try {
          const wb = xlsx.readFile(join(UPLOADS_DIR, f));
          const data = xlsx.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]]);
          for (const r of data) {
            const sku = r['Cód. Referência (SKU)'] || r['Cod. Referencia (SKU)'] || r['Referência'] || r.sku || r.SKU;
            const cod = r['Código (Sankhya)'] || r['Codigo (Sankhya)'] || r['CODPROD'] || r.cod_sankhya;
            if (sku && cod) {
              const cleanSku = String(sku).trim().toUpperCase();
              const cleanCod = String(cod).trim();
              if (cleanSku && cleanCod) {
                map[cleanSku] = cleanCod;
              }
            }
          }
        } catch {}
      }
    } catch {}
  }
  return map;
}

export const DEFAULT_SIZES = ["PP", "P", "M", "G", "GG", "G1", "G2"];

/**
 * Encontra fotos de um SKU no diretório local de downloads
 */
export function findLocalPhotos(sku) {
  const clean = sku.trim();
  const prefix2 = clean.substring(0, 2);
  const candidates = [
    join(DOWNLOADS_DIR, clean),
    join(DOWNLOADS_DIR, prefix2, clean),
    join(DOWNLOADS_DIR, clean.replace(/BL$/i, "")),
    join(DOWNLOADS_DIR, prefix2, clean.replace(/BL$/i, "")),
    join(DOWNLOADS_DIR, clean.replace(/_FULL$/i, "")),
    join(DOWNLOADS_DIR, prefix2, clean.replace(/_FULL$/i, "")),
  ];

  // Busca em subpastas conhecidas (ex: Planilha/, São Bento/, etc.)
  if (existsSync(DOWNLOADS_DIR)) {
    try {
      const entries = readdirSync(DOWNLOADS_DIR, { withFileTypes: true });
      for (const ent of entries) {
        if (ent.isDirectory()) {
          candidates.push(join(DOWNLOADS_DIR, ent.name, clean));
          candidates.push(join(DOWNLOADS_DIR, ent.name, clean.replace(/BL$/i, "")));
          candidates.push(join(DOWNLOADS_DIR, ent.name, prefix2, clean));
        }
      }
    } catch (_) {}
  }

  for (const dir of candidates) {
    if (existsSync(dir)) {
      try {
        // Prioridade 1: Fotos 1x1 tratadas pelo Leonardo Da Vinci (Estúdio Sharp 1200x1200)
        const dir1x1 = join(dir, '1x1');
        const hasLeonardo = existsSync(join(dir, '.leonardo_manifest.json')) || existsSync(join(dir1x1, '.leonardo_manifest.json'));
        if (hasLeonardo && existsSync(dir1x1)) {
          const files1x1 = readdirSync(dir1x1).filter(f => f.match(/\.(jpg|jpeg|png|webp)$/i));
          if (files1x1.length > 0) {
            return files1x1.sort().map(f => join(dir1x1, f));
          }
        }
        // Prioridade 2: Raiz da pasta do SKU (tratada ou original)
        let files = readdirSync(dir).filter(f => f.match(/\.(jpg|jpeg|png|webp)$/i));
        if (files.length > 0) {
          return files.sort().map(f => join(dir, f));
        }
        // Prioridade 3: Subpasta 1x1 padrão
        if (existsSync(dir1x1)) {
          files = readdirSync(dir1x1).filter(f => f.match(/\.(jpg|jpeg|png|webp)$/i));
          if (files.length > 0) {
            return files.sort().map(f => join(dir1x1, f));
          }
        }
        // Prioridade 4: Subpasta 3x4
        const dir3x4 = join(dir, '3x4');
        if (existsSync(dir3x4)) {
          files = readdirSync(dir3x4).filter(f => f.match(/\.(jpg|jpeg|png|webp)$/i));
          if (files.length > 0) {
            return files.sort().map(f => join(dir3x4, f));
          }
        }
        // Prioridade 5: Fallback para backup originals/
        const dirOriginals = join(dir, 'originals');
        if (existsSync(dirOriginals)) {
          files = readdirSync(dirOriginals).filter(f => f.match(/\.(jpg|jpeg|png|webp)$/i));
          if (files.length > 0) {
            return files.sort().map(f => join(dirOriginals, f));
          }
        }
      } catch (_) {}
    }
  }
  return [];
}

/**
 * Gera um anúncio de Estrutura 1 (Multi-Modelo com Grade de Tamanhos)
 *
 * @param {object} params
 * @param {string} params.parentSku - SKU Pai mestre (vai no campo Dados Gerais > SKU da Magis5)
 * @param {string[]} params.modelos - Array de códigos de modelo (ex: ['ADV256BL', 'ADV257BL', 'ADV341BL'])
 * @param {string[]} [params.tamanhos] - Grade de tamanhos (padrão: PP, P, M, G, GG, G1, G2)
 * @param {number} [params.preco] - Preço sem promoção
 * @param {string} [params.titulo] - Título personalizado (opcional, será sanitizado para não conter SKUs)
 * @param {string} [params.genero] - 'Feminino', 'Masculino' ou 'Unissex' (padrão detectado por BL)
 */
function stripKnifeBoilerplate(text) {
  let cleaned = String(text || '')
    .replace(/\bde\s+ca[çc]a\s+e\s+pesca\b|\bde\s+(?:pesca|ca[çc]a|cozinha)\b/gi, ' ')
    .replace(/\b(?:facas?|artesanal|campeira|ga[úu]ch[ao]|esportiv[ao]|pesca|ca[çc]a|cozinha|agro|brk)\b/gi, ' ')
    .replace(/\b\d+\s*(?:cm|mm|pol(?:egadas?)?)\b/gi, ' ')
    .replace(/\b10["”']/gi, ' ')
    .replace(/\bcom\s+abridor(?:\s+de\s+garrafa)?\b|\babridor(?:\s+de\s+garrafa)?\b/gi, ' ')
    .replace(/\b(?:com\s+|em\s+|e\s+)?bainha(?:\s+(?:em|de)\s+couro(?:\s+leg[ií]timo)?)?\b/gi, ' ')
    .replace(/\bcabo(?:\s+de)?\s+(?:(?:madeira|resina|osso|chifre)(?:\s*(?:,|\/|\be\b|com)\s*(?:madeira|resina|osso|chifre))*)\b/gi, ' ')
    .replace(/\b(?:couro(?:\s+leg[ií]timo)?|a[çc]o(?:\s+inox(?:id[áa]vel)?)?|inox)\b/gi, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
  // Remove conectores órfãos nas pontas após remoção do boilerplate
  cleaned = cleaned.replace(/^(?:e|em|de|com)\s+|\s+(?:e|em|de|com)$/gi, '').replace(/\s{2,}/g, ' ').trim();
  return cleaned;
}

function mergeDistinctWords(primary, secondary) {
  const seen = new Set();
  const out = [];
  for (const rawPart of [primary, secondary]) {
    const cleaned = stripKnifeBoilerplate(rawPart);
    for (const token of cleaned.split(/\s+/).filter(Boolean)) {
      const key = token.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        out.push(token);
      }
    }
  }
  return out.join(' ');
}

/**
 * Formata e encurta o nome do modelo/variação para NO MÁXIMO 10 caracteres
 * Mantém apenas a parte distintiva da estampa (ex: 'Amazon Escamas...' -> 'Escamas', 'Boto-cor-de-rosa' -> 'Boto Rosa')
 */
export function sanitizeModelName10(name, sku = '') {
  if (!name) return (sku || 'Modelo').slice(0, 10).trim();
  let clean = String(name)
    .replace(/^Amazon\s+/i, '')
    .replace(/\b(bandana|tubeneck|face\s*funny|funny|preta|preto|camisa|baby\s*look|feminina|masculina|manga\s*longa|manga\s*curta|com\s*protecao|protecao|solar|uv\d*\+?)\b/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim();

  if (/^(?:FACA|KITFACA|CUTELO|CANIVETE)/i.test(String(sku || '')) || /\b(?:faca|bainha|abridor|cabo\s+(?:de\s+)?(?:madeira|resina))\b/i.test(clean)) {
    const knifeCleaned = stripKnifeBoilerplate(clean);
    if (knifeCleaned.length >= 2) {
      clean = knifeCleaned;
    }
  }

  // Tratamentos específicos das estampas e facas mais comuns BRK
  clean = clean
    .replace(/espingarda.*\bazul\b/i, 'Esping Az')
    .replace(/rev[oó]lver.*\bbrasil\b/i, 'Rev Brasil')
    .replace(/rifle.*\bazul\b/i, 'Rifle Azul')
    .replace(/boto[\s-]*(?:cor[\s-]*)?de[\s-]*rosa/i, 'Boto Rosa')
    .replace(/escamas?\s*(?:de\s*)?tucunar[eé]/i, 'Escamas')
    .replace(/tucunar[eé]\s*rei(?:\s*dos\s*rios)?/i, 'Tucunaré')
    .replace(/smoking\s*grandpa/i, 'SmkGrandpa')
    .replace(/smoking\s*old\s*man/i, 'Smk OldMan')
    .replace(/smoking\s*monkey/i, 'Smk Monkey')
    .replace(/no\s*dentist/i, 'No Dentist')
    .replace(/crazy\s*smile/i, 'CrazySmile')
    .replace(/diamond\s*smile/i, 'Diam Smile')
    .replace(/cools?\s*dude\s*tongue/i, 'DudeTongue')
    .replace(/big\s*nose/i, 'Big Nose')
    .replace(/old\s*man/i, 'Old Man')
    .trim();

  if (clean.length <= 10) return clean;

  // Tenta encaixar palavras inteiras até 10 caracteres
  const words = clean.split(/[\s-]+/);
  let result = '';
  for (const w of words) {
    const candidate = result ? `${result} ${w}` : w;
    if (candidate.length <= 10) {
      result = candidate;
    } else {
      break;
    }
  }

  if (result.length >= 3) return result;
  return clean.slice(0, 10).trim();
}

async function resolveNameFromLocalJson(cleanSku, isKnifeSku = false) {
  try {
    const candidates = [
      join(PRODUTOS_DIR, `${cleanSku}.json`),
      join(PRODUTOS_DIR, `${cleanSku.replace(/BL$/i, '')}.json`),
    ];
    for (const p of candidates) {
      if (!existsSync(p)) continue;
      const j = JSON.parse(await readFile(p, 'utf-8'));
      let rawName = isKnifeSku
        ? mergeDistinctWords(j.modelo || '', j.titulo_shopee || j.titulo || '')
        : (j.modelo || j.titulo_shopee || j.titulo || '');
      rawName = stripSkusFromTitle(rawName)
        .replace(/camisa(?:\s+de\s+motociclismo)?(?:\s+feminina|\s+masculina)?(?:\s+baby\s+look)?/gi, "")
        .replace(/\bbrk\b/gi, "")
        .replace(/com\s+prote[çc][aã]o.*$/gi, "")
        .replace(/\s{2,}/g, " ")
        .trim();
      if (isKnifeSku) rawName = stripKnifeBoilerplate(rawName);
      if (rawName.length >= 2) {
        return { sku: cleanSku, nome: sanitizeModelName10(rawName, cleanSku) };
      }
    }
  } catch {}
  return null;
}

/**
 * Resolve o nome comercial do modelo (limitado estritamente a 10 caracteres) via Shopify ou objeto
 */
export async function resolveModelCommercialName(skuOrObj) {
  if (typeof skuOrObj === "object" && skuOrObj !== null) {
    if (skuOrObj.nome) {
      const cleanSku = String(skuOrObj.sku || "").toUpperCase();
      return { sku: cleanSku, nome: sanitizeModelName10(skuOrObj.nome, cleanSku) };
    }
  }
  const str = String(skuOrObj || "").trim();
  if (str.includes(":")) {
    const [skuPart, ...rest] = str.split(":");
    const cleanSku = skuPart.trim().toUpperCase();
    return { sku: cleanSku, nome: sanitizeModelName10(rest.join(":").trim(), cleanSku) };
  }

  const cleanSku = str.toUpperCase();
  const isKnifeSku = /^(?:FACA|KITFACA|CUTELO|CANIVETE)/i.test(cleanSku);

  // Para facas/cutelaria, prioriza JSON local antes da Shopify (Shopify costuma devolver título genérico "Faca 10\"")
  if (isKnifeSku) {
    const localHit = await resolveNameFromLocalJson(cleanSku, true);
    if (localHit) return localHit;
  }

  const domains = [
    "https://www.brkmotors.com.br",
    "https://brkfishing.com.br",
    "https://www.brkagro.com.br"
  ];

  for (const d of domains) {
    try {
      const url = `${d}/search/suggest.json?q=${encodeURIComponent(cleanSku)}&resources[type]=product`;
      const res = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0" }, signal: AbortSignal.timeout(4000) });
      if (!res.ok) continue;
      const data = await res.json();
      const prods = data?.resources?.results?.products || [];
      if (prods.length > 0) {
        const title = prods[0].title;
        let name = title
          .replace(/bandana(?:\s+tubeneck)?(?:\s+face\s+funny)?/gi, "")
          .replace(/camisa(?:\s+de\s+motociclismo)?(?:\s+feminina|\s+masculina)?(?:\s+baby\s+look)?/gi, "")
          .replace(/\bbrk\b/gi, "")
          .replace(/\b(preta|preto)\b/gi, "")
          .replace(/com\s+prote[çc][aã]o\s+solar.*$/gi, "")
          .replace(/com\s+prote[çc][aã]o.*$/gi, "")
          .replace(/prote[çc][aã]o\s+uv\d*\+?/gi, "")
          .replace(/\s{2,}/g, " ")
          .trim();
        name = stripSkusFromTitle(name);
        if (isKnifeSku || /\b(?:faca|cutelo|canivete|chaira)\b/i.test(name)) {
          name = stripKnifeBoilerplate(name);
        }
        name = name.split(" ").filter(Boolean).map(w => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(" ").trim();
        if (name.length >= 3) {
          return { sku: cleanSku, nome: sanitizeModelName10(name, cleanSku) };
        }
      }
    } catch {}
  }

  // Fallback 1: Verifica se existe JSON em produtos/
  if (!isKnifeSku) {
    const localHit = await resolveNameFromLocalJson(cleanSku, false);
    if (localHit) return localHit;
  }

  // Fallback 1.5: Manifesto fonte.json ou mercadolivre_map.csv (produtos vindos do Mercado Livre)
  try {
    const mlManifest = findLocalSourceManifestSync(cleanSku);
    const mlMapHit = !mlManifest ? await findInMercadoLivreMap(cleanSku) : null;
    const rawMlTitle =
      mlManifest?.data?.modeloAnuncio ||
      mlManifest?.data?.tituloAnuncio ||
      mlMapHit?.title ||
      "";
    if (rawMlTitle) {
      let cleanedMl = stripSkusFromTitle(rawMlTitle)
        .replace(/bandana(?:\s+tubeneck)?(?:\s+face\s+funny)?/gi, "")
        .replace(/camisa(?:\s+de\s+motociclismo)?(?:\s+feminina|\s+masculina)?(?:\s+baby\s+look)?/gi, "")
        .replace(/\bbrk\b/gi, "")
        .replace(/com\s+prote[çc][aã]o.*$/gi, "")
        .replace(/\s{2,}/g, " ")
        .trim();
      if (cleanedMl.length >= 3) {
        return { sku: cleanSku, nome: sanitizeModelName10(cleanedMl, cleanSku) };
      }
    }
  } catch {}

  // Fallback 2: Nome comercial limpo baseado na estampa/cor sem SKU (máx 10 chars)
  const cleaned = cleanSku.replace(/^(?:ADV|CAM|BABY|T\d+|C0\d+|KIT)/i, "").replace(/BL$/i, "").trim();
  const fallbackNome = cleaned.length >= 3 ? `Mod ${cleaned}` : `Mod ${cleanSku}`;
  return { sku: cleanSku, nome: sanitizeModelName10(fallbackNome, cleanSku) };
}

/**
 * Gera os dados de um anúncio Multi-Modelo (Estrutura 1).
 *
 * @param {object} params
 * @param {string} params.parentSku - SKU Pai Mestre (ex: 'KIT_PERU_FEM' ou 'ADV256_257_341BL')
 * @param {string[]} params.modelos - Códigos dos modelos (ex: ['ADV256BL', 'ADV257BL', 'ADV341BL'])
 * @param {string[]} [params.tamanhos] - Grade de tamanhos (padrão: PP ao G2)
 * @param {number} [params.preco] - Preço sem promoção (opcional)
 * @param {string} [params.titulo] - Título personalizado (opcional, será sanitizado para não conter SKUs)
 * @param {string} [params.genero] - 'Feminino', 'Masculino' ou 'Unissex' (padrão detectado por BL)
 */
export async function generateMultiModelProduct(params) {
  const {
    parentSku,
    modelos,
    nomesModelos = null,
    tamanhos = DEFAULT_SIZES,
    preco: customPrice = null,
    titulo: customTitle = "",
    genero: customGender = null,
    skipReportUpdate = false,
  } = params;

  if (!parentSku || !parentSku.trim()) {
    throw new Error("O campo 'parentSku' (SKU Pai Mestre) é obrigatório.");
  }

  if (!modelos || !Array.isArray(modelos) || modelos.length === 0) {
    throw new Error("Informe pelo menos 1 código de modelo base.");
  }

  const cleanParentSku = parentSku.trim().toUpperCase();

  // Resolve nomes comerciais de cada modelo (que não seja o SKU)
  const modelosInfo = [];
  for (const m of modelos) {
    const info = await resolveModelCommercialName(m);
    if (nomesModelos && typeof nomesModelos === "object") {
      const customVarName = String(nomesModelos[info.sku] || nomesModelos[m] || "").trim();
      if (customVarName) {
        info.nome = customVarName.slice(0, 20);
      }
    }
    const photos = findLocalPhotos(info.sku);
    info.foto = photos[0] || "";
    info.fotos = photos;
    modelosInfo.push(info);
  }

  // Evita valores duplicados no eixo "Modelo" (exige nomes únicos na Magis5/Shopee)
  const seenNames = new Map();
  for (const info of modelosInfo) {
    const base = String(info.nome || info.sku || "Modelo").trim();
    const normKey = base.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
    const count = (seenNames.get(normKey) || 0) + 1;
    seenNames.set(normKey, count);
    if (count > 1) {
      const suffix = ` ${count}`;
      info.nome = `${base.slice(0, Math.max(1, 20 - suffix.length)).trim()}${suffix}`;
    }
  }

  const cleanModelos = modelosInfo.map(m => m.sku);
  const cleanModelosNomes = modelosInfo.map(m => m.nome);

  // Detecta o tipo de produto do lote (Bandanas/Tubenecks vs Facas/Cutelaria vs Camisas)
  const isBandana = cleanModelos.some(m => /^T\d+/i.test(m)) || cleanModelos.some(m => {
    const info = modelosInfo.find(mi => mi.sku === m);
    return info && /bandana|tubeneck|smile|grandpa|dentist|nose/i.test(info.nome);
  });
  const isFaca = !isBandana && (
    cleanModelos.some(m => /^(?:FACA|KITFACA|CUTELO|CANIVETE)/i.test(m)) ||
    cleanModelos.some(m => {
      const info = modelosInfo.find(mi => mi.sku === m);
      return info && /\b(faca|cutelo|canivete|chaira)\b/i.test(info.nome || "");
    })
  );
  const isSingleAxis = isBandana || isFaca;

  // Carrega JSONs individuais já existentes uma única vez para reaproveitar categoria, preço e cod_sankhya
  const existingModelJsonMap = new Map();
  for (const m of cleanModelos) {
    const p = join(PRODUTOS_DIR, `${m}.json`);
    if (existsSync(p)) {
      try {
        existingModelJsonMap.set(m, JSON.parse(await readFile(p, "utf-8")));
      } catch {}
    }
  }

  // Tamanhos efetivos: produtos de eixo único (bandana/faca) usam ['Único'] quando tamanhos não for especificado
  const effectiveTamanhos = isSingleAxis && (!params.tamanhos || params.tamanhos === DEFAULT_SIZES)
    ? ['Único']
    : tamanhos;

  // Detecta características gerais pelos modelos
  const isBabyLook = !isSingleAxis && cleanModelos.some(m => m.includes("BL"));
  const genero = customGender || (isSingleAxis ? "Unissex" : (isBabyLook ? "Feminino" : "Masculino"));
  const defaultFacaCategory = "Esportes e Atividades ao Ar Livre > Equipamentos Esportivos e Recreação ao Ar Livre > Acampamento e Caminhada > Facas de Acampamento e Kits de Sobrevivência";
  let categoria;
  if (isBandana) {
    categoria = "Acessórios de Moda > Bonés, Chapéus e Toucas";
  } else if (isFaca) {
    const existingKnifeCat = cleanModelos
      .map(m => existingModelJsonMap.get(m)?.categoria_sugerida)
      .find(c => c && !/roupas|camisa|blusa/i.test(c));
    categoria = existingKnifeCat || defaultFacaCategory;
  } else {
    categoria = isBabyLook
      ? "Roupas Femininas > Blusas > Camisas e Blusas"
      : "Roupas Masculinas > Blusas > Camisas";
  }

  // Resolve preços
  let precoSemPromo = customPrice || (isBandana ? 34.90 : (isFaca ? 149.90 : 139.90));
  if (!customPrice) {
    let resolvedFromJson = false;
    if (isFaca) {
      for (const m of cleanModelos) {
        const jPrice = existingModelJsonMap.get(m)?.preco;
        const val = Number(jPrice?.preco_sem_promocao ?? jPrice?.preco_atual ?? 0);
        if (val > 0) {
          precoSemPromo = val;
          resolvedFromJson = true;
          break;
        }
      }
    }
    if (!resolvedFromJson) {
      const priceContext = isBandana ? "bandana" : (isFaca ? "faca" : "camisa");
      for (const m of cleanModelos) {
        const pInfo = getProductPrices(null, m, priceContext);
        if (pInfo && pInfo.preco_sem_promocao) {
          precoSemPromo = pInfo.preco_sem_promocao;
          break;
        }
      }
    }
  }

  // Coleta fotos de todos os modelos: exatamente 2 fotos de cada modelo (1 de frente [01.jpg] e 1 de costas [02.jpg])
  const allImages = [];
  for (const modInfo of modelosInfo) {
    if (modInfo.fotos && modInfo.fotos.length > 0) {
      // 1 de frente (01.jpg ou primeira)
      const fotoFrente = modInfo.fotos[0];
      // 1 de costas (02.jpg ou segunda)
      const fotoCostas = modInfo.fotos.find(f => /02\.(jpe?g|png|webp)$/i.test(f) || /costa/i.test(f)) || modInfo.fotos[1];
      if (fotoFrente) allImages.push(fotoFrente);
      if (fotoCostas && fotoCostas !== fotoFrente) allImages.push(fotoCostas);
    }
  }

  // Carrega mapeamento de Códigos Sankhya das planilhas importadas
  const sankhyaMap = loadSankhyaCodeMap();

  // Gera as variações filhas na ordem exata combinada de Magis5
  const variacoes = [];
  const isUniqueSize = effectiveTamanhos.length === 1 && effectiveTamanhos[0] === 'Único';
  for (const modInfo of modelosInfo) {
    const modSku = modInfo.sku;
    const modNome = modInfo.nome;
    const mainPhoto = modInfo.foto || "";

    for (const tam of effectiveTamanhos) {
      const childSku = isUniqueSize ? modSku : `${modSku}${tam}`;
      const mappedCod = sankhyaMap[childSku] || sankhyaMap[childSku.toUpperCase()];
      const jsonFallbackCod = isUniqueSize ? existingModelJsonMap.get(modSku)?.cod_sankhya : null;
      const realCodSankhya = /^\d+$/.test(String(mappedCod || ""))
        ? String(mappedCod)
        : (mappedCod || (/^\d+$/.test(String(jsonFallbackCod || "")) ? String(jsonFallbackCod) : (jsonFallbackCod || childSku)));
      variacoes.push({
        sku: childSku,
        cod_sankhya: realCodSankhya,
        parent_sku: cleanParentSku,
        nome: effectiveTamanhos.length === 1 ? modNome : `${modNome} - ${tam}`,
        modelo: modSku,
        modelo_nome: modNome,
        tamanho: tam,
        preco: precoSemPromo,
        preco_sem_promocao: precoSemPromo,
        preco_com_promocao: null,
        preco_atual: precoSemPromo,
        em_promocao: false,
        desconto_percentual: 0,
        imagens: mainPhoto ? [mainPhoto] : [],
      });
    }
  }

  // Gera título persuasivo de SEO @Analista SEM SKU
  let finalTitle = customTitle;
  if (!finalTitle) {
    if (isBandana) {
      finalTitle = "Bandana Balaclava Tubeneck BRK Várias Estampas Pesca Moto com Proteção Solar UV50+";
    } else if (isFaca) {
      finalTitle = "Faca Artesanal BRK Vários Modelos Cabo Madeira e Resina Abridor Bainha de Couro Churrasco";
    } else {
      const genderLabel = isBabyLook ? "Feminina Baby Look" : "Masculina";
      finalTitle = `Camisa Camiseta Agro ${genderLabel} BRK Básica Várias Estampas Fazenda com Proteção Solar UV50+`;
    }
  }
  const coreModelKeyword = isBandana
    ? "Tubeneck UV50+"
    : (isFaca ? "Faca Artesanal Cabo Madeira e Resina" : (isBabyLook ? "Baby Look UV50+" : "Manga Longa UV50+"));
  const multiModelContext = {
    sku: cleanParentSku,
    parentSku: cleanParentSku,
    skus: [...cleanModelos, cleanParentSku],
    categoria_sugerida: categoria,
    marca: "BRK",
    modelo: coreModelKeyword,
  };
  finalTitle = sanitizeSeoTitle(finalTitle, multiModelContext).title;

  // Descrição estruturada (Regras Shopee: 0 emojis, 0 *, 0 SKU, SEM tabela de medidas de vestuário em itens não-vestuário)
  let rawDescricao = "";
  if (isBandana) {
    rawDescricao = `${finalTitle}\n\n` +
      `Bandana Tubeneck BRK de alta proteção e versatilidade. Desenvolvida para pescarias, trilhas, motociclismo, corrida e atividades ao ar livre.\n\n` +
      `Confeccionada com tecido leve e respirável com proteção solar UV50+, ajuda a proteger o rosto e o pescoço contra os raios solares, vento, poeira e insetos sem esquentar.\n\n` +
      `Multiuso: pode ser usada como bandana, máscara, balaclava, gola, touca, faixa de cabeça ou munhequeira.\n\n` +
      `Escolha a sua estampa favorita no seletor de variações acima.\n\n` +
      `Diferenciais:\n` +
      `- Proteção Solar UV50+ homologada.\n` +
      `- Tecido térmico com secagem ultra rápida e respirabilidade.\n` +
      `- Costura anatômica confortável.\n` +
      `- Estampas vivas em alta definição que não desbotam na lavagem.\n\n` +
      `Cuidados:\n` +
      `- Lavar em água fria com sabão neutro.\n` +
      `- Secar à sombra.\n` +
      `- Não passar ferro.\n\n` +
      `Nossa Estampa é protegida pela Lei de Direitos Autorais (Lei 9.610/98) e Reprodução não autorizada está sujeita às penalidades legais. Copiar é crime!`;
  } else if (isFaca) {
    rawDescricao = `${finalTitle}\n\n` +
      `Faca artesanal BRK projetada para churrasco, caça, pesca, cozinha e lida no campo, unindo excelente poder de corte, resistência e acabamento detalhado.\n\n` +
      `Conta com lâmina resistente, cabo ergonômico em madeira e resina com ótimo apoio na mão e acompanha bainha em couro para proteção da lâmina e transporte seguro no cinto.\n\n` +
      `Escolha o modelo desejado diretamente no seletor de variações acima antes de finalizar a compra.\n\n` +
      `Diferenciais:\n` +
      `- Lâmina com ótimo fio e alta durabilidade para cortes precisos.\n` +
      `- Cabo anatômico em madeira e resina com encaixe firme.\n` +
      `- Acompanha bainha em couro para guarda e transporte no cinto.\n` +
      `- Ideal para churrasco, acampamento, pescaria e uso rural.\n` +
      `- Garantia de 1 mês contra defeitos de fabricação.\n\n` +
      `Cuidados e Conservação:\n` +
      `- Lave a lâmina após o uso com sabão neutro e seque completamente em seguida.\n` +
      `- Guarde sempre limpa e seca fora de umidade para preservar o fio e a bainha.\n` +
      `- Utilize sobre tábua de madeira ou polietileno ao cortar alimentos.\n` +
      `- Mantenha fora do alcance de crianças.`;
  } else {
    rawDescricao = `${finalTitle}\n\n` +
      `Alta performance em um só produto. Confeccionadas com o tecido exclusivo XTech Pro®, proporcionam conforto, proteção solar UV50+.\n\n` +
      `Vista-se com as vibrantes Camisas Brk, que não desbotam, não precisam ser passadas, possuem costura reforçada e secagem ultra rápida.\n\n` +
      `Escolha a sua estampa favorita e o seu tamanho ideal no seletor de variações acima.\n\n` +
      `Cuidados para Conservação:\n` +
      `As Camisas Brk são uma inovação no segmento, unindo qualidade, estilo e performance em um só produto. Confeccionadas com o tecido exclusivo XTech Pro®, proporcionam conforto, proteção solar UV50+.\n` +
      `Para preservar as propriedades do tecido e a eficácia da tecnologia utilizada, atente-se aos seguintes cuidados:\n` +
      `- Lave em água fria com detergente líquido.\n` +
      `- Após a lavagem, deixe secar na sombra.\n` +
      `- Não utilize máquina de secar e nem lavagem a seco.\n` +
      `- Não passe sua camisa com ferro elétrico.\n\n` +
      `Diferenciais da Camisa Brk:\n` +
      `- Costura reforçada com tecnologia.\n` +
      `- Tecido XTech Pro® exclusivo.\n` +
      `- Proteção solar UV50+ homologada.\n` +
      `- Estampas exclusivas.\n` +
      `- Garantia de 1 ano contra defeitos de fábrica.\n` +
      `- Troca fácil.\n\n` +
      `Tabela de Medidas Total:\n\n` +
      `Masculino Tamanho PP: Tórax: 99cm - Altura: 67cm - Manga: 56cm.\n` +
      `Masculino Tamanho P: Tórax: 103cm - Altura: 69cm - Manga: 59,5cm.\n` +
      `Masculino Tamanho M: Tórax: 108cm - Altura: 71cm - Manga: 62cm.\n` +
      `Masculino Tamanho G: Tórax: 112cm - Altura: 72cm - Manga: 64cm.\n` +
      `Masculino Tamanho GG: Tórax: 118cm - Altura: 74cm - Manga: 64,5cm.\n` +
      `Masculino Tamanho G1: Tórax: 124cm - Altura: 75cm - Manga: 66cm.\n` +
      `Masculino Tamanho G2: Tórax: 130cm - Altura: 76,5cm - Manga: 66,5cm.\n\n` +
      `Feminino Tamanho Baby Look PP: Tórax: 81cm - Altura: 54cm - Manga: 61cm.\n` +
      `Feminino Tamanho Baby Look P: Tórax: 86cm - Altura: 56cm - Manga: 62cm.\n` +
      `Feminino Tamanho Baby Look M: Tórax: 94cm - Altura: 58cm - Manga: 63cm.\n` +
      `Feminino Tamanho Baby Look G: Tórax: 97cm - Altura: 60cm - Manga: 65,5cm.\n` +
      `Feminino Tamanho Baby Look GG: Tórax: 102cm - Altura: 62cm - Manga: 66,5cm.\n` +
      `Feminino Tamanho Baby Look G1: Tórax: 110cm - Altura: 65cm - Manga: 67cm.\n` +
      `Feminino Tamanho Baby Look G2: Tórax: 118cm - Altura: 66cm - Manga: 69cm.\n\n` +
      `Infantil Tamanho PP: Tórax: 59cm - Altura: 38,5cm - Manga: 35,5cm.\n` +
      `Infantil Tamanho P: Tórax: 63cm - Altura: 42cm - Manga: 38cm.\n` +
      `Infantil Tamanho M: Tórax: 70cm - Altura: 43,5cm - Manga: 39,5cm.\n` +
      `Infantil Tamanho G: Tórax: 73cm - Altura: 47,5cm - Manga: 41,5cm.\n` +
      `Infantil Tamanho GG: Tórax: 79cm - Altura: 53cm - Manga: 46cm.\n` +
      `Infantil Tamanho G1: Tórax: 88cm - Altura: 58,5cm - Manga: 49,5cm.\n` +
      `Infantil Tamanho G2: Tórax: 95cm - Altura: 61,5cm - Manga: 51,5cm.\n\n` +
      `Nossa Estampa é protegida pela Lei de Direitos Autorais (Lei 9.610/98) e Reprodução não autorizada está sujeita às penalidades legais. Copiar é crime!`;
  }

  const descricao = sanitizeDescription(rawDescricao, {
    sku: cleanParentSku,
    skus: [...cleanModelos, cleanParentSku],
    title: finalTitle,
    modelo: coreModelKeyword,
    isCamisa: !isSingleAxis,
    isBabyLook,
  });

  const altTitlesRaw = isBandana
    ? [
        "Bandana Balaclava Tubeneck BRK Estampada Pesca Motociclismo com Proteção Solar UV50+",
        "Bandana Tubeneck Térmica BRK Várias Estampas Trilha Agro Sol com Proteção Solar UV50+",
      ]
    : (isFaca
      ? [
          "Faca Artesanal Campeira BRK Vários Modelos Cabo Madeira e Resina Bainha de Couro Caça Pesca",
          "Faca Artesanal Temática BRK Cabo Madeira e Resina Abridor Bainha de Couro Churrasco Presente",
        ]
      : [
          `Camisa Agro ${genero === "Feminino" ? "Feminina Baby Look" : "Masculina"} BRK Várias Estampas Fazenda Pesca com Proteção Solar UV50+`,
          `Camisa Camiseta de Pesca ${genero === "Feminino" ? "Feminina Baby Look" : "Masculina"} BRK Várias Estampas Agro com Proteção Solar UV50+`,
        ]);

  const atributos = isBandana
    ? {
        modelo: coreModelKeyword,
        genero,
        pais_de_origem: "Brasil",
        material: "Poliéster com Proteção UV50+",
        estilo_de_chapeu: "Bandana",
        condicao: "Novo",
        quantidade_da_embalagem: 1,
        quantidade_por_pacote: 1,
        produto_personalizado: "Não",
      }
    : (isFaca
      ? {
          pais_de_origem: "Brasil",
          peso_do_produto: "350g",
          duracao_da_garantia: "1 Mês",
          material: "Aço Inoxidável, Madeira e Resina",
          condicao: "Novo",
          comprimento: "26 cm",
          dimensoes_do_produto: "4 x 5 x 26 cm",
          quantidade_da_embalagem: 1,
          tamanho_do_pacote: "5 x 10 x 32 cm",
          quantidade_por_pacote: 1,
          produto_personalizado: "Não",
        }
      : {
          modelo: coreModelKeyword,
          genero,
          pais_de_origem: "Brasil",
          material: "Poliéster",
          manga_comprida: "Manga Longa",
          estilo: "Esportivo / Country / Pesca",
          protecao_uv: "UV50+",
          quantidade_da_embalagem: 1,
          quantidade_por_pacote: 1,
          blusa_cropped: "Não",
          plus_size: "Não",
          condicao: "Novo",
          produto_personalizado: "Não",
        });

  const productData = {
    sku: cleanParentSku,          // VAI NO CAMPO "Dados gerais > SKU" da Magis5
    parent_sku: cleanParentSku,
    cod_sankhya: cleanParentSku,
    is_multi_model: true,
    modelos_inclusos: cleanModelos,
    modelos_info: modelosInfo,
    atributos_magis5: isSingleAxis ? [
      {
        nome: "Modelo",
        valores: cleanModelosNomes,
      }
    ] : [
      {
        nome: "Modelo",
        valores: cleanModelosNomes,
      },
      {
        nome: "Tamanho",
        valores: effectiveTamanhos,
      },
    ],
    total_variacoes: variacoes.length,
    titulo_shopee: finalTitle,
    titulos_alternativos: altTitlesRaw.map((t) => sanitizeSeoTitle(t, multiModelContext).title),
    marca: "BRK",
    modelo: coreModelKeyword,
    categoria_sugerida: categoria,
    preco: {
      preco_sem_promocao: precoSemPromo,
      preco_com_promocao: null,
      preco_atual: precoSemPromo,
      em_promocao: false,
      desconto_percentual: 0,
    },
    descricao,
    atributos,
    variacoes,
    imagens: allImages,
    medidas: {
      altura_cm: 3,
      largura_cm: 20,
      comprimento_cm: 30,
      peso_kg: 0.25,
    },
    seo_score: 95,
    seo_titulo_auditoria: (() => {
      const aud = auditSeoTitle(finalTitle, multiModelContext);
      return {
        perfil: aud.profile,
        caracteres: aud.length,
        faixa_ideal: `${aud.limits.minIdeal}-${aud.limits.maxIdeal}`,
        teto_maximo: aud.limits.maxHard,
        aprovado: aud.passed,
        erros: aud.errors,
        avisos: aud.warnings,
        referencia: aud.reference,
      };
    })(),
    data_criacao: new Date().toISOString(),
  };

  // Salva no diretório de produtos
  const filePath = resolve(PRODUTOS_DIR, `${cleanParentSku}.json`);
  await writeFile(filePath, JSON.stringify(productData, null, 2), "utf-8");
  console.log(`\n✅ Produto Estrutura 1 criado com sucesso: ${filePath}`);
  console.log(`   SKU Pai: ${cleanParentSku}`);
  console.log(`   Modelos: ${cleanModelos.join(", ")}`);
  console.log(`   Total de Variações: ${variacoes.length} (${cleanModelos.length} modelos x ${effectiveTamanhos.length} tamanhos)`);

  // Atualiza relatório HTML em background (não bloqueia a resposta da API)
  if (!skipReportUpdate) {
    import("./report.mjs")
      .then(({ generateReport }) => generateReport(PRODUTOS_DIR, DOWNLOADS_DIR))
      .then(() => console.log("✅ Relatório HTML atualizado com o produto Estrutura 1."))
      .catch((err) => console.error("Erro ao atualizar relatório:", err));
  }

  return productData;
}

