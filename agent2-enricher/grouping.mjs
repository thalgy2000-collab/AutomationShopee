/**
 * grouping.mjs — Lógica de Agrupamento por Código Pai e Variações
 *
 * Agrupa SKUs filhos em um Produto Pai único com base no sufixo do SKU ou especificação no título.
 * Ex: BONNIE95_SAKURAP, BONNIE95_MATT -> Pai: BONNIE95, Variações: SAKURAP, MATT.
 * Ex: C02846BLP_FULL, C02846BLM_FULL, C02846BLG_FULL -> Pai: C02846BL, Variações: P, M, G.
 */

/**
 * Extrai o Código Pai a partir do SKU e do título opcional.
 *
 * @param {string} sku - SKU do produto
 * @param {string} [rawTitle] - Título original do produto para desambiguação
 * @returns {string} Código pai
 */
const GENERIC_TYPE_PREFIXES = new Set([
  "LUVA", "LUVAS", "ISCA", "ISCAS", "FACA", "FACAS", "BONE", "BONES",
  "BOTA", "BOTAS", "VARA", "VARAS", "LINHA", "LINHAS", "ANZOL", "ANZOIS",
  "KIT", "KITS", "CAPA", "CAPAS", "CALCA", "CALCAS", "OCULOS", "JARD",
  "MANG", "BOLSA", "BOLSAS", "CHUMBO", "SNAP", "BOIA", "REDE", "ALICATE",
]);

const HARD_GEAR_TITLE_RE =
  /\b(VARA|CARRETILHA|MOLINETE|ISCA|LINHA|ANZOL|GARATEIA|GARATÉIA|CHUMBADA|BOIA|BÓIA|ALICATE|BARRACA|FOGAREIRO|CADEIRA|MESA|CAIAQUE|MOTOR|SONAR|LANTERNA|FACA|CANIVETE|CHAIRA|CUTELO|ESTOJO|MALETA|BALANCA|BALANÇA|PASSAGUA|PASSAGUÁ)\b/i;

const APPAREL_TITLE_RE =
  /\b(CAMISA|CAMISETA|BABY\s*LOOK|BLUSA|REGATA|POLO|MOLETOM|JAQUETA|CALCA|CALÇA|BERMUDA|SHORTS|JARDINEIRA|MACACAO|MACACÃO|VESTIDO|CROPPED|COLETE)\b/i;

const APPAREL_SKU_PREFIX_RE =
  /^(?:C[A-Z]{0,5}|OC|ADV|FUSION|HYB|DRY|UV|REG|RAGLAN|MOLETOM|JARD|SM|BLUSA|CAMISA|POLO)$/i;

function isGluedApparelSizeSku(baseCode, _sizeSuffix, rawTitle = "") {
  if (!baseCode || baseCode.length < 3) return false;
  const title = String(rawTitle || "").trim();
  const hasExplicitSizeTag = /-\s*TAMANHOS?\s*:/i.test(title);

  if (title && HARD_GEAR_TITLE_RE.test(title) && !hasExplicitSizeTag) {
    return false;
  }
  if (hasExplicitSizeTag || (title && APPAREL_TITLE_RE.test(title))) {
    return true;
  }
  if (/(?:BL|FEM|MASC)$/i.test(baseCode)) {
    return true;
  }
  const alphaPrefix = baseCode.replace(/\d+(?:BL|I|FEM|MASC)?$/i, "");
  return Boolean(alphaPrefix && APPAREL_SKU_PREFIX_RE.test(alphaPrefix));
}

export function extractParentSku(sku, rawTitle = "") {
  if (!sku) return "";
  const cleanSku = sku.trim();

  // Regra 0: tamanhos duplos de calçados (ex: COLTAZUL_37_38 -> COLTAZUL, BRAVEAZUL_39_40 -> BRAVEAZUL)
  if (/_\d+_\d+$/.test(cleanSku)) {
    return cleanSku.replace(/_\d+_\d+$/, "");
  }

  // Regra 1: remove sufixo de canal/fulfillment antes de analisar vestuário (ex: _FULL, _PADRAO, _SHOPEE, _ML, _MAGIS5, _BRK, _OUT, _OUTLET)
  const skuWithoutChannel = cleanSku.replace(/_(?:FULL|PADRAO|PADRÃO|STANDARD|SHOPEE|ML|MAGIS5|BRK|OUT|OUTLET)$/i, "");

  // Regra 2: vestuário com tamanho colado diretamente após o código numérico ou após modificador (BL, I, FEM, MASC)
  // Ex: C02846BLG_FULL -> skuWithoutChannel: C02846BLG -> Pai: C02846BL
  // Ex: C02830P_FULL -> skuWithoutChannel: C02830P -> Pai: C02830
  // Ex: C02820BLPP -> Pai: C02820BL
  // Protege equipamentos (ex: ATTACK561M, VENATOR601M) cujo "M"/"P"/"G" indica potência/ação e não tamanho de roupa.
  if (!skuWithoutChannel.toUpperCase().startsWith("VP")) {
    const sizeMatch = skuWithoutChannel.match(/^([A-Za-z0-9]*\d+(?:BL|I|FEM|MASC)?)(G[1-5]|XXG|EXG|EGG|XG|EG|GG|PP|[PMG])$/i);
    if (sizeMatch && isGluedApparelSizeSku(sizeMatch[1], sizeMatch[2], rawTitle)) {
      return sizeMatch[1];
    }
  }

  // Regra 2b: Se o título tem TAMANHO explícito e o SKU termina com o tamanho (ou tamanho_FULL)
  if (rawTitle) {
    const titleSizeMatch = rawTitle.match(/-\s*TAMANHOS?\s*:\s*([A-Za-z0-9/]+)/i);
    if (titleSizeMatch) {
      const sizeStr = titleSizeMatch[1].trim();
      const escapedSize = sizeStr.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const regexEnding = new RegExp(`[-_]?${escapedSize}(?:_(?:FULL|PADRAO|PADRÃO|STANDARD|SHOPEE|ML|MAGIS5|BRK|OUT|OUTLET))?$`, "i");
      if (regexEnding.test(cleanSku)) {
        const potentialParent = cleanSku.replace(regexEnding, "").replace(/[-_]+$/, "");
        if (potentialParent.length >= 3) {
          return potentialParent;
        }
      }
    }
  }

  // Regra 2c: preserva SKUs mestres de Código ALL / Multi-Modelo / Kits compostos (ex: FACA22_M7, C01047BL_M2, BANDANA_BRK_T679_T683)
  if (/_M\d+$/i.test(skuWithoutChannel) || /^(?:BANDANA_BRK_|ALL_|KIT_)/i.test(skuWithoutChannel)) {
    return skuWithoutChannel;
  }

  // Regra 3: separador underscore para cores/modelos (ex: BONNIE95_SAKURAP -> BONNIE95, CBTML042I_8 -> CBTML042I)
  // Exceção: quando há apenas 1 underscore e o prefixo antes de "_" é um substantivo genérico de produto (ex: LUVA_YL025V -> mantém LUVA_YL025V!)
  if (skuWithoutChannel.includes("_")) {
    const uParts = skuWithoutChannel.split("_").filter(Boolean);
    if (!(uParts.length === 2 && GENERIC_TYPE_PREFIXES.has(uParts[0].toUpperCase()))) {
      return skuWithoutChannel.substring(0, skuWithoutChannel.lastIndexOf("_"));
    }
  }

  // Regra 4: hífen com sufixo de variação (ex: HZ-01-A -> HZ-01, ISCA-SSC-80-095 -> ISCA-SSC-80, APC0600-PRETO-G2 -> APC0600-PRETO)
  if (/-[A-Za-z0-9]{1,4}$/.test(skuWithoutChannel) && skuWithoutChannel.split("-").length > 2) {
    return skuWithoutChannel.substring(0, skuWithoutChannel.lastIndexOf("-"));
  }

  // Regra 5: produto sem variação de sufixo
  return skuWithoutChannel || cleanSku;
}

/**
 * Extrai o nome/código da variação a partir do sufixo do SKU e do título opcional.
 *
 * @param {string} sku - SKU do produto
 * @param {string} [rawTitle] - Título original do produto para desambiguação
 * @returns {string|null} Nome da variação (ex: P, M, G, SAKURAP) ou null se produto simples
 */
export function extractVariationSuffix(sku, rawTitle = "") {
  if (!sku) return null;
  const cleanSku = sku.trim();

  // Regra 0: se houver '- TAMANHO: <VAL>' explícito no título bruto
  if (rawTitle) {
    const titleSizeMatch = rawTitle.match(/-\s*TAMANHOS?\s*:\s*([A-Za-z0-9/]+?)(?:\s+|$|\r|\n|-)/i);
    if (titleSizeMatch) {
      return titleSizeMatch[1].trim().toUpperCase();
    }
  }

  // Regra 1: tamanhos duplos de calçados (ex: COLTAZUL_37_38 -> 37/38, BRAVEAZUL_39_40 -> 39/40)
  const dualMatch = cleanSku.match(/_(\d+)_(\d+)$/);
  if (dualMatch) {
    return `${dualMatch[1]}/${dualMatch[2]}`;
  }

  // Regra 2: remove sufixo de canal para ver se é vestuário com tamanho
  const skuWithoutChannel = cleanSku.replace(/_(?:FULL|PADRAO|PADRÃO|STANDARD|SHOPEE|ML|MAGIS5|BRK|OUT|OUTLET)$/i, "");

  // Regra 3: vestuário com tamanho colado diretamente após o código numérico ou após modificador
  if (!skuWithoutChannel.toUpperCase().startsWith("VP")) {
    const sizeMatch = skuWithoutChannel.match(/^([A-Za-z0-9]*\d+(?:BL|I|FEM|MASC)?)(G[1-5]|XXG|EXG|EGG|XG|EG|GG|PP|[PMG])$/i);
    if (sizeMatch && isGluedApparelSizeSku(sizeMatch[1], sizeMatch[2], rawTitle)) {
      return sizeMatch[2].toUpperCase();
    }
  }

  // Regra 4: se houver cor no título (para produtos que não sejam camisas com _FULL)
  if (rawTitle && !cleanSku.includes("_FULL")) {
    const corMatch = rawTitle.match(/-\s*CORES?\s*:\s*([A-Za-z0-9/_-]+)/i);
    if (corMatch) return corMatch[1].trim().toUpperCase();
  }

  // Regra 5: Underscore tradicional (ex: BONNIE95_SAKURAP -> SAKURAP, exceto LUVA_YL025V onde YL025V é o código do modelo)
  if (skuWithoutChannel.includes("_")) {
    const uParts = skuWithoutChannel.split("_").filter(Boolean);
    if (!(uParts.length === 2 && GENERIC_TYPE_PREFIXES.has(uParts[0].toUpperCase()))) {
      return skuWithoutChannel.substring(skuWithoutChannel.lastIndexOf("_") + 1);
    }
  }

  // Regra 6: Hífen
  if (/-[A-Za-z0-9]{1,4}$/.test(skuWithoutChannel) && skuWithoutChannel.split("-").length > 2) {
    return skuWithoutChannel.substring(skuWithoutChannel.lastIndexOf("-") + 1);
  }

  return null;
}

/**
 * Extrai o título base do produto removendo especificações da variação
 * (ex: "C02820BLPP - CAMISA AGRO FEMININA BRK SAO BENTO PRETA E DOURADA COM PROTECAO UV50+ - TAMANHO:PP" -> "CAMISA AGRO FEMININA BRK SAO BENTO PRETA E DOURADA COM PROTECAO UV50+")
 *
 * @param {string} title - Título bruto do fornecedor
 * @param {string|null} [sku] - SKU do item para limpeza do prefixo
 * @param {string|null} [parentSku] - SKU pai para limpeza do prefixo
 * @returns {string} Título base limpo
 */
export function extractBaseTitle(title, sku = null, parentSku = null) {
  if (!title) return "";
  let t = title.trim();

  // Remove prefixo de SKU no início do título se presente
  if (sku) {
    t = t.replace(new RegExp(`^${sku}\\s*-\\s*`, "i"), "");
  }
  if (parentSku) {
    t = t.replace(new RegExp(`^${parentSku}\\s*-\\s*`, "i"), "");
  }
  t = t.replace(/^[A-Za-z0-9_.-]{3,25}\s*-\s*/, "");

  return t
    .replace(/\s*-\s*TAMANHOS?\s*:.*$/i, "")
    .replace(/\s*-\s*TAMNHOS?\s*:.*$/i, "")
    .replace(/\s*-\s*CORES?\s*:.*$/i, "")
    .replace(/\s*-\s*MODELOS?\s*:.*$/i, "")
    .replace(/\s*-\s*QUANTIDADES?\s*:.*$/i, "")
    .trim();
}

/**
 * Agrupa registros de produtos por Código Pai.
 *
 * @param {Array<object>} records - Linhas do CSV
 * @returns {Array<object>} Lista de grupos agrupados por pai
 */
export function groupRecordsByParent(records) {
  const groupsMap = new Map();

  for (const r of records) {
    const pSku = extractParentSku(r.sku, r.titulo_bruto);
    const suffix = extractVariationSuffix(r.sku, r.titulo_bruto);

    if (!groupsMap.has(pSku)) {
      groupsMap.set(pSku, {
        parentSku: pSku,
        baseTitle: extractBaseTitle(r.titulo_bruto, r.sku, pSku),
        isGroup: false,
        items: [],
      });
    }

    const group = groupsMap.get(pSku);
    // Evita duplicar o mesmo SKU ou a mesma variação (ex: mesmo tamanho vindo de estoque regular e _OUT)
    const varName = suffix || r.sku;
    const alreadyHasVar = group.items.some((it) => it.sku === r.sku || (suffix && it.variationName === varName));
    if (!alreadyHasVar) {
      group.items.push({
        sku: r.sku,
        variationName: varName,
        rawTitle: r.titulo_bruto,
        status: r.status,
        record: r,
      });
    }

    // Se tem mais de 1 item ou o SKU tem sufixo explícito, marca como grupo
    if (group.items.length > 1 || suffix !== null) {
      group.isGroup = true;
    }
  }

  return Array.from(groupsMap.values());
}
