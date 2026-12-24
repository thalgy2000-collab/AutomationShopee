/**
 * chat_repository.mjs — Repositório SQLite Nativo para Persistência de Conversas
 * 
 * Utiliza o módulo core node:sqlite (Node.js 22+) com zero dependências externas.
 * Garante idempotência, isolamento por agente, paginação eficiente e persistência
 * de rascunhos, contadores de não lidas e decisões de aprovação.
 */

import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.join(__dirname, 'data');
const DB_PATH = path.join(DATA_DIR, 'chats.db');

let dbInstance = null;

export function getDatabase() {
  if (!dbInstance) {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    dbInstance = new DatabaseSync(DB_PATH);
    initSchema(dbInstance);
  }
  return dbInstance;
}

function initSchema(db) {
  // Ativa foreign keys e modo WAL para alta concorrência
  db.exec('PRAGMA foreign_keys = ON;');

  // 1. Tabela de Conversas
  db.exec(`
    CREATE TABLE IF NOT EXISTS conversations (
      agent_id TEXT PRIMARY KEY,
      type TEXT DEFAULT 'direct',
      title TEXT DEFAULT '',
      room_status TEXT DEFAULT 'idle',
      current_round INTEGER DEFAULT 0,
      max_rounds INTEGER DEFAULT 6,
      last_message_at TEXT,
      last_read_at TEXT,
      draft TEXT DEFAULT '',
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    );
  `);

  // Migração segura para tabelas existentes sem as novas colunas
  const convCols = db.prepare("PRAGMA table_info(conversations)").all().map(c => c.name);
  if (!convCols.includes('type')) {
    db.exec("ALTER TABLE conversations ADD COLUMN type TEXT DEFAULT 'direct'");
  }
  if (!convCols.includes('title')) {
    db.exec("ALTER TABLE conversations ADD COLUMN title TEXT DEFAULT ''");
  }
  if (!convCols.includes('room_status')) {
    db.exec("ALTER TABLE conversations ADD COLUMN room_status TEXT DEFAULT 'idle'");
  }
  if (!convCols.includes('current_round')) {
    db.exec("ALTER TABLE conversations ADD COLUMN current_round INTEGER DEFAULT 0");
  }
  if (!convCols.includes('max_rounds')) {
    db.exec("ALTER TABLE conversations ADD COLUMN max_rounds INTEGER DEFAULT 6");
  }
  if (!convCols.includes('last_activity_at')) {
    db.exec("ALTER TABLE conversations ADD COLUMN last_activity_at TEXT");
  }

  // 2. Tabela de Mensagens
  db.exec(`
    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY,
      agent_id TEXT NOT NULL REFERENCES conversations(agent_id) ON DELETE CASCADE,
      sender_id TEXT,
      round INTEGER DEFAULT 0,
      role TEXT NOT NULL CHECK(role IN ('user', 'agent', 'system')),
      type TEXT NOT NULL CHECK(type IN ('text', 'approval', 'status', 'error')),
      content TEXT NOT NULL,
      metadata TEXT,
      status TEXT NOT NULL CHECK(status IN ('enviando', 'enviada', 'processando', 'respondida', 'erro')),
      created_at TEXT NOT NULL
    );
  `);

  const msgCols = db.prepare("PRAGMA table_info(messages)").all().map(c => c.name);
  if (!msgCols.includes('sender_id')) {
    db.exec("ALTER TABLE messages ADD COLUMN sender_id TEXT");
  }
  if (!msgCols.includes('round')) {
    db.exec("ALTER TABLE messages ADD COLUMN round INTEGER DEFAULT 0");
  }

  // 3. Índices para performance máxima de paginação e contagem
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_messages_agent_created ON messages(agent_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_messages_unread ON messages(agent_id, role, created_at);
  `);

  // 4. Tabela de Execuções da Esteira (Pipeline Runs)
  db.exec(`
    CREATE TABLE IF NOT EXISTS pipeline_runs (
      run_id TEXT PRIMARY KEY,
      skus TEXT NOT NULL,
      status TEXT NOT NULL,
      current_sku_index INTEGER DEFAULT 0,
      current_stage INTEGER DEFAULT 0,
      stage_results TEXT DEFAULT '{}',
      options TEXT DEFAULT '{}',
      error_message TEXT DEFAULT '',
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    );
  `);

  // 5. Tabela de Eventos Determinísticos (Notificações, Reordenação WhatsApp e Reconexão Confiável)
  db.exec(`
    CREATE TABLE IF NOT EXISTS agent_events (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      id TEXT UNIQUE NOT NULL,
      agent_id TEXT NOT NULL,
      event_type TEXT NOT NULL,
      priority TEXT NOT NULL CHECK(priority IN ('URGENT', 'NORMAL', 'SILENT')),
      sku TEXT,
      message_id TEXT,
      title TEXT,
      text TEXT NOT NULL,
      metadata TEXT,
      resolved_at TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_agent_events_seq ON agent_events(seq);
    CREATE INDEX IF NOT EXISTS idx_agent_events_agent ON agent_events(agent_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_agent_events_priority ON agent_events(priority, resolved_at);
  `);

  // Inicializa a Sala dos Agentes fixa (group_room)
  db.prepare(`
    INSERT OR IGNORE INTO conversations (agent_id, type, title, room_status, current_round, max_rounds, last_read_at, last_activity_at, created_at, updated_at)
    VALUES ('group_room', 'group', 'Sala dos agentes', 'idle', 0, 6, datetime('now'), datetime('now'), datetime('now'), datetime('now'))
  `).run();

  // Inicializa conversas padrão para os 5 agentes ativos da plataforma
  const defaultAgents = ['agent0', 'agent1', 'agent2', 'agent3', 'agent4'];
  const insertConv = db.prepare(`
    INSERT OR IGNORE INTO conversations (agent_id, type, last_read_at, last_activity_at, created_at, updated_at)
    VALUES (?, 'direct', datetime('now'), datetime('now'), datetime('now'), datetime('now'))
  `);
  for (const ag of defaultAgents) {
    insertConv.run(ag);
  }

  // Remove conversas 1:1 legadas dos agentes desativados (preserva histórico da group_room)
  db.prepare(`DELETE FROM conversations WHERE agent_id IN ('agent5', 'agent6')`).run();
  db.prepare(`
    UPDATE agent_events
    SET resolved_at = datetime('now')
    WHERE agent_id IN ('agent5', 'agent6') AND resolved_at IS NULL
  `).run();
}

/**
 * Retorna o resumo de todas as conversas para preencher a barra lateral
 */
export function getConversationsSummary() {
  const db = getDatabase();
  
  const query = db.prepare(`
    SELECT 
      c.agent_id,
      c.type,
      c.title,
      c.room_status,
      c.current_round,
      c.max_rounds,
      c.last_message_at,
      c.last_activity_at,
      c.last_read_at,
      c.draft,
      (
        SELECT COUNT(*)
        FROM agent_events e
        WHERE (e.agent_id = c.agent_id OR (c.agent_id = 'group_room' AND e.agent_id = 'group_room'))
          AND e.priority = 'URGENT'
          AND e.resolved_at IS NULL
      ) as pending_urgent_count,
      (
        SELECT COUNT(*) 
        FROM messages m 
        WHERE m.agent_id = c.agent_id 
          AND (
            (c.type = 'group' AND (m.sender_id IS NOT NULL AND m.sender_id != 'user'))
            OR (c.type != 'group' AND m.role = 'agent')
          )
          AND m.created_at > COALESCE(c.last_read_at, '1970-01-01T00:00:00.000Z')
      ) as unread_count,
      (
        SELECT content 
        FROM messages m 
        WHERE m.agent_id = c.agent_id 
        ORDER BY m.created_at DESC 
        LIMIT 1
      ) as last_content,
      (
        SELECT type 
        FROM messages m 
        WHERE m.agent_id = c.agent_id 
        ORDER BY m.created_at DESC 
        LIMIT 1
      ) as last_type,
      (
        SELECT role 
        FROM messages m 
        WHERE m.agent_id = c.agent_id 
        ORDER BY m.created_at DESC 
        LIMIT 1
      ) as last_role,
      (
        SELECT sender_id 
        FROM messages m 
        WHERE m.agent_id = c.agent_id 
        ORDER BY m.created_at DESC 
        LIMIT 1
      ) as last_sender_id
    FROM conversations c
    WHERE c.agent_id NOT IN ('agent5', 'agent6')
    ORDER BY 
      CASE WHEN c.agent_id = 'group_room' THEN 0 ELSE 1 END ASC,
      c.agent_id ASC
  `);

  const rows = query.all();
  return rows.map(r => ({
    agentId: r.agent_id,
    type: r.type || (r.agent_id === 'group_room' ? 'group' : 'direct'),
    title: r.title || (r.agent_id === 'group_room' ? 'Sala dos agentes' : r.agent_id),
    roomStatus: r.room_status || 'idle',
    currentRound: Number(r.current_round) || 0,
    maxRounds: Number(r.max_rounds) || 6,
    lastMessageAt: r.last_message_at,
    lastActivityAt: r.last_activity_at || r.last_message_at || r.last_read_at,
    lastReadAt: r.last_read_at,
    draft: r.draft || '',
    unreadCount: Number(r.unread_count) || 0,
    pendingUrgentCount: Number(r.pending_urgent_count) || 0,
    hasUrgentPending: (Number(r.pending_urgent_count) || 0) > 0,
    lastMessage: r.last_content ? {
      content: r.last_content,
      type: r.last_type,
      role: r.last_role,
      senderId: r.last_sender_id
    } : null
  }));
}

/**
 * Busca mensagens paginadas de uma conversa.
 * Se before for fornecido, busca as anteriores a essa data (paginação por scroll reverso).
 */
export function getMessages(agentId, { limit = 50, before = null } = {}) {
  const db = getDatabase();
  const safeLimit = Math.min(Math.max(parseInt(limit, 10) || 50, 1), 100);

  let query;
  let rows;

  if (before) {
    query = db.prepare(`
      SELECT * FROM messages
      WHERE agent_id = ? AND created_at < ?
      ORDER BY created_at DESC
      LIMIT ?
    `);
    rows = query.all(agentId, before, safeLimit);
  } else {
    query = db.prepare(`
      SELECT * FROM messages
      WHERE agent_id = ?
      ORDER BY created_at DESC
      LIMIT ?
    `);
    rows = query.all(agentId, safeLimit);
  }

  // Verifica se há mais mensagens anteriores
  let hasMore = false;
  let oldestCursor = null;

  if (rows.length > 0) {
    oldestCursor = rows[rows.length - 1].created_at;
    const checkMore = db.prepare(`
      SELECT 1 FROM messages
      WHERE agent_id = ? AND created_at < ?
      LIMIT 1
    `).get(agentId, oldestCursor);
    hasMore = Boolean(checkMore);
  }

  // Deserializa metadados e ordena em ordem cronológica (mais antiga para mais nova)
  const items = rows.reverse().map(r => ({
    id: r.id,
    agentId: r.agent_id,
    senderId: r.sender_id || (r.role === 'agent' ? r.agent_id : r.role),
    round: Number(r.round) || 0,
    role: r.role,
    type: r.type,
    content: r.content,
    metadata: r.metadata ? JSON.parse(r.metadata) : null,
    status: r.status,
    createdAt: r.created_at
  }));

  return {
    messages: items,
    hasMore,
    oldestCursor
  };
}

export const ALLOWED_MESSAGE_TYPES = new Set(['text', 'approval', 'status', 'error']);

export function normalizeMessageType(type = 'text') {
  const t = String(type || 'text').trim().toLowerCase();
  return ALLOWED_MESSAGE_TYPES.has(t) ? t : 'status';
}

/**
 * Gravação idempotente de mensagem (usa o id fornecido pelo cliente)
 */
export function saveMessage({ id, agentId, senderId = null, round = 0, role, type = 'text', content, metadata = null, status = 'enviada', createdAt = null }) {
  if (!id || !agentId || !content) {
    throw new Error('Campos obrigatórios: id, agentId, content');
  }

  const db = getDatabase();
  const now = createdAt || new Date().toISOString();
  const metaStr = metadata ? JSON.stringify(metadata) : null;
  const sId = senderId || (role === 'agent' ? agentId : role);
  const safeType = normalizeMessageType(type);

  // Garante que a conversa existe
  db.prepare(`
    INSERT OR IGNORE INTO conversations (agent_id, type, created_at, updated_at)
    VALUES (?, ?, datetime('now'), datetime('now'))
  `).run(agentId, agentId === 'group_room' ? 'group' : 'direct');

  // Insere ou atualiza idempotentemente
  const upsert = db.prepare(`
    INSERT INTO messages (id, agent_id, sender_id, round, role, type, content, metadata, status, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      sender_id = excluded.sender_id,
      round = excluded.round,
      content = excluded.content,
      metadata = excluded.metadata,
      status = excluded.status
  `);

  upsert.run(id, agentId, sId, round, role, safeType, content, metaStr, status, now);

  // Atualiza timestamp da conversa
  db.prepare(`
    UPDATE conversations
    SET last_message_at = ?, last_activity_at = ?, updated_at = datetime('now')
    WHERE agent_id = ?
  `).run(now, now, agentId);

  return {
    id,
    agentId,
    senderId: sId,
    round,
    role,
    type: safeType,
    content,
    metadata,
    status,
    createdAt: now
  };
}

/**
 * Atualiza o timestamp de última atividade de uma conversa (reordena lista estilo WhatsApp)
 */
export function updateConversationActivity(agentId, timestamp = null) {
  const db = getDatabase();
  const now = timestamp || new Date().toISOString();
  db.prepare(`
    INSERT INTO conversations (agent_id, type, last_activity_at, created_at, updated_at)
    VALUES (?, ?, ?, datetime('now'), datetime('now'))
    ON CONFLICT(agent_id) DO UPDATE SET
      last_activity_at = excluded.last_activity_at,
      updated_at = datetime('now')
  `).run(agentId, agentId === 'group_room' ? 'group' : 'direct', now);
  return { agentId, lastActivityAt: now };
}

/**
 * Salva um evento determinístico na tabela agent_events
 */
export function saveAgentEvent({
  id = null,
  agentId,
  eventType,
  priority = 'NORMAL',
  sku = null,
  messageId = null,
  title = null,
  text,
  metadata = null,
  createdAt = null
}) {
  if (!agentId || !eventType || !text) {
    throw new Error('Campos obrigatórios: agentId, eventType, text');
  }
  const db = getDatabase();
  const evtId = id || `evt_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const now = createdAt || new Date().toISOString();
  const metaStr = metadata ? JSON.stringify(metadata) : null;

  const stmt = db.prepare(`
    INSERT INTO agent_events (id, agent_id, event_type, priority, sku, message_id, title, text, metadata, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      priority = excluded.priority,
      text = excluded.text,
      metadata = excluded.metadata
  `);

  stmt.run(evtId, agentId, eventType, priority, sku, messageId, title, text, metaStr, now);
  const row = db.prepare('SELECT * FROM agent_events WHERE id = ?').get(evtId);

  // Se o evento for NORMAL ou URGENTE, atualiza a atividade da conversa para subir no topo estilo WhatsApp
  if (priority === 'URGENT' || priority === 'NORMAL') {
    updateConversationActivity(agentId, now);
    if (agentId !== 'group_room') {
      updateConversationActivity('group_room', now);
    }
  }

  return {
    seq: row.seq,
    id: row.id,
    agentId: row.agent_id,
    eventType: row.event_type,
    priority: row.priority,
    sku: row.sku,
    messageId: row.message_id,
    title: row.title,
    text: row.text,
    metadata: row.metadata ? JSON.parse(row.metadata) : null,
    resolvedAt: row.resolved_at,
    createdAt: row.created_at
  };
}

/**
 * Marca um evento (ex: card de aprovação ou pendência resolvida) como resolvido
 */
export function resolveAgentEvent(messageIdOrEventId) {
  const db = getDatabase();
  const now = new Date().toISOString();
  db.prepare(`
    UPDATE agent_events
    SET resolved_at = ?
    WHERE (id = ? OR message_id = ?) AND resolved_at IS NULL
  `).run(now, messageIdOrEventId, messageIdOrEventId);
}

/**
 * Retorna o maior seq atual na tabela agent_events para sincronizar clientes recém-abertos
 */
export function getLatestEventSeq() {
  const db = getDatabase();
  const row = db.prepare('SELECT COALESCE(MAX(seq), 0) AS maxSeq FROM agent_events').get();
  return row ? Number(row.maxSeq) : 0;
}

/**
 * Busca eventos a partir de um seq ou timestamp para reconexão confiável e polling delta
 */
export function getAgentEvents({ sinceSeq = 0, limit = 50, sinceTime = null, unresolvedOnly = false } = {}) {
  const db = getDatabase();
  let sql = 'SELECT * FROM agent_events WHERE 1=1';
  const args = [];

  if (sinceSeq > 0) {
    sql += ' AND seq > ?';
    args.push(Number(sinceSeq));
  } else if (sinceTime) {
    sql += ' AND created_at > ?';
    args.push(String(sinceTime));
  }

  if (unresolvedOnly) {
    sql += ' AND resolved_at IS NULL';
  }

  sql += ' ORDER BY seq ASC LIMIT ?';
  args.push(Number(limit));

  const rows = db.prepare(sql).all(...args);
  return rows.map(r => ({
    seq: r.seq,
    id: r.id,
    agentId: r.agent_id,
    eventType: r.event_type,
    priority: r.priority,
    sku: r.sku,
    messageId: r.message_id,
    title: r.title,
    text: r.text,
    metadata: r.metadata ? JSON.parse(r.metadata) : null,
    resolvedAt: r.resolved_at,
    createdAt: r.created_at
  }));
}

/**
 * Atualiza o estado da sala (idle, discussing, paused) e a rodada
 */
export function updateRoomState(roomId, { status = null, currentRound = null, maxRounds = null }) {
  const db = getDatabase();
  const sets = [];
  const args = [];

  if (status !== null) {
    sets.push('room_status = ?');
    args.push(status);
  }
  if (currentRound !== null) {
    sets.push('current_round = ?');
    args.push(currentRound);
  }
  if (maxRounds !== null) {
    sets.push('max_rounds = ?');
    args.push(maxRounds);
  }

  if (sets.length === 0) return;

  sets.push("updated_at = datetime('now')");
  args.push(roomId);

  db.prepare(`
    UPDATE conversations
    SET ${sets.join(', ')}
    WHERE agent_id = ?
  `).run(...args);

  return db.prepare('SELECT agent_id, room_status, current_round, max_rounds FROM conversations WHERE agent_id = ?').get(roomId);
}

/**
 * Busca uma única mensagem pelo seu ID
 */
export function getMessageById(messageId) {
  if (!messageId) return null;
  const db = getDatabase();
  const row = db.prepare('SELECT * FROM messages WHERE id = ?').get(messageId);
  if (!row) return null;
  return {
    id: row.id,
    agentId: row.agent_id,
    senderId: row.sender_id || (row.role === 'agent' ? row.agent_id : row.role),
    round: Number(row.round) || 0,
    role: row.role,
    type: row.type,
    content: row.content,
    metadata: row.metadata ? JSON.parse(row.metadata) : null,
    status: row.status,
    createdAt: row.created_at,
  };
}

/**
 * Atualiza o status de aprovação de um card (ex: checkpoint aprovado ou rejeitado)
 */
export function updateApproval(messageId, { decision, decidedAt = null, metadata = null }) {
  const db = getDatabase();
  const row = db.prepare('SELECT * FROM messages WHERE id = ?').get(messageId);
  if (!row) {
    throw new Error(`Mensagem ${messageId} não encontrada`);
  }

  const currentMeta = row.metadata ? JSON.parse(row.metadata) : {};
  const updatedMeta = {
    ...currentMeta,
    ...(metadata || {}),
    approvalState: decision, // 'aprovado' | 'rejeitado' | 'pendente'
    decidedAt: decidedAt || new Date().toISOString()
  };

  db.prepare(`
    UPDATE messages
    SET metadata = ?, status = 'respondida'
    WHERE id = ?
  `).run(JSON.stringify(updatedMeta), messageId);

  // Se o card foi decidido, resolve os eventos associados
  if (
    decision === 'aprovado' ||
    decision === 'rejeitado' ||
    decision === 'aprovada' ||
    decision === 'rejeitada' ||
    decision === 'orientacao_manual' ||
    decision === 'erro_execucao'
  ) {
    resolveAgentEvent(messageId);
  }

  return {
    id: messageId,
    approvalState: decision,
    metadata: updatedMeta
  };
}

/**
 * Atualiza a data de última leitura (zera não lidas)
 */
export function markAsRead(agentId, timestamp = null) {
  const db = getDatabase();
  const now = timestamp || new Date().toISOString();
  db.prepare(`
    UPDATE conversations
    SET last_read_at = ?, updated_at = datetime('now')
    WHERE agent_id = ?
  `).run(now, agentId);

  return { success: true, agentId, lastReadAt: now };
}

/**
 * Salva o rascunho de texto digitado no chat
 */
export function saveDraft(agentId, draft = '') {
  const db = getDatabase();
  db.prepare(`
    INSERT INTO conversations (agent_id, draft, updated_at)
    VALUES (?, ?, datetime('now'))
    ON CONFLICT(agent_id) DO UPDATE SET
      draft = excluded.draft,
      updated_at = datetime('now')
  `).run(agentId, draft);

  return { success: true, agentId, draft };
}

/**
 * Limpa o histórico de mensagens de um agente
 */
export function clearConversation(agentId) {
  const db = getDatabase();
  db.prepare('DELETE FROM messages WHERE agent_id = ?').run(agentId);
  db.prepare(`
    UPDATE conversations
    SET last_message_at = NULL, last_read_at = datetime('now'), draft = '', updated_at = datetime('now')
    WHERE agent_id = ?
  `).run(agentId);

  return { success: true, agentId };
}

/**
 * Exporta a conversa em formato JSON ou TXT
 */
export function exportConversation(agentId, format = 'json') {
  const db = getDatabase();
  const rows = db.prepare(`
    SELECT * FROM messages
    WHERE agent_id = ?
    ORDER BY created_at ASC
  `).all(agentId);

  const messages = rows.map(r => ({
    id: r.id,
    agentId: r.agent_id,
    senderId: r.sender_id || (r.role === 'agent' ? r.agent_id : r.role),
    round: Number(r.round) || 0,
    role: r.role,
    type: r.type,
    content: r.content,
    metadata: r.metadata ? JSON.parse(r.metadata) : null,
    status: r.status,
    createdAt: r.created_at
  }));

  if (format === 'txt') {
    let txt = `=====================================================\n`;
    txt += `HISTÓRICO DE CONVERSA — ${agentId.toUpperCase()}\n`;
    txt += `Exportado em: ${new Date().toLocaleString('pt-BR')}\n`;
    txt += `Total de mensagens: ${messages.length}\n`;
    txt += `=====================================================\n\n`;

    for (const m of messages) {
      const date = new Date(m.createdAt).toLocaleString('pt-BR');
      const author = m.senderId ? m.senderId.toUpperCase() : (m.role === 'user' ? 'USUÁRIO' : (m.role === 'agent' ? 'AGENTE' : 'SISTEMA'));
      const roundInfo = m.round ? ` [Rodada ${m.round}]` : '';
      txt += `[${date}] ${author}${roundInfo} (${m.type}):\n${m.content}\n\n`;
    }
    return { mime: 'text/plain; charset=utf-8', data: txt, filename: `chat_${agentId}_${Date.now()}.txt` };
  }

  return {
    mime: 'application/json; charset=utf-8',
    data: JSON.stringify({ agentId, exportedAt: new Date().toISOString(), total: messages.length, messages }, null, 2),
    filename: `chat_${agentId}_${Date.now()}.json`
  };
}

/**
 * Atualiza uma mensagem existente in-place (para barra de progresso e edição sem spam)
 */
export function updateMessage(messageId, updates = {}) {
  const db = getDatabase();
  const fields = [];
  const params = [];

  if (updates.content !== undefined) {
    fields.push('content = ?');
    params.push(updates.content);
  }
  if (updates.metadata !== undefined) {
    fields.push('metadata = ?');
    params.push(typeof updates.metadata === 'string' ? updates.metadata : JSON.stringify(updates.metadata));
  }
  if (updates.status !== undefined) {
    fields.push('status = ?');
    params.push(updates.status);
  }
  if (updates.type !== undefined) {
    fields.push('type = ?');
    params.push(updates.type);
  }

  if (fields.length === 0) return false;

  params.push(messageId);
  const stmt = db.prepare(`UPDATE messages SET ${fields.join(', ')} WHERE id = ?`);
  const res = stmt.run(...params);
  return res.changes > 0;
}

/**
 * Cria ou registra uma nova execução de esteira (pipeline_run)
 */
export function createPipelineRun(runData) {
  const db = getDatabase();
  // Encerra eventuais execuções anteriores órfãs (running/paused/pending) para nunca contaminar retomadas futuras
  db.prepare(`
    UPDATE pipeline_runs
    SET status = 'cancelled', updated_at = datetime('now')
    WHERE status IN ('running', 'paused', 'pending')
  `).run();

  const stmt = db.prepare(`
    INSERT INTO pipeline_runs (
      run_id, skus, status, current_sku_index, current_stage, stage_results, options, error_message, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))
  `);

  const skusJson = typeof runData.skus === 'string' ? runData.skus : JSON.stringify(runData.skus || []);
  const stageResultsJson = typeof runData.stage_results === 'string' ? runData.stage_results : JSON.stringify(runData.stage_results || {});
  const optionsJson = typeof runData.options === 'string' ? runData.options : JSON.stringify(runData.options || {});

  stmt.run(
    runData.run_id,
    skusJson,
    runData.status || 'pending',
    Number(runData.current_sku_index) || 0,
    Number(runData.current_stage) || 0,
    stageResultsJson,
    optionsJson,
    runData.error_message || ''
  );

  return getPipelineRun(runData.run_id);
}

/**
 * Busca uma execução de esteira pelo run_id
 */
export function getPipelineRun(runId) {
  const db = getDatabase();
  const row = db.prepare('SELECT * FROM pipeline_runs WHERE run_id = ?').get(runId);
  if (!row) return null;
  return {
    runId: row.run_id,
    skus: row.skus ? JSON.parse(row.skus) : [],
    status: row.status,
    currentSkuIndex: Number(row.current_sku_index) || 0,
    currentStage: Number(row.current_stage) || 0,
    stageResults: row.stage_results ? JSON.parse(row.stage_results) : {},
    options: row.options ? JSON.parse(row.options) : {},
    errorMessage: row.error_message || '',
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

/**
 * Busca a execução ativa atual SOMENTE se a execução mais recente ainda estiver running/paused/pending
 */
export function getActivePipelineRun() {
  const db = getDatabase();
  const row = db.prepare(`
    SELECT * FROM (
      SELECT * FROM pipeline_runs ORDER BY rowid DESC LIMIT 1
    )
    WHERE status IN ('running', 'paused', 'pending')
  `).get();
  if (!row) return null;
  return {
    runId: row.run_id,
    skus: row.skus ? JSON.parse(row.skus) : [],
    status: row.status,
    currentSkuIndex: Number(row.current_sku_index) || 0,
    currentStage: Number(row.current_stage) || 0,
    stageResults: row.stage_results ? JSON.parse(row.stage_results) : {},
    options: row.options ? JSON.parse(row.options) : {},
    errorMessage: row.error_message || '',
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

/**
 * Busca a última execução da esteira (concluída, cancelada ou ativa) para exibir no estado recolhido da barra
 */
export function getLatestPipelineRun() {
  const db = getDatabase();
  const row = db.prepare(`
    SELECT * FROM pipeline_runs 
    ORDER BY rowid DESC 
    LIMIT 1
  `).get();
  if (!row) return null;
  return {
    runId: row.run_id,
    skus: row.skus ? JSON.parse(row.skus) : [],
    status: row.status,
    currentSkuIndex: Number(row.current_sku_index) || 0,
    currentStage: Number(row.current_stage) || 0,
    stageResults: row.stage_results ? JSON.parse(row.stage_results) : {},
    options: row.options ? JSON.parse(row.options) : {},
    errorMessage: row.error_message || '',
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

/**
 * Lista as últimas N execuções da esteira em ordem estritamente cronológica reversa
 */
export function getRecentPipelineRuns(limit = 5) {
  const db = getDatabase();
  const safeLimit = Math.min(Math.max(Number(limit) || 5, 1), 20);
  const rows = db.prepare(`
    SELECT * FROM pipeline_runs
    ORDER BY rowid DESC
    LIMIT ?
  `).all(safeLimit);
  return rows.map((row) => ({
    runId: row.run_id,
    skus: row.skus ? JSON.parse(row.skus) : [],
    status: row.status,
    currentSkuIndex: Number(row.current_sku_index) || 0,
    currentStage: Number(row.current_stage) || 0,
    stageResults: row.stage_results ? JSON.parse(row.stage_results) : {},
    options: row.options ? JSON.parse(row.options) : {},
    errorMessage: row.error_message || '',
    createdAt: row.created_at,
    updatedAt: row.updated_at
  }));
}

/**
 * Atualiza campos de uma execução da esteira
 */
export function updatePipelineRun(runId, updates = {}) {
  const db = getDatabase();
  const fields = ['updated_at = datetime(\'now\')'];
  const params = [];

  if (updates.status !== undefined) {
    fields.push('status = ?');
    params.push(updates.status);
  }
  if (updates.skus !== undefined) {
    fields.push('skus = ?');
    params.push(typeof updates.skus === 'string' ? updates.skus : JSON.stringify(updates.skus || []));
  }
  if (updates.current_sku_index !== undefined || updates.currentSkuIndex !== undefined) {
    fields.push('current_sku_index = ?');
    params.push(Number(updates.current_sku_index ?? updates.currentSkuIndex));
  }
  if (updates.current_stage !== undefined || updates.currentStage !== undefined) {
    fields.push('current_stage = ?');
    params.push(Number(updates.current_stage ?? updates.currentStage));
  }
  if (updates.stage_results !== undefined || updates.stageResults !== undefined) {
    fields.push('stage_results = ?');
    const val = updates.stage_results ?? updates.stageResults;
    params.push(typeof val === 'string' ? val : JSON.stringify(val));
  }
  if (updates.options !== undefined) {
    fields.push('options = ?');
    params.push(typeof updates.options === 'string' ? updates.options : JSON.stringify(updates.options));
  }
  if (updates.error_message !== undefined || updates.errorMessage !== undefined) {
    fields.push('error_message = ?');
    params.push(updates.error_message ?? updates.errorMessage);
  }

  params.push(runId);
  const stmt = db.prepare(`UPDATE pipeline_runs SET ${fields.join(', ')} WHERE run_id = ?`);
  const res = stmt.run(...params);
  return res.changes > 0;
}

/**
 * Busca a última execução interrompida/incompleta ('running' ou 'paused') para reidratação no boot
 */
export function getLatestIncompletePipelineRun() {
  const db = getDatabase();
  const row = db.prepare(`
    SELECT * FROM (
      SELECT * FROM pipeline_runs ORDER BY rowid DESC LIMIT 1
    )
    WHERE status IN ('running', 'paused')
  `).get();
  if (!row) return null;
  return {
    runId: row.run_id,
    skus: row.skus ? JSON.parse(row.skus) : [],
    status: row.status,
    currentSkuIndex: Number(row.current_sku_index) || 0,
    currentStage: Number(row.current_stage) || 0,
    stageResults: row.stage_results ? JSON.parse(row.stage_results) : {},
    options: row.options ? JSON.parse(row.options) : {},
    errorMessage: row.error_message || '',
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

/**
 * Lista cards de aprovação ainda abertos (status = 'enviada') na Sala dos Agentes
 */
export function getUnresolvedApprovalMessages(roomId = 'group_room') {
  const db = getDatabase();
  const rows = db.prepare(`
    SELECT * FROM messages
    WHERE agent_id = ? AND type = 'approval' AND status = 'enviada'
    ORDER BY created_at ASC
  `).all(roomId);
  return rows.map(r => ({
    id: r.id,
    agentId: r.agent_id,
    senderId: r.sender_id,
    role: r.role,
    type: r.type,
    content: r.content,
    metadata: r.metadata ? JSON.parse(r.metadata) : {},
    status: r.status,
    createdAt: r.created_at
  }));
}


