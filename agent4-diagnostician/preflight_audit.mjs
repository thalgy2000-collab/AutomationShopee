/**
 * preflight_audit.mjs — Gatekeeper Pré-Voo Determinístico (Sherlock Holmes • Agente 4)
 *
 * Executa ANTES do Checkpoint do Wall-E (order: 2.5) para auditar e autocorrigir
 * o JSON enriquecido pelo Mago (`agent2-enricher/produtos/<SKU>.json`):
 *  1. Título Shopee padronizado pelas regras @Analista (100c facas, 110c camisas, 120c geral) e zero vazamento de SKU/EAN;
 *  2. Código Sankhya numérico válido (4-7 dígitos, padrão 5) sincronizado dos CSVs locais;
 *  3. Preço regular > R$ 0 (recuperando de fonte.json / cache Shopify se ausente);
 *  4. Coerência física de dimensões e peso (ex.: varas de pesca 1P/2P/3P nunca com 25cm);
 *  5. Categoria oficial folha da Shopee validada;
 *  6. Existência real de fotos locais + sinalização de revisão de fotos (ambientadas / ML);
 *  7. Pré-checagem HTTP leve no Magis5 (via cookies de session.json, sem abrir navegador)
 *     para alertar caso o SKU já conste cadastrado no Magis5.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resolveCorrectShopeeCategory, validateProductStockAndWarehouse } from "./rules.mjs";
import { sanitizeSankhyaCode } from "../agent1-scraper/colorFilter.mjs";
import { extractParentSku, extractVariationSuffix } from "../agent2-enricher/grouping.mjs";
import { parseFlexibleCsv } from "../agent2-enricher/csv_utils.mjs";
import { sanitizeSeoTitle, auditSeoTitle } from "../agent2-enricher/seo_title_rules.mjs";
import {
  findLocalSourceManifestSync,
  enrichSkuIdentifiersFromLocalCsvs,
} from "../agent1-scraper/mercadolivre.mjs";
import { resolveAllProductImages } from "../agent3-rpa-magis5/src/image_resolver.mjs";
import { SHOPEE_MAX_TITLE_LENGTH } from "../agent3-rpa-magis5/src/config.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");
const PRODUTOS_DIR = path.join(ROOT_DIR, "agent2-enricher", "produtos");
const MAGIS5_SESSION_FILE = path.join(ROOT_DIR, "agent3-rpa-magis5", "session.json");

/**
 * Remove SKU/EAN vazado e padroniza o título segundo as regras @Analista (100/110/120 chars, sem cortar em 60).
 */
export function sanitizeAndClampShopeeTitle(rawTitle, sku, variations = [], context = {}) {
  const res = sanitizeSeoTitle(rawTitle, {
    ...context,
    sku,
    skus: [sku, ...(variations || []).map((v) => v?.sku).filter(Boolean)],
  });
  return {
    title: res.title,
    profile: res.profile,
    limits: res.limits,
    fixes: res.fixes,
  };
}

/**
 * Audita e corrige dimensões de embalagem incoerentes com a natureza física do produto.
 */
export function auditAndFixPhysicalDimensions(product) {
  const fixes = [];
  if (!product.medidas || typeof product.medidas !== "object") {
    product.medidas = {};
  }

  const m = product.medidas;
  let peso = Number(m.peso_kg ?? m.peso ?? product.peso_kg ?? 0.25);
  let comp = Number(m.comprimento_cm ?? m.comprimento ?? product.comprimento_cm ?? 25);
  let larg = Number(m.largura_cm ?? m.largura ?? product.largura_cm ?? 20);
  let alt = Number(m.altura_cm ?? m.altura ?? product.altura_cm ?? 5);

  if (!Number.isFinite(peso) || peso < 0.05) {
    peso = 0.25;
    fixes.push("Peso ajustado para mínimo seguro (0.25kg)");
  }
  if (!Number.isFinite(comp) || comp < 5) comp = 25;
  if (!Number.isFinite(larg) || larg < 5) larg = 18;
  if (!Number.isFinite(alt) || alt < 2) alt = 5;

  const titleStr = String(product.titulo_shopee || "").trim();
  const catStr = String(product.categoria_sugerida || "");
  const identityText = `${titleStr} ${catStr}`.toLowerCase();
  const fullText = `${identityText} ${product.modelo || ""} ${product.descricao || ""}`.toLowerCase();

  const isSupportOnly = /suporte|porta\s*vara|salva\s*vara|capa\s*para\s*vara/i.test(identityText);
  const isNonRodLead = /^(?:isca|anzol|linha|girador|snap|chumbada|boia|alicate|estojo|bolsa|camisa|camiseta|baby\s*look|bon[eé]|bota|botina|faca|canivete|cutelo|molinete|carretilha)\b/i.test(titleStr);
  const isRod =
    !isSupportOnly &&
    !isNonRodLead &&
    (catStr.includes("Varas") || /^(?:kit\s+|combo\s+)?vara\b/i.test(titleStr));
  const hasReelInKit =
    /\bmolinete\b|\bcarretilha\b/i.test(identityText) && /\bkit\b|\bcombo\b|\+/i.test(identityText);

  if (isRod) {
    const isTelescopic = /telesc[oó]pic/i.test(fullText);
    const is3PlusParts = /\b[345]\s*p(?:artes|ts?)?\b|\b[345]\s*sec/i.test(fullText);
    const is2Parts = /\b2\s*p(?:artes|ts?)?\b|\bduas\s*partes\b/i.test(fullText);

    let minComp = 95;
    if (isTelescopic) minComp = 65;
    else if (is3PlusParts) minComp = 85;
    else if (is2Parts) minComp = 98;
    else minComp = 150; // inteiriça 1P

    if (comp < minComp) {
      const oldComp = comp;
      comp = minComp;
      larg = Math.max(larg, hasReelInKit ? 14 : 8);
      alt = Math.max(alt, hasReelInKit ? 12 : 8);
      fixes.push(`Comprimento de embalagem ajustado para vara de pesca (${oldComp}cm → ${comp}cm)`);
    }
    const minRodWeight = hasReelInKit ? 0.55 : 0.35;
    if (peso < minRodWeight) {
      peso = minRodWeight;
      fixes.push(`Peso ajustado para kit/vara de pesca (${peso}kg)`);
    }
  }

  m.peso_kg = Number(peso.toFixed(3));
  m.comprimento_cm = Math.round(comp);
  m.largura_cm = Math.round(larg);
  m.altura_cm = Math.round(alt);

  product.peso_kg = m.peso_kg;
  product.comprimento_cm = m.comprimento_cm;
  product.largura_cm = m.largura_cm;
  product.altura_cm = m.altura_cm;

  return fixes;
}

/**
 * Consulta leve via HTTP (usando cookies do session.json do Magis5, sem abrir Chromium)
 * para verificar se o SKU (ou seu código Sankhya numérico) já consta publicado
 * ou salvo como rascunho local ("Não publicado") no Magis5.
 */
export async function checkSkuAlreadyInMagis5Light(sku, codSankhyaOrOptions = null, maybeOptions = {}) {
  try {
    const opts =
      codSankhyaOrOptions && typeof codSankhyaOrOptions === "object"
        ? codSankhyaOrOptions
        : maybeOptions || {};
    const rawCodSankhya =
      typeof codSankhyaOrOptions === "object"
        ? codSankhyaOrOptions?.codSankhya
        : codSankhyaOrOptions;

    let cookieHeader = opts.cookieHeader || "";
    if (!cookieHeader) {
      if (!fs.existsSync(MAGIS5_SESSION_FILE)) return { checked: false, exists: false };
      const session = JSON.parse(fs.readFileSync(MAGIS5_SESSION_FILE, "utf8"));
      const cookies = Array.isArray(session?.cookies) ? session.cookies : [];
      const magisCookies = cookies.filter((c) => /magis5\.com\.br$/i.test(String(c.domain || "")));
      if (magisCookies.length === 0) return { checked: false, exists: false };
      cookieHeader = magisCookies.map((c) => `${c.name}=${c.value}`).join("; ");
    }

    const fetchImpl = typeof opts.fetchImpl === "function" ? opts.fetchImpl : fetch;
    const cleanSku = String(sku || "").trim().toUpperCase();
    const cleanCodSankhya = sanitizeSankhyaCode(rawCodSankhya) || String(rawCodSankhya || "").trim();
    const queryTerms = Array.from(
      new Set([cleanSku, /^\d+$/.test(cleanCodSankhya) ? cleanCodSankhya : ""].filter(Boolean))
    );

    if (queryTerms.length === 0) return { checked: false, exists: false };

    let anyChecked = false;
    for (const term of queryTerms) {
      const resp = await fetchImpl("https://app.magis5.com.br/ordermanagement/channel/all", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          Cookie: cookieHeader,
        },
        body: JSON.stringify({
          descriptionProvider: "",
          description: "",
          categoryId: "0",
          subCategoryId: "0",
          business: "",
          advertisement: "",
          freight: "-1",
          shippingMode: "",
          channels: [],
          status: "",
          ean: "",
          qtySalesFrom: "",
          qtySalesTo: "",
          sku: term,
          findSkuBy: "productSku",
          updatePriceByInterface: "-1",
          isPromotionalPrice: "-1",
          page: 1,
          limit: 10,
        }),
        signal: AbortSignal.timeout(3500),
      });

      if (!resp.ok) continue;
      anyChecked = true;
      const data = await resp.json().catch(() => null);
      const rows = Array.isArray(data?.list?.[0]) ? data.list[0] : [];

      const shopeeHit = rows.find((r) => /shopee/i.test(String(r?.channel || "")));
      if (shopeeHit) {
        return {
          checked: true,
          exists: true,
          channel: shopeeHit.channel,
          status: shopeeHit.status || shopeeHit.channelStatus || "cadastrado",
          matchedBy: term === cleanCodSankhya ? "cod_sankhya" : "sku",
        };
      }

      const localDraftHit = rows.find((r) => {
        const ch = String(r?.channel || "").trim();
        const st = String(r?.status || r?.channelStatus || "").trim();
        return (
          /n[ãa]o\s*publicado|rascunho/i.test(`${ch} ${st}`) ||
          !ch ||
          /^(?:magis5|local|interno)$/i.test(ch)
        );
      });
      if (localDraftHit) {
        return {
          checked: true,
          exists: true,
          channel: localDraftHit.channel || "Magis5 (Local)",
          status: localDraftHit.status || localDraftHit.channelStatus || "Não publicado",
          matchedBy: term === cleanCodSankhya ? "cod_sankhya" : "sku",
        };
      }
    }

    return { checked: anyChecked, exists: false };
  } catch {
    return { checked: false, exists: false };
  }
}

/**
 * Executa a auditoria pré-voo completa de um único SKU.
 */
export async function runPreflightAuditForSku(sku) {
  const cleanSku = String(sku || "").trim();
  const withoutChannel = cleanSku.replace(/_(?:FULL|PADRAO|PADRÃO|STANDARD|SHOPEE|ML|MAGIS5|BRK|OUT|OUTLET)$/i, "");
  const parentSku = extractParentSku(cleanSku);
  const candidateFiles = Array.from(new Set([cleanSku, parentSku, withoutChannel].filter(Boolean)));
  const prodPath =
    candidateFiles.map((c) => path.join(PRODUTOS_DIR, `${c}.json`)).find((p) => fs.existsSync(p)) ||
    path.join(PRODUTOS_DIR, `${parentSku || cleanSku}.json`);

  if (!fs.existsSync(prodPath)) {
    return {
      sku: cleanSku,
      valid: false,
      errors: [`JSON enriquecido não encontrado (${cleanSku}.json)`],
      warnings: [],
      autoFixes: [],
    };
  }

  const product = JSON.parse(fs.readFileSync(prodPath, "utf8"));
  const autoFixes = [];
  const warnings = [];
  const errors = [];
  let modified = false;

  // 1. Título Shopee (regras @Analista — sem SKU/EAN e respeitando teto do perfil 100/110/120)
  const titleRes = sanitizeAndClampShopeeTitle(
    product.titulo_shopee || product.titulo || "",
    cleanSku,
    [...(product.sku ? [{ sku: product.sku }] : []), ...(product.variacoes || [])],
    product
  );
  if (titleRes.fixes.length > 0) {
    product.titulo_shopee = titleRes.title;
    autoFixes.push(...titleRes.fixes);
    modified = true;
  }
  const seoTitleAudit = auditSeoTitle(product.titulo_shopee || "", product);
  product.seo_titulo_auditoria = {
    perfil: seoTitleAudit.profile,
    caracteres: seoTitleAudit.length,
    faixa_ideal: `${seoTitleAudit.limits.minIdeal}-${seoTitleAudit.limits.maxIdeal}`,
    teto_maximo: seoTitleAudit.limits.maxHard,
    aprovado: seoTitleAudit.passed,
    erros: seoTitleAudit.errors,
    avisos: seoTitleAudit.warnings,
    referencia: seoTitleAudit.reference,
  };
  for (const seoIssue of [...(seoTitleAudit.errors || []), ...(seoTitleAudit.warnings || [])]) {
    warnings.push(`[SEO @Analista] ${seoIssue}`);
  }
  if (!product.titulo_shopee || product.titulo_shopee.trim().length < 15) {
    errors.push(`Título Shopee muito curto ou ausente ("${product.titulo_shopee || ""}")`);
  }

  // 2. Código Sankhya (recupera de CSVs locais caso esteja ausente)
  const validSankhya = sanitizeSankhyaCode(product.cod_sankhya);
  if (!validSankhya) {
    try {
      const localIds = await enrichSkuIdentifiersFromLocalCsvs(cleanSku, { sku: cleanSku });
      const candidateCode = (localIds?.codSankhyaList || [])
        .map((c) => sanitizeSankhyaCode(c))
        .find(Boolean);
      if (candidateCode) {
        product.cod_sankhya = candidateCode;
        autoFixes.push(`Código Sankhya vinculado automaticamente (${candidateCode})`);
        modified = true;
      } else {
        warnings.push("Código Sankhya (5 dígitos) não localizado nos lotes locais");
      }
    } catch {
      warnings.push("Código Sankhya não validado");
    }
  } else if (product.cod_sankhya !== validSankhya) {
    product.cod_sankhya = validSankhya;
    modified = true;
  }

  // 3. Categoria Shopee Oficial (folha válida + coerência adulto vs. infantil)
  const currentCat = String(product.categoria_sugerida || "").trim();
  const resolvedCat = resolveCorrectShopeeCategory(product);
  const isModaInfantilCat = /moda\s+infantil|roupas?\s+infantis/i.test(currentCat);
  const skuWithoutChannel = String(withoutChannel || cleanSku).trim().toUpperCase();
  const identityTextForCat = `${product.titulo_shopee || ""} ${product.modelo || ""}`;
  const isGenuineInfantilText =
    /\binfantil\b|\binfantis\b|\bcrian[çc]a\b|\bkids\b|\bjuvenil\b|\bmenino\b|\bmenina\b/i.test(identityTextForCat);
  const isGenuineInfantilSku = /^CI\d|[_-]INF(?:[_-]|$)|(?:^C0\d+|^FUSION\d+|^CAX\d+)I$/i.test(skuWithoutChannel);
  const isAdultMismatch =
    isModaInfantilCat &&
    !isGenuineInfantilText &&
    !isGenuineInfantilSku &&
    /Roupas (?:Masculinas|Femininas)/i.test(String(resolvedCat || ""));

  if (
    resolvedCat &&
    (!currentCat ||
      !currentCat.includes(">") ||
      /^Esportes e Lazer$/i.test(currentCat) ||
      currentCat === "Não informada" ||
      isAdultMismatch)
  ) {
    product.categoria_sugerida = resolvedCat;
    autoFixes.push(
      isAdultMismatch
        ? `Categoria corrigida de "${currentCat}" para "${resolvedCat}" (peça adulta)`
        : `Categoria ajustada para folha oficial: "${resolvedCat}"`
    );
    modified = true;
  }

  // 4. Preço Regular (> R$ 0)
  let regularPrice = Number(
    product.preco?.preco_sem_promocao ?? product.preco?.preco_atual ?? product.preco ?? 0
  );
  if (!Number.isFinite(regularPrice) || regularPrice <= 0) {
    const manifest = findLocalSourceManifestSync(cleanSku, product.parent_sku || cleanSku);
    const manifestPrice = Number(manifest?.data?.preco?.preco_sem_promocao || 0);
    if (manifestPrice > 0) {
      product.preco = manifest.data.preco;
      if (product.status === "aguardando_preco") product.status = "enriched";
      regularPrice = manifestPrice;
      autoFixes.push(`Preço oficial R$ ${manifestPrice.toFixed(2)} recuperado de fonte.json`);
      modified = true;
    }
  }
  if (!Number.isFinite(regularPrice) || regularPrice <= 0) {
    errors.push("Preço regular ausente ou zerado — informe o preço antes de publicar");
  }

  // 4.5. Sincronizar grade de variações e preencher códigos Sankhya ausentes a partir dos CSVs locais
  const collectLocalCsvCandidates = () => {
    const csvCandidates = [];
    const activeBatchPath = path.join(ROOT_DIR, "agent2-enricher", ".active_batch.json");
    if (fs.existsSync(activeBatchPath)) {
      try {
        const ab = JSON.parse(fs.readFileSync(activeBatchPath, "utf8"));
        if (ab?.path) {
          const absAb = path.isAbsolute(ab.path) ? ab.path : path.resolve(ROOT_DIR, ab.path);
          if (fs.existsSync(absAb) && /\.csv$/i.test(absAb)) csvCandidates.push(absAb);
        }
      } catch {}
    }
    const lotePath = path.join(ROOT_DIR, "agent1-scraper", "lote_d1fae5.csv");
    if (fs.existsSync(lotePath) && !csvCandidates.includes(lotePath)) csvCandidates.push(lotePath);

    const uploadCsvs = [];
    for (const upDir of [path.join(ROOT_DIR, "uploads"), path.join(ROOT_DIR, "agent1-scraper", "uploads")]) {
      if (!fs.existsSync(upDir)) continue;
      for (const fname of fs.readdirSync(upDir)) {
        if (!/\.csv$/i.test(fname)) continue;
        const full = path.join(upDir, fname);
        try {
          const st = fs.statSync(full);
          if (st.isFile()) uploadCsvs.push({ full, mtimeMs: st.mtimeMs });
        } catch {}
      }
    }
    uploadCsvs.sort((a, b) => b.mtimeMs - a.mtimeMs);
    for (const u of uploadCsvs.slice(0, 40)) {
      if (!csvCandidates.includes(u.full)) csvCandidates.push(u.full);
    }
    return csvCandidates;
  };

  const shirtTargetKey = String(parentSku || withoutChannel || cleanSku).trim().toUpperCase();
  const isShirtForVarSync =
    /camisa|camiseta|blusa|vestu[aá]rio|moda/i.test(String(product.categoria_sugerida || "")) ||
    /^(?:C0\d|CAX|FUSION|CBT|CMB|APC|ADV|HYB|CCP)/i.test(shirtTargetKey) ||
    /\b(?:camisa|camiseta|baby\s*look|manga\s*(?:longa|curta)|regata|polo)\b/i.test(String(product.titulo_shopee || ""));

  if (isShirtForVarSync && (!Array.isArray(product.variacoes) || product.variacoes.length === 0)) {
    try {
      const csvCandidates = collectLocalCsvCandidates();
      for (const csvPath of csvCandidates) {
        const rawCsv = fs.readFileSync(csvPath, "utf8");
        if (!rawCsv || !rawCsv.toUpperCase().includes(shirtTargetKey)) continue;
        const rows = parseFlexibleCsv(rawCsv);
        const syncedVars = [];
        const seenVarNames = new Set();

        for (const row of rows) {
          const rSku = String(row.sku || row.SKU || row.Referencia || row.referencia || "").trim();
          const rTitle = String(row.titulo_bruto || row.DESCRPROD || row.descricao || "").trim();
          const rCod = sanitizeSankhyaCode(row.cod_sankhya || row.CODPROD || row.codprod || row["Código Sankhya"] || "");
          if (!rSku || !rCod) continue;

          const rParent = extractParentSku(rSku, rTitle).toUpperCase();
          if (rParent !== shirtTargetKey) continue;

          const varName = (extractVariationSuffix(rSku, rTitle) || "").trim();
          if (!varName || seenVarNames.has(varName)) continue;
          seenVarNames.add(varName);

          syncedVars.push({
            sku: rSku.toUpperCase(),
            cod_sankhya: rCod,
            nome: varName,
            preco_sem_promocao: regularPrice > 0 ? regularPrice : null,
            preco_com_promocao: product.preco?.preco_com_promocao ?? null,
            preco_atual: product.preco?.preco_atual ?? (regularPrice > 0 ? regularPrice : null),
            em_promocao: Boolean(product.preco?.em_promocao),
            desconto_percentual: product.preco?.desconto_percentual ?? 0,
            imagens: Array.isArray(product.imagens) && product.imagens.length > 0 ? [product.imagens[0]] : [],
          });
        }

        if (syncedVars.length >= 2) {
          product.variacoes = syncedVars;
          product.is_parent = true;
          product.cod_sankhya = sanitizeSankhyaCode(product.cod_sankhya) || syncedVars[0].cod_sankhya;
          autoFixes.push(`Grade de variações sincronizada (${syncedVars.map((v) => v.nome).join(", ")})`);
          modified = true;
          break;
        }
      }
    } catch {
      // Falha ao ler CSV não bloqueia pré-voo
    }
  } else if (
    Array.isArray(product.variacoes) &&
    product.variacoes.length > 0 &&
    product.variacoes.some((v) => !sanitizeSankhyaCode(v?.cod_sankhya))
  ) {
    try {
      const csvCandidates = collectLocalCsvCandidates();
      const missingVarSkus = new Set(
        product.variacoes
          .filter((v) => !sanitizeSankhyaCode(v?.cod_sankhya))
          .map((v) => String(v?.sku || "").trim().toUpperCase())
          .filter(Boolean)
      );
      const skuToCod = new Map();

      for (const csvPath of csvCandidates) {
        if (missingVarSkus.size === 0) break;
        const rawCsv = fs.readFileSync(csvPath, "utf8");
        if (!rawCsv || !rawCsv.toUpperCase().includes(shirtTargetKey)) continue;
        const rows = parseFlexibleCsv(rawCsv);
        for (const row of rows) {
          const rSku = String(row.sku || row.SKU || row.Referencia || row.referencia || "").trim().toUpperCase();
          const rCod = sanitizeSankhyaCode(row.cod_sankhya || row.CODPROD || row.codprod || row["Código Sankhya"] || "");
          if (rSku && rCod && !skuToCod.has(rSku)) {
            skuToCod.set(rSku, rCod);
          }
        }
        if ([...missingVarSkus].every((s) => skuToCod.has(s))) break;
      }

      const filledList = [];
      for (const v of product.variacoes) {
        if (sanitizeSankhyaCode(v?.cod_sankhya)) continue;
        const vSku = String(v?.sku || "").trim().toUpperCase();
        const foundCod = skuToCod.get(vSku);
        if (foundCod) {
          v.cod_sankhya = foundCod;
          filledList.push(`${vSku}:${foundCod}`);
        }
      }

      if (filledList.length > 0) {
        if (!sanitizeSankhyaCode(product.cod_sankhya)) {
          product.cod_sankhya = sanitizeSankhyaCode(product.variacoes[0]?.cod_sankhya) || product.cod_sankhya;
        }
        autoFixes.push(`Códigos Sankhya preenchidos nas variações (${filledList.join(", ")})`);
        modified = true;
      }
    } catch {
      // Falha ao ler CSV não bloqueia pré-voo
    }
  }

  // 5. Descrição mínima
  if (!product.descricao || String(product.descricao).trim().length < 50) {
    errors.push("Descrição técnica ausente ou menor que 50 caracteres");
  }

  // 6. Coerência física de dimensões e peso + inteiros em atributos
  const dimFixes = auditAndFixPhysicalDimensions(product);
  if (dimFixes.length > 0) {
    autoFixes.push(...dimFixes);
    modified = true;
  }

  if (product.atributos && typeof product.atributos === "object") {
    for (const intKey of ["quantidade_por_pacote", "quantidade_da_embalagem"]) {
      if (product.atributos[intKey] !== undefined) {
        const cleanInt = parseInt(String(product.atributos[intKey]).replace(/\D/g, ""), 10) || 1;
        if (product.atributos[intKey] !== cleanInt) {
          product.atributos[intKey] = cleanInt;
          modified = true;
        }
      }
    }
  }

  // 7. Estoque / Depósito (caso tenha campos do Sonic)
  const stockErr = validateProductStockAndWarehouse(product);
  if (stockErr) {
    errors.push(stockErr);
  }

  // 8. Fotos locais e revisão de origem (ambientada / Mercado Livre)
  const resolvedImages = resolveAllProductImages(product);
  if (resolvedImages.length === 0) {
    errors.push("Nenhuma foto válida encontrada em disco para o SKU");
  }

  const localManifest = findLocalSourceManifestSync(cleanSku, product.parent_sku || cleanSku);
  const photoReviewNeeded = Boolean(localManifest?.data?.revisarFotos);
  const photoReviewReason =
    localManifest?.data?.avisoTitulo ||
    (localManifest?.data?.fonte === "mercadolivre"
      ? `Fotos vindas do Mercado Livre (${localManifest?.data?.itemId || "BRK"}) — confira se há infográficos/tabelas no card`
      : photoReviewNeeded
      ? "Contém foto ambientada — confira a seleção de fotos no card"
      : null);

  if (photoReviewNeeded && photoReviewReason) {
    warnings.push(photoReviewReason);
  }

  // 9. Checagem rápida de duplicidade nos canais publicados / rascunhos locais do Magis5
  const magisDup = await checkSkuAlreadyInMagis5Light(cleanSku, product.cod_sankhya);
  if (magisDup.exists) {
    warnings.push(
      `SKU já consta no canal "${magisDup.channel}" (${magisDup.status}) no Magis5 — verifique antes de criar novo rascunho`
    );
  }

  const auditSummary = {
    auditedAt: new Date().toISOString(),
    valid: errors.length === 0,
    autoFixes,
    warnings,
    errors,
    photoCount: resolvedImages.length,
    photoReviewNeeded,
    photoReviewReason,
    alreadyInMagis5: Boolean(magisDup.exists),
    magisChannel: magisDup.channel || null,
    regularPrice: regularPrice > 0 ? regularPrice : null,
    titleLength: (product.titulo_shopee || "").length,
  };

  product.sherlock_audit = auditSummary;
  const tmpPath = `${prodPath}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(product, null, 2), "utf8");
  fs.renameSync(tmpPath, prodPath);

  return {
    sku: cleanSku,
    ...auditSummary,
    modified,
  };
}

// Execução via CLI: node preflight_audit.mjs --sku <SKU>
const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectRun) {
  const args = process.argv.slice(2);
  let targetSku = null;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--sku" && args[i + 1]) {
      targetSku = args[i + 1].trim();
      i++;
    }
  }

  if (!targetSku) {
    console.error("Uso: node preflight_audit.mjs --sku <SKU>");
    process.exit(1);
  }

  runPreflightAuditForSku(targetSku)
    .then((res) => {
      console.log(`🔍 [Sherlock Pré-Voo] SKU ${res.sku}: ${res.valid ? "APROVADO" : "REPROVADO"}`);
      for (const f of res.autoFixes) console.log(`  🔧 Auto-ajuste: ${f}`);
      for (const w of res.warnings) console.log(`  ⚠️ Alerta: ${w}`);
      for (const e of res.errors) console.error(`  ❌ Erro impeditivo: ${e}`);
      console.log(`AGENT4_PREFLIGHT_RESULT ${JSON.stringify(res)}`);
      process.exit(res.valid ? 0 : 2);
    })
    .catch((err) => {
      console.error(`❌ Erro fatal na auditoria pré-voo de ${targetSku}:`, err.message);
      process.exit(1);
    });
}
