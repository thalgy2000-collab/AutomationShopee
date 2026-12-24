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
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as chatRepo from './chat_repository.mjs';
import * as eventBus from './event_bus.mjs';
import { getAgentStartingMessage, getAgentSuccessMessage, getAgentFailureMessage, explainPipelineFailure } from './agent_voices.mjs';
import { AGENTS_REGISTRY } from './room_orchestrator.mjs';
import { buildAgent0ChatDelivery } from '../agent0-sankhya/src/generator.mjs';
import { parseFlexibleCsv } from './csv_utils.mjs';
import { extractParentSku } from './grouping.mjs';
import { findLocalSourceManifestSync } from '../agent1-scraper/mercadolivre.mjs';
import { sanitizeAndClampShopeeTitle } from '../agent4-diagnostician/preflight_audit.mjs';
import { resolveAllProductImages } from '../agent3-rpa-magis5/src/image_resolver.mjs';
import { inspectMagis5Session } from '../agent3-rpa-magis5/src/auth.mjs';
import { sanitizeSankhyaCode } from '../agent1-scraper/colorFilter.mjs';
import { resolveCorrectShopeeCategory } from '../agent4-diagnostician/rules.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const SCRAPER_DIR = path.resolve(REPO_ROOT, 'agent1-scraper');
const RPA_DIR = path.resolve(REPO_ROOT, 'agent3-rpa-magis5');
const PRODUTOS_DIR = path.resolve(__dirname, 'produtos');
const DOWNLOADS_DIR = path.resolve(SCRAPER_DIR, 'downloads');
const SCREENSHOTS_DIR = path.resolve(REPO_ROOT, 'screenshots');
const PIPELINE_CONFIG_FILE = path.resolve(__dirname, '.pipeline_config.json');

/**
 * Resolve o caminho do JSON enriquecido pelo Mago considerando sufixos de canal/grade
 * (ex.: `T674_FULL` -> `produtos/T674.json`, `C02846BLM_FULL` -> `produtos/C02846BL.json`),
 * preservando correspondência exata prioritária (ex.: `ATTACK561M` -> `produtos/ATTACK561M.json`).
 */
export function resolveProductJsonPath(sku) {
  const clean = String(sku || '').trim();
  if (!clean) return path.resolve(PRODUTOS_DIR, 'UNKNOWN.json');
  const withoutChannel = clean.replace(/_(?:FULL|PADRAO|PADRÃO|STANDARD|SHOPEE|ML|MAGIS5|BRK|OUT|OUTLET)$/i, '');
  const parent = extractParentSku(clean);
  const candidates = [clean, parent, withoutChannel].filter(Boolean);
  for (const cand of new Set(candidates)) {
    const p = path.resolve(PRODUTOS_DIR, `${cand}.json`);
    if (fs.existsSync(p)) return p;
  }
  return path.resolve(PRODUTOS_DIR, `${parent || withoutChannel || clean}.json`);
}

// Configurações Globais da Esteira
export const PIPELINE_CONFIG = {
  requireApprovalBeforePublish: true, // Padrão: exige aprovação antes de publicar na Magis5/Shopee
  enableLeonardo: false, // Agente 6 (Leonardo Da Vinci) desativado e removido do Zapee
  SKU_REGEX: /^[A-Z0-9_-]{3,30}$/i,
  maxRpaConcurrency: 1,
  ROOM_ID: 'group_room',
  staleThresholdSec: 90 // Limite configurável (segundos) para alertar etapa sem atualização
};

// Carrega configuração persistida (se existir), mantendo enableLeonardo sempre desativado
try {
  if (fs.existsSync(PIPELINE_CONFIG_FILE)) {
    const savedCfg = JSON.parse(fs.readFileSync(PIPELINE_CONFIG_FILE, 'utf8'));
    if (typeof savedCfg.requireApprovalBeforePublish === 'boolean') {
      PIPELINE_CONFIG.requireApprovalBeforePublish = savedCfg.requireApprovalBeforePublish;
    }
  }
} catch {}

export function getLeonardoEnabled() {
  return false;
}

export function setLeonardoEnabled() {
  PIPELINE_CONFIG.enableLeonardo = false;
  try {
    fs.writeFileSync(
      PIPELINE_CONFIG_FILE,
      JSON.stringify(
        {
          enableLeonardo: false,
          requireApprovalBeforePublish: PIPELINE_CONFIG.requireApprovalBeforePublish,
          updatedAt: new Date().toISOString()
        },
        null,
        2
      ),
      'utf8'
    );
  } catch {}
  return false;
}

/**
 * Vocabulário Único de Status da Esteira (7 estados oficiais, sempre ícone + rótulo curto + cor)
 */
export const PIPELINE_STATUS_VOCABULARY = {
  waiting: {
    id: 'waiting',
    label: 'Aguardando',
    icon: '🕒',
    color: '#94A3B8',
    bg: 'rgba(148, 163, 184, 0.14)',
    border: 'rgba(148, 163, 184, 0.32)',
    description: 'Ainda não chegou a vez desta etapa.'
  },
  running: {
    id: 'running',
    label: 'Executando',
    icon: '🔄',
    color: '#38BDF8',
    bg: 'rgba(56, 189, 248, 0.16)',
    border: 'rgba(56, 189, 248, 0.45)',
    description: 'Agente trabalhando agora nesta etapa.'
  },
  waiting_user: {
    id: 'waiting_user',
    label: 'Aguardando você',
    icon: '✋',
    color: '#F59E0B',
    bg: 'rgba(245, 158, 11, 0.2)',
    border: 'rgba(245, 158, 11, 0.55)',
    description: 'Parado esperando sua aprovação ou decisão.'
  },
  completed: {
    id: 'completed',
    label: 'Concluído',
    icon: '✓',
    color: '#10B981',
    bg: 'rgba(16, 185, 129, 0.16)',
    border: 'rgba(16, 185, 129, 0.45)',
    description: 'Etapa finalizada com sucesso.'
  },
  failed: {
    id: 'failed',
    label: 'Falhou',
    icon: '✕',
    color: '#EF4444',
    bg: 'rgba(239, 68, 68, 0.18)',
    border: 'rgba(239, 68, 68, 0.48)',
    description: 'Parou por erro; veja o motivo na mensagem ou célula.'
  },
  skipped: {
    id: 'skipped',
    label: 'Pulado',
    icon: '⏭️',
    color: '#94A3B8',
    bg: 'rgba(100, 116, 139, 0.14)',
    border: 'rgba(148, 163, 184, 0.35)',
    dashed: true,
    description: 'Etapa já pronta anteriormente ou SKU pulado.'
  },
  paused: {
    id: 'paused',
    label: 'Pausado',
    icon: '⏸️',
    color: '#EAB308',
    bg: 'rgba(234, 179, 8, 0.18)',
    border: 'rgba(234, 179, 8, 0.48)',
    description: 'Esteira pausada manualmente por você.'
  },
  interrupted: {
    id: 'interrupted',
    label: 'Interrompido pelo operador',
    icon: '⏹️',
    color: '#94A3B8',
    bg: 'rgba(148, 163, 184, 0.16)',
    border: 'rgba(148, 163, 184, 0.42)',
    description: 'Execução encerrada manualmente pelo operador.'
  }
};

export const DEFAULT_AGENT_ACTIVITIES = {
  agent0: 'consultando código e grade no Sankhya',
  agent1: 'baixando e enquadrando fotos oficiais',
  agent6: 'criando foto ambientada e tratando estúdio 1200x1200',
  agent2: 'gerando título SEO, descrição e atributos',
  agent4: 'auditando título, preço, medidas e duplicidade pré-Magis5',
  agent3: 'salvando rascunho local no Hub Magis5',
  agent5: 'sincronizando anúncio na Shopee'
};

// Estado em memória da execução da esteira
let activePipelineRun = null;
let isPipelinePaused = false;
let isPipelineCancelled = false;
let isBrowserMutexLocked = false;
let browserMutexOwner = null;

// Mapa de checkpoints pendentes de aprovação: sku -> { resolve, reject, payload }
const pendingPublishApprovals = new Map();
const pendingLeonardoApprovals = new Map();

/**
 * Mutex FIFO para recursos que utilizam navegador (RPA / Playwright)
 */
export const BROWSER_MUTEX_TIMEOUT_MS = 900000;
const browserMutexWaitQueue = [];

function clearBrowserWaiterTimers(entry) {
  if (entry.timer) {
    clearTimeout(entry.timer);
    entry.timer = null;
  }
  if (entry.cancelPoll) {
    clearInterval(entry.cancelPoll);
    entry.cancelPoll = null;
  }
}

function createOperatorCancelError() {
  const err = new Error('Interrompido pelo operador');
  err.isOperatorCancelled = true;
  return err;
}

export function isBrowserResourceLocked() {
  return isBrowserMutexLocked;
}

export function getBrowserResourceOwner() {
  return browserMutexOwner;
}

export async function acquireBrowserMutex(owner, timeoutMs = BROWSER_MUTEX_TIMEOUT_MS) {
  if (isPipelineCancelled) {
    throw createOperatorCancelError();
  }
  if (!isBrowserMutexLocked || browserMutexOwner === owner) {
    isBrowserMutexLocked = true;
    browserMutexOwner = owner;
    return true;
  }

  return new Promise((resolve, reject) => {
    const entry = {
      owner,
      resolve,
      reject,
      timer: null,
      cancelPoll: null,
      settled: false
    };

    const removeFromQueue = () => {
      const idx = browserMutexWaitQueue.indexOf(entry);
      if (idx !== -1) browserMutexWaitQueue.splice(idx, 1);
    };

    entry.timer = setTimeout(() => {
      if (entry.settled) return;
      entry.settled = true;
      clearBrowserWaiterTimers(entry);
      removeFromQueue();
      reject(new Error(`Recurso de navegador em uso por: ${browserMutexOwner}`));
    }, timeoutMs);
    if (typeof entry.timer.unref === 'function') entry.timer.unref();

    entry.cancelPoll = setInterval(() => {
      if (entry.settled || !isPipelineCancelled) return;
      entry.settled = true;
      clearBrowserWaiterTimers(entry);
      removeFromQueue();
      reject(createOperatorCancelError());
    }, 400);
    if (typeof entry.cancelPoll.unref === 'function') entry.cancelPoll.unref();

    browserMutexWaitQueue.push(entry);
  });
}

export function releaseBrowserMutex(owner) {
  if (!owner) {
    isBrowserMutexLocked = false;
    browserMutexOwner = null;
    while (browserMutexWaitQueue.length > 0) {
      const entry = browserMutexWaitQueue.shift();
      if (!entry || entry.settled) continue;
      entry.settled = true;
      clearBrowserWaiterTimers(entry);
      entry.reject(createOperatorCancelError());
    }
    return;
  }

  if (browserMutexOwner === owner) {
    while (browserMutexWaitQueue.length > 0) {
      const next = browserMutexWaitQueue.shift();
      if (!next || next.settled) continue;
      next.settled = true;
      clearBrowserWaiterTimers(next);
      isBrowserMutexLocked = true;
      browserMutexOwner = next.owner;
      next.resolve(true);
      return;
    }
    isBrowserMutexLocked = false;
    browserMutexOwner = null;
  }
}

/**
 * Emite imediatamente um aviso claro e acionável assim que um SKU trava em qualquer agente (0 a 5):
 * 1) Atualiza a mensagem da etapa in-place;
 * 2) Se a mensagem da etapa já tiver ficado para trás no chat da Sala, publica um card vermelho imediato no rodapé;
 * 3) Espelha no chat 1:1 do agente correspondente e dispara alerta humano no eventBus/Toast.
 */
function emitImmediatePipelineStopNotice({
  runId,
  agent,
  sku,
  stageIdx,
  errorReason,
  evidence = null,
  stageMsgId,
  stageStartIso,
  finishedIso,
  durationMs
}) {
  const agentId = agent?.id || 'system';
  const agentName = agent?.name || agentId;
  const shortAgentName = agentName.split('•')[0].trim();
  const diag = explainPipelineFailure(agentId, sku, errorReason);
  const failureText = getAgentFailureMessage(agentId, sku, errorReason, evidence);

  const uploadTriggerBtnHtml = agentId === 'agent1' ? `
      <button class="agent1-upload-open-btn" style="background: #0284C7; border: 1px solid #0369A1; border-radius: 7px; color: #fff; font-weight: 700; padding: 6px 12px; font-size: 0.78rem; cursor: pointer;" onclick="openAgent1ManualPhotoUpload('${escapeHtml(sku)}', '${escapeHtml(runId)}', this)">
        📤 Enviar fotos manualmente
      </button>
  ` : '';

  const uploadSlotHtml = agentId === 'agent1'
    ? `<div id="agent1-upload-slot-${escapeHtml(sku)}-${escapeHtml(runId)}" class="agent1-upload-slot" data-sku="${escapeHtml(sku)}"></div>`
    : '';

  const stopActionsHtml = `
    <div style="margin-top: 8px; display: flex; gap: 8px; flex-wrap: wrap; align-items: center;">
      ${uploadTriggerBtnHtml}
      <button class="btn-action-primary" style="background: #F59E0B; border-color: #D97706; color: #000; font-weight: 700; padding: 5px 12px; font-size: 0.78rem;" onclick="triggerPipelineRetryFailed('${escapeHtml(runId)}')">
        🔄 Retomar falhos
      </button>
      <button class="btn-action-secondary" style="padding: 5px 12px; font-size: 0.78rem;" onclick="switchAgent('${escapeHtml(agentId)}')">
        💬 Abrir chat de ${escapeHtml(shortAgentName)}
      </button>
    </div>
    ${uploadSlotHtml}
  `;

  const baseMeta = {
    runId,
    sku,
    stage: stageIdx,
    senderId: agentId,
    isStageMessage: true,
    stageMsgId,
    stageState: 'failed',
    errorReason,
    startedAt: stageStartIso,
    finishedAt: finishedIso,
    durationMs,
    extraHtml: stopActionsHtml
  };

  if (stageMsgId) {
    chatRepo.updateMessage(stageMsgId, {
      content: failureText,
      status: 'erro',
      metadata: baseMeta
    });
  }

  let targetAlertMessageId = stageMsgId;
  try {
    const recentRoom = chatRepo.getMessages(PIPELINE_CONFIG.ROOM_ID, { limit: 1 });
    const items = Array.isArray(recentRoom?.messages)
      ? recentRoom.messages
      : (Array.isArray(recentRoom?.items) ? recentRoom.items : []);
    const latestRoomMsg = items[items.length - 1];
    if (!latestRoomMsg || latestRoomMsg.id !== stageMsgId) {
      const bottomStopId = `stop_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      chatRepo.saveMessage({
        id: bottomStopId,
        agentId: PIPELINE_CONFIG.ROOM_ID,
        role: 'agent',
        senderId: agentId,
        type: 'error',
        content: failureText,
        metadata: {
          ...baseMeta,
          isStageMessage: false,
          isStopNotice: true
        },
        status: 'erro'
      });
      targetAlertMessageId = bottomStopId;
    }
  } catch (_) {}

  // Espelha no chat 1:1 do agente (exceto agent0/agent1 que já gravam resumo próprio via server.mjs)
  if (agentId !== 'agent0' && agentId !== 'agent1' && agentId !== 'system') {
    try {
      chatRepo.saveMessage({
        id: `direct_stop_${agentId}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        agentId,
        role: 'agent',
        senderId: agentId,
        type: 'error',
        content: failureText,
        metadata: {
          runId,
          sku,
          stage: stageIdx,
          senderId: agentId,
          stageState: 'failed',
          errorReason
        },
        status: 'erro'
      });
    } catch (_) {}
  }

  eventBus.emitEvent({
    agentId,
    type: 'batch_failed',
    priority: 'URGENT',
    sku,
    messageId: targetAlertMessageId,
    title: agentName,
    text: diag.plainTextAlert
  });

  return diag;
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
  if (/^(aprovar\s+todos|aprovar\s+tudo|aprovar\s+lote)\b/i.test(lower)) {
    return { type: 'COMMAND', command: 'aprovar_todos', raw: text };
  }
  if (/^(retomar\s+falhos|retomar\s+falhas|retry\s+failed)\b/i.test(lower)) {
    return { type: 'COMMAND', command: 'retomar_falhos', raw: text };
  }
  if (/^(retomar\s+interrompido|retomar\s+lote|retomar\s+sessao|retomar\s+sessão)\b/i.test(lower)) {
    return { type: 'COMMAND', command: 'retomar_interrompido', raw: text };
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
 * Retorna os agentes da esteira ordenados pelo campo `order` (0 a 4).
 * Os Agentes 5 (Sonic) e 6 (Leonardo) foram desativados/removidos da esteira.
 */
export function getOrderedAgents() {
  return Object.values(AGENTS_REGISTRY)
    .filter(a => typeof a.order === 'number' && a.inPipeline !== false && a.id !== 'agent5' && a.id !== 'agent6')
    .sort((a, b) => a.order - b.order);
}

const SHIRT_TEXT_RE =
  /\b(?:CAMISA|CAMISETA|BABY\s*LOOK|REGATA|POLO|BLUSA|CROPPED|RAGLAN|MANGA\s+LONGA|MANGA\s+CURTA)\b/i;

const NON_SHIRT_LEAD_RE =
  /^(?:VARA|CARRETILHA|MOLINETE|ISCA|ANZOL|LINHA|FACA|CANIVETE|CUTELO|CHAIRA|LANTERNA|BASTAO|BASTÃO|CHAPEU|CHAPÉU|BONE|BONÉ|BOTA|BOTINA|OCULOS|ÓCULOS|ALICATE|ESTOJO|BOLSA|CAIXA|SUPORTE|BANDANA|BALACLAVA|LUVA|CALCA|CALÇA|BERMUDA|SHORTS|MEIA|CINTO|CARTEIRA|MOCHILA|GARRAFA|COPO|CAPA\s+DE\s+ALMOFADA|ALMOFADA|CAPA\s+DE\s+MALA)\b/i;

const BRK_SHIRT_SKU_PREFIX_RE =
  /^(?:C0|CAX|FUSION|ADV|CMB|CCPBR|HYB|RAGLAN|SM|CBTML)\d+/i;

/**
 * Determina se o SKU é uma camisa (vestuário superior BRK) para acionar o Leonardo Da Vinci na esteira.
 * Consulta metadados locais disponíveis (lote ativo Sankhya, fonte.json do Peter Parker, JSON do Mago e prefixo BRK).
 */
export function isShirtProductForLeonardo(sku, extraMeta = null) {
  const cleanSku = String(sku || '').trim().toUpperCase();
  if (!cleanSku) return false;

  const titles = [];
  const categories = [];

  if (extraMeta && typeof extraMeta === 'object') {
    for (const k of ['titulo', 'titulo_shopee', 'titulo_bruto', 'tituloAnuncio', 'tituloErp']) {
      if (extraMeta[k]) titles.push(String(extraMeta[k]).trim());
    }
    for (const k of ['categoria', 'categoria_sugerida', 'classificacao', 'tipo']) {
      if (extraMeta[k]) categories.push(String(extraMeta[k]).trim());
    }
  } else {
    try {
      const batchRows = getActiveBatchRowsForSku(cleanSku);
      for (const r of batchRows) {
        if (r?.tituloBruto && !/^Produto\s+/i.test(r.tituloBruto)) {
          titles.push(String(r.tituloBruto).trim());
        }
      }
    } catch (_) {}

    try {
      const manifest = findLocalSourceManifestSync(cleanSku, extractParentSku(cleanSku), DOWNLOADS_DIR);
      const md = manifest?.data;
      if (md && typeof md === 'object') {
        if (md.tituloAnuncio && md.tituloAnuncio.toUpperCase() !== cleanSku) titles.push(String(md.tituloAnuncio).trim());
        if (md.tituloErp && md.tituloErp.toUpperCase() !== cleanSku) titles.push(String(md.tituloErp).trim());
        if (md.atributosAnuncio?.Tipo) categories.push(String(md.atributosAnuncio.Tipo).trim());
        if (md.atributosAnuncio?.Tags) categories.push(String(md.atributosAnuncio.Tags).trim());
      }
    } catch (_) {}

    try {
      const jsonPath = resolveProductJsonPath(cleanSku);
      if (fs.existsSync(jsonPath)) {
        const prod = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
        if (prod?.titulo_shopee) titles.push(String(prod.titulo_shopee).trim());
        if (prod?.titulo) titles.push(String(prod.titulo).trim());
        if (prod?.categoria_sugerida) categories.push(String(prod.categoria_sugerida).trim());
      }
    } catch (_) {}
  }

  for (const t of titles) {
    if (NON_SHIRT_LEAD_RE.test(t) && !SHIRT_TEXT_RE.test(t)) {
      return false;
    }
  }

  const allText = [...titles, ...categories].join(' ');
  if (allText && SHIRT_TEXT_RE.test(allText)) {
    return true;
  }

  const baseRadical = extractSkuBaseRadical(cleanSku);
  if (BRK_SHIRT_SKU_PREFIX_RE.test(cleanSku) || BRK_SHIRT_SKU_PREFIX_RE.test(baseRadical)) {
    return true;
  }

  return false;
}

/**
 * Extrai o radical base de um SKU removendo sufixos de modalidade (_FULL) e sufixos de tamanho de vestuário (PP..G4)
 */
export function extractSkuBaseRadical(sku) {
  let base = String(sku || '').trim().toUpperCase().replace(/_(?:FULL|PADRAO|PADRÃO|STANDARD|SHOPEE|ML|MAGIS5|BRK|OUT|OUTLET)$/i, '');
  const sizeMatch = base.match(/^((?:C[A-Z]{0,5}|OC|ADV|FUSION|HYB|DRY|UV|REG|RAGLAN|MOLETOM|JARD|SM)\d+(?:BL|I|FEM|MASC)?)(G[1-5]|XXG|EXG|EGG|XG|XGG|EG|GG|PP|[PMG])$/i);
  if (sizeMatch) {
    base = sizeMatch[1].toUpperCase();
  }
  return base;
}

/**
 * Lê e filtra as linhas correspondentes a um SKU (ou seu radical pai) no lote ativo (lote_d1fae5.csv)
 */
function getActiveBatchRowsForSku(sku) {
  const candidateFiles = [];
  const activeBatchFile = path.resolve(__dirname, '.active_batch.json');
  if (fs.existsSync(activeBatchFile)) {
    try {
      const ab = JSON.parse(fs.readFileSync(activeBatchFile, 'utf8'));
      if (ab?.path) {
        const resolvedAb = path.isAbsolute(ab.path) ? ab.path : path.resolve(REPO_ROOT, ab.path);
        if (fs.existsSync(resolvedAb) && /\.csv$/i.test(resolvedAb)) {
          candidateFiles.push(resolvedAb);
        }
      }
    } catch (err) {
      // Se .active_batch.json estiver indisponível, usa lote padrão abaixo
    }
  }
  const lotePath = path.resolve(SCRAPER_DIR, 'lote_d1fae5.csv');
  if (fs.existsSync(lotePath) && !candidateFiles.includes(lotePath)) {
    candidateFiles.push(lotePath);
  }

  const targetUpper = String(sku || '').trim().toUpperCase();
  const baseRadical = extractSkuBaseRadical(targetUpper);
  const rows = [];
  const seenSkus = new Set();

  for (const csvPath of candidateFiles) {
    let parsedRows = [];
    try {
      const raw = fs.readFileSync(csvPath, 'utf8');
      parsedRows = parseFlexibleCsv(raw);
    } catch (err) {
      continue;
    }

    for (const r of parsedRows) {
      const rowSku = String(r.sku || '').trim().toUpperCase();
      if (!rowSku || seenSkus.has(rowSku)) continue;
      const codSankhya = String(r.cod_sankhya || '').trim();
      const tituloBruto = String(r.titulo_bruto || '').trim();
      const status = String(r.status || '').trim();

      const rowRadical = extractSkuBaseRadical(rowSku);
      if (
        rowSku === targetUpper ||
        rowRadical === baseRadical ||
        rowSku.startsWith(baseRadical)
      ) {
        seenSkus.add(rowSku);
        rows.push({ sku: rowSku, codSankhya, tituloBruto, status });
      }
    }
    if (rows.length > 0) break;
  }
  return rows;
}

/**
 * Conta fotos reais coletadas no disco para um SKU (verificando raiz, coleções, subpastas 1x1 e 3x4 e variações)
 */
export function countPhotos(sku) {
  if (!sku) return 0;
  const candidates = [
    path.resolve(DOWNLOADS_DIR, sku),
    path.resolve(DOWNLOADS_DIR, sku.slice(0, 2), sku),
  ];

  const inspectDir = (dirPath) => {
    let count = 0;
    try {
      count += fs.readdirSync(dirPath).filter(f => /\.(jpe?g|png|webp)$/i.test(f)).length;
    } catch {}
    try {
      const d1x1 = path.join(dirPath, '1x1');
      if (fs.existsSync(d1x1)) {
        count = Math.max(count, fs.readdirSync(d1x1).filter(f => /\.(jpe?g|png|webp)$/i.test(f)).length);
      }
    } catch {}
    try {
      const d3x4 = path.join(dirPath, '3x4');
      if (fs.existsSync(d3x4)) {
        count = Math.max(count, fs.readdirSync(d3x4).filter(f => /\.(jpe?g|png|webp)$/i.test(f)).length);
      }
    } catch {}
    return count;
  };

  for (const c of candidates) {
    if (fs.existsSync(c)) {
      const cnt = inspectDir(c);
      if (cnt > 0) return cnt;
    }
  }

  // Fallback para variações filhas (ex: busca por C01047BL encontra pasta C01047BLPP)
  try {
    if (fs.existsSync(DOWNLOADS_DIR)) {
      const allDirs = fs.readdirSync(DOWNLOADS_DIR, { withFileTypes: true });
      for (const d of allDirs) {
        if (d.isDirectory() && d.name.startsWith(sku) && d.name !== sku) {
          const subCnt = inspectDir(path.join(DOWNLOADS_DIR, d.name));
          if (subCnt > 0) return subCnt;
        }
      }
    }
  } catch {}

  return 0;
}

/**
 * Inspeciona o status de tratamento do Leonardo Da Vinci (.leonardo_manifest.json + ai_model/ai_manifest.json) para um SKU
 */
export function inspectLeonardoSkuStatus(sku) {
  if (!sku) return { enhancedCount: 0, photoCount: 0, hasBackup: false, hasAiImage: false };
  const prefix2 = sku.slice(0, 2).toUpperCase();
  const candidates = [
    path.resolve(DOWNLOADS_DIR, sku),
    path.resolve(DOWNLOADS_DIR, prefix2, sku),
    path.resolve(DOWNLOADS_DIR, 'CALCAS', sku),
    path.resolve(DOWNLOADS_DIR, 'CALCADOS', sku),
  ];

  // Também inclui subpastas de variação que comecem com o SKU (na raiz e na subpasta do prefixo)
  for (const searchBase of [DOWNLOADS_DIR, path.resolve(DOWNLOADS_DIR, prefix2)]) {
    try {
      if (fs.existsSync(searchBase) && fs.statSync(searchBase).isDirectory()) {
        const allDirs = fs.readdirSync(searchBase, { withFileTypes: true });
        for (const d of allDirs) {
          if (
            d.isDirectory() &&
            d.name !== 'originals' &&
            d.name !== '1x1' &&
            d.name !== '3x4' &&
            d.name !== 'ai_model' &&
            d.name.toUpperCase().startsWith(sku.toUpperCase())
          ) {
            const p = path.join(searchBase, d.name);
            if (!candidates.includes(p)) candidates.push(p);
          }
        }
      }
    } catch {}
  }

  let totalPhotos = 0;
  let totalEnhanced = 0;
  let hasBackup = false;
  let hasAiImage = false;
  let aiImageFile = null;
  let aiImageStatus = null;
  let aiImageUrl = null;
  let aiFailureReason = null;
  let sourcePhotoUrl = null;
  let originalPhotoUrl = null;
  let studioPhotoUrl = null;
  let tipoPeca = null;
  let descricao = null;
  let folderRel = sku;
  let primaryDirPath = candidates[0];

  for (const dirPath of candidates) {
    if (!fs.existsSync(dirPath)) continue;
    try {
      const rootImgs = fs.readdirSync(dirPath).filter(f => /\.(jpe?g|png|webp)$/i.test(f) && !f.startsWith('.'));
      const d1x1 = path.join(dirPath, '1x1');
      const imgs1x1 = fs.existsSync(d1x1)
        ? fs.readdirSync(d1x1).filter(f => /\.(jpe?g|png|webp)$/i.test(f) && !f.startsWith('.'))
        : [];
      const countHere = Math.max(rootImgs.length, imgs1x1.length);
      totalPhotos += countHere;

      const relHere = path.relative(DOWNLOADS_DIR, dirPath).replace(/\\/g, '/');
      if (!studioPhotoUrl && countHere > 0) {
        primaryDirPath = dirPath;
        folderRel = relHere;
        if (imgs1x1.length > 0) {
          const first1x1 = imgs1x1.sort()[0];
          studioPhotoUrl = `/downloads/${relHere}/1x1/${encodeURIComponent(first1x1)}`;
          const origIn1x1 = path.join(d1x1, 'originals', first1x1);
          const origInRoot = path.join(dirPath, 'originals', first1x1);
          if (fs.existsSync(origIn1x1)) {
            originalPhotoUrl = `/downloads/${relHere}/1x1/originals/${encodeURIComponent(first1x1)}`;
          } else if (fs.existsSync(origInRoot)) {
            originalPhotoUrl = `/downloads/${relHere}/originals/${encodeURIComponent(first1x1)}`;
          } else {
            originalPhotoUrl = studioPhotoUrl;
          }
        } else if (rootImgs.length > 0) {
          const firstRoot = rootImgs.sort()[0];
          studioPhotoUrl = `/downloads/${relHere}/${encodeURIComponent(firstRoot)}`;
          const origInRoot = path.join(dirPath, 'originals', firstRoot);
          originalPhotoUrl = fs.existsSync(origInRoot)
            ? `/downloads/${relHere}/originals/${encodeURIComponent(firstRoot)}`
            : studioPhotoUrl;
        }
        sourcePhotoUrl = studioPhotoUrl;
      }

      const manifestPath = path.join(dirPath, '.leonardo_manifest.json');
      const manifest1x1Path = path.join(dirPath, '1x1', '.leonardo_manifest.json');
      const activeManifestPath = fs.existsSync(manifestPath)
        ? manifestPath
        : (fs.existsSync(manifest1x1Path) ? manifest1x1Path : null);

      if (activeManifestPath) {
        const manifest = JSON.parse(fs.readFileSync(activeManifestPath, 'utf8'));
        const filesMap = manifest?.files || {};
        const enhancedHere = Object.values(filesMap).filter(e => e && e.enhanced).length;
        totalEnhanced += enhancedHere;
      }

      if (fs.existsSync(path.join(dirPath, 'originals')) || fs.existsSync(path.join(dirPath, '1x1', 'originals'))) {
        hasBackup = true;
      }

      // Verifica manifesto de imagem ambientada (ai_model/ai_manifest.json)
      const aiManifestPath = path.join(dirPath, 'ai_model', 'ai_manifest.json');
      if (!hasAiImage && fs.existsSync(aiManifestPath)) {
        const aiManifest = JSON.parse(fs.readFileSync(aiManifestPath, 'utf8'));
        primaryDirPath = dirPath;
        folderRel = relHere;
        tipoPeca = aiManifest.tipo_peca || tipoPeca;
        descricao = aiManifest.descricao || descricao;
        if (aiManifest.source_photo) {
          sourcePhotoUrl = `/downloads/${relHere}/${aiManifest.source_photo}`;
        }
        const imagesList = Array.isArray(aiManifest.images) ? aiManifest.images : [];
        const validImg = imagesList.find(
          img => img.status !== 'falha' && img.file && fs.existsSync(path.join(dirPath, 'ai_model', img.file))
        );
        if (validImg) {
          hasAiImage = true;
          aiImageFile = validImg.file;
          aiImageStatus = validImg.status || 'pendente';
          aiImageUrl = `/downloads/${relHere}/ai_model/${encodeURIComponent(validImg.file)}`;
        } else if (imagesList.length > 0 && imagesList[0].status === 'falha') {
          aiFailureReason = imagesList[0].reason || 'Falha ao gerar foto ambientada';
        }
      }
    } catch {}
  }

  return {
    enhancedCount: totalEnhanced,
    photoCount: totalPhotos,
    hasBackup,
    allEnhanced: totalPhotos > 0 && totalEnhanced >= totalPhotos,
    hasAiImage,
    aiImageFile,
    aiImageStatus,
    aiImageUrl,
    aiFailureReason,
    sourcePhotoUrl,
    originalPhotoUrl,
    studioPhotoUrl,
    tipoPeca,
    descricao,
    folderRel,
    dirPath: primaryDirPath,
  };
}

/**
 * Valida se o JSON em cache do Agente 2 (Mago) está completo e coerente antes de pular o enriquecimento.
 * Rejeita variações sem Código Sankhya e categoria infantil atribuída a peça adulta.
 *
 * @param {string} sku
 * @param {object} data
 * @param {Array<object>} [batchRows]
 * @returns {{ valid: boolean, reason: string }}
 */
export function validateAgent2CacheData(sku, data, batchRows = []) {
  const title = String(data?.titulo || data?.titulo_shopee || '').trim();
  const hasDesc = Boolean(data?.descricao && String(data.descricao).trim().length > 0);
  if (!title || !hasDesc) {
    return { valid: false, reason: 'JSON de enriquecimento incompleto (sem título ou descrição)' };
  }

  if (batchRows.length > 1 && (!Array.isArray(data.variacoes) || data.variacoes.length === 0)) {
    return {
      valid: false,
      reason: `JSON existente sem grade de variações (${batchRows.length} variações no Sankhya) — re-sincronizando`
    };
  }

  if (Array.isArray(data.variacoes) && data.variacoes.length > 0) {
    const missingCodes = data.variacoes.filter((v) => !sanitizeSankhyaCode(v?.cod_sankhya));
    if (missingCodes.length > 0) {
      return {
        valid: false,
        reason: `JSON existente com ${missingCodes.length}/${data.variacoes.length} variação(ões) sem Código Sankhya — re-sincronizando`
      };
    }
  }

  const cat = String(data.categoria_sugerida || '').trim();
  if (/moda\s+infantil|roupas?\s+infantis/i.test(cat)) {
    const skuClean = String(sku || data.sku || '')
      .trim()
      .toUpperCase()
      .replace(/_(?:FULL|PADRAO|PADRÃO|STANDARD|SHOPEE|ML|MAGIS5|BRK|OUT|OUTLET)$/i, '');
    const batchTitles = (batchRows || [])
      .map((r) => r?.tituloBruto || r?.titulo_bruto || r?.descricao || '')
      .join(' ');
    const identityText = `${title} ${data.modelo || ''} ${batchTitles}`;
    const isGenuineInfantilText =
      /\binfantil\b|\binfantis\b|\bcrian[çc]a\b|\bkids\b|\bjuvenil\b|\bmenino\b|\bmenina\b/i.test(identityText);
    const isGenuineInfantilSku = /^CI\d|[_-]INF(?:[_-]|$)|(?:^C0\d+|^FUSION\d+|^CAX\d+)I$/i.test(skuClean);

    if (!isGenuineInfantilText && !isGenuineInfantilSku) {
      const resolved = resolveCorrectShopeeCategory({
        sku: skuClean,
        titulo_shopee: title,
        modelo: data.modelo
      });
      if (/Roupas (?:Masculinas|Femininas)/i.test(String(resolved || ''))) {
        return {
          valid: false,
          reason: `Categoria incoerente no cache ("${cat}" para peça adulta; esperado "${resolved}") — re-enriquecendo`
        };
      }
    }
  }

  return { valid: true, reason: `JSON de conteúdo enriquecido existente (${title.slice(0, 45)}...)` };
}

/**
 * Verifica se os artefatos de um contrato já foram cumpridos para um SKU (Idempotência e Gate Estrito)
 */
export async function checkStageContract(agentId, sku) {
  switch (agentId) {
    case 'agent0': {
      // Agente 0 (Indiana Jones): Verifica se o SKU existe no lote ativo COM códigos Sankhya numéricos válidos (4-7 dígitos)
      // e descrição real do ERP (nunca placeholder "Produto {SKU}" ou código vazio).
      const matchingRows = getActiveBatchRowsForSku(sku);
      if (matchingRows.length === 0) {
        return {
          satisfied: false,
          detail: `SKU ${sku} ainda não mapeado na planilha/lote ativo do Sankhya`
        };
      }

      const validRows = matchingRows.filter(
        r => /^\d{4,7}$/.test(r.codSankhya) && r.tituloBruto.length > 3 && !/^Produto\s+/i.test(r.tituloBruto)
      );

      if (validRows.length === 0) {
        return {
          satisfied: false,
          detail: `SKU ${sku} está sem Código Sankhya válido ou com descrição placeholder no lote ativo`
        };
      }

      if (validRows.length < matchingRows.length) {
        return {
          satisfied: false,
          detail: `SKU ${sku} possui ${matchingRows.length - validRows.length} variação(ões) sem Código Sankhya válido`
        };
      }

      const isApparelParent = /^(C\d{3,5}|FUSION\d+|HYB\d+)/i.test(extractSkuBaseRadical(sku));
      if (isApparelParent && validRows.length < 2) {
        return {
          satisfied: false,
          detail: `Grade incompleta para ${sku} (apenas ${validRows.length} variação encontrada; esperado grade de tamanhos do Sankhya)`
        };
      }

      return {
        satisfied: true,
        detail: `${validRows.length} variação(ões) com Código Sankhya validadas no ERP (${validRows[0].tituloBruto.slice(0, 40)})`
      };
    }

    case 'agent1': {
      // Agente 1 (Peter Parker): Verifica se a pasta ./agent1-scraper/downloads/{sku} ou /{prefix}/{sku} tem fotos (incluindo 1x1 e 3x4)
      const pCount = countPhotos(sku);
      if (pCount > 0) {
        return { satisfied: true, detail: `${pCount} foto(s) em alta resolução já coletadas em downloads/${sku}` };
      }
      return { satisfied: false, detail: 'Nenhuma foto encontrada em downloads' };
    }

    case 'agent6': {
      // Agente 6 (Leonardo Da Vinci • Estúdio & Realismo): Atua na esteira somente quando o produto for camisa
      if (!getLeonardoEnabled()) {
        return { satisfied: false, skippedByConfig: true, skippedReason: 'disabled', detail: 'Pulado (Leonardo desativado na esteira)' };
      }
      if (!isShirtProductForLeonardo(sku)) {
        return {
          satisfied: false,
          skippedByConfig: true,
          skippedReason: 'not_shirt',
          detail: 'Pulado (Leonardo atua na esteira apenas para camisas)'
        };
      }
      const leoStatus = inspectLeonardoSkuStatus(sku);
      if (leoStatus.hasAiImage && leoStatus.aiImageStatus !== 'falha') {
        return {
          satisfied: true,
          detail: leoStatus.aiImageStatus === 'rejeitada'
            ? `Foto ambientada revisada (mantidas ${leoStatus.enhancedCount} fotos de estúdio 1200x1200)`
            : `Foto ambientada (${leoStatus.aiImageFile}) pronta para envio ao Magis5 e ${leoStatus.enhancedCount} fotos tratadas (1200x1200)`
        };
      }
      return {
        satisfied: false,
        detail: leoStatus.photoCount > 0
          ? `Criando foto ambientada com modelo IA e tratando ${leoStatus.photoCount} foto(s) no Estúdio 1200x1200`
          : 'Aguardando fotos para criação no Estúdio Leonardo'
      };
    }

    case 'agent2': {
      // Agente 2 (Mago): Verifica se ./agent2-enricher/produtos/{sku}.json existe com títulos, specs, grade e categoria válidas
      const jsonPath = resolveProductJsonPath(sku);
      if (fs.existsSync(jsonPath)) {
        try {
          const raw = fs.readFileSync(jsonPath, 'utf8');
          const data = JSON.parse(raw);
          const batchRows = getActiveBatchRowsForSku(sku);
          const cacheCheck = validateAgent2CacheData(sku, data, batchRows);
          if (cacheCheck.valid) {
            return { satisfied: true, detail: cacheCheck.reason, data };
          }
          if (data && (data.titulo || data.titulo_shopee) && data.descricao) {
            return { satisfied: false, detail: cacheCheck.reason, data };
          }
        } catch (e) {}
      }
      return { satisfied: false, detail: 'Arquivo JSON de enriquecimento inexistente' };
    }

    case 'agent3': {
      // Agente 3 (Wall-E): Verifica se o rascunho deste SKU já foi salvo no Hub Magis5 (evita conflito HTTP 400 "SKU já cadastrado" em retentativas de lote)
      if (!activePipelineRun?.options?.force) {
        const jsonPath = resolveProductJsonPath(sku);
        if (fs.existsSync(jsonPath)) {
          try {
            const data = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
            if (data && (data.is_published === true || data.status === 'publicado' || data.status === 'concluido')) {
              return { satisfied: true, alreadyExists: true, detail: 'Já cadastrado na Magis5 (mantido cadastro existente)', data };
            }
          } catch (_) {}
        }
      }
      return { satisfied: false, detail: 'Publicação no Hub Magis5 pendente' };
    }

    case 'agent4': {
      // Agente 4 (Sherlock Holmes): Gatekeeper Pré-Voo Determinístico antes do Wall-E
      if (!activePipelineRun?.options?.force) {
        const jsonPath = resolveProductJsonPath(sku);
        if (fs.existsSync(jsonPath)) {
          try {
            const stat = fs.statSync(jsonPath);
            const data = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
            const audit = data?.sherlock_audit;
            if (audit && audit.valid === true && audit.auditedAt) {
              const auditedMs = Date.parse(audit.auditedAt) || 0;
              // Válido se o JSON não foi regravado depois da auditoria (margem de 5s)
              if (auditedMs > 0 && Math.abs(stat.mtimeMs - auditedMs) <= 5000) {
                return {
                  satisfied: true,
                  detail: `Pré-voo validado (${audit.titleLength || 0}/100 chars, ${audit.photoCount || 0} fotos)`,
                  data
                };
              }
            }
          } catch (_) {}
        }
      }
      return { satisfied: false, detail: 'Auditoria pré-voo pendente' };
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
 * Lista as fotos locais resolvidas de um SKU convertidas para URLs `/downloads/...` para o card interativo.
 */
export function listSkuPreviewPhotos(sku, enrichedData = {}) {
  if (!sku) return [];
  const hasExplicitManualOverride = Array.isArray(enrichedData?.excluded_images);
  const excludedSet = new Set(
    (hasExplicitManualOverride ? enrichedData.excluded_images : [])
      .map(item => path.basename(String(item || '').replace(/\\/g, '/')).toLowerCase())
      .filter(Boolean)
  );

  let photoFlags = {};
  try {
    const manifest = findLocalSourceManifestSync(sku, enrichedData?.parent_sku || sku, DOWNLOADS_DIR);
    if (manifest?.data?.photoFlags && typeof manifest.data.photoFlags === 'object') {
      photoFlags = manifest.data.photoFlags;
    }
  } catch (_) {}

  let absList = [];
  try {
    absList = resolveAllProductImages({ ...enrichedData, sku, excluded_images: [] });
  } catch (_) {}

  const seenNames = new Set();
  const photos = [];
  for (const absPath of absList) {
    if (!absPath || !fs.existsSync(absPath)) continue;
    const fileName = path.basename(absPath);
    const key = fileName.toLowerCase();
    if (seenNames.has(key)) continue;
    seenNames.add(key);

    const rel = path.relative(DOWNLOADS_DIR, absPath).replace(/\\/g, '/');
    if (rel.startsWith('..')) continue;
    const url = '/downloads/' + rel.split('/').map(encodeURIComponent).join('/');
    const flag = photoFlags[fileName] || photoFlags[key] || {};
    const suspectedBannerOrTable = Boolean(flag?.suspectedBannerOrTable);
    const autoExcluded = !hasExplicitManualOverride && suspectedBannerOrTable;

    photos.push({
      fileName,
      url,
      absPath,
      suspectedBannerOrTable,
      excluded: hasExplicitManualOverride ? excludedSet.has(key) : autoExcluded
    });
  }

  // Nunca pré-desmarca todas as fotos acidentalmente (mantém ao menos a capa marcada)
  if (photos.length > 0 && photos.every(p => p.excluded)) {
    photos[0].excluded = false;
  }

  return photos;
}

/**
 * Persiste de forma atômica as edições inline do operador (título, preço e seleção de fotos)
 * no JSON enriquecido antes de o Wall-E abrir o Magis5.
 */
export function applyPublishOverridesToProductJson(sku, overrides = {}) {
  if (!sku || !overrides || typeof overrides !== 'object') return null;
  const jsonPath = resolveProductJsonPath(sku);
  if (!fs.existsSync(jsonPath)) return null;

  try {
    const prod = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
    let changed = false;

    if (typeof overrides.customTitle === 'string' && overrides.customTitle.trim().length > 0) {
      const clamped = sanitizeAndClampShopeeTitle(overrides.customTitle.trim(), sku, prod.variacoes || [], prod);
      if (clamped.title && clamped.title !== prod.titulo_shopee) {
        prod.titulo_shopee = clamped.title;
        changed = true;
      }
    }

    if (overrides.customPrice !== undefined && overrides.customPrice !== null && String(overrides.customPrice).trim() !== '') {
      const numPrice = typeof overrides.customPrice === 'number'
        ? overrides.customPrice
        : parseFloat(String(overrides.customPrice).replace(',', '.'));
      if (Number.isFinite(numPrice) && numPrice > 0) {
        const prevRegular = Number(prod.preco?.preco_sem_promocao ?? prod.preco?.preco_atual ?? prod.preco ?? 0);
        prod.preco = {
          ...(typeof prod.preco === 'object' && prod.preco !== null ? prod.preco : {}),
          preco_sem_promocao: Number(numPrice.toFixed(2)),
          preco_atual: Number(numPrice.toFixed(2)),
          manual: true
        };
        if (Array.isArray(prod.variacoes)) {
          for (const v of prod.variacoes) {
            if (!v || typeof v !== 'object') continue;
            const vReg = Number(v.preco?.preco_sem_promocao ?? v.preco ?? 0);
            if (!vReg || Math.abs(vReg - prevRegular) < 0.02) {
              if (typeof v.preco === 'object' && v.preco !== null) {
                v.preco.preco_sem_promocao = Number(numPrice.toFixed(2));
                v.preco.preco_atual = Number(numPrice.toFixed(2));
              } else if (v.preco !== undefined) {
                v.preco = Number(numPrice.toFixed(2));
              }
            }
          }
        }
        if (prod.status === 'aguardando_preco' || prod.status === 'aguardando preço') {
          prod.status = 'enriched';
        }
        changed = true;
      }
    }

    if (Array.isArray(overrides.excludedPhotos)) {
      const cleanExcluded = overrides.excludedPhotos
        .map(f => path.basename(String(f || '').replace(/\\/g, '/')).trim())
        .filter(Boolean);
      prod.excluded_images = cleanExcluded;
      changed = true;
    }

    if (changed) {
      if (prod.sherlock_audit && typeof prod.sherlock_audit === 'object') {
        prod.sherlock_audit.titleLength = (prod.titulo_shopee || '').length;
        prod.sherlock_audit.regularPrice = Number(prod.preco?.preco_sem_promocao ?? prod.preco ?? 0) || prod.sherlock_audit.regularPrice;
        prod.sherlock_audit.auditedAt = new Date().toISOString();
      }
      const tmpPath = `${jsonPath}.${Date.now()}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(prod, null, 2), 'utf8');
      fs.renameSync(tmpPath, jsonPath);
    }
    return prod;
  } catch (err) {
    console.warn(`[pipeline_runner] Falha ao salvar overrides inline para ${sku}: ${err.message}`);
    return null;
  }
}

/**
 * Extrai dados factuais dos artefatos em disco para compor a mensagem do agente
 */
async function extractRealArtifactData(agentId, sku, stageRes = {}) {
  const data = {};
  switch (agentId) {
    case 'agent0': {
      const uploadsDir = path.resolve(REPO_ROOT, 'uploads');
      let latestXlsxPath = null;
      const activeBatchFile = path.resolve(__dirname, '.active_batch.json');
      if (fs.existsSync(activeBatchFile)) {
        try {
          const ab = JSON.parse(fs.readFileSync(activeBatchFile, 'utf8'));
          if (ab?.path && fs.existsSync(ab.path) && ab.path.toLowerCase().endsWith('.xlsx')) {
            latestXlsxPath = ab.path;
            data.planilha = path.basename(ab.path);
          }
        } catch {}
      }
      if (!latestXlsxPath && fs.existsSync(uploadsDir)) {
        const files = fs
          .readdirSync(uploadsDir)
          .filter(f => f.endsWith('.xlsx') && !f.startsWith('~$'))
          .sort((a, b) => {
            try {
              return fs.statSync(path.join(uploadsDir, a)).mtimeMs - fs.statSync(path.join(uploadsDir, b)).mtimeMs;
            } catch {
              return 0;
            }
          });
        if (files.length > 0) {
          data.planilha = files[files.length - 1];
          latestXlsxPath = path.join(uploadsDir, data.planilha);
        }
      }
      const batchRows = getActiveBatchRowsForSku(sku).filter(r => /^\d{4,7}$/.test(r.codSankhya));
      if (batchRows.length > 0) {
        data.tituloBruto = batchRows[0].tituloBruto;
        data.variacoesCount = batchRows.length;
        data.codigosSankhya = batchRows.map(r => `${r.sku}:${r.codSankhya}`).join(', ');
      }
      if (latestXlsxPath && fs.existsSync(latestXlsxPath)) {
        try {
          const delivery = buildAgent0ChatDelivery({
            success: true,
            file: latestXlsxPath,
            total: data.variacoesCount || 1,
            comCodigo: data.variacoesCount || 1,
            semCodigo: 0,
            naoEncontrados: [],
          });
          if (delivery.isSuccess && delivery.extraHtml) {
            data.extraHtml = delivery.extraHtml;
            data.files = delivery.files;
          }
        } catch {}
      }
      const mapPath = path.resolve(__dirname, 'sankhya_nossa_senhora_map.json');
      if (fs.existsSync(mapPath)) {
        try {
          const mapData = JSON.parse(fs.readFileSync(mapPath, 'utf8'));
          if (mapData[sku]) {
            if (!data.tituloBruto) data.tituloBruto = mapData[sku].descricao || mapData[sku].titulo;
            data.ncm = mapData[sku].ncm;
          }
        } catch (e) {}
      }
      if (!data.tituloBruto) data.tituloBruto = `Produto Oficial BRK ${sku}`;
      break;
    }
    case 'agent1': {
      const pCount = countPhotos(sku);
      data.photoCount = pCount;
      data.folder = `downloads/${sku}`;
      data.resolutions = '900x1200px (3:4) e 1200x1200px (1:1)';
      const manifestCandidates = [
        path.resolve(DOWNLOADS_DIR, sku, 'fonte.json'),
        path.resolve(DOWNLOADS_DIR, sku.slice(0, 2).toUpperCase(), sku, 'fonte.json'),
        path.resolve(DOWNLOADS_DIR, sku.slice(0, 1).toUpperCase(), sku, 'fonte.json'),
      ];
      for (const mp of manifestCandidates) {
        if (!fs.existsSync(mp)) continue;
        try {
          const parsed = JSON.parse(fs.readFileSync(mp, 'utf8'));
          if (parsed && typeof parsed === 'object') {
            data.fonte = parsed.fonte || null;
            data.itemId = parsed.itemId || null;
            data.sourceDomain = parsed.dominio || parsed.sourceDomain || null;
            data.revisarFotos = Boolean(parsed.revisarFotos);
            const relDir = path.relative(DOWNLOADS_DIR, path.dirname(mp)).replace(/\\/g, '/');
            if (relDir) data.folder = `downloads/${relDir}`;
            break;
          }
        } catch (err) {
          console.warn(`[pipeline_runner] Erro ao ler ${mp}: ${err.message}`);
        }
      }
      break;
    }
    case 'agent6': {
      const leoStatus = inspectLeonardoSkuStatus(sku);
      const count = leoStatus.enhancedCount || leoStatus.photoCount || countPhotos(sku);
      data.found = true;
      data.enhancedCount = count;
      data.photoCount = count;
      data.errorCount = 0;
      data.dimensions = '1200x1200';
      data.backupSaved = leoStatus.hasBackup;
      data.hasAiImage = leoStatus.hasAiImage;
      data.aiImageFile = leoStatus.aiImageFile;
      data.aiImageStatus = leoStatus.aiImageStatus;
      data.aiImageUrl = leoStatus.aiImageUrl;
      data.sourcePhotoUrl = leoStatus.sourcePhotoUrl;
      data.summary = leoStatus.hasAiImage
        ? `Foto IA (${leoStatus.aiImageStatus || 'aprovada'}) + ${count} fotos 1200x1200`
        : `${count} fotos tratadas, 0 erros`;
      break;
    }
    case 'agent2': {
      const jsonPath = resolveProductJsonPath(sku);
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
          data.seoTituloAuditoria = d.seo_titulo_auditoria || null;
        } catch (e) {}
      }
      break;
    }
    case 'agent3': {
      const jsonPath = resolveProductJsonPath(sku);
      let activePhotos = countPhotos(sku);
      if (fs.existsSync(jsonPath)) {
        try {
          const d = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
          const resolved = resolveAllProductImages(d);
          if (resolved.length > 0) activePhotos = resolved.length;
        } catch (_) {}
      }
      const skuUpper = String(sku || '').trim().toUpperCase();
      const skuRes = stageRes?.result?.skuResults?.[skuUpper] || stageRes?.skuResults?.[skuUpper] || null;
      data.fieldsCount = 12;
      data.photosAttached = activePhotos + ' fotos';
      data.waitingApproval = false;
      data.alreadyExists = Boolean(stageRes?.alreadyExists || stageRes?.result?.alreadyExists || skuRes?.alreadyExists);
      break;
    }
    case 'agent4': {
      const jsonPath = resolveProductJsonPath(sku);
      data.inconsistencies = [];
      data.autoFixes = [];
      data.warnings = [];
      if (fs.existsSync(jsonPath)) {
        try {
          const d = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
          const audit = d.sherlock_audit || {};
          data.autoFixes = Array.isArray(audit.autoFixes) ? audit.autoFixes : [];
          data.warnings = Array.isArray(audit.warnings) ? audit.warnings : [];
          data.errors = Array.isArray(audit.errors) ? audit.errors : [];
          data.regularPrice = audit.regularPrice || Number(d.preco?.preco_sem_promocao ?? d.preco ?? 0) || null;
          data.titleLength = audit.titleLength || (d.titulo_shopee || '').length;
          data.photoCount = audit.photoCount || countPhotos(sku);
        } catch (_) {}
      }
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
  const nowIso = new Date().toISOString();
  const progressMsgId = 'pipeline_progress_' + runId;

  const runRecord = {
    run_id: runId,
    skus: valid,
    status: 'running',
    current_sku_index: 0,
    current_stage: 0,
    stage_results: {
      startedAt: nowIso,
      finishedAt: null,
      progressMsgId,
      waitingUser: null,
      invalidSkus: invalid,
      skuProgress: {},
      summary: { total: valid.length, completed: 0, failed: 0, ignored: invalid.length }
    },
    options: {
      requireApprovalBeforePublish: options.requireApprovalBeforePublish !== undefined 
        ? Boolean(options.requireApprovalBeforePublish) 
        : PIPELINE_CONFIG.requireApprovalBeforePublish,
      staleThresholdSec: Number(options.staleThresholdSec) || PIPELINE_CONFIG.staleThresholdSec,
      ...options
    },
    error_message: ''
  };

  // Inicializa mapa de progresso por SKU e por etapa (retrocompatível)
  for (const s of valid) {
    const stagesMap = {};
    orderedAgents.forEach((ag, idx) => {
      stagesMap[ag.id] = {
        agentId: ag.id,
        stageIndex: idx,
        state: 'waiting',
        startedAt: null,
        finishedAt: null,
        durationMs: null,
        lastActivityAt: null,
        activityText: 'Aguardando vez na fila',
        messageId: null,
        errorReason: null
      };
    });
    runRecord.stage_results.skuProgress[s] = {
      status: 'waiting',
      currentStage: 0,
      currentAgent: orderedAgents[0]?.id || 'agent0',
      startedAt: null,
      finishedAt: null,
      stages: stagesMap,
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

  if (typeof serverStartAgentFn === 'function') {
    try {
      const magisSession = inspectMagis5Session();
      if (!magisSession.valid) {
        postRoomMessage(
          `⚠️ **Atenção antes de publicar no Wall-E:** ${magisSession.reason}\n👉 Execute \`Login_Magis5.bat\` para renovar a sessão antes de aprovar os rascunhos.`,
          'agent3',
          'status',
          { runId, isSystemMessage: true, senderId: 'agent3', sessionExpired: true }
        );
        eventBus.emitEvent({
          agentId: 'agent3',
          type: 'session_expired',
          priority: 'URGENT',
          sku: null,
          title: 'Sessão Magis5 Expirada',
          text: magisSession.reason
        });
      } else if (magisSession.expiringSoon && magisSession.warning) {
        postRoomMessage(
          `⏳ **Aviso preventivo do Wall-E:** ${magisSession.warning}`,
          'agent3',
          'status',
          { runId, isSystemMessage: true, senderId: 'agent3' }
        );
      }
    } catch (err) {
      console.warn('[PipelineRunner] Aviso preventivo de sessão Magis5 falhou (não bloqueante):', err?.message || err);
    }
  }

  // 2. Criação do Card de Progresso In-Place
  const nextFirstAgent = orderedAgents.length > 1 ? orderedAgents[1] : null;
  const initialProgressHtml = renderProgressBar({
    curSku: 1,
    totalSkus: valid.length,
    curStage: 1,
    totalStages: orderedAgents.length,
    skuName: valid[0],
    agent: orderedAgents[0],
    nextAgent: nextFirstAgent,
    stateId: 'running',
    completedUnits: 0,
    totalUnits: valid.length * orderedAgents.length,
    activityText: DEFAULT_AGENT_ACTIVITIES[orderedAgents[0]?.id] || 'Iniciando etapa...',
    startedAt: nowIso
  });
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
  executePipelineLoop(runId, progressMsgId, serverStartAgentFn)
    .catch(err => {
      console.error('[PipelineRunner] Erro fatal no loop da esteira:', err);
      postRoomMessage(`❌ **Falha inesperada no motor da esteira:** ${err.message}`, 'esteira', 'error', { senderId: 'esteira' });
    })
    .finally(() => {
      activePipelineRun = null;
    });

  return { success: true, runId, total: valid.length, ignored: invalid.length };
}

/**
 * Conta o total de etapas efetivamente concluídas ou puladas no run atual
 */
function countCompletedStageUnits(run, orderedAgents) {
  if (!run || !run.stage_results?.skuProgress) return 0;
  let completed = 0;
  for (const sku of (run.skus || [])) {
    const sp = run.stage_results.skuProgress[sku];
    if (!sp) continue;
    if (sp.stages) {
      for (const ag of orderedAgents) {
        const st = sp.stages[ag.id]?.state;
        if (st === 'completed' || st === 'skipped') completed++;
      }
    } else if (Array.isArray(sp.stagesCompleted)) {
      completed += sp.stagesCompleted.length;
    }
  }
  return completed;
}

/**
 * Registra atividade em tempo real na etapa ativa (evita falso alerta de etapa parada enquanto o agente emite logs)
 */
export function touchPipelineActivity(agentId, activityText = null) {
  if (!activePipelineRun || activePipelineRun.status !== 'running') return;
  const curSku = activePipelineRun.skus?.[activePipelineRun.current_sku_index];
  if (!curSku) return;
  const skuState = activePipelineRun.stage_results?.skuProgress?.[curSku];
  if (!skuState || !skuState.stages) return;
  const st = skuState.stages[agentId];
  if (!st) return;
  st.lastActivityAt = new Date().toISOString();
  if (activityText && typeof activityText === 'string' && activityText.trim()) {
    st.activityText = activityText.trim();
  }
}

/**
 * Dispara a atualização única de `relatorio.html` e `relatorio_esteira.html` em segundo plano ao final do lote,
 * evitando reconstruir relatórios HTML gigantescos a cada SKU individual.
 */
function triggerEndOfBatchReports() {
  try {
    const enricherReport = path.resolve(__dirname, 'report.mjs');
    if (fs.existsSync(enricherReport)) {
      const child = spawn(process.execPath, [enricherReport], {
        cwd: __dirname,
        stdio: 'ignore',
        windowsHide: true
      });
      child.unref();
    }
    const diagReport = path.resolve(REPO_ROOT, 'agent4-diagnostician', 'pipeline_reporter.mjs');
    if (fs.existsSync(diagReport)) {
      const child2 = spawn(process.execPath, [diagReport], {
        cwd: path.dirname(diagReport),
        stdio: 'ignore',
        windowsHide: true
      });
      child2.unref();
    }
  } catch (_) {}
}

/**
 * Posta ou atualiza o card de aprovação rápida em lote quando há 2+ SKUs validados aguardando decisão humana
 */
function upsertBatchFastApproveCard(runId) {
  const validatedPending = [];
  const fallbackPending = [];
  for (const [sku, entry] of pendingPublishApprovals.entries()) {
    if (entry.runId !== runId) continue;
    if (entry.isFallback) fallbackPending.push(sku);
    else validatedPending.push(sku);
  }
  const batchMsgId = `pipeline_batch_approve_${runId}`;
  if (validatedPending.length < 2) return;

  const extraHtml = `
    <div class="chat-approval-card" id="card-${batchMsgId}" style="border-left: 4px solid #10B981; background: rgba(6, 78, 59, 0.28); border: 1px solid rgba(16, 185, 129, 0.45); border-radius: 12px; padding: 12px 14px; margin-top: 6px;">
      <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; margin-bottom: 8px;">
        <div style="font-size: 0.8rem; font-weight: 800; color: #34D399;">
          ⚡ APROVAÇÃO EM LOTE (1 SESSÃO CHROMIUM MAGIS5)
        </div>
        <span style="font-size: 0.7rem; font-weight: 800; background: #10B981; color: #000; padding: 2px 8px; border-radius: 999px;">
          ${validatedPending.length} SKUs VALIDADOS PRONTOS
        </span>
      </div>
      <div style="font-size: 0.8rem; color: #D1FAE5; margin-bottom: 10px; line-height: 1.45;">
        SKUs auditados pelo Sherlock prontos para rascunho: <code>${validatedPending.map(escapeHtml).join('</code>, <code>')}</code>.
        ${fallbackPending.length > 0 ? `<br/><span style="color:#FCD34D;">⚠️ ${fallbackPending.length} SKU(s) com alerta continuam exigindo revisão individual.</span>` : ''}
      </div>
      <button class="btn-action-primary" style="background: #10B981; border-color: #059669; color: #000; font-weight: 800; padding: 8px 16px; font-size: 0.82rem; width: 100%; cursor: pointer;" onclick="approveAllValidatedPipelineSkus(this)">
        ✓ Aprovar Todos os Validados (${validatedPending.length} SKUs) e Salvar em 1 Sessão Magis5
      </button>
    </div>
  `;

  try {
    const existing = chatRepo.getDatabase().prepare('SELECT id FROM messages WHERE id = ?').get(batchMsgId);
    const content = `⚡ **Esteira em Ondas:** Já existem **${validatedPending.length} SKUs** auditados e prontos para o Wall-E enquanto o restante do lote avança.`;
    if (existing) {
      chatRepo.updateMessage(batchMsgId, {
        content,
        status: 'enviada',
        metadata: { extraHtml, runId, isBatchApproveCard: true, senderId: 'agent3' }
      });
    } else {
      chatRepo.saveMessage({
        id: batchMsgId,
        agentId: PIPELINE_CONFIG.ROOM_ID,
        role: 'agent',
        senderId: 'agent3',
        type: 'status',
        content,
        status: 'enviada',
        metadata: { extraHtml, runId, isBatchApproveCard: true, senderId: 'agent3' }
      });
    }
  } catch (_) {}
}

/**
 * Loop principal de execução da esteira em 2 Ondas (Wave Batch Execution):
 * - Onda 1 (Preparação Contínua): Avança todos os SKUs por Indiana → Peter → Leonardo → Mago → Sherlock
 *   sem travar o SKU #2 enquanto o SKU #1 aguarda aprovação humana no card do Wall-E.
 * - Onda 2 (Salvamento Coalescido no Magis5): Agrupa SKUs aprovados simultaneamente em uma única
 *   sessão Chromium (`--skus SKU1,SKU2,...`), mantendo latência zero para lotes de 1 SKU.
 */
async function executePipelineLoop(runId, progressMsgId, serverStartAgentFn) {
  const runRef = activePipelineRun;
  if (!runRef) return;
  const orderedAgents = getOrderedAgents();
  const totalUnits = runRef.skus.length * orderedAgents.length;
  const agent3Idx = orderedAgents.findIndex(a => a.id === 'agent3');
  const agent3Obj = agent3Idx >= 0 ? orderedAgents[agent3Idx] : null;

  const readyPublishQueue = [];
  const wave2ApprovalPromises = [];
  let wave2DrainPromise = null;
  let wave2Timer = null;

  const finalizeSkuWallEResult = async (item, ok, errReason = null, evidence = null, extraInfo = {}) => {
    const { sku, stageIdx, stageMsgId, stageStartIso, stageStartMs } = item;
    const skuState = runRef.stage_results.skuProgress[sku];
    const finishedIso = new Date().toISOString();
    const durationMs = Math.max(0, Date.now() - stageStartMs);

    if (isPipelineCancelled) {
      skuState.status = 'interrupted';
      skuState.finishedAt = finishedIso;
      skuState.stages.agent3.state = 'interrupted';
      skuState.stages.agent3.finishedAt = finishedIso;
      skuState.stages.agent3.durationMs = durationMs;
      skuState.stages.agent3.lastActivityAt = finishedIso;
      skuState.stages.agent3.activityText = 'Interrompido pelo operador';
      chatRepo.updateMessage(stageMsgId, {
        content: `⏹️ **${agent3Obj.name}:** Atividade interrompida pelo operador para o SKU \`${sku}\`.`,
        status: 'respondida',
        metadata: {
          runId,
          sku,
          stage: stageIdx,
          senderId: 'agent3',
          isStageMessage: true,
          stageMsgId,
          stageState: 'interrupted',
          startedAt: stageStartIso,
          finishedAt: finishedIso,
          durationMs
        }
      });
      chatRepo.updatePipelineRun(runId, { stage_results: runRef.stage_results });
      return;
    }

    if (ok) {
      const alreadyExists = Boolean(extraInfo?.alreadyExists);
      const realData = await extractRealArtifactData('agent3', sku, { success: true, alreadyExists });
      const successMsg = getAgentSuccessMessage('agent3', sku, realData, null);
      const activityDetail = alreadyExists
        ? 'Já cadastrado na Magis5 (mantido cadastro existente)'
        : 'Rascunho salvo no Hub Magis5';
      skuState.stages.agent3.state = 'completed';
      skuState.stages.agent3.finishedAt = finishedIso;
      skuState.stages.agent3.durationMs = durationMs;
      skuState.stages.agent3.lastActivityAt = finishedIso;
      skuState.stages.agent3.activityText = activityDetail;
      skuState.stagesCompleted.push({
        stage: stageIdx,
        agentId: 'agent3',
        status: 'completed',
        startedAt: stageStartIso,
        finishedAt: finishedIso,
        durationMs,
        detail: activityDetail
      });
      skuState.status = 'completed';
      skuState.finishedAt = finishedIso;
      runRef.stage_results.summary.completed++;

      chatRepo.updateMessage(stageMsgId, {
        content: successMsg,
        status: 'respondida',
        metadata: {
          runId,
          sku,
          stage: stageIdx,
          senderId: 'agent3',
          isStageMessage: true,
          stageState: 'completed',
          startedAt: stageStartIso,
          finishedAt: finishedIso,
          durationMs
        }
      });

      eventBus.emitEvent({
        agentId: 'group_room',
        type: 'sku_completed',
        priority: 'NORMAL',
        sku,
        text: `SKU ${sku} concluído com sucesso na esteira`
      });
    } else {
      const finalReason = errReason || 'Falha ao salvar rascunho na Magis5';
      skuState.status = 'failed';
      skuState.finishedAt = finishedIso;
      skuState.stages.agent3.state = 'failed';
      skuState.stages.agent3.finishedAt = finishedIso;
      skuState.stages.agent3.durationMs = durationMs;
      skuState.stages.agent3.lastActivityAt = finishedIso;
      skuState.stages.agent3.activityText = finalReason;
      skuState.stages.agent3.errorReason = finalReason;
      runRef.stage_results.summary.failed++;

      const diag = emitImmediatePipelineStopNotice({
        runId,
        agent: agent3Obj,
        sku,
        stageIdx,
        errorReason: finalReason,
        evidence,
        stageMsgId,
        stageStartIso,
        finishedIso,
        durationMs
      });

      skuState.error = {
        stage: stageIdx,
        agentId: 'agent3',
        agentName: agent3Obj.name,
        reason: diag.cleanReason || finalReason,
        directSentence: diag.directSentence,
        evidence,
        stageMsgId,
        suggestedAction: diag.howToFix
      };
    }

    chatRepo.updatePipelineRun(runId, { stage_results: runRef.stage_results });
  };

  const drainWave2PublishQueue = async () => {
    if (wave2DrainPromise) return wave2DrainPromise;
    wave2DrainPromise = (async () => {
      while (readyPublishQueue.length > 0 && !isPipelineCancelled) {
        while (isPipelinePaused && !isPipelineCancelled) {
          await sleep(800);
        }
        if (isPipelineCancelled) break;

        await acquireBrowserMutex('agent3', BROWSER_MUTEX_TIMEOUT_MS);
        try {
          if (readyPublishQueue.length === 0 || isPipelineCancelled) break;
          const batchItems = readyPublishQueue.splice(0, readyPublishQueue.length);
          const batchSkus = batchItems.map(b => b.sku);
          const nowIso = new Date().toISOString();

          for (const item of batchItems) {
            const st = runRef.stage_results.skuProgress[item.sku]?.stages?.agent3;
            if (st) {
              st.state = 'running';
              st.lastActivityAt = nowIso;
              st.activityText = batchItems.length > 1
                ? `salvando lote de ${batchItems.length} rascunhos em 1 sessão Magis5`
                : 'salvando rascunho aprovado na Magis5';
            }
          }

          updateProgressCard(progressMsgId, {
            curSku: batchItems[0].skuIdx + 1,
            totalSkus: runRef.skus.length,
            curStage: batchItems[0].stageIdx + 1,
            totalStages: orderedAgents.length,
            skuName: batchItems.length > 1 ? `${batchSkus[0]} +${batchItems.length - 1}` : batchSkus[0],
            agent: agent3Obj,
            nextAgent: null,
            stateId: 'running',
            completedUnits: countCompletedStageUnits(runRef, orderedAgents),
            totalUnits,
            activityText: batchItems.length > 1
              ? `Salvando ${batchItems.length} rascunhos aprovados em 1 única sessão Chromium`
              : `Salvando rascunho aprovado de ${batchSkus[0]} na Magis5`,
            startedAt: nowIso
          });
          chatRepo.updatePipelineRun(runId, { stage_results: runRef.stage_results });

          if (batchItems.length === 1) {
            const singleItem = batchItems[0];
            const stageRes = await runAgentStage('agent3', singleItem.sku, serverStartAgentFn);
            const skuUpper = singleItem.sku.toUpperCase();
            const singleExplicit = stageRes?.result?.skuResults?.[skuUpper] || stageRes?.result?.skuResults?.[singleItem.sku];
            const singleAlreadyExists = Boolean(stageRes?.result?.alreadyExists || singleExplicit?.alreadyExists);
            await finalizeSkuWallEResult(singleItem, stageRes.success, stageRes.error, stageRes.evidence, { alreadyExists: singleAlreadyExists });
          } else {
            const batchRes = await runWallEBatchStage(batchSkus, serverStartAgentFn);
            for (const item of batchItems) {
              const skuUpper = item.sku.toUpperCase();
              const explicitRes = batchRes.skuResults?.[skuUpper] || batchRes.skuResults?.[item.sku];
              let skuOk = false;
              let skuErr = null;
              let skuAlreadyExists = Boolean(explicitRes?.alreadyExists);
              if (explicitRes) {
                skuOk = Boolean(explicitRes.success);
                skuErr = explicitRes.error || null;
              } else if (typeof serverStartAgentFn === 'function') {
                try {
                  const pData = JSON.parse(fs.readFileSync(resolveProductJsonPath(item.sku), 'utf8'));
                  skuOk = Boolean(pData.is_published === true || pData.status === 'publicado' || pData.status === 'concluido');
                } catch (_) {}
                if (!skuOk && batchRes.success) skuOk = true;
                if (!skuOk) skuErr = batchRes.error || 'Não confirmado pelo lote do Wall-E';
              } else {
                skuOk = Boolean(batchRes.success);
                skuErr = batchRes.error || null;
              }
              await finalizeSkuWallEResult(item, skuOk, skuErr, null, { alreadyExists: skuAlreadyExists });
            }
          }
        } finally {
          releaseBrowserMutex('agent3');
        }
      }
    })().finally(() => {
      wave2DrainPromise = null;
    });
    return wave2DrainPromise;
  };

  const scheduleWave2Drain = () => {
    if (wave2Timer) clearTimeout(wave2Timer);
    const delayMs = runRef.skus.length <= 1 ? 60 : 900;
    wave2Timer = setTimeout(() => {
      wave2Timer = null;
      drainWave2PublishQueue().catch(err => {
        console.error('[PipelineRunner] Erro na Onda 2 do Wall-E:', err.message);
      });
    }, delayMs);
  };

  for (let skuIdx = 0; skuIdx < runRef.skus.length; skuIdx++) {
    if (isPipelineCancelled) {
      runRef.status = 'cancelled';
      runRef.stage_results.finishedAt = new Date().toISOString();
      chatRepo.updatePipelineRun(runId, { status: 'cancelled', stage_results: runRef.stage_results });
      break;
    }

    while (isPipelinePaused) {
      await sleep(1000);
      if (isPipelineCancelled) break;
    }
    if (isPipelineCancelled) break;

    const currentSku = runRef.skus[skuIdx];
    const skuState = runRef.stage_results.skuProgress[currentSku];
    skuState.status = 'running';
    skuState.startedAt = new Date().toISOString();

    // Separador visual do SKU na sala
    const skuDivId = `pipeline_sku_div_${runId}_${currentSku}`;
    chatRepo.saveMessage({
      id: skuDivId,
      agentId: PIPELINE_CONFIG.ROOM_ID,
      role: 'system',
      senderId: 'esteira',
      type: 'status',
      content: `📦 **SKU \`${currentSku}\` • ${skuIdx + 1}/${runRef.skus.length}**`,
      status: 'enviada',
      metadata: { isSkuDivider: true, sku: currentSku, runId, senderId: 'esteira' }
    });

    let skuFailed = false;
    let deferredToWave2 = false;

    for (let stageIdx = 0; stageIdx < orderedAgents.length; stageIdx++) {
      if (isPipelineCancelled) break;
      while (isPipelinePaused) {
        await sleep(1000);
        if (isPipelineCancelled) break;
      }
      if (isPipelineCancelled) break;

      const agent = orderedAgents[stageIdx];
      const nextAgent = stageIdx + 1 < orderedAgents.length ? orderedAgents[stageIdx + 1] : null;
      const stageStartIso = new Date().toISOString();
      const stageStartMs = Date.now();
      const stageMsgId = `pipeline_stage_${runId}_${currentSku}_${agent.id}`;

      skuState.currentStage = stageIdx;
      skuState.currentAgent = agent.id;

      if (!skuState.stages) skuState.stages = {};
      skuState.stages[agent.id] = {
        agentId: agent.id,
        stageIndex: stageIdx,
        state: 'running',
        startedAt: stageStartIso,
        finishedAt: null,
        durationMs: null,
        lastActivityAt: stageStartIso,
        activityText: DEFAULT_AGENT_ACTIVITIES[agent.id] || 'Executando etapa...',
        messageId: stageMsgId,
        errorReason: null
      };

      // Atualiza mensagem de progresso in-place
      updateProgressCard(progressMsgId, {
        curSku: skuIdx + 1,
        totalSkus: activePipelineRun.skus.length,
        curStage: stageIdx + 1,
        totalStages: orderedAgents.length,
        skuName: currentSku,
        agent,
        nextAgent,
        stateId: 'running',
        completedUnits: countCompletedStageUnits(activePipelineRun, orderedAgents),
        totalUnits,
        activityText: skuState.stages[agent.id].activityText,
        startedAt: stageStartIso
      });

      // Atualiza estado no SQLite
      chatRepo.updatePipelineRun(runId, {
        current_sku_index: skuIdx,
        current_stage: stageIdx,
        stage_results: activePipelineRun.stage_results
      });

      // 1. Mensagem inicial do próprio agente (uma mensagem por agente por SKU, atualizada no lugar)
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
          isStageMessage: true,
          stageState: 'running',
          startedAt: stageStartIso
        }
      });

      // 2. Verificação de Idempotência e Controle Liga/Desliga (ex: Leonardo Da Vinci)
      const contract = await checkStageContract(agent.id, currentSku);
      if (contract.skippedByConfig) {
        const finishedIso = new Date().toISOString();
        const durationMs = Math.max(0, Date.now() - stageStartMs);

        skuState.stages[agent.id].state = 'skipped';
        skuState.stages[agent.id].finishedAt = finishedIso;
        skuState.stages[agent.id].durationMs = durationMs;
        skuState.stages[agent.id].lastActivityAt = finishedIso;
        skuState.stages[agent.id].activityText = contract.detail;

        skuState.stagesCompleted.push({
          stage: stageIdx,
          agentId: agent.id,
          status: 'skipped',
          startedAt: stageStartIso,
          finishedAt: finishedIso,
          durationMs,
          detail: contract.detail
        });

        const skipText = contract.skippedReason === 'not_shirt'
          ? `⏭️ 🎨 **${agent.name}** pulado para \`${currentSku}\` (produto não é camisa) — seguindo diretamente para o **${nextAgent ? nextAgent.name.split('•')[0].trim() : 'próximo agente'}** com as fotos originais.`
          : `⏭️ 🎨 **${agent.name}** desativado na esteira para \`${currentSku}\` — seguindo diretamente para o **${nextAgent ? nextAgent.name.split('•')[0].trim() : 'próximo agente'}** com as fotos originais.`;

        chatRepo.updateMessage(stageMsgId, {
          content: skipText,
          status: 'respondida',
          metadata: {
            runId,
            sku: currentSku,
            stage: stageIdx,
            senderId: agent.id,
            isStageMessage: true,
            isSkipped: true,
            stageState: 'skipped',
            startedAt: stageStartIso,
            finishedAt: finishedIso,
            durationMs
          }
        });

        chatRepo.updatePipelineRun(runId, { stage_results: activePipelineRun.stage_results });
        continue;
      }

      if (contract.satisfied) {
        const finishedIso = new Date().toISOString();
        const durationMs = Math.max(0, Date.now() - stageStartMs);

        skuState.stages[agent.id].state = 'completed';
        skuState.stages[agent.id].finishedAt = finishedIso;
        skuState.stages[agent.id].durationMs = durationMs;
        skuState.stages[agent.id].lastActivityAt = finishedIso;
        skuState.stages[agent.id].activityText = contract.detail;

        skuState.stagesCompleted.push({
          stage: stageIdx,
          agentId: agent.id,
          status: 'completed',
          startedAt: stageStartIso,
          finishedAt: finishedIso,
          durationMs,
          detail: contract.detail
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
            isSkipped: false,
            stageState: 'completed',
            startedAt: stageStartIso,
            finishedAt: finishedIso,
            durationMs,
            ...(agent.id === 'agent0' && skuIdx === 0 && realData.extraHtml
              ? { extraHtml: realData.extraHtml, files: realData.files || [] }
              : {})
          }
        });

        chatRepo.updatePipelineRun(runId, { stage_results: activePipelineRun.stage_results });
        continue;
      }

      // 3. ONDA 2 (Wall-E / RPA Magis5): Desacopla o checkpoint para não travar a preparação dos próximos SKUs!
      if (agent.id === 'agent3') {
        deferredToWave2 = true;
        if (activePipelineRun.options.requireApprovalBeforePublish) {
          const waitIso = new Date().toISOString();
          skuState.stages.agent3.state = 'waiting_user';
          skuState.stages.agent3.lastActivityAt = waitIso;
          skuState.stages.agent3.activityText = 'esperando você aprovar o rascunho';

          if (runRef.skus.length === 1 || skuIdx === runRef.skus.length - 1) {
            updateProgressCard(progressMsgId, {
              curSku: skuIdx + 1,
              totalSkus: activePipelineRun.skus.length,
              curStage: stageIdx + 1,
              totalStages: orderedAgents.length,
              skuName: currentSku,
              agent,
              nextAgent,
              stateId: 'waiting_user',
              completedUnits: countCompletedStageUnits(activePipelineRun, orderedAgents),
              totalUnits,
              activityText: 'Esperando você aprovar o rascunho no card interativo',
              startedAt: stageStartIso
            });
          }

          const approvalPromise = requestPublishApproval(runId, currentSku, agent, stageMsgId).then((approved) => {
            if (runRef.stage_results.waitingUser?.sku === currentSku.toUpperCase() || runRef.stage_results.waitingUser?.sku === currentSku) {
              const nextWaiting = pendingPublishApprovals.values().next().value;
              runRef.stage_results.waitingUser = nextWaiting
                ? {
                    sku: nextWaiting.sku,
                    agentId: 'agent3',
                    agentName: agent.name,
                    approvalId: nextWaiting.approvalId,
                    messageId: nextWaiting.approvalId,
                    stageMsgId: nextWaiting.stageMsgId,
                    since: nextWaiting.since,
                    reason: 'Esperando você aprovar a publicação'
                  }
                : null;
            }

            if (isPipelineCancelled) {
              const cancelIso = new Date().toISOString();
              const durationMs = Math.max(0, Date.now() - stageStartMs);
              skuState.status = 'interrupted';
              skuState.finishedAt = cancelIso;
              skuState.stages.agent3.state = 'interrupted';
              skuState.stages.agent3.finishedAt = cancelIso;
              skuState.stages.agent3.durationMs = durationMs;
              skuState.stages.agent3.lastActivityAt = cancelIso;
              skuState.stages.agent3.activityText = 'Interrompido pelo operador';
              chatRepo.updateMessage(stageMsgId, {
                content: `⏹️ **${agent.name}:** Atividade interrompida pelo operador para o SKU \`${currentSku}\`.`,
                status: 'respondida',
                metadata: {
                  runId,
                  sku: currentSku,
                  stage: stageIdx,
                  senderId: 'agent3',
                  isStageMessage: true,
                  stageMsgId,
                  stageState: 'interrupted',
                  startedAt: stageStartIso,
                  finishedAt: cancelIso,
                  durationMs
                }
              });
              chatRepo.updatePipelineRun(runId, { stage_results: runRef.stage_results });
              return;
            }

            if (!approved) {
              const rejIso = new Date().toISOString();
              const durationMs = Math.max(0, Date.now() - stageStartMs);
              skuState.status = 'failed';
              skuState.finishedAt = rejIso;
              skuState.stages.agent3.state = 'skipped';
              skuState.stages.agent3.finishedAt = rejIso;
              skuState.stages.agent3.durationMs = durationMs;
              skuState.stages.agent3.activityText = 'Publicação pulada pelo operador';
              skuState.stages.agent3.errorReason = 'Publicação pulada por você no checkpoint';
              runRef.stage_results.summary.failed++;

              skuState.error = {
                stage: stageIdx,
                agentId: 'agent3',
                agentName: agent.name,
                reason: 'Publicação pulada pelo operador no checkpoint',
                suggestedAction: 'Revise o conteúdo no chat do Mago ou publique manualmente no chat do Wall-E',
                stageMsgId
              };

              chatRepo.updateMessage(stageMsgId, {
                content: getAgentFailureMessage('agent3', currentSku, 'Publicação pulada pelo operador no checkpoint de segurança.'),
                status: 'erro',
                metadata: {
                  runId,
                  sku: currentSku,
                  stage: stageIdx,
                  senderId: 'agent3',
                  isStageMessage: true,
                  stageMsgId,
                  stageState: 'skipped',
                  startedAt: stageStartIso,
                  finishedAt: rejIso,
                  durationMs
                }
              });
              chatRepo.updatePipelineRun(runId, { stage_results: runRef.stage_results });
              return;
            }

            readyPublishQueue.push({
              sku: currentSku,
              skuIdx,
              stageIdx,
              stageMsgId,
              stageStartIso,
              stageStartMs: Date.now()
            });
            scheduleWave2Drain();
          });

          wave2ApprovalPromises.push(approvalPromise);
          upsertBatchFastApproveCard(runId);
          chatRepo.updatePipelineRun(runId, { stage_results: runRef.stage_results });
          break; // Onda 1 segue imediatamente para preparar o próximo SKU!
        } else {
          readyPublishQueue.push({
            sku: currentSku,
            skuIdx,
            stageIdx,
            stageMsgId,
            stageStartIso,
            stageStartMs
          });
          scheduleWave2Drain();
          break;
        }
      }

      // 4. Execução da etapa da Onda 1 via subprocesso / motor de agentes
      const needsBrowser = (agent.id === 'agent0' || agent.id === 'agent6');
      try {
        let stageRes;
        if (agent.id === 'agent6' && contract.needsApprovalOnly) {
          stageRes = { success: true, detail: contract.detail || 'Foto criada pelo Leonardo pronta para aprovação' };
        } else {
          if (needsBrowser) await acquireBrowserMutex(agent.id, BROWSER_MUTEX_TIMEOUT_MS);
          try {
            stageRes = await runAgentStage(agent.id, currentSku, serverStartAgentFn);
          } finally {
            if (needsBrowser) releaseBrowserMutex(agent.id);
          }
        }

        let finishedIso = new Date().toISOString();
        let durationMs = Math.max(0, Date.now() - stageStartMs);

        if (isPipelineCancelled || stageRes.cancelled) {
          skuState.status = 'interrupted';
          skuState.finishedAt = finishedIso;
          skuState.stages[agent.id].state = 'interrupted';
          skuState.stages[agent.id].finishedAt = finishedIso;
          skuState.stages[agent.id].durationMs = durationMs;
          skuState.stages[agent.id].lastActivityAt = finishedIso;
          skuState.stages[agent.id].activityText = 'Interrompido pelo operador';

          chatRepo.updateMessage(stageMsgId, {
            content: `⏹️ **${agent.name}:** Atividade interrompida pelo operador para o SKU \`${currentSku}\`.`,
            status: 'respondida',
            metadata: {
              runId,
              sku: currentSku,
              stage: stageIdx,
              senderId: agent.id,
              isStageMessage: true,
              stageMsgId,
              stageState: 'interrupted',
              startedAt: stageStartIso,
              finishedAt: finishedIso,
              durationMs
            }
          });
          chatRepo.updatePipelineRun(runId, { status: 'cancelled', stage_results: runRef.stage_results });
          break;
        }

        // Gate estrito pós-execução: verifica se o artefato real foi cumprido antes de liberar o próximo agente
        if (stageRes.success && (agent.id === 'agent0' || agent.id === 'agent1' || agent.id === 'agent2' || agent.id === 'agent4')) {
          const postContract = await checkStageContract(agent.id, currentSku);
          if (!postContract.satisfied && typeof serverStartAgentFn === 'function') {
            stageRes.success = false;
            stageRes.error = `Etapa incompleta: ${postContract.detail}`;
          }
        }

        // Se o Sherlock (agent4) barrou o SKU, extrai os motivos exatos gravados em sherlock_audit.errors
        if (!stageRes.success && agent.id === 'agent4') {
          try {
            const pJson = JSON.parse(fs.readFileSync(resolveProductJsonPath(currentSku), 'utf8'));
            if (Array.isArray(pJson?.sherlock_audit?.errors) && pJson.sherlock_audit.errors.length > 0) {
              stageRes.error = pJson.sherlock_audit.errors.join(' | ');
            }
          } catch (_) {}
        }

        // 4.1 PROMOÇÃO AUTOMÁTICA DO LEONARDO DA VINCI: Garante cópia em ai_model/approved/ e segue sem pausar para aprovação.
        if (stageRes.success && agent.id === 'agent6') {
          const leoCheck = inspectLeonardoSkuStatus(currentSku);
          if (
            leoCheck.hasAiImage &&
            leoCheck.dirPath &&
            leoCheck.aiImageFile &&
            leoCheck.aiImageStatus !== 'rejeitada' &&
            leoCheck.aiImageStatus !== 'falha'
          ) {
            try {
              const aiDir = path.join(leoCheck.dirPath, 'ai_model');
              const srcAi = path.join(aiDir, leoCheck.aiImageFile);
              const approvedDir = path.join(aiDir, 'approved');
              const dstAi = path.join(approvedDir, leoCheck.aiImageFile);
              if (fs.existsSync(srcAi)) {
                if (!fs.existsSync(approvedDir)) fs.mkdirSync(approvedDir, { recursive: true });
                if (!fs.existsSync(dstAi)) {
                  fs.copyFileSync(srcAi, dstAi);
                }
              }
            } catch (promoErr) {
              console.warn(`[PipelineRunner] Aviso ao auto-promover foto do Leonardo para ${currentSku}:`, promoErr.message);
            }
          }
        }

        finishedIso = new Date().toISOString();
        durationMs = Math.max(0, Date.now() - stageStartMs);

        if (isPipelineCancelled) {
          skuState.status = 'interrupted';
          skuState.finishedAt = finishedIso;
          skuState.stages[agent.id].state = 'interrupted';
          skuState.stages[agent.id].finishedAt = finishedIso;
          skuState.stages[agent.id].durationMs = durationMs;
          skuState.stages[agent.id].lastActivityAt = finishedIso;
          skuState.stages[agent.id].activityText = 'Interrompido pelo operador';

          chatRepo.updateMessage(stageMsgId, {
            content: `⏹️ **${agent.name}:** Atividade interrompida pelo operador para o SKU \`${currentSku}\`.`,
            status: 'respondida',
            metadata: {
              runId,
              sku: currentSku,
              stage: stageIdx,
              senderId: agent.id,
              isStageMessage: true,
              stageMsgId,
              stageState: 'interrupted',
              startedAt: stageStartIso,
              finishedAt: finishedIso,
              durationMs
            }
          });
          chatRepo.updatePipelineRun(runId, { status: 'cancelled', stage_results: runRef.stage_results });
          break;
        }

        if (stageRes.success) {
          const realData = await extractRealArtifactData(agent.id, currentSku, stageRes);
          const successMsg = getAgentSuccessMessage(agent.id, currentSku, realData, nextAgent);

          skuState.stages[agent.id].state = 'completed';
          skuState.stages[agent.id].finishedAt = finishedIso;
          skuState.stages[agent.id].durationMs = durationMs;
          skuState.stages[agent.id].lastActivityAt = finishedIso;
          skuState.stages[agent.id].activityText =
            agent.id === 'agent6' && realData.summary
              ? realData.summary
              : 'Concluído com sucesso';

          chatRepo.updateMessage(stageMsgId, {
            content: successMsg,
            status: 'respondida',
            metadata: {
              runId,
              sku: currentSku,
              stage: stageIdx,
              senderId: agent.id,
              isStageMessage: true,
              stageState: 'completed',
              startedAt: stageStartIso,
              finishedAt: finishedIso,
              durationMs,
              ...(agent.id === 'agent0' && realData.extraHtml
                ? { extraHtml: realData.extraHtml, files: realData.files || [] }
                : {})
            }
          });

          skuState.stagesCompleted.push({
            stage: stageIdx,
            agentId: agent.id,
            status: 'completed',
            startedAt: stageStartIso,
            finishedAt: finishedIso,
            durationMs,
            detail: (agent.id === 'agent6' && realData.summary) ? realData.summary : (stageRes.detail || 'Etapa concluída com sucesso')
          });
          eventBus.emitEvent({
            agentId: agent.id,
            type: 'stage_completed',
            priority: 'NORMAL',
            sku: currentSku,
            messageId: stageMsgId,
            title: agent.name,
            text: `${agent.name.split('•')[0].trim()}: Etapa concluída para SKU ${currentSku}`
          });
          chatRepo.updatePipelineRun(runId, { stage_results: runRef.stage_results });
        } else if (agent.id === 'agent6') {
          const errorReason = stageRes.error || 'Falha no tratamento de estúdio';
          const evidence = stageRes.evidence || null;

          skuState.stages[agent.id].state = 'failed';
          skuState.stages[agent.id].finishedAt = finishedIso;
          skuState.stages[agent.id].durationMs = durationMs;
          skuState.stages[agent.id].lastActivityAt = finishedIso;
          skuState.stages[agent.id].activityText = `Erro no Estúdio — seguindo com fotos originais`;
          skuState.stages[agent.id].errorReason = errorReason;

          chatRepo.updateMessage(stageMsgId, {
            content: getAgentFailureMessage(agent.id, currentSku, errorReason, evidence),
            status: 'erro',
            metadata: {
              runId,
              sku: currentSku,
              stage: stageIdx,
              senderId: agent.id,
              isStageMessage: true,
              stageMsgId,
              stageState: 'failed',
              errorReason,
              startedAt: stageStartIso,
              finishedAt: finishedIso,
              durationMs
            }
          });

          chatRepo.updatePipelineRun(runId, { stage_results: runRef.stage_results });
          continue;
        } else {
          skuFailed = true;
          skuState.status = 'failed';
          skuState.finishedAt = finishedIso;
          const errorReason = stageRes.error || 'Erro na execução da etapa';
          const evidence = stageRes.evidence || null;

          skuState.stages[agent.id].state = 'failed';
          skuState.stages[agent.id].finishedAt = finishedIso;
          skuState.stages[agent.id].durationMs = durationMs;
          skuState.stages[agent.id].lastActivityAt = finishedIso;
          skuState.stages[agent.id].activityText = errorReason;
          skuState.stages[agent.id].errorReason = errorReason;

          for (let rem = stageIdx + 1; rem < orderedAgents.length; rem++) {
            const remAg = orderedAgents[rem];
            skuState.stages[remAg.id].state = 'skipped';
            skuState.stages[remAg.id].activityText = `Pulado por falha em ${agent.name.split('•')[0].trim()}`;
          }

          const diag = emitImmediatePipelineStopNotice({
            runId,
            agent,
            sku: currentSku,
            stageIdx,
            errorReason,
            evidence,
            stageMsgId,
            stageStartIso,
            finishedIso,
            durationMs
          });

          skuState.error = {
            stage: stageIdx,
            agentId: agent.id,
            agentName: agent.name,
            reason: diag.cleanReason || errorReason,
            directSentence: diag.directSentence,
            evidence,
            stageMsgId,
            suggestedAction: diag.howToFix
          };
          chatRepo.updatePipelineRun(runId, { stage_results: runRef.stage_results });
          break;
        }
      } catch (err) {
        releaseBrowserMutex(agent.id);
        const finishedIso = new Date().toISOString();
        const durationMs = Math.max(0, Date.now() - stageStartMs);

        if (isPipelineCancelled || err?.isOperatorCancelled || /interrompid[oa] pelo operador/i.test(err?.message || '')) {
          skuState.status = 'interrupted';
          skuState.finishedAt = finishedIso;
          skuState.stages[agent.id].state = 'interrupted';
          skuState.stages[agent.id].finishedAt = finishedIso;
          skuState.stages[agent.id].durationMs = durationMs;
          skuState.stages[agent.id].lastActivityAt = finishedIso;
          skuState.stages[agent.id].activityText = 'Interrompido pelo operador';

          chatRepo.updateMessage(stageMsgId, {
            content: `⏹️ **${agent.name}:** Atividade interrompida pelo operador para o SKU \`${currentSku}\`.`,
            status: 'respondida',
            metadata: {
              runId,
              sku: currentSku,
              stage: stageIdx,
              senderId: agent.id,
              isStageMessage: true,
              stageMsgId,
              stageState: 'interrupted',
              startedAt: stageStartIso,
              finishedAt: finishedIso,
              durationMs
            }
          });
          chatRepo.updatePipelineRun(runId, { status: 'cancelled', stage_results: runRef.stage_results });
          break;
        }

        if (agent.id === 'agent6') {
          skuState.stages[agent.id].state = 'failed';
          skuState.stages[agent.id].finishedAt = finishedIso;
          skuState.stages[agent.id].durationMs = durationMs;
          skuState.stages[agent.id].lastActivityAt = finishedIso;
          skuState.stages[agent.id].activityText = `Erro (${err.message}) — seguindo com fotos originais`;
          skuState.stages[agent.id].errorReason = err.message;

          chatRepo.updateMessage(stageMsgId, {
            content: getAgentFailureMessage(agent.id, currentSku, err.message, null),
            status: 'erro',
            metadata: {
              runId,
              sku: currentSku,
              stage: stageIdx,
              senderId: agent.id,
              isStageMessage: true,
              stageMsgId,
              stageState: 'failed',
              errorReason: err.message,
              startedAt: stageStartIso,
              finishedAt: finishedIso,
              durationMs
            }
          });
          chatRepo.updatePipelineRun(runId, { stage_results: runRef.stage_results });
          continue;
        }

        skuFailed = true;
        skuState.status = 'failed';
        skuState.finishedAt = finishedIso;

        skuState.stages[agent.id].state = 'failed';
        skuState.stages[agent.id].finishedAt = finishedIso;
        skuState.stages[agent.id].durationMs = durationMs;
        skuState.stages[agent.id].lastActivityAt = finishedIso;
        skuState.stages[agent.id].activityText = err.message;
        skuState.stages[agent.id].errorReason = err.message;

        for (let rem = stageIdx + 1; rem < orderedAgents.length; rem++) {
          const remAg = orderedAgents[rem];
          skuState.stages[remAg.id].state = 'skipped';
          skuState.stages[remAg.id].activityText = `Pulado por falha em ${agent.name.split('•')[0].trim()}`;
        }

        const catchDiag = emitImmediatePipelineStopNotice({
          runId,
          agent,
          sku: currentSku,
          stageIdx,
          errorReason: err.message,
          evidence: err?.screenshot || null,
          stageMsgId,
          stageStartIso,
          finishedIso,
          durationMs
        });
        skuState.error = {
          stage: stageIdx,
          agentId: agent.id,
          agentName: agent.name,
          reason: catchDiag.cleanReason || err.message,
          directSentence: catchDiag.directSentence,
          evidence: err?.screenshot || null,
          stageMsgId,
          suggestedAction: catchDiag.howToFix
        };
        chatRepo.updatePipelineRun(runId, { stage_results: runRef.stage_results });
        break;
      }
    }

    if (isPipelineCancelled) {
      if (skuState.status !== 'completed') {
        skuState.status = 'interrupted';
        skuState.finishedAt = new Date().toISOString();
      }
      chatRepo.updatePipelineRun(runId, { status: 'cancelled', stage_results: runRef.stage_results });
      break;
    }

    if (!deferredToWave2) {
      if (!skuFailed) {
        skuState.status = 'completed';
        skuState.finishedAt = new Date().toISOString();
        runRef.stage_results.summary.completed++;
        eventBus.emitEvent({
          agentId: 'group_room',
          type: 'sku_completed',
          priority: 'NORMAL',
          sku: currentSku,
          text: `SKU ${currentSku} concluído com sucesso na esteira`
        });
      } else {
        runRef.stage_results.summary.failed++;
      }
      chatRepo.updatePipelineRun(runId, { stage_results: runRef.stage_results });
    }
  }

  // Se houver aprovações pendentes na Onda 2 após concluir a preparação da Onda 1, atualiza o card de progresso e aguarda
  if (!isPipelineCancelled && wave2ApprovalPromises.length > 0) {
    if (pendingPublishApprovals.size > 0 && agent3Obj) {
      const firstPending = pendingPublishApprovals.values().next().value;
      upsertBatchFastApproveCard(runId);
      updateProgressCard(progressMsgId, {
        curSku: runRef.skus.length,
        totalSkus: runRef.skus.length,
        curStage: orderedAgents.length,
        totalStages: orderedAgents.length,
        skuName: pendingPublishApprovals.size > 1
          ? `${pendingPublishApprovals.size} SKUs aguardando aprovação`
          : (firstPending?.sku || runRef.skus[0]),
        agent: agent3Obj,
        nextAgent: null,
        stateId: 'waiting_user',
        completedUnits: countCompletedStageUnits(runRef, orderedAgents),
        totalUnits,
        activityText: `Onda 1 concluída! Aguardando sua aprovação de ${pendingPublishApprovals.size} SKU(s) para abrir o Magis5`,
        startedAt: firstPending?.since || new Date().toISOString()
      });
    }
    await Promise.all(wave2ApprovalPromises);
  }

  if (wave2Timer) {
    clearTimeout(wave2Timer);
    wave2Timer = null;
  }
  if (!isPipelineCancelled && (readyPublishQueue.length > 0 || wave2DrainPromise)) {
    await drainWave2PublishQueue();
  }

  // Finalização da esteira
  if (isPipelineCancelled) {
    runRef.status = 'cancelled';
    runRef.stage_results.finishedAt = new Date().toISOString();
    runRef.stage_results.waitingUser = null;
    chatRepo.updatePipelineRun(runId, {
      status: 'cancelled',
      stage_results: runRef.stage_results
    });
    updateProgressCardCancelled(progressMsgId, runRef.stage_results.summary);
    activePipelineRun = null;
    return;
  }

  runRef.status = 'completed';
  runRef.stage_results.finishedAt = new Date().toISOString();
  runRef.stage_results.waitingUser = null;
  chatRepo.updatePipelineRun(runId, {
    status: runRef.status,
    stage_results: runRef.stage_results
  });

  // Atualiza card de progresso final
  updateProgressCardFinal(progressMsgId, runRef.stage_results.summary);

  // Reconstrói relatorio.html e relatorio_esteira.html UMA única vez ao final do lote!
  if (typeof serverStartAgentFn === 'function') {
    triggerEndOfBatchReports();
  }

  eventBus.emitEvent({
    agentId: 'group_room',
    type: 'batch_completed',
    priority: 'NORMAL',
    text: `Lote de ${runRef?.skus?.length || 0} SKU(s) concluído (${runRef.stage_results.summary.completed} sucesso, ${runRef.stage_results.summary.failed} falha)`
  });

  // Emite relatório final detalhado na Sala dos Agentes
  emitPipelineFinalReport(runId, runRef);
  activePipelineRun = null;
}

/**
 * Executa lote de múltiplos SKUs aprovados no Wall-E em 1 única sessão Chromium (`--skus SKU1,SKU2,...`)
 */
async function runWallEBatchStage(skus, serverStartAgentFn) {
  if (typeof serverStartAgentFn === 'function') {
    const magisSession = inspectMagis5Session();
    if (!magisSession.valid) {
      return {
        success: false,
        error: `[MAGIS5_SESSION_EXPIRED] ${magisSession.reason}`,
        skuResults: null
      };
    }
    try {
      const res = await serverStartAgentFn('agent3', {
        skus,
        publish: true,
        dryRun: false
      });
      return {
        success: true,
        skuResults: res?.skuResults || null,
        result: res
      };
    } catch (e) {
      return {
        success: false,
        error: e.message,
        skuResults: e?.skuResults || null
      };
    }
  }
  await sleep(300);
  return { success: true, skuResults: null };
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
      if (agentId === 'agent3') {
        const magisSession = inspectMagis5Session();
        if (!magisSession.valid) {
          return {
            success: false,
            error: `[MAGIS5_SESSION_EXPIRED] ${magisSession.reason}`,
            evidence: null
          };
        }
      }
      const options = { sku };
      if (agentId === 'agent3') {
        // Após checkpoint de aprovação, executa o salvamento real do rascunho na Magis5
        options.publish = true;
        options.dryRun = false;
      }
      if (agentId === 'agent2') {
        options.force = true;
        options.skipReport = true;
      }

      const res = await serverStartAgentFn(agentId, options);
      if (isPipelineCancelled) {
        return { success: false, cancelled: true, error: 'Interrompido pelo operador' };
      }
      return { success: true, detail: `Execução do ${agentId} finalizada com sucesso`, result: res };
    } catch (e) {
      if (e?.isOperatorCancelled || isPipelineCancelled || /interrompid[oa] pelo operador/i.test(e?.message || '')) {
        return { success: false, cancelled: true, error: 'Interrompido pelo operador' };
      }
      return { success: false, error: e.message, evidence: e?.screenshot || null };
    }
  }

  // Fallback de simulação segura para testes unitários ou standalone
  await sleep(200);
  return { success: true, detail: `Etapa ${agentId} processada com sucesso para ${sku}` };
}

/**
 * Solicita aprovação interativa para publicação (Edição Inline de Título/Preço + Seletor de Fotos)
 */
function requestPublishApproval(runId, sku, agent = null, stageMsgId = null) {
  return new Promise((resolve) => {
    const safeSku = String(sku || '').trim().toUpperCase();
    const approvalId = 'approval_publish_' + safeSku + '_' + Date.now();
    const waitSinceIso = new Date().toISOString();

    // Puxa dados do produto gerado pelo Mago e auditado pelo Sherlock
    const jsonPath = resolveProductJsonPath(safeSku);
    let enrichedData = {};
    if (fs.existsSync(jsonPath)) {
      try {
        enrichedData = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
      } catch (_) {}
    }

    const audit = enrichedData.sherlock_audit || {};
    const title = enrichedData.titulo_shopee || enrichedData.titulo || `Anúncio BRK — ${safeSku}`;
    const regularPrice = Number(
      enrichedData.preco?.preco_sem_promocao ??
      enrichedData.preco?.preco_atual ??
      enrichedData.preco ??
      audit.regularPrice ??
      0
    );
    const codSankhya = enrichedData.cod_sankhya || 'Não vinculado';
    const brand = enrichedData.marca || 'BRK';
    const model = enrichedData.modelo || 'Técnico';
    const category = enrichedData.categoria_sugerida || enrichedData.categoria || 'Não informada';
    const previewPhotos = listSkuPreviewPhotos(safeSku, enrichedData);
    const photosCount = previewPhotos.length || countPhotos(safeSku);
    const variations = enrichedData.variacoes?.length || enrichedData.grade?.length || 1;
    const peso = enrichedData.medidas?.peso_kg ?? enrichedData.medidas?.peso ?? 0.25;
    const largura = enrichedData.medidas?.largura_cm ?? enrichedData.medidas?.largura ?? 20;
    const altura = enrichedData.medidas?.altura_cm ?? enrichedData.medidas?.altura ?? 5;
    const comprimento = enrichedData.medidas?.comprimento_cm ?? enrichedData.medidas?.comprimento ?? 25;

    // Detecção de Fallback / Alertas especiais
    const isTitleFallback = !title || title.startsWith('Anúncio BRK —') || title.length < 20;
    const isCategoryFallback = !category || category === 'Não informada' || category.trim().length === 0;
    const isPriceMissing = !Number.isFinite(regularPrice) || regularPrice <= 0;
    const isFallback = isTitleFallback || isCategoryFallback || isPriceMissing || Boolean(audit.alreadyInMagis5);

    pendingPublishApprovals.set(safeSku, {
      sku: safeSku,
      resolve,
      approvalId,
      stageMsgId,
      runId,
      isFallback,
      since: waitSinceIso
    });

    if (activePipelineRun && activePipelineRun.run_id === runId) {
      activePipelineRun.stage_results.waitingUser = {
        sku: safeSku,
        agentId: 'agent3',
        agentName: agent?.name || 'Wall-E • RPA Magis5',
        approvalId,
        messageId: approvalId,
        stageMsgId,
        since: waitSinceIso,
        reason: 'Esperando você aprovar a publicação'
      };
      if (activePipelineRun.stage_results.skuProgress?.[sku]?.stages?.agent3) {
        activePipelineRun.stage_results.skuProgress[sku].stages.agent3.approvalMessageId = approvalId;
      }
      chatRepo.updatePipelineRun(runId, { stage_results: activePipelineRun.stage_results });
    }

    eventBus.emitEvent({
      agentId: 'agent3',
      type: 'approval_pending',
      priority: 'URGENT',
      sku: safeSku,
      messageId: approvalId,
      title: 'Wall-E • RPA Magis5',
      text: `Wall-E: pronto para salvar rascunho de ${safeSku}, confira título, preço e fotos`
    });

    const fallbackWarningHtml = (isTitleFallback || isCategoryFallback || isPriceMissing) ? `
      <div style="background: rgba(245, 158, 11, 0.15); border: 1.5px solid #F59E0B; border-radius: 8px; padding: 9px 11px; margin-bottom: 10px; display: flex; align-items: flex-start; gap: 8px;">
        <span style="font-size: 1.05rem; line-height: 1;">⚠️</span>
        <div style="font-size: 0.79rem; color: #FCD34D; line-height: 1.4;">
          <strong>REVISÃO OBRIGATÓRIA NOS CAMPOS ABAIXO:</strong><br/>
          ${isTitleFallback ? '• O título gerado parece genérico — ajuste diretamente no campo editável.<br/>' : ''}
          ${isPriceMissing ? '• O preço oficial não foi encontrado — digite o valor em R$ abaixo.<br/>' : ''}
          ${isCategoryFallback ? '• A categoria Shopee não foi informada.<br/>' : ''}
        </div>
      </div>
    ` : '';

    const magisDupHtml = audit.alreadyInMagis5 ? `
      <div style="background: rgba(239, 68, 68, 0.16); border: 1.5px solid rgba(239, 68, 68, 0.55); border-radius: 8px; padding: 9px 11px; margin-bottom: 10px; font-size: 0.79rem; color: #FECACA; line-height: 1.4;">
        🚨 <strong>DUPLICIDADE DETECTADA NO MAGIS5:</strong> O SKU <code>${escapeHtml(safeSku)}</code> já aparece no canal <strong>${escapeHtml(audit.magisChannel || 'Shopee')}</strong>. Confirme apenas se desejar atualizar/recriar rascunho.
      </div>
    ` : '';

    const photoReviewHtml = audit.photoReviewNeeded ? `
      <div style="background: rgba(56, 189, 248, 0.13); border: 1px solid rgba(56, 189, 248, 0.45); border-radius: 8px; padding: 8px 11px; margin-bottom: 10px; font-size: 0.78rem; color: #BAE6FD; line-height: 1.4;">
        📸 <strong>Curadoria de Fotos Recomendada:</strong> ${escapeHtml(audit.photoReviewReason || 'Verifique as miniaturas abaixo e desmarque fotos ambientadas ou tabelas indesejadas.')}
      </div>
    ` : '';

    const sherlockFixesHtml = Array.isArray(audit.autoFixes) && audit.autoFixes.length > 0 ? `
      <div style="background: rgba(16, 185, 129, 0.11); border: 1px solid rgba(16, 185, 129, 0.32); border-radius: 8px; padding: 7px 10px; margin-bottom: 10px; font-size: 0.75rem; color: #A7F3D0; line-height: 1.35;">
        🔍 <strong>Auto-ajustes do Sherlock (${audit.autoFixes.length}):</strong> ${audit.autoFixes.map(escapeHtml).join(' &bull; ')}
      </div>
    ` : '';

    const photoGridHtml = previewPhotos.length > 0 ? `
      <div style="margin-bottom: 12px;">
        <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 6px; font-size: 0.75rem; color: #94A3B8;">
          <span><strong>Fotos para o Magis5 (${previewPhotos.length}):</strong> clique para marcar/desmarcar</span>
          <span style="color: #64748B;">1ª marcada = Capa</span>
        </div>
        <div style="display: flex; gap: 8px; flex-wrap: wrap;">
          ${previewPhotos.map((p, idx) => `
            <label style="position: relative; width: 76px; background: rgba(0,0,0,0.35); border: 1.5px solid ${p.suspectedBannerOrTable ? 'rgba(245, 158, 11, 0.7)' : (audit.photoReviewNeeded ? 'rgba(56, 189, 248, 0.5)' : 'rgba(148, 163, 184, 0.3)')}; border-radius: 8px; padding: 4px; cursor: pointer; display: flex; flex-direction: column; align-items: center; gap: 3px; user-select: none;">
              <div style="width: 100%; display: flex; justify-content: space-between; align-items: center; font-size: 0.64rem; color: #CBD5E1; font-weight: 700;">
                <input type="checkbox" class="pub-photo-cb" data-sku="${escapeHtml(safeSku)}" value="${escapeHtml(p.fileName)}" ${p.excluded ? '' : 'checked'} style="accent-color: #10B981; cursor: pointer; margin: 0;" />
                <span>#${idx + 1}</span>
                <a href="${escapeHtml(p.url)}" target="_blank" onclick="event.stopPropagation()" title="Abrir foto original em nova aba" style="color: #38BDF8; text-decoration: none;">🔍</a>
              </div>
              <img src="${escapeHtml(p.url)}" alt="${escapeHtml(p.fileName)}" style="width: 66px; height: 66px; object-fit: contain; border-radius: 5px; background: #fff;" />
              ${p.suspectedBannerOrTable ? '<span title="Possível tabela/banner detectado automaticamente — marque acima se quiser incluir" style="font-size: 0.56rem; font-weight: 800; color: #92400E; background: #FEF3C7; padding: 1px 4px; border-radius: 4px; line-height: 1.2;">Tabela/Banner?</span>' : ''}
            </label>
          `).join('')}
        </div>
      </div>
    ` : '';

    const titleLen = title.length;
    const cardHtml = `
      <div class="chat-approval-card" id="card-${approvalId}" data-sku="${escapeHtml(safeSku)}" data-is-fallback="${isFallback}" style="border-left: 4px solid ${isFallback ? '#F59E0B' : '#10B981'}; background: rgba(15, 23, 42, 0.95); border: 1px solid ${isFallback ? 'rgba(245, 158, 11, 0.38)' : 'rgba(16, 185, 129, 0.35)'}; border-radius: 12px; padding: 14px; margin-top: 8px; box-shadow: 0 4px 14px rgba(0,0,0,0.35);">
        <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 8px; flex-wrap: wrap; gap: 6px;">
          <div style="font-size: 0.76rem; font-weight: 800; color: #FBBF24; letter-spacing: 0.04em; display: flex; align-items: center; gap: 6px;">
            <span>✋</span> AGUARDANDO VOCÊ &bull; WALL-E (RASCUNHO MAGIS5)
          </div>
          ${isFallback ? '<span style="font-size: 0.68rem; font-weight: 800; background: #F59E0B; color: #000; padding: 2px 8px; border-radius: 999px;">REVISÃO SOLICITADA</span>' : '<span style="font-size: 0.68rem; font-weight: 800; background: #10B981; color: #000; padding: 2px 8px; border-radius: 999px;">AUDITADO PELO SHERLOCK ✓</span>'}
        </div>

        ${magisDupHtml}
        ${fallbackWarningHtml}
        ${photoReviewHtml}
        ${sherlockFixesHtml}

        <div style="display: grid; grid-template-columns: 1fr 135px; gap: 8px; margin-bottom: 10px; align-items: end;">
          <div>
            <div style="display: flex; justify-content: space-between; font-size: 0.72rem; color: #94A3B8; margin-bottom: 3px;">
              <label for="pub-title-${escapeHtml(safeSku)}" style="font-weight: 700; color: #E2E8F0;">Título Shopee (editável):</label>
              <span id="pub-title-count-${escapeHtml(safeSku)}" style="font-weight: 800; color: ${titleLen > 100 ? '#EF4444' : '#34D399'};">${titleLen}/100</span>
            </div>
            <input
              id="pub-title-${escapeHtml(safeSku)}"
              type="text"
              maxlength="100"
              value="${escapeHtml(title)}"
              oninput="window.updatePubTitleCounter && window.updatePubTitleCounter('${escapeHtml(safeSku)}', this.value)"
              style="width: 100%; box-sizing: border-box; background: rgba(0,0,0,0.42); border: 1px solid rgba(148, 163, 184, 0.38); border-radius: 7px; padding: 7px 9px; color: #F8FAFC; font-size: 0.85rem; font-weight: 600;"
            />
          </div>
          <div>
            <div style="font-size: 0.72rem; font-weight: 700; color: #E2E8F0; margin-bottom: 3px;">
              <label for="pub-price-${escapeHtml(safeSku)}">Preço Regular (R$):</label>
            </div>
            <input
              id="pub-price-${escapeHtml(safeSku)}"
              type="number"
              step="0.01"
              min="1"
              placeholder="Ex: 199.90"
              value="${regularPrice > 0 ? Number(regularPrice).toFixed(2) : ''}"
              style="width: 100%; box-sizing: border-box; background: rgba(0,0,0,0.42); border: 1px solid rgba(148, 163, 184, 0.38); border-radius: 7px; padding: 7px 9px; color: #34D399; font-size: 0.86rem; font-weight: 800;"
            />
          </div>
        </div>

        ${photoGridHtml}

        <div style="font-size: 0.79rem; color: #CBD5E1; line-height: 1.45; margin-bottom: 12px; display: grid; grid-template-columns: 1fr 1fr; gap: 5px; background: rgba(0,0,0,0.25); padding: 9px 10px; border-radius: 8px;">
          <div><strong>SKU:</strong> <code style="color: #38BDF8;">${escapeHtml(safeSku)}</code></div>
          <div><strong>Cód. Sankhya:</strong> <code style="color: #A78BFA;">${escapeHtml(String(codSankhya))}</code></div>
          <div><strong>Marca/Modelo:</strong> ${escapeHtml(brand)} • ${escapeHtml(model)}</div>
          <div><strong>Variações / Fotos:</strong> ${variations} var. • ${photosCount} foto(s)</div>
          <div style="grid-column: span 2;"><strong>Categoria Shopee:</strong> ${escapeHtml(category)}</div>
          <div style="grid-column: span 2;"><strong>Embalagem & Peso:</strong> ${peso}kg | ${comprimento}x${largura}x${altura}cm</div>
        </div>

        <div style="display: flex; gap: 8px;">
          <button class="btn-action-primary" style="background: ${isFallback ? '#F59E0B' : '#10B981'}; border-color: ${isFallback ? '#D97706' : '#059669'}; color: ${isFallback ? '#000' : '#fff'}; font-weight: 700; padding: 8px 16px; font-size: 0.82rem; flex: 1; cursor: pointer;" onclick="approvePipelinePublish('${escapeHtml(safeSku)}', true, ${isFallback}, this)">
            ✓ ${isFallback ? 'Confirmar Ajustes & Salvar Rascunho' : 'Aprovar e Salvar Rascunho na Magis5'}
          </button>
          <button class="btn-action-secondary" style="background: rgba(239, 68, 68, 0.2); border-color: rgba(239, 68, 68, 0.4); color: #fca5a5; padding: 8px 14px; font-size: 0.82rem; cursor: pointer;" onclick="approvePipelinePublish('${escapeHtml(safeSku)}', false, false, this)">
            ✕ Pular SKU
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
      content: `🤖 **Wall-E reportando:** O SKU **${safeSku}** passou pelo pré-voo do Sherlock! Confira ou edite título, preço e fotos antes de salvar o rascunho na Magis5:`,
      metadata: {
        extraHtml: cardHtml,
        sku: safeSku,
        runId,
        isPipelineCheckpoint: true,
        senderId: 'agent3',
        stageState: 'waiting_user',
        startedAt: waitSinceIso,
        isFallback
      },
      status: 'enviada'
    });
  });
}

/**
 * Gera o HTML padronizado do cartão de aprovação de publicação após decisão do operador
 */
export function buildResolvedPublishApprovalCardHtml(sku, isApproved, title = '') {
  const safeSku = escapeHtml(String(sku || '').trim().toUpperCase());
  const safeTitle = title ? escapeHtml(String(title).trim()) : '';

  if (isApproved) {
    return `<div class="chat-approval-card" data-sku="${safeSku}" data-approval-status="approved" style="border-left: 4px solid #10B981; background: rgba(16, 185, 129, 0.12); border: 1px solid rgba(16, 185, 129, 0.45); border-radius: 10px; padding: 12px 14px; margin-top: 6px;">
         <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; margin-bottom: 6px;">
           <div style="font-size: 0.78rem; font-weight: 800; color: #10B981; letter-spacing: 0.03em;">✅ APROVADO &bull; WALL-E (RASCUNHO MAGIS5)</div>
           <span style="font-size: 0.7rem; font-weight: 800; background: #15803D; color: #FFFFFF; padding: 3px 10px; border-radius: 999px; letter-spacing: 0.04em;">✓ APROVADO</span>
         </div>
         <div style="font-size: 0.82rem; font-weight: 600; line-height: 1.45;">Rascunho de <code>${safeSku}</code> aprovado pelo operador${safeTitle ? ` — "${safeTitle}"` : ''}. Wall-E prosseguindo no Magis5...</div>
       </div>`;
  }

  return `<div class="chat-approval-card" data-sku="${safeSku}" data-approval-status="skipped" style="border-left: 4px solid #EF4444; background: rgba(239, 68, 68, 0.1); border: 1px solid rgba(239, 68, 68, 0.4); border-radius: 10px; padding: 12px 14px; margin-top: 6px;">
       <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; margin-bottom: 6px;">
         <div style="font-size: 0.78rem; font-weight: 800; color: #EF4444; letter-spacing: 0.03em;">✕ PULADO &bull; WALL-E (RASCUNHO MAGIS5)</div>
         <span style="font-size: 0.7rem; font-weight: 800; background: #B91C1C; color: #FFFFFF; padding: 3px 10px; border-radius: 999px; letter-spacing: 0.04em;">✕ PULADO</span>
       </div>
       <div style="font-size: 0.82rem; font-weight: 600; line-height: 1.45;">Publicação de <code>${safeSku}</code> pulada pelo operador.</div>
     </div>`;
}

/**
 * Responde a uma aprovação de checkpoint (persistindo edições inline de título, preço e fotos excluídas)
 */
export function resolvePublishApproval(sku, isApproved, overrides = {}) {
  const safeSku = String(sku || '').trim().toUpperCase();
  const pending = pendingPublishApprovals.get(safeSku) || pendingPublishApprovals.get(sku);
  if (!pending) return false;

  pendingPublishApprovals.delete(pending.sku || safeSku);
  eventBus.resolveEvent(pending.approvalId);

  let updatedProd = null;
  if (isApproved && overrides && typeof overrides === 'object') {
    updatedProd = applyPublishOverridesToProductJson(pending.sku || safeSku, overrides);
  }

  const resolvedTitle = updatedProd?.titulo_shopee || overrides?.customTitle || '';
  const resolvedSummaryHtml = buildResolvedPublishApprovalCardHtml(safeSku, Boolean(isApproved), resolvedTitle);
  const resolvedContent = isApproved
    ? `✅ **Aprovado:** Rascunho de \`${safeSku}\` aprovado pelo operador — Wall-E prosseguindo no Magis5.`
    : `✕ **Pulado:** Publicação de \`${safeSku}\` pulada pelo operador.`;

  try {
    chatRepo.updateApproval(pending.approvalId, {
      decision: isApproved ? 'aprovado' : 'rejeitado',
      metadata: {
        decidedSku: safeSku,
        approved: Boolean(isApproved),
        overridesApplied: Boolean(updatedProd)
      }
    });
    chatRepo.updateMessage(pending.approvalId, {
      content: resolvedContent,
      status: 'respondida',
      metadata: {
        sku: safeSku,
        runId: pending.runId,
        isPipelineCheckpoint: true,
        senderId: 'agent3',
        stageState: isApproved ? 'completed' : 'skipped',
        startedAt: pending.since,
        isFallback: Boolean(pending.isFallback),
        approved: Boolean(isApproved),
        extraHtml: resolvedSummaryHtml
      }
    });
  } catch (_) {}

  pending.resolve(Boolean(isApproved));
  return true;
}

/**
 * Aprova em 1 clique todos os SKUs validados (sem alerta impeditivo de fallback/duplicidade)
 * atualmente aguardando aprovação na Onda 2, disparando 1 única sessão Chromium do Wall-E!
 */
export function approveAllPendingPublishSkus(includeFallbacks = false) {
  const approvedSkus = [];
  const skippedFallbackSkus = [];
  const entries = Array.from(pendingPublishApprovals.values());

  for (const entry of entries) {
    if (entry.isFallback && !includeFallbacks) {
      skippedFallbackSkus.push(entry.sku);
      continue;
    }
    const ok = resolvePublishApproval(entry.sku, true, {});
    if (ok) approvedSkus.push(entry.sku);
  }

  if (approvedSkus.length > 0 && activePipelineRun?.run_id) {
    const batchMsgId = `pipeline_batch_approve_${activePipelineRun.run_id}`;
    const batchApprovedHtml = `<div class="chat-approval-card" data-approval-status="approved" style="border-left: 4px solid #10B981; background: rgba(16, 185, 129, 0.12); border: 1px solid rgba(16, 185, 129, 0.45); border-radius: 10px; padding: 12px 14px; margin-top: 6px;">
          <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; margin-bottom: 6px;">
            <div style="font-size: 0.78rem; font-weight: 800; color: #10B981; letter-spacing: 0.03em;">✅ APROVADO EM LOTE &bull; WALL-E (1 SESSÃO MAGIS5)</div>
            <span style="font-size: 0.7rem; font-weight: 800; background: #15803D; color: #FFFFFF; padding: 3px 10px; border-radius: 999px; letter-spacing: 0.04em;">✓ APROVADO</span>
          </div>
          <div style="font-size: 0.82rem; font-weight: 600; line-height: 1.45;">${approvedSkus.length} SKU(s) aprovados em lote (${approvedSkus.map(escapeHtml).join(', ')}) — Wall-E executando em sessão compartilhada!</div>
        </div>`;
    try {
      chatRepo.updateMessage(batchMsgId, {
        content: `✅ **Aprovado em Lote:** ${approvedSkus.length} SKU(s) aprovados e enviados juntos para 1 única sessão do Wall-E no Magis5!`,
        status: 'respondida',
        metadata: {
          runId: activePipelineRun.run_id,
          isBatchApproveCard: true,
          senderId: 'agent3',
          stageState: 'completed',
          approved: true,
          extraHtml: batchApprovedHtml
        }
      });
    } catch (_) {}
  }

  return { approvedSkus, skippedFallbackSkus };
}

/**
 * Solicita aprovação da foto criada pelo Leonardo Da Vinci (Checkpoint Etapa 2)
 */
export function requestLeonardoApproval(runId, sku, agent = null, stageMsgId = null) {
  return new Promise((resolve) => {
    const approvalId = 'approval_leonardo_' + sku + '_' + Date.now();
    const dmApprovalId = 'approval_leonardo_dm_' + sku + '_' + Date.now();
    const waitSinceIso = new Date().toISOString();
    const leoStatus = inspectLeonardoSkuStatus(sku);
    const fileName = leoStatus.aiImageFile || `${sku}_ai_01.png`;
    const createdImgUrl = leoStatus.aiImageUrl || leoStatus.studioPhotoUrl || '';
    const refImgUrl = leoStatus.sourcePhotoUrl || leoStatus.originalPhotoUrl || createdImgUrl;
    const isAi = Boolean(leoStatus.hasAiImage && leoStatus.aiImageUrl);

    pendingLeonardoApprovals.set(sku, {
      resolve,
      approvalId,
      dmApprovalId,
      runId,
      fileName,
      createdImgUrl,
      refImgUrl,
      since: waitSinceIso
    });

    if (activePipelineRun && activePipelineRun.run_id === runId) {
      activePipelineRun.stage_results.waitingUser = {
        sku,
        agentId: 'agent6',
        agentName: agent?.name || 'Leonardo Da Vinci • Estúdio & Realismo',
        approvalId,
        messageId: approvalId,
        stageMsgId,
        since: waitSinceIso,
        reason: 'Esperando você aprovar a foto criada pelo Leonardo Da Vinci'
      };
      if (activePipelineRun.stage_results.skuProgress?.[sku]?.stages?.agent6) {
        activePipelineRun.stage_results.skuProgress[sku].stages.agent6.approvalMessageId = approvalId;
      }
      chatRepo.updatePipelineRun(runId, { stage_results: activePipelineRun.stage_results });
    }

    eventBus.emitEvent({
      agentId: 'agent6',
      type: 'approval_pending',
      priority: 'URGENT',
      sku,
      messageId: approvalId,
      title: 'Leonardo Da Vinci • Estúdio & Realismo',
      text: `Leonardo Da Vinci: criou a foto do SKU ${sku} e aguarda sua aprovação para seguir o fluxo`
    });

    const buildCardHtml = (cardDomId) => `
      <div class="chat-approval-card" id="${cardDomId}" data-sku="${escapeHtml(sku)}" data-file="${escapeHtml(fileName)}" style="border-left: 4px solid #EC4899; background: rgba(15, 23, 42, 0.95); border: 1px solid rgba(236, 72, 153, 0.38); border-radius: 12px; padding: 14px; margin-top: 8px; box-shadow: 0 4px 14px rgba(0,0,0,0.35);">
        <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 10px; flex-wrap: wrap; gap: 6px;">
          <div style="font-size: 0.76rem; font-weight: 800; color: #F472B6; letter-spacing: 0.04em; display: flex; align-items: center; gap: 6px;">
            <span>✋</span> AGUARDANDO SUA APROVAÇÃO &bull; LEONARDO DA VINCI
          </div>
          <span class="leo-status-badge" style="font-size: 0.68rem; font-weight: 800; background: #F59E0B; color: #000; padding: 2px 8px; border-radius: 999px;">AGUARDANDO VOCÊ</span>
        </div>

        <div style="font-size: 0.85rem; color: #E2E8F0; margin-bottom: 10px; line-height: 1.45;">
          SKU <code style="color: #38BDF8; font-weight: 700;">${escapeHtml(sku)}</code>${leoStatus.descricao ? ` &bull; <strong>${escapeHtml(leoStatus.descricao)}</strong>` : ''}
          <div style="font-size: 0.76rem; color: #94A3B8; margin-top: 2px;">
            Compare a foto original do item com a ${isAi ? 'foto humanizada criada pelo Leonardo' : 'foto tratada em estúdio 1200x1200'} e aprove antes de seguir para o Mago:
          </div>
        </div>

        <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 10px; margin-bottom: 12px;">
          <div style="background: rgba(0,0,0,0.35); border: 1px solid rgba(148,163,184,0.25); border-radius: 10px; padding: 8px; text-align: center;">
            <div style="font-size: 0.68rem; font-weight: 800; color: #94A3B8; margin-bottom: 6px; letter-spacing: 0.04em;">1. FOTO ORIGINAL (SITE BRK)</div>
            <a href="${escapeHtml(refImgUrl)}" target="_blank" title="Clique para abrir em tamanho real" style="display: block;">
              <img src="${escapeHtml(refImgUrl)}" alt="Original ${escapeHtml(sku)}" style="width: 100%; height: 220px; object-fit: contain; border-radius: 8px; background: #0f172a;" />
            </a>
          </div>
          <div style="background: rgba(236, 72, 153, 0.08); border: 1.5px solid rgba(236, 72, 153, 0.45); border-radius: 10px; padding: 8px; text-align: center;">
            <div style="font-size: 0.68rem; font-weight: 800; color: #F472B6; margin-bottom: 6px; letter-spacing: 0.04em;">2. ${isAi ? 'FOTO CRIADA PELO LEONARDO (IA)' : 'FOTO TRATADA ESTÚDIO (1200x1200)'}</div>
            <a href="${escapeHtml(createdImgUrl)}" target="_blank" title="Clique para abrir a foto criada em tamanho real" style="display: block;">
              <img src="${escapeHtml(createdImgUrl)}" alt="Criada ${escapeHtml(sku)}" style="width: 100%; height: 220px; object-fit: contain; border-radius: 8px; background: #0f172a;" />
            </a>
          </div>
        </div>

        <div class="leo-approval-actions" style="display: flex; gap: 8px; flex-wrap: wrap;">
          <button class="btn-action-primary" style="background: #10B981; border-color: #059669; color: #fff; font-weight: 700; padding: 8px 16px; font-size: 0.82rem; flex: 1; cursor: pointer;" onclick="approvePipelineLeonardo('${escapeHtml(sku)}', '${escapeHtml(fileName)}', true, this)">
            ✓ Aprovar Foto e Seguir Fluxo
          </button>
          <button class="btn-action-secondary" style="background: rgba(239, 68, 68, 0.2); border-color: rgba(239, 68, 68, 0.45); color: #FCA5A5; font-weight: 700; padding: 8px 14px; font-size: 0.82rem; cursor: pointer;" onclick="approvePipelineLeonardo('${escapeHtml(sku)}', '${escapeHtml(fileName)}', false, this)">
            ✕ Rejeitar Foto (Usar só Originais)
          </button>
        </div>
      </div>
    `;

    const msgText = `🎨 **Leonardo Da Vinci:** Criei a foto ambientada do SKU \`${sku}\` (\`${fileName}\`) e tratei as fotos de estúdio em \`1200x1200\`. Aprove a foto abaixo para eu liberar o **Mago** e seguir a esteira:`;

    chatRepo.saveMessage({
      id: approvalId,
      agentId: PIPELINE_CONFIG.ROOM_ID,
      role: 'agent',
      senderId: 'agent6',
      type: 'approval',
      content: msgText,
      metadata: {
        extraHtml: buildCardHtml(`card-${approvalId}`),
        sku,
        file: fileName,
        runId,
        isPipelineCheckpoint: true,
        isLeonardoCheckpoint: true,
        senderId: 'agent6',
        stageState: 'waiting_user',
        startedAt: waitSinceIso
      },
      status: 'enviada'
    });

    // Também salva no chat 1:1 do Leonardo Da Vinci para que o operador veja em ambos os lugares
    try {
      chatRepo.saveMessage({
        id: dmApprovalId,
        agentId: 'agent6',
        role: 'agent',
        senderId: 'agent6',
        type: 'approval',
        content: msgText,
        metadata: {
          extraHtml: buildCardHtml(`card-${dmApprovalId}`),
          sku,
          file: fileName,
          runId,
          isPipelineCheckpoint: true,
          isLeonardoCheckpoint: true,
          senderId: 'agent6',
          stageState: 'waiting_user',
          startedAt: waitSinceIso
        },
        status: 'enviada'
      });
    } catch (_) {}
  });
}

/**
 * Responde à aprovação/rejeição da foto criada pelo Leonardo Da Vinci e atualiza o manifesto em disco
 */
export function resolveLeonardoApproval(sku, isApproved) {
  const safeSku = String(sku || '').trim().toUpperCase();
  if (!safeSku) return false;

  const leoStatus = inspectLeonardoSkuStatus(safeSku);
  const decision = isApproved ? 'aprovada' : 'rejeitada';

  // 1. Atualiza ai_manifest.json e pasta ai_model/approved/ no disco
  if (leoStatus.dirPath) {
    try {
      const aiDir = path.join(leoStatus.dirPath, 'ai_model');
      const aiManifestPath = path.join(aiDir, 'ai_manifest.json');
      if (fs.existsSync(aiManifestPath)) {
        const manifest = JSON.parse(fs.readFileSync(aiManifestPath, 'utf8'));
        const approvedDir = path.join(aiDir, 'approved');
        if (!fs.existsSync(approvedDir)) fs.mkdirSync(approvedDir, { recursive: true });

        if (Array.isArray(manifest.images)) {
          for (const img of manifest.images) {
            img.status = decision;
            img.reviewed_at = new Date().toISOString();
            const srcFile = path.join(aiDir, img.file);
            const dstFile = path.join(approvedDir, img.file);
            if (isApproved && fs.existsSync(srcFile)) {
              fs.copyFileSync(srcFile, dstFile);
              try {
                const prodJsonPath = resolveProductJsonPath(safeSku);
                if (fs.existsSync(prodJsonPath)) {
                  const prodData = JSON.parse(fs.readFileSync(prodJsonPath, 'utf8'));
                  if (Array.isArray(prodData.imagens) && !prodData.imagens.includes(dstFile)) {
                    prodData.imagens.unshift(dstFile);
                    fs.writeFileSync(prodJsonPath, JSON.stringify(prodData, null, 2), 'utf8');
                  }
                }
              } catch (_) {}
            } else if (!isApproved && fs.existsSync(dstFile)) {
              try { fs.unlinkSync(dstFile); } catch (_) {}
              try {
                const prodJsonPath = resolveProductJsonPath(safeSku);
                if (fs.existsSync(prodJsonPath)) {
                  const prodData = JSON.parse(fs.readFileSync(prodJsonPath, 'utf8'));
                  if (Array.isArray(prodData.imagens)) {
                    prodData.imagens = prodData.imagens.filter(p => !String(p).includes(img.file));
                    fs.writeFileSync(prodJsonPath, JSON.stringify(prodData, null, 2), 'utf8');
                  }
                }
              } catch (_) {}
            }
          }
        }
        fs.writeFileSync(aiManifestPath, JSON.stringify(manifest, null, 2), 'utf8');
      }
    } catch (e) {
      console.error('[PipelineRunner] Erro ao atualizar manifesto do Leonardo:', e.message);
    }
  }

  // 2. Se houver Promise pendente na esteira para este SKU, resolve e atualiza os cards no banco
  const pending = pendingLeonardoApprovals.get(safeSku);
  if (pending) {
    pendingLeonardoApprovals.delete(safeSku);
    eventBus.resolveEvent(pending.approvalId);

    const resolvedCardHtml = `
      <div class="chat-approval-card" style="border-left: 4px solid ${isApproved ? '#10B981' : '#EF4444'}; background: rgba(15, 23, 42, 0.92); border: 1px solid ${isApproved ? 'rgba(16, 185, 129, 0.4)' : 'rgba(239, 68, 68, 0.4)'}; border-radius: 12px; padding: 12px 14px; margin-top: 8px;">
        <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 8px; gap: 6px; flex-wrap: wrap;">
          <span style="font-size: 0.76rem; font-weight: 800; color: ${isApproved ? '#34D399' : '#FCA5A5'};">
            ${isApproved ? '✅ FOTO APROVADA PELO OPERADOR' : '❌ FOTO REJEITADA (USANDO SÓ ORIGINAIS)'} &bull; SKU ${escapeHtml(safeSku)}
          </span>
          <span style="font-size: 0.68rem; font-weight: 800; background: ${isApproved ? '#10B981' : '#EF4444'}; color: #000; padding: 2px 8px; border-radius: 999px;">
            ${isApproved ? 'APROVADA' : 'REJEITADA'}
          </span>
        </div>
        ${pending.createdImgUrl ? `
          <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 10px;">
            <div style="background: rgba(0,0,0,0.3); border-radius: 8px; padding: 6px; text-align: center;">
              <div style="font-size: 0.66rem; color: #94A3B8; margin-bottom: 4px;">PEÇA ORIGINAL</div>
              <a href="${escapeHtml(pending.refImgUrl)}" target="_blank"><img src="${escapeHtml(pending.refImgUrl)}" style="width: 100%; height: 150px; object-fit: contain; border-radius: 6px;" /></a>
            </div>
            <div style="background: rgba(0,0,0,0.3); border-radius: 8px; padding: 6px; text-align: center;">
              <div style="font-size: 0.66rem; color: #F472B6; margin-bottom: 4px;">FOTO LEONARDO (${escapeHtml(pending.fileName)})</div>
              <a href="${escapeHtml(pending.createdImgUrl)}" target="_blank"><img src="${escapeHtml(pending.createdImgUrl)}" style="width: 100%; height: 150px; object-fit: contain; border-radius: 6px;" /></a>
            </div>
          </div>
        ` : ''}
      </div>
    `;

    for (const msgId of [pending.approvalId, pending.dmApprovalId]) {
      if (!msgId) continue;
      try {
        chatRepo.updateApproval(msgId, {
          decision: isApproved ? 'aprovado' : 'rejeitado',
          metadata: { decidedSku: safeSku, approved: isApproved }
        });
        chatRepo.updateMessage(msgId, {
          content: isApproved
            ? `🎨 **Leonardo Da Vinci:** Foto \`${pending.fileName}\` do SKU \`${safeSku}\` **aprovada**! Liberando o Mago para seguir a esteira.`
            : `🎨 **Leonardo Da Vinci:** Foto \`${pending.fileName}\` do SKU \`${safeSku}\` **rejeitada**. Seguindo a esteira apenas com as fotos originais de estúdio.`,
          status: 'respondida',
          metadata: {
            sku: safeSku,
            file: pending.fileName,
            runId: pending.runId,
            isPipelineCheckpoint: true,
            isLeonardoCheckpoint: true,
            senderId: 'agent6',
            stageState: 'completed',
            approved: Boolean(isApproved),
            extraHtml: resolvedCardHtml
          }
        });
      } catch (_) {}
    }

    pending.resolve(Boolean(isApproved));
    return true;
  }

  return true;
}

/**
 * Atualiza o card de progresso in-place (sem spam)
 */
function updateProgressCard(msgId, opts) {
  const html = renderProgressBar(opts);
  chatRepo.updateMessage(msgId, { content: html, status: 'respondida' });
}

function updateProgressCardFinal(msgId, summary) {
  const failedCount = summary.failed || 0;
  const isAllOk = failedCount === 0;
  const voc = isAllOk ? PIPELINE_STATUS_VOCABULARY.completed : PIPELINE_STATUS_VOCABULARY.failed;
  const html = `
    <div class="pipeline-progress-card" style="background: rgba(15, 23, 42, 0.88); border: 1px solid ${voc.border}; border-left: 4px solid ${voc.color}; border-radius: 10px; padding: 12px 14px;">
      <div style="display: flex; justify-content: space-between; align-items: center; gap: 8px; margin-bottom: 8px; flex-wrap: wrap;">
        <div style="display: flex; align-items: center; gap: 8px;">
          <span class="pipeline-vocab-badge" style="display: inline-flex; align-items: center; gap: 5px; padding: 3px 9px; border-radius: 999px; font-size: 0.74rem; font-weight: 800; background: ${voc.bg}; color: ${voc.color}; border: 1px solid ${voc.border};">
            <span>${voc.icon}</span>
            <span>${isAllOk ? 'Concluído' : 'Finalizado com alertas'}</span>
          </span>
          <span style="font-weight: 700; color: #F8FAFC; font-size: 0.88rem;">Esteira Finalizada</span>
        </div>
        <span style="font-size: 0.78rem; color: #CBD5E1; font-weight: 600;">
          ${summary.completed} concluído(s)${failedCount > 0 ? ` • <span style="color:#FCA5A5;">${failedCount} falho(s)</span>` : ''} de ${summary.total} SKU(s)
        </span>
      </div>
      <div style="width: 100%; height: 6px; background: rgba(255,255,255,0.08); border-radius: 3px; overflow: hidden;">
        <div style="width: 100%; height: 100%; background: ${voc.color}; border-radius: 3px;"></div>
      </div>
    </div>
  `;
  chatRepo.updateMessage(msgId, { content: html, status: 'respondida' });
}

function updateProgressCardCancelled(msgId, summary = {}) {
  const voc = PIPELINE_STATUS_VOCABULARY.interrupted;
  const completedCount = summary.completed || 0;
  const totalCount = summary.total || 0;
  const html = `
    <div class="pipeline-progress-card" data-state="interrupted" style="background: rgba(15, 23, 42, 0.88); border: 1px solid ${voc.border}; border-left: 4px solid ${voc.color}; border-radius: 10px; padding: 12px 14px;">
      <div style="display: flex; justify-content: space-between; align-items: center; gap: 8px; margin-bottom: 8px; flex-wrap: wrap;">
        <div style="display: flex; align-items: center; gap: 8px;">
          <span class="pipeline-vocab-badge" style="display: inline-flex; align-items: center; gap: 5px; padding: 3px 9px; border-radius: 999px; font-size: 0.74rem; font-weight: 800; background: ${voc.bg}; color: ${voc.color}; border: 1px solid ${voc.border};">
            <span>${voc.icon}</span>
            <span>${voc.label}</span>
          </span>
          <span style="font-weight: 700; color: #F8FAFC; font-size: 0.88rem;">Atividade Encerrada</span>
        </div>
        <span style="font-size: 0.78rem; color: #CBD5E1; font-weight: 600;">
          ${completedCount} concluído(s) de ${totalCount} SKU(s) antes da interrupção
        </span>
      </div>
      <div style="width: 100%; height: 6px; background: rgba(255,255,255,0.08); border-radius: 3px; overflow: hidden;">
        <div style="width: 100%; height: 100%; background: ${voc.color}; border-radius: 3px;"></div>
      </div>
    </div>
  `;
  chatRepo.updateMessage(msgId, { content: html, status: 'respondida' });
}

/**
 * Renderiza o Card de Progresso reformado:
 * - Nome do agente atual + Estado explícito do vocabulário (Executando / Aguardando você / Pausado)
 * - "Próximo: [nome do agente]" e Etapa X/N
 * - Porcentagem avança APENAS com etapas concluídas
 * - Quando parar em "Aguardando você", mostra estado âmbar sem barra de execução em andamento
 * - Linguagem 100% simples e direta (sem "contrato", "payload" ou "run")
 */
function renderProgressBar(opts) {
  const {
    curSku = 1,
    totalSkus = 1,
    curStage = 1,
    totalStages = 5,
    skuName = '',
    agent = null,
    nextAgent = null,
    stateId = 'running',
    completedUnits = 0,
    totalUnits = 5,
    activityText = '',
    startedAt = null
  } = (typeof opts === 'object' && opts !== null) ? opts : {
    curSku: arguments[0],
    totalSkus: arguments[1],
    curStage: arguments[2],
    totalStages: arguments[3],
    skuName: arguments[4],
    agent: arguments[5]
  };

  const voc = PIPELINE_STATUS_VOCABULARY[stateId] || PIPELINE_STATUS_VOCABULARY.running;
  const pct = totalUnits > 0 ? Math.min(100, Math.round((completedUnits / totalUnits) * 100)) : 0;
  const isWaitingUser = stateId === 'waiting_user';
  const isPaused = stateId === 'paused';

  const agentLabel = agent ? `${agent.avatarIcon || '🤖'} ${agent.name}` : 'Agente';
  const nextLabel = nextAgent ? `${nextAgent.avatarIcon || ''} ${nextAgent.name.split('•')[0].trim()}` : 'Conclusão do SKU';
  const waitingLabel = agent?.id === 'agent6'
    ? 'Esperando você aprovar a foto criada pelo Leonardo no card abaixo'
    : 'Esperando você aprovar a publicação no card abaixo';
  const humanActivity = isWaitingUser
    ? waitingLabel
    : (isPaused ? 'Esteira pausada por você — envie "retomar" para continuar' : (activityText || DEFAULT_AGENT_ACTIVITIES[agent?.id] || 'Processando etapa atual'));

  const startClock = startedAt ? new Date(startedAt).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) : '';

  return `
    <div class="pipeline-progress-card" data-state="${escapeHtml(stateId)}" style="background: rgba(15, 23, 42, 0.9); border: 1px solid ${voc.border}; border-left: 4px solid ${voc.color}; border-radius: 10px; padding: 12px 14px;">
      <div style="display: flex; justify-content: space-between; align-items: center; gap: 8px; margin-bottom: 8px; flex-wrap: wrap;">
        <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
          <span class="pipeline-vocab-badge" style="display: inline-flex; align-items: center; gap: 5px; padding: 3px 9px; border-radius: 999px; font-size: 0.74rem; font-weight: 800; background: ${voc.bg}; color: ${voc.color}; border: 1px solid ${voc.border};">
            <span>${voc.icon}</span>
            <span>${escapeHtml(voc.label)}</span>
          </span>
          <span style="font-weight: 700; color: #F8FAFC; font-size: 0.88rem;">
            ${escapeHtml(agentLabel)}
          </span>
        </div>
        <div style="font-size: 0.76rem; color: #CBD5E1; font-weight: 600; display: flex; align-items: center; gap: 8px;">
          <span>SKU <code style="color: #38BDF8; font-weight: 700;">${escapeHtml(skuName)}</code> (${curSku} de ${totalSkus})</span>
          <span style="color: #64748B;">&bull;</span>
          <span>Etapa ${curStage}/${totalStages}</span>
        </div>
      </div>

      ${isWaitingUser ? `
        <div style="background: rgba(245, 158, 11, 0.14); border: 1px dashed rgba(245, 158, 11, 0.55); border-radius: 7px; padding: 7px 10px; margin-bottom: 8px; font-size: 0.8rem; color: #FDE68A; display: flex; align-items: center; justify-content: space-between; gap: 8px;">
          <span>✋ <strong>Ação necessária:</strong> ${escapeHtml(waitingLabel)}.</span>
          <span style="font-size: 0.72rem; color: #FBBF24; font-weight: 700;">${pct}% concluído</span>
        </div>
      ` : `
        <div style="width: 100%; height: 6px; background: rgba(255,255,255,0.08); border-radius: 3px; overflow: hidden; margin-bottom: 8px;" title="${pct}% das etapas concluídas">
          <div style="width: ${pct}%; height: 100%; background: ${isPaused ? '#EAB308' : 'linear-gradient(90deg, #38BDF8, #10B981)'}; border-radius: 3px; transition: width 0.3s ease;"></div>
        </div>
      `}

      <div style="font-size: 0.76rem; color: #94A3B8; display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 6px;">
        <span style="color: ${isWaitingUser ? '#FCD34D' : '#CBD5E1'};">
          ${escapeHtml(humanActivity)}${startClock ? ` <span style="color:#64748B;">(início ${startClock})</span>` : ''}
        </span>
        <span>
          Próximo: <strong style="color: #E2E8F0;">${escapeHtml(nextLabel)}</strong> &bull; Concluído: <strong>${pct}%</strong>
        </span>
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
      const diag = explainPipelineFailure(err.agentId || 'system', sku, err.reason || 'Erro não detalhado');
      report += `--- \n` +
        `📦 **SKU \`${sku}\`** • ${err.directSentence || diag.directSentence}\n` +
        (err.evidence ? `• **Evidência:** \`${err.evidence}\`\n` : '') +
        `• **Como resolver:** ${err.suggestedAction || diag.howToFix}\n\n`;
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
  const agent1UploadButtons = failedSkus
    .filter(([_, st]) => st?.error?.agentId === 'agent1')
    .map(([sku]) => `
      <button class="agent1-upload-open-btn" style="background: #0284C7; border: 1px solid #0369A1; border-radius: 7px; color: #fff; font-weight: 700; padding: 6px 12px; font-size: 0.8rem; cursor: pointer;" onclick="openAgent1ManualPhotoUpload('${escapeHtml(sku)}', '${escapeHtml(runId)}', this)">
        📤 Enviar fotos (${escapeHtml(sku)})
      </button>
    `)
    .join('');

  const agent1UploadSlots = failedSkus
    .filter(([_, st]) => st?.error?.agentId === 'agent1')
    .map(([sku]) => `<div id="agent1-upload-slot-${escapeHtml(sku)}-${escapeHtml(runId)}" class="agent1-upload-slot" data-sku="${escapeHtml(sku)}"></div>`)
    .join('');

  const actionCard = `
    <div style="display: flex; gap: 8px; flex-wrap: wrap; margin-top: 10px;">
      ${agent1UploadButtons}
      ${summary.failed > 0 ? `
        <button class="btn-action-primary" style="background: #F59E0B; border-color: #D97706; padding: 6px 14px; font-size: 0.82rem;" onclick="triggerPipelineRetryFailed('${escapeHtml(runId)}')">
          🔄 Retomar Apenas SKUs Falhos
        </button>
      ` : ''}
      <button class="btn-action-secondary" style="background: rgba(255,255,255,0.08); border-color: rgba(255,255,255,0.15); padding: 6px 14px; font-size: 0.82rem;" onclick="window.open('/relatorio.html', '_blank')">
        📊 Abrir Relatório Geral
      </button>
    </div>
    ${agent1UploadSlots}
  `;

  postRoomMessage(report, 'agent4', 'text', { extraHtml: actionCard, runId });
}

function getSuggestedAction(agentId, errorMsg = '', sku = 'SKU') {
  return explainPipelineFailure(agentId, sku, errorMsg).howToFix;
}

/**
 * Retoma apenas os SKUs que falharam no lote mais recente (ou no runId explicitamente informado),
 * nunca resgatando lotes órfãos antigos de dias anteriores.
 */
export async function retryFailedSkus(serverStartAgentFn, targetRunId = null) {
  let targetRun = null;

  if (targetRunId) {
    targetRun = chatRepo.getPipelineRun(targetRunId);
  } else if (activePipelineRun?.run_id) {
    targetRun = chatRepo.getPipelineRun(activePipelineRun.run_id);
  } else {
    const recentRuns = typeof chatRepo.getRecentPipelineRuns === 'function'
      ? chatRepo.getRecentPipelineRuns(3)
      : [chatRepo.getLatestPipelineRun()].filter(Boolean);

    targetRun = recentRuns[0] || null;
    // Se o lote imediatamente anterior foi cancelado pelo operador sem SKUs marcados como 'failed',
    // olha 1 lote atrás para recuperar os SKUs que acabaram de falhar antes do cancelamento.
    if (targetRun && targetRun.status === 'cancelled') {
      const hasFailedInCancelled = Object.values(targetRun.stageResults?.skuProgress || {}).some(st => st?.status === 'failed');
      if (!hasFailedInCancelled && recentRuns[1]) {
        targetRun = recentRuns[1];
      }
    }
  }

  if (!targetRun || !targetRun.stageResults?.skuProgress) {
    return { success: false, error: 'Nenhuma esteira anterior com falhas encontrada' };
  }

  const failedSkus = Object.entries(targetRun.stageResults.skuProgress)
    .filter(([_, st]) => st.status === 'failed')
    .map(([sku]) => sku);

  if (failedSkus.length === 0) {
    postRoomMessage('✅ **Todos os SKUs da última esteira já foram concluídos com sucesso.**', 'system', 'status');
    return { success: true, count: 0 };
  }

  postRoomMessage(
    `🔄 **Retomando esteira para os ${failedSkus.length} SKU(s) que falharam no último lote (\`${failedSkus.join(', ')}\`)...**`,
    'system',
    'status'
  );
  return startPipelineRun(failedSkus, targetRun.options || {}, serverStartAgentFn);
}

/**
 * Retoma os SKUs pendentes/interrompidos de uma esteira encerrada inesperadamente (queda/restart)
 */
export async function resumeInterruptedRun(serverStartAgentFn) {
  const targetRun = chatRepo.getLatestIncompletePipelineRun() || chatRepo.getLatestPipelineRun();
  if (!targetRun || !Array.isArray(targetRun.skus) || targetRun.skus.length === 0) {
    return { success: false, error: 'Nenhuma esteira interrompida encontrada para retomada.' };
  }

  const skuProgress = targetRun.stageResults?.skuProgress || {};
  const remainingSkus = targetRun.skus.filter(sku => {
    const st = skuProgress[sku]?.status;
    return st !== 'completed';
  });

  if (remainingSkus.length === 0) {
    postRoomMessage('✅ **Todos os SKUs do último lote já estavam concluídos.**', 'esteira', 'status', { senderId: 'esteira' });
    return { success: true, count: 0 };
  }

  postRoomMessage(
    `🔄 **Recuperação de Sessão:** Retomando automaticamente os **${remainingSkus.length} SKU(s)** pendentes (\`${remainingSkus.join(', ')}\`)...`,
    'esteira',
    'status',
    { senderId: 'esteira' }
  );
  return startPipelineRun(remainingSkus, targetRun.options || {}, serverStartAgentFn);
}

/**
 * Reidrata no boot do servidor qualquer esteira que tenha ficado com status 'running' de processo encerrado,
 * limpando cards órfãos e oferecendo retomada em 1 clique na Sala dos Agentes.
 */
export function rehydrateInterruptedPipelineOnBoot() {
  if (activePipelineRun) return { recovered: false, reason: 'already_active' };

  let orphanRun = null;
  try {
    orphanRun = chatRepo.getLatestIncompletePipelineRun();
  } catch (_) {}

  // Invalida eventuais cards de aprovação órfãos da sessão anterior para evitar clique sem handler em memória
  try {
    const unresolved = chatRepo.getUnresolvedApprovalMessages(PIPELINE_CONFIG.ROOM_ID);
    for (const msg of unresolved) {
      const meta = msg.metadata || {};
      if (!meta.isPipelineCheckpoint && !meta.isBatchApproveCard) continue;
      chatRepo.updateMessage(msg.id, {
        status: 'respondida',
        metadata: {
          ...meta,
          stageState: 'interrupted',
          extraHtml: `<div class="chat-approval-card" style="border-left: 4px solid #F59E0B; background: rgba(15, 23, 42, 0.88); border: 1px solid rgba(245, 158, 11, 0.35); border-radius: 10px; padding: 10px 12px; margin-top: 6px; color: #FDE68A; font-size: 0.8rem;">⚠️ <strong>Sessão reiniciada:</strong> utilize o card de <em>Retomar Lote Interrompido</em> abaixo para continuar este SKU.</div>`
        }
      });
    }
  } catch (_) {}

  if (!orphanRun || orphanRun.status !== 'running') {
    return { recovered: false };
  }

  const nowIso = new Date().toISOString();
  const stageResults = orphanRun.stageResults || {};
  const skuProgress = stageResults.skuProgress || {};
  const remainingSkus = [];
  let completedBeforeCrash = 0;

  for (const sku of (orphanRun.skus || [])) {
    const sp = skuProgress[sku];
    if (sp?.status === 'completed') {
      completedBeforeCrash++;
      continue;
    }
    remainingSkus.push(sku);
    if (sp) {
      if (sp.status === 'running') sp.status = 'interrupted';
      if (sp.stages) {
        for (const cell of Object.values(sp.stages)) {
          if (cell && (cell.state === 'running' || cell.state === 'waiting_user')) {
            cell.state = 'interrupted';
            cell.finishedAt = nowIso;
            cell.activityText = 'Sessão reiniciada antes da conclusão';
          }
        }
      }
    }
  }

  stageResults.waitingUser = null;
  chatRepo.updatePipelineRun(orphanRun.runId, {
    status: 'paused',
    stage_results: stageResults
  });

  if (remainingSkus.length > 0) {
    const recoveryHtml = `
      <div class="chat-approval-card" style="border-left: 4px solid #F59E0B; background: rgba(15, 23, 42, 0.94); border: 1px solid rgba(245, 158, 11, 0.42); border-radius: 12px; padding: 12px 14px; margin-top: 8px;">
        <div style="font-size: 0.76rem; font-weight: 800; color: #FBBF24; margin-bottom: 6px;">
          🔄 RECUPERAÇÃO DE LOTE INTERROMPIDO &bull; ${remainingSkus.length} SKU(s) PENDENTE(S)
        </div>
        <div style="font-size: 0.82rem; color: #CBD5E1; margin-bottom: 10px; line-height: 1.45;">
          O servidor foi reiniciado com o lote <code>${escapeHtml(orphanRun.runId.slice(-6))}</code> em andamento (${completedBeforeCrash} concluído(s), <strong>${remainingSkus.length} pendente(s)</strong>: <code>${escapeHtml(remainingSkus.join(', '))}</code>). Os artefatos já salvos em disco serão reaproveitados.
        </div>
        <button class="btn-action-primary" style="background: #F59E0B; border-color: #D97706; color: #000; font-weight: 800; padding: 8px 16px; font-size: 0.82rem; cursor: pointer; border-radius: 8px;" onclick="resumeInterruptedPipeline(this)">
          ▶️ Retomar Lote Interrompido (${remainingSkus.length} SKU${remainingSkus.length > 1 ? 's' : ''})
        </button>
      </div>
    `;
    postRoomMessage(
      `⚠️ **Esteira recuperada após reinicialização:** ${remainingSkus.length} SKU(s) aguardam retomada.`,
      'esteira',
      'status',
      { senderId: 'esteira', runId: orphanRun.runId, isRecoveryCard: true, extraHtml: recoveryHtml }
    );
  }

  return { recovered: true, runId: orphanRun.runId, remainingSkus };
}

/**
 * Utilitários de controle
 */
export function pausePipeline() {
  isPipelinePaused = true;
  if (activePipelineRun) {
    activePipelineRun.status = 'paused';
    const curSku = activePipelineRun.skus?.[activePipelineRun.current_sku_index];
    const orderedAgents = getOrderedAgents();
    const curAgent = orderedAgents[activePipelineRun.current_stage];
    if (curSku && curAgent && activePipelineRun.stage_results?.skuProgress?.[curSku]?.stages?.[curAgent.id]) {
      activePipelineRun.stage_results.skuProgress[curSku].stages[curAgent.id].state = 'paused';
    }
    chatRepo.updatePipelineRun(activePipelineRun.run_id, {
      status: 'paused',
      stage_results: activePipelineRun.stage_results
    });
  }
  postRoomMessage('⏸️ **Esteira pausada pelo operador.** Envie `retomar` para prosseguir.', 'esteira', 'status', { senderId: 'esteira' });
  eventBus.emitEvent({
    agentId: 'group_room',
    type: 'pipeline_paused_error',
    priority: 'URGENT',
    text: 'Esteira pausada pelo operador'
  });
  return true;
}

export function resumePipeline() {
  isPipelinePaused = false;
  if (activePipelineRun) {
    activePipelineRun.status = 'running';
    const curSku = activePipelineRun.skus?.[activePipelineRun.current_sku_index];
    const orderedAgents = getOrderedAgents();
    const curAgent = orderedAgents[activePipelineRun.current_stage];
    if (curSku && curAgent && activePipelineRun.stage_results?.skuProgress?.[curSku]?.stages?.[curAgent.id]) {
      const st = activePipelineRun.stage_results.skuProgress[curSku].stages[curAgent.id];
      st.state = activePipelineRun.stage_results.waitingUser ? 'waiting_user' : 'running';
      st.lastActivityAt = new Date().toISOString();
    }
    chatRepo.updatePipelineRun(activePipelineRun.run_id, {
      status: 'running',
      stage_results: activePipelineRun.stage_results
    });
  }
  postRoomMessage('▶️ **Esteira retomada pelo operador.**', 'esteira', 'status', { senderId: 'esteira' });
  eventBus.emitEvent({
    agentId: 'group_room',
    type: 'progress_tick',
    priority: 'SILENT',
    text: 'Esteira retomada pelo operador'
  });
  return true;
}

export function hasPendingApprovals() {
  return pendingPublishApprovals.size > 0 || pendingLeonardoApprovals.size > 0;
}

export function cancelPipeline(opts = {}) {
  isPipelineCancelled = true;
  isPipelinePaused = false;
  releaseBrowserMutex();

  // Resolve e invalida todas as aprovações pendentes do Leonardo ("Aguardando você")
  for (const [sku, pending] of pendingLeonardoApprovals.entries()) {
    pendingLeonardoApprovals.delete(sku);
    try {
      eventBus.resolveEvent(pending.approvalId);
      for (const msgId of [pending.approvalId, pending.dmApprovalId]) {
        if (!msgId) continue;
        chatRepo.updateApproval(msgId, {
          decision: 'cancelado',
          metadata: { decidedSku: sku, approved: false, cancelledByOperator: true }
        });
        chatRepo.updateMessage(msgId, {
          content: `⏹️ **Checkpoint de aprovação da foto encerrado pelo operador** para o SKU \`${sku}\`.`,
          status: 'respondida',
          metadata: {
            sku,
            runId: pending.runId,
            isPipelineCheckpoint: true,
            isLeonardoCheckpoint: true,
            senderId: 'agent6',
            stageState: 'interrupted',
            cancelledByOperator: true,
            extraHtml: `
              <div class="chat-approval-card" style="border-left: 4px solid #94A3B8; background: rgba(15, 23, 42, 0.85); border: 1px solid rgba(148, 163, 184, 0.35); border-radius: 10px; padding: 10px 12px; margin-top: 6px; color: #CBD5E1; font-size: 0.82rem;">
                ⏹️ <strong>Interrompido pelo operador</strong> — O checkpoint de aprovação da foto do SKU <code>${escapeHtml(sku)}</code> foi cancelado.
              </div>
            `
          }
        });
      }
    } catch (_) {}
    try {
      pending.resolve(false);
    } catch (_) {}
  }

  // Resolve e invalida todas as aprovações pendentes ("Aguardando você")
  for (const [sku, pending] of pendingPublishApprovals.entries()) {
    pendingPublishApprovals.delete(sku);
    try {
      eventBus.resolveEvent(pending.approvalId);
      chatRepo.updateApproval(pending.approvalId, {
        decision: 'cancelado',
        metadata: { decidedSku: sku, approved: false, cancelledByOperator: true }
      });
      chatRepo.updateMessage(pending.approvalId, {
        content: `⏹️ **Checkpoint de publicação encerrado pelo operador** para o SKU \`${sku}\`.`,
        status: 'respondida',
        metadata: {
          sku,
          runId: pending.runId,
          isPipelineCheckpoint: true,
          senderId: 'agent3',
          stageState: 'interrupted',
          cancelledByOperator: true,
          extraHtml: `
            <div class="chat-approval-card" style="border-left: 4px solid #94A3B8; background: rgba(15, 23, 42, 0.85); border: 1px solid rgba(148, 163, 184, 0.35); border-radius: 10px; padding: 10px 12px; margin-top: 6px; color: #CBD5E1; font-size: 0.82rem;">
              ⏹️ <strong>Interrompido pelo operador</strong> — O checkpoint de publicação do SKU <code>${escapeHtml(sku)}</code> foi cancelado.
            </div>
          `
        }
      });
    } catch (_) {}
    try {
      pending.resolve(false);
    } catch (_) {}
  }

  if (activePipelineRun) {
    const nowIso = new Date().toISOString();
    activePipelineRun.status = 'cancelled';
    activePipelineRun.stage_results.finishedAt = nowIso;
    activePipelineRun.stage_results.waitingUser = null;

    const orderedAgents = getOrderedAgents();
    for (const s of (activePipelineRun.skus || [])) {
      const sp = activePipelineRun.stage_results?.skuProgress?.[s];
      if (!sp) continue;
      if (sp.status === 'running') {
        sp.status = 'interrupted';
        sp.finishedAt = nowIso;
      }
      if (sp.stages) {
        for (const ag of orderedAgents) {
          const cell = sp.stages[ag.id];
          if (cell && (cell.state === 'running' || cell.state === 'paused' || cell.state === 'waiting_user')) {
            cell.state = 'interrupted';
            cell.finishedAt = nowIso;
            cell.lastActivityAt = nowIso;
            cell.activityText = 'Interrompido pelo operador';
            if (cell.messageId) {
              try {
                chatRepo.updateMessage(cell.messageId, {
                  content: `⏹️ **${ag.name}:** Atividade interrompida pelo operador para o SKU \`${s}\`.`,
                  status: 'respondida',
                  metadata: {
                    runId: activePipelineRun.run_id,
                    sku: s,
                    senderId: ag.id,
                    isStageMessage: true,
                    stageState: 'interrupted',
                    finishedAt: nowIso
                  }
                });
              } catch (_) {}
            }
          }
        }
      }
    }

    try {
      updateProgressCardCancelled(`pipeline_progress_${activePipelineRun.run_id}`, activePipelineRun.stage_results.summary);
    } catch (_) {}

    chatRepo.updatePipelineRun(activePipelineRun.run_id, {
      status: 'cancelled',
      stage_results: activePipelineRun.stage_results
    });
  }

  if (!opts.silent) {
    postRoomMessage('⏹️ **Atividade interrompida pelo operador.**', 'esteira', 'status', { senderId: 'esteira' });
  }
  return true;
}

export function isPipelineRunning() {
  return Boolean(
    (activePipelineRun && (activePipelineRun.status === 'running' || activePipelineRun.status === 'paused')) ||
    pendingPublishApprovals.size > 0 ||
    pendingLeonardoApprovals.size > 0
  );
}

export function getActiveRun() {
  return activePipelineRun || chatRepo.getActivePipelineRun();
}

/**
 * Normaliza qualquer run (inclusive runs antigos do SQLite) para garantir que skuProgress[sku].stages exista
 */
function normalizeRunRecord(rawRun, orderedAgents, telemetry = null) {
  if (!rawRun) return null;
  const runId = rawRun.run_id || rawRun.runId;
  const skus = Array.isArray(rawRun.skus) ? rawRun.skus : [];
  const status = rawRun.status || 'completed';
  const currentSkuIndex = Number(rawRun.current_sku_index ?? rawRun.currentSkuIndex ?? 0);
  const currentStage = Number(rawRun.current_stage ?? rawRun.currentStage ?? 0);
  const stageResults = JSON.parse(JSON.stringify(rawRun.stage_results || rawRun.stageResults || {}));
  const options = rawRun.options || {};
  const createdAt = rawRun.created_at || rawRun.createdAt || stageResults.startedAt || new Date().toISOString();
  const updatedAt = rawRun.updated_at || rawRun.updatedAt || stageResults.finishedAt || createdAt;
  const startedAt = stageResults.startedAt || createdAt;
  const finishedAt = stageResults.finishedAt || (status === 'completed' || status === 'cancelled' ? updatedAt : null);

  if (!stageResults.skuProgress) stageResults.skuProgress = {};
  const staleThresholdSec = Number(options.staleThresholdSec) || PIPELINE_CONFIG.staleThresholdSec || 90;

  let completedUnits = 0;
  const totalUnits = skus.length * orderedAgents.length;

  skus.forEach((sku, sIdx) => {
    let sp = stageResults.skuProgress[sku];
    if (!sp) {
      sp = { status: 'waiting', currentStage: 0, currentAgent: orderedAgents[0]?.id || 'agent0', stagesCompleted: [], error: null };
      stageResults.skuProgress[sku] = sp;
    }
    if (!sp.stages) {
      sp.stages = {};
      const doneMap = new Map();
      if (Array.isArray(sp.stagesCompleted)) {
        for (const sc of sp.stagesCompleted) {
          doneMap.set(sc.agentId, sc);
        }
      }
      orderedAgents.forEach((ag, agIdx) => {
        let st = 'waiting';
        let errReason = null;
        let msgId = `pipeline_stage_${runId}_${sku}_${ag.id}`;
        let actText = 'Aguardando vez na fila';
        let stStart = null;
        let stFin = null;
        let stDur = null;

        if (doneMap.has(ag.id)) {
          const d = doneMap.get(ag.id);
          st = d.status === 'skipped' ? 'skipped' : 'completed';
          actText = d.detail || 'Concluído com sucesso';
          stStart = d.startedAt || null;
          stFin = d.finishedAt || null;
          stDur = d.durationMs ?? null;
        } else if (sp.error && sp.error.agentId === ag.id) {
          st = 'failed';
          errReason = sp.error.reason || 'Falha na etapa';
          actText = errReason;
          msgId = sp.error.stageMsgId || msgId;
        } else if (sp.error && agIdx > (sp.error.stage ?? 99)) {
          st = 'skipped';
          actText = 'Pulado por falha anterior';
        } else if (status === 'running' && sIdx === currentSkuIndex && agIdx === currentStage) {
          st = stageResults.waitingUser?.agentId === ag.id && stageResults.waitingUser?.sku === sku ? 'waiting_user' : 'running';
          actText = DEFAULT_AGENT_ACTIVITIES[ag.id] || 'Executando...';
        } else if (status === 'paused' && sIdx === currentSkuIndex && agIdx === currentStage) {
          st = 'paused';
          actText = 'Pausado pelo operador';
        } else if (status === 'cancelled' && sIdx === currentSkuIndex && agIdx === currentStage) {
          st = 'interrupted';
          actText = 'Interrompido pelo operador';
        }

        sp.stages[ag.id] = {
          agentId: ag.id,
          stageIndex: agIdx,
          state: st,
          startedAt: stStart,
          finishedAt: stFin,
          durationMs: stDur,
          lastActivityAt: stFin || stStart || updatedAt,
          activityText: actText,
          messageId: msgId,
          errorReason: errReason
        };
      });
    }

    // Garante que runs antigos do SQLite que não possuíam agent6 na esteira (ou tinham "Processo separado") reflitam o estado real do Estúdio Sharp
    if (!sp.stages.agent6 || sp.stages.agent6.activityText === 'Processo separado (Chat 1:1)') {
      const leo = inspectLeonardoSkuStatus(sku);
      const leoIdx = orderedAgents.findIndex(a => a.id === 'agent6');
      let leoState = 'waiting';
      let leoText = 'Pronto para tratar fotos (Sharp 1200x1200)';
      if (!getLeonardoEnabled()) {
        leoState = 'skipped';
        leoText = 'Pulado (Leonardo desativado na esteira)';
      } else if (!isShirtProductForLeonardo(sku) && leo.enhancedCount === 0) {
        leoState = 'skipped';
        leoText = 'Pulado (não é camisa)';
      } else if (leo.enhancedCount > 0) {
        leoState = 'completed';
        leoText = `${leo.enhancedCount} fotos tratadas, 0 erros`;
      }
      sp.stages.agent6 = {
        agentId: 'agent6',
        stageIndex: leoIdx >= 0 ? leoIdx : 2,
        state: leoState,
        startedAt: startedAt,
        finishedAt: finishedAt || updatedAt,
        durationMs: 0,
        lastActivityAt: updatedAt,
        activityText: leoText,
        messageId: `pipeline_stage_${runId}_${sku}_agent6`,
        errorReason: null,
        silentSeconds: 0,
        isStale: false
      };
    }

    // Garante estado determinístico para agentes fora da esteira automática (ex: agent5 • Processo separado)
    for (const ag of Object.values(AGENTS_REGISTRY)) {
      if (ag.inPipeline === false && !sp.stages[ag.id]) {
        sp.stages[ag.id] = {
          agentId: ag.id,
          stageIndex: typeof ag.order === 'number' ? ag.order : 5,
          state: 'skipped',
          startedAt: null,
          finishedAt: null,
          durationMs: 0,
          lastActivityAt: updatedAt,
          activityText: 'Processo separado (Chat 1:1)',
          messageId: null,
          errorReason: null,
          silentSeconds: 0,
          isStale: false
        };
      }
    }

    // Se a etapa atual está rodando e o server tem telemetria ao vivo deste agente, enriquece a frase e checa estagnação
    orderedAgents.forEach((ag, agIdx) => {
      const cell = sp.stages[ag.id];
      if (!cell) return;
      if (cell.state === 'completed' || cell.state === 'skipped') {
        completedUnits++;
      }
      if (status === 'running' && sIdx === currentSkuIndex && agIdx === currentStage && cell.state === 'running') {
        if (telemetry && telemetry.currentAgent === ag.id && telemetry.status === 'running') {
          const liveDetail = [telemetry.currentStep, telemetry.stepDetail].filter(Boolean).join(' • ');
          if (liveDetail) {
            cell.activityText = liveDetail;
          }
        }
        const lastActMs = cell.lastActivityAt ? Date.parse(cell.lastActivityAt) : (cell.startedAt ? Date.parse(cell.startedAt) : Date.now());
        const silentSec = Math.max(0, Math.round((Date.now() - lastActMs) / 1000));
        cell.silentSeconds = silentSec;
        cell.isStale = silentSec >= staleThresholdSec;
      } else {
        cell.silentSeconds = 0;
        cell.isStale = false;
      }
    });
  });

  const progressPct = totalUnits > 0 ? Math.min(100, Math.round((completedUnits / totalUnits) * 100)) : 0;

  return {
    runId,
    skus,
    status,
    currentSkuIndex,
    currentSku: skus[currentSkuIndex] || skus[0] || null,
    currentStage,
    currentAgentId: orderedAgents[currentStage]?.id || orderedAgents[0]?.id || 'agent0',
    nextAgentId: orderedAgents[currentStage + 1]?.id || null,
    startedAt,
    finishedAt,
    updatedAt,
    completedUnits,
    totalUnits,
    progressPct,
    staleThresholdSec,
    waitingUser: stageResults.waitingUser || null,
    summary: stageResults.summary || { total: skus.length, completed: 0, failed: 0, ignored: 0 },
    skuProgress: stageResults.skuProgress,
    invalidSkus: stageResults.invalidSkus || [],
    options
  };
}

const skuShortTitleCache = new Map();

function resolveSkuShortTitles(skus = []) {
  const titles = {};
  if (!Array.isArray(skus) || skus.length === 0) return titles;

  for (const rawSku of skus) {
    const sku = String(rawSku || '').trim();
    if (!sku) continue;
    const safeFile = sku.replace(/[^A-Za-z0-9_-]/g, '');
    if (!safeFile) continue;

    const prodPath = resolveProductJsonPath(safeFile);
    try {
      if (fs.existsSync(prodPath)) {
        const stat = fs.statSync(prodPath);
        const cached = skuShortTitleCache.get(sku);
        if (cached && cached.mtimeMs === stat.mtimeMs) {
          if (cached.title) titles[sku] = cached.title;
          continue;
        }
        const parsed = JSON.parse(fs.readFileSync(prodPath, 'utf8'));
        const rawTitle = String(
          parsed?.titulo_shopee ||
          parsed?.titulo ||
          parsed?.nome ||
          parsed?.produto?.descricao ||
          parsed?.descricao ||
          ''
        ).replace(/\s+/g, ' ').trim();
        const shortTitle = rawTitle.length > 76 ? `${rawTitle.slice(0, 75).trim()}…` : rawTitle;
        skuShortTitleCache.set(sku, { mtimeMs: stat.mtimeMs, title: shortTitle });
        if (shortTitle) titles[sku] = shortTitle;
      }
    } catch {}
  }
  return titles;
}

/**
 * Limpa a exibição do último lote na Sala dos Agentes quando o usuário executa "Limpar Sala"
 */
export function clearRoomPipelineDisplay() {
  if (activePipelineRun) return { cleared: false, reason: 'running' };
  const rawLatest = chatRepo.getLatestPipelineRun();
  const latestId = rawLatest?.runId || rawLatest?.run_id;
  if (!rawLatest || !latestId) return { cleared: true };
  const baseStageResults = rawLatest.stageResults || rawLatest.stage_results || {};
  const updatedStageResults = {
    ...baseStageResults,
    clearedFromRoom: true,
    clearedAt: new Date().toISOString()
  };
  chatRepo.updatePipelineRun(latestId, {
    stage_results: updatedStageResults
  });
  return { cleared: true, runId: latestId };
}

/**
 * Retorna o snapshot completo da esteira para a Barra de Topo, Matriz de Lote, Sidebar e Perfil
 */
export function getPipelineSnapshot(telemetry = null) {
  const orderedAgents = getOrderedAgents();
  const rawActive = activePipelineRun;
  const rawLatest = chatRepo.getLatestPipelineRun();
  const latestStageResults = rawLatest?.stageResults || rawLatest?.stage_results || {};
  const isLatestCleared = Boolean(!rawActive && latestStageResults.clearedFromRoom);

  const normalizedActive = rawActive ? normalizeRunRecord(rawActive, orderedAgents, telemetry) : null;
  const normalizedLatest = (!isLatestCleared && rawLatest) ? normalizeRunRecord(rawLatest, orderedAgents, telemetry) : null;

  // Se o último run do SQLite ficou com status 'running' de um processo anterior mas activePipelineRun é null, trata como interrompido
  if (!normalizedActive && normalizedLatest && (normalizedLatest.status === 'running' || normalizedLatest.status === 'paused')) {
    normalizedLatest.status = 'interrupted';
    for (const s of (normalizedLatest.skus || [])) {
      const sp = normalizedLatest.skuProgress?.[s];
      if (!sp) continue;
      if (sp.status === 'running') sp.status = 'interrupted';
      if (sp.stages) {
        for (const cell of Object.values(sp.stages)) {
          if (cell && (cell.state === 'running' || cell.state === 'waiting_user' || cell.state === 'paused')) {
            cell.state = 'interrupted';
            cell.activityText = 'Interrompido (sessão anterior encerrada)';
          }
        }
      }
    }
  }
  if (!normalizedActive && normalizedLatest && normalizedLatest.status === 'cancelled') {
    normalizedLatest.status = 'interrupted';
  }

  const currentRun = normalizedActive;
  const lastRun = normalizedActive ? null : normalizedLatest;
  const sourceRun = currentRun || lastRun;
  const skuTitles = resolveSkuShortTitles(sourceRun?.skus || []);
  if (currentRun) currentRun.skuTitles = skuTitles;
  if (lastRun) lastRun.skuTitles = skuTitles;

  // Calcula o estado atual de cada um dos agentes (para a lista da esquerda e painel de perfil "Agora")
  const agentStates = {};

  for (const ag of Object.values(AGENTS_REGISTRY)) {
    let state = 'waiting';
    let sku = null;
    let since = null;
    let activityText = 'Pronto para executar';
    let lastActionText = 'Nenhuma execução recente nesta sessão';
    let messageId = null;
    let needsUserAction = false;
    let isStale = false;
    let silentSeconds = 0;

    if (currentRun) {
      const curSku = currentRun.currentSku;
      const curSp = curSku ? currentRun.skuProgress?.[curSku] : null;
      const stageCell = curSp?.stages?.[ag.id];
      if (stageCell) {
        state = stageCell.state;
        sku = curSku;
        since = stageCell.startedAt || currentRun.startedAt;
        activityText = stageCell.activityText || DEFAULT_AGENT_ACTIVITIES[ag.id] || '';
        messageId = stageCell.approvalMessageId || stageCell.messageId;
        needsUserAction = state === 'waiting_user';
        isStale = Boolean(stageCell.isStale);
        silentSeconds = stageCell.silentSeconds || 0;
        if (state === 'completed') {
          lastActionText = `Concluiu SKU ${curSku}`;
        } else if (state === 'failed') {
          lastActionText = `Falhou em ${curSku}: ${stageCell.errorReason || 'erro'}`;
        } else if (state === 'interrupted') {
          lastActionText = `Interrompido pelo operador (${curSku})`;
        } else if (state === 'running') {
          lastActionText = `${activityText} (${curSku})`;
        } else if (state === 'waiting_user') {
          lastActionText = `Esperando sua aprovação (${curSku})`;
        }
      }
    } else if (telemetry && telemetry.currentAgent === ag.id && telemetry.status === 'running') {
      // Execução avulsa no chat 1:1
      state = 'running';
      sku = telemetry.currentSku || null;
      since = telemetry.startTime ? new Date(telemetry.startTime).toISOString() : new Date().toISOString();
      activityText = [telemetry.currentStep, telemetry.stepDetail].filter(Boolean).join(' • ') || DEFAULT_AGENT_ACTIVITIES[ag.id];
      lastActionText = activityText;
    } else {
      // Procura a última participação deste agente no último lote
      if (sourceRun && sourceRun.skus?.length > 0) {
        for (let i = sourceRun.skus.length - 1; i >= 0; i--) {
          const s = sourceRun.skus[i];
          const cell = sourceRun.skuProgress?.[s]?.stages?.[ag.id];
          if (cell && cell.state !== 'waiting') {
            state = cell.state;
            sku = s;
            since = cell.finishedAt || cell.startedAt || sourceRun.updatedAt;
            activityText = cell.activityText || '';
            messageId = cell.messageId;
            lastActionText = cell.activityText || `${PIPELINE_STATUS_VOCABULARY[cell.state]?.label || cell.state} para SKU ${s}`;
            break;
          }
        }
      }

      // Se houver telemetria recente de execução manual/direta para este agente (ex: Leonardo Da Vinci), prioriza se for mais recente ou se estava waiting
      const hist = telemetry?.history?.[ag.id];
      if (hist && hist.lastRun) {
        const histMs = Date.parse(hist.lastRun) || 0;
        const sinceMs = since ? (Date.parse(since) || 0) : 0;
        if (state === 'waiting' || histMs >= sinceMs) {
          if (hist.status === 'done') {
            state = 'completed';
          } else if (hist.status === 'error') {
            state = 'failed';
          } else if (hist.status === 'interrupted') {
            state = 'interrupted';
          } else if (hist.status === 'running') {
            state = 'running';
          }
          since = hist.lastRun;
          if (hist.lastAction) {
            activityText = hist.lastAction;
            lastActionText = hist.lastAction;
          }
        }
      }

      // Se for o Leonardo Da Vinci (agent6) e estiver desligado na esteira (e não estiver rodando agora), exibe Pulado
      if (ag.id === 'agent6' && !getLeonardoEnabled() && state !== 'running') {
        state = 'skipped';
        activityText = 'Desativado na esteira (usando fotos originais)';
        lastActionText = activityText;
      }
    }

    agentStates[ag.id] = {
      agentId: ag.id,
      name: ag.name,
      shortName: ag.name.split('•')[0].trim(),
      role: ag.role,
      avatarIcon: ag.avatarIcon,
      color: ag.color,
      inPipeline: ag.inPipeline !== false && typeof ag.order === 'number',
      order: typeof ag.order === 'number' ? ag.order : null,
      state,
      vocabulary: PIPELINE_STATUS_VOCABULARY[state] || PIPELINE_STATUS_VOCABULARY.waiting,
      sku,
      since,
      activityText,
      lastActionText,
      messageId,
      needsUserAction,
      isStale,
      silentSeconds
    };
  }

  if (pendingPublishApprovals.size > 0 && agentStates.agent3 && agentStates.agent3.state !== 'running') {
    const firstPending = pendingPublishApprovals.values().next().value;
    agentStates.agent3.state = 'waiting_user';
    agentStates.agent3.vocabulary = PIPELINE_STATUS_VOCABULARY.waiting_user;
    agentStates.agent3.needsUserAction = true;
    agentStates.agent3.sku = firstPending?.sku || agentStates.agent3.sku;
    agentStates.agent3.messageId = firstPending?.approvalId || agentStates.agent3.messageId;
    agentStates.agent3.activityText = `Aguardando sua aprovação (${pendingPublishApprovals.size} SKU${pendingPublishApprovals.size > 1 ? 's' : ''})`;
    agentStates.agent3.lastActionText = agentStates.agent3.activityText;
  }

  const pendingApprovalsCount = Math.max(
    pendingPublishApprovals.size + pendingLeonardoApprovals.size,
    currentRun?.waitingUser ? 1 : 0
  );

  const allRegistryAgents = Object.values(AGENTS_REGISTRY)
    .filter(a => typeof a.order === 'number')
    .sort((a, b) => a.order - b.order);

  return {
    success: true,
    isRunning: Boolean(currentRun && (currentRun.status === 'running' || currentRun.status === 'paused')),
    isPaused: Boolean(currentRun && currentRun.status === 'paused'),
    enableLeonardo: getLeonardoEnabled(),
    staleThresholdSec: PIPELINE_CONFIG.staleThresholdSec,
    pendingApprovalsCount,
    orderedAgents: allRegistryAgents.map(a => ({
      id: a.id,
      order: a.order,
      inPipeline: a.inPipeline !== false,
      isOptional: Boolean(a.inPipeline === false || a.id === 'agent6'),
      isEnabled: a.inPipeline === false ? false : (a.id === 'agent6' ? getLeonardoEnabled() : true),
      hasApprovalCheckpoint: Boolean(
        (a.id === 'agent3' && PIPELINE_CONFIG.requireApprovalBeforePublish) ||
        (a.id === 'agent6' && getLeonardoEnabled())
      ),
      checkpointLabel: a.id === 'agent3'
        ? 'Checkpoint de publicação'
        : (a.id === 'agent6' ? 'Revisão de foto (quando aplicável)' : null),
      name: a.name,
      shortName: a.name.split('•')[0].trim(),
      role: a.name.includes('•') ? a.name.split('•')[1].trim() : a.role,
      fullRole: a.role,
      avatarIcon: a.avatarIcon,
      color: a.color
    })),
    skuTitles,
    vocabulary: PIPELINE_STATUS_VOCABULARY,
    run: currentRun,
    lastRun,
    agentStates
  };
}

// ============================================================================
// Esteira Externa (ex.: Código ALL / Estrutura 1) — sincroniza na tabela pipeline_runs
// ============================================================================
export function startExternalPipelineRun(parentSku, { modelos = [], source = 'codigo_all' } = {}) {
  const cleanSku = String(parentSku || '').trim().toUpperCase();
  if (!cleanSku) throw new Error('SKU pai obrigatório para registrar lote na esteira.');
  const orderedAgents = getOrderedAgents();
  const nowIso = new Date().toISOString();
  const runId = `all_${Date.now()}`;

  const stagesMap = {};
  orderedAgents.forEach((ag, idx) => {
    stagesMap[ag.id] = {
      agentId: ag.id,
      stageIndex: idx,
      state: 'waiting',
      startedAt: null,
      finishedAt: null,
      durationMs: null,
      lastActivityAt: nowIso,
      activityText: 'Aguardando vez na fila',
      messageId: null,
      approvalMessageId: null,
      errorReason: null
    };
  });

  const runRecord = {
    run_id: runId,
    skus: [cleanSku],
    status: 'running',
    current_sku_index: 0,
    current_stage: 0,
    stage_results: {
      startedAt: nowIso,
      finishedAt: null,
      waitingUser: null,
      invalidSkus: [],
      skuProgress: {
        [cleanSku]: {
          status: 'running',
          currentStage: 0,
          currentAgent: orderedAgents[0]?.id || 'agent0',
          startedAt: nowIso,
          finishedAt: null,
          stages: stagesMap,
          stagesCompleted: [],
          error: null
        }
      },
      summary: { total: 1, completed: 0, failed: 0, ignored: 0 }
    },
    options: {
      mode: source,
      isMultiModel: true,
      modelos: Array.isArray(modelos) ? modelos : []
    },
    error_message: ''
  };

  chatRepo.createPipelineRun(runRecord);
  activePipelineRun = runRecord;
  return runRecord;
}

export function getActiveExternalRun(source = 'codigo_all') {
  if (!activePipelineRun) return null;
  if (activePipelineRun.options?.mode !== source) return null;
  if (activePipelineRun.status === 'completed' || activePipelineRun.status === 'cancelled' || activePipelineRun.status === 'failed') {
    return null;
  }
  return activePipelineRun;
}

export function updateExternalPipelineStage(runId, sku, agentId, state, detail = '', extra = {}) {
  if (!activePipelineRun || activePipelineRun.run_id !== runId) return null;
  const run = activePipelineRun;
  const sr = run.stage_results || (run.stage_results = {});
  const skuProgress = sr.skuProgress || (sr.skuProgress = {});
  const targetSku = skuProgress[sku] ? sku : run.skus?.[0];
  if (!targetSku || !skuProgress[targetSku]) return null;

  const sp = skuProgress[targetSku];
  const stages = sp.stages || (sp.stages = {});
  const orderedAgents = getOrderedAgents();
  const stageIdx = orderedAgents.findIndex(a => a.id === agentId);
  const nowIso = new Date().toISOString();

  if (!stages[agentId]) {
    stages[agentId] = {
      agentId,
      stageIndex: stageIdx >= 0 ? stageIdx : 0,
      state: 'waiting',
      startedAt: null,
      finishedAt: null,
      durationMs: null,
      lastActivityAt: nowIso,
      activityText: '',
      messageId: null,
      approvalMessageId: null,
      errorReason: null
    };
  }

  const cell = stages[agentId];
  cell.state = state;
  cell.lastActivityAt = nowIso;
  if (detail) cell.activityText = detail;
  if (extra.approvalMessageId) cell.approvalMessageId = extra.approvalMessageId;
  if (extra.messageId) cell.messageId = extra.messageId;

  if (state === 'running') {
    if (!cell.startedAt) cell.startedAt = nowIso;
    cell.finishedAt = null;
    cell.errorReason = null;
  } else if (state === 'waiting_user') {
    if (!cell.startedAt) cell.startedAt = nowIso;
    cell.errorReason = null;
  } else if (state === 'completed' || state === 'skipped' || state === 'failed' || state === 'interrupted') {
    if (!cell.startedAt) cell.startedAt = nowIso;
    cell.finishedAt = nowIso;
    const startMs = Date.parse(cell.startedAt) || 0;
    cell.durationMs = startMs ? Math.max(0, Date.now() - startMs) : null;
    if (state === 'failed') {
      cell.errorReason = detail || extra.errorReason || 'Falha na etapa';
    }
    if (state === 'completed' || state === 'skipped') {
      sp.stagesCompleted = Array.isArray(sp.stagesCompleted) ? sp.stagesCompleted : [];
      const existingIdx = sp.stagesCompleted.findIndex(sc => sc.agentId === agentId);
      const entry = { agentId, status: state, detail: detail || '', startedAt: cell.startedAt, finishedAt: cell.finishedAt, durationMs: cell.durationMs };
      if (existingIdx >= 0) sp.stagesCompleted[existingIdx] = entry;
      else sp.stagesCompleted.push(entry);
    }
  }

  if (stageIdx >= 0) {
    run.current_stage = stageIdx;
    sp.currentStage = stageIdx;
  }
  sp.currentAgent = agentId;

  if (state === 'waiting_user') {
    run.status = 'paused';
    sp.status = 'waiting_user';
    sr.waitingUser = { sku: targetSku, agentId, reason: detail || 'Aguardando confirmação do operador', approvalMessageId: extra.approvalMessageId || null };
  } else if (state === 'failed') {
    sp.status = 'failed';
    sp.error = { agentId, reason: cell.errorReason || detail || 'Falha na etapa' };
    sr.waitingUser = null;
  } else {
    run.status = 'running';
    sp.status = 'running';
    if (sr.waitingUser?.agentId === agentId) sr.waitingUser = null;
  }

  chatRepo.updatePipelineRun(runId, {
    status: run.status,
    current_stage: run.current_stage,
    stage_results: sr
  });
  return run;
}

export function renameExternalPipelineSku(runId, oldSku, newSku) {
  if (!activePipelineRun || activePipelineRun.run_id !== runId) return null;
  const from = String(oldSku || '').trim().toUpperCase();
  const to = String(newSku || '').trim().toUpperCase();
  if (!from || !to || from === to) return activePipelineRun;

  const run = activePipelineRun;
  run.skus = (Array.isArray(run.skus) ? run.skus : []).map(s => (s === from ? to : s));
  const sr = run.stage_results || (run.stage_results = {});
  const skuProgress = sr.skuProgress || (sr.skuProgress = {});
  if (skuProgress[from]) {
    skuProgress[to] = skuProgress[from];
    delete skuProgress[from];
  }
  if (sr.waitingUser && sr.waitingUser.sku === from) {
    sr.waitingUser.sku = to;
  }

  chatRepo.updatePipelineRun(runId, {
    skus: run.skus,
    stage_results: sr
  });
  return run;
}

export function finishExternalPipelineRun(runId, finalStatus = 'completed', errorMessage = '') {
  if (!activePipelineRun || activePipelineRun.run_id !== runId) return null;
  const run = activePipelineRun;
  const sr = run.stage_results || (run.stage_results = {});
  const nowIso = new Date().toISOString();
  sr.finishedAt = nowIso;
  sr.waitingUser = null;

  let completed = 0;
  let failed = 0;
  for (const sku of (run.skus || [])) {
    const sp = sr.skuProgress?.[sku];
    if (!sp) continue;
    if (sp.stages) {
      for (const cell of Object.values(sp.stages)) {
        if (cell && cell.state === 'waiting') {
          cell.state = 'skipped';
          cell.activityText = 'Etapa não aplicável neste fluxo';
          cell.finishedAt = nowIso;
        } else if (cell && (cell.state === 'running' || cell.state === 'waiting_user')) {
          cell.state = finalStatus === 'completed' ? 'completed' : (finalStatus === 'failed' ? 'failed' : 'interrupted');
          cell.finishedAt = nowIso;
          if (finalStatus === 'failed' && errorMessage) cell.errorReason = errorMessage;
        }
      }
    }
    sp.finishedAt = nowIso;
    if (finalStatus === 'completed') {
      sp.status = 'completed';
      completed++;
    } else if (finalStatus === 'failed') {
      sp.status = 'failed';
      failed++;
    } else {
      sp.status = 'interrupted';
    }
  }
  sr.summary = {
    total: (run.skus || []).length,
    completed,
    failed,
    ignored: 0
  };
  run.status = finalStatus;
  run.error_message = errorMessage || '';

  chatRepo.updatePipelineRun(runId, {
    status: finalStatus,
    stage_results: sr,
    error_message: run.error_message
  });
  activePipelineRun = null;
  return run;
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