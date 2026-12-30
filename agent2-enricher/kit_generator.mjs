/**
 * kit_generator.mjs — Gerador Inteligente de Kits & Combos para a Shopee
 *
 * Recebe 2 ou mais SKUs (ex: C02820 + C02820BL), localiza produtos nos 3 sites
 * oficiais da BRK (Fishing, Agro, Motors), compila imagens representativas,
 * calcula preços consolidados e utiliza IA multimodal para gerar anúncio completo:
 * - Título comercial Shopee (estratégia de Kit/Casal)
 * - Títulos alternativos para testes A/B
 * - Descrição detalhada e estruturada com todas as peças e benefícios
 * - Atributos técnicos consolidados para a Shopee
 * - Salva em produtos/KIT_{SKU1}_{SKU2}.json e atualiza o Dashboard
 */

import { readFile, writeFile, mkdir, readdir } from "node:fs/promises";
import { existsSync, readdirSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import dotenv from "dotenv";
import { GoogleGenerativeAI } from "@google/generative-ai";
import { getKitUserPrompt } from "./prompt.mjs";
import { getPromptBundleForContext } from "./prompt_loader.mjs";
import { detectSeoTitleProfile } from "./seo_title_rules.mjs";
import { parseGeminiResponse, validateAndNormalize, stripSkusFromTitle } from "./schemas.mjs";
import { resolveCorrectShopeeCategory } from "../agent4-diagnostician/rules.mjs";
import { fetchProductFromAnyStore, downloadProductImages } from "./shopify_fetcher.mjs";
import { fetchAndCacheShopifyPrices, getProductPrices, fetchSingleProductPrice } from "./shopify_prices.mjs";
import { extractParentSku } from "./grouping.mjs";
import {
  isModelBlocked,
  blockModelUntilNextDay,
  formatResetTime,
} from "./quota_manager.mjs";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: resolve(SCRIPT_DIR, ".env") });
dotenv.config();

const DOWNLOADS_DIR = resolve(SCRIPT_DIR, "../agent1-scraper/downloads");
const PRODUTOS_DIR = resolve(SCRIPT_DIR, "./produtos");
const IMAGE_RESIZE_PX = 512;

const MODEL_CHAIN = [
  "gemini-flash-lite-latest",
  "gemini-3.5-flash-lite",
  "gemini-3.5-flash",
];

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function createGeminiClient() {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    if (process.env.NVIDIA_API_KEY || process.env.GROQ_API_KEY || process.env.LLAMA_API_KEY) {
      return null;
    }
    throw new Error("GEMINI_API_KEY não configurada no .env");
  }
  return new GoogleGenerativeAI(apiKey);
}

/**
 * Coleta fotos locais existentes de um SKU ou código pai
 */
function getLocalImagesForSku(sku) {
  const parent = extractParentSku(sku);
  const candidatesDirs = [
    join(DOWNLOADS_DIR, sku),
    join(DOWNLOADS_DIR, parent),
  ];

  for (const dir of candidatesDirs) {
    if (existsSync(dir)) {
      try {
        const files = readdirSync(dir)
          .filter((f) => /\.(jpe?g|png|webp)$/i.test(f))
          .sort()
          .map((f) => join(dir, f));
        if (files.length > 0) return files;
      } catch {}
    }
  }
  return [];
}

/**
 * Prepara produtos componentes do Kit
 */
async function resolveKitComponents(skus, priceCache) {
  const components = [];

  for (const rawSku of skus) {
    const cleanSku = String(rawSku).trim().toUpperCase();
    const parentSku = extractParentSku(cleanSku);

    let productData = null;
    const jsonPath = join(PRODUTOS_DIR, `${parentSku}.json`);
    const directJsonPath = join(PRODUTOS_DIR, `${cleanSku}.json`);

    if (existsSync(directJsonPath)) {
      try {
        productData = JSON.parse(await readFile(directJsonPath, "utf-8"));
      } catch {}
    } else if (existsSync(jsonPath)) {
      try {
        productData = JSON.parse(await readFile(jsonPath, "utf-8"));
      } catch {}
    }

    let images = getLocalImagesForSku(cleanSku);

    // Se faltarem dados ou fotos, busca online nos sites BRK (Shopify → fallback Mercado Livre)
    let fetchedWebProd = null;
    if (!productData || images.length === 0) {
      console.log(`🔍 Buscando componente "${cleanSku}" nas lojas BRK (Shopify → Mercado Livre)...`);
      const webProd = await fetchProductFromAnyStore(cleanSku);
      if (webProd) {
        fetchedWebProd = webProd;
        const destDir = join(DOWNLOADS_DIR, parentSku);
        const downloaded = await downloadProductImages(webProd, destDir);
        if (downloaded.length > 0) images = downloaded;

        if (!productData) {
          productData = {
            sku: cleanSku,
            titulo_shopee: webProd.title,
            titulo_bruto: webProd.title,
            marca: webProd.brand || "BRK",
            modelo: webProd.model || cleanSku,
            descricao: webProd.description || "",
            atributos: webProd.attributes || {},
            variacoes: (webProd.variants || []).map((v) => ({
              sku: v.sku || `${cleanSku}_${v.title}`,
              nome: v.title,
              preco_atual: v.price ? parseFloat(v.price) : null,
            })),
          };
        }
      }
    }

    // Preços (Shopify → fallback Mercado Livre)
    const priceInfo =
      getProductPrices(priceCache, cleanSku) ||
      getProductPrices(priceCache, parentSku) ||
      fetchedWebProd?.priceInfo ||
      (await fetchSingleProductPrice(cleanSku));
    const precoAtual = priceInfo?.preco_atual || priceInfo?.preco_sem_promocao || (productData?.preco?.preco_atual ?? 99.9);

    components.push({
      sku: cleanSku,
      parentSku,
      titulo: productData?.titulo_shopee || productData?.titulo_bruto || cleanSku,
      marca: productData?.marca || "BRK",
      modelo: productData?.modelo || cleanSku,
      preco: precoAtual,
      priceInfo,
      images,
      productData,
    });
  }

  return components;
}

/**
 * Prepara até 4 imagens combinadas do Kit para o Gemini
 */
async function prepareKitImages(components) {
  const selectedFiles = [];

  // Pega até 2 imagens representativas de cada produto do kit
  for (const comp of components) {
    if (comp.images && comp.images.length > 0) {
      selectedFiles.push(comp.images[0]);
      if (comp.images.length > 1 && selectedFiles.length < 4) {
        selectedFiles.push(comp.images[1]);
      }
    }
    if (selectedFiles.length >= 4) break;
  }

  const inlineImages = [];
  for (const filePath of selectedFiles) {
    try {
      const resized = await sharp(filePath)
        .resize(IMAGE_RESIZE_PX, IMAGE_RESIZE_PX, {
          fit: "inside",
          withoutEnlargement: true,
        })
        .jpeg({ quality: 80 })
        .toBuffer();

      inlineImages.push({
        inlineData: {
          data: resized.toString("base64"),
          mimeType: "image/jpeg",
        },
      });
    } catch (err) {
      console.error(`Erro ao processar imagem ${filePath}:`, err.message);
    }
  }

  return { inlineImages, selectedFiles };
}

/**
 * Função principal para gerar um Kit
 */
export async function generateKit({ skus, orientacao = "", model = null, discountPercent = 0 }) {
  if (!skus || !Array.isArray(skus) || skus.length < 2) {
    throw new Error("É necessário fornecer pelo menos 2 SKUs para formar um Kit.");
  }

  const cleanSkus = skus.map((s) => s.trim().toUpperCase());
  const kitSku = `KIT_${cleanSkus.join("_")}`;

  console.log(`\n═══════════════════════════════════════════════════════════════`);
  console.log(`📦 GERADOR DE KITS & COMBOS — AGENTE 2`);
  console.log(`  SKUs do Kit: ${cleanSkus.join(" + ")}`);
  console.log(`  Código Gerado: ${kitSku}`);
  if (orientacao) console.log(`  Orientação: "${orientacao}"`);
  console.log(`═══════════════════════════════════════════════════════════════\n`);

  // Carrega catálogo de preços da Shopify
  const priceCache = await fetchAndCacheShopifyPrices();

  // Resolve componentes e fotos
  const components = await resolveKitComponents(cleanSkus, priceCache);

  // Prepara imagens combinadas
  const { inlineImages, selectedFiles } = await prepareKitImages(components);
  if (inlineImages.length === 0) {
    throw new Error(`Não foram encontradas imagens para os produtos do kit (${cleanSkus.join(", ")}).`);
  }

  // Preço total somado dos itens
  const precoTotalOriginal = components.reduce((acc, c) => acc + (c.preco || 0), 0);
  const fatorDesconto = discountPercent > 0 ? (100 - discountPercent) / 100 : 1;
  const precoFinalKit = parseFloat((precoTotalOriginal * fatorDesconto).toFixed(2));

  // Contexto unificado para seleção modular de prompt e perfil real do Kit
  const allComponentsHeader = components
    .map((c) => `${c.sku} ${c.titulo} ${c.modelo}`)
    .join(" ")
    .trim();
  const kitPromptContext = {
    sku: cleanSkus[0] || kitSku,
    titulo_bruto: `${orientacao || ""} ${allComponentsHeader}`.trim(),
    modelo: components.map((c) => c.modelo || "").join(" ").trim(),
  };
  const kitBundle = getPromptBundleForContext(kitPromptContext, { isKit: true });

  // Inicializa cliente (NVIDIA Build prioritário quando configurado)
  const genAI = createGeminiClient();
  const systemPrompt = kitBundle.system;
  const userPrompt = getKitUserPrompt(cleanSkus, components, orientacao, {
    hasImages: inlineImages.length > 0,
  });

  let resultData = null;
  let modelUsed = null;
  let providerUsed = null;
  let promptMetaUsed = kitBundle;

  if (String(process.env.NVIDIA_API_KEY || "").trim()) {
    const nvResult = await enrichKitWithNvidia(cleanSkus, components, orientacao, selectedFiles, kitBundle);
    if (nvResult) {
      resultData = nvResult.data;
      modelUsed = nvResult.model;
      providerUsed = nvResult.provider || "NVIDIA Build";
      promptMetaUsed = nvResult.promptMeta || kitBundle;
    }
  }

  // Modelos para tentar (Gemini caso NVIDIA falhe e GEMINI_API_KEY exista)
  const modelsToTry = (!resultData && genAI)
    ? (model ? [model, ...MODEL_CHAIN.filter((m) => m !== model)] : [...MODEL_CHAIN])
    : [];

  for (const modelName of modelsToTry) {
    const qCheck = isModelBlocked(modelName);
    if (qCheck.blocked) {
      console.log(`⚠️ Modelo ${modelName} bloqueado por cota até ${formatResetTime(qCheck.resetAt)}. Pulando...`);
      continue;
    }

    const MAX_RETRIES = 1;
    for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
      try {
        console.log(`🤖 Enviando ao modelo ${modelName} (tentativa ${attempt})...`);
        const generativeModel = genAI.getGenerativeModel({
          model: modelName,
          systemInstruction: systemPrompt,
          generationConfig: {
            temperature: 0.4,
            maxOutputTokens: 2500,
            responseMimeType: "application/json",
          },
        });

        const contents = [userPrompt, ...inlineImages];
        const res = await generativeModel.generateContent(contents);
        const text = res.response.text();

        const parsed = parseGeminiResponse(text);
        if (parsed && parsed.titulo_shopee && parsed.descricao) {
          resultData = parsed;
          modelUsed = modelName;
          providerUsed = "Google Gemini";
          promptMetaUsed = kitBundle;
          break;
        }
      } catch (err) {
        const isUnavailable = err.status === 503 || err.message?.includes("503") || err.message?.includes("high demand");
        const retryMatch = err.message?.match(/retry in ([\d\.]+)s/i);
        if (retryMatch) {
          const waitSec = Math.ceil(parseFloat(retryMatch[1])) + 2;
          console.log(`⏳ Rate limit temporário em ${modelName}. Aguardando ${waitSec}s...`);
          await new Promise(r => setTimeout(r, waitSec * 1000));
          continue;
        }

        const isQuota = (err.message?.includes("PerDay") || err.message?.includes("per_day")) && !retryMatch;

        if (isQuota) {
          blockModelUntilNextDay(modelName, err.message);
          console.error(`🚫 Limite de cota diária em ${modelName}. Pulando para próximo modelo...`);
          break;
        }

        if (isUnavailable) {
          console.log(`⚠️ Demanda temporária em ${modelName} (503). Alternando para próximo modelo...`);
          break;
        }

        console.error(`Falha no modelo ${modelName}:`, err.message);
        break;
      }
    }

    if (resultData) break;
  }

  // Se Gemini falhar, recorre ao Groq / LLaMA
  if (!resultData) {
    const groqResult = await enrichKitWithGroq(cleanSkus, components, orientacao, selectedFiles, kitBundle);
    if (groqResult) {
      resultData = groqResult.data;
      modelUsed = groqResult.model;
      providerUsed = groqResult.provider || "Groq / LLaMA";
      promptMetaUsed = groqResult.promptMeta || kitBundle;
    }
  }

  if (!resultData) {
    throw new Error("Não foi possível gerar os textos do Kit com a IA. Tente novamente em instantes.");
  }

  // Todas as imagens de todos os componentes
  const allKitImages = [];
  for (const comp of components) {
    for (const img of comp.images || []) {
      if (!allKitImages.includes(img)) allKitImages.push(img);
    }
  }

  // Detecta perfil real dos componentes do Kit (sem assumir XTech-Pro para tudo que não é bandana)
  const allComponentsText = allComponentsHeader.toLowerCase();
  const kitSeoProfile = detectSeoTitleProfile(kitPromptContext);

  // Remove rigorosamente qualquer SKU dos títulos gerados
  const cleanTitle = stripSkusFromTitle(resultData.titulo_shopee, cleanSkus);
  const cleanAlts = (resultData.titulos_alternativos || []).map((t) => stripSkusFromTitle(t, cleanSkus));

  let categoriaInicial = resultData.categoria_sugerida || "Esportes e Atividades ao Ar Livre > Equipamentos Esportivos e Recreação ao Ar Livre > Pescaria > Acessórios de Pesca";
  let atributosIniciais = {
    pais_de_origem: "Brasil",
    quantidade_por_pacote: cleanSkus.length,
    quantidade_da_embalagem: cleanSkus.length,
    produto_personalizado: "Não",
    condicao: "Novo",
    ...(resultData.atributos || {}),
  };

  if (kitSeoProfile === "bandana") {
    categoriaInicial = "Acessórios de Moda > Bonés, Chapéus e Toucas";
    atributosIniciais = {
      genero: "Unissex",
      pais_de_origem: "Brasil",
      material: "Poliéster",
      estampa: /brasil|bandeira/i.test(allComponentsText)
        ? "Bandeira do Brasil"
        : /camuflad/i.test(allComponentsText)
        ? "Camuflada"
        : "Estampada",
      estilo_de_chapeu: "Bandana",
      tipo_de_couro: "",
      condicao: "Novo",
      numero_de_registro_da_fda: "",
      quantidade_da_embalagem: cleanSkus.length,
      tamanho_do_pacote: "",
      produto_personalizado: "Não",
      quantidade_por_pacote: cleanSkus.length,
      ...(resultData.atributos || {}),
    };
  } else if (kitSeoProfile === "faca") {
    categoriaInicial =
      "Esportes e Atividades ao Ar Livre > Equipamentos Esportivos e Recreação ao Ar Livre > Acampamento e Caminhada > Facas de Acampamento e Kits de Sobrevivência";
    atributosIniciais = {
      pais_de_origem: "Brasil",
      condicao: "Novo",
      duracao_da_garantia: "1 Mês",
      material: "Aço Inox e Madeira",
      quantidade_da_embalagem: cleanSkus.length,
      quantidade_por_pacote: cleanSkus.length,
      produto_personalizado: "Não",
      ...(resultData.atributos || {}),
    };
  } else if (kitSeoProfile === "camisa_algodao") {
    categoriaInicial = resultData.categoria_sugerida || "Roupas Masculinas > Blusas > Camisetas";
    atributosIniciais = {
      pais_de_origem: "Brasil",
      quantidade_por_pacote: cleanSkus.length,
      quantidade_da_embalagem: cleanSkus.length,
      produto_personalizado: "Não",
      condicao: "Novo",
      material: "Algodão",
      gola: "Gola Redonda",
      comprimento_da_manga: "Manga Curta",
      estilo: "Agro",
      ocasiao: "Fazenda / Casual",
      ...(resultData.atributos || {}),
    };
  } else if (kitSeoProfile === "camisa_uv") {
    categoriaInicial = resultData.categoria_sugerida || "Roupas Masculinas > Blusas > Camisas";
    atributosIniciais = {
      pais_de_origem: "Brasil",
      quantidade_por_pacote: cleanSkus.length,
      quantidade_da_embalagem: cleanSkus.length,
      produto_personalizado: "Não",
      condicao: "Novo",
      material: "XTech-Pro",
      estilo: "Agro / Esportivo",
      ocasiao: "Fazenda / Pesca",
      ...(resultData.atributos || {}),
    };
  }

  const nowIso = new Date().toISOString();

  // Monta objeto consolidado do Kit
  const kitObject = {
    sku: kitSku,
    parent_sku: kitSku,
    is_kit: true,
    skus_componentes: cleanSkus,
    titulo_shopee: cleanTitle,
    titulos_alternativos: cleanAlts,
    marca: resultData.marca || "BRK",
    modelo: resultData.modelo || "Kit / Combo",
    categoria_sugerida: categoriaInicial,
    descricao: resultData.descricao,
    atributos: atributosIniciais,
    preco: {
      preco_sem_promocao: precoTotalOriginal,
      preco_com_promocao: discountPercent > 0 ? precoFinalKit : null,
      preco_atual: precoFinalKit,
      em_promocao: discountPercent > 0,
      desconto_percentual: discountPercent,
    },
    itens_inclusos: components.map((c) => ({
      sku: c.sku,
      titulo: c.titulo,
      marca: c.marca,
      preco_unitario: c.preco,
      fotos_count: (c.images || []).length,
    })),
    variacoes: [],
    palavras_chave: resultData.palavras_chave || ["kit", "combo", "brk"],
    imagens: allKitImages,
    modelo_ia: modelUsed,
    ia_provedor: providerUsed || "Desconhecido",
    ia_modelo: modelUsed,
    ia_data: nowIso,
    ia_prompt_id: promptMetaUsed.promptId,
    ia_prompt_version: promptMetaUsed.promptVersion,
    ia_prompt_hash: promptMetaUsed.promptHash,
    ia_prompt_family: promptMetaUsed.family,
    data_criacao: nowIso,
  };

  // Normaliza e valida com schemas.mjs (regras @Analista) e rules.mjs
  const kitComponentsContext = `${orientacao || ""} ${allComponentsText}`.trim();
  validateAndNormalize(kitObject, kitSku, kitSku, { tituloBruto: kitComponentsContext });
  kitObject.categoria_sugerida = resolveCorrectShopeeCategory(kitObject);

  // Garante diretório e salva JSON do Kit
  await mkdir(PRODUTOS_DIR, { recursive: true });
  const savePath = join(PRODUTOS_DIR, `${kitSku}.json`);
  await writeFile(savePath, JSON.stringify(kitObject, null, 2), "utf-8");
  console.log(`✅ Kit salvo com sucesso em: ${savePath}`);

  // Atualiza relatório HTML em background (não bloqueia a resposta da API)
  import("./report.mjs")
    .then(({ generateReport }) => generateReport(PRODUTOS_DIR, DOWNLOADS_DIR))
    .then(() => console.log("✅ Relatório HTML atualizado com o novo kit."))
    .catch((err) => console.error("Erro ao atualizar relatório:", err));

  return kitObject;
}

async function buildKitImageParts(imageFiles = [], maxCount = 3, maxPx = 768, quality = 80) {
  const imageParts = [];
  for (const filePath of (Array.isArray(imageFiles) ? imageFiles : []).slice(0, maxCount)) {
    try {
      const buf = await sharp(filePath)
        .resize(maxPx, maxPx, { fit: "inside", withoutEnlargement: true })
        .jpeg({ quality })
        .toBuffer();
      imageParts.push({
        type: "image_url",
        image_url: { url: `data:image/jpeg;base64,${buf.toString("base64")}` },
      });
    } catch (err) {
      console.warn(`⚠️ Falha ao preparar imagem do kit (${filePath}): ${err.message}`);
    }
  }
  return imageParts;
}

/**
 * Provedor prioritário para Kits via NVIDIA Build (Nemotron / VLM compatível OpenAI)
 */
async function enrichKitWithNvidia(skus, components, orientacao, imageFiles, promptBundle = null) {
  const nvidiaKey = String(process.env.NVIDIA_API_KEY || "").trim();
  if (!nvidiaKey) return null;

  const modelName = process.env.NVIDIA_MODEL || "nvidia/nemotron-3.5-super-vl-120b-a12b";
  console.log(`🟢 Gerando Kit via NVIDIA Build (${modelName})...`);

  const bundle =
    promptBundle ||
    getPromptBundleForContext(
      {
        sku: skus[0] || "",
        titulo_bruto: `${orientacao || ""} ${components.map((c) => c.titulo || "").join(" ")}`.trim(),
        modelo: components.map((c) => c.modelo || "").join(" ").trim(),
      },
      { isKit: true }
    );
  const imageParts = await buildKitImageParts(imageFiles, 3, 768, 80);
  const systemPrompt = bundle.system + "\n\nIMPORTANTE: Retorne APENAS o JSON puro sem formatação markdown ou código adicional.";
  const userPrompt = getKitUserPrompt(skus, components, orientacao, {
    hasImages: imageParts.length > 0,
  });
  const contentParts = [{ type: "text", text: userPrompt }, ...imageParts];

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
        temperature: 0.3,
      }),
    });

    const json = await res.json();
    let rawContent = json?.choices?.[0]?.message?.content || "";
    rawContent = rawContent.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
    if (rawContent) {
      const parsed = parseGeminiResponse(rawContent);
      if (parsed?.titulo_shopee && parsed?.descricao) {
        return {
          data: parsed,
          model: `nvidia/${modelName}`,
          provider: "NVIDIA Build",
          promptMeta: bundle,
        };
      }
    }
  } catch (err) {
    console.error("Erro na NVIDIA Build para Kit:", err.message);
  }
  return null;
}

/**
 * Fallback de alta velocidade para Kits via Groq / LLaMA / Qwen
 */
async function enrichKitWithGroq(skus, components, orientacao, imageFiles, promptBundle = null) {
  const groqKey = process.env.GROQ_API_KEY || process.env.LLAMA_API_KEY;
  if (!groqKey) return null;

  const modelName = process.env.GROQ_MODEL || "qwen/qwen3.8-27b";
  console.log(`🦙 Alternando para Groq (${modelName}) para o Kit...`);

  const bundle =
    promptBundle ||
    getPromptBundleForContext(
      {
        sku: skus[0] || "",
        titulo_bruto: `${orientacao || ""} ${components.map((c) => c.titulo || "").join(" ")}`.trim(),
        modelo: components.map((c) => c.modelo || "").join(" ").trim(),
      },
      { isKit: true }
    );
  const imageParts = await buildKitImageParts(imageFiles, 1, 256, 65);
  const systemPrompt = bundle.system + "\n\nIMPORTANTE: Retorne APENAS o JSON puro sem formatação markdown ou código adicional.";
  const userPrompt = getKitUserPrompt(skus, components, orientacao, {
    hasImages: imageParts.length > 0,
  });
  const contentParts = [{ type: "text", text: userPrompt }, ...imageParts];

  try {
    const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${groqKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: modelName,
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: contentParts },
        ],
        response_format: { type: "json_object" },
        max_tokens: 2000,
        temperature: 0.3,
      }),
    });

    const json = await res.json();
    const rawContent = json?.choices?.[0]?.message?.content;
    if (rawContent) {
      const parsed = parseGeminiResponse(rawContent);
      if (parsed?.titulo_shopee && parsed?.descricao) {
        return {
          data: parsed,
          model: `groq/${modelName}`,
          provider: "Groq / LLaMA",
          promptMeta: bundle,
        };
      }
    }
  } catch (err) {
    console.error("Erro no Groq para Kit:", err.message);
  }
  return null;
}
