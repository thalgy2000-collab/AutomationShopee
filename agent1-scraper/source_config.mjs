/**
 * agent1-scraper/source_config.mjs
 * Ponto único de configuração da cadeia de fontes de fotos do Peter Parker (Agente 1).
 */

import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(SCRIPT_DIR, "..");

function parseEnvList(rawVal, fallbackList) {
  if (!rawVal || typeof rawVal !== "string" || !rawVal.trim()) {
    return fallbackList;
  }
  return rawVal
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

export const SOURCE_MANIFEST_FILENAME = "fonte.json";

export const SOURCE_CONFIG = {
  // Ordem oficial de busca quando --fonte não força uma fonte específica
  sources: ["shopify", "mercadolivre"],

  shopify: {
    enabled: true,
    domains: [
      "https://brkfishing.com.br",
      "https://www.brkagro.com.br",
      "https://www.brkmotors.com.br",
    ],
  },

  mercadolivre: {
    // Pode ser desligado via variável de ambiente MERCADOLIVRE_ENABLED=false ou CLI --sem-mercadolivre
    enabled: process.env.MERCADOLIVRE_ENABLED !== "false",

    // Mapa local editável + cache persistente de descobertas do Magis5
    mapFile: resolve(SCRIPT_DIR, "mercadolivre_map.csv"),

    // Sessão e travas do Magis5 (compartilhada de forma segura sem derrubar o Wall-E)
    magis5EnvFile: resolve(PROJECT_ROOT, "agent3-rpa-magis5/.env"),
    magis5SessionFile: resolve(PROJECT_ROOT, "agent3-rpa-magis5/session.json"),
    magis5LockFile: resolve(PROJECT_ROOT, "agent2-enricher/.magis5_session.lock"),
    agentGlobalLockFile: resolve(PROJECT_ROOT, "agent2-enricher/.agent.lock"),
    magis5BaseUrl: process.env.MAGIS5_BASE_URL || "https://app.magis5.com.br",

    // Canais Mercado Livre da BRK no Magis5 (em ordem de prioridade)
    magis5Channels: [
      { id: "ml-738289f2b87f4f0892558d591454f31d", label: "BRK FILIAL (Oficial)" },
      { id: "ml-594c421a091a4546b9dda6762771322e", label: "BRK COMERCIO" },
      { id: "ml-47da6d90fc2f489c9f7d0acc61ca458c", label: "BRK MATRIZ" },
    ],

    // Lista estrita de nomes de loja/vendedor aceitos na página pública do Mercado Livre
    // Nota: o canal "BRK FILIAL (Oficial)" aparece publicamente no ML como Loja Oficial "Brk Fishing" (seller_id 1371188651)
    acceptedSellers: parseEnvList(process.env.ML_ACCEPTED_SELLERS, [
      "BRK FILIAL",
      "BRK FISHING",
      "BRK AGRO",
      "BRK MOTORS",
      "BRK COMERCIO",
      "BRK MATRIZ",
      "USEBRK",
    ]),
    acceptedSellerIds: parseEnvList(process.env.ML_ACCEPTED_SELLER_IDS, [
      "1371188651",
    ]).map((v) => String(v).trim()),

    // Regras de qualidade e limites de galeria
    minShortSidePx: Number(process.env.ML_MIN_SHORT_SIDE_PX) || 500,
    maxPhotosPerSku: Number(process.env.ML_MAX_PHOTOS_PER_SKU) || 9,
    minTitleSimilarity:
      process.env.ML_MIN_TITLE_SIMILARITY !== undefined
        ? Number(process.env.ML_MIN_TITLE_SIMILARITY)
        : 0.25,

    // Ritmo lento e proteção contra excesso de requisições
    pageDelayMs: Number(process.env.ML_PAGE_DELAY_MS) || 3500,
    backoffBaseMs: Number(process.env.ML_BACKOFF_BASE_MS) || 5000,
    maxPagesPerRun: Number(process.env.ML_MAX_PAGES_PER_RUN) || 25,
    navigationTimeoutMs: Number(process.env.ML_NAV_TIMEOUT_MS) || 35000,
    headless: process.env.ML_HEADLESS === "true",
  },
};

/**
 * Resolve quais fontes estão ativas para a execução atual.
 * @param {object} opts
 * @param {string|null} [opts.forcedSource] - "shopify" | "mercadolivre" | "auto" | null
 * @param {boolean} [opts.disableMercadoLivre] - true se --sem-mercadolivre
 * @returns {string[]} Lista ordenada de fontes ativas
 */
export function resolveActiveSources({ forcedSource = null, disableMercadoLivre = false } = {}) {
  const norm = String(forcedSource || "auto").trim().toLowerCase();

  if (norm === "shopify") {
    return ["shopify"];
  }
  if (norm === "mercadolivre" || norm === "ml") {
    if (disableMercadoLivre) {
      throw new Error("Conflito de parâmetros: --fonte mercadolivre não pode ser usado junto com --sem-mercadolivre.");
    }
    return ["mercadolivre"];
  }

  return SOURCE_CONFIG.sources.filter((src) => {
    if (src === "shopify") return SOURCE_CONFIG.shopify.enabled;
    if (src === "mercadolivre") {
      return SOURCE_CONFIG.mercadolivre.enabled && !disableMercadoLivre;
    }
    return false;
  });
}
