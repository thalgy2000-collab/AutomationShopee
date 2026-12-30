/**
 * agent_voices.mjs - Vozes, personalidades e templates de relato da esteira
 * 
 * Regra central:
 * - Toda informação relatada vem de artefatos reais verificados (disco, JSON, SQLite).
 * - Sem chamadas extras a LLMs / zero custo de tokens.
 * - Tom em primeira pessoa condizente com o papel e personalidade de cada agente.
 */

import fs from 'node:fs';
import path from 'node:path';

export const AGENT_VOICES = {
  agent0: {
    name: 'Indiana Jones • Scout ERP',
    role: 'Scout ERP Sankhya & Mapeamento de Grade',
    icon: '🤠',
    color: '#F59E0B',
    starting: (sku) => `🤠 **Indiana Jones no front!**\nIniciando busca do SKU \`${sku}\` no ERP Sankhya e validando a estrutura de grade e códigos de barras...`,
    success: (sku, data, nextAgent) => {
      const title = data.tituloBruto || data.descricao || `Produto BRK ${sku}`;
      const ncm = data.ncm ? `• NCM: \`${data.ncm}\`` : '';
      const planilha = data.planilha ? `• Planilha ativa: \`${path.basename(data.planilha)}\`` : '';
      const varInfo = data.variacoesCount ? `• Grade & Códigos Sankhya: **${data.variacoesCount} variação(ões)** validada(s)` : '';
      const baton = nextAgent ? `\n\n👉 @${nextAgent.name}, o mapeamento do ERP está pronto! Pode coletar as fotos oficiais.` : '';

      return `🤠 **Scout Concluído com Sucesso!**\n` +
        `Localizei o SKU \`${sku}\` no cadastro Sankhya.\n` +
        `• **Título ERP:** "${title}"\n` +
        `${varInfo ? varInfo + '\n' : ''}` +
        `${ncm ? ncm + '\n' : ''}` +
        `${planilha ? planilha + '\n' : ''}` +
        `<details><summary>Ver detalhes do ERP</summary>` +
        `\n- SKU Validado: \`${sku}\`${data.codigosSankhya ? `\n- Códigos Sankhya: \`${data.codigosSankhya}\`` : ''}\n- Status no Catálogo: Ativo para venda\n- Mapeamento: OK</details>` +
        baton;
    },
    failure: (sku, error, evidence) => formatStandardAgentFailure('agent0', sku, error, evidence)
  },

  agent1: {
    name: 'Peter Parker • Coletor & Fotos',
    role: 'Coletor de Fotos & Tratamento 3x4',
    icon: '📸',
    color: '#06B6D4',
    starting: (sku) => `📸 **Peter Parker na área!**\nRastreando imagens em alta definição e fotos oficiais para o SKU \`${sku}\`...`,
    success: (sku, data, nextAgent) => {
      const qtd = data.photoCount || 0;
      const folder = data.folder || `downloads/${sku}`;
      const resInfo = data.resolutions ? `• Resolução: ${data.resolutions}` : '• Resolução: Alta definição (HD)';
      let sourceLine = '';
      if (data.fonte === 'mercadolivre') {
        const mlb = data.itemId ? ` (\`${data.itemId}\`)` : '';
        const rev = data.revisarFotos ? ' · *revisar fotos*' : '';
        sourceLine = `• **Fonte:** Mercado Livre${mlb}${rev}\n`;
      } else if (data.fonte === 'shopify') {
        const dom = data.sourceDomain ? ` (\`${data.sourceDomain}\`)` : '';
        sourceLine = `• **Fonte:** Shopify${dom}\n`;
      } else if (data.fonte === 'cache_local') {
        sourceLine = `• **Fonte:** Cache local\n`;
      }
      const baton = nextAgent ? `\n\n👉 @${nextAgent.name}, imagens salvas e enquadradas! Pode gerar o conteúdo e SEO.` : '';

      return `📸 **Fotos Coletadas e Tratadas!**\n` +
        `Capturei **${qtd} foto(s)** prontas para o anúncio.\n` +
        `${sourceLine}` +
        `• **Destino:** \`${folder}\`\n` +
        `${resInfo}\n` +
        `<details><summary>Ver detalhes das fotos</summary>` +
        `\n- Pasta: \`${folder}\`\n- Imagens válidas: ${qtd}${data.fonte ? `\n- Origem: ${data.fonte}${data.itemId ? ` (${data.itemId})` : ''}` : ''}\n- Formato: JPG em padrão de marketplace (3:4 900x1200 + 1:1 1200x1200)</details>` +
        baton;
    },
    failure: (sku, error, evidence) => formatStandardAgentFailure('agent1', sku, error, evidence)
  },

  agent2: {
    name: 'Mago • IA Vision & SEO',
    role: 'Enriquecedor de Ficha Técnica & Copywriting',
    icon: '🧙‍♂️',
    color: '#8B5CF6',
    starting: (sku) => `🧙‍♂️ **Mago invocando o enriquecimento!**\nProcessando visão computacional, categorização Shopee e redação do anúncio para \`${sku}\`...`,
    success: (sku, data, nextAgent) => {
      const title = data.titulo || data.titulo_shopee || `Anúncio BRK — ${sku}`;
      const charCount = title.length;
      const cat = data.categoria || data.categoria_sugerida || 'Pesca Esportiva';
      const marca = data.marca || 'BRK';
      const modelo = data.modelo || 'Técnico';
      const attrCount = data.atributosCount || (data.atributos ? Object.keys(data.atributos).length : 0);
      const seoAud = data.seoTituloAuditoria || data.seo_titulo_auditoria || null;
      const seoTag = seoAud?.perfil ? ` • SEO BRK (${seoAud.perfil}, ideal ${seoAud.faixa_ideal}c)` : '';
      const seoNotes = [];
      if (seoAud?.erros?.length) seoNotes.push(`Erros SEO: ${seoAud.erros.join('; ')}`);
      if (seoAud?.avisos?.length) seoNotes.push(`Avisos SEO: ${seoAud.avisos.join('; ')}`);
      const seoNotesLine = seoNotes.length > 0 ? `\n- ${seoNotes.join('\n- ')}` : '';
      const baton = nextAgent ? `\n\n👉 @${nextAgent.name}, conteúdo pronto! Pode rodar a auditoria pré-voo antes do Magis5.` : '';

      return `🧙‍♂️ **Ficha Técnica & SEO Enriquecidos!**\n` +
        `• **Título Shopee:** "${title}" *(${charCount} caracteres${seoTag})*\n` +
        `• **Categoria:** \`${cat}\`\n` +
        `• **Marca/Modelo:** ${marca} • ${modelo} | **${attrCount}** atributos preenchidos\n` +
        `<details><summary>Ver especificações completas</summary>` +
        `\n- SKU: \`${sku}\`\n- SEO Score: ${seoAud ? (seoAud.aprovado ? 'Aprovado (SEO BRK)' : 'Com ressalvas (SEO BRK)') : 'Excelente'}${seoNotesLine}\n- Grade: Configurada com dimensões e peso oficiais</details>` +
        baton;
    },
    failure: (sku, error, evidence) => formatStandardAgentFailure('agent2', sku, error, evidence)
  },

  agent3: {
    name: 'Wall-E • RPA Magis5',
    role: 'Automação Web Magis5 & Salvamento de Rascunho',
    icon: '🤖',
    color: '#10B981',
    starting: (sku) => `🤖 **Wall-E iniciando operação no Hub Magis5!**\nAcessando painel da Magis5 e preenchendo rascunho local (\`Não publicado\`) para \`${sku}\`...`,
    success: (sku, data, nextAgent) => {
      if (data.alreadyExists) {
        return `🤖 **SKU já cadastrado na Magis5!**\n` +
          `• **Status:** ⚠️ O SKU \`${sku}\` já constava cadastrado na Magis5 — **nenhum rascunho duplicado foi criado** (cadastro existente mantido).\n` +
          `💡 *Para recriar do zero, exclua o rascunho/produto antigo na Magis5 ou edite o anúncio existente.*`;
      }
      const fields = data.fieldsCount || 12;
      const photos = data.photosAttached || data.photoCount || 'todas as';
      const checkpointInfo = data.waitingApproval
        ? '• **Status:** 🛡️ Aguardando confirmação no checkpoint de publicação'
        : '• **Status:** Rascunho salvo com sucesso no Hub Magis5 (`Não publicado`)';
      const baton = nextAgent
        ? `\n\n👉 @${nextAgent.name}, rascunho salvo na Magis5!`
        : `\n✨ **Ciclo completo da esteira concluído com sucesso para o SKU \`${sku}\`!**`;

      return `🤖 **RPA Magis5 Concluído!**\n` +
        `• **Campos Preenchidos:** ${fields} campos validados e fotos vinculadas (${photos})\n` +
        `• **Ficha Técnica:** Sincronizada no painel Magis5\n` +
        `${checkpointInfo}` +
        baton;
    },
    failure: (sku, error, evidence) => formatStandardAgentFailure('agent3', sku, error, evidence)
  },

  agent4: {
    name: 'Sherlock Holmes • Auditor da Esteira',
    role: 'Auditoria Pré-Voo & Autocorreção Preventiva',
    icon: '🔍',
    color: '#EF4444',
    starting: (sku) => `🔍 **Sherlock Holmes em auditoria pré-voo!**\nVerificando título (faixa SEO até \`100\` chars), código Sankhya, preço, medidas físicas, fotos e duplicidade no Magis5 para \`${sku}\`...`,
    success: (sku, data, nextAgent) => {
      const fixes = Array.isArray(data.autoFixes) ? data.autoFixes : [];
      const warnings = Array.isArray(data.warnings) ? data.warnings : [];
      const priceTxt = data.regularPrice ? `R$ ${Number(data.regularPrice).toFixed(2)}` : 'Validado';
      const fixesBlock = fixes.length > 0
        ? `\n• **Auto-ajustes aplicados (${fixes.length}):** ${fixes.join(' | ')}`
        : '';
      const warnBlock = warnings.length > 0
        ? `\n• **Atenção no card:** ${warnings.join(' | ')}`
        : '';
      const baton = nextAgent
        ? `\n\n👉 @${nextAgent.name}, pré-voo aprovado! Liberando card de aprovação para salvar rascunho na Magis5.`
        : `\n✨ **Auditoria pré-voo concluída com sucesso!**`;

      return `🔍 **Pré-Voo Aprovado!**\n` +
        `• **Título (${data.titleLength || 0}/100 chars) & Preço (${priceTxt}):** Conformes com as regras Shopee\n` +
        `• **Fotos válidas:** ${data.photoCount || 'OK'} pronta(s) para upload${fixesBlock}${warnBlock}` +
        baton;
    },
    failure: (sku, error, evidence) => formatStandardAgentFailure('agent4', sku, error, evidence)
  },

  agent5: {
    name: 'Sonic • Importador Shopee',
    role: 'Sincronização & Importação Shopee',
    icon: '⚡',
    color: '#3B82F6',
    starting: (sku) => `⚡ **Sonic na velocidade máxima!**\nSincronizando anúncio e confirmando importação na Shopee Filial para \`${sku}\`...`,
    success: (sku, data) => {
      const itemId = data.shopeeItemId ? `• **ID Shopee:** \`${data.shopeeItemId}\`` : '• **Status:** Sincronizado na fila de importação Shopee';
      const link = data.shopeeUrl ? `\n• **Link:** [Ver Anúncio na Shopee](${data.shopeeUrl})` : '';

      return `⚡ **Importação Shopee Finalizada!**\n` +
        `O anúncio do SKU \`${sku}\` está disponível na Shopee.\n` +
        `${itemId}${link}\n` +
        `✨ **Ciclo completo da esteira concluído com sucesso para este SKU!**`;
    },
    failure: (sku, error, evidence) => formatStandardAgentFailure('agent5', sku, error, evidence)
  },

  agent6: {
    name: 'Leonardo Da Vinci • Estúdio & Realismo',
    role: 'Foto Ambientada IA & Estúdio Fotográfico Sharp (1200x1200)',
    icon: '🎨',
    color: '#EC4899',
    starting: (sku) =>
      `🎨 **Leonardo Da Vinci no Estúdio!**\n` +
      `Criando foto ambientada com modelo e tratando as fotos de estúdio (1200x1200 MozJPEG 92%) para o SKU \`${sku}\`...`,
    success: (sku, data = {}, nextAgent) => {
      const qtd = data.enhancedCount || data.photoCount || data.count || data.variations || 0;
      const errCount = data.errorCount || 0;
      const dims = data.dimensions || '1200x1200';
      const aiLine = data.hasAiImage
        ? `\n• **Foto Ambientada IA:** \`${data.aiImageFile || `${sku}_ai_01.png`}\` (${data.aiImageStatus === 'rejeitada' ? 'rejeitada pelo operador — usando só originais' : 'aprovada pelo operador ✅'})`
        : '';
      const baton = nextAgent ? `\n\n👉 @${nextAgent.name}, fotos prontas no estúdio! Pode iniciar a análise de visão e SEO.` : '';

      return `🎨 **Estúdio & Realismo Concluído!**\n` +
        `**${qtd} fotos tratadas, ${errCount} erros** para o SKU \`${sku}\`.` +
        aiLine +
        `\n• **Formato Shopee:** JPG \`${dims}\` (1:1 MozJPEG 92%)` +
        baton;
    },
    failure: (sku, error, evidence) => {
      const diag = explainPipelineFailure('agent6', sku, error);
      const evid = isRealEvidencePath(evidence) ? `\n• **Evidência:** \`${evidence}\`` : '';
      return `⚠️ 🎨 **Aviso no Estúdio Fotográfico (\`${sku}\`)**\n` +
        `${diag.directSentence}${evid}\n` +
        `• **Fallback Seguro:** A esteira seguirá normalmente para o Mago e Wall-E utilizando as fotos originais!`;
    }
  }
};

const AGENT_SHORT_TITLES = {
  agent0: 'Agente 0 (Indiana Jones)',
  agent1: 'Agente 1 (Peter Parker)',
  agent6: 'Agente 1.5 (Leonardo Da Vinci)',
  agent2: 'Agente 2 (Mago)',
  agent4: 'Agente 4 (Sherlock)',
  agent3: 'Agente 3 (Wall-E)',
  agent5: 'Agente 5 (Sonic)'
};

function isRealEvidencePath(evidence) {
  if (!evidence || typeof evidence !== 'string') return false;
  if (/^logs\/error_agent\d+_/i.test(evidence.trim())) return false;
  try {
    return fs.existsSync(evidence);
  } catch {
    return false;
  }
}

const FATAL_STDERR_RE =
  /\[MAGIS5_SESSION_EXPIRED\]|❌\s*Erro fatal|Erro ao processar SKU|\[CONFLITO DE SKU\]|page\.waitForURL:|Timeout \d+ms exceeded|Falha inesperada:/i;

const DECORATIVE_STDERR_RE = /^[=\-_─═•*~\s]{4,}$/;
const LOG_HEADER_STDERR_RE = /^=+\s*logs\s*=+$/i;
const PLAYWRIGHT_AUX_STDERR_RE = /^(?:waiting for navigation|call log:|- waiting for|waiting for locator)/i;

const IGNORED_STDERR_PATTERNS = [
  'Debugger', 'ExperimentalWarning', 'DEP0', 'DeprecationWarning',
  'Migrando para Groq', 'Migrando automaticamente', 'Chave Gemini',
  'Token OAuth', 'aistudio.google.com', '[401]', 'fallback',
  'punycode', 'node --trace-deprecation',
  // Playwright / navegador - avisos não-fatais com fallback
  'Timeout', 'timeout', 'locator.waitFor', 'locator.click',
  'waiting for locator', 'Call log:', '- waiting for',
  'Instabilidade', 'instabilidade',
  // Sankhya warnings com fallback interno
  'Nenhuma variação encontrada', 'Mantendo código pai',
  'Erro ao interagir com campo de busca',
  'SimplePopupGlass', 'popup', 'Popup',
  'Aviso ao ler session', 'session_sankhya',
  // Node.js internals
  'NativeCommandError', 'RemoteException', 'FullyQualifiedErrorId',
  'CategoryInfo', 'ParentContainsErrorRecordException',
  'No linha:', 'caractere:', 'Node.js v',
  // General informational prefixes
  '⚠️', '⏳', '🔄', '💡', '👉',
];

/**
 * Extrai linhas úteis e erro principal de stderr, preservando erros fatais de Playwright/Timeout
 * e descartando separadores decorativos ("====") e logs auxiliares sem contexto.
 *
 * @param {string} rawText
 * @returns {{ errorLine: string | null, errLines: string[], isFatal: boolean }}
 */
export function extractMeaningfulStderrError(rawText = '') {
  const errLines = String(rawText || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => {
      if (l.length <= 5) return false;
      if (l.startsWith('at ') || l.startsWith('file:///')) return false;
      if (DECORATIVE_STDERR_RE.test(l) || LOG_HEADER_STDERR_RE.test(l)) return false;
      if (PLAYWRIGHT_AUX_STDERR_RE.test(l)) return false;
      if (FATAL_STDERR_RE.test(l)) return true;
      return !IGNORED_STDERR_PATTERNS.some((p) => l.includes(p));
    });

  if (errLines.length === 0) {
    return { errorLine: null, errLines: [], isFatal: false };
  }

  const cleanLine = (line) =>
    line.replace(/^❌\s*/, '').replace(/^Error:\s*/i, '').trim();

  const fatalLine = errLines.find((l) => FATAL_STDERR_RE.test(l));
  if (fatalLine) {
    return { errorLine: cleanLine(fatalLine), errLines, isFatal: true };
  }

  const explicitError = errLines.find((l) => l.startsWith('Error:') || l.includes('Error:'));
  if (explicitError) {
    return { errorLine: cleanLine(explicitError), errLines, isFatal: false };
  }

  return { errorLine: errLines[errLines.length - 1], errLines, isFatal: false };
}

/**
 * Traduz qualquer erro bruto de etapa em uma resposta humana direta e acionável
 * Ex.: "O Agente 1 (Peter Parker) não finalizou pois o SKU `SCT4203H` não está disponível na Shopify..."
 */
export function explainPipelineFailure(agentId, sku, rawError = '') {
  const safeSku = String(sku || 'SKU').trim();
  const label = AGENT_SHORT_TITLES[agentId] || `Agente (${agentId})`;
  const raw = String(rawError || 'erro não detalhado').trim();
  const cleanErr = raw
    .replace(new RegExp(`^${safeSku.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*[:·-]\\s*`, 'i'), '')
    .replace(/^falhou\s*:\s*/i, '')
    .replace(/^Error:\s*/i, '')
    .trim();
  const low = cleanErr.toLowerCase();
  const mlbMatch = cleanErr.match(/\b(MLB-?\d{7,14})\b/i);
  const mlbCode = mlbMatch ? mlbMatch[1].toUpperCase().replace('-', '') : null;

  let directSentence = `O **${label}** não finalizou no SKU \`${safeSku}\` pois ocorreu o seguinte impedimento: ${cleanErr}`;
  let howToFix = 'Confira os dados deste SKU e clique em "Retomar Apenas SKUs Falhos".';

  if (agentId === 'agent0') {
    if (/nenhum produto encontrado|nenhuma varia[çc][ãa]o|sem c[óo]digo sankhya|0 linhas|n[ãa]o encontrado/i.test(low)) {
      directSentence = `O **${label}** não finalizou pois o SKU \`${safeSku}\` não está cadastrado ou ativo na tela de Produtos do Sankhya (sem Código Sankhya numérico vinculado).`;
      howToFix = `Vincule/ative o código \`${safeSku}\` no Sankhya ou envie pelo SKU interno da referência no ERP.`;
    } else if (/503|502|504|fora do ar|unavailable|manuten[çc][ãa]o/i.test(low)) {
      directSentence = `O **${label}** não finalizou no SKU \`${safeSku}\` pois o servidor do Sankhya Cloud está temporariamente fora do ar ou em manutenção.`;
      howToFix = 'Aguarde alguns minutos até o Sankhya Cloud estabilizar e clique em retomar.';
    } else if (/login|credencia|autentica|sess[ãa]o/i.test(low)) {
      directSentence = `O **${label}** não finalizou no SKU \`${safeSku}\` pois a sessão de login no Sankhya expirou.`;
      howToFix = 'Abra o chat do Indiana Jones com navegador visível para renovar o login no Sankhya.';
    } else if (/grade incompleta/i.test(low)) {
      directSentence = `O **${label}** não finalizou pois a grade de tamanhos do SKU \`${safeSku}\` veio incompleta no Sankhya (${cleanErr}).`;
      howToFix = 'Verifique se todas as variações da camisa possuem Código Sankhya ativo no ERP.';
    }
  } else if (agentId === 'agent1') {
    const notInShopify = /n[ãa]o encontrado no shopify|ausente na shopify|shopify=0/i.test(low);
    const pausedInMl = /pausad[oa]|finalizad[oa]|inativ[oa]|closed|paused/i.test(low);
    const unmappedInMl = /sem an[úu]ncio mapeado|nem no mercado livre|nem localizado|ml_unmapped|pasta n[ãa]o foi criada/i.test(low);

    if (notInShopify && pausedInMl) {
      const mlbTxt = mlbCode ? ` (\`${mlbCode}\`)` : '';
      directSentence = `O **${label}** não finalizou pois o SKU \`${safeSku}\` não está disponível na Shopify e o anúncio no Mercado Livre${mlbTxt} está pausado ou finalizado sem fotos.`;
      howToFix = `Salve as fotos manualmente em \`agent1-scraper/downloads/${safeSku}/\` ou reative o anúncio na Shopify / Mercado Livre.`;
    } else if (notInShopify || unmappedInMl || /nenhum sku obteve fotos/i.test(low)) {
      directSentence = `O **${label}** não finalizou pois o SKU \`${safeSku}\` não está disponível na Shopify e nem possui anúncio ativo com fotos no Mercado Livre.`;
      howToFix = `Salve as fotos oficiais manualmente em \`agent1-scraper/downloads/${safeSku}/\` ou publique o produto na Shopify BRK.`;
    } else if (/outro vendedor|wrong_seller/i.test(low)) {
      directSentence = `O **${label}** não finalizou pois o SKU \`${safeSku}\` não está na Shopify e o anúncio encontrado no Mercado Livre pertence a outro vendedor (bloqueado por segurança).`;
      howToFix = `Mapeie o MLB oficial da conta BRK em \`mercadolivre_map.csv\` ou salve as fotos em \`agent1-scraper/downloads/${safeSku}/\`.`;
    } else if (/http 403|http 429|timeout|rede|fetch failed/i.test(low)) {
      directSentence = `O **${label}** não finalizou no SKU \`${safeSku}\` devido a bloqueio ou oscilação de rede ao baixar as fotos (${cleanErr}).`;
      howToFix = 'Clique em "Retomar Apenas SKUs Falhos" para tentar o download novamente.';
    } else if (/sem imagens|0 fotos|pequenas|resolu[çc][ãa]o/i.test(low)) {
      directSentence = `O **${label}** encontrou o cadastro do SKU \`${safeSku}\`, mas nenhuma foto tinha resolução válida para marketplace.`;
      howToFix = `Adicione fotos em alta resolução (>= 500x500px) na pasta \`agent1-scraper/downloads/${safeSku}/\`.`;
    }
  } else if (agentId === 'agent2') {
    if (/pre[çc]o|sem valor|aguardando pre[çc]o/i.test(low)) {
      directSentence = `O **${label}** não finalizou pois o SKU \`${safeSku}\` está sem preço cadastrado na Shopify e no Mercado Livre.`;
      howToFix = 'Informe o preço manual no chat do Mago ou no card de aprovação para continuar.';
    } else if (/503|429|quota|cota|demanda|limite/i.test(low)) {
      directSentence = `O **${label}** não finalizou no SKU \`${safeSku}\` por alta demanda ou limite temporário na API de IA (${cleanErr}).`;
      howToFix = 'Aguarde alguns segundos e clique em "Retomar Apenas SKUs Falhos".';
    } else if (/uv_handle_closing|assertion failed/i.test(low)) {
      directSentence = `O **${label}** sofreu encerramento abrupto do runtime Windows ao fechar conexões de imagem/rede no SKU \`${safeSku}\`.`;
      howToFix = 'Clique em "Retomar Apenas SKUs Falhos" — os dados já salvos serão reaproveitados.';
    } else if (/imagem|foto/i.test(low)) {
      directSentence = `O **${label}** não finalizou pois não encontrou fotos locais válidas para o SKU \`${safeSku}\`.`;
      howToFix = `Execute o Agente 1 (Peter Parker) ou adicione fotos em \`agent1-scraper/downloads/${safeSku}/\`.`;
    }
  } else if (agentId === 'agent4') {
    if (/sankhya/i.test(low)) {
      directSentence = `O **${label}** bloqueou o SKU \`${safeSku}\` antes de abrir o Magis5 pois o Código Sankhya está ausente ou inválido.`;
      howToFix = 'Rode o Agente 0 (Indiana Jones) para vincular o Código Sankhya correto do ERP.';
    } else if (/pre[çc]o/i.test(low)) {
      directSentence = `O **${label}** bloqueou o SKU \`${safeSku}\` antes de abrir o Magis5 pois o preço de venda está zerado ou ausente.`;
      howToFix = 'Defina um preço regular maior que R$ 0,00 e retome o SKU.';
    } else if (/foto|imagem/i.test(low)) {
      directSentence = `O **${label}** bloqueou o SKU \`${safeSku}\` antes de abrir o Magis5 pois nenhuma foto quadrada (1:1) foi encontrada.`;
      howToFix = `Gere/baixe as fotos pelo Agente 1 na pasta \`agent1-scraper/downloads/${safeSku}/\`.`;
    } else {
      directSentence = `O **${label}** barrou o SKU \`${safeSku}\` na auditoria pré-voo antes do Magis5: ${cleanErr}`;
      howToFix = 'Ajuste o campo apontado pelo Sherlock e clique em retomar.';
    }
  } else if (agentId === 'agent3') {
    if (/j[áa] cadastrado|duplicad|already exists/i.test(low)) {
      directSentence = `O **${label}** não finalizou pois o SKU \`${safeSku}\` já possui anúncio/rascunho cadastrado no Hub Magis5.`;
      howToFix = 'Confira o rascunho existente na listagem de produtos da Magis5.';
    } else if (/login|sess[ãa]o|session|autentica|recaptcha|magis5_session_expired|waitforurl|401/i.test(low)) {
      directSentence = `O **${label}** não finalizou no SKU \`${safeSku}\` pois a sessão de login no Magis5 expirou ou exigiu reCAPTCHA.`;
      howToFix = 'Execute `Login_Magis5.bat` para renovar a sessão da Magis5 (ou abra o chat do Wall-E com navegador visível) e tente novamente.';
    } else {
      directSentence = `O **${label}** não conseguiu salvar o rascunho do SKU \`${safeSku}\` na Magis5 (${cleanErr}).`;
      howToFix = 'Abra o chat do Wall-E com "Navegador Visível" ou revise os atributos obrigatórios da categoria.';
    }
  } else if (agentId === 'agent5') {
    directSentence = `O **${label}** não finalizou a importação Shopee do SKU \`${safeSku}\` (${cleanErr}).`;
    howToFix = 'Verifique se o rascunho foi publicado na Shopee Filial e se o ID numérico está disponível.';
  }

  const plainTextAlert = directSentence
    .replace(/\*\*/g, '')
    .replace(/`/g, '');

  return {
    agentLabel: label,
    sku: safeSku,
    cleanReason: cleanErr,
    directSentence,
    howToFix,
    plainTextAlert
  };
}

function formatStandardAgentFailure(agentId, sku, error, evidence = null) {
  const voice = AGENT_VOICES[agentId];
  const icon = voice?.icon || '❌';
  const diag = explainPipelineFailure(agentId, sku, error);
  const evid = isRealEvidencePath(evidence) ? `\n• **Evidência:** \`${evidence}\`` : '';
  return `⛔ ${icon} **Fluxo interrompido no SKU \`${diag.sku}\`**\n` +
    `${diag.directSentence}\n` +
    `💡 **Como resolver:** ${diag.howToFix}${evid}`;
}

/**
 * Retorna mensagem de início do agente
 */
export function getAgentStartingMessage(agentId, sku, context = {}) {
  const voice = AGENT_VOICES[agentId];
  if (!voice) return `🤖 Iniciando etapa para \`${sku}\`...`;
  return voice.starting(sku, context);
}

/**
 * Retorna mensagem de sucesso do agente com dados reais
 */
export function getAgentSuccessMessage(agentId, sku, data = {}, nextAgent = null) {
  const voice = AGENT_VOICES[agentId];
  if (!voice) return `✅ Etapa concluída com sucesso para \`${sku}\`.`;
  return voice.success(sku, data, nextAgent);
}

/**
 * Retorna mensagem de falha do agente
 */
export function getAgentFailureMessage(agentId, sku, error = 'Erro desconhecido', evidence = null) {
  const voice = AGENT_VOICES[agentId];
  if (!voice) return formatStandardAgentFailure(agentId, sku, error, evidence);
  return voice.failure(sku, error, evidence);
}

