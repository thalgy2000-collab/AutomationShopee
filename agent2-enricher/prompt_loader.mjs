/**
 * prompt_loader.mjs — Loader modular de prompts por família de produto
 *
 * Compõe prompts em 2 camadas a partir de `prompts/catalog/`:
 *   Prompt Final = _base/v1.md + <familia>/v1.md (+ kits/v1.md quando for kit)
 *
 * Mantém cache em memória invalidado por `mtimeMs` e gera `promptHash` SHA-256
 * (16 chars hex) para rastreabilidade em todos os provedores de IA.
 */

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { getCategoryRule, normalizeText } from "./category_rules.mjs";
import { detectSeoTitleProfile, isCottonShirtForSeo } from "./seo_title_rules.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CATALOG_PROMPTS_DIR = path.resolve(__dirname, "..", "prompts", "catalog");

export const PROMPT_FAMILIES = [
  "camisas_uv",
  "camisetas_algodao",
  "pesca",
  "cutelaria_facas",
  "acessorios_vestuario",
  "casa_viagem_outdoor",
  "geral",
];

const VALID_FAMILIES_SET = new Set(PROMPT_FAMILIES);
const PESCA_RULE_IDS = new Set([
  "iscas",
  "varas_pesca",
  "anzois",
  "luvas_protecao_pesca",
  "jardineiras_waders_pesca",
]);
const ACESSORIOS_RULE_IDS = new Set([
  "bandanas_bones",
  "manguito",
  "oculos",
  "calcados",
]);
const CASA_OUTDOOR_RULE_IDS = new Set([
  "almofada",
  "capa_mala",
  "bastoes_camping_trilha",
  "geladeiras_fontes_coolers",
]);

const bundleCache = new Map();

/**
 * Resolve de forma determinística a família modular de prompt para um produto.
 * Reutiliza category_rules.mjs e seo_title_rules.mjs sem importar schemas.mjs (evita ciclo).
 *
 * @param {object} context - { sku, titulo_bruto, titulo_shopee, title, modelo, categoria_sugerida, categoria }
 * @returns {string} Uma das famílias em PROMPT_FAMILIES
 */
export function resolvePromptFamily(context = {}) {
  const ctx = context && typeof context === "object" ? context : {};
  const combinedTitle = [ctx.titulo_shopee || ctx.title || "", ctx.titulo_bruto || ""]
    .map((v) => String(v || "").trim())
    .filter(Boolean)
    .join(" ");
  const modelo = String(ctx.modelo || "").trim();
  const sku = String(ctx.sku || ctx.parentSku || "").trim();
  const cat = String(ctx.categoria_sugerida || ctx.categoria || "").trim();

  const rule = getCategoryRule({
    titulo_shopee: combinedTitle,
    modelo,
    sku,
  });

  if (rule) {
    if (rule.id === "camisas") {
      return isCottonShirtForSeo({ ...ctx, titulo_shopee: combinedTitle })
        ? "camisetas_algodao"
        : "camisas_uv";
    }
    if (PESCA_RULE_IDS.has(rule.id)) {
      return "pesca";
    }
    if (rule.id === "cutelaria_facas") {
      return "cutelaria_facas";
    }
    if (ACESSORIOS_RULE_IDS.has(rule.id)) {
      return "acessorios_vestuario";
    }
    if (CASA_OUTDOOR_RULE_IDS.has(rule.id)) {
      return "casa_viagem_outdoor";
    }
  }

  // Fallback quando getCategoryRule() retorna null
  const profile = detectSeoTitleProfile({
    ...ctx,
    titulo_shopee: ctx.titulo_shopee || ctx.title || "",
    titulo_bruto: ctx.titulo_bruto || "",
    modelo,
    sku,
    categoria_sugerida: cat,
  });

  if (profile === "camisa_algodao") return "camisetas_algodao";
  if (profile === "camisa_uv") return "camisas_uv";
  if (profile === "faca") return "cutelaria_facas";
  if (profile === "bandana" || profile === "bone") return "acessorios_vestuario";
  if (profile === "copo") return "casa_viagem_outdoor";

  const normText = normalizeText(`${combinedTitle} ${modelo} ${cat}`);
  const normCat = normalizeText(cat);

  if (
    /\b(?:copo\s*termic|garrafa\s*termic|coleira|guia\s+para\s+caes|peitoral|pet|cachorro|caes)\b/i.test(normText) ||
    /garrafas?\s+e\s+copos\s+termicos|animais\s+domesticos/i.test(normCat)
  ) {
    return "casa_viagem_outdoor";
  }

  if (
    /\b(?:linha\s*(?:de\s*)?pesca|multifilamento|monofilamento|fluorcarbono|carretilha|molinete|pescaria|pesca)\b/i.test(normText) ||
    /\bpescaria\b/i.test(normCat)
  ) {
    return "pesca";
  }

  return "geral";
}

function getFileMtimeMs(filePath) {
  return fs.statSync(filePath).mtimeMs;
}

/**
 * Carrega e compõe o prompt modular de uma família, com cache invalidado por mtimeMs.
 *
 * @param {string} family - Família alvo (fallback seguro para "geral")
 * @param {object} [options] - { isKit: boolean }
 * @returns {{ system: string, promptId: string, promptVersion: string, promptHash: string, family: string }}
 */
export function loadPromptBundle(family = "geral", options = {}) {
  const safeFamily = VALID_FAMILIES_SET.has(family) ? family : "geral";
  const isKit = Boolean(options?.isKit);
  const cacheKey = `${safeFamily}|kit:${isKit}`;

  const files = [
    path.join(CATALOG_PROMPTS_DIR, "_base", "v1.md"),
    path.join(CATALOG_PROMPTS_DIR, safeFamily, "v1.md"),
  ];
  if (isKit) {
    files.push(path.join(CATALOG_PROMPTS_DIR, "kits", "v1.md"));
  }

  const mtimes = files.map((filePath) => getFileMtimeMs(filePath));
  const cached = bundleCache.get(cacheKey);
  if (
    cached &&
    cached.mtimes.length === mtimes.length &&
    cached.mtimes.every((t, idx) => t === mtimes[idx])
  ) {
    return cached.bundle;
  }

  const parts = files.map((filePath) => fs.readFileSync(filePath, "utf8").trim());
  const system = parts.join("\n\n---\n\n");
  const promptHash = crypto.createHash("sha256").update(system, "utf8").digest("hex").slice(0, 16);
  const promptId = isKit ? `catalog_kits_${safeFamily}_v1` : `catalog_${safeFamily}_v1`;
  const promptVersion = "v1";

  const bundle = {
    system,
    promptId,
    promptVersion,
    promptHash,
    family: safeFamily,
  };

  bundleCache.set(cacheKey, { mtimes, bundle });
  return bundle;
}

/**
 * Resolve a família a partir do contexto do produto e carrega o bundle correspondente.
 */
export function getPromptBundleForContext(context = {}, options = {}) {
  const family = resolvePromptFamily(context);
  return loadPromptBundle(family, options);
}
