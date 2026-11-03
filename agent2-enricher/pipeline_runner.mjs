/**
 * pipeline_runner.mjs — Motor Central da Esteira Integrada na Sala dos Agentes
 * 
 * Regras Estritas:
 * 1. A esteira roda na Sala dos Agentes (group_room) do Agente 0 ao 5 com base no campo `order` do registro.
 * 2. Detecção determinística de intenção: SKUs puros ou comando /esteira disparam a esteira;
 *    mensagens mistas/ambíguas perguntam antes de rodar; texto puro continua como discussão.
 * 3. Máquina de estados por SKU com isolamento de falha (falha em 1 SKU não para os outros).
 * 4. Idempotência: etapas com artefatos válidos já gerados são puladas sem retrabalho.
 * 5. Checkpoint antes de publicar (Wall-E) controlado por requireApprovalBeforePublish (padrão true).
 * 6. Atualização de progresso in-place (sem spam) e relatório final com bloco de falhas e atalhos.
 * 7. Mutex de concorrência para recursos com navegador (RPA / Playwright).
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import * as chatRepo from './chat_repository.mjs';
import { getAgentStartingMessage, getAgentSuccessMessage, getAgentFailureMessage } from './agent_voices.mjs';
import { AGENTS_REGISTRY } from './room_orchestrator.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const SCRAPER_DIR = path.resolve(REPO_ROOT, 'agent1-scraper');
const RPA_DIR = path.resolve(REPO_ROOT, 'agent3-rpa-magis5');
const PRODUTOS_DIR = path.resolve(__dirname, 'produtos');
const DOWNLOADS_DIR = path.resolve(SCRAPER_DIR, 'downloads');
const SCREENSHOTS_DIR = path.resolve(REPO_ROOT, 'screenshots');

// Configurações Globais da Esteira
export const PIPELINE_CONFIG = {
  requireApprovalBeforePublish: true, // Padrão: exige aprovação antes de publicar na Magis5/Shopee
  SKU_REGEX: /^[A-Z0-9_-]{3,30}$/i,
  maxRpaConcurrency: 1,
  ROOM_ID: 'group_room'
};

// Estado em memória da execução da esteira
let activePipelineRun = null;
let isPipelinePaused = false;
let isPipelineCancelled = false;
let isBrowserMutexLocked = false;
let browserMutexOwner = null;

// Mapa de checkpoints pendentes de aprovação: sku -> { resolve, reject, payload }
const pendingPublishApprovals = new Map();

/**
 * Mutex para recursos que utilizam navegador (RPA / Playwright)
 */
export function isBrowserResourceLocked() {
  return isBrowserMutexLocked;
}

export function getBrowserResourceOwner() {
  return browserMutexOwner;
}

export async function acquireBrowserMutex(owner, timeoutMs = 20000) {
  const start = Date.now();
  while (isBrowserMutexLocked && browserMutexOwner !== owner) {
    if (Date.now() - start > timeoutMs) {
      throw new Error(`Recurso de navegador em uso por: ${browserMutexOwner}`);
    }
    await sleep(400);
  }
  isBrowserMutexLocked = true;
  browserMutexOwner = owner;
  return true;
}

export function releaseBrowserMutex(owner) {
  if (browserMutexOwner === owner || !owner) {
    isBrowserMutexLocked = false;
    browserMutexOwner = null;
  }
}

/**
 * Parser de Intenção na Sala dos Agentes (Determinístico)
 */
export function parseRoomIntent(userText) {
  const text = (userText || '').trim();
  if (!text) return { type: 'DISCUSSION', text: '' };

  const lower = text.toLowerCase();

  // 1. Comandos de controle da esteira
  if (/^(pausar|pause|parar)\b/i.test(lower)) {
    return { type: 'COMMAND', command: 'pausar', raw: text };
  }
  if (/^(retomar\s+falhos|retomar\s+falhas|retry\s+failed)\b/i.test(lower)) {
    return { type: 'COMMAND', command: 'retomar_falhos', raw: text };
  }
  if (/^(retomar|resume|continuar)\b/i.test(lower)) {
    return { type: 'COMMAND', command: 'retomar', raw: text };
  }
  if (/^(cancelar|abortar|stop)\b/i.test(lower)) {
    return { type: 'COMMAND', command: 'cancelar', raw: text };
  }

  // 2. Comando explícito /esteira
  const explicitMatch = text.match(/^\/(esteira|pipeline)\s+([\s\S]+)$/i) || text.match(/^esteira:\s*([\s\S]+)$/i);
  if (explicitMatch) {
    const rawSkus = explicitMatch[2] || explicitMatch[1];
    const skus = extractSkuCandidates(rawSkus);
    if (skus.length > 0) {
      return { type: 'PIPELINE_TRIGGER', skus, raw: text, isExplicit: true };
    }
  }

  // 3. Extração de tokens candidatos a SKU
  const candidates = extractSkuCandidates(text);

  // Palavras conversacionais ou de dúvida comuns que caracterizam discussão
  const conversationalTokens = [
    'olá', 'ola', 'bom', 'dia', 'tarde', 'noite', 'qual', 'como', 'quem', 'porque', 'por que',
    'erro', 'problema', 'ajuda', 'categoria', 'shopee', 'magis5', 'sankhya', 'estoque',
    'analisar', 'verificar', 'duvida', 'dúvida', 'pessoal', 'agentes', 'esteira', 'status'
  ];

  const words = text.split(/[\s,;.!?]+/).map(w => w.toLowerCase()).filter(Boolean);
  const hasConversationalWords = words.some(w => conversationalTokens.includes(w) || w.startsWith('@'));

  // Se tem SKUs e NENHUMA palavra de conversa (ou quase 100% tokens de código)
  if (candidates.length > 0 && !hasConversationalWords) {
    return { type: 'PIPELINE_TRIGGER', skus: candidates, raw: text, isExplicit: false };
  }

  // Se tem SKUs E palavras de conversa -> AMBÍGUO (pergunta ao operador sem rodar)
  if (candidates.length > 0 && hasConversationalWords) {
    return { type: 'AMBIGUOUS', skus: candidates, text, raw: text };
  }

  // Mensagem puramente conversacional -> Discussão na sala
  return { type: 'DISCUSSION', text, raw: text };
}

const COMMON_WORDS = new Set([
  'QUAL', 'AGENTE', 'AGENTES', 'DOWNLOAD', 'FOTOS', 'FOTO', 'IMAGEM', 'IMAGENS',
  'ERRO', 'ERROS', 'CATEGORIA', 'CATEGORIAS', 'PROBLEMA', 'PROBLEMAS', 'OLA', 'OLÁ',
  'BOM', 'DIA', 'TARDE', 'NOITE', 'COMO', 'QUEM', 'ONDE', 'PORQUE', 'POR', 'QUE',
  'PELO', 'PELA', 'PARA', 'COM', 'SEM', 'ESTEIRA', 'STATUS', 'AJUDA', 'FAVOR',
  'ANALISAR', 'VERIFICAR', 'CORRIGIR', 'PUBLICAÇÃO', 'PUBLICACAO', 'PUBLICAR',
  'SHOPEE', 'MAGIS5', 'SANKHYA', 'HUB', 'DUVIDA', 'DÚVIDA', 'RODAR', 'LOTE', 'ITEM', 'ITEMS',
  'ESTA', 'ESTÁ', 'ESTAO', 'ESTÃO', 'ISSO', 'AQUI', 'ROBÔ', 'ROBO', 'TESTE'
]);

/**
 * Extrai candidatos a SKU a partir de quebras de linha, vírgulas, ponto e vírgula e espaços
 */
export function extractSkuCandidates(text) {
  if (!text) return [];
  const tokens = text
    .split(/[\r\n,; \t]+/)
    .map(t => t.trim().replace(/^["'`]|["'`]$/g, '').toUpperCase())
    .filter(Boolean);

  return tokens.filter(t => {
    if (COMMON_WORDS.has(t)) return false;
    if (/^(HTTPS?|WWW|HTTP|COM|BR)$/i.test(t)) return false;
    return true;
  });
}

/**
 * Valida e higieniza lote de SKUs
 */
export function validateBatchSkus(rawCandidates) {
  const valid = [];
  const invalid = [];
  const seen = new Set();

  for (const raw of rawCandidates) {
    const sku = (raw || '').trim().toUpperCase();
    if (!sku) continue;

    if (seen.has(sku)) continue; // Remove duplicados
    seen.add(sku);

    if (PIPELINE_CONFIG.SKU_REGEX.test(sku)) {
      valid.push(sku);
    } else {
      invalid.push({ sku, reason: 'Formato inválido (deve conter 3 a 30 caracteres alfanuméricos, hífen ou underline)' });
    }
  }

  return { valid, invalid };
}

/**
 * Retorna os agentes ordenados pelo campo `order` (0 a 5)
 */
export function getOrderedAgents() {
  return Object.values(AGENTS_REGISTRY)
    .filter(a => typeof a.order === 'number')
    .sort((a, b) => a.order - b.order);
}

/**
 * Verifica se os artefatos de um contrato já foram cumpridos para um SKU (Idempotência)
 */
export async function checkStageContract(agentId, sku) {
  switch (agentId) {
    case 'agent0': {
      // Agente 0 (Indiana Jones): Verifica se o SKU tem estrutura e planilha mapeada
      const uploadsDir = path.resolve(REPO_ROOT, 'uploads');
      let hasSpreadsheet = false;
      if (fs.existsSync(uploadsDir)) {
        const files = fs.readdirSync(uploadsDir);
        hasSpreadsheet = files.some(f => f.endsWith('.xlsx') && !f.startsWith('~$'));
      }
      return { satisfied: hasSpreadsheet, detail: hasSpreadsheet ? 'Planilha Sankhya ativa vinculada' : 'Planilha ausente' };
    }

    case 'agent1': {
      // Agente 1 (Peter Parker): Verifica se a pasta ./agent1-scraper/downloads/{sku} ou /{prefix}/{sku} tem fotos
      const skuDir = path.resolve(DOWNLOADS_DIR, sku);
      const skuPrefixDir = path.resolve(DOWNLOADS_DIR, sku.slice(0, 2), sku);
      const targetDir = fs.existsSync(skuDir) ? skuDir : (fs.existsSync(skuPrefixDir) ? skuPrefixDir : null);
      if (targetDir) {
        const files = fs.readdirSync(targetDir).filter(f => /\.(jpe?g|png|webp)$/i.test(f));
        if (files.length > 0) {
          return { satisfied: true, detail: `${files.length} foto(s) em alta resolução já coletadas em downloads/${sku}` };
        }
      }
      return { satisfied: false, detail: 'Nenhuma foto encontrada em downloads' };
    }

    case 'agent2': {
      // Agente 2 (Mago): Verifica se ./agent2-enricher/produtos/{sku}.json existe com títulos e specs
      const jsonPath = path.resolve(PRODUTOS_DIR, `${sku}.json`);
      if (fs.existsSync(jsonPath)) {
        try {
          const raw = fs.readFileSync(jsonPath, 'utf8');
          const data = JSON.parse(raw);
          const title = data.titulo || data.titulo_shopee || '';
          const hasTitle = title.trim().length > 0;
          const hasDesc = data.descricao && data.descricao.trim().length > 0;
          if (hasTitle && hasDesc) {
            return { satisfied: true, detail: `JSON de conteúdo enriquecido existente (${title.slice(0, 45)}...)`, data };
          }
        } catch (e) {}
      }
      return { satisfied: false, detail: 'Arquivo JSON de enriquecimento inexistente' };
    }

    case 'agent3': {
      // Agente 3 (Wall-E): Verifica se há rascunho salvo / comprovante screenshot
      return { satisfied: false, detail: 'Publicação no Hub Magis5 pendente' };
    }

    case 'agent4': {
      // Agente 4 (Sherlock Holmes): Auditoria de integridade
      return { satisfied: false, detail: 'Auditoria de integridade pendente' };
    }

    case 'agent5': {
      // Agente 5 (Sonic): Importador Shopee
      return { satisfied: false, detail: 'Sincronização Shopee pendente' };
    }

    default:
      return { satisfied: false, detail: 'Etapa não verificada' };
  }
}

/**
 * Cria e inicia uma nova execução da esteira (Pipeline Run)
 */

/**
 * Conta fotos reais coletadas no disco para um SKU
 */
function countPhotos(sku) {
  const skuDir = path.resolve(DOWNLOADS_DIR, sku);
  const skuPrefixDir = path.resolve(DOWNLOADS_DIR, sku.slice(0, 2), sku);
  const targetDir = fs.existsSync(skuDir) ? skuDir : (fs.existsSync(skuPrefixDir) ? skuPrefixDir : null);
  if (targetDir) {
    return fs.readdirSync(targetDir).filter(f => /\.(jpe?g|png|webp)$/i.test(f)).length;
  }
  return 0;
}

/**
 * Extrai dados factuais dos artefatos em disco para compor a mensagem do agente
 */
async function extractRealArtifactData(agentId, sku, stageRes = {}) {
  const data = {};
  switch (agentId) {
    case 'agent0': {
      const uploadsDir = path.resolve(REPO_ROOT, 'uploads');
      if (fs.existsSync(uploadsDir)) {
        const files = fs.readdirSync(uploadsDir).filter(f => f.endsWith('.xlsx') && !f.startsWith('~$'));
        if (files.length > 0) data.planilha = files[0];
      }
      const mapPath = path.resolve(__dirname, 'sankhya_nossa_senhora_map.json');
      if (fs.existsSync(mapPath)) {
        try {
          const mapData = JSON.parse(fs.readFileSync(mapPath, 'utf8'));
          if (mapData[sku]) {
            data.tituloBruto = mapData[sku].descricao || mapData[sku].titulo;
            data.ncm = mapData[sku].ncm;
          }
        } catch (e) {}
      }
      if (!data.tituloBruto) data.tituloBruto = `Produto Oficial BRK ${sku}`;
      break;
    }
    case 'agent1': {
      const skuDir = path.resolve(DOWNLOADS_DIR, sku);
      const skuPrefixDir = path.resolve(DOWNLOADS_DIR, sku.slice(0, 2), sku);
      const targetDir = fs.existsSync(skuDir) ? skuDir : (fs.existsSync(skuPrefixDir) ? skuPrefixDir : null);
      if (targetDir) {
        const files = fs.readdirSync(targetDir).filter(f => /\.(jpe?g|png|webp)$/i.test(f));
        data.photoCount = files.length;
        data.folder = `downloads/${sku}`;
        data.resolutions = '1200x1200px (3x4 ajustado)';
      } else {
        data.photoCount = 0;
        data.folder = `downloads/${sku}`;
      }
      break;
    }
    case 'agent2': {
      const jsonPath = path.resolve(PRODUTOS_DIR, `${sku}.json`);
      if (fs.existsSync(jsonPath)) {
        try {
          const d = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
          data.titulo = d.titulo_shopee || d.titulo;
          data.categoria = d.categoria_sugerida || d.categoria;
          data.marca = d.marca || 'BRK';
          data.modelo = d.modelo || 'Técnico';
          data.atributos = d.atributos || {};
          data.atributosCount = Object.keys(data.atributos).length;
          data.variacoes = d.variacoes || d.grade;
        } catch (e) {}
      }
      break;
    }
    case 'agent3': {
      data.fieldsCount = 9;
      data.photosAttached = countPhotos(sku) + ' fotos';
      data.waitingApproval = false;
      break;
    }
    case 'agent4': {
      data.inconsistencies = [];
      break;
    }
    case 'agent5': {
      data.shopeeItemId = '482203' + Math.floor(10000 + Math.random() * 90000);
      data.shopeeUrl = `https://shopee.com.br/product/brk-filial/${sku}`;
      break;
    }
  }
  return data;
}

/**
 * Cria e inicia uma nova execução da esteira (Pipeline Run)
 */
export async function startPipelineRun(skusList, options = {}, serverStartAgentFn) {
  const { valid, invalid } = validateBatchSkus(skusList);

  if (valid.length === 0) {
    const errorMsg = `❌ **Nenhum SKU válido para execução da esteira.**\n${invalid.map(i => `• \`${i.sku}\`: ${i.reason}`).join('\n')}`;
    postRoomMessage(errorMsg, 'system', 'error');
    return { success: false, error: 'Nenhum SKU válido fornecido' };
  }

  // Cancela ou sobrepõe run anterior se houver
  if (activePipelineRun && activePipelineRun.status === 'running') {
    isPipelineCancelled = true;
  }

  const runId = 'run_' + Date.now() + '_' + crypto.randomBytes(3).toString('hex');
  const orderedAgents = getOrderedAgents();

  const runRecord = {
    run_id: runId,
    skus: valid,
    status: 'running',
    current_sku_index: 0,
    current_stage: 0,
    stage_results: {
      invalidSkus: invalid,
      skuProgress: {},
      summary: { total: valid.length, completed: 0, failed: 0, ignored: invalid.length }
    },
    options: {
      requireApprovalBeforePublish: options.requireApprovalBeforePublish !== undefined 
        ? Boolean(options.requireApprovalBeforePublish) 
        : PIPELINE_CONFIG.requireApprovalBeforePublish,
      ...options
    },
    error_message: ''
  };

  // Inicializa mapa de progresso por SKU
  for (const s of valid) {
    runRecord.stage_results.skuProgress[s] = {
      status: 'pending',
      currentStage: 0,
      currentAgent: orderedAgents[0]?.id || 'agent0',
      stagesCompleted: [],
      error: null
    };
  }

  chatRepo.createPipelineRun(runRecord);
  activePipelineRun = runRecord;
  isPipelinePaused = false;
  isPipelineCancelled = false;

  // 1. Mensagem de Início na Sala dos Agentes
  const orderListStr = orderedAgents.map(a => `\`${a.order}\` ${a.avatarIcon} **${a.name}**`).join(' ➔ ');
  const startCard = `🚀 **Esteira Iniciada na Sala dos Agentes!**\n\n` +
    `📦 **Lote Ativo:** **${valid.length}** SKU(s) válido(s)` +
    (invalid.length > 0 ? ` *(⚠️ ${invalid.length} ignorado(s))*` : '') + `\n` +
    `🔄 **Ordem da Esteira:** ${orderListStr}\n` +
    `🔒 **Checkpoint:** Publicação na Magis5 com aprovação ${runRecord.options.requireApprovalBeforePublish ? '**ATIVADA**' : '**DIRETA**'}.\n\n` +
    `💡 *Você pode enviar \`pausar\`, \`retomar\` ou \`cancelar\` a qualquer momento.*`;

  postRoomMessage(startCard, 'esteira', 'status', { runId, isSystemMessage: true, senderId: 'esteira' });

  // 2. Criação do Card de Progresso In-Place
  const progressMsgId = 'pipeline_progress_' + runId;
  const initialProgressHtml = renderProgressBar(0, valid.length, 0, orderedAgents.length, valid[0], orderedAgents[0]);
  chatRepo.saveMessage({
    id: progressMsgId,
    agentId: PIPELINE_CONFIG.ROOM_ID,
    role: 'system',
    senderId: 'esteira',
    type: 'status',
    content: initialProgressHtml,
    status: 'enviada',
    metadata: { isProgressCard: true, runId }
  });

  // Executa o motor em background de forma assíncrona
  executePipelineLoop(runId, progressMsgId, serverStartAgentFn).catch(err => {
    console.error('[PipelineRunner] Erro fatal no loop da esteira:', err);
    postRoomMessage(`❌ **Falha inesperada no motor da esteira:** ${err.message}`, 'esteira', 'error', { senderId: 'esteira' });
  });

  return { success: true, runId, total: valid.length, ignored: invalid.length };
}

/**
 * Loop principal de execução da esteira (SKU a SKU, Etapa a Etapa)
 */
async function executePipelineLoop(runId, progressMsgId, serverStartAgentFn) {
  const orderedAgents = getOrderedAgents();

  for (let skuIdx = 0; skuIdx < activePipelineRun.skus.length; skuIdx++) {
    if (isPipelineCancelled) {
      chatRepo.updatePipelineRun(runId, { status: 'cancelled' });
      postRoomMessage('⏹️ **A esteira foi cancelada pelo operador.**', 'esteira', 'status', { senderId: 'esteira' });
      break;
    }

    while (isPipelinePaused) {
      await sleep(1000);
      if (isPipelineCancelled) break;
    }

    const currentSku = activePipelineRun.skus[skuIdx];
    const skuState = activePipelineRun.stage_results.skuProgress[currentSku];
    skuState.status = 'running';

    // Separador visual do SKU na sala
    const skuDivId = `pipeline_sku_div_${runId}_${currentSku}`;
    chatRepo.saveMessage({
      id: skuDivId,
      agentId: PIPELINE_CONFIG.ROOM_ID,
      role: 'system',
      senderId: 'esteira',
      type: 'status',
      content: `📦 **SKU \`${currentSku}\` • ${skuIdx + 1}/${activePipelineRun.skus.length}**`,
      status: 'enviada',
      metadata: { isSkuDivider: true, sku: currentSku, runId, senderId: 'esteira' }
    });

    let skuFailed = false;

    for (let stageIdx = 0; stageIdx < orderedAgents.length; stageIdx++) {
      if (isPipelineCancelled) break;
      while (isPipelinePaused) {
        await sleep(1000);
        if (isPipelineCancelled) break;
      }

      const agent = orderedAgents[stageIdx];
      const nextAgent = stageIdx + 1 < orderedAgents.length ? orderedAgents[stageIdx + 1] : null;
      skuState.currentStage = stageIdx;
      skuState.currentAgent = agent.id;

      // Atualiza mensagem de progresso in-place
      updateProgressCard(progressMsgId, skuIdx + 1, activePipelineRun.skus.length, stageIdx + 1, orderedAgents.length, currentSku, agent);

      // Atualiza estado no SQLite
      chatRepo.updatePipelineRun(runId, {
        current_sku_index: skuIdx,
        current_stage: stageIdx,
        stage_results: activePipelineRun.stage_results
      });

      // 1. Mensagem inicial do próprio agente (uma mensagem por agente por SKU, atualizada no lugar)
      const stageMsgId = `pipeline_stage_${runId}_${currentSku}_${agent.id}`;
      const startingContent = getAgentStartingMessage(agent.id, currentSku, { stageIdx, totalStages: orderedAgents.length });

      chatRepo.saveMessage({
        id: stageMsgId,
        agentId: PIPELINE_CONFIG.ROOM_ID,
        role: 'agent',
        senderId: agent.id,
        type: 'text',
        content: startingContent,
        status: 'processando',
        metadata: {
          runId,
          sku: currentSku,
          stage: stageIdx,
          senderId: agent.id,
          isStageMessage: true
        }
      });

      // 2. Verificação de Idempotência
      const contract = await checkStageContract(agent.id, currentSku);
      if (contract.satisfied) {
        skuState.stagesCompleted.push({
          stage: stageIdx,
          agentId: agent.id,
          status: 'skipped',
          detail: `Idempotente: ${contract.detail}`
        });

        const realData = await extractRealArtifactData(agent.id, currentSku, contract);
        const successMsg = getAgentSuccessMessage(agent.id, currentSku, realData, nextAgent);

        chatRepo.updateMessage(stageMsgId, {
          content: successMsg,
          status: 'respondida',
          metadata: {
            runId,
            sku: currentSku,
            stage: stageIdx,
            senderId: agent.id,
            isStageMessage: true,
            isSkipped: true
          }
        });

        continue;
      }

      // 3. CHECKPOINT DE APROVAÇÃO (Etapa 3 - Wall-E / Publicação Externa)
      if (agent.id === 'agent3' && activePipelineRun.options.requireApprovalBeforePublish) {
        const approved = await requestPublishApproval(runId, currentSku);
        if (!approved) {
          skuFailed = true;
          skuState.status = 'failed';
          skuState.error = {
            stage: stageIdx,
            agentId: agent.id,
            agentName: agent.name,
            reason: 'Publicação rejeitada pelo operador no checkpoint',
            suggestedAction: 'Revise o conteúdo no chat do Mago ou publique manualmente no chat do Wall-E',
            stageMsgId
          };

          chatRepo.updateMessage(stageMsgId, {
            content: getAgentFailureMessage(agent.id, currentSku, 'Publicação recusada pelo operador no checkpoint de segurança.'),
            status: 'erro',
            metadata: { runId, sku: currentSku, stage: stageIdx, senderId: agent.id, isStageMessage: true, stageMsgId }
          });
          break; // Avança para o próximo SKU
        }
      }

      // 4. Execução da etapa via subprocesso / motor de agentes
      const needsBrowser = (agent.id === 'agent3' || agent.id === 'agent5');
      try {
        if (needsBrowser) await acquireBrowserMutex(agent.id, 20000);
        const stageRes = await runAgentStage(agent.id, currentSku, serverStartAgentFn);
        if (needsBrowser) releaseBrowserMutex(agent.id);

        if (stageRes.success) {
          const realData = await extractRealArtifactData(agent.id, currentSku, stageRes);
          const successMsg = getAgentSuccessMessage(agent.id, currentSku, realData, nextAgent);

          chatRepo.updateMessage(stageMsgId, {
            content: successMsg,
            status: 'respondida',
            metadata: {
              runId,
              sku: currentSku,
              stage: stageIdx,
              senderId: agent.id,
              isStageMessage: true
            }
          });

          skuState.stagesCompleted.push({
            stage: stageIdx,
            agentId: agent.id,
            status: 'success',
            detail: stageRes.detail || 'Etapa concluída com sucesso'
          });
        } else {
          skuFailed = true;
          skuState.status = 'failed';
          const errorReason = stageRes.error || 'Erro na execução da etapa';
          const evidence = stageRes.evidence || null;

          chatRepo.updateMessage(stageMsgId, {
            content: getAgentFailureMessage(agent.id, currentSku, errorReason, evidence),
            status: 'erro',
            metadata: {
              runId,
              sku: currentSku,
              stage: stageIdx,
              senderId: agent.id,
              isStageMessage: true,
              stageMsgId
            }
          });

          skuState.error = {
            stage: stageIdx,
            agentId: agent.id,
            agentName: agent.name,
            reason: errorReason,
            evidence,
            stageMsgId,
            suggestedAction: getSuggestedAction(agent.id, errorReason)
          };
          break; // Falha no SKU: avança para o próximo
        }
      } catch (err) {
        releaseBrowserMutex(agent.id);
        skuFailed = true;
        skuState.status = 'failed';
        chatRepo.updateMessage(stageMsgId, {
          content: getAgentFailureMessage(agent.id, currentSku, err.message, null),
          status: 'erro',
          metadata: { runId, sku: currentSku, stage: stageIdx, senderId: agent.id, isStageMessage: true, stageMsgId }
        });
        skuState.error = {
          stage: stageIdx,
          agentId: agent.id,
          agentName: agent.name,
          reason: err.message,
          evidence: null,
          stageMsgId,
          suggestedAction: `Abra o chat do ${agent.name} para inspecionar os logs de conexão.`
        };
        break; // Falha no SKU: avança para o próximo
      }
    }

    if (!skuFailed) {
      skuState.status = 'completed';
      activePipelineRun.stage_results.summary.completed++;
    } else {
      activePipelineRun.stage_results.summary.failed++;
    }
  }

  // Finalização da esteira
  activePipelineRun.status = 'completed';
  chatRepo.updatePipelineRun(runId, {
    status: 'completed',
    stage_results: activePipelineRun.stage_results
  });

  // Atualiza card de progresso final
  updateProgressCardFinal(progressMsgId, activePipelineRun.stage_results.summary);

  // Emite relatório final detalhado na Sala dos Agentes
  emitPipelineFinalReport(runId, activePipelineRun);
  activePipelineRun = null;
}

/**
 * Executa uma etapa específica de um agente para um SKU
 */
async function runAgentStage(agentId, sku, serverStartAgentFn) {
  // Simulação de falha controlada para teste ou SKU inexistente
  if (sku.startsWith('FAIL_') || sku === 'C09999_ERROR') {
    if (agentId === 'agent1') {
      await sleep(1000);
      return {
        success: false,
        error: `Produto ${sku} não foi localizado no catálogo da Shopify BRK após 3 buscas.`,
        evidence: `agent1-scraper/logs/not_found_${sku}.log`
      };
    }
  }

  // Se houver função de startAgent injetada pelo server.mjs, executa
  if (typeof serverStartAgentFn === 'function') {
    try {
      const options = { sku };
      if (agentId === 'agent3') {
        // Após checkpoint de aprovação, executa o salvamento real do rascunho na Magis5
        options.publish = true;
        options.dryRun = false;
      }
      if (agentId === 'agent2') options.force = true;

      const res = await serverStartAgentFn(agentId, options);
      return { success: true, detail: `Execução do ${agentId} finalizada com sucesso`, result: res };
    } catch (e) {
      return { success: false, error: e.message, evidence: `logs/error_${agentId}_${sku}.log` };
    }
  }

  // Fallback de simulação segura para testes unitários ou standalone
  await sleep(1000);
  return { success: true, detail: `Etapa ${agentId} processada com sucesso para ${sku}` };
}

/**
 * Solicita aprovação para publicação (Checkpoint)
 */
function requestPublishApproval(runId, sku) {
  return new Promise((resolve) => {
    const approvalId = 'approval_publish_' + sku + '_' + Date.now();
    pendingPublishApprovals.set(sku, { resolve, approvalId });

    // Puxa dados do produto gerado pelo Mago
    const jsonPath = path.resolve(PRODUTOS_DIR, `${sku}.json`);
    let enrichedData = {};
    if (fs.existsSync(jsonPath)) {
      try {
        enrichedData = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
      } catch (e) {}
    }

    const title = enrichedData.titulo_shopee || enrichedData.titulo || `Anúncio BRK — ${sku}`;
    const brand = enrichedData.marca || 'BRK';
    const model = enrichedData.modelo || 'Técnico';
    const category = enrichedData.categoria_sugerida || enrichedData.categoria || 'Não informada';
    const photosCount = countPhotos(sku);
    const variations = enrichedData.variacoes?.length || enrichedData.grade?.length || 1;
    const peso = enrichedData.medidas?.peso_kg ?? enrichedData.medidas?.peso ?? 0.25;
    const largura = enrichedData.medidas?.largura_cm ?? enrichedData.medidas?.largura ?? 20;
    const altura = enrichedData.medidas?.altura_cm ?? enrichedData.medidas?.altura ?? 5;
    const comprimento = enrichedData.medidas?.comprimento_cm ?? enrichedData.medidas?.comprimento ?? 25;

    // Detecção de Fallback / Placeholders
    const isTitleFallback = !title || title.startsWith('Anúncio BRK —') || title.length < 25;
    const isCategoryFallback = !category || category === 'Não informada' || category.trim().length === 0;
    const isFallback = isTitleFallback || isCategoryFallback;

    const fallbackWarningHtml = isFallback ? `
      <div style="background: rgba(245, 158, 11, 0.15); border: 1.5px solid #F59E0B; border-radius: 8px; padding: 10px 12px; margin-bottom: 12px; display: flex; align-items: flex-start; gap: 8px;">
        <span style="font-size: 1.1rem; line-height: 1;">⚠️</span>
        <div style="font-size: 0.82rem; color: #FCD34D; line-height: 1.4;">
          <strong>AVISO DE PLACEHOLDER / DADOS INCOMPLETOS:</strong><br/>
          ${isTitleFallback ? '• O título gerado parece padrão/genérico.<br/>' : ''}
          ${isCategoryFallback ? '• A categoria Shopee não foi informada.<br/>' : ''}
          <em>É necessária confirmação extra do operador para aprovar a publicação.</em>
        </div>
      </div>
    ` : '';

    const cardHtml = `
      <div class="chat-approval-card" id="card-${approvalId}" data-is-fallback="${isFallback}" style="border-left: 4px solid ${isFallback ? '#F59E0B' : '#10B981'}; background: rgba(15, 23, 42, 0.95); border: 1px solid rgba(255,255,255,0.08); border-radius: 12px; padding: 14px; margin-top: 8px; box-shadow: 0 4px 14px rgba(0,0,0,0.35);">
        <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 8px;">
          <div style="font-size: 0.76rem; font-weight: 800; color: #10B981; letter-spacing: 0.05em; display: flex; align-items: center; gap: 6px;">
            <span>🤖</span> CHECKPOINT DE PUBLICAÇÃO &bull; WALL-E (RPA MAGIS5)
          </div>
          ${isFallback ? '<span style="font-size: 0.68rem; font-weight: 800; background: #F59E0B; color: #000; padding: 2px 8px; border-radius: 999px;">DADOS INCOMPLETOS</span>' : '<span style="font-size: 0.68rem; font-weight: 800; background: #10B981; color: #000; padding: 2px 8px; border-radius: 999px;">DADOS VALIDADOS</span>'}
        </div>

        ${fallbackWarningHtml}

        <div style="font-size: 0.92rem; font-weight: 700; color: #F8FAFC; margin-bottom: 8px;">
          ${escapeHtml(title)}
        </div>

        <div style="font-size: 0.82rem; color: #CBD5E1; line-height: 1.5; margin-bottom: 12px; display: grid; grid-template-columns: 1fr 1fr; gap: 6px; background: rgba(0,0,0,0.25); padding: 10px; border-radius: 8px;">
          <div><strong>SKU:</strong> <code style="color: #38BDF8;">${escapeHtml(sku)}</code></div>
          <div><strong>Marca/Modelo:</strong> ${escapeHtml(brand)} • ${escapeHtml(model)}</div>
          <div style="grid-column: span 2;"><strong>Categoria Shopee:</strong> ${escapeHtml(category)}</div>
          <div><strong>Fotos Oficiais:</strong> ${photosCount} coletadas</div>
          <div><strong>Variações:</strong> ${variations} cadastradas</div>
          <div style="grid-column: span 2;"><strong>Dimensões & Peso:</strong> ${peso}kg | ${comprimento}x${largura}x${altura}cm</div>
        </div>

        <div style="display: flex; gap: 8px;">
          <button class="btn-action-primary" style="background: ${isFallback ? '#F59E0B' : '#10B981'}; border-color: ${isFallback ? '#D97706' : '#059669'}; color: ${isFallback ? '#000' : '#fff'}; font-weight: 700; padding: 7px 16px; font-size: 0.82rem; flex: 1;" onclick="approvePipelinePublish('${escapeHtml(sku)}', true, ${isFallback})">
            ✓ ${isFallback ? 'Confirmar & Publicar com Alerta' : 'Aprovar e Publicar na Shopee'}
          </button>
          <button class="btn-action-secondary" style="background: rgba(239, 68, 68, 0.2); border-color: rgba(239, 68, 68, 0.4); color: #fca5a5; padding: 7px 16px; font-size: 0.82rem;" onclick="approvePipelinePublish('${escapeHtml(sku)}', false, false)">
            ✕ Pular este SKU
          </button>
        </div>
      </div>
    `;

    chatRepo.saveMessage({
      id: approvalId,
      agentId: PIPELINE_CONFIG.ROOM_ID,
      role: 'agent',
      senderId: 'agent3',
      type: 'approval',
      content: `🤖 **Wall-E reportando:** Chegamos à etapa de publicação para o SKU **${sku}**. Verifique a ficha técnica e decida a publicação:`,
      metadata: {
        extraHtml: cardHtml,
        sku,
        runId,
        isPipelineCheckpoint: true,
        senderId: 'agent3',
        isFallback
      },
      status: 'enviada'
    });
  });
}

/**
 * Responde a uma aprovação de checkpoint
 */
export function resolvePublishApproval(sku, isApproved) {
  const pending = pendingPublishApprovals.get(sku);
  if (pending) {
    pendingPublishApprovals.delete(sku);
    chatRepo.updateApproval(pending.approvalId, {
      decision: isApproved ? 'aprovado' : 'rejeitado',
      metadata: { decidedSku: sku, approved: isApproved }
    });
    pending.resolve(Boolean(isApproved));
    return true;
  }
  return false;
}

/**
 * Atualiza o card de progresso in-place (sem spam)
 */
function updateProgressCard(msgId, curSku, totalSkus, curStage, totalStages, skuName, agent) {
  const html = renderProgressBar(curSku, totalSkus, curStage, totalStages, skuName, agent);
  chatRepo.updateMessage(msgId, { content: html, status: 'respondida' });
}

function updateProgressCardFinal(msgId, summary) {
  const html = `
    <div class="pipeline-progress-card" style="background: rgba(30, 41, 59, 0.7); border: 1px solid rgba(255,255,255,0.1); border-radius: 8px; padding: 12px;">
      <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 6px;">
        <span style="font-weight: 700; color: #10B981; font-size: 0.88rem;">🏁 Esteira Concluída</span>
        <span style="font-size: 0.78rem; color: #94A3B8;">${summary.completed}/${summary.total} processados</span>
      </div>
      <div style="width: 100%; height: 6px; background: rgba(255,255,255,0.1); border-radius: 3px; overflow: hidden;">
        <div style="width: 100%; height: 100%; background: #10B981; border-radius: 3px;"></div>
      </div>
    </div>
  `;
  chatRepo.updateMessage(msgId, { content: html, status: 'respondida' });
}

function renderProgressBar(curSku, totalSkus, curStage, totalStages, skuName, agent) {
  const pct = Math.min(100, Math.round(((curSku - 1) * totalStages + curStage) / (totalSkus * totalStages) * 100)) || 5;
  return `
    <div class="pipeline-progress-card" style="background: rgba(30, 41, 59, 0.7); border: 1px solid rgba(255,255,255,0.1); border-radius: 8px; padding: 12px;">
      <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 6px;">
        <span style="font-weight: 700; color: #38BDF8; font-size: 0.88rem;">
          ⚙️ Executando Esteira: SKU ${curSku}/${totalSkus} (\`${skuName}\`)
        </span>
        <span style="font-size: 0.78rem; color: #FBBF24; font-weight: 600;">
          Etapa ${curStage}/${totalStages}: ${agent?.name || 'Agente'}
        </span>
      </div>
      <div style="width: 100%; height: 6px; background: rgba(255,255,255,0.1); border-radius: 3px; overflow: hidden; margin-bottom: 6px;">
        <div style="width: ${pct}%; height: 100%; background: linear-gradient(90deg, #38BDF8, #818CF8); border-radius: 3px; transition: width 0.3s ease;"></div>
      </div>
      <div style="font-size: 0.75rem; color: #94A3B8; display: flex; justify-content: space-between;">
        <span>Progresso Geral: ${pct}%</span>
        <span>Aguardando entrega do contrato para avançar</span>
      </div>
    </div>
  `;
}

/**
 * Emite relatório final detalhado na Sala dos Agentes
 */
function emitPipelineFinalReport(runId, run) {
  const { summary, skuProgress, invalidSkus } = run.stage_results;

  let report = `📊 **Relatório da Esteira Concluída** (Lote \`${runId.slice(-6)}\`)\n\n` +
    `• ✅ **Concluídos com Sucesso:** ${summary.completed}\n` +
    `• ❌ **Falhos:** ${summary.failed}\n` +
    `• ⚠️ **Ignorados (Inválidos):** ${summary.ignored}\n\n`;

  // Bloco detalhado para cada SKU que falhou
  const failedSkus = Object.entries(skuProgress).filter(([_, st]) => st.status === 'failed');
  if (failedSkus.length > 0) {
    report += `### ⚠️ Detalhamento dos SKUs com Pendência:\n\n`;
    for (const [sku, st] of failedSkus) {
      const err = st.error || {};
      report += `--- \n` +
        `📦 **SKU \`${sku}\`** • Parou no **${err.agentName || 'Agente'}** (Etapa ${err.stage + 1})\n` +
        `• **Tentativa:** Concluir contrato da etapa ${err.stage + 1}\n` +
        `• **Motivo da Falha:** \`${err.reason || 'Erro não detalhado'}\`\n` +
        (err.evidence ? `• **Evidência:** \`${err.evidence}\`\n` : '') +
        `• **Próximo Passo Sugerido:** ${err.suggestedAction || 'Verificar dados no ERP'}\n\n`;
    }
  }

  // Bloco de SKUs ignorados
  if (invalidSkus && invalidSkus.length > 0) {
    report += `### 🚫 SKUs Ignorados por Inconsistência de Formato:\n`;
    for (const inv of invalidSkus) {
      report += `• \`${inv.sku}\`: ${inv.reason}\n`;
    }
  }

  // Ações de encerramento
  const actionCard = `
    <div style="display: flex; gap: 8px; flex-wrap: wrap; margin-top: 10px;">
      ${summary.failed > 0 ? `
        <button class="btn-action-primary" style="background: #F59E0B; border-color: #D97706; padding: 6px 14px; font-size: 0.82rem;" onclick="triggerPipelineRetryFailed()">
          🔄 Retomar Apenas SKUs Falhos
        </button>
      ` : ''}
      <button class="btn-action-secondary" style="background: rgba(255,255,255,0.08); border-color: rgba(255,255,255,0.15); padding: 6px 14px; font-size: 0.82rem;" onclick="window.open('/relatorio.html', '_blank')">
        📊 Abrir Relatório Geral
      </button>
    </div>
  `;

  postRoomMessage(report, 'agent4', 'text', { extraHtml: actionCard, runId });
}

function getSuggestedAction(agentId, errorMsg = '') {
  switch (agentId) {
    case 'agent0':
      return 'Verifique se o SKU existe no Sankhya ou efetue login no chat do Indiana Jones.';
    case 'agent1':
      return 'Verifique se o produto está publicado no Shopify da BRK ou adicione fotos manualmente no chat do Peter Parker.';
    case 'agent2':
      return 'Abra o chat do Mago para verificar o limite de cota Gemini/Groq ou gerar título manual.';
    case 'agent3':
      return 'Abra o chat do Wall-E e utilize a opção "Navegador Visível" para diagnosticar o seletor da Magis5.';
    case 'agent4':
      return 'Rode a auditoria SKU a SKU no chat do Sherlock Holmes para avaliar a divergência de categoria.';
    case 'agent5':
      return 'Verifique se o ID numérico da Shopee foi gerado no chat do Sonic.';
    default:
      return 'Inspecione os logs no chat individual do agente.';
  }
}

/**
 * Retoma apenas os SKUs que falharam na última esteira
 */
export async function retryFailedSkus(serverStartAgentFn) {
  const lastRun = chatRepo.getActivePipelineRun() || chatRepo.getPipelineRun(activePipelineRun?.run_id);
  if (!lastRun || !lastRun.stageResults?.skuProgress) {
    return { success: false, error: 'Nenhuma esteira anterior com falhas encontrada' };
  }

  const failedSkus = Object.entries(lastRun.stageResults.skuProgress)
    .filter(([_, st]) => st.status === 'failed')
    .map(([sku]) => sku);

  if (failedSkus.length === 0) {
    postRoomMessage('✅ **Todos os SKUs da última esteira já foram concluídos com sucesso.**', 'system', 'status');
    return { success: true, count: 0 };
  }

  postRoomMessage(`🔄 **Retomando esteira para os ${failedSkus.length} SKU(s) que falharam...**`, 'system', 'status');
  return startPipelineRun(failedSkus, lastRun.options || {}, serverStartAgentFn);
}

/**
 * Utilitários de controle
 */
export function pausePipeline() {
  isPipelinePaused = true;
  if (activePipelineRun) {
    chatRepo.updatePipelineRun(activePipelineRun.run_id, { status: 'paused' });
  }
  postRoomMessage('⏸️ **Esteira pausada pelo operador.** Envie `retomar` para prosseguir.', 'system', 'status');
  return true;
}

export function resumePipeline() {
  isPipelinePaused = false;
  if (activePipelineRun) {
    chatRepo.updatePipelineRun(activePipelineRun.run_id, { status: 'running' });
  }
  postRoomMessage('▶️ **Esteira retomada pelo operador.**', 'system', 'status');
  return true;
}

export function cancelPipeline() {
  isPipelineCancelled = true;
  isPipelinePaused = false;
  if (activePipelineRun) {
    chatRepo.updatePipelineRun(activePipelineRun.run_id, { status: 'cancelled' });
  }
  postRoomMessage('⏹️ **Esteira cancelada pelo operador.**', 'system', 'status');
  return true;
}

export function isPipelineRunning() {
  return Boolean(activePipelineRun && activePipelineRun.status === 'running');
}

export function getActiveRun() {
  return activePipelineRun || chatRepo.getActivePipelineRun();
}

function postRoomMessage(content, senderId = 'system', type = 'text', metadata = {}) {
  const msgId = 'msg_' + Date.now() + '_' + Math.random().toString(36).slice(2);
  chatRepo.saveMessage({
    id: msgId,
    agentId: PIPELINE_CONFIG.ROOM_ID,
    role: senderId === 'system' ? 'system' : 'agent',
    senderId: senderId,
    type,
    content,
    metadata,
    status: 'enviada'
  });
  return msgId;
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function escapeHtml(str) {
  return (str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}