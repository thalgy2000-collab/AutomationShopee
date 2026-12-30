/**
 * Agente 2 — Enriquecedor IA de Produtos BRK Fishing
 *
 * Lê os SKUs processados pelo Agente 1 (status "scraped"), envia as imagens
 * para o Gemini (visão multimodal) e gera JSONs estruturados com título SEO,
 * marca, modelo, descrição, atributos e variações para cadastro na Shopee.
 *
 * Uso:
 *   node enricher.mjs                          # processa todos os scraped
 *   node enricher.mjs --limit 3                # processa apenas 3
 *   node enricher.mjs --model gemini-3.7-flash  # usa modelo específico
 *   node enricher.mjs --input ../agent1-scraper/lote_d1fae5.csv
 */

import { readFile, writeFile, mkdir, readdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, resolve, basename, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "csv-parse/sync";
import { stringify } from "csv-stringify/sync";
import { parseFlexibleCsv } from "./csv_utils.mjs";
import sharp from "sharp";
import dotenv from "dotenv";
import { GoogleGenerativeAI } from "@google/generative-ai";
import { getUserPrompt, getCompactGroqPrompts } from "./prompt.mjs";
import { getPromptBundleForContext } from "./prompt_loader.mjs";
import { validateAndNormalize, parseGeminiResponse } from "./schemas.mjs";
import {
  groupRecordsByParent,
  extractParentSku,
  extractVariationSuffix,
  extractBaseTitle,
} from "./grouping.mjs";
import { fetchAndCacheShopifyPrices, getProductPrices, fetchSingleProductPrice } from "./shopify_prices.mjs";
import { fetchProductFromAnyStore, downloadProductImages } from "./shopify_fetcher.mjs";
import {
  findLocalSourceManifestSync,
  getOrFetchMercadoLivreMetadata,
  enrichSkuIdentifiersFromLocalCsvs,
} from "../agent1-scraper/mercadolivre.mjs";
import { resolveCorrectShopeeCategory } from "../agent4-diagnostician/rules.mjs";
import { sanitizeSankhyaCode } from "../agent1-scraper/colorFilter.mjs";
import { setupLockAutoRelease } from "./lock_manager.mjs";
import {
  isModelBlocked,
  blockModelUntilNextDay,
  resetAllQuotas,
  getQuotaData,
  formatResetTime,
} from "./quota_manager.mjs";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));

// Carrega variáveis de ambiente (prioriza agent2-enricher/.env e depois raiz)
dotenv.config({ path: resolve(SCRIPT_DIR, ".env") });
dotenv.config();

// ─────────────────────────────────────────────────────────────────────────────
// Configuração
// ─────────────────────────────────────────────────────────────────────────────

const DOWNLOADS_DIR = resolve(SCRIPT_DIR, "../agent1-scraper/downloads");
const PRODUTOS_DIR = resolve(SCRIPT_DIR, "./produtos");
const MAX_IMAGES_PER_REQUEST = 4; // Imagens enviadas ao Gemini por produto
const IMAGE_RESIZE_PX = 512; // Redimensiona para economia de tokens
const REQUEST_DELAY_MS = 1500; // Delay entre requests (respeita rate limits)
const MAX_RETRIES = 2; // Retries por SKU antes de desistir

// Cadeia de fallback de modelos Gemini (prioriza modelos estáveis e testados)
const MODEL_CHAIN = [
  "gemini-flash-lite-latest",
  "gemini-3.5-flash-lite",
  "gemini-3.5-flash",
  "gemini-flash-latest",
];

// Cache em memória de modelos Gemini com cota diária esgotada
const exhaustedGeminiModels = new Set();

// ─────────────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────────────

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function log(msg) {
  const now = new Date().toLocaleTimeString("pt-BR", { hour12: false });
  console.log(`[${now}] ${msg}`);
}

function logError(msg) {
  const now = new Date().toLocaleTimeString("pt-BR", { hour12: false });
  console.error(`[${now}] ❌ ${msg}`);
}

function logSuccess(msg) {
  const now = new Date().toLocaleTimeString("pt-BR", { hour12: false });
  console.log(`[${now}] ✅ ${msg}`);
}

/**
 * Solicita preço ao usuário através do endpoint local do painel (Decisão D1).
 * Não bloqueia o lote: registra a solicitação no painel e retorna null imediatamente
 * para que o SKU fique como "aguardando preço" e o robô continue o lote sem pausa.
 */
async function promptUserForPrice(sku, title = "") {
  const serverPort = process.env.PORT || 3000;
  const baseUrl = `http://localhost:${serverPort}`;
  const headers = { "Content-Type": "application/json" };
  if (process.env.PANEL_TOKEN) headers["x-panel-token"] = process.env.PANEL_TOKEN;

  log(`💬 [D1] Registrando solicitação de preço regular para SKU ${sku} no painel...`);

  try {
    // 1. Checa se o usuário já havia respondido previamente via painel
    const statusRes = await fetch(`${baseUrl}/api/price-requests/status/${encodeURIComponent(sku)}`, {
      headers,
      signal: AbortSignal.timeout(2000),
    }).catch(() => null);

    if (statusRes && statusRes.ok) {
      const data = await statusRes.json().catch(() => null);
      if (data?.request?.responded && data.request.price > 0) {
        logSuccess(`Preço já registrado via painel para ${sku}: R$ ${data.request.price.toFixed(2)}`);
        return {
          preco_sem_promocao: data.request.price,
          preco_com_promocao: null,
          preco_atual: data.request.price,
          em_promocao: false,
          desconto_percentual: 0,
          manual: true,
        };
      }
    }

    // 2. Abre solicitação pendente no painel sem bloquear o lote
    await fetch(`${baseUrl}/api/price-requests/create`, {
      method: "POST",
      headers,
      body: JSON.stringify({ sku, title }),
      signal: AbortSignal.timeout(3000),
    }).catch(() => null);
  } catch (err) {
    log(`⚠️ Não foi possível comunicar com o endpoint do painel: ${err.message}`);
  }

  log(`⏩ [D1] SKU ${sku} registrado no painel como pendente de preço. Lote prossegue sem travar.`);
  return null;
}

/**
 * Parse de argumentos CLI.
 * Suporta: --input <caminho> [--limit <num>] [--model <nome>] [--sku <sku>] [--force]
 */
function parseArgs() {
  const args = process.argv.slice(2);
  let inputFile = null;
  let limit = null;
  let model = null;
  let targetSku = null;
  let force = false;
  let skipReport = false;
  let startLine = null;
  let offset = null;
  let batchSize = null;
  let batchPause = 5; // 5 segundos entre lotes por padrão

  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--input" && args[i + 1]) {
      inputFile = args[i + 1];
      i++;
    } else if (args[i] === "--limit" && args[i + 1]) {
      limit = parseInt(args[i + 1], 10);
      i++;
    } else if (args[i] === "--model" && args[i + 1]) {
      model = args[i + 1];
      i++;
    } else if (args[i] === "--sku" && args[i + 1]) {
      targetSku = args[i + 1].trim();
      i++;
    } else if (args[i] === "--start-line" && args[i + 1]) {
      startLine = parseInt(args[i + 1], 10);
      i++;
    } else if (args[i] === "--offset" && args[i + 1]) {
      offset = parseInt(args[i + 1], 10);
      i++;
    } else if (args[i] === "--batch" && args[i + 1]) {
      batchSize = parseInt(args[i + 1], 10);
      i++;
    } else if (args[i] === "--batch-pause" && args[i + 1]) {
      batchPause = parseInt(args[i + 1], 10);
      i++;
    } else if (args[i] === "--groq" || args[i] === "--llama") {
      model = "groq";
    } else if (args[i] === "--reset-quota" || args[i] === "--reset-quotas") {
      resetAllQuotas();
      log("🔄 Limites de quota diária resetados com sucesso.");
    } else if (args[i] === "--force") {
      force = true;
    } else if (args[i] === "--skip-report") {
      skipReport = true;
    }
  }

  // Fallback inteligente para o CSV do Agente 1
  if (!inputFile) {
    const candidates = [
      resolve(SCRIPT_DIR, "../agent1-scraper/lote_d1fae5.csv"),
      resolve(SCRIPT_DIR, "../agent1-scraper/lote_teste.csv"),
      resolve(SCRIPT_DIR, "../agent1-scraper/sample_input.csv"),
    ];
    for (const candidate of candidates) {
      if (existsSync(candidate)) {
        inputFile = candidate;
        break;
      }
    }
  } else if (!existsSync(inputFile)) {
    const candidates = [
      resolve(SCRIPT_DIR, inputFile),
      resolve(SCRIPT_DIR, "..", inputFile),
      resolve(process.cwd(), inputFile),
    ];
    for (const c of candidates) {
      if (existsSync(c)) {
        inputFile = c;
        break;
      }
    }
  }

  let preferredModel = model || process.env.GEMINI_MODEL || MODEL_CHAIN[0];
  const qCheck = isModelBlocked(preferredModel);
  if (qCheck.blocked) {
    const fallback = MODEL_CHAIN.find((m) => !isModelBlocked(m).blocked) || "groq";
    log(`⚠️ O modelo solicitado '${preferredModel}' atingiu o limite de cota diária até ${formatResetTime(qCheck.resetAt)}.`);
    log(`🔄 Redirecionando automaticamente para '${fallback}' para não desperdiçar requisições.`);
    preferredModel = fallback;
  }

  return {
    inputFile: inputFile ? resolve(inputFile) : null,
    limit,
    targetSku,
    force,
    skipReport,
    startLine,
    offset,
    batchSize,
    batchPause,
    preferredModel,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// CSV I/O
// ─────────────────────────────────────────────────────────────────────────────

async function readCsv(filePath) {
  const content = await readFile(filePath, "utf-8");
  return parseFlexibleCsv(content);
}

async function writeCsv(filePath, records) {
  if (!Array.isArray(records) || records.length === 0) return;
  const colSet = new Set();
  for (const rec of records) {
    if (rec && typeof rec === "object") {
      for (const k of Object.keys(rec)) colSet.add(k);
    }
  }
  let delimiter = ",";
  if (existsSync(filePath)) {
    try {
      const firstLine = (await readFile(filePath, "utf-8")).split(/\r?\n/)[0] || "";
      if (firstLine.includes(";") && !firstLine.includes(",")) delimiter = ";";
    } catch (delimErr) {
      delimiter = ",";
    }
  }
  const output = stringify(records, {
    header: true,
    delimiter,
    columns: Array.from(colSet),
  });
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await writeFile(filePath, output, "utf-8");
      return;
    } catch (e) {
      if (attempt === 2) throw e;
      await sleep(250);
    }
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Preparação de Imagens
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Busca caminhos completos de imagens JPG para um SKU ou variação.
 * Prioriza a estrutura hierárquica downloads/{parentSku}/{variationSuffix},
 * com fallback para downloads/{sku}.
 */
async function getVariationImages(sku, parentSku = null, variationName = null) {
  const pSku = parentSku || extractParentSku(sku);
  const suffix = variationName || extractVariationSuffix(sku);

  // Lista diretórios raiz para busca: DOWNLOADS_DIR e suas subpastas (coleções como SaoBento)
  const searchRoots = [DOWNLOADS_DIR];
  try {
    const entries = await readdir(DOWNLOADS_DIR, { withFileTypes: true });
    for (const entry of entries) {
      if (
        entry.isDirectory() &&
        entry.name !== "originals" &&
        entry.name !== "1x1" &&
        entry.name !== "3x4" &&
        !entry.name.startsWith(".")
      ) {
        searchRoots.push(join(DOWNLOADS_DIR, entry.name));
      }
    }
  } catch {}

  for (const root of searchRoots) {
    let targetDir = null;

    // 1. Hierarquia organizada: root/{parentSku}/{variationSuffix}
    if (suffix && pSku) {
      const hierarchicalDir = join(root, pSku, suffix);
      if (existsSync(hierarchicalDir)) {
        targetDir = hierarchicalDir;
      }
    }

    // 1b. Hierarquia com subpastas divididas por underscore (ex: SANDALIASTARFEM_ROSA_35 -> root/SANDALIASTARFEM/ROSA/35)
    if (!targetDir && sku && sku.includes("_")) {
      const parts = sku.split("_");
      const nestedDir = join(root, ...parts);
      if (existsSync(nestedDir)) {
        targetDir = nestedDir;
      }
    }

    // 1c. Hierarquia se parentSku tiver underscore: root/{...parts(pSku)}/{suffix}
    if (!targetDir && pSku && pSku.includes("_") && suffix) {
      const parts = pSku.split("_");
      const nestedDir = join(root, ...parts, suffix);
      if (existsSync(nestedDir)) {
        targetDir = nestedDir;
      }
    }

    // 2. Pasta direta: root/{sku}
    if (!targetDir) {
      const directDir = join(root, sku);
      if (existsSync(directDir)) {
        targetDir = directDir;
      }
    }

    // 3. Pasta do pai direto (se produto simples): root/{pSku}
    if (!targetDir && pSku) {
      const parentDir = join(root, pSku);
      if (existsSync(parentDir)) {
        targetDir = parentDir;
      }
    }

    // 3b. Pasta do pai se tiver underscore: root/{parts[0]}
    if (!targetDir && pSku && pSku.includes("_")) {
      const parts = pSku.split("_");
      const parentDir = join(root, ...parts);
      if (existsSync(parentDir)) {
        targetDir = parentDir;
      }
    }

    if (targetDir) {
      try {
        const hasLeonardo =
          existsSync(join(targetDir, ".leonardo_manifest.json")) ||
          existsSync(join(targetDir, "1x1", ".leonardo_manifest.json"));

        // Coleta fotos ambientadas IA aprovadas pelo operador em ai_model/approved/ (na variação ou na pasta do SKU pai)
        const approvedAiFiles = [];
        for (const candBase of [targetDir, pSku ? join(root, pSku) : null].filter(Boolean)) {
          const dirApproved = join(candBase, "ai_model", "approved");
          if (existsSync(dirApproved)) {
            try {
              const afs = (await readdir(dirApproved))
                .filter((f) => /\.(jpe?g|png|webp)$/i.test(f))
                .sort()
                .map((f) => join(dirApproved, f));
              for (const af of afs) {
                if (!approvedAiFiles.includes(af)) approvedAiFiles.push(af);
              }
            } catch {}
          }
        }

        // 1. Prioriza a raiz da pasta do SKU (01.jpg, 02.jpg... no padrão oficial 900x1200 3:4 #FFFFFF)
        const files = (await readdir(targetDir))
          .filter((f) => f.toLowerCase().endsWith(".jpg") || f.toLowerCase().endsWith(".png") || f.toLowerCase().endsWith(".webp"))
          .sort()
          .map((f) => join(targetDir, f));
        if (files.length > 0) {
          if (hasLeonardo || approvedAiFiles.length > 0) {
            console.log(`   🎨 [Mago ← Estúdio] Lendo ${files.length} foto(s) 900x1200 (3:4 #FFFFFF)${approvedAiFiles.length > 0 ? ` + ${approvedAiFiles.length} foto(s) IA aprovada(s)` : ''} (${sku})`);
          }
          return [...approvedAiFiles, ...files];
        }

        // 2. Fallback: subpasta 3x4 se existir
        const dir3x4 = join(targetDir, "3x4");
        if (existsSync(dir3x4)) {
          const files3x4 = (await readdir(dir3x4))
            .filter((f) => f.toLowerCase().endsWith(".jpg") || f.toLowerCase().endsWith(".png") || f.toLowerCase().endsWith(".webp"))
            .sort()
            .map((f) => join(dir3x4, f));
          if (files3x4.length > 0) return [...approvedAiFiles, ...files3x4];
        }

        // 3. Fallback: subpasta 1x1 se existir
        const dir1x1 = join(targetDir, "1x1");
        if (existsSync(dir1x1)) {
          const files1x1 = (await readdir(dir1x1))
            .filter((f) => f.toLowerCase().endsWith(".jpg") || f.toLowerCase().endsWith(".png") || f.toLowerCase().endsWith(".webp"))
            .sort()
            .map((f) => join(dir1x1, f));
          if (files1x1.length > 0) {
            return [...approvedAiFiles, ...files1x1];
          }
        }

        // 4. Fallback seguro: pasta originals/ caso os arquivos principais não estejam na raiz
        const dirOriginals = join(targetDir, "originals");
        if (existsSync(dirOriginals)) {
          const filesOrig = (await readdir(dirOriginals))
            .filter((f) => f.toLowerCase().endsWith(".jpg") || f.toLowerCase().endsWith(".png") || f.toLowerCase().endsWith(".webp"))
            .sort()
            .map((f) => join(dirOriginals, f));
          if (filesOrig.length > 0) return filesOrig;
        }
      } catch {}
    }
  }

  return [];
}

/**
 * Prepara imagens para envio ao Gemini para um grupo de produtos (Pai + Variações).
 * Seleciona amostras representativas (1 foto de capa por variação até o limite de 4).
 *
 * @param {object} group - Grupo gerado por groupRecordsByParent
 * @returns {Promise<Array<{ inlineData: { data: string, mimeType: string } }>>}
 */
async function prepareImagesForGroup(group) {
  // 1. Carrega todas as imagens de cada variação
  for (const item of group.items) {
    item.imagens = await getVariationImages(item.sku, group.parentSku, item.variationName);
  }

  // Se alguma variação do mesmo produto pai ficou sem fotos, herda das outras variações do grupo
  const groupSampleImgs = group.items.find((it) => it.imagens && it.imagens.length > 0)?.imagens || [];
  for (const item of group.items) {
    if (!item.imagens || item.imagens.length === 0) {
      item.imagens = [...groupSampleImgs];
    }
  }

  // Se existe pasta direta com o parentSku
  const directParentImgs = await getVariationImages(group.parentSku);

  // 2. Coleta imagens candidatas para enviar à IA
  const candidates = [];

  if (directParentImgs.length > 0) {
    candidates.push(...directParentImgs);
  } else {
    // Pega a capa (1ª foto) de cada variação
    for (const item of group.items) {
      if (item.imagens.length > 0 && !candidates.includes(item.imagens[0])) {
        candidates.push(item.imagens[0]);
      }
      if (candidates.length >= MAX_IMAGES_PER_REQUEST) break;
    }
    // Se sobrar vaga, completa com fotos subsequentes
    if (candidates.length < MAX_IMAGES_PER_REQUEST) {
      for (const item of group.items) {
        for (let idx = 1; idx < item.imagens.length; idx++) {
          if (!candidates.includes(item.imagens[idx])) {
            candidates.push(item.imagens[idx]);
          }
          if (candidates.length >= MAX_IMAGES_PER_REQUEST) break;
        }
        if (candidates.length >= MAX_IMAGES_PER_REQUEST) break;
      }
    }
  }

  if (candidates.length === 0) return [];

  const selected = selectBestImages(candidates, MAX_IMAGES_PER_REQUEST);
  const images = [];

  for (const filePath of selected) {
    try {
      const resized = await sharp(filePath)
        .resize(IMAGE_RESIZE_PX, IMAGE_RESIZE_PX, {
          fit: "inside",
          withoutEnlargement: true,
        })
        .jpeg({ quality: 80 })
        .toBuffer();

      images.push({
        inlineData: {
          data: resized.toString("base64"),
          mimeType: "image/jpeg",
        },
      });
    } catch (err) {
      logError(`Erro ao processar imagem ${filePath}: ${err.message}`);
    }
  }

  return images;
}

/**
 * Seleciona as melhores imagens de uma lista.
 * Sempre inclui a primeira (capa) e distribui as demais uniformemente.
 */
function selectBestImages(files, maxCount) {
  if (files.length <= maxCount) return files;

  const selected = [files[0]]; // Sempre inclui a capa

  // Distribui as restantes uniformemente
  const step = (files.length - 1) / (maxCount - 1);
  for (let i = 1; i < maxCount; i++) {
    const idx = Math.round(i * step);
    if (idx < files.length && !selected.includes(files[idx])) {
      selected.push(files[idx]);
    }
  }

  return selected;
}

// ─────────────────────────────────────────────────────────────────────────────
// Gemini API — Enriquecimento com Fallback
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Cria o client Gemini.
 */
function createGeminiClient() {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    if (process.env.NVIDIA_API_KEY || process.env.GROQ_API_KEY || process.env.LLAMA_API_KEY) {
      log("ℹ️ GEMINI_API_KEY vazia — utilizando NVIDIA Build / Groq como provedor de IA.");
      return null;
    }
    logError("Nenhuma chave de IA (NVIDIA_API_KEY, GEMINI_API_KEY ou GROQ_API_KEY) encontrada no .env!");
    process.exit(1);
  }
  return new GoogleGenerativeAI(apiKey);
}

/**
 * Enriquece um produto usando o Gemini / NVIDIA Build / Groq com fallback.
 *
 * @param {GoogleGenerativeAI|null} genAI - Client Gemini (ou null quando usando NVIDIA/Groq)
 * @param {string} sku - SKU do produto ou Código Pai
 * @param {string} tituloBruto - Título original base
 * @param {Array} images - Imagens preparadas (base64)
 * @param {string} preferredModel - Modelo preferido
 * @param {Array<string>} variacoesList - Lista com nomes dos sufixos de variações
 * @returns {{ success: boolean, data: object|null, model: string, errors: string[] }}
 */
async function enrichProduct(genAI, sku, tituloBruto, images, preferredModel, variacoesList = [], referenceContext = null) {
  if (preferredModel === "groq" || preferredModel === "llama") {
    return await enrichProductWithGroq(sku, tituloBruto, images, variacoesList, referenceContext);
  }

  if (String(process.env.NVIDIA_API_KEY || "").trim()) {
    const nvRes = await enrichProductWithNvidia(sku, tituloBruto, images, variacoesList, referenceContext);
    if (nvRes.success) {
      return nvRes;
    }
    const groqKey = process.env.GROQ_API_KEY || process.env.LLAMA_API_KEY;
    if (groqKey) {
      log(`  🦙 NVIDIA indisponível/falhou (${(nvRes.errors || []).join("; ") || "erro"}). Migrando automaticamente para Groq...`);
      const groqRes = await enrichProductWithGroq(sku, tituloBruto, images, variacoesList, referenceContext);
      if (groqRes && groqRes.success) {
        return groqRes;
      }
      if (!genAI) {
        return {
          success: false,
          data: null,
          model: groqRes?.model || nvRes.model,
          errors: [...(nvRes.errors || []), ...(groqRes?.errors || [])],
        };
      }
    } else if (!genAI) {
      return nvRes;
    }
  }

  if (!genAI) {
    const groqKey = process.env.GROQ_API_KEY || process.env.LLAMA_API_KEY;
    if (groqKey) {
      return await enrichProductWithGroq(sku, tituloBruto, images, variacoesList, referenceContext);
    }
    return {
      success: false,
      data: null,
      model: null,
      errors: ["Nenhum provedor de IA disponível (GEMINI_API_KEY vazia e fallback falhou)."],
    };
  }

  // Monta a cadeia de modelos começando pelo preferido
  const preferredIdx = MODEL_CHAIN.indexOf(preferredModel);
  const chain =
    preferredIdx >= 0
      ? MODEL_CHAIN.slice(preferredIdx)
      : [preferredModel, ...MODEL_CHAIN];

  const promptContext = {
    sku,
    titulo_bruto: tituloBruto,
    title: referenceContext?.title || "",
    modelo: referenceContext?.model || "",
  };
  const promptBundle = getPromptBundleForContext(promptContext);
  const systemPrompt = promptBundle.system;
  const userPrompt = getUserPrompt(sku, tituloBruto, images.length, variacoesList, referenceContext);

  // Monta as partes do request: imagens + texto
  const parts = [...images, { text: userPrompt }];

  for (const modelName of chain) {
    const quotaCheck = isModelBlocked(modelName);
    if (quotaCheck.blocked) {
      log(`  ⏭️ Modelo ${modelName} ignorado (limite de cota diária atingido até ${formatResetTime(quotaCheck.resetAt)}).`);
      continue;
    }
    if (exhaustedGeminiModels.has(modelName)) {
      continue;
    }

    for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
      try {
        log(`  Tentando ${modelName} (tentativa ${attempt + 1})...`);

        const model = genAI.getGenerativeModel({
          model: modelName,
          systemInstruction: systemPrompt,
        });

        const timeoutPromise = new Promise((_, reject) =>
          setTimeout(() => reject(new Error(`Timeout de 35s excedido na chamada Gemini (${modelName})`)), 35000)
        );

        const result = await Promise.race([
          model.generateContent({ contents: [{ role: "user", parts }] }),
          timeoutPromise,
        ]);

        const response = result.response;
        const text = response.text();

        if (!text) {
          throw new Error("Resposta vazia do Gemini");
        }

        // Parseia o JSON da resposta
        const parsed = parseGeminiResponse(text);
        if (!parsed) {
          throw new Error("Não foi possível parsear JSON da resposta");
        }

        // Valida e normaliza com regras @Analista
        const validation = validateAndNormalize(parsed, sku, null, { tituloBruto });

        if (validation.valid) {
          validation.data.ia_provedor = "Google Gemini";
          validation.data.ia_etiqueta = "✨ Gerado com Gemini";
          validation.data.ia_modelo = modelName;
          validation.data.ia_data = new Date().toISOString();
          validation.data.ia_prompt_id = promptBundle.promptId;
          validation.data.ia_prompt_version = promptBundle.promptVersion;
          validation.data.ia_prompt_hash = promptBundle.promptHash;
          validation.data.ia_prompt_family = promptBundle.family;

          const isIsca = /isca/i.test(validation.data.categoria_sugerida || "");
          const attrs = validation.data.atributos || {};
          if (isIsca && (!attrs.comprimento || !attrs.peso_do_produto || attrs.peso_do_produto === "10g")) {
            try {
              const { searchLureSpecsWeb } = await import("./web_specs_search.mjs");
              const webSpecs = await searchLureSpecsWeb(
                validation.data.marca,
                validation.data.modelo || validation.data.titulo_shopee
              );
              if (webSpecs) {
                if (webSpecs.comprimento) attrs.comprimento = webSpecs.comprimento;
                if (webSpecs.peso) attrs.peso_do_produto = webSpecs.peso;
                if (webSpecs.material && !attrs.material) attrs.material = webSpecs.material;
                if (webSpecs.acao && !attrs.tipo_isca) attrs.tipo_isca = webSpecs.acao;
                log(`  🔍 Especificações validadas via pesquisa web: ${attrs.comprimento || ""} | ${attrs.peso_do_produto || ""}`);
              }
            } catch {}
          }

          return {
            success: true,
            data: validation.data,
            model: modelName,
            errors: validation.errors,
          };
        } else {
          logError(`  Validação falhou: ${validation.errors.join(", ")}`);
          // Não faz retry de validação, tenta próximo modelo
          break;
        }
      } catch (err) {
        const isAuthError = err.status === 401 || err.message?.includes("401") || err.message?.includes("ACCESS_TOKEN_TYPE_UNSUPPORTED") || err.message?.includes("API_KEY_INVALID");
        if (isAuthError) {
          // Usa log() (stdout) em vez de logError() (stderr) para não causar exit code 1 no PowerShell
          // quando o fallback Groq está disponível e vai funcionar normalmente
          const groqAvailable = process.env.GROQ_API_KEY || process.env.LLAMA_API_KEY;
          const logFn = groqAvailable ? log : logError;
          logFn(`  ⚠️ [401] Chave Gemini inválida ou expirada. ${groqAvailable ? 'Migrando para Groq automaticamente...' : 'Sem fallback disponível.'}`);
          if (process.env.GEMINI_API_KEY?.startsWith("AQ.") && !groqAvailable) {
            logError(`  💡 O valor configurado começa com 'AQ.', o que indica ser um token OAuth temporário, e NÃO uma chave de API do Google AI Studio (que começa com 'AIzaSy...').`);
            logError(`  👉 Obtenha sua chave oficial gratuita em: https://aistudio.google.com/app/apikey`);
          }
          // Marca todos os modelos Gemini como indisponíveis para evitar retries inúteis e migrar logo para Groq
          for (const m of chain) exhaustedGeminiModels.add(m);
          break;
        }

        const isRateLimit = err.status === 429 || err.message?.includes("429") || err.message?.includes("RESOURCE_EXHAUSTED");
        const isUnavailable = err.status === 503 || err.message?.includes("503") || err.message?.includes("experiencing high demand");
        const isModelNotFound = err.status === 404 || err.message?.includes("not found") || err.message?.includes("no longer available");

        if (isModelNotFound) {
          log(`  Modelo ${modelName} não disponível (404), pulando para próximo modelo...`);
          exhaustedGeminiModels.add(modelName);
          break; // Pula para o próximo modelo
        }

        if (isUnavailable) {
          if (attempt < MAX_RETRIES) {
            const waitMs = (attempt + 1) * 3000;
            log(`  ⚠️ Demanda temporária em ${modelName} (503). Aguardando ${waitMs / 1000}s para retentar...`);
            await sleep(waitMs);
            continue;
          }
          log(`  ⚠️ Modelo ${modelName} com alta demanda após tentativas. Alternando para o próximo modelo...`);
          break;
        }

        if (isRateLimit) {
          const retryMatch = err.message?.match(/retry in ([\d\.]+)s/i);
          if (retryMatch) {
            const waitSec = Math.ceil(parseFloat(retryMatch[1])) + 2;
            if (waitSec > 15 || attempt >= 1) {
              log(`  ⏳ Rate limit em ${modelName} (${waitSec}s). Alternando imediatamente para o próximo modelo da esteira...`);
              break;
            }
            log(`  ⏳ Rate limit temporário por minuto em ${modelName}. Aguardando ${waitSec}s para retentar...`);
            await sleep(waitSec * 1000);
            continue;
          }

          const isDailyQuota =
            err.message?.includes("PerDay") ||
            err.message?.includes("per_day") ||
            (err.message?.includes("Quota exceeded") && !err.message?.includes("retry in"));

          if (isDailyQuota && attempt >= MAX_RETRIES) {
            const { resetAt } = blockModelUntilNextDay(modelName, err.message);
            log(`  🚫 Limite diário de cota atingido no modelo ${modelName}!`);
            log(`  ⏳ Modelo bloqueado até o próximo dia (${formatResetTime(resetAt)}). Pulando para o próximo modelo...`);
            exhaustedGeminiModels.add(modelName);
            break;
          }
          if (attempt < MAX_RETRIES) {
            const waitMs = (attempt + 1) * 3000;
            log(`  Rate limit em ${modelName}. Aguardando ${waitMs / 1000}s...`);
            await sleep(waitMs);
            continue; // Retry no mesmo modelo
          }
          log(`  Esgotou retries em ${modelName}, tentando próximo modelo...`);
          break; // Próximo modelo
        }

        // Erro genérico
        logError(`  Erro em ${modelName}: ${err.message}`);
        if (attempt < MAX_RETRIES) {
          await sleep(2000);
          continue;
        }
        break;
      }
    }
  }

  // Fallback automático para Groq / LLaMA se configurada a chave
  const groqKey = process.env.GROQ_API_KEY || process.env.LLAMA_API_KEY;
  if (groqKey) {
    log(`  🦙 Modelos Gemini esgotados/indisponíveis. Migrando automaticamente para Groq / LLaMA...`);
    const groqRes = await enrichProductWithGroq(sku, tituloBruto, images, variacoesList, referenceContext);
    if (groqRes && groqRes.success) {
      return groqRes;
    }
  }

  return {
    success: false,
    data: null,
    model: null,
    errors: ["Todos os modelos falharam para este SKU"],
  };
}

/**
 * Enriquece o produto usando a API da NVIDIA Build (modelos Nemotron / VLM compatíveis OpenAI)
 */
async function enrichProductWithNvidia(sku, tituloBruto, images, variacoesList = [], referenceContext = null) {
  const nvidiaKey = String(process.env.NVIDIA_API_KEY || "").trim();
  if (!nvidiaKey) {
    return { success: false, data: null, model: null, errors: ["NVIDIA_API_KEY não configurada"] };
  }

  const modelName = process.env.NVIDIA_MODEL || "nvidia/nemotron-3.5-super-vl-120b-a12b";
  log(`  🟢 Processando via NVIDIA Build (${modelName})...`);

  const promptContext = {
    sku,
    titulo_bruto: tituloBruto,
    title: referenceContext?.title || "",
    modelo: referenceContext?.model || "",
  };
  const promptBundle = getPromptBundleForContext(promptContext);
  const systemPrompt = promptBundle.system + "\n\nIMPORTANTE: Retorne APENAS JSON puro válido, sem blocos markdown.";
  const userPrompt = getUserPrompt(sku, tituloBruto, images.length, variacoesList, referenceContext);

  const contentParts = [{ type: "text", text: userPrompt }];
  for (const img of images.slice(0, 3)) {
    if (img.inlineData?.data) {
      try {
        const rawBuf = Buffer.from(img.inlineData.data, "base64");
        const smallBuf = await sharp(rawBuf)
          .resize(768, 768, { fit: "inside", withoutEnlargement: true })
          .jpeg({ quality: 80 })
          .toBuffer();
        contentParts.push({
          type: "image_url",
          image_url: { url: `data:image/jpeg;base64,${smallBuf.toString("base64")}` },
        });
      } catch {
        const mime = img.inlineData.mimeType || "image/jpeg";
        contentParts.push({
          type: "image_url",
          image_url: { url: `data:${mime};base64,${img.inlineData.data}` },
        });
      }
    }
  }

  const MAX_NV_RETRIES = 3;
  for (let attempt = 0; attempt < MAX_NV_RETRIES; attempt++) {
    try {
      const res = await fetch("https://integrate.api.nvidia.com/v1/chat/completions", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${nvidiaKey}`,
          "Content-Type": "application/json",
        },
        signal: AbortSignal.timeout(45000),
        body: JSON.stringify({
          model: modelName,
          messages: [
            { role: "system", content: systemPrompt },
            { role: "user", content: contentParts },
          ],
          chat_template_kwargs: { enable_thinking: false },
          max_tokens: 2200,
          temperature: 0.2,
        }),
      });

      const jsonRes = await res.json();
      if (!res.ok || jsonRes.error) {
        const errMsg = jsonRes.error?.message || jsonRes.detail || `HTTP ${res.status}`;
        if ((res.status === 429 || res.status === 503) && attempt < MAX_NV_RETRIES - 1) {
          const waitMs = (attempt + 1) * 3000;
          log(`  ⏳ NVIDIA Rate Limit/Indisponível (${res.status}, tentativa ${attempt + 1}/${MAX_NV_RETRIES}). Aguardando ${waitMs / 1000}s...`);
          await sleep(waitMs);
          continue;
        }
        throw new Error(errMsg);
      }

      let rawContent = jsonRes.choices?.[0]?.message?.content || "";
      rawContent = rawContent.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
      if (!rawContent) {
        throw new Error("Resposta vazia da NVIDIA Build");
      }

      const parsed = parseGeminiResponse(rawContent);
      if (!parsed) {
        throw new Error("Não foi possível parsear JSON retornado pela NVIDIA Build");
      }

      const validation = validateAndNormalize(parsed, sku, null, { tituloBruto });
      if (!validation.valid) {
        logError(`  Validação falhou (NVIDIA): ${validation.errors.join(", ")}`);
        return { success: false, data: null, model: `nvidia/${modelName}`, errors: validation.errors };
      }

      validation.data.ia_provedor = "NVIDIA Build";
      validation.data.ia_etiqueta = "🟢 Gerado com NVIDIA Build";
      validation.data.ia_modelo = `${modelName} (NVIDIA)`;
      validation.data.ia_data = new Date().toISOString();
      validation.data.ia_prompt_id = promptBundle.promptId;
      validation.data.ia_prompt_version = promptBundle.promptVersion;
      validation.data.ia_prompt_hash = promptBundle.promptHash;
      validation.data.ia_prompt_family = promptBundle.family;

      const isIsca = /isca/i.test(validation.data.categoria_sugerida || "");
      const attrs = validation.data.atributos || {};
      if (isIsca && (!attrs.comprimento || !attrs.peso_do_produto || attrs.peso_do_produto === "10g")) {
        try {
          const { searchLureSpecsWeb } = await import("./web_specs_search.mjs");
          const webSpecs = await searchLureSpecsWeb(
            validation.data.marca,
            validation.data.modelo || validation.data.titulo_shopee
          );
          if (webSpecs) {
            if (webSpecs.comprimento) attrs.comprimento = webSpecs.comprimento;
            if (webSpecs.peso) attrs.peso_do_produto = webSpecs.peso;
            if (webSpecs.material && !attrs.material) attrs.material = webSpecs.material;
            if (webSpecs.acao && !attrs.tipo_isca) attrs.tipo_isca = webSpecs.acao;
            log(`  🔍 Especificações validadas via web: ${attrs.comprimento || ""} | ${attrs.peso_do_produto || ""}`);
          }
        } catch {}
      }

      return {
        success: true,
        data: validation.data,
        model: `nvidia/${modelName}`,
        errors: validation.errors,
      };
    } catch (err) {
      logError(`  Erro ao processar na NVIDIA Build (tentativa ${attempt + 1}): ${err.message}`);
      if (attempt < MAX_NV_RETRIES - 1) {
        await sleep(3000);
        continue;
      }
      return { success: false, data: null, model: `nvidia/${modelName}`, errors: [err.message] };
    }
  }

  return { success: false, data: null, model: null, errors: ["Tentativas na NVIDIA Build esgotadas"] };
}

/**
 * Enriquece o produto usando a API da Groq (LLaMA / Qwen Vision)
 */
async function enrichProductWithGroq(sku, tituloBruto, images, variacoesList = [], referenceContext = null) {
  const groqKey = process.env.GROQ_API_KEY || process.env.LLAMA_API_KEY;
  if (!groqKey) {
    return { success: false, data: null, model: null, errors: ["GROQ_API_KEY não configurada"] };
  }

  const modelName = process.env.GROQ_MODEL || "qwen/qwen3.8-27b";
  log(`  🦙 Processando via Groq (${modelName})...`);

  // Usa prompts compactos otimizados em tokens para Groq (evita estourar o limite de 7000 ITPM)
  const compactPrompts = getCompactGroqPrompts(sku, tituloBruto, variacoesList, referenceContext);
  const systemPrompt = compactPrompts.system;
  const userPrompt = compactPrompts.user;

  // Groq tier gratuito tem limite de 7000 ITPM: 1 foto de capa redimensionada a 256px consome apenas ~600 tokens
  const maxGroqImages = images.slice(0, 1);
  const contentParts = [{ type: "text", text: userPrompt }];
  for (const img of maxGroqImages) {
    if (img.inlineData?.data) {
      try {
        const rawBuf = Buffer.from(img.inlineData.data, "base64");
        const smallBuf = await sharp(rawBuf)
          .resize(256, 256, { fit: "inside", withoutEnlargement: true })
          .jpeg({ quality: 65 })
          .toBuffer();
        contentParts.push({
          type: "image_url",
          image_url: { url: `data:image/jpeg;base64,${smallBuf.toString("base64")}` }
        });
      } catch (sharpErr) {
        const mime = img.inlineData.mimeType || "image/jpeg";
        contentParts.push({
          type: "image_url",
          image_url: { url: `data:${mime};base64,${img.inlineData.data}` }
        });
      }
    }
  }

  const MAX_GROQ_RETRIES = 4;
  for (let attempt = 0; attempt < MAX_GROQ_RETRIES; attempt++) {
    try {
      const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${groqKey}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          model: modelName,
          messages: [
            { role: "system", content: systemPrompt },
            { role: "user", content: contentParts }
          ],
          response_format: { type: "json_object" },
          max_tokens: 1500,
          temperature: 0.2
        })
      });

      const jsonRes = await res.json();
      if (!res.ok || jsonRes.error) {
        const errMsg = jsonRes.error?.message || `HTTP ${res.status}`;
        if (res.status === 429 || errMsg.toLowerCase().includes("rate limit") || errMsg.toLowerCase().includes("please try again in")) {
          const waitMatch = errMsg.match(/try again in ([\d\.]+)s/i);
          const waitSec = waitMatch ? Math.ceil(parseFloat(waitMatch[1])) + 2 : 25;
          log(`  ⏳ Groq Rate Limit (tentativa ${attempt + 1}/${MAX_GROQ_RETRIES}). Aguardando ${waitSec}s...`);
          await sleep(waitSec * 1000);
          continue;
        }
        throw new Error(errMsg);
      }

      const rawContent = jsonRes.choices?.[0]?.message?.content;
      if (!rawContent) {
        throw new Error("Resposta vazia da Groq");
      }

      const parsed = parseGeminiResponse(rawContent);
      if (!parsed) {
        throw new Error("Não foi possível parsear JSON retornado pela Groq");
      }

      const validation = validateAndNormalize(parsed, sku, null, { tituloBruto });
      if (!validation.valid) {
        logError(`  Validação falhou (Groq): ${validation.errors.join(", ")}`);
        return { success: false, data: null, model: modelName, errors: validation.errors };
      }

      // Marca com a etiqueta solicitada pelo usuário para comparação!
      validation.data.ia_provedor = "Groq / LLaMA";
      validation.data.ia_etiqueta = "🦙 Gerado com LLaMA / Groq";
      validation.data.ia_modelo = `${modelName} (Groq)`;
      validation.data.ia_data = new Date().toISOString();
      if (compactPrompts.promptMeta) {
        validation.data.ia_prompt_id = compactPrompts.promptMeta.promptId;
        validation.data.ia_prompt_version = compactPrompts.promptMeta.promptVersion;
        validation.data.ia_prompt_hash = compactPrompts.promptMeta.promptHash;
        validation.data.ia_prompt_family = compactPrompts.promptMeta.family;
      }

      const isIsca = /isca/i.test(validation.data.categoria_sugerida || "");
      const attrs = validation.data.atributos || {};
      if (isIsca && (!attrs.comprimento || !attrs.peso_do_produto || attrs.peso_do_produto === "10g")) {
        try {
          const { searchLureSpecsWeb } = await import("./web_specs_search.mjs");
          const webSpecs = await searchLureSpecsWeb(
            validation.data.marca,
            validation.data.modelo || validation.data.titulo_shopee
          );
          if (webSpecs) {
            if (webSpecs.comprimento) attrs.comprimento = webSpecs.comprimento;
            if (webSpecs.peso) attrs.peso_do_produto = webSpecs.peso;
            if (webSpecs.material && !attrs.material) attrs.material = webSpecs.material;
            if (webSpecs.acao && !attrs.tipo_isca) attrs.tipo_isca = webSpecs.acao;
            log(`  🔍 Especificações validadas via web: ${attrs.comprimento || ""} | ${attrs.peso_do_produto || ""}`);
          }
        } catch {}
      }

      return {
        success: true,
        data: validation.data,
        model: `${modelName} (Groq)`,
        errors: validation.errors
      };
    } catch (err) {
      logError(`  Erro ao processar na Groq (tentativa ${attempt + 1}): ${err.message}`);
      if (attempt < MAX_GROQ_RETRIES - 1) {
        await sleep(5000);
        continue;
      }
      return { success: false, data: null, model: modelName, errors: [err.message] };
    }
  }

  return { success: false, data: null, model: null, errors: ["Tentativas na Groq esgotadas"] };
}

// ─────────────────────────────────────────────────────────────────────────────
// Orquestrador Principal
// ─────────────────────────────────────────────────────────────────────────────

async function main() {
  setupLockAutoRelease("agent2");
  const { inputFile, limit, targetSku, force, skipReport, startLine, offset, batchSize, batchPause, preferredModel } = parseArgs();

  log(`═══════════════════════════════════════════════════`);
  log(`  Agente 2 — Enriquecedor IA BRK Fishing`);
  log(`  Modelo: ${preferredModel}`);
  if (targetSku) log(`  Modo Teste SKU: ${targetSku}`);
  if (inputFile) log(`  CSV: ${inputFile}`);
  if (limit) log(`  Limite: ${limit} produtos`);
  if (batchSize) log(`  Modo Lote: ${batchSize} produtos por lote (pausa de ${batchPause}s)`);
  log(`  Downloads: ${DOWNLOADS_DIR}`);
  log(`  Saída JSONs: ${PRODUTOS_DIR}`);
  const quotaData = getQuotaData();
  const blockedKeys = Object.keys(quotaData);
  if (blockedKeys.length > 0) {
    log(`  ⚠️ Modelos bloqueados por cota diária até amanhã:`);
    for (const bKey of blockedKeys) {
      log(`     • ${bKey}: bloqueado até ${formatResetTime(quotaData[bKey].resetAt)}`);
    }
  }
  log(`═══════════════════════════════════════════════════`);

  // Validações e Leitura de dados (suporta CSV direto ou mapeia Excel para lote CSV)
  let activeCsvFile = inputFile;
  let records;

  if (inputFile && /\.(xlsx?)$/i.test(inputFile)) {
    log(`💡 Arquivo Excel informado: ${basename(inputFile)}. Extraindo produtos...`);
    const loteCsv = resolve("../agent1-scraper/lote_d1fae5.csv");
    const { extractProductsFromXls } = await import("../agent1-scraper/colorFilter.mjs");
    const items = extractProductsFromXls(inputFile, null);
    records = items.map((item) => ({
      sku: item.sku,
      cod_sankhya: item.cod_sankhya,
      titulo_bruto: item.titulo_bruto,
      status: "scraped",
      cor: item.cor,
      classificacao: item.classificacao,
    }));
    activeCsvFile = loteCsv;
    await writeCsv(activeCsvFile, records);
    logSuccess(`${records.length} produtos carregados da planilha ${basename(inputFile)}`);
  } else {
    if (!inputFile || !existsSync(inputFile)) {
      logError(`CSV não encontrado: ${inputFile || "(nenhum)"}`);
      logError(`Verifique se o Agente 1 já foi executado.`);
      logError(`Use: node enricher.mjs --input <caminho_do_csv>`);
      process.exit(1);
    }
    try {
      records = await readCsv(activeCsvFile);
    } catch (csvErr) {
      if (targetSku) {
        log(`⚠️ Aviso ao ler CSV (${basename(activeCsvFile)}): ${csvErr.message}. Prosseguindo com busca direta de ${targetSku}.`);
        records = [];
      } else {
        throw csvErr;
      }
    }
  }

  // Agrupa os registros pelo Código Pai
  const allGroups = groupRecordsByParent(records);

  let pendentesGroups;
  if (targetSku) {
    const normSkuKey = (s) =>
      String(s || "")
        .trim()
        .toLowerCase()
        .replace(/_(?:full|padrao|padrão|standard|shopee|ml|magis5|brk|out|outlet)$/i, "");
    const targetClean = normSkuKey(targetSku);
    const targetParent = normSkuKey(extractParentSku(targetSku));
    pendentesGroups = allGroups.filter(
      (g) =>
        normSkuKey(g.parentSku) === targetClean ||
        normSkuKey(g.parentSku) === targetParent ||
        g.items.some((it) => normSkuKey(it.sku) === targetClean)
    );

    if (pendentesGroups.length === 0) {
      log(`🔍 SKU ou Código Pai "${targetSku}" não consta no CSV local.`);
      const localIds = await enrichSkuIdentifiersFromLocalCsvs(targetSku).catch(() => null);
      const sankhyaCode = localIds?.codSankhyaList?.[0] || "";
      const erpTitle = localIds?.erpTitle || "";
      log(`🌐 Buscando diretamente nos sites oficiais (BRK Fishing, BRK Agro, BRK Motors)...`);
      const webProd = await fetchProductFromAnyStore(targetSku, erpTitle);

      if (!webProd) {
        logError(`SKU "${targetSku}" não foi localizado em nenhum dos 3 sites oficiais (BRK Fishing, BRK Agro, BRK Motors).`);
        return;
      }

      logSuccess(`Produto localizado na loja ${webProd._sourceName}: "${webProd.title}"`);
      const parentSku = extractParentSku(targetSku, erpTitle || webProd.title);
      const destDir = join(DOWNLOADS_DIR, parentSku);
      log(`Baixando fotos oficiais para ${destDir}...`);
      const downloadedImages = await downloadProductImages(webProd, destDir);
      logSuccess(`${downloadedImages.length} fotos salvas com sucesso.`);

      // Variações do produto se houver
      const syntheticItems = (webProd.variants && webProd.variants.length > 1)
        ? webProd.variants.map((v) => ({
            sku: v.sku || `${parentSku}_${String(v.title).replace(/\s+/g, '')}`,
            record: {
              sku: v.sku || `${parentSku}_${String(v.title).replace(/\s+/g, '')}`,
              titulo_bruto: webProd.title,
              status: "scraped",
              cod_sankhya: sankhyaCode,
            },
            variationName: v.title !== "Default Title" ? String(v.title) : "",
            imagens: downloadedImages,
          }))
        : [{
            sku: targetSku,
            record: {
              sku: targetSku,
              titulo_bruto: webProd.title,
              status: "scraped",
              cod_sankhya: sankhyaCode,
            },
            variationName: "",
            imagens: downloadedImages,
          }];

      const syntheticGroup = {
        parentSku: parentSku,
        baseTitle: webProd.title,
        isGroup: syntheticItems.length > 1,
        items: syntheticItems,
      };

      pendentesGroups = [syntheticGroup];

      if (activeCsvFile && existsSync(activeCsvFile)) {
        try {
          for (const it of syntheticItems) {
            if (!records.some((r) => r.sku === it.record.sku)) {
              records.push(it.record);
            }
          }
          await writeCsv(activeCsvFile, records);
        } catch {}
      }
    }

    log(`Processando Código Pai: ${pendentesGroups[0].parentSku} (${pendentesGroups[0].items.length} variação/ões)`);
  } else {
    let sourceGroups = allGroups;

    if (startLine && startLine > 1) {
      const startRecordIdx = Math.max(0, startLine - 2);
      const startSku = records[startRecordIdx]?.sku;
      const startParent = startSku ? extractParentSku(startSku) : null;
      let groupIdx = allGroups.findIndex((g) => g.parentSku === startParent);
      if (groupIdx !== -1) {
        sourceGroups = allGroups.slice(groupIdx);
        log(`Iniciando a partir da linha ${startLine} (SKU: ${startSku}, Código Pai: ${startParent}, Grupo #${groupIdx + 1})`);
      }
    } else if (offset && offset > 0) {
      sourceGroups = allGroups.slice(offset);
      log(`Iniciando a partir do offset ${offset} de grupos pai`);
    }

    if (force) {
      pendentesGroups = sourceGroups;
    } else {
      // Filtra grupos que ainda não possuem JSON gerado ou que possuem itens com status não enriquecido
      pendentesGroups = sourceGroups.filter((g) => {
        const jsonPath = join(PRODUTOS_DIR, `${g.parentSku}.json`);
        if (!existsSync(jsonPath)) return true;
        return g.items.some((it) => it.status !== "enriched");
      });
    }

    // REGRA 2c: Agente 2 só deve processar SKUs com fotos em disco e relatar os ignorados
    const groupsWithPhotos = [];
    const ignoredGroupsWithoutPhotos = [];

    for (const g of pendentesGroups) {
      let hasPhotos = false;
      const directParentImgs = await getVariationImages(g.parentSku);
      if (directParentImgs.length > 0) {
        hasPhotos = true;
      } else {
        for (const it of g.items) {
          const vImgs = await getVariationImages(it.sku, g.parentSku, it.variationName);
          if (vImgs.length > 0) {
            hasPhotos = true;
            break;
          }
        }
      }

      if (hasPhotos) {
        groupsWithPhotos.push(g);
      } else {
        ignoredGroupsWithoutPhotos.push(g);
      }
    }

    if (ignoredGroupsWithoutPhotos.length > 0) {
      log(`⚠️ Agente 2: ${ignoredGroupsWithoutPhotos.length} produto(s) pai sem fotos em disco ignorados:`);
      for (const ig of ignoredGroupsWithoutPhotos) {
        const motivo = "ignorado pelo Agente 2: sem fotos baixadas em disco";
        log(`   - ${ig.parentSku}: ${motivo}`);
        for (const it of ig.items) {
          if (it.record && it.record.status !== "enriched") {
            it.record.status = `ignorado: ${motivo}`;
          }
        }
      }
      if (activeCsvFile && existsSync(activeCsvFile)) {
        try {
          await writeCsv(activeCsvFile, records);
        } catch (err) {
          logError(`Erro ao atualizar CSV com SKUs ignorados: ${err.message}`);
        }
      }
    }

    pendentesGroups = groupsWithPhotos;

    const totalVariacoes = records.length;
    const enrichedVariacoes = records.filter((r) => r.status === "enriched").length;
    log(`Total de SKUs no CSV: ${totalVariacoes} (${allGroups.length} anúncios pai agrupados)`);
    log(`SKUs já enriquecidos: ${enrichedVariacoes}`);
    log(`Grupos selecionados para processar (com fotos): ${pendentesGroups.length}`);

    if (pendentesGroups.length === 0) {
      log(`Nenhum produto pendente com fotos para enriquecer.`);
      const resultPayload = {
        totalLote: records.length,
        processados: 0,
        enriquecidos: 0,
        cacheJaExistentes: 0,
        erros: 0,
        ignoradosSemFotos: ignoredGroupsWithoutPhotos.length,
        detalhesErros: [],
        pendentesRestantes: records.filter(r => r.status !== 'enriched').length
      };
      console.log(`\nAGENT2_RESULT ${JSON.stringify(resultPayload)}\n`);
      process.exit(2);
    }

    if (limit && limit > 0 && limit < pendentesGroups.length) {
      log(`Limitando aos primeiros ${limit} grupos pai.`);
      pendentesGroups = pendentesGroups.slice(0, limit);
    }
  }

  // Cria diretório de saída
  await mkdir(PRODUTOS_DIR, { recursive: true });

  // Carrega catálogo de preços da Shopify
  log(`Carregando catálogo de preços da Shopify BRK Fishing...`);
  const priceCache = await fetchAndCacheShopifyPrices();
  logSuccess(`Preços carregados (${Object.keys(priceCache?.por_sku || {}).length} SKUs no catálogo)`);

  // Inicializa Gemini
  const genAI = createGeminiClient();

  // Contadores para relatório
  const report = {
    processados: 0,
    sucesso: [],
    erros: [],
    modelosUsados: {},
  };

  // Processa cada Grupo de Código Pai
  for (let i = 0; i < pendentesGroups.length; i++) {
    const group = pendentesGroups[i];
    const { parentSku, baseTitle, isGroup, items } = group;
    const progresso = `[${i + 1}/${pendentesGroups.length}]`;
    const varSuffixes = isGroup ? items.map((it) => it.variationName) : [];

    log(`\n${progresso} 📦 Produto Pai: ${parentSku}${isGroup ? ` (${items.length} variações: ${varSuffixes.join(", ")})` : ""}`);
    log(`${progresso} Título Base: "${baseTitle}"`);
    report.processados++;

    // Verifica se já existe JSON do Pai (idempotência — ignora se estava apenas aguardando preço)
    const jsonPath = join(PRODUTOS_DIR, `${parentSku}.json`);
    if (existsSync(jsonPath) && !force && !targetSku) {
      let existingStatus = "enriched";
      try {
        const parsedExisting = JSON.parse(await readFile(jsonPath, "utf-8"));
        existingStatus = parsedExisting?.status || "enriched";
      } catch {}
      if (existingStatus !== "aguardando_preco") {
        logSuccess(`${progresso} JSON do pai ${parentSku} já existe, pulando.`);
        for (const it of items) {
          it.record.status = "enriched";
        }
        for (const rec of records) {
          if (extractParentSku(rec.sku, rec.titulo_bruto) === parentSku) {
            rec.status = "enriched";
          }
        }
        await writeCsv(activeCsvFile, records);
        report.sucesso.push({ sku: parentSku, model: "cache" });
        continue;
      }
    }

    // 1. Preparar imagens representativas (amostras das variações)
    log(`${progresso} Preparando imagens das variações...`);
    let images = await prepareImagesForGroup(group);

    if (images.length === 0) {
      log(`🔍 Nenhuma imagem local para ${parentSku}. Buscando online nas lojas BRK (Shopify → fallback Mercado Livre)...`);
      const webProd = await fetchProductFromAnyStore(parentSku);
      if (webProd) {
        logSuccess(`Produto localizado em ${webProd._sourceName}: "${webProd.title}"`);
        const destDir = join(DOWNLOADS_DIR, parentSku);
        const downloadedImages = await downloadProductImages(webProd, destDir);
        if (downloadedImages.length > 0) {
          logSuccess(`${downloadedImages.length} fotos baixadas com sucesso.`);
          images = await prepareImagesForGroup(group);
        }
      }
    }

    if (images.length === 0) {
      const motivo = "Nenhuma imagem encontrada nas pastas das variações, nos sites da BRK nem no Mercado Livre";
      logError(`${progresso} ${motivo}`);
      for (const it of items) {
        it.record.status = `erro: ${motivo}`;
      }
      report.erros.push({ sku: parentSku, motivo });
      await writeCsv(activeCsvFile, records);
      continue;
    }

    log(`${progresso} ${images.length} imagens preparadas (${IMAGE_RESIZE_PX}px)`);

    // 1.5. Carrega dados técnicos oficiais do manifesto local (Mercado Livre ou Shopify) para o prompt
    let mlReferenceMeta = null;
    const localSourceManifest = findLocalSourceManifestSync(parentSku);
    if (localSourceManifest?.data?.fonte === "mercadolivre") {
      log(`📦 ${progresso} Produto de origem Mercado Livre (${localSourceManifest.data.itemId || parentSku}). Carregando dados técnicos e preço do anúncio...`);
      mlReferenceMeta = await getOrFetchMercadoLivreMetadata(parentSku);
    }

    const shopifyManifestData =
      localSourceManifest?.data?.fonte === "shopify" &&
      (localSourceManifest.data.descricaoAnuncio || localSourceManifest.data.tituloAnuncio)
        ? localSourceManifest.data
        : null;

    const referenceContext = mlReferenceMeta
      ? {
          sourceLabel: `Mercado Livre (${mlReferenceMeta.itemId || "BRK Oficial"})`,
          title: mlReferenceMeta.title,
          description: mlReferenceMeta.description,
          attributes: mlReferenceMeta.attributes,
          brand: mlReferenceMeta.brand,
          model: mlReferenceMeta.model,
        }
      : shopifyManifestData
      ? {
          sourceLabel: `Shopify Oficial (${shopifyManifestData.dominio || "BRK"})`,
          title: shopifyManifestData.tituloAnuncio,
          description: shopifyManifestData.descricaoAnuncio || "",
          attributes: shopifyManifestData.atributosAnuncio || {},
          brand: shopifyManifestData.marcaAnuncio || "",
          model: shopifyManifestData.modeloAnuncio || "",
        }
      : null;

    // 2. Enriquecer via Gemini (apenas o produto Pai)
    log(`${progresso} Enviando ao Gemini...`);
    const result = await enrichProduct(
      genAI,
      parentSku,
      baseTitle,
      images,
      preferredModel,
      varSuffixes,
      referenceContext
    );

    if (!result.success) {
      const motivo = result.errors.join("; ");
      logError(`${progresso} Falha: ${motivo}`);
      for (const it of items) {
        it.record.status = `erro: ${motivo}`;
      }
      report.erros.push({ sku: parentSku, motivo });
      await writeCsv(activeCsvFile, records);
      await sleep(REQUEST_DELAY_MS);
      continue;
    }

    // 3. Obter Preços (Regra FUSION R$ 219,90 primeiro; depois Shopify e fallback Mercado Livre)
    const priceContext = result.data?.titulo_shopee || baseTitle || "";
    let parentPrice = getProductPrices(priceCache, parentSku, priceContext);
    if ((!parentPrice || !parentPrice.preco_sem_promocao) && mlReferenceMeta?.priceInfo?.preco_sem_promocao > 0) {
      parentPrice = mlReferenceMeta.priceInfo;
    }
    if (!parentPrice || !parentPrice.preco_sem_promocao) {
      log(`🔍 Preço de ${parentSku} não encontrado no catálogo estático. Buscando sob demanda (Shopify → Mercado Livre)...`);
      const onlinePrice = await fetchSingleProductPrice(parentSku, priceContext);
      if (onlinePrice) {
        parentPrice = onlinePrice;
        logSuccess(`Preço localizado para ${parentSku} [${onlinePrice.origem || "online"}]: R$ ${onlinePrice.preco_sem_promocao}`);
      } else {
        // Solicita ao humano via painel (Decisão D1) apenas quando ausente na Shopify E no Mercado Livre
        const userPrice = await promptUserForPrice(parentSku, result.data.titulo_shopee || baseTitle);
        if (userPrice) {
          parentPrice = userPrice;
        }
      }
    }

    // Preenche metadados estruturais do JSON antes de decidir sobre preço pendente
    result.data.sku = parentSku;
    result.data.parent_sku = parentSku;
    result.data.is_parent = isGroup;
    result.data.fonte_dados = mlReferenceMeta ? "mercadolivre" : "shopify";
    if (mlReferenceMeta?.itemId) {
      result.data.mlb_id = mlReferenceMeta.itemId;
    }

    const sankhyaCodes = items.map((it) => sanitizeSankhyaCode(it.record?.cod_sankhya)).filter(Boolean);
    const primarySankhya = sanitizeSankhyaCode(items[0]?.record?.cod_sankhya);
    result.data.cod_sankhya = primarySankhya || (sankhyaCodes.length > 0 ? sankhyaCodes[0] : "");

    if (isGroup) {
      result.data.variacoes = items.map((it) => {
        const vPrice = getProductPrices(priceCache, it.sku, priceContext);
        return {
          sku: it.sku,
          cod_sankhya: sanitizeSankhyaCode(it.record?.cod_sankhya) || "",
          nome: it.variationName, // Apenas o nome do sufixo! (ex: SAKURAP, MATT, A, B)
          preco_sem_promocao: vPrice?.preco_sem_promocao ?? parentPrice?.preco_sem_promocao ?? null,
          preco_com_promocao: vPrice?.preco_com_promocao ?? parentPrice?.preco_com_promocao ?? null,
          preco_atual: vPrice?.preco_atual ?? parentPrice?.preco_atual ?? null,
          em_promocao: Boolean(vPrice?.em_promocao ?? parentPrice?.em_promocao),
          desconto_percentual: vPrice?.desconto_percentual ?? parentPrice?.desconto_percentual ?? 0,
          imagens: it.imagens || [],
        };
      });
    } else {
      result.data.variacoes = [];
    }

    // Coleta todas as imagens originais de todas as variações
    const allImages = [];
    for (const it of items) {
      if (Array.isArray(it.imagens)) {
        for (const img of it.imagens) {
          if (!allImages.includes(img)) allImages.push(img);
        }
      }
    }
    if (allImages.length === 0) {
      const directImgs = await getVariationImages(parentSku);
      allImages.push(...directImgs);
    }
    result.data.imagens = allImages;

    // 3.5. Sanitização com Regras Oficiais da Shopee (Agente 4)
    if (result.data) {
      result.data.categoria_sugerida = resolveCorrectShopeeCategory(result.data);
    }

    if (!parentPrice || !parentPrice.preco_sem_promocao) {
      const motivo = "aguardando preço regular (solicitado via painel)";
      result.data.status = "aguardando_preco";
      result.data.preco = {
        preco_sem_promocao: null,
        preco_com_promocao: null,
        preco_atual: null,
        em_promocao: false,
        desconto_percentual: 0,
        manual: true,
      };
      await writeFile(jsonPath, JSON.stringify(result.data, null, 2), "utf-8");
      log(`⚠️ ${progresso} SKU ${parentSku}: ${motivo}. JSON parcial salvo em ${jsonPath}; prosseguindo com o lote.`);
      for (const it of items) {
        it.record.status = "aguardando preço";
      }
      report.erros.push({ sku: parentSku, motivo });
      await writeCsv(activeCsvFile, records);
      continue;
    }

    result.data.status = "enriched";
    result.data.preco = {
      preco_sem_promocao: parentPrice.preco_sem_promocao ?? null,
      preco_com_promocao: parentPrice.preco_com_promocao ?? null,
      preco_atual: parentPrice.preco_atual ?? null,
      em_promocao: Boolean(parentPrice.em_promocao),
      desconto_percentual: parentPrice.desconto_percentual || 0,
      manual: Boolean(parentPrice.manual),
      origem: parentPrice.origem || (mlReferenceMeta ? "mercadolivre" : "shopify"),
    };

    // 4. Salvar JSON do Produto Pai
    await writeFile(jsonPath, JSON.stringify(result.data, null, 2), "utf-8");
    logSuccess(`${progresso} JSON salvo: ${jsonPath}`);
    logSuccess(`${progresso} Título Shopee (Pai): "${result.data.titulo_shopee}"`);
    if (result.data.seo_titulo_auditoria) {
      const seoAud = result.data.seo_titulo_auditoria;
      log(
        `${progresso} 📊 SEO @Analista [${seoAud.perfil}]: ${seoAud.caracteres}c (ideal ${seoAud.faixa_ideal}, teto ${seoAud.teto_maximo}) — ${seoAud.aprovado ? "APROVADO" : (seoAud.erros?.[0] || seoAud.avisos?.[0] || "REVISAR")}`
      );
    }
    if (result.data.variacoes.length > 0) {
      logSuccess(`${progresso} Variações (${result.data.variacoes.length}): ${result.data.variacoes.map((v) => v.nome).join(", ")}`);
    }
    if (result.data.preco) {
      const priceSourceLabel =
        result.data.preco.origem === "regra_fixa_fusion"
          ? "Regra Fixa FUSION"
          : (result.data.fonte_dados === "mercadolivre" || /mercadolivre/i.test(String(result.data.preco.origem || ""))
            ? `Mercado Livre${result.data.mlb_id ? ` (${result.data.mlb_id})` : ""}`
            : "Shopify");
      logSuccess(`${progresso} Preço ${priceSourceLabel}: Sem promo R$ ${result.data.preco.preco_sem_promocao?.toFixed(2) || 'N/A'} | Com promo R$ ${result.data.preco.preco_com_promocao ? result.data.preco.preco_com_promocao.toFixed(2) : 'N/A'}${result.data.preco.em_promocao ? ` (${result.data.preco.desconto_percentual}% OFF)` : ''}`);
    }
    logSuccess(`${progresso} Marca: ${result.data.marca} | Modelo: ${result.data.modelo}`);
    log(`${progresso} Modelo IA usado: ${result.model}`);

    if (result.errors.length > 0) {
      log(`${progresso} Avisos: ${result.errors.join(", ")}`);
    }

    // 5. Atualizar status de TODAS as variações filhas no CSV
    for (const it of items) {
      it.record.status = "enriched";
    }
    for (const rec of records) {
      if (extractParentSku(rec.sku, rec.titulo_bruto) === parentSku) {
        rec.status = "enriched";
      }
    }
    report.sucesso.push({
      sku: parentSku,
      model: result.model,
      revisao_categoria: !!result.data.revisao_categoria,
      revisao_atributos: !!result.data.revisao_atributos,
    });
    report.modelosUsados[result.model] = (report.modelosUsados[result.model] || 0) + 1;
    await writeCsv(activeCsvFile, records);

    // Rate limiting e controle de lotes (batches)
    if (batchSize && (i + 1) % batchSize === 0 && i < pendentesGroups.length - 1) {
      log(`\n☕ Lote de ${batchSize} produtos concluído! [${i + 1}/${pendentesGroups.length}]`);
      log(`   Pausando ${batchPause}s para liberar taxa da API Gemini...`);
      try {
        const { generateReport } = await import("./report.mjs");
        await generateReport(PRODUTOS_DIR, DOWNLOADS_DIR, activeCsvFile);
      } catch {}
      await sleep(batchPause * 1000);
    } else if (i < pendentesGroups.length - 1) {
      await sleep(REQUEST_DELAY_MS);
    }
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Relatório Final
  // ─────────────────────────────────────────────────────────────────────────

  log(`\n═══════════════════════════════════════════════════`);
  log(`  RELATÓRIO DE EXECUÇÃO — Agente 2`);
  log(`═══════════════════════════════════════════════════`);
  log(`  Total processados: ${report.processados}`);
  log(`  ✅ Sucesso:        ${report.sucesso.length}`);

  for (const s of report.sucesso) {
    log(`     • ${s.sku} (${s.model})`);
  }

  log(`  ❌ Erros:          ${report.erros.length}`);

  for (const e of report.erros) {
    log(`     • ${e.sku} — ${e.motivo}`);
  }

  if (Object.keys(report.modelosUsados).length > 0) {
    log(`  🤖 Modelos usados:`);
    for (const [model, count] of Object.entries(report.modelosUsados)) {
      log(`     • ${model}: ${count} produtos`);
    }
  }

  log(`═══════════════════════════════════════════════════`);

  // Gera relatório HTML automaticamente (exceto quando chamado unitariamente pela esteira com --skip-report)
  if (skipReport) {
    log(`⏩ Geração de relatorio.html adiada para o encerramento do lote (--skip-report).`);
  } else {
    log(`\nGerando relatório HTML...`);
    try {
      const { generateReport } = await import("./report.mjs");
      await generateReport(PRODUTOS_DIR, DOWNLOADS_DIR, activeCsvFile);
      logSuccess(`Relatório gerado: ./relatorio.html`);
      log(`Abra com: start relatorio.html`);
    } catch (err) {
      log(`⚠️ Aviso ao gerar relatório HTML: ${err.message}`);
    }
  }

  const novosEnriquecidos = report.sucesso.filter(s => s.model !== 'cache').length;
  const cacheJaExistentes = report.sucesso.filter(s => s.model === 'cache').length;
  const falhasEnriquecimento = report.erros.length;
  const pendentesRestantes = records.filter(r => r.status !== 'enriched').length;
  const comRevisaoCategoria = report.sucesso.filter(s => s.revisao_categoria).length;
  const comRevisaoAtributos = report.sucesso.filter(s => s.revisao_atributos).length;

  const resultPayload = {
    totalLote: records.length,
    processados: report.processados,
    enriquecidos: report.sucesso.length,
    novosEnriquecidos,
    cacheJaExistentes,
    revisoesCategoria: comRevisaoCategoria,
    revisoesAtributos: comRevisaoAtributos,
    erros: falhasEnriquecimento,
    detalhesErros: report.erros,
    modelosUsados: report.modelosUsados,
    pendentesRestantes
  };

  console.log(`\nAGENT2_RESULT ${JSON.stringify(resultPayload)}\n`);

  let exitCode = 0;
  if (report.sucesso.length === 0) {
    exitCode = 2;
  } else if (falhasEnriquecimento > 0) {
    exitCode = 3;
  }
  process.exitCode = exitCode;
  // Evita crash do libuv no Windows (Assertion failed: !(handle->flags & UV_HANDLE_CLOSING))
  // causado por process.exit() síncrono enquanto handles nativos do sharp/undici fecham
  setTimeout(() => process.exit(exitCode), 350).unref();
}

// Execução
const isDirectRun = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isDirectRun) {
  main()
    .catch((err) => {
      logError(`Erro fatal: ${err.message}`);
      console.error(err);
      process.exitCode = 1;
      setTimeout(() => process.exit(1), 350).unref();
    });
}

