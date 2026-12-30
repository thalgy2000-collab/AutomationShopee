/**
 * prompt.mjs — Montagem modular de prompts para NVIDIA Build, Gemini e Groq
 *
 * Delega o prompt de sistema para `prompts/catalog/` via `prompt_loader.mjs`,
 * garantindo 2 camadas compostas em runtime, zero vazamento entre famílias
 * e rastreabilidade por `promptId`, `promptVersion` e `promptHash`.
 */

import {
  getAnalistaSeoUserBlock,
  getAnalistaSeoCompactBlock,
  detectSeoTitleProfile,
  getSeoTitleLimits,
} from "./seo_title_rules.mjs";
import {
  resolvePromptFamily,
  loadPromptBundle,
  getPromptBundleForContext,
} from "./prompt_loader.mjs";

/**
 * Gera o prompt de sistema (system instruction) modular por família de produto.
 * Retrocompatível: quando `context` é omitido, carrega o módulo `geral`.
 *
 * @param {object|null} [context=null]
 * @returns {string}
 */
export function getSystemPrompt(context = null) {
  const bundle = context
    ? getPromptBundleForContext(context)
    : loadPromptBundle("geral");
  return bundle.system;
}

function buildReferenceContextBlock(referenceContext) {
  if (!referenceContext) return "";
  const lines = [];
  if (referenceContext.title) {
    lines.push(`- Título do anúncio oficial (${referenceContext.sourceLabel || "Mercado Livre"}): "${referenceContext.title}"`);
  }
  if (referenceContext.brand) {
    lines.push(`- Marca informada: ${referenceContext.brand}`);
  }
  if (referenceContext.model) {
    lines.push(`- Modelo informado: ${referenceContext.model}`);
  }
  if (referenceContext.attributes && typeof referenceContext.attributes === "object") {
    const attrEntries = Object.entries(referenceContext.attributes)
      .filter(([k, v]) => k && v)
      .map(([k, v]) => `  • ${k}: ${v}`);
    if (attrEntries.length > 0) {
      lines.push(`- Ficha técnica oficial:\n${attrEntries.join("\n")}`);
    }
  }
  if (referenceContext.description) {
    const cleanDesc = String(referenceContext.description).trim().slice(0, 2200);
    if (cleanDesc) {
      lines.push(`- Descrição de referência do anúncio oficial:\n"""\n${cleanDesc}\n"""`);
    }
  }
  if (lines.length === 0) return "";
  return `\n\nDADOS TÉCNICOS REAIS DO ANÚNCIO OFICIAL BRK (use medidas, peso, materiais e características reais abaixo, adaptando para as regras da Shopee — SEM SKU, SEM emojis, SEM asteriscos; NÃO gere tabela de medidas nem blocos de cuidados fixos (inseridos automaticamente pelo sistema para camisas); NUNCA coloque tamanho individual na descrição):\n${lines.join("\n")}`;
}

function getFamilyUserTemplate(family) {
  if (family === "camisas_uv") {
    return {
      categoriaExemplo: "Roupas Masculinas > Blusas > Camisas",
      atributosExemplo: `{
    "pais_de_origem": "Brasil",
    "material": "XTech-Pro",
    "gola": "Gola Alta",
    "ocasiao": "Fazenda",
    "estampa": "Nome curto da estampa",
    "comprimento_da_manga": "Manga Comprida",
    "estilo": "Agro",
    "condicao": "Novo",
    "quantidade_da_embalagem": 1,
    "quantidade_por_pacote": 1,
    "produto_personalizado": "Não"
  }`,
      descOrientacao:
        'Para "descricao", escreva apenas: Título comercial sem SKU, parágrafo introdutório de conversão e bullet points com diferenciais verificáveis do modelo/estampa (ZERO promessas de "antiodor"/"segura cheiro"). NÃO gere "Cuidados para Conservação", "Diferenciais da Camisa BRK", "Tabela de Medidas Total" nem aviso de direitos autorais.',
    };
  }

  if (family === "camisetas_algodao") {
    return {
      categoriaExemplo: "Roupas Masculinas > Blusas > Camisetas",
      atributosExemplo: `{
    "pais_de_origem": "Brasil",
    "material": "Algodão",
    "gola": "Gola Redonda",
    "ocasiao": "Fazenda",
    "estampa": "Nome curto da estampa",
    "comprimento_da_manga": "Manga Curta",
    "estilo": "Agro",
    "condicao": "Novo",
    "quantidade_da_embalagem": 1,
    "quantidade_por_pacote": 1,
    "produto_personalizado": "Não"
  }`,
      descOrientacao:
        'Para "descricao", escreva apenas: Título comercial sem SKU, parágrafo introdutório focado em conforto/caimento da malha 100% algodão e bullet points verificáveis (ZERO "UV50+", "XTech-Pro", "Manga Longa" ou "antiodor"/"segura cheiro"). NÃO gere "Cuidados para Conservação", "Diferenciais da Camisa BRK", "Tabela de Medidas Total" nem aviso de direitos autorais.',
    };
  }

  if (family === "cutelaria_facas") {
    return {
      categoriaExemplo:
        "Esportes e Atividades ao Ar Livre > Equipamentos Esportivos e Recreação ao Ar Livre > Acampamento e Caminhada > Facas de Acampamento e Kits de Sobrevivência",
      atributosExemplo: `{
    "pais_de_origem": "Brasil",
    "condicao": "Novo",
    "duracao_da_garantia": "1 Mês",
    "material": "Aço Inox e Madeira",
    "quantidade_da_embalagem": 1,
    "quantidade_por_pacote": 1,
    "produto_personalizado": "Não"
  }`,
      descOrientacao:
        'Para "descricao", siga: Título comercial sem SKU, Introdução destacando acabamento/empunhadura e uso, Diferenciais (bullets objetivos baseados em fatos reais) e Especificações (sem inventar aço, dureza HRC ou comprimento da lâmina).',
    };
  }

  if (family === "pesca") {
    return {
      categoriaExemplo:
        "Esportes e Atividades ao Ar Livre > Equipamentos Esportivos e Recreação ao Ar Livre > Pescaria > Iscas",
      atributosExemplo: `{
    "pais_de_origem": "Brasil",
    "peso_do_produto": "ex: 10g",
    "duracao_da_garantia": "1 Mês",
    "material": "Plástico ABS",
    "estampa": "Holográfica / Realista",
    "condicao": "Novo",
    "comprimento": "ex: 9 cm",
    "dimensoes_do_produto": "ex: 2 x 2 x 9 cm",
    "quantidade_da_embalagem": 1,
    "tamanho_do_pacote": "3 x 20 x 30 cm",
    "produto_personalizado": "Não",
    "quantidade_por_pacote": 1,
    "tipo_isca": "Meia-Água / Floating",
    "flutuabilidade": "Floating"
  }`,
      descOrientacao:
        'Para "descricao", siga: Título comercial com especificações reais, Introdução, Por que escolher este produto (3 a 5 bullets), Indicado para pescar, Especificações (apenas fatos confirmados) e Dicas de uso.',
    };
  }

  if (family === "acessorios_vestuario") {
    return {
      categoriaExemplo: "Acessórios de Moda > Bonés, Chapéus e Toucas",
      atributosExemplo: `{
    "genero": "Unissex",
    "pais_de_origem": "Brasil",
    "material": "Poliéster",
    "estampa": "Nome curto da estampa",
    "estilo_de_chapeu": "Bandana",
    "tipo_de_couro": "",
    "condicao": "Novo",
    "numero_de_registro_da_fda": "",
    "quantidade_da_embalagem": 1,
    "tamanho_do_pacote": "",
    "produto_personalizado": "Não",
    "quantidade_por_pacote": 1
  }`,
      descOrientacao:
        'Para "descricao", mantenha estrutura limpa: Título comercial sem SKU, Introdução persuasiva, Diferenciais, Especificações reais e Dicas de uso/conservação.',
    };
  }

  if (family === "casa_viagem_outdoor") {
    return {
      categoriaExemplo: "Casa e Decoração > Móveis > Almofadas",
      atributosExemplo: `{
    "pais_de_origem": "Brasil",
    "condicao": "Novo",
    "duracao_da_garantia": "1 Mês",
    "quantidade_da_embalagem": 1,
    "quantidade_por_pacote": 1,
    "produto_personalizado": "Não"
  }`,
      descOrientacao:
        'Para "descricao", mantenha estrutura limpa: Título comercial sem SKU, Introdução persuasiva, Diferenciais verificáveis, Especificações reais e Dicas de uso/conservação. (Atenção: para capas de almofada, "quantidade_por_pacote" DEVE ficar "".)',
    };
  }

  return {
    categoriaExemplo: "Nível1 > Nível2 > Nível3",
    atributosExemplo: `{
    "pais_de_origem": "Brasil",
    "condicao": "Novo",
    "duracao_da_garantia": "1 Mês",
    "quantidade_da_embalagem": 1,
    "quantidade_por_pacote": 1,
    "produto_personalizado": "Não"
  }`,
    descOrientacao:
      'Para "descricao", siga: Título comercial sem SKU, Introdução de conversão, Por que escolher (bullets), Especificações reais e Dicas de uso.',
  };
}

/**
 * Gera o prompt do usuário para um produto específico ou produto pai.
 *
 * @param {string} sku - Código SKU do produto ou Código Pai
 * @param {string} tituloBruto - Título original do fornecedor
 * @param {number} imageCount - Quantidade de imagens sendo enviadas
 * @param {Array<string>} variacoesList - Lista de variações se for produto pai
 * @param {object|null} [referenceContext=null] - Dados reais coletados do anúncio oficial (Mercado Livre)
 * @returns {string} Prompt formatado
 */
export function getUserPrompt(sku, tituloBruto, imageCount, variacoesList = [], referenceContext = null) {
  const varInfo =
    variacoesList.length > 0
      ? `\nATENÇÃO - PRODUTO PAI: Este anúncio agrupa ${variacoesList.length} variações (sufixos: ${variacoesList.join(", ")}).\nO título gerado para a Shopee DEVE ser exclusivo do produto pai, SEM fixar nenhuma cor ou sufixo específico no título.`
      : "";
  const refBlock = buildReferenceContextBlock(referenceContext);
  const seoContext = {
    sku,
    titulo_bruto: tituloBruto,
    title: referenceContext?.title || "",
    modelo: referenceContext?.model || "",
  };
  const seoLimits = getSeoTitleLimits(seoContext);
  const seoUserBlock = getAnalistaSeoUserBlock(seoContext);
  const family = resolvePromptFamily(seoContext);
  const tpl = getFamilyUserTemplate(family);
  const imgIntro =
    imageCount > 0
      ? `Analise ${imageCount > 1 ? `estas ${imageCount} imagens` : "esta imagem"} do produto e o título original abaixo.`
      : "Com base exclusivamente nas informações textuais abaixo (sem inventar detalhes visuais não informados), gere o cadastro do produto.";

  return `${imgIntro}

Título original do fornecedor: "${tituloBruto}"
Código SKU / Pai: "${sku}"${varInfo}${refBlock}${seoUserBlock}

REGRA CRÍTICA: NUNCA COLOQUE O SKU ("${sku}") NO TÍTULO PRINCIPAL OU ALTERNATIVOS!
REGRA CRÍTICA DE DESCRIÇÃO: NUNCA coloque emojis, NUNCA use asteriscos (* ou **), NUNCA coloque SKU na descrição; NÃO gere tabela de medidas nem blocos de cuidados fixos (inseridos automaticamente pelo sistema para camisas); NUNCA coloque tamanho individual na descrição.
${tpl.descOrientacao}

Gere um JSON com esta estrutura EXATA:

{
  "sku": "${sku}",
  "titulo_shopee": "Título principal seguindo as Diretrizes Oficiais de SEO Shopee BRK (${seoLimits.minIdeal} a ${seoLimits.maxIdeal} chars, máx ${seoLimits.maxHard}, Title Case)",
  "titulos_alternativos": [
    "Opção 2 de título seguindo as Diretrizes Oficiais de SEO Shopee BRK focando em outro uso/busca (${seoLimits.minIdeal}-${seoLimits.maxIdeal} chars, máx ${seoLimits.maxHard})",
    "Opção 3 de título seguindo as Diretrizes Oficiais de SEO Shopee BRK focando em variação de nicho (${seoLimits.minIdeal}-${seoLimits.maxIdeal} chars, máx ${seoLimits.maxHard})"
  ],
  "marca": "Nome da marca extraída",
  "modelo": "Nome comercial amigável e visual do produto (ex: FUSION AZUL, São Bento Medalhão — NUNCA código SKU)",
  "categoria_sugerida": "${tpl.categoriaExemplo}",
  "descricao": "Texto da descrição estruturada limpa conforme instruções acima",
  "atributos": ${tpl.atributosExemplo},
  "variacoes": [
    {
      "tipo": "Cor ou Tamanho",
      "valor": "Nome da variação"
    }
  ],
  "palavras_chave": ["termo1", "termo2", "termo3", "termo4", "termo5"]
}

NOTAS sobre este produto:
- O array "titulos_alternativos" DEVE conter exatamente 2 títulos complementares para testes A/B, seguindo as Diretrizes Oficiais de SEO Shopee BRK (${seoLimits.minIdeal}-${seoLimits.maxIdeal} chars, máx ${seoLimits.maxHard})
- Se não houver variações visíveis, use "variacoes": []
- Extraia QUANTIDADE do título se houver (ex: "QUANTIDADE:10" → "quantidade": "10 unidades")
- Extraia CORES do título se houver (ex: "CORES:A" ou "CORES:SAKURA PEARL" → usar como variação)
- Extraia MODELOS do título se houver (ex: "MODELOS:9/0 20CM 80LBS")
- Inclua apenas atributos que você consegue identificar com confiança
- As palavras-chave devem ser termos reais de busca na Shopee coerentes com o nicho específico deste produto (agro, pesca, country, cutelaria, casa, acessórios etc.)`;
}

/**
 * System Prompt modular especializado para geração de Kits e Combos de múltiplos produtos.
 *
 * @param {object|null} [context=null]
 * @returns {string}
 */
export function getKitSystemPrompt(context = null) {
  const family = context ? resolvePromptFamily(context) : "geral";
  return loadPromptBundle(family, { isKit: true }).system;
}

function getKitProfileDefaults(profile, itemCount) {
  if (profile === "bandana") {
    return {
      categoriaSugerida: "Acessórios de Moda > Bonés, Chapéus e Toucas",
      atributosExemplo: `    "genero": "Unissex",
    "pais_de_origem": "Brasil",
    "material": "Poliéster",
    "estampa": "Bandeira do Brasil / Camuflada",
    "estilo_de_chapeu": "Bandana",
    "tipo_de_couro": "",
    "condicao": "Novo",
    "numero_de_registro_da_fda": "",
    "quantidade_da_embalagem": ${itemCount},
    "tamanho_do_pacote": "",
    "produto_personalizado": "Não",
    "quantidade_por_pacote": ${itemCount}`,
      keywords: ["kit bandana", "tubeneck brk", "protecao solar uv50"],
    };
  }

  if (profile === "faca") {
    return {
      categoriaSugerida:
        "Esportes e Atividades ao Ar Livre > Equipamentos Esportivos e Recreação ao Ar Livre > Acampamento e Caminhada > Facas de Acampamento e Kits de Sobrevivência",
      atributosExemplo: `    "pais_de_origem": "Brasil",
    "condicao": "Novo",
    "duracao_da_garantia": "1 Mês",
    "material": "Aço Inox e Madeira",
    "quantidade_da_embalagem": ${itemCount},
    "quantidade_por_pacote": ${itemCount},
    "produto_personalizado": "Não"`,
      keywords: ["kit faca e chaira", "faca artesanal", "churrasco campo"],
    };
  }

  if (profile === "camisa_algodao") {
    return {
      categoriaSugerida: "Roupas Masculinas > Blusas > Camisetas",
      atributosExemplo: `    "pais_de_origem": "Brasil",
    "quantidade_por_pacote": ${itemCount},
    "quantidade_da_embalagem": ${itemCount},
    "produto_personalizado": "Não",
    "condicao": "Novo",
    "material": "Algodão",
    "gola": "Gola Redonda",
    "comprimento_da_manga": "Manga Curta",
    "estilo": "Agro",
    "ocasiao": "Fazenda / Casual"`,
      keywords: ["kit camiseta algodao", "camiseta agro brk", "manga curta"],
    };
  }

  if (profile === "camisa_uv") {
    return {
      categoriaSugerida: "Roupas Masculinas > Blusas > Camisas",
      atributosExemplo: `    "pais_de_origem": "Brasil",
    "quantidade_por_pacote": ${itemCount},
    "quantidade_da_embalagem": ${itemCount},
    "produto_personalizado": "Não",
    "condicao": "Novo",
    "material": "XTech-Pro",
    "gola": "Gola Alta",
    "comprimento_da_manga": "Manga Comprida",
    "estilo": "Agro / Esportivo / Pesca",
    "ocasiao": "Fazenda / Pesca"`,
      keywords: ["kit camisa agro", "camisa brk", "protecao solar uv50"],
    };
  }

  return {
    categoriaSugerida: "Nível1 > Nível2 > Nível3",
    atributosExemplo: `    "pais_de_origem": "Brasil",
    "quantidade_por_pacote": ${itemCount},
    "quantidade_da_embalagem": ${itemCount},
    "produto_personalizado": "Não",
    "condicao": "Novo"`,
    keywords: ["kit", "combo brk", "conjunto"],
  };
}

/**
 * Prompt do usuário para geração de Kit a partir de produtos componentes.
 *
 * @param {Array<string>} skus
 * @param {Array<object>} produtos
 * @param {string} [orientacaoUsuario=""]
 * @param {{ hasImages?: boolean }} [options={}]
 */
export function getKitUserPrompt(skus, produtos, orientacaoUsuario = "", options = {}) {
  const hasImages = options?.hasImages !== false;

  const itensDesc = produtos
    .map((p, idx) => {
      return `Item #${idx + 1}:
  - SKU: ${p.sku}
  - Título Base: ${p.titulo_shopee || p.titulo_bruto || p.title || p.sku}
  - Marca: ${p.marca || "BRK"}
  - Categoria/Tipo: ${p.modelo || p.tipo || "Vestuário / Equipamento"}
  - Preço Unitário: R$ ${p.preco?.preco_atual || p.preco?.preco_sem_promocao || "Sob consulta"}`;
    })
    .join("\n\n");

  const allComponentsTitle = produtos
    .map((p) => `${p.titulo_shopee || p.titulo_bruto || p.title || ""} ${p.modelo || ""}`)
    .join(" ")
    .trim();

  const profileContext = {
    sku: skus[0] || "",
    titulo_bruto: `${orientacaoUsuario || ""} ${allComponentsTitle}`.trim(),
    modelo: produtos.map((p) => p.modelo || "").join(" ").trim(),
  };
  const seoProfile = detectSeoTitleProfile(profileContext);
  const { categoriaSugerida, atributosExemplo, keywords } = getKitProfileDefaults(
    seoProfile,
    produtos.length
  );

  const compactSeoRule = getAnalistaSeoCompactBlock({
    ...profileContext,
    categoria_sugerida: categoriaSugerida,
  });

  const mediaInstruction = hasImages
    ? "Analise as imagens anexadas dos produtos componentes e retorne o JSON estruturado:"
    : "Com base exclusivamente nas informações textuais dos produtos componentes acima (sem inventar detalhes visuais não informados), retorne o JSON estruturado:";

  return `Gere um anúncio completo de KIT / COMBO para a Shopee seguindo as Diretrizes Oficiais de SEO Shopee BRK combinando os produtos abaixo:

${compactSeoRule}

PRODUTOS QUE COMPÕEM O KIT (${produtos.length} itens):
${itensDesc}

${orientacaoUsuario ? `ORIENTAÇÃO DO CLIENTE PARA O KIT: "${orientacaoUsuario}"\n` : ""}
REGRA CRÍTICA E ABSOLUTA: NUNCA coloque os códigos SKU (${skus.join(", ")}) nem pipes (|) no "titulo_shopee" ou "titulos_alternativos"!
REGRA CRÍTICA DE DESCRIÇÃO: Na "descricao", NUNCA coloque emojis, NUNCA use asteriscos (* ou **), NUNCA coloque códigos SKU; NÃO gere tabela de medidas nem blocos de cuidados fixos (inseridos automaticamente pelo sistema quando o kit contiver camisas); NUNCA coloque tamanho individual na descrição.

${mediaInstruction}
{
  "titulo_shopee": "Título comercial do kit para Shopee (SEM NENHUM SKU NO TÍTULO, máx 100 chars)",
  "titulos_alternativos": [
    "Opção alternativa 1 focando em benefícios comerciais (SEM SKU, máx 100 chars)",
    "Opção alternativa 2 focando em utilidade e economia (SEM SKU, máx 100 chars)"
  ],
  "marca": "BRK",
  "modelo": "Nome comercial amigável do kit (SEM SKU)",
  "categoria_sugerida": "${categoriaSugerida}",
  "descricao": "Descrição estruturada completa conforme o padrão obrigatório para kits",
  "atributos": {
${atributosExemplo}
  },
  "palavras_chave": ${JSON.stringify(keywords)}
}`;
}

/**
 * Prompts para Groq reutilizando o mesmo módulo da família (zero divergência entre provedores).
 * Retorna `{ system, user, promptMeta }`, mantendo retrocompatibilidade com quem lê `{ system, user }`.
 */
export function getCompactGroqPrompts(sku, tituloBruto, variacoesList = [], referenceContext = null) {
  const seoContext = {
    sku,
    titulo_bruto: tituloBruto,
    title: referenceContext?.title || "",
    modelo: referenceContext?.model || "",
  };
  const promptMeta = getPromptBundleForContext(seoContext);
  const seoProfile = detectSeoTitleProfile(seoContext);
  const seoLimits = getSeoTitleLimits(seoProfile);
  const seoCompactBlock = getAnalistaSeoCompactBlock(seoContext);

  const isCotton = seoProfile === "camisa_algodao";
  const isCamisa = seoProfile === "camisa_uv" || isCotton;
  const isBandana = seoProfile === "bandana";
  const isFaca = seoProfile === "faca";
  const isIsca = /isca/i.test(tituloBruto);

  const defaultCat = isBandana
    ? "Acessórios de Moda > Bonés, Chapéus e Toucas"
    : isFaca
    ? "Esportes e Atividades ao Ar Livre > Equipamentos Esportivos e Recreação ao Ar Livre > Acampamento e Caminhada > Facas de Acampamento e Kits de Sobrevivência"
    : isCotton
    ? "Roupas Masculinas > Blusas > Camisetas"
    : isCamisa
    ? "Roupas Masculinas > Blusas > Camisas"
    : isIsca
    ? "Esportes e Atividades ao Ar Livre > Equipamentos Esportivos e Recreação ao Ar Livre > Pescaria > Iscas"
    : "Esportes e Atividades ao Ar Livre > Equipamentos Esportivos e Recreação ao Ar Livre > Pescaria > Acessórios de Pesca";

  const defaultMaterial = isCotton
    ? "Algodão"
    : isCamisa
    ? "XTech-Pro"
    : isBandana
    ? "Poliéster"
    : isFaca
    ? "Aço Inox e Madeira"
    : isIsca
    ? "Plástico ABS"
    : "Poliéster";

  const shirtAttrsSnippet = isCotton
    ? ',\n    "gola": "Gola Redonda",\n    "comprimento_da_manga": "Manga Curta",\n    "estilo": "Agro",\n    "ocasiao": "Fazenda"'
    : isCamisa
    ? ',\n    "gola": "Gola Alta",\n    "comprimento_da_manga": "Manga Comprida",\n    "estilo": "Agro / Pesca",\n    "ocasiao": "Fazenda / Pesca"'
    : "";

  const system = `${promptMeta.system}

MOLDE JSON OBRIGATÓRIO:
{
  "sku": "${sku}",
  "titulo_shopee": "Título SEO Shopee BRK (${seoLimits.minIdeal}-${seoLimits.maxIdeal} chars, máx ${seoLimits.maxHard}, sem SKU, Title Case)",
  "titulos_alternativos": [
    "Opção 2 de título SEO Shopee BRK (${seoLimits.minIdeal}-${seoLimits.maxIdeal} chars, máx ${seoLimits.maxHard}, sem SKU)",
    "Opção 3 de título SEO Shopee BRK (${seoLimits.minIdeal}-${seoLimits.maxIdeal} chars, máx ${seoLimits.maxHard}, sem SKU)"
  ],
  "marca": "BRK",
  "modelo": "Nome comercial amigável e visual do produto (ex: FUSION AZUL, São Bento Medalhão — NUNCA código SKU)",
  "categoria_sugerida": "${defaultCat}",
  "descricao": "Texto da descrição profissional sem emojis, sem asteriscos, sem SKUs e sem tamanhos/medidas no texto",
  "atributos": {
    "pais_de_origem": "Brasil",
    "condicao": "Novo",
    "material": "${defaultMaterial}",
    "quantidade_por_pacote": 1,
    "quantidade_da_embalagem": 1,
    "produto_personalizado": "Não"${shirtAttrsSnippet}
  },
  "variacoes": [],
  "palavras_chave": ["termo1", "termo2", "termo3", "termo4", "termo5"]
}`;

  const varText = variacoesList.length > 0 ? `\nVariações disponíveis: ${variacoesList.join(", ")}` : "";
  const refBlock = buildReferenceContextBlock(referenceContext);
  const user = `Produto: "${tituloBruto}"\nSKU Pai: "${sku}"${varText}${refBlock}\n\n${seoCompactBlock}\nGere o JSON completo do anúncio Shopee.`;

  return { system, user, promptMeta };
}
