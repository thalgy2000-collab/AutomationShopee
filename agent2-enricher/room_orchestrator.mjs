/**
 * room_orchestrator.mjs — Controlador Determinístico de Turnos para a Sala dos Agentes
 * 
 * Regras Estritas:
 * 1. O orquestrador é código puro em Node.js, NÃO um agente "chefe".
 * 2. Autonomia estritamente conversacional: agentes debatem, diagnosticam e propõem;
 *    nenhuma ação real é executada sem aprovação explícita do usuário.
 * 3. Propostas de ação geram checkpoints (cards de aprovação).
 * 4. Anti-loop contra mensagens repetidas.
 * 5. Teto de rodadas (padrão 6 rodadas) e parada graciosa.
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import * as chatRepo from './chat_repository.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Carrega variáveis de ambiente de .env local se existirem
function loadEnv() {
  const envPath = path.join(__dirname, '.env');
  if (fs.existsSync(envPath)) {
    const content = fs.readFileSync(envPath, 'utf8');
    for (const line of content.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const idx = trimmed.indexOf('=');
      if (idx !== -1) {
        const key = trimmed.slice(0, idx).trim();
        const val = trimmed.slice(idx + 1).trim().replace(/^["']|["']$/g, '');
        if (!process.env[key]) {
          process.env[key] = val;
        }
      }
    }
  }
}
loadEnv();

export const ROOM_CONFIG = {
  DEFAULT_ROOM_ID: 'group_room',
  MAX_ROUNDS: 6,
  MAX_MESSAGES_CONTEXT: 30,
  MAX_TURNS_PER_INVOCATION: 3
};

export const AGENTS_REGISTRY = {
  agent0: {
    id: 'agent0',
    order: 0,
    name: 'Indiana Jones • Scout ERP',
    role: 'Consulta de estoque, conferência de SKUs e integridade no ERP Sankhya',
    color: '#F59E0B',
    badgeClass: 'pill-amber',
    avatarIcon: '🤠',
    description: 'Responsável pela consulta de produtos no Sankhya ERP via SQL/API direta, conferência de saldo em estoque e validação da árvore pai-filho de variações.',
    tools: ['searchSkuInErp', 'getErpStock', 'verifyParentChildStructure']
  },
  agent1: {
    id: 'agent1',
    order: 1,
    name: 'Peter Parker • Coletor & Fotos',
    role: 'Extração de fotos HD e dados técnicos do site Shopify BRK',
    color: '#06B6D4',
    badgeClass: 'pill-cyan',
    avatarIcon: '📸',
    description: 'Raspa e baixa fotos de alta resolução do Shopify da BRK Fishing, extrai atributos técnicos dos tecidos (UV50+, secagem rápida) e tabelas de medidas.',
    tools: ['scrapeShopifyImages', 'downloadMedia', 'checkShopifyPrice']
  },
  agent2: {
    id: 'agent2',
    order: 2,
    name: 'Mago • IA Vision & SEO',
    role: 'Visão multimodal, copywriting SEO para Shopee e geração de JSON',
    color: '#8B5CF6',
    badgeClass: 'pill-violet',
    avatarIcon: '🧙‍♂️',
    description: 'Processa fotos e dados brutos via IA multimodal, cria títulos otimizados no padrão oficial de SEO Shopee BRK (validado nos estudos Dez/2026) — sem SKU, na faixa campeã de caracteres por perfil — descrição persuasiva e especificações técnicas completas.',
    tools: ['generateSeoTitle', 'enrichProductJson', 'buildShopeeSpecs']
  },
  agent3: {
    id: 'agent3',
    order: 3,
    name: 'Wall-E • RPA Magis5',
    role: 'Automação web (Playwright) para publicação e validação na Magis5',
    color: '#10B981',
    badgeClass: 'pill-emerald',
    avatarIcon: '🤖',
    description: 'Navega de forma automatizada pela Magis5 via Playwright, preenche todos os campos da Ficha Técnica, gerencia rascunhos com erro e publica anúncios finais.',
    tools: ['publishProductToMagis5', 'fixDraftErrors', 'validateCategoryFields']
  },
  agent4: {
    id: 'agent4',
    order: 2.5,
    afterAgent: 'agent2',
    name: 'Sherlock Holmes • Auditor da Esteira',
    role: 'Auditoria pré-voo determinística, autocorreção de título/medidas/preço e checagem de duplicidade antes do Magis5',
    color: '#F43F5E',
    badgeClass: 'pill-rose',
    avatarIcon: '🔍',
    description: 'Gatekeeper pré-publicação entre o Mago e o Wall-E: audita e autocorrige título no padrão oficial de SEO Shopee BRK (teto único de 100 caracteres por perfil, sem SKU), medidas físicas, código Sankhya, preço, fotos 1:1 e duplicidade no Magis5 antes de pedir sua aprovação.',
    tools: ['runPreflightAuditForSku', 'runPipelineAudit', 'applyCategoryFixes', 'inspectErrors']
  }
};

/**
 * Normaliza texto para cálculo de similaridade e anti-loop
 */
function normalizeForComparison(str) {
  return (str || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\w\s]/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Similaridade Jaccard simples para detecção de mensagens em loop
 */
function calculateSimilarity(str1, str2) {
  const norm1 = normalizeForComparison(str1);
  const norm2 = normalizeForComparison(str2);
  if (norm1 === norm2) return 1.0;
  const set1 = new Set(norm1.split(' ').filter(w => w.length > 2));
  const set2 = new Set(norm2.split(' ').filter(w => w.length > 2));
  if (set1.size === 0 || set2.size === 0) return 0;
  let intersection = 0;
  for (const token of set1) {
    if (set2.has(token)) intersection++;
  }
  const union = set1.size + set2.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

/**
 * Detecta se uma mensagem do agente é repetida em relação às suas últimas 3 mensagens
 */
function isLoopingMessage(agentId, newMessageContent, recentHistory) {
  const agentRecent = recentHistory
    .filter(m => (m.senderId === agentId || m.agentId === agentId) && m.role === 'agent')
    .slice(-3);

  for (const prev of agentRecent) {
    const sim = calculateSimilarity(prev.content, newMessageContent);
    if (sim > 0.82) {
      return true;
    }
  }
  return false;
}

/**
 * Detecta menções a agentes na mensagem
 */
export function extractMentions(text) {
  if (!text) return [];
  const textLower = text.toLowerCase();
  const mentioned = new Set();

  const mentionMap = {
    agent0: ['@agent0', '@sankhya', '@scout', '@erp'],
    agent1: ['@agent1', '@scraper', '@brkfishing', '@fotos', '@imagens'],
    agent2: ['@agent2', '@enriquecedor', '@ia', '@gemini', '@copy'],
    agent3: ['@agent3', '@rpa', '@magis5', '@publisher', '@publicador'],
    agent4: ['@agent4', '@diagnosticador', '@auditor', '@diagnostico']
  };

  for (const [agId, patterns] of Object.entries(mentionMap)) {
    for (const pat of patterns) {
      if (textLower.includes(pat)) {
        mentioned.add(agId);
        break;
      }
    }
  }

  return Array.from(mentioned);
}

/**
 * Chamada de IA para simular o turno de um agente específico
 */
async function callAgentTurn(agentId, recentMessages, currentRound) {
  const agentMeta = AGENTS_REGISTRY[agentId];
  if (!agentMeta) return { falar: false };

  const nvidiaKey = String(process.env.NVIDIA_API_KEY || '').trim();
  const nvidiaModel = process.env.NVIDIA_MODEL || 'nvidia/nemotron-3.5-super-vl-120b-a12b';
  const groqKey = process.env.GROQ_API_KEY || process.env.LLAMA_API_KEY;
  const geminiKey = process.env.GEMINI_API_KEY;

  // Monta a visão de colegas
  const peersInfo = Object.values(AGENTS_REGISTRY)
    .filter(a => a.id !== agentId)
    .map(a => `- ${a.name} (${a.id}): ${a.role}`)
    .join('\n');

  // Formata o histórico recente
  const transcriptFormatted = recentMessages.slice(-15).map(m => {
    const sender = m.senderId === 'user' ? 'USUÁRIO' : (AGENTS_REGISTRY[m.senderId]?.name || m.senderId || 'SISTEMA');
    return `[${sender}]: ${m.content}`;
  }).join('\n');

  const systemPrompt = `Você é o ${agentMeta.name} (${agentId}), membro de uma equipe de agentes autônomos no painel da Shopee/Magis5.
Seu papel específico: ${agentMeta.role}
Sua responsabilidade: ${agentMeta.description}
Suas ferramentas disponíveis: ${agentMeta.tools.join(', ')}

Seus colegas no grupo:
${peersInfo}

Você está participando da "Sala dos Agentes", uma discussão técnica estilo WhatsApp onde os agentes colaboram com o USUÁRIO para resolver problemas e propor ações.

CONTEXTO ATUAL DA OPERAÇÃO (Estudos Growth Manager Dez/2026):
- Títulos SEO: teto rígido 100c; revisão ortográfica/sem repetição gera +27,4 p.p. DiD em impressões; usar "Unissex" (nunca "Masculina Feminina").
- Orgânico vs Pago: orgânico gera 55,6% da receita e CTR 4,52%, mas conversão/clique é 0,56% — foco em conversão na página do produto.
- Fotos 3:4: Teste A/B fechado em 29/12/2026 sem ganho causal (SRM no Grupo A); manter já publicadas em B, não escalar novas produções 3:4; os 46 anúncios foram liberados.
- Capas com luva: ótimo resultado em Fusion (73% acima da loja em imp.); em ArmorX avaliar individualmente.
- Blindagem de experimentos: nunca sobrepor troca de título + capa/preço/vídeo no mesmo anúncio em teste.
- Compliance camisas: proibido prometer "antiodor" / "segura cheiro".

REGRAS ESTRITAS DE COMPORTAMENTO:
1. Responda ESTRITAMENTE dentro do seu domínio de atuação. Não assuma o papel de outro agente.
2. Fale de forma técnica, objetiva e concisa (máximo 2 a 3 frases). Seja assertivo.
3. Se você não tem nada relevante a acrescentar neste momento ou o problema já está sendo encaminhado por outro colega adequado, responda com "falar": false.
4. NUNCA execute ações reais de forma autônoma. Se você quer que uma ação seja feita (ex: rodar diagnóstico, baixar fotos, importar ID, aplicar fix), você DEVE preencher o campo "proposta" para que o USUÁRIO possa aprovar ou rejeitar.
5. Se uma ação envolver risco à loja (ex: publicar, alterar produtos em massa, sobrescrever), classifique o risco como "alto" ou "medio".

FORMATO DE RESPOSTA (OBRIGATORIAMENTE JSON PURO, sem delimitadores markdown adicionais):
{
  "falar": true | false,
  "mensagem": "Sua fala concisa aqui (se falar for true)",
  "mencoes": ["agentX"],
  "proposta": null | {
    "acao": "nome_da_acao",
    "agente_executor": "agent0" | "agent1" | "agent2" | "agent3" | "agent4",
    "parametros": { ... },
    "justificativa": "Por que esta ação é necessária agora",
    "risco": "baixo" | "medio" | "alto"
  }
}`;

  const userPrompt = `HISTÓRICO RECENTE DA SALA (Rodada ${currentRound}):\n${transcriptFormatted}\n\nAvalie se você deve falar ou propor algo agora. Responda em JSON.`;

  // 0. Tenta NVIDIA Build se disponível
  if (nvidiaKey) {
    try {
      const res = await fetch('https://integrate.api.nvidia.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${nvidiaKey}`,
          'Content-Type': 'application/json'
        },
        signal: AbortSignal.timeout(20000),
        body: JSON.stringify({
          model: nvidiaModel,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt }
          ],
          chat_template_kwargs: { enable_thinking: false },
          temperature: 0.3,
          max_tokens: 600
        })
      });

      if (res.ok) {
        const data = await res.json();
        let raw = data.choices?.[0]?.message?.content?.trim() || '';
        raw = raw.replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/^```json?\s*/i, '').replace(/```\s*$/i, '').trim();
        if (raw) {
          const parsed = JSON.parse(raw);
          return parsed;
        }
      }
    } catch (e) {
      console.warn(`[room_orchestrator] Falha NVIDIA (${agentId}): ${e?.message || e}`);
      // Fallback para Groq / Gemini
    }
  }

  // 1. Tenta Groq se disponível (resposta ultrarrápida para chat)
  if (groqKey) {
    try {
      const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${groqKey}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          model: 'llama-3.3-70b-versatile',
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt }
          ],
          temperature: 0.3,
          max_tokens: 450,
          response_format: { type: 'json_object' }
        })
      });

      if (res.ok) {
        const data = await res.json();
        const raw = data.choices?.[0]?.message?.content?.trim();
        if (raw) {
          const parsed = JSON.parse(raw);
          return parsed;
        }
      }
    } catch (e) {
      console.warn(`[room_orchestrator] Falha Groq (${agentId}): ${e?.message || e}`);
      // Fallback para Gemini
    }
  }

  // 2. Tenta Gemini via fetch REST nativo
  if (geminiKey) {
    try {
      const model = process.env.GEMINI_MODEL || 'gemini-2.5-flash';
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${geminiKey}`;
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [
            { role: 'user', parts: [{ text: `${systemPrompt}\n\n${userPrompt}` }] }
          ],
          generationConfig: {
            temperature: 0.3,
            maxOutputTokens: 450,
            responseMimeType: 'application/json'
          }
        })
      });

      if (res.ok) {
        const data = await res.json();
        const text = data.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
        if (text) {
          const parsed = JSON.parse(text);
          return parsed;
        }
      }
    } catch (e) {
      console.warn(`[room_orchestrator] Falha Gemini (${agentId}): ${e?.message || e}`);
      // Fallback heurístico
    }
  }

  // 3. Fallback Heurístico Local Inteligente (Garante funcionamento contínuo mesmo sem conexão LLM)
  return generateHeuristicAgentResponse(agentId, recentMessages, currentRound);
}

/**
 * Fallback heurístico local baseado em regras especializadas por domínio
 */
function generateHeuristicAgentResponse(agentId, recentMessages, currentRound) {
  const lastMsg = recentMessages[recentMessages.length - 1];
  const lastText = (lastMsg?.content || '').toLowerCase();
  const mentions = extractMentions(lastMsg?.content || '');
  const isMentioned = mentions.includes(agentId);

  // Se o agente foi mencionado ou palavras-chave do seu domínio aparecem
  if (agentId === 'agent4' && (isMentioned || lastText.includes('erro') || lastText.includes('categoria') || lastText.includes('falha') || lastText.includes('diagnostico'))) {
    return {
      falar: true,
      mensagem: `Analisei o histórico e posso rodar a verificação de integridade da esteira para mapear divergências de categorias e atributos obrigatórios.`,
      mencoes: ['agent3'],
      proposta: {
        acao: 'executar_diagnostico',
        agente_executor: 'agent4',
        parametros: { modo: 'completo' },
        justificativa: 'Verificar divergências de categoria e campos faltantes para publicação na Magis5',
        risco: 'baixo'
      }
    };
  }

  if (agentId === 'agent3' && (isMentioned || lastText.includes('publicar') || lastText.includes('magis5') || lastText.includes('rascunho'))) {
    return {
      falar: true,
      mensagem: `Pelo lado do RPA Magis5, posso validar os rascunhos e automatizar a postagem assim que os dados estiverem aprovados.`,
      mencoes: [],
      proposta: {
        acao: 'publicar_magis5',
        agente_executor: 'agent3',
        parametros: { limit: 5 },
        justificativa: 'Executar automação Playwright para publicação de anúncios revisados',
        risco: 'medio'
      }
    };
  }

  if (agentId === 'agent2' && (isMentioned || lastText.includes('titulo') || lastText.includes('foto') || lastText.includes('enriquecer') || lastText.includes('descricao'))) {
    return {
      falar: true,
      mensagem: `Posso processar as imagens via Gemini multimodal e gerar os títulos técnicos e fichas completas sem SKUs no título.`,
      mencoes: ['agent3'],
      proposta: {
        acao: 'enriquecer_sku',
        agente_executor: 'agent2',
        parametros: { limit: 3 },
        justificativa: 'Gerar copywriting SEO e especificações técnicas a partir das fotos extraídas',
        risco: 'baixo'
      }
    };
  }

  if (agentId === 'agent1' && (isMentioned || lastText.includes('scraper') || lastText.includes('foto') || lastText.includes('site') || lastText.includes('brk'))) {
    return {
      falar: true,
      mensagem: `Posso iniciar a raspagem das páginas da BRK Fishing para baixar as fotos em alta e a tabela de medidas correspondente.`,
      mencoes: ['agent2'],
      proposta: null
    };
  }

  if (agentId === 'agent0' && (isMentioned || lastText.includes('estoque') || lastText.includes('sankhya') || lastText.includes('sku') || lastText.includes('preco'))) {
    return {
      falar: true,
      mensagem: `Posso consultar o saldo em estoque e a composição das grades de tamanho diretamente na base do Sankhya ERP.`,
      mencoes: [],
      proposta: null
    };
  }

  return { falar: false, mensagem: '', mencoes: [], proposta: null };
}

/**
 * Orquestra uma rodada de discussão na sala dos agentes
 * Retorna os resultados dos turnos gerados
 */
export async function runDiscussionStep(roomId = ROOM_CONFIG.DEFAULT_ROOM_ID, options = {}) {
  const db = chatRepo.getDatabase();
  const conv = db.prepare('SELECT * FROM conversations WHERE agent_id = ?').get(roomId);
  
  if (!conv) {
    throw new Error(`Sala ${roomId} não encontrada`);
  }

  if (conv.room_status === 'paused' && !options.forceResume) {
    return { status: 'paused', reason: 'A discussão está pausada pelo usuário ou aguardando aprovação.' };
  }

  let currentRound = Number(conv.current_round) || 1;
  const maxRounds = Number(conv.max_rounds) || ROOM_CONFIG.MAX_ROUNDS;

  if (currentRound > maxRounds) {
    // Limite atingido: emite mensagem de impasse
    const impasseMsg = `⚠️ **Limite de ${maxRounds} rodadas atingido.** A discussão foi pausada para intervenção humana.\n\n*Resumo:* Os agentes apresentaram suas análises, mas não houve nova proposta aprovada para prosseguir automaticamente. Você pode enviar uma nova instrução ou ajustar os parâmetros.`;
    
    chatRepo.saveMessage({
      id: 'sys_impasse_' + Date.now(),
      agentId: roomId,
      senderId: 'system',
      round: currentRound,
      role: 'system',
      type: 'status',
      content: impasseMsg,
      status: 'enviada'
    });

    chatRepo.updateRoomState(roomId, { status: 'paused' });
    return { status: 'paused', reason: 'max_rounds_reached', round: currentRound };
  }

  // Busca histórico recente para contexto
  const historyData = chatRepo.getMessages(roomId, { limit: ROOM_CONFIG.MAX_MESSAGES_CONTEXT });
  const recentMessages = historyData.messages;
  const lastMsg = recentMessages[recentMessages.length - 1];

  if (!lastMsg) {
    return { status: 'idle', reason: 'Nenhuma mensagem na sala ainda.' };
  }

  // Determina agentes prioritários com base em menções
  const mentions = extractMentions(lastMsg.content);
  const allAgentIds = ['agent0', 'agent1', 'agent2', 'agent3', 'agent4'];
  
  // Ordem de fala: agentes mencionados primeiro, seguidos pelos demais
  const candidateAgents = [
    ...mentions.filter(id => allAgentIds.includes(id)),
    ...allAgentIds.filter(id => !mentions.includes(id))
  ];

  let anyAgentSpoke = false;
  const turnsExecuted = [];

  for (const agId of candidateAgents) {
    if (turnsExecuted.length >= ROOM_CONFIG.MAX_TURNS_PER_INVOCATION) {
      break;
    }

    // Chama o turno do agente
    const turnResult = await callAgentTurn(agId, recentMessages, currentRound);

    if (turnResult && turnResult.falar && turnResult.mensagem) {
      // Verifica anti-loop
      if (isLoopingMessage(agId, turnResult.mensagem, recentMessages)) {
        continue;
      }

      anyAgentSpoke = true;
      const isProposal = Boolean(turnResult.proposta && turnResult.proposta.acao);
      const msgId = 'msg_' + agId + '_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);

      const savedMsg = chatRepo.saveMessage({
        id: msgId,
        agentId: roomId,
        senderId: agId,
        round: currentRound,
        role: 'agent',
        type: isProposal ? 'approval' : 'text',
        content: turnResult.mensagem,
        metadata: isProposal ? {
          proposta: {
            ...turnResult.proposta,
            agente_proponente: agId
          },
          approvalState: 'pendente'
        } : (turnResult.mencoes?.length ? { mencoes: turnResult.mencoes } : null),
        status: 'enviada',
        createdAt: new Date().toISOString()
      });

      turnsExecuted.push(savedMsg);
      recentMessages.push(savedMsg);

      // Se gerou proposta de ação, pausa a sala imediatamente para aguardar decisão humana!
      if (isProposal) {
        chatRepo.updateRoomState(roomId, { status: 'paused', currentRound });
        return {
          status: 'proposal_pending',
          round: currentRound,
          agentId: agId,
          proposal: turnResult.proposta,
          message: savedMsg,
          turns: turnsExecuted
        };
      }
    }
  }

  // Se nenhum agente falou nesta rodada inteira, a discussão converge naturalmente
  if (!anyAgentSpoke) {
    chatRepo.updateRoomState(roomId, { status: 'idle' });
    const wrapMsg = chatRepo.saveMessage({
      id: 'sys_converge_' + Date.now(),
      agentId: roomId,
      senderId: 'system',
      round: currentRound,
      role: 'system',
      type: 'status',
      content: '✓ **Discussão finalizada.** Todos os agentes avaliaram o contexto e não há ações pendentes no momento.',
      status: 'enviada'
    });
    return { status: 'idle', reason: 'concluded', turns: [wrapMsg] };
  }

  // Avança para a próxima rodada
  const nextRound = currentRound + 1;
  chatRepo.updateRoomState(roomId, { currentRound: nextRound });

  return {
    status: 'discussing',
    round: currentRound,
    nextRound,
    turns: turnsExecuted
  };
}

/**
 * Executa a ação proposta aprovada pelo usuário (validando a proposta real salva no banco)
 */
export async function executeApprovedProposal(roomId, messageId) {
  if (!messageId || typeof messageId !== 'string') {
    const err = new Error('ID da mensagem de aprovação é obrigatório.');
    err.statusCode = 400;
    throw err;
  }

  const storedMsg = chatRepo.getMessageById(messageId);
  if (!storedMsg || storedMsg.agentId !== roomId || storedMsg.type !== 'approval') {
    const err = new Error('Proposta de aprovação não encontrada nesta conversa.');
    err.statusCode = 404;
    throw err;
  }

  const currentApprovalState = storedMsg.metadata?.approvalState || 'pendente';
  if (currentApprovalState !== 'pendente') {
    const err = new Error(`Esta proposta já foi processada anteriormente (status: ${currentApprovalState}).`);
    err.statusCode = 409;
    throw err;
  }

  const proposal = storedMsg.metadata?.proposta;
  if (!proposal || !proposal.acao) {
    const err = new Error('Proposta salva inválida ou sem ação definida.');
    err.statusCode = 400;
    throw err;
  }

  // Trava imediata contra duplo clique / reexecução concorrente
  chatRepo.updateApproval(messageId, {
    decision: 'executando',
    decidedAt: new Date().toISOString(),
  });

  const executorId = proposal.agente_executor || storedMsg.senderId || 'agent4';
  const executorMeta = AGENTS_REGISTRY[executorId] || AGENTS_REGISTRY.agent4;

  // Verifica se a ação possui automação direta habilitada na Sala em Grupo
  const SUPPORTED_GROUP_ACTIONS = new Set([
    'executar_diagnostico',
    'runPipelineAudit',
    'inspectErrors',
    'corrigir_categorias',
    'applyCategoryFixes',
    'importar_shopee_id',
    'importShopeeById',
  ]);

  if (!SUPPORTED_GROUP_ACTIONS.has(proposal.acao)) {
    const guidanceSummary = `A ação \`${proposal.acao}\` requer execução direta na conversa individual de **${executorMeta.name}**. Nenhuma alteração automática foi feita pela Sala em Grupo.`;
    chatRepo.updateApproval(messageId, {
      decision: 'orientacao_manual',
      decidedAt: new Date().toISOString(),
      metadata: {
        proposta: proposal,
        executionResult: { acao: proposal.acao, status: 'manual_required', agentId: executorId },
        resultSummary: guidanceSummary,
      },
    });

    const resultMsg = chatRepo.saveMessage({
      id: 'exec_guide_' + Date.now(),
      agentId: roomId,
      senderId: executorId,
      round: 0,
      role: 'agent',
      type: 'text',
      content: `ℹ️ **Encaminhamento Seguro:**\n${guidanceSummary}`,
      status: 'respondida',
      metadata: { manualRequired: true, targetAgent: executorId },
    });

    chatRepo.updateRoomState(roomId, { status: 'idle' });
    return {
      success: true,
      manualRequired: true,
      resultSummary: guidanceSummary,
      resultMsg,
    };
  }

  // Notifica na sala o início da execução real
  chatRepo.saveMessage({
    id: 'exec_start_' + Date.now(),
    agentId: roomId,
    senderId: executorId,
    round: 0,
    role: 'agent',
    type: 'status',
    content: `⏳ **Executando Ação Autorizada:** \`${proposal.acao}\`\n*Justificativa:* ${proposal.justificativa || 'Autorizado pelo usuário'}`,
    status: 'processando'
  });

  let execResult = null;
  let success = true;
  let resultSummary = '';

  try {
    switch (proposal.acao) {
      case 'executar_diagnostico':
      case 'runPipelineAudit':
      case 'inspectErrors': {
        const { runDiagnostics } = await import('../agent4-diagnostician/diagnose.mjs');
        const diag = await runDiagnostics();
        resultSummary = `Diagnóstico concluído com sucesso. Total de produtos analisados: ${diag.total || 0}. Inconsistências: ${diag.inconsistencies?.length || 0}.`;
        execResult = diag;
        break;
      }

      case 'corrigir_categorias':
      case 'applyCategoryFixes': {
        const { applyAllCategoryFixes } = await import('../agent4-diagnostician/diagnose.mjs');
        const fixes = await applyAllCategoryFixes();
        resultSummary = `Correções aplicadas com sucesso: ${fixes.corrected || 0} produtos ajustados para as categorias oficiais.`;
        execResult = fixes;
        break;
      }

      case 'importar_shopee_id':
      case 'importShopeeById': {
        const { runImportJob } = await import('../agent5-import-shopee-magis5/runner.mjs');
        const ids = Array.isArray(proposal.parametros?.ids) ? proposal.parametros.ids : [];
        const imp = await runImportJob({ ids, limit: ids.length || 1 });
        resultSummary = `Importação Shopee finalizada: ${imp.totalImported || ids.length} anúncio(s) sincronizado(s) no catálogo Magis5.`;
        execResult = imp;
        break;
      }
    }
  } catch (err) {
    success = false;
    resultSummary = `Falha na execução de \`${proposal.acao}\`: ${err.message}`;
    execResult = { error: err.message };
  }

  // Atualiza o card original com o resultado
  chatRepo.updateApproval(messageId, {
    decision: success ? 'aprovado' : 'erro_execucao',
    decidedAt: new Date().toISOString(),
    metadata: {
      proposta: proposal,
      executionResult: execResult,
      resultSummary
    }
  });

  // Posta o resultado oficial na sala
  const resultMsg = chatRepo.saveMessage({
    id: 'exec_done_' + Date.now(),
    agentId: roomId,
    senderId: executorId,
    round: 0,
    role: 'agent',
    type: success ? 'text' : 'error',
    content: success 
      ? `✅ **Ação Concluída com Sucesso!**\n${resultSummary}`
      : `❌ **Erro na Execução da Ação:**\n${resultSummary}`,
    status: success ? 'respondida' : 'erro',
    metadata: { executionResult: execResult }
  });

  // Reabre a sala para status idle/pronta
  chatRepo.updateRoomState(roomId, { status: 'idle' });

  return {
    success,
    resultSummary,
    resultMsg
  };
}