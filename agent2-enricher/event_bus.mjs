/**
 * event_bus.mjs — Barramento Central de Eventos Determinísticos dos Agentes
 * 
 * Regras:
 * 1. Prioridades (URGENTE / NORMAL / SILENCIOSO) configuradas em event_config.json.
 * 2. Segurança estrita: nenhum dado sensível (senhas, tokens, caminhos de pastas) é emitido.
 * 3. Persistência e rastreabilidade via SQLite (agent_events) e buffer em memória para delta polling rápido.
 * 4. Ponto único de despacho para notificações, reordenação e auditoria.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as chatRepo from './chat_repository.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CONFIG_PATH = path.join(__dirname, 'event_config.json');

let eventConfigCache = null;
let lastConfigMtime = 0;

/**
 * Carrega a configuração declarativa de prioridades
 */
export function getEventConfig() {
  try {
    if (fs.existsSync(CONFIG_PATH)) {
      const st = fs.statSync(CONFIG_PATH);
      if (!eventConfigCache || st.mtimeMs > lastConfigMtime) {
        eventConfigCache = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf-8'));
        lastConfigMtime = st.mtimeMs;
      }
    }
  } catch (err) {
    console.warn('[event_bus] Erro ao ler event_config.json, usando padrão:', err.message);
  }

  if (!eventConfigCache) {
    eventConfigCache = {
      priorities: {
        URGENT: {
          level: 3,
          label: 'Urgente',
          amberIndicator: true,
          requiresUserAction: true,
          desktopNotification: true,
          soundChime: 'urgent',
          events: ['approval_pending', 'stage_stalled', 'batch_failed', 'pipeline_paused_error', 'decision_requested']
        },
        NORMAL: {
          level: 2,
          label: 'Normal',
          amberIndicator: false,
          requiresUserAction: false,
          desktopNotification: true,
          soundChime: 'normal',
          groupingWindowSeconds: 10,
          events: ['stage_completed', 'sku_completed', 'batch_completed', 'manual_agent_started']
        },
        SILENT: {
          level: 1,
          label: 'Silencioso',
          amberIndicator: false,
          requiresUserAction: false,
          desktopNotification: false,
          soundChime: null,
          events: ['progress_tick', 'handoff_message', 'log_trace']
        }
      }
    };
  }

  return eventConfigCache;
}

/**
 * Resolve a prioridade de um evento a partir de seu tipo
 */
export function resolveEventPriority(eventType) {
  const cfg = getEventConfig();
  const priorities = cfg.priorities || {};

  for (const [pKey, pObj] of Object.entries(priorities)) {
    if (Array.isArray(pObj.events) && pObj.events.includes(eventType)) {
      return pKey;
    }
  }

  // Fallback seguro: eventos com 'fail', 'error', 'approval', 'waiting' são URGENT
  if (/fail|error|approval|waiting|paused_error|stalled/i.test(eventType)) {
    return 'URGENT';
  }
  if (/completed|finish|start|success/i.test(eventType)) {
    return 'NORMAL';
  }
  return 'SILENT';
}

/**
 * Sanitiza texto removendo qualquer caminho de arquivo, token ou dado sensível
 */
export function sanitizeEventText(raw) {
  if (!raw || typeof raw !== 'string') return '';
  return raw
    .replace(/[a-zA-Z]:\\[^\s"'<>]+/gi, '[arquivo]')
    .replace(/\/[a-zA-Z0-9_\-\.\/]+\/[a-zA-Z0-9_\-\.]+\.[a-zA-Z0-9]{2,4}/gi, '[arquivo]')
    .replace(/bearer\s+[a-zA-Z0-9_\-\.]+/gi, 'Bearer ***')
    .replace(/(password|senha|token|secret|apiKey)=([^&\s]+)/gi, '$1=***')
    .slice(0, 240)
    .trim();
}

// In-memory circular buffer para 100 últimos eventos (delta polling ultrarrápido)
const MEMORY_EVENT_BUFFER = [];
const MAX_MEMORY_EVENTS = 100;
const EVENT_SUBSCRIBERS = new Set();

/**
 * Registra um listener em tempo real (SSE) para novos eventos do barramento.
 * Retorna função de desinscrição.
 */
export function subscribeEvents(listener) {
  if (typeof listener !== 'function') return () => {};
  EVENT_SUBSCRIBERS.add(listener);
  return () => {
    EVENT_SUBSCRIBERS.delete(listener);
  };
}

/**
 * Emite um novo evento no barramento
 */
export function emitEvent({
  agentId,
  type,
  priority = null,
  sku = null,
  messageId = null,
  title = null,
  text,
  metadata = null,
  createdAt = null
}) {
  if (!agentId || !type || !text) {
    throw new Error('Campos obrigatórios no emitEvent: agentId, type, text');
  }

  const cleanText = sanitizeEventText(text);
  const cleanTitle = title ? sanitizeEventText(title) : null;
  const resolvedPriority = priority || resolveEventPriority(type);
  const now = createdAt || new Date().toISOString();

  // 1. Persiste no SQLite via chat_repository
  const saved = chatRepo.saveAgentEvent({
    agentId,
    eventType: type,
    priority: resolvedPriority,
    sku: sku ? String(sku).trim().toUpperCase() : null,
    messageId: messageId ? String(messageId).trim() : null,
    title: cleanTitle,
    text: cleanText,
    metadata,
    createdAt: now
  });

  // 2. Adiciona ao buffer em memória
  MEMORY_EVENT_BUFFER.push(saved);
  if (MEMORY_EVENT_BUFFER.length > MAX_MEMORY_EVENTS) {
    MEMORY_EVENT_BUFFER.shift();
  }

  // 3. Notifica inscritos SSE imediatamente (sem throttling de aba oculta)
  for (const listener of EVENT_SUBSCRIBERS) {
    try {
      listener(saved);
    } catch {
      // Ignora erro de cliente desconectado
    }
  }

  return saved;
}

/**
 * Marca evento como resolvido
 */
export function resolveEvent(messageIdOrEventId) {
  chatRepo.resolveAgentEvent(messageIdOrEventId);
  const found = MEMORY_EVENT_BUFFER.find(e => e.id === messageIdOrEventId || e.messageId === messageIdOrEventId);
  if (found) {
    found.resolvedAt = new Date().toISOString();
  }
}

/**
 * Retorna eventos incrementais a partir de um seq para o polling do cliente
 */
export function getEventsSince(sinceSeq = 0, limit = 50) {
  return chatRepo.getAgentEvents({ sinceSeq, limit });
}

export function getLatestEventSeq() {
  return chatRepo.getLatestEventSeq();
}
