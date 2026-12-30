/**
 * seo_title_rules.mjs — Fonte Única de Verdade para Títulos SEO Shopee (Pesquisa @Analista)
 *
 * Centraliza perfis de produto, limites comprovados (nunca truncar em 60 chars),
 * blocos de prompt para o Agente 2 (Mago), sanitização determinística e auditoria SEO.
 *
 * Referências empíricas (@Analista):
 * - Estudo Camisas Prazo 2026 + Estudo 7.1 (529 camisas x 28 dias)
 * - Expansão SEO Camisetas 100% Algodão APC (Fase 2, 16 anúncios)
 * - Pesquisa de concorrentes de Facas (63 anúncios + Fase 2 Facas)
 * - Higienização e Lote 3A Outras Linhas (Bandanas, Bonés, Copos, Pesca)
 */

import { getCategoryRule, normalizeText } from "./category_rules.mjs";

export const SEO_TITLE_PROFILES = {
  camisa_uv: {
    profile: "camisa_uv",
    minIdeal: 80,
    maxIdeal: 99,
    maxHard: 100,
    label: "Camisa Proteção Solar UV50+",
    source: "Estudo 7.1 (529 camisas x 28d) + skill shopee-titulos-camisas",
  },
  camisa_algodao: {
    profile: "camisa_algodao",
    minIdeal: 85,
    maxIdeal: 100,
    maxHard: 100,
    label: "Camiseta 100% Algodão",
    source: "Fase 2 Algodão APC (16 anúncios validados na Shopee)",
  },
  faca: {
    profile: "faca",
    minIdeal: 80,
    maxIdeal: 100,
    maxHard: 100,
    label: "Faca / Kit / Cutelo / Canivete",
    source: "Pesquisa 63 concorrentes + skill shopee-titulos-facas",
  },
  bandana: {
    profile: "bandana",
    minIdeal: 80,
    maxIdeal: 100,
    maxHard: 100,
    label: "Bandana / Tubeneck / Balaclava",
    source: "Fase 1 Lote 3A + skill shopee-brk-agro",
  },
  bone: {
    profile: "bone",
    minIdeal: 80,
    maxIdeal: 100,
    maxHard: 100,
    label: "Boné / Chapéu Trucker",
    source: "Fase 1 Lote 3A",
  },
  copo: {
    profile: "copo",
    minIdeal: 80,
    maxIdeal: 100,
    maxHard: 100,
    label: "Copo / Garrafa Térmica",
    source: "Fase 1 Lote 3A",
  },
  geral: {
    profile: "geral",
    minIdeal: 80,
    maxIdeal: 100,
    maxHard: 100,
    label: "Pesca / Equipamentos / Geral",
    source: "Diretrizes SEO Shopee BRK",
  },
};

const EMOJI_REGEX =
  /[\u{1F300}-\u{1FAD6}\u{1F600}-\u{1F64F}\u{1F680}-\u{1F6FF}\u{2600}-\u{27BF}\u{1F900}-\u{1F9FF}\u{1F1E0}-\u{1F1FF}\u{FE00}-\u{FE0F}\u{1FA00}-\u{1FAFF}\u{200D}\u{2300}-\u{23FF}\u{2B50}\u{2B55}\u{203C}\u{2049}\u{2122}\u{2139}\u{2194}-\u{21AA}\u{2934}\u{2935}\u{3030}\u{303D}\u{3297}\u{3299}]/gu;

const TRAILING_STOPWORDS_RE =
  /\s+(?:de|da|do|das|dos|para|p\/|com|c\/|em|no|na|nos|nas|por|e|ou|\+|\/|-|&)$/i;

const LEGITIMATE_CODE_RE =
  /^(?:uv\s*50\+?|\d+(?:ml|mm|cm|m|kg|g|l|lbs|lb|pol|x\d+)?|x\d+|upf\d+\+?|fps\d+\+?|4k|3d|2d|im\d+|pe\d+|pp|gg|xg|[gp][12]|[2345]p|ar15)$/i;

const THIRD_PARTY_FORBIDDEN_RE =
  /\b(RAM|Yellowstone|Dutton\s+Ranch|Bass\s+Pro(?:\s+Shops)?|Flamengo|Corinthians|Palmeiras|S[aã]o\s+Paulo\s+FC|Gr[eê]mio|Internacional|Vasco|Cruzeiro|Atl[eé]tico|Santos|Botafogo|Fluminense|Times?\s+(?:de\s+)?Futebol)\b/i;

const KNOWN_RESELLER_BRANDS_RE =
  /\b(Marine\s+Sports|Deyu|Cutelaria\s+D['’]?\s*[AÁ]vila|Boaonda|Okuma|Lumis|Daiwa|Shimano|Albatroz|Maruri|Saint|YGK|Crown|Gamo)\b/i;

const TYPO_CHECKS_RE =
  /\b(Prota[cç][aã]o|Protecao|Infatil|Basica|Basico|Mascara|Ziper|Irrigacao|Algodao|Termica|Termico|Brkagro|Brkfishing|Brkmotors)\b|\bC\/\s|\be\s+e\b/i;

const TITLECASE_LOWER_WORDS = new Set([
  "de",
  "da",
  "do",
  "das",
  "dos",
  "e",
  "com",
  "para",
  "em",
  "no",
  "na",
  "nos",
  "nas",
  "a",
  "o",
  "as",
  "os",
]);

const UPPERCASE_TOKENS = new Map([
  ["brk", "BRK"],
  ["uv50+", "UV50+"],
  ["uv50", "UV50+"],
  ["usa", "USA"],
  ["eva", "EVA"],
  ["abs", "ABS"],
  ["imx", "IMX"],
  ["im8", "IM8"],
  ["led", "LED"],
  ["hd", "HD"],
  ["3d", "3D"],
  ["pp", "PP"],
  ["gg", "GG"],
  ["g1", "G1"],
  ["g2", "G2"],
]);

function buildHeaderParts(context = {}) {
  const titleMain = String(context.titulo_shopee || context.title || context.titulo || "").trim();
  const rawTitle = String(context.titulo_bruto || "").trim();
  const modelo = String(context.modelo || "").trim();
  const cat = String(context.categoria_sugerida || context.categoria || "").trim();
  const sku = String(context.sku || context.parentSku || "").trim().toUpperCase();
  const normMain = normalizeText(titleMain);
  const normRaw = normalizeText(rawTitle);
  const normHeader = normalizeText(`${titleMain} ${rawTitle} ${modelo} ${cat}`);
  return { titleMain, rawTitle, modelo, cat, sku, normMain, normRaw, normHeader };
}

/**
 * Identifica se uma camisa/camiseta é 100% algodão (ex.: APC* / Algodão sem UV50+/XTech).
 * Regra idêntica à de schemas.mjs, mantida aqui sem importar schemas.mjs para evitar ciclo.
 */
export function isCottonShirtForSeo(context = {}) {
  const { normHeader, normRaw, sku } = buildHeaderParts(context);
  if (/^APC\d/i.test(sku)) {
    return true;
  }
  if (
    /\b(?:xtech|uv\s*50|dry\s*fit|poliamida)\b/i.test(normHeader) ||
    /\bcolheita\s+de\s+algodao\b/i.test(normHeader)
  ) {
    return false;
  }
  return /\balgodao\b/i.test(normRaw || normHeader);
}

/**
 * Detecta o perfil SEO Shopee do produto conforme as diretrizes do @Analista.
 */
export function detectSeoTitleProfile(context = {}) {
  const { titleMain, modelo, cat, sku, normMain, normRaw, normHeader } = buildHeaderParts(context);
  const normCat = normalizeText(cat);
  const rule = getCategoryRule({
    titulo_shopee: `${titleMain} ${context.titulo_bruto || ""}`.trim(),
    modelo,
    sku,
  });

  // 1. Bandana / Tubeneck / Balaclava
  if (
    rule?.id === "bandanas" ||
    /\b(?:bandana|tubeneck|tube\s*neck|balaclava|touca\s*ninja|pescoceira)\b/i.test(normHeader) ||
    /^(?:T\d{2,4}|BM\d|CAMU_T|LISAS_T)/i.test(sku)
  ) {
    return "bandana";
  }

  // 2. Facas, Kits Faca + Chaira, Canivetes e Cutelos
  if (
    rule?.id === "cutelaria_facas" ||
    /facas?|cutelaria|canivete|cutelo/i.test(normCat) ||
    /^(?:kit\s+faca|conjunto\s+faca|faca|cutelo|canivete|facao)\b/i.test(normMain) ||
    /^(?:kit\s+faca|conjunto\s+faca|faca|cutelo|canivete|facao)\b/i.test(normRaw) ||
    /^(?:FACA|KITFACA|CUTELO|CANIVETE)/i.test(sku) ||
    /\b(?:kit\s+faca\s+e\s+chaira|faca\s+artesanal|faca\s+campeira|faca\s+de\s+pesca|faca\s+gaucha|canivete\s+tatico|cutelo\s+artesanal)\b/i.test(
      normHeader
    )
  ) {
    return "faca";
  }

  // 3. Bonés / Chapéus Trucker
  if (
    rule?.id === "bones" ||
    /\b(?:bone|bones|chapeu\s*trucker)\b/i.test(normHeader) ||
    /^BA\d{2,}/i.test(sku)
  ) {
    return "bone";
  }

  // 4. Copos e Garrafas Térmicas
  if (
    rule?.id === "copos_termicos" ||
    /\b(?:copo\s*termic[oa]|garrafa\s*termic[oa]|stanley)\b/i.test(normHeader) ||
    /^CPT\d{2,}/i.test(sku)
  ) {
    return "copo";
  }

  // 5. Categorias explícitas não-camisa (varas, iscas, anzóis, calçados, capas, óculos etc.)
  const hasExplicitNonShirtCat =
    /sapatos|calcados|iscas|varas|molinetes|anzois|linhas\s+de\s+pesca|capas?\s*(?:de)?\s*(?:almofada|mala)|oculos|animais\s+domesticos|acampamento/i.test(
      normCat
    );
  const hasShirtSignal =
    rule?.id === "camisas" ||
    /\b(?:camisa|camisetas?|baby\s*look|blusa\s+de\s+pesca|segunda\s+pele)\b/i.test(normHeader) ||
    /^(?:C0\d|CM0\d|CBT|CMB|APC\d|ADV\d|CAX\d|FUSION|RAGLAN|ALL_C0)/i.test(sku);

  if ((rule && rule.id !== "camisas" && rule.id !== "bandanas_bones") || hasExplicitNonShirtCat) {
    return "geral";
  }

  if (
    !hasShirtSignal &&
    /^(?:vara|molinete|carretilha|isca|anzol|linha\s+pesca|sandalia|chinelo|babuche|bota|botina|oculos|capa\s+de|almofada)\b/i.test(
      normMain || normRaw
    )
  ) {
    return "geral";
  }

  // 6. Camisas (100% Algodão vs UV50+)
  if (hasShirtSignal) {
    return isCottonShirtForSeo(context) ? "camisa_algodao" : "camisa_uv";
  }

  return "geral";
}

/**
 * Retorna os limites oficiais de comprimento para um perfil ou objeto de produto.
 */
export function getSeoTitleLimits(profileOrContext = "geral") {
  const profile =
    typeof profileOrContext === "string" && SEO_TITLE_PROFILES[profileOrContext]
      ? profileOrContext
      : detectSeoTitleProfile(typeof profileOrContext === "object" && profileOrContext ? profileOrContext : {});
  return SEO_TITLE_PROFILES[profile] || SEO_TITLE_PROFILES.geral;
}

/**
 * Bloco de diretrizes SEO do @Analista para o System Prompt do Agente 2.
 */
export function getAnalistaSeoSystemBlock() {
  return `REGRAS OBRIGATÓRIAS DE TÍTULO SEO SHOPEE (DIRETRIZES OFICIAIS DE SEO SHOPEE BRK):
Você DEVE seguir rigorosamente os moldes e limites validados nos dados reais da loja BRK (NUNCA truncar artificialmente em 60 caracteres; os limites oficiais por perfil ficam entre 80 e 100 caracteres — teto rígido absoluto de 100 caracteres):

1. REGRAS TRANSVERSAIS (TODOS OS PRODUTOS):
   - NUNCA coloque SKU, EAN ou código interno no título ou alternativa (proibido C02820, T190, APC0535, MFK75T, GL-C581MHM, 789...).
   - NUNCA abra o título com a marca "BRK" na primeira palavra — comece sempre pelo termo de busca do comprador. "BRK" vai sempre em MAIÚSCULAS após o nicho/tipo.
   - NUNCA use marcas ou times de terceiros: substitua RAM -> Caminhonete, Yellowstone -> Western, Dutton Ranch -> Ranch, Taurus -> Touro, Bass Pro -> Pesca Esportiva; times de futebol são proibidos.
   - NUNCA coloque "Envio Imediato", símbolos (| * # @ ! + fora de UV50+), emojis, caixa alta total, "C/", "P/", palavras repetidas ou erros de acento/ortografia (Proteção, Infantil, Básica, Máscara, Zíper, Irrigação, Algodão, Térmica).
   - Use Title Case preservando BRK e UV50+ em maiúsculas. Nunca invente atributos/medidas não confirmados.

2. PERFIL CAMISAS UV50+ (Agro, Pesca, Country, Fusion, Capuz — XTech-Pro):
   - Faixa campeã comprovada: **80 a 99 caracteres** (teto absoluto para títulos qualificados Shopee: **100**; evite < 80 ou >= 100 chars).
   - Estrutura: Camisa [Linha] [Gênero] BRK [Tema buscável + Cor] [Coleção] [Uso secundário] com Proteção Solar UV50+
   - Para coleção ALL_: Camisa Camiseta Agro [Gênero] BRK Básica Várias Estampas [Tema] [Uso] com Proteção Solar UV50+
   - OBRIGATÓRIO: gênero explícito (Masculina, Feminina Baby Look, Unissex ou Infantil), palavra "Agro" na linha agro/country, e fechamento completo exato "com Proteção Solar UV50+" (nunca abreviar para UV, UV50 ou Uv50+). Quando o produto atender público masculino e feminino no mesmo anúncio, use "Unissex" — NUNCA escreva a redundância "Masculina Feminina".
   - PROIBIDO: jamais escreva "Manga Longa" no título de camisa UV50+ (0% no Top 20; derruba impressões).

3. PERFIL CAMISETAS 100% ALGODÃO (Linha APC* e Camisas de Algodão):
   - Faixa alvo: **85 a 100 caracteres** (teto absoluto para títulos qualificados Shopee: **100**).
   - Estrutura: Camiseta [Gênero] 100% Algodão BRK Agro [Tema/Estampa] [Cor] Manga Curta Gola Redonda [Agronomia / Fazenda / Casual]
   - OBRIGATÓRIO: incluir "100% Algodão", gênero, "BRK", cor, "Manga Curta", "Gola Redonda" e uso.
   - PROIBIDO: jamais coloque "UV50+", "Proteção Solar", "XTech Pro", "Dry Fit" ou "Manga Longa" em camisa de algodão.

4. PERFIL FACAS, KITS FACA + CHAIRA, CANIVETES E CUTELOS:
   - Faixa alvo: **80 a 100 caracteres** (**TETO RÍGIDO ABSOLUTO: 100 caracteres**).
   - Estrutura: [Termo de busca] [Tema/Estilo] [Marca (BRK se própria; Marine Sports / Deyu / Cutelaria D'Ávila se revenda)] [Cabo] [Acessórios/Bainha com material] [Uso] [Presente + Público]
   - Abertura pelo termo de busca (Faca Artesanal, Kit Faca e Chaira, Cutelo Artesanal, Canivete Tático, Faca de Pesca, Faca Gaúcha Artesanal).
   - PROIBIDO: ultrapassar 100 caracteres, abrir com "Faca BRK", encher de >= 3 especificações técnicas, usar termos enganosos sem confirmação (Personalizada, Premium, Profissional, Original), "C/", termos em inglês ("Fillet Knife") ou repetir palavras.

5. PERFIL BANDANAS, BONÉS, COPOS TÉRMICOS E PESCA GERAL (Faixa alvo: 80 a 100 caracteres | teto: 100):
   - Bandana: Bandana Balaclava Tubeneck BRK [Tema/Estampa] [Uso] com Proteção Solar UV50+
   - Boné: Boné Trucker Country BRK Agro [Tema/Cor] Masculino Aba Curva Ajustável [Uso]
   - Copo Térmico: Copo Térmico Inox [ml] BRK [Tema] com Tampa e Abridor [Cerveja Chopp Churrasco]
   - Pesca (Isca/Vara/Molinete/Anzol): [Tipo buscável] [Marca] [Modelo comercial] [Especificações reais] [Espécies / Uso]`;
}

/**
 * Gera bloco de instruções específico para o perfil detectado do produto no User Prompt.
 */
export function getAnalistaSeoUserBlock(context = {}) {
  const profile = detectSeoTitleProfile(context);
  const limits = getSeoTitleLimits(profile);

  const profileGuides = {
    camisa_uv: {
      formula:
        "Camisa [Linha: Agro / de Pesca / Country / de Moto] [Gênero: Masculina / Feminina Baby Look / Infantil / Unissex] BRK [Tema buscável + Cor] [Coleção] [Uso secundário: Fazenda / Rodeio / Pesca] com Proteção Solar UV50+",
      rules:
        '- Inclua gênero explícito logo após a abertura, mantenha "BRK" após o nicho e "Agro" na linha agro/country. Quando o produto atender público masculino e feminino no mesmo anúncio, use "Unissex" — NUNCA escreva a redundância "Masculina Feminina".\n- PROIBIDO usar "Manga Longa" ou abreviar "Proteção Solar UV50+". Termine EXATAMENTE com "com Proteção Solar UV50+".',
      examples:
        '- Ex. 1 (92 chars): "Camisa Agro Masculina BRK Bandeira do Brasil Fazenda Roça Pesca com Proteção Solar UV50+"\n- Ex. 2 (93 chars): "Camisa de Pesca Feminina BRK Amazon Capivara Floral Baby Look com Proteção Solar UV50+"',
    },
    camisa_algodao: {
      formula:
        "Camiseta [Gênero: Masculina / Feminina] 100% Algodão BRK Agro [Tema/Estampa] [Cor] Manga Curta Gola Redonda [Agronomia / Fazenda / Casual]",
      rules:
        '- Inclua obrigatoriamente "100% Algodão", gênero, cor, "Manga Curta" e "Gola Redonda".\n- PROIBIDO mencionar "UV50+", "Proteção Solar", "XTech Pro" ou "Manga Longa".',
      examples:
        '- Ex. 1 (96 chars): "Camiseta Masculina 100% Algodão BRK Agro Plantação Trigo Branca Manga Curta Gola Redonda Fazenda"\n- Ex. 2 (98 chars): "Camiseta Masculina 100% Algodão BRK Agro Produtor de Uva Branca Manga Curta Gola Redonda Agronomia"',
    },
    faca: {
      formula:
        "[Faca Artesanal / Kit Faca e Chaira / Cutelo Artesanal / Canivete Tático / Faca de Pesca] [Tema/Estilo] [BRK ou Marca Revenda] [Cabo] [Bainha + Material] [Uso] [Presente + Público]",
      rules:
        '- TETO RÍGIDO DE 100 CARACTERES (nunca passe de 100!). Comece pelo termo de busca, nunca por "Faca BRK".\n- Evite palavras enganosas ("Personalizada", "Premium", "Profissional"), abreviação "C/", inglês ("Fillet Knife") e excesso de specs.',
      examples:
        '- Ex. 1 (92 chars): "Faca Artesanal Brasil BRK Cabo Madeira e Resina Abridor Bainha de Couro Churrasco Caça Pesca"\n- Ex. 2 (94 chars): "Kit Faca e Chaira Marrom Trançada 9 Pol BRK Bainha Dupla Couro Legítimo Cabo Madeira Churrasco"',
    },
    bandana: {
      formula: "Bandana Balaclava Tubeneck BRK [Tema/Estampa] [Uso: Motociclismo / Pesca / Agro] com Proteção Solar UV50+",
      rules: '- Comece por "Bandana", inclua "BRK" em maiúsculas e finalize exatamente com "com Proteção Solar UV50+".',
      examples: '- Ex. (85 chars): "Bandana Balaclava Tubeneck BRK Custom Motorbike Motociclismo com Proteção Solar UV50+"',
    },
    bone: {
      formula: "Boné Trucker Country BRK Agro [Tema/Cor] Masculino Aba Curva Ajustável [Rodeio / Fazenda / Pesca]",
      rules: '- Use "Boné Trucker", inclua atributos reais (Aba Curva, Ajustável), gênero e troque Taurus->Touro, Yellowstone->Ranch.',
      examples: '- Ex. (84 chars): "Boné Trucker Country BRK Agro Touro Clássico Aba Curva Ajustável Rodeio Várias Cores"',
    },
    copo: {
      formula: "Copo Térmico Inox [Capacidade ml] BRK [Linha/Tema] com Tampa e Abridor [Cerveja Chopp Churrasco]",
      rules: "- Informe capacidade real (ex: 473ml), material (Inox) e usos. Neutralize Yellowstone/Dutton Ranch para Country Ranch.",
      examples: '- Ex. (90 chars): "Copo Térmico Inox 473ml BRK Agro Country Ranch com Tampa e Abridor Cerveja Chopp Churrasco"',
    },
    geral: {
      formula: "[Tipo do Produto buscável] [Marca] [Modelo comercial] [Especificações reais] [Espécies / Finalidade]",
      rules: "- Comece pelo tipo buscável na Shopee, sem SKU/EAN e sem encher com palavras repetidas.",
      examples: '- Ex. (88 chars): "Vara de Pesca Carretilha Carbono 1,83m 2 Partes Ação Rápida Tucunaré Traíra Robalo"',
    },
  };

  const guide = profileGuides[profile] || profileGuides.geral;

  return `\nDIRETRIZES OFICIAIS DE SEO SHOPEE BRK PARA ESTE PRODUTO (PERFIL: ${limits.label.toUpperCase()}):
- Comprimento-alvo obrigatório: **${limits.minIdeal} a ${limits.maxIdeal} caracteres** (teto máximo absoluto: **${limits.maxHard} caracteres**).
- Fórmula exata: ${guide.formula}
${guide.rules}
${guide.examples}`;
}

/**
 * Versão enxuta em tokens para prompts compactos (Groq).
 */
export function getAnalistaSeoCompactBlock(context = {}) {
  const profile = detectSeoTitleProfile(context);
  const limits = getSeoTitleLimits(profile);

  if (profile === "camisa_algodao") {
    return `TÍTULO SEO (SEO Shopee BRK — Camiseta Algodão): ${limits.minIdeal}-${limits.maxIdeal} chars (máx ${limits.maxHard}). Fórmula: Camiseta [Gênero] 100% Algodão BRK Agro [Tema] [Cor] Manga Curta Gola Redonda [Agronomia/Fazenda]. PROIBIDO UV50+, XTech-Pro, Manga Longa, SKU, erros de ortografia/acento ou palavras repetidas.`;
  }
  if (profile === "camisa_uv") {
    return `TÍTULO SEO (SEO Shopee BRK — Camisa UV50+): ${limits.minIdeal}-${limits.maxIdeal} chars (máx ${limits.maxHard}). Fórmula: Camisa [Agro/de Pesca] [Gênero] BRK [Tema Cor] [Uso] com Proteção Solar UV50+. OBRIGATÓRIO gênero (use "Unissex" quando atender ambos, NUNCA "Masculina Feminina") + fechamento exato "com Proteção Solar UV50+". PROIBIDO "Manga Longa", UV abreviado, SKU, marcas 3os, erros de ortografia/acento ou palavras repetidas.`;
  }
  if (profile === "faca") {
    return `TÍTULO SEO (SEO Shopee BRK — Facas): ${limits.minIdeal}-${limits.maxIdeal} chars (TETO RÍGIDO ${limits.maxHard}). Fórmula: [Faca Artesanal/Kit Faca e Chaira/Cutelo Artesanal/Canivete Tático] [Tema] [Marca] [Cabo] [Bainha+Material] [Uso]. PROIBIDO começar com BRK, C/, Personalizada/Premium, SKU, erros de ortografia/acento ou palavras repetidas.`;
  }
  return `TÍTULO SEO (SEO Shopee BRK): ${limits.minIdeal}-${limits.maxIdeal} chars (máx ${limits.maxHard}). Comece pelo termo de busca + marca BRK (nunca abra com BRK), sem SKU, sem símbolos proibidos, sem "Envio Imediato" e PROIBIDO erros de ortografia/acento ou palavras repetidas.`;
}

function toPortugueseTitleCase(text) {
  return text
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .map((word, idx) => {
      const bare = word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}+]+$/gu, "").toLowerCase();
      if (UPPERCASE_TOKENS.has(bare)) {
        return word.toLowerCase().replace(bare, UPPERCASE_TOKENS.get(bare));
      }
      if (idx > 0 && TITLECASE_LOWER_WORDS.has(bare)) {
        return bare;
      }
      return word.charAt(0).toUpperCase() + word.slice(1);
    })
    .join(" ");
}

function cleanSpacingAndPunctuation(text) {
  return String(text || "")
    .replace(/\s*\|\s*/g, " ")
    .replace(/[*#@!]/g, " ")
    .replace(/\+/g, (m, offset, full) =>
      /uv\s*50$/i.test(full.slice(Math.max(0, offset - 6), offset)) ? "+" : " "
    )
    .replace(/\(\s*\)/g, " ")
    .replace(/\[\s*\]/g, " ")
    .replace(/\s+[-–—]\s+[-–—]\s+/g, " ")
    .replace(/^[\s\-–—|/,.:;]+|[\s\-–—|/,.:;]+$/g, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

function clampWithWordBoundary(text, maxLen) {
  let s = String(text || "").trim();
  if (s.length <= maxLen) return s;
  let cut = s.slice(0, maxLen);
  if (s[maxLen] && s[maxLen] !== " ") {
    const lastSpace = cut.lastIndexOf(" ");
    if (lastSpace >= 20) {
      cut = cut.slice(0, lastSpace);
    }
  }
  cut = cut.replace(/[\s\-–—|/,.:;]+$/g, "").trim();
  while (TRAILING_STOPWORDS_RE.test(cut) && cut.length > 20) {
    cut = cut.replace(TRAILING_STOPWORDS_RE, "").trim();
  }
  return cut;
}

/**
 * Sanitiza um título de anúncio aplicando deterministicamente as regras do @Analista
 * e respeitando os limites do perfil (100 facas, 110 camisas, 120 geral; nunca 60).
 *
 * @param {string} rawTitle
 * @param {object} context
 * @returns {{ title: string, profile: string, limits: object, fixes: string[] }}
 */
export function sanitizeSeoTitle(rawTitle, context = {}) {
  const fixes = [];
  if (!rawTitle || typeof rawTitle !== "string") {
    const profile = detectSeoTitleProfile(context);
    return { title: "", profile, limits: getSeoTitleLimits(profile), fixes };
  }

  let cleaned = String(rawTitle).replace(EMOJI_REGEX, " ").replace(/\s+/g, " ").trim();

  // 1. Remove SKUs passados explicitamente e códigos Sankhya numéricos
  const rawSkus = [
    ...(Array.isArray(context.skus) ? context.skus : []),
    context.sku,
    context.parentSku,
    context.parent_sku,
    context.cod_sankhya,
  ].filter(Boolean);

  for (const rawS of rawSkus) {
    const cleanS = String(rawS).trim();
    if (cleanS.length < 3) continue;
    const baseS = cleanS.replace(/_(?:FULL|PADRAO|PADRÃO|STANDARD|SHOPEE|ML|MAGIS5|BRK|OUT|OUTLET)$/i, "");
    for (const token of new Set([cleanS, baseS].filter((t) => t.length >= 3))) {
      if (LEGITIMATE_CODE_RE.test(token)) continue;
      const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const re = new RegExp(`(?:^|\\s|\\(|\\[|-)${escaped}(?=$|\\s|\\)|\\]|-)`, "gi");
      if (re.test(cleaned)) {
        cleaned = cleaned.replace(re, " ").replace(/\s+/g, " ").trim();
        fixes.push(`Removido SKU "${token}" do título`);
      }
    }
  }

  // 2. Remove códigos EAN/GTIN (8-14 dígitos) e tokens com padrão de SKU/código interno
  if (/\b\d{8,14}\b/.test(cleaned)) {
    cleaned = cleaned.replace(/\b\d{8,14}\b/g, " ").replace(/\s+/g, " ").trim();
    fixes.push("Removido código numérico/EAN do título");
  }

  cleaned = cleaned.replace(/\b[A-Z]{1,6}-?[A-Z]?\d{2,5}[A-Z0-9-]*\b/gi, (match) => {
    if (LEGITIMATE_CODE_RE.test(match)) return match;
    // Mantém medidas com letras minúsculas se padrão de unidade (ex: x10m, 4x4)
    if (/^\d+[a-zA-Z]+$/.test(match)) return match;
    if (/^(?:Aço|Inox|Ar|Mp3)$/i.test(match)) return match;
    fixes.push(`Removido código técnico "${match}" do título`);
    return "";
  });

  // 3. Remove símbolos proibidos e chamadas promocionais de envio
  const beforeSym = cleaned;
  cleaned = cleanSpacingAndPunctuation(cleaned);
  if (cleaned !== beforeSym && /[|*#@!+]/.test(beforeSym)) {
    fixes.push("Removidos símbolos proibidos (|, *, #, @, !, +)");
  }

  if (/\b(?:envio\s+imediato|pronta\s+entrega|postagem\s+imediata)\b/i.test(cleaned)) {
    cleaned = cleaned.replace(/\b(?:envio\s+imediato|pronta\s+entrega|postagem\s+imediata)\b/gi, " ");
    fixes.push('Removido termo não recomendado ("Envio Imediato")');
  }

  // 4. Correções ortográficas e de acentuação identificadas na auditoria @Analista
  const typoReplacements = [
    [/\bProta[cç][aã]o\b/gi, "Proteção"],
    [/\bProtecao\b/gi, "Proteção"],
    [/\bInfatil\b/gi, "Infantil"],
    [/\bBasica\b/gi, "Básica"],
    [/\bBasico\b/gi, "Básico"],
    [/\bMascara\b/gi, "Máscara"],
    [/\bZiper\b/gi, "Zíper"],
    [/\bIrrigacao\b/gi, "Irrigação"],
    [/\bAlgodao\b/gi, "Algodão"],
    [/\bTermica\b/gi, "Térmica"],
    [/\bTermico\b/gi, "Térmico"],
    [/\bBrkagro\b/gi, "BRK Agro"],
    [/\bBrkfishing\b/gi, "BRK Fishing"],
    [/\bBrkmotors\b/gi, "BRK Motors"],
    [/(?:^|\s)C\/\s*/gi, " com "],
    [/(?:^|\s)P\/\s*/gi, " para "],
  ];
  for (const [re, repl] of typoReplacements) {
    const next = cleaned.replace(re, repl);
    if (next !== cleaned) {
      cleaned = next;
      fixes.push(`Correção ortográfica (@Analista): "${repl.trim()}"`);
    }
  }

  // 5. Neutralização de marcas de terceiros mapeadas pelo @Analista
  if (/\b(?:Caminhonete\s+)?RAM(?:\s+(?:TCHUU|1500|2500))?\b/i.test(cleaned)) {
    cleaned = cleaned.replace(/\b(?:Caminhonete\s+)?RAM(?:\s+(?:TCHUU|1500|2500))?\b/gi, (m) =>
      /caminhonete/i.test(cleaned.replace(m, "")) ? "" : "Caminhonete"
    );
    fixes.push('Substituída marca de terceiros "RAM" por "Caminhonete"');
  }
  if (/\bYellowstone\b/i.test(cleaned)) {
    cleaned = cleaned.replace(/\bYellowstone\b/gi, () => (/western/i.test(cleaned) ? "" : "Western"));
    fixes.push('Substituída marca de terceiros "Yellowstone" por "Western"');
  }
  if (/\bDutton\s+Ranch\b/i.test(cleaned)) {
    cleaned = cleaned.replace(/\bDutton\s+Ranch\b/gi, () => (/\branch\b/i.test(cleaned.replace(/Dutton\s+Ranch/i, "")) ? "" : "Ranch"));
    fixes.push('Substituída marca de terceiros "Dutton Ranch" por "Ranch"');
  }
  if (/\bTaurus\b/i.test(cleaned)) {
    cleaned = cleaned.replace(/\bTaurus\b/gi, () => (/\btouro\b/i.test(cleaned) ? "" : "Touro"));
    fixes.push('Substituída marca de terceiros "Taurus" por "Touro"');
  }
  if (/\bBass\s+Pro(?:\s+Shops)?\b/i.test(cleaned)) {
    cleaned = cleaned.replace(/\bBass\s+Pro(?:\s+Shops)?\b/gi, () => (/pesca/i.test(cleaned) ? "" : "Pesca Esportiva"));
    fixes.push('Substituída marca de terceiros "Bass Pro" por "Pesca Esportiva"');
  }

  // 6. Remove palavras duplicadas consecutivas (ex: "e e") e normaliza caixa se tudo em maiúsculas
  cleaned = cleaned.replace(/\b(e|de|da|do|das|dos|com|para|em|prote[cç][aã]o|brk)\s+\1\b/gi, "$1");
  cleaned = cleaned.replace(/\s+/g, " ").trim();

  const lettersOnly = cleaned.replace(/[^A-Za-zÀ-ú]/g, "");
  if (lettersOnly.length >= 6 && lettersOnly === lettersOnly.toUpperCase()) {
    cleaned = toPortugueseTitleCase(cleaned);
    fixes.push("Convertido de CAIXA ALTA para Title Case");
  }

  // Normaliza BRK e UV50+
  cleaned = cleaned
    .replace(/\bbrk\b/gi, "BRK")
    .replace(/\buv\s*50\+\b/gi, "UV50+")
    .replace(/\s+/g, " ")
    .trim();

  const profile = context.profile && SEO_TITLE_PROFILES[context.profile]
    ? context.profile
    : detectSeoTitleProfile({ ...context, titulo_shopee: cleaned });
  const limits = getSeoTitleLimits(profile);

  // 7. Regras específicas por perfil
  if (profile === "camisa_uv") {
    if (/\bmanga\s+(?:longa|comprida)\b/i.test(cleaned)) {
      cleaned = cleaned.replace(/\bmanga\s+(?:longa|comprida)\b/gi, " ").replace(/\s+/g, " ").trim();
      fixes.push('Removido "Manga Longa" (pesquisa @Analista: 0% no Top 20)');
    }
    const uvTailRe = /(?:,?\s*\b(?:com\s+)?(?:prote[cç][aã]o(?:\s+(?:solar|t[eé]rmica))?\s+uv(?:\s*50\+?)?|uv\s*50\+?))\s*$/i;
    if (uvTailRe.test(cleaned)) {
      const replaced = cleaned.replace(uvTailRe, " com Proteção Solar UV50+").replace(/\s+/g, " ").trim();
      if (replaced !== cleaned) {
        cleaned = replaced;
        fixes.push('Padronizado fechamento para "com Proteção Solar UV50+"');
      }
    }
    // Remove "Proteção" solta duplicada no meio quando já fecha com "com Proteção Solar UV50+"
    if (/com Proteção Solar UV50\+$/i.test(cleaned)) {
      const prefix = cleaned.slice(0, -("com Proteção Solar UV50+".length)).trim();
      if (/\bProte[cç][aã]o\b(?!\s+(?:Solar|UV|T[eé]rmica|de|da|do))/i.test(prefix)) {
        const cleanPrefix = prefix
          .replace(/\bProte[cç][aã]o\b(?!\s+(?:Solar|UV|T[eé]rmica|de|da|do))/gi, " ")
          .replace(/\s+/g, " ")
          .trim();
        cleaned = `${cleanPrefix} com Proteção Solar UV50+`.replace(/\s+/g, " ").trim();
      }
    }
  } else if (profile === "camisa_algodao") {
    const cottonForbiddenRe =
      /\b(?:(?:com\s+)?prote[cç][aã]o(?:\s+(?:solar|t[eé]rmica))?(?:\s+uv\s*50\+?)?|uv\s*50\+?|x[\s-]*tech(?:\s*pro)?|manga\s+(?:longa|comprida))\b/gi;
    if (cottonForbiddenRe.test(cleaned)) {
      cleaned = cleaned.replace(cottonForbiddenRe, " ").replace(/\s+/g, " ").trim();
      fixes.push("Removido termo UV50+/XTech/Manga Longa incompatível com camisa 100% Algodão");
    }
  } else if (profile === "bandana") {
    const uvTailRe = /(?:,?\s*\b(?:com\s+)?(?:prote[cç][aã]o(?:\s+(?:solar|t[eé]rmica))?\s+uv(?:\s*50\+?)?|uv\s*50\+?))\s*$/i;
    if (uvTailRe.test(cleaned)) {
      const replaced = cleaned.replace(uvTailRe, " com Proteção Solar UV50+").replace(/\s+/g, " ").trim();
      if (replaced !== cleaned) {
        cleaned = replaced;
        fixes.push('Padronizado fechamento UV para "com Proteção Solar UV50+"');
      }
    }
  } else if (profile === "faca") {
    if (cleaned.length > limits.maxHard) {
      const origLen = cleaned.length;
      cleaned = cleaned.replace(/\bAbridor\s+de\s+Garrafa\b/gi, "Abridor").replace(/\s+/g, " ").trim();
      if (cleaned.length > limits.maxHard) {
        cleaned = cleaned.replace(/\bCabo\s+de\s+Madeira\b/gi, "Cabo Madeira").replace(/\s+/g, " ").trim();
      }
      if (cleaned.length > limits.maxHard) {
        cleaned = cleaned.replace(/\bBainha\s+de\s+Couro\b/gi, "Bainha Couro").replace(/\s+/g, " ").trim();
      }
      if (cleaned.length > limits.maxHard) {
        cleaned = clampWithWordBoundary(cleaned, limits.maxHard);
      }
      fixes.push(`Título de faca ajustado de ${origLen} para ${cleaned.length} caracteres (teto rígido ${limits.maxHard})`);
    }
  }

  // Limpa restos nas pontas (ex: "com" sobrando após remoção)
  cleaned = cleanSpacingAndPunctuation(cleaned);
  while (TRAILING_STOPWORDS_RE.test(cleaned) && !/UV50\+$/i.test(cleaned) && cleaned.length > 20) {
    cleaned = cleaned.replace(TRAILING_STOPWORDS_RE, "").trim();
  }

  // 8. Clamp final respeitando o teto rígido do perfil (preservando "com Proteção Solar UV50+" quando aplicável)
  if (cleaned.length > limits.maxHard) {
    const origLen = cleaned.length;
    const uvSuffix = "com Proteção Solar UV50+";
    if ((profile === "camisa_uv" || profile === "bandana") && cleaned.endsWith(uvSuffix)) {
      const prefixMax = Math.max(25, limits.maxHard - uvSuffix.length - 1);
      const rawPrefix = cleaned.slice(0, cleaned.length - uvSuffix.length).trim();
      const clampedPrefix = clampWithWordBoundary(rawPrefix, prefixMax);
      cleaned = `${clampedPrefix} ${uvSuffix}`.replace(/\s+/g, " ").trim();
    }
    if (cleaned.length > limits.maxHard) {
      cleaned = clampWithWordBoundary(cleaned, limits.maxHard);
    }
    fixes.push(`Título ajustado de ${origLen} para ${cleaned.length} caracteres (limite ${limits.maxHard} do perfil ${profile})`);
  }

  return { title: cleaned, profile, limits, fixes };
}

/**
 * Audita um título segundo todas as regras do @Analista e retorna score (0-25) e diagnósticos.
 */
export function auditSeoTitle(title, context = {}) {
  const cleanTitle = String(title || "").trim();
  const profile = detectSeoTitleProfile({ ...context, titulo_shopee: cleanTitle });
  const limits = getSeoTitleLimits(profile);
  const len = cleanTitle.length;
  const norm = normalizeText(cleanTitle);
  const errors = [];
  const warnings = [];
  const checklist = [];

  if (!cleanTitle) {
    errors.push("Título Shopee ausente");
    return {
      profile,
      length: 0,
      limits,
      passed: false,
      score: 0,
      maxScore: 25,
      errors,
      warnings,
      checklist,
      reference: "Pesquisa SEO @Analista",
    };
  }

  // 1. Checagem de comprimento por perfil
  if (len > limits.maxHard) {
    errors.push(`Excede teto máximo de ${limits.maxHard} caracteres para ${limits.label} (${len}c)`);
  } else if (len < limits.minIdeal) {
    warnings.push(`Curto (${len}c); faixa ideal @Analista para ${limits.label} é ${limits.minIdeal}-${limits.maxIdeal}c`);
  } else if (len > limits.maxIdeal) {
    warnings.push(`Acima da faixa campeã (${len}c vs ${limits.minIdeal}-${limits.maxIdeal}c; ainda dentro do teto ${limits.maxHard}c)`);
  }

  // 2. Regras transversais
  const skuTokens = [context.sku, context.parentSku, context.parent_sku].filter(Boolean);
  for (const s of skuTokens) {
    const cleanS = String(s).trim();
    if (cleanS.length >= 3 && !LEGITIMATE_CODE_RE.test(cleanS)) {
      const esc = cleanS.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      if (new RegExp(`\\b${esc}\\b`, "i").test(cleanTitle)) {
        errors.push(`Contém código SKU no título ("${cleanS}")`);
        break;
      }
    }
  }
  if (/\b\d{8,14}\b/.test(cleanTitle)) {
    errors.push("Contém código EAN/numérico de 8-14 dígitos");
  }
  if (/[|*#@!]|(?<!50)\+|[\u{1F300}-\u{1FAD6}\u{1F600}-\u{1F64F}]/u.test(cleanTitle)) {
    errors.push("Contém símbolo ou emoji proibido (|, *, #, @, !, +)");
  }
  const lettersOnly = cleanTitle.replace(/[^A-Za-zÀ-ú]/g, "");
  if (lettersOnly && lettersOnly === lettersOnly.toUpperCase()) {
    errors.push("Título todo em CAIXA ALTA");
  }
  if (/\s{2,}/.test(cleanTitle)) {
    warnings.push("Contém espaço duplo");
  }
  if (TYPO_CHECKS_RE.test(cleanTitle)) {
    warnings.push("Possível erro de acentuação/digitação ou abreviação 'C/'");
  }
  if (THIRD_PARTY_FORBIDDEN_RE.test(cleanTitle)) {
    const m = cleanTitle.match(THIRD_PARTY_FORBIDDEN_RE);
    errors.push(`Marca ou time de terceiros proibido ("${m[0]}")`);
  }
  if (/\b(?:envio\s+imediato|pronta\s+entrega)\b/i.test(cleanTitle)) {
    warnings.push('Evitar "Envio Imediato" no título');
  }
  if (/^(?:(?:Faca|Camisa|Camiseta|Bon[eé]|Bandana|Copo)\s+)?BRK\b/i.test(cleanTitle)) {
    if (profile === "faca") {
      errors.push('Começa pela marca ("BRK"). Abra sempre pelo termo de busca');
    } else {
      warnings.push('Evitar abrir o título com a marca "BRK"; comece pelo termo de busca');
    }
  }
  if (/\bbrk\b/i.test(cleanTitle) && !/\bBRK\b/.test(cleanTitle)) {
    warnings.push('Use "BRK" em maiúsculas');
  }

  // 3. Regras por perfil
  if (profile === "camisa_uv") {
    if (/\bmanga\s+(?:longa|comprida)\b/i.test(cleanTitle)) {
      errors.push('Remover "Manga Longa" (0% no Top 20; derruba impressões segundo Estudo 7.1)');
    }
    if (!/\b(?:masculin[oa]|feminin[oa]|baby\s*look|babylook|unissex|infantil|kids|juvenil)\b/i.test(norm)) {
      warnings.push("Incluir gênero explícito no título (+19% CTR segundo Estudo 7.1)");
    }
    if (!/\bcom\s+prote[cç][aã]o\s+solar\s+uv\s*50\+(?=$|\s|[,.;!?)])/i.test(cleanTitle)) {
      warnings.push('Fechar exatamente com "com Proteção Solar UV50+" (mais que o dobro de buscas no Estudo 7.1)');
    }
    if (!/\b(?:agro|pesca|pescaria|fazenda|rodeio|roca|campo|moto|motociclismo|pais\s+e\s+filhos)\b/i.test(norm)) {
      warnings.push("Incluir nicho ou uso secundário (Agro, Fazenda, Pesca, Rodeio)");
    }
  } else if (profile === "camisa_algodao") {
    if (!/\balgod[aã]o\b/i.test(cleanTitle)) {
      errors.push('Camiseta de algodão deve destacar "100% Algodão"');
    }
    if (/\b(?:uv\s*50|prote[cç][aã]o\s+solar|x[\s-]*tech|manga\s+longa)\b/i.test(cleanTitle)) {
      errors.push('Camiseta de algodão NÃO pode conter "UV50+", "Proteção Solar", "XTech" ou "Manga Longa"');
    }
    if (!/\bmanga\s+curta\b/i.test(cleanTitle)) {
      warnings.push('Incluir "Manga Curta"');
    }
    if (!/\b(?:masculin[oa]|feminin[oa]|baby\s*look|unissex|infantil)\b/i.test(norm)) {
      warnings.push("Incluir gênero explícito");
    }
  } else if (profile === "faca") {
    if (!/^(?:Faca|Kit Faca|Cutelo|Canivete|Conjunto Faca|Fac[aã]o)\b/i.test(cleanTitle)) {
      warnings.push("Abrir com termo de busca (Faca Artesanal / Kit Faca e Chaira / Cutelo / Canivete)");
    }
    if (/\b(Personalizad[ao]|Premium|Original|Profissional)\b/i.test(cleanTitle)) {
      warnings.push("Evitar termo enganoso sem base (Personalizada / Premium / Original / Profissional)");
    }
    const specs = cleanTitle.match(/\b(\d+\s*(?:Pol|Polegadas|"|'')|Inox\s*\d{3}|Aço Inox|Cabo de Madeira)\b/gi) || [];
    if (specs.length >= 3) {
      warnings.push(`Excesso de especificações (${specs.join(", ")}); priorize estilo buscável`);
    }
    if (!/\b(Churrasco|Ca[cç]a|Pesca|Cozinha|Camping|Campo|A[cç]ougue|Filetar|Sobreviv[eê]ncia)\b/i.test(cleanTitle)) {
      warnings.push("Sem uso principal explícito (Churrasco / Caça / Pesca / Cozinha / Campo)");
    }
    if (/Bainha/i.test(cleanTitle) && !/Couro|Sint[eé]tic|Nylon/i.test(cleanTitle)) {
      warnings.push("Bainha sem material confirmado (Couro / Sintético)");
    }
    const hasResellerBrand =
      KNOWN_RESELLER_BRANDS_RE.test(cleanTitle) ||
      KNOWN_RESELLER_BRANDS_RE.test(String(context.marca || ""));
    if (!hasResellerBrand && !/\bBRK\b/.test(cleanTitle)) {
      warnings.push("Sem marca BRK (confirme se o item é revenda)");
    }
  }

  // Cálculo de pontuação (0-25 para compatibilidade com calculateSeoAudit)
  let score = 25;
  if (len > limits.maxHard) score -= 12;
  else if (len < 60) score -= 10;
  else if (len < limits.minIdeal || len > limits.maxIdeal) score -= 4;

  score -= Math.min(15, errors.length * 6);
  score -= Math.min(8, warnings.length * 2);
  score = Math.max(0, Math.min(25, score));

  const passed = errors.length === 0 && len >= limits.minIdeal && len <= limits.maxHard;

  checklist.push({
    item: "Tamanho & Estrutura @Analista",
    passed,
    score,
    maxScore: 25,
    reason:
      errors.length > 0
        ? `${len}/${limits.maxHard} chars [${profile}] — ${errors[0]}`
        : warnings.length > 0
        ? `${len}/${limits.maxHard} chars [${profile}] — ${warnings[0]}`
        : `${len}/${limits.maxHard} chars (faixa ideal @Analista: ${limits.minIdeal}-${limits.maxIdeal}c, perfil ${profile})`,
  });

  return {
    profile,
    length: len,
    limits,
    passed,
    score,
    maxScore: 25,
    errors,
    warnings,
    checklist,
    reference: "Pesquisa SEO @Analista",
  };
}
