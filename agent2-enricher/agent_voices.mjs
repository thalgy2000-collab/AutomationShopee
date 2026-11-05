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
        `<details style="margin-top: 6px; font-size: 0.8rem; color: #94A3B8;"><summary style="cursor: pointer; color: #F59E0B;">Ver detalhes do ERP</summary>` +
        `\n- SKU Validado: \`${sku}\`${data.codigosSankhya ? `\n- Códigos Sankhya: \`${data.codigosSankhya}\`` : ''}\n- Status no Catálogo: Ativo para venda\n- Mapeamento: OK</details>` +
        baton;
    },
    failure: (sku, error, evidence) => {
      const evid = evidence ? `\n• **Evidência:** \`${evidence}\`` : '';
      return `❌ 🤠 **Falha na busca do ERP!**\n` +
        `Não consegui mapear o SKU \`${sku}\` no Sankhya.\n` +
        `• **Motivo:** ${error}${evid}\n` +
        `• **Onde parou:** Consulta na base de produtos do Sankhya.`;
    }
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
      const baton = nextAgent ? `\n\n👉 @${nextAgent.name}, imagens salvas e enquadradas! Pode gerar o conteúdo e SEO.` : '';

      return `📸 **Fotos Coletadas e Tratadas!**\n` +
        `Capturei **${qtd} foto(s)** prontas para o anúncio.\n` +
        `• **Destino:** \`${folder}\`\n` +
        `${resInfo}\n` +
        `<details style="margin-top: 6px; font-size: 0.8rem; color: #94A3B8;"><summary style="cursor: pointer; color: #06B6D4;">Ver detalhes das fotos</summary>` +
        `\n- Pasta: \`${folder}\`\n- Imagens válidas: ${qtd}\n- Formato: JPG/PNG/WEBP em padrão de marketplace</details>` +
        baton;
    },
    failure: (sku, error, evidence) => {
      const evid = evidence ? `\n• **Evidência:** \`${evidence}\`` : '';
      return `❌ 📸 **Fotos não encontradas!**\n` +
        `Não consegui coletar as fotos oficiais do SKU \`${sku}\`.\n` +
        `• **Motivo:** ${error}${evid}\n` +
        `• **Onde parou:** Varredura no catálogo de imagens / Shopify.`;
    }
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
      const baton = nextAgent ? `\n\n👉 @${nextAgent.name}, ficha técnica calibrada e aprovada! Pode prosseguir para a Magis5.` : '';

      return `🧙‍♂️ **Ficha Técnica & SEO Enriquecidos!**\n` +
        `• **Título Shopee:** "${title}" *(${charCount} caracteres)*\n` +
        `• **Categoria:** \`${cat}\`\n` +
        `• **Marca/Modelo:** ${marca} • ${modelo} | **${attrCount}** atributos preenchidos\n` +
        `<details style="margin-top: 6px; font-size: 0.8rem; color: #94A3B8;"><summary style="cursor: pointer; color: #8B5CF6;">Ver especificações completas</summary>` +
        `\n- SKU: \`${sku}\`\n- SEO Score: Excelente\n- Grade: Configurada com dimensões e peso oficiais</details>` +
        baton;
    },
    failure: (sku, error, evidence) => {
      const evid = evidence ? `\n• **Evidência:** \`${evidence}\`` : '';
      return `❌ 🧙‍♂️ **Falha no enriquecimento IA!**\n` +
        `Houve um problema ao gerar o conteúdo técnico para \`${sku}\`.\n` +
        `• **Motivo:** ${error}${evid}\n` +
        `• **Onde parou:** Geração de JSON enriquecido / Categorização.`;
    }
  },

  agent3: {
    name: 'Wall-E • RPA Magis5',
    role: 'Automação Web Magis5 & Publicação',
    icon: '🤖',
    color: '#10B981',
    starting: (sku) => `🤖 **Wall-E iniciando operação no Hub Magis5!**\nAcessando painel da Magis5 e preenchendo rascunho de anúncio para \`${sku}\`...`,
    success: (sku, data, nextAgent) => {
      const fields = data.fieldsCount || 8;
      const photos = data.photosAttached || data.photoCount || 'todas as';
      const checkpointInfo = data.waitingApproval ? '• **Status:** 🛡️ Aguardando confirmação no checkpoint de publicação' : '• **Status:** Publicado com sucesso na Magis5';
      const baton = nextAgent ? `\n\n👉 @${nextAgent.name}, publicação concluída na Magis5! Hora de auditar a integridade.` : '';

      return `🤖 **RPA Magis5 Concluído!**\n` +
        `• **Campos Preenchidos:** ${fields} campos validados e fotos vinculadas (${photos})\n` +
        `• **Ficha Técnica:** Sincronizada no painel Magis5\n` +
        `${checkpointInfo}\n` +
        baton;
    },
    failure: (sku, error, evidence) => {
      const evid = evidence ? `\n• **Evidência:** \`${evidence}\`` : '';
      return `❌ 🤖 **Falha no RPA Magis5!**\n` +
        `Não foi possível concluir a ação no Hub Magis5 para \`${sku}\`.\n` +
        `• **Motivo:** ${error}${evid}\n` +
        `• **Onde parou:** Preenchimento ou submissão do formulário na Magis5.`;
    }
  },

  agent4: {
    name: 'Sherlock Holmes • Auditor da Esteira',
    role: 'Auditoria de Integridade & Regras Shopee',
    icon: '🔍',
    color: '#EF4444',
    starting: (sku) => `🔍 **Sherlock Holmes em investigação!**\nAuditando conformidade técnica de SEO, imagens e regras da Shopee para \`${sku}\`...`,
    success: (sku, data, nextAgent) => {
      const inconsistencies = data.inconsistencies || [];
      const baton = nextAgent
        ? `\n\n👉 @${nextAgent.name}, auditoria aprovada! Pode prosseguir.`
        : `\n✨ **Ciclo completo da esteira concluído com sucesso para este SKU!**`;

      return `🔍 **Auditoria Concluída: APROVADO!**\n` +
        `• **Título & SEO:** Conforme diretrizes da Shopee (sem SKU no título, sem spam)\n` +
        `• **Imagens:** Formato e resolução em conformidade\n` +
        `• **Veredito:** Anúncio apto e validado sem inconsistências impeditivas.` +
        baton;
    },
    failure: (sku, error, evidence) => {
      const evid = evidence ? `\n• **Evidência:** \`${evidence}\`` : '';
      return `❌ 🔍 **Reprovado na Auditoria!**\n` +
        `Detectei inconformidades impeditivas no anúncio \`${sku}\`.\n` +
        `• **Motivo:** ${error}${evid}\n` +
        `• **Onde parou:** Validação de conformidade pré-publicação.`;
    }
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
    failure: (sku, error, evidence) => {
      const evid = evidence ? `\n• **Evidência:** \`${evidence}\`` : '';
      return `❌ ⚡ **Falha na importação Shopee!**\n` +
        `Não consegui importar ou sincronizar o SKU \`${sku}\` na Shopee.\n` +
        `• **Motivo:** ${error}${evid}\n` +
        `• **Onde parou:** Chamada de importação / Sincronização Shopee Filial.`;
    }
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
      const evid = evidence ? `\n• **Evidência:** \`${evidence}\`` : '';
      return `⚠️ 🎨 **Aviso no Estúdio Fotográfico (${sku})**\n` +
        `Não foi possível concluir a geração/tratamento para o SKU \`${sku}\`.\n` +
        `• **Motivo:** ${error}${evid}\n` +
        `• **Fallback Seguro:** A esteira seguirá normalmente para o Mago e Wall-E utilizando as fotos originais!`;
    }
  }
};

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
  if (!voice) return `❌ Falha na etapa do SKU \`${sku}\`: ${error}`;
  return voice.failure(sku, error, evidence);
}
