import {
  CATEGORIAS_OFICIAIS,
  resolveShopeeCategoryWithRule,
  getCategoryRule,
} from "../agent2-enricher/category_rules.mjs";

// Catálogo oficial de categorias válidas da Shopee (mantido para compatibilidade)
export const SHOPEE_OFFICIAL_CATEGORIES = {
  iscas: CATEGORIAS_OFICIAIS.iscas_artificiais,
  linhas: CATEGORIAS_OFICIAIS.linhas_pesca,
  varas: CATEGORIAS_OFICIAIS.varas_pesca,
  anzois: CATEGORIAS_OFICIAIS.anzois_pesca,
  acessorios_pesca: CATEGORIAS_OFICIAIS.acessorios_pesca,
  pet_caes_coleiras: CATEGORIAS_OFICIAIS.pet_caes_coleiras,
  copos_termicos: CATEGORIAS_OFICIAIS.copos_termicos,
  botas_masculinas: CATEGORIAS_OFICIAIS.botas_masculinas,
  sandalias_masculinas: CATEGORIAS_OFICIAIS.sandalias_masculinas,
  bones: CATEGORIAS_OFICIAIS.bones_chapeus,
  bandanas: CATEGORIAS_OFICIAIS.bones_chapeus,
  camisas: CATEGORIAS_OFICIAIS.camisas_masculinas,
  camisas_femininas: CATEGORIAS_OFICIAIS.camisas_femininas,
  camisas_infantis: CATEGORIAS_OFICIAIS.camisas_infantis,
  almofadas: CATEGORIAS_OFICIAIS.almofadas,
  capas_mala: CATEGORIAS_OFICIAIS.capas_mala,
  oculos: CATEGORIAS_OFICIAIS.oculos_sol,
  cutelaria_facas: CATEGORIAS_OFICIAIS.cutelaria_facas,
  bastoes_caminhada: CATEGORIAS_OFICIAIS.bastoes_caminhada,
  acampamento_caminhada: CATEGORIAS_OFICIAIS.acampamento_caminhada,
  coolers_geladeiras_camping: CATEGORIAS_OFICIAIS.coolers_geladeiras_camping,
  luvas_esportivas: CATEGORIAS_OFICIAIS.luvas_esportivas,
};

/**
 * Identifica a categoria oficial exata com base no registro central orientado a dados (category_rules.mjs).
 */
export function resolveCorrectShopeeCategory(product) {
  return resolveShopeeCategoryWithRule(product);
}


/**
 * Audita a consistência entre tipo_estoque, Depósito e "Vendido de forma diversa" (Sonic / Magis5).
 * Retorna null se consistente ou uma string descrevendo a inconsistência encontrada.
 */
export function validateProductStockAndWarehouse(product = {}) {
  const tipo = String(product.tipo_estoque || "").trim().toLowerCase();
  const dep = String(product.deposito_magis5 || "").trim();
  const divRaw = product.vendido_forma_diversa;
  const divNorm = String(divRaw ?? "").trim().toLowerCase();

  const hasImportAuditFields =
    Boolean(tipo) ||
    product.deposito_magis5 !== undefined ||
    product.vendido_forma_diversa !== undefined;

  if (!hasImportAuditFields) return null;

  if (dep && /selecione/i.test(dep)) {
    return `Depósito inválido no Magis5 ("${dep}"): anúncio não pode ficar com "Selecione...".`;
  }
  if (product.deposito_magis5 !== undefined && !dep) {
    return `Depósito vazio no Magis5: anúncio precisa ter "sankhya - ESTOQUE REVENDA" ou "sankhya - FABRICACAO".`;
  }
  if (/outlet/i.test(dep)) {
    return `Depósito proibido selecionado ("${dep}"): nunca selecionar "sankhya - OUTLET".`;
  }

  if (tipo === "fabricacao") {
    const isSim = divRaw === true || divNorm === "sim" || divNorm === "true";
    if (divRaw !== undefined && !isSim) {
      return `Combinação incoerente de estoque: tipo_estoque="fabricacao" com "Vendido de forma diversa"="${divRaw}" (esperado: Sim).`;
    }
    if (dep && !/fabricacao|fabricaç[aã]o/i.test(dep)) {
      return `Combinação incoerente de estoque: tipo_estoque="fabricacao" com Depósito="${dep}" (esperado: sankhya - FABRICACAO).`;
    }
  } else if (tipo === "revenda") {
    const isNao = divRaw === false || divNorm === "não" || divNorm === "nao" || divNorm === "false";
    if (divRaw !== undefined && !isNao) {
      return `Combinação incoerente de estoque: tipo_estoque="revenda" com "Vendido de forma diversa"="${divRaw}" (esperado: Não).`;
    }
    if (dep && !/revenda/i.test(dep)) {
      return `Combinação incoerente de estoque: tipo_estoque="revenda" com Depósito="${dep}" (esperado: sankhya - ESTOQUE REVENDA).`;
    }
  }

  return null;
}

/**
 * Classifica o erro capturado e gera uma proposta de solução estruturada.
 *
 * @param {string} rawError - Mensagem de erro capturada da tela ou log
 * @param {object} product - JSON enriquecido do produto
 * @returns {object} Diagnóstico e Proposta de Solução
 */
export function classifyErrorAndProposeSolution(rawError, product = {}) {
  const err = (rawError || "").toLowerCase();
  const stockIssue = validateProductStockAndWarehouse(product);

  // 0. Alerta de Depósito "Selecione..." ou Combinação Incoerente (Revenda x Fabricação no Sonic/Magis5)
  if (
    stockIssue ||
    err.includes("depósito") ||
    err.includes("deposito") ||
    err.includes("vendido de forma diversa") ||
    err.includes("combinação incoerente de estoque") ||
    err.includes("selecione...")
  ) {
    const detail = stockIssue || rawError;
    const expectedRule =
      product.tipo_estoque === "fabricacao"
        ? 'Depósito = "sankhya - FABRICACAO" e Vendido de forma diversa = "Sim"'
        : product.tipo_estoque === "revenda"
        ? 'Depósito = "sankhya - ESTOQUE REVENDA" e Vendido de forma diversa = "Não"'
        : 'Definir tipo_estoque ("revenda" ou "fabricacao") e reimportar no Sonic';
    return {
      codigo: "DEPOSITO_OU_ESTOQUE_INCONSISTENTE",
      tipo: "Depósito / Tipo de Estoque Incoerente",
      gravidade: "ALTA",
      badgeClass: "badge-danger",
      icone: "🏭",
      diagnostico: `Inconsistência detectada nos parâmetros de estoque/importação do Magis5 para o SKU "${product.sku || ""}": ${detail}`,
      proposta: {
        acao: "Corrigir Depósito e 'Vendido de forma diversa' no Magis5 via Sonic",
        regra_esperada: expectedRule,
        explicacao: `Garantir que ${expectedRule}, nunca deixando o depósito em "Selecione..." nem selecionando "sankhya - OUTLET".`,
        autoFixAvailable: true,
        fixType: "FIX_STOCK_WAREHOUSE",
      },
    };
  }

  // 1. Erro de Categoria Incompleta / Incompatível
  if (err.includes("finalize a seleção de categorias") || err.includes("categoria") || err.includes("subcategoria")) {
    const correctCat = resolveCorrectShopeeCategory(product);
    return {
      codigo: "CATEGORIA_INCOMPATIVEL",
      tipo: "Categoria Incompatível",
      gravidade: "ALTA",
      badgeClass: "badge-danger",
      icone: "📂",
      diagnostico: `A categoria sugerida pela IA (${product.categoria_sugerida || "indefinida"}) não correspondeu à árvore oficial exigida pela Shopee na Magis5. O formulário não encontrou os níveis filhos e bloqueou o salvamento.`,
      proposta: {
        acao: "Atualizar para a categoria oficial padronizada da Shopee",
        categoria_correta: correctCat,
        explicacao: `Ajustar o campo "categoria_sugerida" para "${correctCat}", garantindo seleção automática e sem travas no seletor da Magis5.`,
        autoFixAvailable: true,
        fixType: "UPDATE_CATEGORY",
      },
    };
  }

  // 2. Erro de SKU Duplicado
  if (err.includes("sku já cadastrado") || err.includes("já existe um produto com este sku") || err.includes("sku duplicado")) {
    return {
      codigo: "SKU_DUPLICADO",
      tipo: "SKU Já Existente na Magis5",
      gravidade: "MEDIA",
      badgeClass: "badge-warning",
      icone: "⚠️",
      diagnostico: `O SKU principal "${product.sku}" já está cadastrado em outro anúncio dentro da sua conta da Magis5 (produto criado anteriormente).`,
      proposta: {
        acao: "Marcar como Concluído ou Gerar Variação / Sufixo",
        explicacao: `Se este anúncio já foi criado manualmente no passado, a ação recomendada é marcar como "publicado" na planilha. Se for um produto novo que colidiu com SKU antigo, pode-se adicionar um sufixo (ex: "${product.sku}-V2").`,
        autoFixAvailable: true,
        fixType: "RESOLVE_DUPLICATE_SKU",
      },
    };
  }

  // 3. Erro de Limite de Fotos por Variação da Shopee
  if (err.includes("/1 imagens de variação") || err.includes("imagens de variação") || err.includes("limite de fotos")) {
    return {
      codigo: "LIMITE_FOTOS_VARIACAO",
      tipo: "Excesso de Fotos na Variação",
      gravidade: "ALTA",
      badgeClass: "badge-danger",
      icone: "📸",
      diagnostico: `A Shopee impõe um limite estrito de exatamente 1 foto por variação (1/1). Ao puxar fotos automáticas do ERP Sankhya, a variação acumulou mais de 1 foto e a Magis5 rejeitou o envio.`,
      proposta: {
        acao: "Executar Limpeza Prévia de Fotos na Variação",
        explicacao: `O Agente 3 agora expande a seção de variações e limpa todas as fotos pré-carregadas pelo ERP antes de subir a foto oficial individual, garantindo a proporção 1/1.`,
        autoFixAvailable: true,
        fixType: "CLEAN_VARIATION_IMAGES",
      },
    };
  }

  // 4. Erro de EAN Inválido / Campo Vazio
  if (err.includes("ean desse produto é inválido") || err.includes("ean") || err.includes("16 caracteres")) {
    return {
      codigo: "EAN_OU_SANKHYA_INVALIDO",
      tipo: "Código ERP / EAN Inválido",
      gravidade: "ALTA",
      badgeClass: "badge-danger",
      icone: "🔢",
      diagnostico: `O campo de código de barras ou SKU da variação recebeu um valor fora do padrão (ex: SKU com mais de 16 dígitos ou campo vazio sem código Sankhya).`,
      proposta: {
        acao: "Vincular Código Sankhya correto da Planilha",
        explicacao: `Mapear o código Sankhya exato do produto (5 dígitos) para o campo SKU da variação, permitindo a sincronização automática do EAN sem erros.`,
        autoFixAvailable: true,
        fixType: "SYNC_SANKHYA_CODE",
      },
    };
  }

  // 5. Erro Genérico ou Validação de Tela
  return {
    codigo: "VALIDACAO_FORMULARIO",
    tipo: "Validação Pendente no Formulário",
    gravidade: "MEDIA",
    badgeClass: "badge-info",
    icone: "📋",
    diagnostico: `O formulário da Magis5 não concluiu o salvamento devido à validação pendente na página. Detalhe capturado: "${rawError || "Sem mensagem explícita"}"`,
    proposta: {
      acao: "Re-processar com Modo Visível (Headed)",
      explicacao: `Executar o Agente 3 com a opção "Modo Visível" ativa no painel para inspecionar visualmente qual campo específico está exigindo preenchimento.`,
      autoFixAvailable: false,
      fixType: "MANUAL_INSPECTION",
    },
  };
}
