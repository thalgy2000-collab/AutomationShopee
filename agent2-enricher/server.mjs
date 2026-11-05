import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { spawn, execFileSync } from 'node:child_process';
import { parse } from 'csv-parse/sync';
import { stringify } from 'csv-stringify/sync';
import { extractParentSku } from './grouping.mjs';
import { runDiagnostics, applySolution, applyAllCategoryFixes } from '../agent4-diagnostician/diagnose.mjs';
import { getQuotaData, isModelBlocked, resetAllQuotas, formatResetTime } from './quota_manager.mjs';
import { loadHistory, recordExecution } from './history_manager.mjs';
import { acquireAgentLock, releaseLock, checkAndCleanOrphanLock, LOCK_FILE } from './lock_manager.mjs';
import * as chatRepo from './chat_repository.mjs';
import * as roomOrchestrator from './room_orchestrator.mjs';
import * as pipelineRunner from './pipeline_runner.mjs';
import * as eventBus from './event_bus.mjs';
import {
  resolveSkuFolder as resolveAgent6SkuFolder,
  selectBestSourcePhoto as selectAgent6BestPhoto,
  listBaseModelPhotos as listAgent6BaseModels,
  resolveGarmentMetadata as resolveAgent6GarmentMeta,
  renderModelPrompt as renderAgent6Prompt,
} from '../agent6-ai-images/src/runner.mjs';
import {
  ensureCompanionFilesFromXlsx,
  buildAgent0ChatDelivery,
} from '../agent0-sankhya/src/generator.mjs';
import {
  ValidationError,
  isPathContained,
  resolveContainedPath,
  validateSku,
  validateSkus,
  validateCollection,
  validateFilterFull,
  validateColor,
  validatePositiveInt,
  validateInputFile,
  validateAgentOptions,
  validateOpenFolderParam,
} from './validators.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

// Carrega variáveis do .env da raiz ou de agent2-enricher (se existir) sem sobrescrever process.env existente
for (const envCandidate of [path.join(REPO_ROOT, '.env'), path.join(__dirname, '.env')]) {
  if (fs.existsSync(envCandidate)) {
    try {
      const lines = fs.readFileSync(envCandidate, 'utf8').split(/\r?\n/);
      for (const line of lines) {
        const trimmed = line.trim();
        if (trimmed && !trimmed.startsWith('#')) {
          const eqIdx = trimmed.indexOf('=');
          if (eqIdx > 0) {
            const k = trimmed.slice(0, eqIdx).trim();
            const v = trimmed.slice(eqIdx + 1).trim();
            if (k && process.env[k] === undefined) {
              process.env[k] = v;
            }
          }
        }
      }
    } catch {}
  }
}

const PORT = process.env.PORT ? parseInt(process.env.PORT, 10) : 3000;
const HOST = (process.env.HOST && process.env.HOST.trim()) ? process.env.HOST.trim() : '127.0.0.1';
const PERSISTED_TOKEN_FILE = path.join(__dirname, '.panel_token');
let resolvedPanelToken = (process.env.PANEL_TOKEN && process.env.PANEL_TOKEN.trim()) ? process.env.PANEL_TOKEN.trim() : '';
if (!resolvedPanelToken) {
  try {
    if (fs.existsSync(PERSISTED_TOKEN_FILE)) {
      resolvedPanelToken = fs.readFileSync(PERSISTED_TOKEN_FILE, 'utf8').trim();
    }
  } catch {}
  if (!resolvedPanelToken) {
    resolvedPanelToken = crypto.randomBytes(24).toString('hex');
    try {
      fs.writeFileSync(PERSISTED_TOKEN_FILE, resolvedPanelToken, 'utf8');
    } catch {}
  }
}
const IS_GENERATED_TOKEN = !process.env.PANEL_TOKEN || !process.env.PANEL_TOKEN.trim();
const PANEL_TOKEN = resolvedPanelToken;
const ALLOWED_ORIGIN = (process.env.ALLOWED_ORIGIN && process.env.ALLOWED_ORIGIN.trim())
  ? process.env.ALLOWED_ORIGIN.trim()
  : '';
const MAX_JSON_BYTES = 1 * 1024 * 1024; // 1 MB
const MAX_UPLOAD_BYTES = 25 * 1024 * 1024; // 25 MB
const MIN_MANUAL_PRICE = process.env.MIN_MANUAL_PRICE ? parseFloat(process.env.MIN_MANUAL_PRICE) : 1.00;
const MAX_MANUAL_PRICE = process.env.MAX_MANUAL_PRICE ? parseFloat(process.env.MAX_MANUAL_PRICE) : 5000.00;
const NGROK_URL = process.env.NGROK_URL || process.env.SYSTEM_URL || '';
const RELATORIO_PATH = path.join(__dirname, 'relatorio.html');
const PAINEL_PATH = path.join(__dirname, 'painel.html');
const ROADMAP_PATH = path.resolve(__dirname, '../roadmap_shopee_brk.html');
const CSV_PATH = path.resolve(__dirname, '../agent1-scraper/lote_d1fae5.csv');
const PRODUTOS_DIR = path.join(__dirname, 'produtos');
const SCRAPER_DIR = path.resolve(__dirname, '../agent1-scraper');
const RPA_DIR = path.resolve(__dirname, '../agent3-rpa-magis5');
const IMPORT_DIR = path.resolve(__dirname, '../agent5-import-shopee-magis5');
const AGENT6_DIR = path.resolve(__dirname, '../agent6-ai-images');
const BASE_MODEL_DIR = path.resolve(__dirname, '../assets/modelo_base');
const AI_REVIEW_PATH = path.join(__dirname, 'ai-review.html');
const SANKHYA_DIR = path.resolve(__dirname, '../agent0-sankhya');
const UPLOADS_DIR = path.resolve(__dirname, '../uploads');

// Garante que o diretório de uploads existe
if (!fs.existsSync(UPLOADS_DIR)) {
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon'
};

function escapeHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

// ─────────────────────────────────────────────────────────────────────────────
// Gerenciador de Processos dos Agentes e Logs em Tempo Real
// ─────────────────────────────────────────────────────────────────────────────

let currentProcess = null;
let currentAgent = null; // 'agent0', 'agent1', 'agent2', 'agent3'
let currentAgentOptions = {};
let agent2ActiveModel = process.env.GEMINI_MODEL || 'gemini-flash-lite-latest';
let agentStatus = 'idle'; // 'idle', 'running', 'done', 'error'
const logBuffer = [];
const MAX_LOGS = 500;

// Estado do Lote / Planilha Ativa compartilhada continuamente entre todos os agentes
const ACTIVE_BATCH_STATE_FILE = path.resolve(__dirname, '.active_batch.json');

// Solicitações de preço pendentes (Decisão de Negócio D1)
const pendingPriceRequests = new Map();

function isAgentLocked() {
  return checkAndCleanOrphanLock();
}

function releaseAgentLock() {
  releaseLock(true);
}

// ─────────────────────────────────────────────────────────────────────────────
// Autenticação via PANEL_TOKEN (Cookie HttpOnly + Header x-api-token) & Rate Limit
// ─────────────────────────────────────────────────────────────────────────────

const loginAttemptsByIp = new Map();
const LOGIN_WINDOW_MS = 60 * 1000;
const LOGIN_MAX_ATTEMPTS = 10;

function checkLoginRateLimit(ip) {
  const key = ip || 'unknown';
  const now = Date.now();
  const entry = loginAttemptsByIp.get(key);
  if (!entry || now > entry.resetAt) {
    loginAttemptsByIp.set(key, { count: 1, resetAt: now + LOGIN_WINDOW_MS });
    return { allowed: true };
  }
  entry.count += 1;
  if (entry.count > LOGIN_MAX_ATTEMPTS) {
    return { allowed: false, retryAfterSec: Math.max(1, Math.ceil((entry.resetAt - now) / 1000)) };
  }
  return { allowed: true };
}

function verifyTokenConstantTime(candidate) {
  if (!candidate || typeof candidate !== 'string' || !PANEL_TOKEN) return false;
  const candBuf = Buffer.from(candidate, 'utf8');
  const panelBuf = Buffer.from(PANEL_TOKEN, 'utf8');
  if (candBuf.length !== panelBuf.length) {
    crypto.timingSafeEqual(panelBuf, panelBuf);
    return false;
  }
  return crypto.timingSafeEqual(candBuf, panelBuf);
}

function parseCookies(cookieHeader) {
  const cookies = {};
  if (!cookieHeader || typeof cookieHeader !== 'string') return cookies;
  const parts = cookieHeader.split(';');
  for (const part of parts) {
    const eq = part.indexOf('=');
    if (eq > 0) {
      const name = part.slice(0, eq).trim();
      const val = part.slice(eq + 1).trim();
      try {
        cookies[name] = decodeURIComponent(val);
      } catch {
        cookies[name] = val;
      }
    }
  }
  return cookies;
}

function extractRequestToken(req) {
  const headerToken = req.headers['x-api-token'] || req.headers['x-panel-token'];
  if (headerToken && typeof headerToken === 'string') {
    return headerToken.trim();
  }
  const authHeader = req.headers['authorization'];
  if (authHeader && typeof authHeader === 'string') {
    return authHeader.replace(/^Bearer\s+/i, '').trim();
  }
  const cookies = parseCookies(req.headers['cookie']);
  if (cookies.panel_session) {
    return cookies.panel_session;
  }
  return null;
}

function isRequestAuthenticated(req) {
  const token = extractRequestToken(req);
  return verifyTokenConstantTime(token);
}

function authenticateRequest(req, res) {
  if (isRequestAuthenticated(req)) {
    return true;
  }
  const urlPath = (req.url || '/').split('?')[0];
  const isApiOrData =
    urlPath.startsWith('/api/') ||
    urlPath.startsWith('/screenshots/') ||
    urlPath.startsWith('/uploads/') ||
    urlPath.startsWith('/produtos/') ||
    urlPath.startsWith('/avatars/') ||
    (urlPath.startsWith('/downloads/') && /\.[a-z0-9]{2,5}$/i.test(urlPath));

  if (isApiOrData) {
    res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: 'Não autorizado. Token ou sessão de autenticação ausente ou inválido.' }));
    return false;
  }

  const nextUrl = encodeURIComponent(req.url || '/');
  res.writeHead(302, {
    'Location': `/login?next=${nextUrl}`,
    'Cache-Control': 'no-store',
  });
  res.end();
  return false;
}

function renderLoginHtml() {
  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8">
  <title>Autenticação — Central de Automação Shopee</title>
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <style>
    :root { --bg: #0b0f19; --card: #111827; --border: rgba(255,255,255,0.12); --primary: #3b82f6; --text: #f8fafc; --muted: #94a3b8; }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background: var(--bg); color: var(--text); min-height: 100vh; display: flex; align-items: center; justify-content: center; padding: 20px; }
    .card { width: 100%; max-width: 400px; background: var(--card); border: 1px solid var(--border); border-radius: 14px; padding: 28px; box-shadow: 0 20px 40px rgba(0,0,0,0.45); }
    h1 { font-size: 1.2rem; margin-bottom: 6px; display: flex; align-items: center; gap: 8px; }
    p { font-size: 0.85rem; color: var(--muted); margin-bottom: 18px; line-height: 1.4; }
    label { display: block; font-size: 0.78rem; font-weight: 600; color: #cbd5e1; margin-bottom: 6px; text-transform: uppercase; letter-spacing: 0.04em; }
    input { width: 100%; padding: 10px 12px; border-radius: 8px; border: 1px solid var(--border); background: #020617; color: var(--text); font-size: 0.92rem; margin-bottom: 14px; outline: none; }
    input:focus { border-color: var(--primary); }
    button { width: 100%; padding: 10px 14px; border-radius: 8px; border: none; background: var(--primary); color: #fff; font-weight: 600; font-size: 0.92rem; cursor: pointer; }
    button:hover { background: #2563eb; }
    .err { color: #f87171; font-size: 0.82rem; margin-top: 10px; min-height: 1.2em; }
  </style>
</head>
<body>
  <form class="card" id="loginForm">
    <h1>🔒 Acesso ao Painel</h1>
    <p>Informe o <code>PANEL_TOKEN</code> configurado no ambiente ou exibido no terminal do servidor.</p>
    <label for="tokenInput">Token de Acesso</label>
    <input id="tokenInput" name="token" type="password" autocomplete="current-password" required autofocus placeholder="Digite o PANEL_TOKEN..." />
    <button type="submit" id="submitBtn">Entrar no Painel</button>
    <div style="margin-top: 14px; padding-top: 14px; border-top: 1px solid var(--border); text-align: center;">
      <button type="button" id="localLoginBtn" style="background: #059669; padding: 10px 14px; font-weight: 600;">⚡ Entrar com 1 Clique (Acesso Local)</button>
      <div style="font-size: 0.74rem; color: #64748b; margin-top: 8px;">Disponível automaticamente por você estar na máquina local.</div>
    </div>
    <div class="err" id="errMsg"></div>
  </form>
  <script>
    const form = document.getElementById('loginForm');
    const errMsg = document.getElementById('errMsg');
    const localBtn = document.getElementById('localLoginBtn');

    localBtn?.addEventListener('click', async () => {
      errMsg.textContent = '';
      try {
        const res = await fetch('/api/login-local', { method: 'POST' });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data.success) {
          const params = new URLSearchParams(window.location.search);
          const next = params.get('next') || '/ai-review.html';
          window.location.href = next.startsWith('/') && !next.startsWith('//') ? next : '/ai-review.html';
        } else {
          errMsg.textContent = data.error || 'Falha ao autenticar localmente.';
        }
      } catch {
        errMsg.textContent = 'Erro ao conectar com o servidor.';
      }
    });

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      errMsg.textContent = '';
      const token = document.getElementById('tokenInput').value.trim();
      if (!token) return;
      try {
        const res = await fetch('/api/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token })
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data.success) {
          const params = new URLSearchParams(window.location.search);
          const next = params.get('next') || '/ai-review.html';
          window.location.href = next.startsWith('/') && !next.startsWith('//') ? next : '/ai-review.html';
        } else {
          errMsg.textContent = data.error || 'Token inválido.';
        }
      } catch {
        errMsg.textContent = 'Erro de conexão com o servidor.';
      }
    });
  </script>
</body>
</html>`;
}

export function atomicWriteFileSync(filePath, content) {
  const tmpPath = `${filePath}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, content, 'utf-8');
  fs.renameSync(tmpPath, filePath);
}

function saveActiveBatchState(p) {
  try {
    if (!p) return;
    const relPath = path.isAbsolute(p) ? path.relative(REPO_ROOT, p).replace(/\\/g, '/') : p;
    fs.writeFileSync(ACTIVE_BATCH_STATE_FILE, JSON.stringify({ path: relPath, updatedAt: new Date().toISOString() }, null, 2));
  } catch {}
}

function loadActiveBatchState() {
  try {
    if (fs.existsSync(ACTIVE_BATCH_STATE_FILE)) {
      const data = JSON.parse(fs.readFileSync(ACTIVE_BATCH_STATE_FILE, 'utf8'));
      if (data.path) {
        const absPath = path.isAbsolute(data.path) ? data.path : path.resolve(REPO_ROOT, data.path);
        if (
          fs.existsSync(absPath) &&
          (isPathContained(UPLOADS_DIR, absPath) || isPathContained(SCRAPER_DIR, absPath))
        ) {
          return absPath;
        }
      }
    }
  } catch {}
  return null;
}

let activeSpreadsheetPath = loadActiveBatchState();

function resolveActiveSpreadsheet(preferredQuery = null) {
  if (preferredQuery) {
    if (typeof preferredQuery !== 'string' || preferredQuery.includes('\0')) {
      return null;
    }
    const raw = preferredQuery.trim();
    // 1. Caminho contido em UPLOADS_DIR ou SCRAPER_DIR
    const candidateInUploads = resolveContainedPath(UPLOADS_DIR, path.basename(raw), false);
    if (candidateInUploads && fs.existsSync(candidateInUploads) && /\.(xlsx?|csv)$/i.test(candidateInUploads)) {
      activeSpreadsheetPath = candidateInUploads;
      saveActiveBatchState(activeSpreadsheetPath);
      return activeSpreadsheetPath;
    }
    const candidateInScraper = resolveContainedPath(SCRAPER_DIR, path.basename(raw), false);
    if (candidateInScraper && fs.existsSync(candidateInScraper) && /\.(xlsx?|csv)$/i.test(candidateInScraper)) {
      activeSpreadsheetPath = candidateInScraper;
      saveActiveBatchState(activeSpreadsheetPath);
      return activeSpreadsheetPath;
    }
    // 2. Busca por substring apenas dentro de UPLOADS_DIR
    const q = raw.toLowerCase();
    if (fs.existsSync(UPLOADS_DIR)) {
      const uFiles = fs.readdirSync(UPLOADS_DIR).filter(f => /\.(xlsx?|csv)$/i.test(f) && f.toLowerCase().includes(q));
      if (uFiles.length > 0) {
        activeSpreadsheetPath = path.join(UPLOADS_DIR, uFiles[0]);
        saveActiveBatchState(activeSpreadsheetPath);
        return activeSpreadsheetPath;
      }
    }
    return null;
  }

  // 1. Prioriza a planilha mais recente em uploads/ se for mais nova que a atual
  try {
    if (fs.existsSync(UPLOADS_DIR)) {
      const files = fs.readdirSync(UPLOADS_DIR)
        .filter(f => /\.(xlsx?|csv)$/i.test(f))
        .map(f => {
          const p = path.join(UPLOADS_DIR, f);
          return { name: f, path: p, mtime: fs.statSync(p).mtime.getTime() };
        })
        .sort((a, b) => b.mtime - a.mtime);

      if (files.length > 0) {
        const latestUpload = files[0];
        let currentMtime = 0;
        try {
          if (activeSpreadsheetPath && fs.existsSync(activeSpreadsheetPath)) {
            currentMtime = fs.statSync(activeSpreadsheetPath).mtime.getTime();
          }
        } catch {}

        if (!activeSpreadsheetPath || !fs.existsSync(activeSpreadsheetPath) || latestUpload.mtime > currentMtime) {
          activeSpreadsheetPath = latestUpload.path;
          saveActiveBatchState(activeSpreadsheetPath);
          return activeSpreadsheetPath;
        }
      }
    }
  } catch {}

  if (activeSpreadsheetPath && fs.existsSync(activeSpreadsheetPath)) {
    return activeSpreadsheetPath;
  }

  // 2. Fallback padrão para o lote CSV existente
  const defaultCsv = path.resolve(SCRAPER_DIR, 'lote_d1fae5.csv');
  if (fs.existsSync(defaultCsv)) {
    activeSpreadsheetPath = defaultCsv;
    saveActiveBatchState(activeSpreadsheetPath);
    return activeSpreadsheetPath;
  }
  return null;
}

// Telemetria estruturada em tempo real de cada agente
const agentTelemetry = {
  currentAgent: null,
  currentModel: agent2ActiveModel,
  status: 'idle', // 'idle', 'running', 'done', 'error'
  startTime: null,
  elapsedSeconds: 0,
  currentSku: null,
  currentStep: null,
  stepDetail: null,
  lastError: null,
  lastStderrLines: [],
  agent0Result: null,
  agent1Result: null,
  agent2Result: null,
  progress: { current: 0, total: 0 },
  history: {
    agent0: { lastRun: null, status: 'idle', lastAction: 'Pronto para consultar produtos no Sankhya Web e gerar planilhas', count: 0 },
    agent1: { lastRun: null, status: 'idle', lastAction: 'Pronto para download de fotos e extração de planilhas', count: 0 },
    agent2: { lastRun: null, status: 'idle', lastAction: '17 JSONs enriquecidos com títulos e ficha técnica IA', count: 17, lastModel: 'gemini-2.5-flash' },
    agent3: { lastRun: null, status: 'idle', lastAction: '11 produtos publicados na Shopee via Magis5', count: 11, lastSku: 'C02821I', lastScreenshot: null },
    agent4: { lastRun: null, status: 'idle', lastAction: 'Catálogo de regras ativo e diagnóstico pronto', count: 0 },
    agent5: { lastRun: null, status: 'idle', lastAction: 'Pronto para importar anúncios da Shopee na Magis5', count: 0, lastChannel: 'filial' },
    agent6: { lastRun: null, status: 'idle', lastAction: 'Pronto para tratar fotos no Estúdio Sharp (1200x1200 JPG)', count: 0 }
  }
};

function getRecentScreenshots(limit = 8) {
  const shotsDir = path.join(RPA_DIR, 'screenshots');
  if (!fs.existsSync(shotsDir)) return [];
  try {
    const files = fs.readdirSync(shotsDir).filter(f => f.endsWith('.png'));
    const list = files.map(f => {
      const p = path.join(shotsDir, f);
      const st = fs.statSync(p);
      const skuMatch = f.match(/(?:dryrun|published)-([A-Za-z0-9_-]+)-\d+\.png/);
      return {
        filename: f,
        url: `/screenshots/${f}`,
        sku: skuMatch ? skuMatch[1] : 'Produto',
        isDryRun: f.startsWith('dryrun-'),
        time: st.mtime,
        size: st.size
      };
    });
    list.sort((a, b) => b.time - a.time);
    return list.slice(0, limit);
  } catch (e) {
    return [];
  }
}

function addLog(message, stream = 'stdout') {
  const time = new Date().toLocaleTimeString('pt-BR', { hour12: false });
  const entry = { time, message: message.toString(), stream };
  logBuffer.push(entry);
  if (logBuffer.length > MAX_LOGS) {
    logBuffer.shift();
  }
}

let activeInProcessAbortController = null;
const pendingEstrutura1Approvals = new Set();
const pendingSonicApprovals = new Map();
const cancelledApprovalIds = new Set();

function lookupSonicProductEntry(skuOrId) {
  const query = String(skuOrId || '').trim().toUpperCase();
  if (!query || !fs.existsSync(PRODUTOS_DIR)) return null;

  const directPath = path.join(PRODUTOS_DIR, `${query}.json`);
  if (fs.existsSync(directPath)) {
    try {
      const data = JSON.parse(fs.readFileSync(directPath, 'utf-8'));
      const rawTipo = String(data.tipo_estoque || '').trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      return {
        sku: String(data.sku || query).trim().toUpperCase(),
        title: data.titulo_shopee || data.modelo || query,
        shopeeAdId: data.shopee_product_id ? String(data.shopee_product_id).trim() : null,
        variationsCount: Array.isArray(data.variacoes) && data.variacoes.length > 0 ? data.variacoes.length : 1,
        savedTipoEstoque: (rawTipo === 'revenda' || rawTipo === 'fabricacao') ? rawTipo : null,
        filePath: directPath,
        data
      };
    } catch {}
  }

  try {
    const files = fs.readdirSync(PRODUTOS_DIR).filter(f => f.endsWith('.json'));
    for (const f of files) {
      const fp = path.join(PRODUTOS_DIR, f);
      try {
        const data = JSON.parse(fs.readFileSync(fp, 'utf-8'));
        const pSku = String(data.sku || f.replace(/\.json$/i, '')).trim().toUpperCase();
        const pShopeeId = String(data.shopee_product_id || '').trim().toUpperCase();
        const pSankhya = String(data.cod_sankhya || '').trim().toUpperCase();
        const varMatch = Array.isArray(data.variacoes) && data.variacoes.some(v => {
          const vc = String(v.cod_sankhya || v.sku_sankhya || v.sku || '').trim().toUpperCase();
          return vc && vc === query;
        });
        if (pSku === query || pShopeeId === query || pSankhya === query || varMatch) {
          const rawTipo = String(data.tipo_estoque || '').trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
          return {
            sku: pSku,
            title: data.titulo_shopee || data.modelo || pSku,
            shopeeAdId: data.shopee_product_id ? String(data.shopee_product_id).trim() : null,
            variationsCount: Array.isArray(data.variacoes) && data.variacoes.length > 0 ? data.variacoes.length : 1,
            savedTipoEstoque: (rawTipo === 'revenda' || rawTipo === 'fabricacao') ? rawTipo : null,
            filePath: fp,
            data
          };
        }
      } catch {}
    }
  } catch {}
  return null;
}

function saveSonicTipoEstoqueToJson(skuOrId, tipoEstoque) {
  const entry = lookupSonicProductEntry(skuOrId);
  if (!entry || !entry.filePath || !fs.existsSync(entry.filePath)) return false;
  try {
    const data = JSON.parse(fs.readFileSync(entry.filePath, 'utf-8'));
    data.tipo_estoque = tipoEstoque;
    data.sonic_updated_at = new Date().toISOString();
    fs.writeFileSync(entry.filePath, JSON.stringify(data, null, 2), 'utf-8');
    return true;
  } catch {
    return false;
  }
}

function buildSonicStockQuestionCardHtml(approvalId, items = [], reusedSkus = []) {
  const total = items.length;
  const batchBarHtml = total > 1 ? `
    <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; background: rgba(59, 130, 246, 0.1); border: 1px solid rgba(59, 130, 246, 0.3); border-radius: 8px; padding: 8px 10px; margin-bottom: 10px;">
      <span style="font-size: 0.76rem; font-weight: 700; color: #93C5FD;">⚡ Atalhos de lote (${total} SKUs):</span>
      <div style="display: flex; gap: 6px; flex-wrap: wrap;">
        <button type="button" class="sonic-batch-btn" data-batch-choice="revenda" onclick="sonicSelectAllStockType('${approvalId}', 'revenda')" style="background: rgba(14, 165, 233, 0.2); border: 1px solid rgba(56, 189, 248, 0.45); color: #E0F2FE; font-weight: 700; font-size: 0.76rem; padding: 5px 10px; border-radius: 6px; cursor: pointer;">
          📦 Tudo revenda
        </button>
        <button type="button" class="sonic-batch-btn" data-batch-choice="fabricacao" onclick="sonicSelectAllStockType('${approvalId}', 'fabricacao')" style="background: rgba(245, 158, 11, 0.2); border: 1px solid rgba(251, 191, 36, 0.45); color: #FEF3C7; font-weight: 700; font-size: 0.76rem; padding: 5px 10px; border-radius: 6px; cursor: pointer;">
          🏭 Tudo fabricação
        </button>
      </div>
    </div>
  ` : '';

  const rowsHtml = items.map((it) => {
    const skuSafe = escapeHtml(String(it.sku || 'SKU'));
    const shortTitle = escapeHtml(String(it.title || it.sku || '').slice(0, 58));
    const adIdBadge = it.shopeeAdId
      ? `<span style="font-size: 0.68rem; color: #93C5FD; background: rgba(59, 130, 246, 0.14); padding: 1px 6px; border-radius: 4px; font-family: monospace;">ID: ${escapeHtml(String(it.shopeeAdId))}</span>`
      : '';
    const varBadge = Number(it.variationsCount) > 1
      ? `<span style="font-size: 0.68rem; color: #94A3B8; margin-left: 4px;">(${Number(it.variationsCount)} variações)</span>`
      : '';
    return `
      <div class="sonic-sku-row" data-sonic-sku="${skuSafe}" data-sonic-choice="" style="display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; background: rgba(0, 0, 0, 0.32); border: 1px solid rgba(148, 163, 184, 0.22); border-radius: 8px; padding: 9px 11px; margin-bottom: 7px;">
        <div style="flex: 1; min-width: 170px;">
          <div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap;">
            <code style="color: #38BDF8; font-weight: 800; font-size: 0.84rem; background: rgba(56, 189, 248, 0.12); padding: 2px 7px; border-radius: 5px;">${skuSafe}</code>
            ${adIdBadge}
            ${varBadge}
            <span class="sonic-row-choice-pill" style="display: none; font-size: 0.68rem; font-weight: 800; padding: 2px 7px; border-radius: 999px;"></span>
          </div>
          <div style="font-size: 0.78rem; color: #CBD5E1; margin-top: 3px; line-height: 1.35;">${shortTitle}</div>
        </div>
        <div style="display: flex; gap: 6px; align-items: center;">
          <button type="button" class="sonic-choice-btn" data-sku="${skuSafe}" data-choice="revenda" onclick="sonicSetSkuStockType('${approvalId}', '${skuSafe}', 'revenda', this)" style="background: rgba(30, 41, 59, 0.9); border: 1px solid rgba(56, 189, 248, 0.4); color: #7DD3FC; font-weight: 700; font-size: 0.78rem; padding: 6px 12px; border-radius: 6px; cursor: pointer; transition: all 0.15s;">
            Revenda
          </button>
          <button type="button" class="sonic-choice-btn" data-sku="${skuSafe}" data-choice="fabricacao" onclick="sonicSetSkuStockType('${approvalId}', '${skuSafe}', 'fabricacao', this)" style="background: rgba(30, 41, 59, 0.9); border: 1px solid rgba(251, 191, 36, 0.4); color: #FDE68A; font-weight: 700; font-size: 0.78rem; padding: 6px 12px; border-radius: 6px; cursor: pointer; transition: all 0.15s;">
            Fabricação
          </button>
        </div>
      </div>
    `;
  }).join('');

  const reusedBannerHtml = reusedSkus.length > 0 ? `
    <div style="font-size: 0.75rem; color: #A7F3D0; background: rgba(16, 185, 129, 0.1); border: 1px solid rgba(16, 185, 129, 0.28); border-radius: 6px; padding: 6px 9px; margin-bottom: 8px;">
      ♻️ Reaproveitado automaticamente do histórico: ${reusedSkus.map(r => `<code>${escapeHtml(r.sku)}</code> (${r.tipo_estoque === 'fabricacao' ? 'Fabricação' : 'Revenda'})`).join(', ')}
    </div>
  ` : '';

  return `
    <div class="chat-approval-card sonic-stock-card" id="card-${approvalId}" data-approval-id="${approvalId}" data-total="${total}" style="border-left: 4px solid #F59E0B; background: rgba(15, 23, 42, 0.96); border: 1px solid rgba(245, 158, 11, 0.42); border-radius: 12px; padding: 14px; margin-top: 8px; box-shadow: 0 6px 18px rgba(0,0,0,0.38);">
      <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 8px; flex-wrap: wrap; gap: 6px;">
        <div style="font-size: 0.75rem; font-weight: 800; color: #FBBF24; letter-spacing: 0.04em; display: flex; align-items: center; gap: 6px;">
          <span>✋</span> AGUARDANDO VOCÊ &bull; SONIC (IMPORTADOR SHOPEE)
        </div>
        <span class="sonic-status-badge" style="font-size: 0.68rem; font-weight: 800; background: #F59E0B; color: #000; padding: 2px 8px; border-radius: 999px;">AGUARDANDO VOCÊ</span>
      </div>

      <div style="font-size: 0.94rem; font-weight: 800; color: #F8FAFC; margin-bottom: 6px;">
        Estes produtos são de revenda ou fabricação?
      </div>

      <div style="font-size: 0.76rem; color: #94A3B8; background: rgba(0,0,0,0.28); border-radius: 7px; padding: 7px 10px; margin-bottom: 10px; line-height: 1.45;">
        <div>• <strong style="color: #7DD3FC;">Revenda:</strong> Depósito = <code>sankhya - ESTOQUE REVENDA</code> &bull; Vendido de forma diversa = <code>Não</code></div>
        <div>• <strong style="color: #FDE68A;">Fabricação:</strong> Depósito = <code>sankhya - FABRICACAO</code> &bull; Vendido de forma diversa = <code>Sim</code></div>
      </div>

      ${reusedBannerHtml}
      ${batchBarHtml}

      <div class="sonic-sku-list" style="max-height: 280px; overflow-y: auto; padding-right: 2px;">
        ${rowsHtml}
      </div>

      <div class="sonic-card-footer" style="display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; margin-top: 10px; padding-top: 10px; border-top: 1px solid rgba(148, 163, 184, 0.18);">
        <span class="sonic-progress-text" id="sonic-prog-${approvalId}" style="font-size: 0.78rem; color: #FBBF24; font-weight: 700;">
          Respondidos: 0 de ${total} SKU(s)
        </span>
        <button type="button" class="sonic-confirm-btn" id="sonic-confirm-${approvalId}" disabled onclick="sonicSubmitStockType('${approvalId}', this)" style="background: #10B981; border: 1px solid #059669; color: #fff; font-weight: 800; font-size: 0.82rem; padding: 8px 16px; border-radius: 7px; opacity: 0.45; cursor: not-allowed; transition: all 0.15s;">
          ✅ Confirmar e Importar no Magis5
        </button>
      </div>
    </div>
  `;
}

function createSonicStockTypeApproval({ items = [], reusedSkus = [], options = {} }) {
  const approvalId = `approval_sonic_stock_${Date.now()}`;
  const roomApprovalId = `room_${approvalId}`;
  const extraHtml = buildSonicStockQuestionCardHtml(approvalId, items, reusedSkus);
  const skuListStr = items.map(i => i.sku).join(', ');
  const nowIso = new Date().toISOString();

  pendingSonicApprovals.set(approvalId, {
    approvalId,
    roomApprovalId,
    items,
    reusedSkus,
    options,
    createdAt: nowIso
  });

  currentAgent = 'agent5';
  agentStatus = 'waiting_user';
  agentTelemetry.currentAgent = 'agent5';
  agentTelemetry.status = 'waiting_user';
  agentTelemetry.currentSku = items[0]?.sku || options.sku || null;
  agentTelemetry.currentStep = 'Aguardando você';
  agentTelemetry.stepDetail = `Estes produtos são de revenda ou fabricação? (${skuListStr})`;
  if (!agentTelemetry.history.agent5) agentTelemetry.history.agent5 = {};
  agentTelemetry.history.agent5.status = 'waiting_user';
  agentTelemetry.history.agent5.lastRun = nowIso;
  agentTelemetry.history.agent5.lastAction = `Aguardando escolha Revenda/Fabricação (${skuListStr})`;

  const msgContent = `✋ **Sonic reportando:** Antes de importar no Magis5, preciso confirmar o tipo de estoque de **${items.length} produto(s)** (\`${skuListStr}\`). Estes produtos são de **revenda** ou **fabricação**?`;

  try {
    chatRepo.saveMessage({
      id: approvalId,
      agentId: 'agent5',
      role: 'agent',
      senderId: 'agent5',
      type: 'approval',
      content: msgContent,
      metadata: {
        extraHtml,
        approvalState: 'pendente',
        isPipelineCheckpoint: true,
        isSonicStockCheckpoint: true,
        approvalId,
        items,
        reusedSkus,
        sku: items[0]?.sku || null,
        senderId: 'agent5',
        stageState: 'waiting_user',
        startedAt: nowIso
      },
      status: 'respondida'
    });

    chatRepo.saveMessage({
      id: roomApprovalId,
      agentId: 'group_room',
      role: 'agent',
      senderId: 'agent5',
      type: 'approval',
      content: msgContent,
      metadata: {
        extraHtml,
        approvalState: 'pendente',
        isPipelineCheckpoint: true,
        isSonicStockCheckpoint: true,
        approvalId,
        items,
        reusedSkus,
        sku: items[0]?.sku || null,
        senderId: 'agent5',
        stageState: 'waiting_user',
        startedAt: nowIso
      },
      status: 'respondida'
    });
  } catch (err) {
    console.warn('Erro ao salvar card de pergunta do Sonic no SQLite:', err.message);
  }

  eventBus.emitEvent({
    agentId: 'agent5',
    type: 'approval_pending',
    priority: 'URGENT',
    sku: items[0]?.sku || null,
    messageId: approvalId,
    title: 'Sonic • Importador Shopee',
    text: `Sonic aguardando você: Estes produtos (${skuListStr}) são de revenda ou fabricação?`
  });

  addLog(`✋ [SONIC AGUARDANDO VOCÊ] Pergunta enviada no chat para ${items.length} SKU(s): ${skuListStr}`);
  return { approvalId, roomApprovalId, items };
}

function startInProcessTask() {
  if (activeInProcessAbortController && !activeInProcessAbortController.signal.aborted) {
    try {
      activeInProcessAbortController.abort(new Error('Nova tarefa iniciada'));
    } catch {}
  }
  activeInProcessAbortController = new AbortController();
  return activeInProcessAbortController.signal;
}

function isPidAlive(pid) {
  if (!pid || !Number.isInteger(Number(pid))) return false;
  try {
    process.kill(Number(pid), 0);
    return true;
  } catch {
    return false;
  }
}

function stopCurrentAgent(options = {}) {
  const killedPids = [];
  const cancelledTasks = [];

  if (currentProcess) {
    const childRef = currentProcess;
    childRef.__stoppedByOperator = true;
    const pid = childRef.pid;
    const targetAgent = currentAgent || agentTelemetry.currentAgent || 'agent';
    addLog(`⚠️ Solicitada interrupção imediata da atividade do ${targetAgent} (PID: ${pid})...`, 'stderr');

    // No Windows, encerra toda a árvore de subprocessos (Node, Playwright, Chromium, etc) sem shell
    if (process.platform === 'win32' && pid && Number.isInteger(Number(pid))) {
      try {
        execFileSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
      } catch {}
    }

    try {
      childRef.kill('SIGKILL');
    } catch (e) {
      // Processo já pode ter sido encerrado pelo taskkill
    }

    if (pid && !isPidAlive(pid)) {
      killedPids.push(Number(pid));
    } else if (pid) {
      killedPids.push(Number(pid));
    }

    currentProcess = null;
    currentAgent = null;
    releaseAgentLock();

    const nowIso = new Date().toISOString();
    if (agentTelemetry.startTime) {
      agentTelemetry.elapsedSeconds = Math.round((Date.now() - agentTelemetry.startTime) / 1000);
    }
    agentStatus = 'interrupted';
    agentTelemetry.status = 'interrupted';
    agentTelemetry.currentAgent = targetAgent;
    agentTelemetry.currentStep = 'Interrompido pelo operador';
    agentTelemetry.stepDetail = 'Atividade encerrada manualmente pelo operador.';

    if (agentTelemetry.history[targetAgent]) {
      agentTelemetry.history[targetAgent].status = 'interrupted';
      agentTelemetry.history[targetAgent].lastRun = nowIso;
      agentTelemetry.history[targetAgent].lastAction = 'Interrompido pelo operador';
    }

    try {
      recordExecution({
        agentId: targetAgent,
        status: 'interrupted',
        summary: `Interrompido pelo operador (${agentTelemetry.currentSku ? 'SKU ' + agentTelemetry.currentSku : 'Manual'})`,
        durationSeconds: agentTelemetry.elapsedSeconds || 0,
        skus: agentTelemetry.currentSku ? [agentTelemetry.currentSku] : [],
        details: ['Execução interrompida manualmente pelo operador.']
      });
    } catch {}

    cancelledTasks.push(`agent:${targetAgent}`);
    addLog(`🛑 Atividade do ${targetAgent} (PID ${pid}) interrompida pelo operador. Recursos liberados.`, 'stdout');
  }

  // Cancela tarefas em processo (ex: preparação de Código ALL, geração em memória)
  if (activeInProcessAbortController && !activeInProcessAbortController.signal.aborted) {
    try {
      activeInProcessAbortController.abort(new Error('Interrompido pelo operador'));
    } catch {}
    activeInProcessAbortController = null;
    cancelledTasks.push('in_process_task');
    if (agentTelemetry.status === 'running') {
      agentStatus = 'interrupted';
      agentTelemetry.status = 'interrupted';
      agentTelemetry.currentStep = 'Interrompido pelo operador';
      agentTelemetry.stepDetail = 'Tarefa em processo interrompida pelo operador.';
    }
  }

  // Cancela esteira em lote ou checkpoints pendentes ("Aguardando você")
  if (pipelineRunner.isPipelineRunning() || pipelineRunner.hasPendingApprovals()) {
    pipelineRunner.cancelPipeline({ silent: Boolean(options.silentPipelineMessage) });
    cancelledTasks.push('pipeline');
  }

  // Cancela cards pendentes de "Aguardando você" fora do loop principal (ex: confirmação de títulos Código ALL ou escolha de estrutura)
  if (pendingEstrutura1Approvals.size > 0) {
    for (const appId of Array.from(pendingEstrutura1Approvals)) {
      pendingEstrutura1Approvals.delete(appId);
      cancelledApprovalIds.add(appId);
      try {
        eventBus.resolveEvent(appId);
        chatRepo.updateApproval(appId, {
          decision: 'cancelado',
          metadata: { cancelledByOperator: true }
        });
        chatRepo.updateMessage(appId, {
          status: 'respondida',
          metadata: {
            stageState: 'interrupted',
            cancelledByOperator: true,
            extraHtml: `
              <div class="chat-approval-card" style="border-left: 4px solid #94A3B8; background: rgba(15, 23, 42, 0.85); border: 1px solid rgba(148, 163, 184, 0.35); border-radius: 10px; padding: 10px 12px; margin-top: 6px; color: #CBD5E1; font-size: 0.82rem;">
                ⏹️ <strong>Interrompido pelo operador</strong> — Esta etapa "Aguardando você" foi encerrada manualmente.
              </div>
            `
          }
        });
      } catch {}
    }
    cancelledTasks.push('waiting_user_card');
  }

  // Cancela cards pendentes do Sonic ("Aguardando você" - Revenda vs. Fabricação)
  if (pendingSonicApprovals.size > 0 || (agentStatus === 'waiting_user' && currentAgent === 'agent5')) {
    const nowIso = new Date().toISOString();
    for (const [appId, pending] of Array.from(pendingSonicApprovals.entries())) {
      pendingSonicApprovals.delete(appId);
      cancelledApprovalIds.add(appId);
      if (pending.roomApprovalId) cancelledApprovalIds.add(pending.roomApprovalId);

      const interruptedHtml = `
        <div class="chat-approval-card" style="border-left: 4px solid #94A3B8; background: rgba(15, 23, 42, 0.85); border: 1px solid rgba(148, 163, 184, 0.35); border-radius: 10px; padding: 10px 12px; margin-top: 6px; color: #CBD5E1; font-size: 0.82rem;">
          ⏹️ <strong>Interrompido pelo operador</strong> — A pergunta de tipo de estoque (Revenda / Fabricação) foi encerrada manualmente. Nenhuma importação foi realizada.
        </div>
      `;

      try {
        eventBus.resolveEvent(appId);
        for (const msgId of [appId, pending.roomApprovalId].filter(Boolean)) {
          chatRepo.updateApproval(msgId, {
            decision: 'cancelado',
            metadata: { cancelledByOperator: true }
          });
          chatRepo.updateMessage(msgId, {
            status: 'respondida',
            metadata: {
              stageState: 'interrupted',
              cancelledByOperator: true,
              extraHtml: interruptedHtml
            }
          });
        }
      } catch {}
    }

    currentAgent = null;
    agentStatus = 'interrupted';
    agentTelemetry.status = 'interrupted';
    agentTelemetry.currentAgent = 'agent5';
    agentTelemetry.currentStep = 'Interrompido pelo operador';
    agentTelemetry.stepDetail = 'Espera de escolha (Revenda / Fabricação) cancelada manualmente.';
    if (agentTelemetry.history.agent5) {
      agentTelemetry.history.agent5.status = 'interrupted';
      agentTelemetry.history.agent5.lastRun = nowIso;
      agentTelemetry.history.agent5.lastAction = 'Interrompido pelo operador (Aguardando você cancelado)';
    }
    cancelledTasks.push('sonic_waiting_user');
    addLog(`🛑 [SONIC] Etapa "Aguardando você" (Revenda vs. Fabricação) cancelada pelo operador. Fila liberada.`, 'stdout');
  }

  // Limpa solicitações de preço D1 pendentes
  if (pendingPriceRequests.size > 0) {
    pendingPriceRequests.clear();
    cancelledTasks.push('price_requests');
  }

  // Reseta estado da Sala dos Agentes se estava em discussão
  try {
    const roomState = chatRepo.getRoomState('group_room');
    if (roomState && (roomState.status === 'discussing' || roomState.status === 'paused')) {
      chatRepo.updateRoomState('group_room', { status: 'idle', currentRound: 0 });
      cancelledTasks.push('room_discussion');
    }
  } catch {}

  pipelineRunner.releaseBrowserMutex();
  releaseAgentLock();

  const stopped = killedPids.length > 0 || cancelledTasks.length > 0;
  return {
    stopped,
    killedPids,
    cancelledTasks
  };
}

async function waitForAgentAvailable(timeoutMs = 4000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const existingLock = isAgentLocked();
    if (!currentProcess && !existingLock) {
      return true;
    }
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  return false;
}

async function startAgent(rawAgentId, rawOptions = {}) {
  // Validação estrita de entrada (lança ValidationError 400 sem ecoar o valor inválido)
  const options = validateAgentOptions(rawAgentId, rawOptions, UPLOADS_DIR);
  const agentId = (rawAgentId === 'agent1b' || rawAgentId === 'leonardo') ? 'agent6' : rawAgentId;

  // Garantia contra execução em ambiente Vercel / AWS Lambda
  const isVercelServerless = Boolean(
    process.env.VERCEL ||
    process.env.AWS_LAMBDA_FUNCTION_NAME ||
    process.cwd().startsWith('/var/task') ||
    __dirname.startsWith('/var/task')
  );
  if (isVercelServerless) {
    throw new Error('Os agentes de RPA não rodam na Vercel. Use o servidor local/VPS.');
  }

  // Grace period para aguardar processo anterior finalizar (evita rejeição no avanço entre etapas)
  let existingLock = isAgentLocked();
  if (currentProcess || existingLock) {
    const waitTime = options.fromPipeline ? 30000 : 5000;
    await waitForAgentAvailable(waitTime);
    existingLock = isAgentLocked();
    if (currentProcess || existingLock) {
      const runningId = currentAgent || existingLock?.agentId || 'agente';
      const busyErr = new Error(`Um agente já está em execução (${runningId}). Aguarde a finalização ou interrompa antes.`);
      busyErr.statusCode = 409;
      throw busyErr;
    }
  }

  // Se a esteira estiver em andamento na Sala dos Agentes e o agente solicitado concorrer por navegador (RPA / Playwright)
  if (!options.fromPipeline && pipelineRunner.isPipelineRunning()) {
    if (pipelineRunner.isBrowserResourceLocked() && (agentId === 'agent3' || agentId === 'agent5' || (agentId === 'agent0' && options.action === 'login'))) {
      const busyErr = new Error(`O robô do ${agentId.toUpperCase()} está atualmente ocupado executando uma etapa da esteira na Sala dos Agentes. Aguarde a finalização da esteira para executar individualmente.`);
      busyErr.statusCode = 409;
      throw busyErr;
    }
  }

  currentAgentOptions = { ...options };
  logBuffer.length = 0; // Limpa logs anteriores
  currentAgent = agentId;
  agentStatus = 'running';

  agentTelemetry.currentAgent = agentId;
  agentTelemetry.status = 'running';
  agentTelemetry.lastError = null;
  agentTelemetry.lastStderrLines = [];
  agentTelemetry.agent0Result = null;
  agentTelemetry.agent1Result = null;
  agentTelemetry.agent2Result = null;
  agentTelemetry.startTime = Date.now();
  agentTelemetry.elapsedSeconds = 0;
  agentTelemetry.currentSku = options.sku || null;
  agentTelemetry.currentStep = `Iniciando ${agentId.toUpperCase()}...`;
  agentTelemetry.stepDetail = 'Carregando dependências e ambiente de execução...';
  agentTelemetry.progress = { current: 0, total: options.limit ? parseInt(options.limit, 10) : 0 };
  if (!agentTelemetry.history[agentId]) agentTelemetry.history[agentId] = {};
  agentTelemetry.history[agentId].lastRun = new Date().toISOString();
  agentTelemetry.history[agentId].status = 'running';

  const cmd = process.execPath;
  let args = [];
  let cwd = __dirname;
  const effectiveInput = options.inputFile || resolveActiveSpreadsheet();

  if (agentId === 'agent1') {
    cwd = SCRAPER_DIR;
    const action = options.action || 'auto';
    const inputFile = effectiveInput;
    const isExcel = inputFile && /\.(xlsx?)$/i.test(inputFile);

    if (options.sku || options.skus) {
      const skusVal = Array.isArray(options.skus) 
        ? options.skus.join(',') 
        : String(options.sku || '').trim();
      const splitted = (Array.isArray(options.skus) ? options.skus : skusVal.split(/[,;\s]+/))
        .map(s => s.trim().toUpperCase())
        .filter(Boolean);
      agentTelemetry.lastAgent1Skus = splitted;
      args = ['scraper.mjs', '--sku', skusVal];
      if (options.collection) {
        args.push('--collection', options.collection);
      }
      if (options.retryErrors) {
        args.push('--retry-errors');
      }
    } else if (action === 'auto') {
      args = ['pipeline_agent1.mjs'];
      if (inputFile) args.push('--input', inputFile);
      if (options.color && options.color !== 'TODAS') {
        args.push('--color', options.color);
      }
      if (options.collection) {
        args.push('--collection', options.collection);
      }
      if (options.limit) {
        args.push('--limit', String(options.limit));
      }
      if (options.retryErrors) {
        args.push('--retry-errors');
      }
    } else if (action === 'extract') {
      args = ['create_lote.mjs'];
      if (inputFile) args.push('--input', inputFile);
      if (options.color && options.color !== 'TODAS') {
        args.push('--color', options.color);
      }
      if (options.collection) {
        args.push('--collection', options.collection);
      }
      if (options.limit) {
        args.push('--limit', String(options.limit));
      }
    } else if (action === 'scraper') {
      args = ['scraper.mjs'];
      if (inputFile && !isExcel) args.push('--input', inputFile);
      if (options.collection) {
        args.push('--collection', options.collection);
      }
      if (options.limit) {
        args.push('--limit', String(options.limit));
      }
      if (options.retryErrors) {
        args.push('--retry-errors');
      }
    } else if (action === 'restore-all') {
      args = ['restore_all_physical_folders.mjs'];
    } else {
      // Padrão ou 'restore'
      args = ['restore_original_images.mjs'];
      if (inputFile && !isExcel) args.push('--input', inputFile);
      if (options.limit) {
        args.push('--limit', String(options.limit));
      }
    }
  } else if (agentId === 'agent2') {
    cwd = __dirname;
    args = ['enricher.mjs'];
    const inputFile = effectiveInput;
    if (inputFile) {
      let fullPath = path.resolve(inputFile);
      if (/\.(xlsx?)$/i.test(fullPath)) {
        const lotePath = path.resolve(SCRAPER_DIR, 'lote_d1fae5.csv');
        if (!fs.existsSync(lotePath) || options.forceExtract) {
          try {
            const script = path.join(SCRAPER_DIR, 'create_lote.mjs');
            execFileSync(process.execPath, [script, '--input', fullPath, '--output', lotePath, '--color', 'TODAS'], { cwd: SCRAPER_DIR });
            addLog(`⚡ [LOTE SINCRONIZADO] Planilha ${path.basename(fullPath)} extraída para ${path.basename(lotePath)} (todos os produtos).`);
          } catch (e) {
            console.error('Erro ao extrair lote para Agente 2:', e.message);
          }
        }
        if (fs.existsSync(lotePath)) {
          fullPath = lotePath;
        }
      }
      args.push('--input', fullPath);
      addLog(`📄 [AGENTE 2] Vinculado ao lote: ${path.basename(fullPath)}`);
    }
    let chosenModel = options.model || agent2ActiveModel || 'gemini-flash-lite-latest';
    const qCheck = isModelBlocked(chosenModel);
    if (qCheck.blocked) {
      const fallback = chosenModel === 'gemini-flash-lite-latest' ? 'groq' : 'gemini-flash-lite-latest';
      addLog(`⚠️ Modelo '${chosenModel}' atingiu o limite de cota diária até ${formatResetTime(qCheck.resetAt)}. Alternando automaticamente para '${fallback}'.`);
      chosenModel = fallback;
    }
    args.push('--model', chosenModel);
    agent2ActiveModel = chosenModel;
    agentTelemetry.history.agent2.lastModel = chosenModel;
    if (options.limit) {
      args.push('--limit', String(options.limit));
    }
    if (options.batch) {
      args.push('--batch', String(options.batch));
    }
    if (options.force) {
      args.push('--force');
    }
    if (options.sku) {
      args.push('--sku', options.sku);
      if (options.force !== false && !args.includes('--force')) {
        args.push('--force');
      }
    }
  } else if (agentId === 'agent3') {
    cwd = RPA_DIR;
    if (options.action === 'fix-drafts' || options.fixDrafts) {
      args = ['fix_drafts_runner.mjs'];
      if (options.onlyFusion) {
        args.push('--only-fusion');
      }
      if (options.sku) {
        args.push('--sku', options.sku);
      }
      if (options.limit) {
        args.push('--limit', String(options.limit));
      }
      if (options.headed) {
        args.push('--headed');
      }
      if (options.publish) {
        args.push('--publish');
      } else {
        args.push('--dry-run');
      }
      addLog(`🔧 [AGENTE 3] Iniciando Correção de Variações em Rascunhos Magis5${options.onlyFusion ? ' (Exclusivo FUSION)' : ''}...`);
    } else {
      args = ['src/runner.mjs'];
      const inputFile = (options.sku && !options.inputFile) ? null : effectiveInput;
      if (inputFile) {
        let fullPath = path.resolve(inputFile);
        if (/\.(xlsx?)$/i.test(fullPath)) {
          const lotePath = path.resolve(SCRAPER_DIR, 'lote_d1fae5.csv');
          try {
            const script = path.join(SCRAPER_DIR, 'create_lote.mjs');
            execFileSync(process.execPath, [script, '--input', fullPath, '--output', lotePath], { cwd: SCRAPER_DIR });
            addLog(`⚡ [LOTE SINCRONIZADO] Planilha ${path.basename(fullPath)} extraída para ${path.basename(lotePath)}.`);
          } catch (e) {
            console.error('Erro ao extrair lote para Agente 3:', e.message);
          }
          if (fs.existsSync(lotePath)) {
            fullPath = lotePath;
          }
        }
        args.push('--input', fullPath);
        addLog(`📄 [AGENTE 3] Publicando produtos do lote: ${path.basename(fullPath)}`);
      }
      if (options.dryRun) {
        args.push('--dry-run');
      } else {
        args.push('--publish');
      }
      if (options.limit) {
        args.push('--limit', String(options.limit));
      }
      if (options.headed) {
        args.push('--headed');
      }
      if (options.sku) {
        args.push('--sku', options.sku);
      }
    }
  } else if (agentId === 'agent0') {
    agentTelemetry.agent0Result = null;
    agentTelemetry.agent0Options = {
      action: options.action || null,
      collection: options.collection || null,
      filterFull: options.filterFull || 'all',
      skus: Array.isArray(options.skus) && options.skus.length > 0
        ? options.skus
        : (options.sku ? String(options.sku).split(/[\s,;]+/).filter(Boolean) : []),
    };
    cwd = SANKHYA_DIR;
    args = ['src/runner.mjs'];
    if (options.action === 'login') {
      args.push('--only-login');
    }
    if (options.collection) {
      args.push('--collection', options.collection);
    }
    if (options.filterFull) {
      args.push('--filter-full', options.filterFull);
    }
    if (options.skus && Array.isArray(options.skus) && options.skus.length > 0) {
      args.push('--skus', options.skus.join(','));
    } else if (options.sku) {
      args.push('--sku', options.sku);
    } else if (!options.action && !options.collection) {
      const DEFAULT_SANKHYA_SKUS = [
        'C02846BL_FULL',
        'C02849BL_FULL',
        'C02830_FULL',
        'C02830BL_FULL',
        'C02824_FULL',
        'C02829_FULL'
      ];
      args.push('--skus', DEFAULT_SANKHYA_SKUS.join(','));
    }
    if (options.headless) {
      args.push('--headless');
    }
    agentTelemetry.currentStep = 'Iniciando Sankhya Scout';
    agentTelemetry.stepDetail = 'Abrindo navegador e conectando ao Sankhya Web...';
  } else if (agentId === 'agent4') {
    cwd = path.resolve(__dirname, '../agent4-diagnostician');
    args = ['pipeline_reporter.mjs'];
  } else if (agentId === 'agent6') {
    agentTelemetry.agent6Result = null;
    agentTelemetry.agent6AiResult = null;
    const hasTargetSkus = Boolean(options.sku || (Array.isArray(options.skus) && options.skus.length > 0));
    if (options.action === 'restore' || options.restore) {
      cwd = SCRAPER_DIR;
      args = ['restore_original_images.mjs'];
      if (options.skus && Array.isArray(options.skus) && options.skus.length > 0) {
        args.push('--sku', options.skus.join(','));
      } else if (options.sku) {
        args.push('--sku', options.sku);
      }
      agentTelemetry.currentStep = 'Restaurando Fotos Originais';
      agentTelemetry.stepDetail = 'Copiando fotos intactas do backup local originals/...';
      addLog(`🔄 [LEONARDO DA VINCI] Restaurando imagens originais${options.sku ? ` | SKU(s): ${options.sku}` : ' (todos os SKUs)'}...`);
    } else if (options.rpa || options.mode === 'chatgpt-rpa' || (hasTargetSkus && !options.onlySharp)) {
      cwd = AGENT6_DIR;
      args = ['src/runner.mjs'];
      if (options.skus && Array.isArray(options.skus) && options.skus.length > 0) {
        args.push('--skus', options.skus.join(','));
      } else if (options.sku) {
        args.push('--skus', options.sku);
      }
      if (options.dryRun) {
        args.push('--dry-run');
      }
      if (options.force) {
        args.push('--force');
      }
      args.push('--variations', String(options.variations || 1));
      if (options.maxImages) {
        args.push('--max-images', String(options.maxImages));
      }
      args.push('--rpa');
      if (options.headless) {
        args.push('--headless');
      }
      agentTelemetry.currentStep = 'Estúdio & Foto Ambientada IA';
      agentTelemetry.stepDetail = `Tratando fotos 1200x1200 e criando foto ambientada para ${options.sku || (options.skus || []).join(', ')}...`;
      addLog(`🎨 [LEONARDO DA VINCI] Estúdio Sharp + Foto Ambientada IA (ChatGPT Web)${options.sku ? ` | SKU(s): ${options.sku}` : ''}...`);
    } else {
      cwd = SCRAPER_DIR;
      args = ['enhance_all.mjs'];
      if (options.skus && Array.isArray(options.skus) && options.skus.length > 0) {
        args.push('--sku', options.skus.join(','));
      } else if (options.sku) {
        args.push('--sku', options.sku);
      } else if (!options.all && fs.existsSync(CSV_PATH)) {
        args.push('--input', CSV_PATH);
      }
      if (options.limit) {
        args.push('--limit', String(options.limit));
      }
      if (options.profile) {
        args.push('--profile', options.profile);
      }
      if (options.force) {
        args.push('--force');
      }
      agentTelemetry.currentStep = 'Estúdio Sharp (1200x1200)';
      agentTelemetry.stepDetail = `Aplicando nitidez, contraste e MozJPEG 92%${options.sku ? ` em ${options.sku}` : ''}...`;
      addLog(`🎨 [LEONARDO DA VINCI] Estúdio & Realismo (Sharp 1200x1200)${options.sku ? ` | SKU(s): ${options.sku}` : ''}${options.limit ? ` | Limite: ${options.limit}` : ''}...`);
    }
  } else if (agentId === 'agent5' || agentId === 'agent-import') {
    agentTelemetry.agent5NeedStockType = null;
    agentTelemetry.agent5ConfirmedAds = [];
    agentTelemetry.agent5Result = null;

    const isPureSync = Boolean(
      options.sync &&
      !options.import &&
      !options.all &&
      !options.single &&
      !options.ids &&
      !options.sku &&
      !options.skus &&
      !options.lastAgent3
    );

    if (!isPureSync) {
      if (!options.stockTypes) options.stockTypes = {};
      const candidateTokens = [];

      if (Array.isArray(options.skus) && options.skus.length > 0) {
        candidateTokens.push(...options.skus.map(s => String(s).trim().toUpperCase()).filter(Boolean));
      } else if (options.sku) {
        candidateTokens.push(
          ...String(options.sku)
            .split(/[,;\s]+/)
            .map(s => s.trim().toUpperCase())
            .filter(Boolean)
        );
      } else if (options.lastAgent3) {
        const lastSkuAg3 = agentTelemetry.history?.agent3?.lastSku || null;
        if (lastSkuAg3) candidateTokens.push(String(lastSkuAg3).trim().toUpperCase());
      } else if (options.ids || options.single) {
        const rawIds = String(options.ids || options.single || '')
          .split(/[,;\s]+/)
          .map(s => s.trim())
          .filter(Boolean);
        for (const adId of rawIds) {
          const hit = lookupSonicProductEntry(adId);
          if (hit) candidateTokens.push(hit.sku);
        }
      }

      const pendingItems = [];
      const reusedSkus = [];

      for (const token of Array.from(new Set(candidateTokens))) {
        const entry = lookupSonicProductEntry(token);
        const canonicalSku = entry ? entry.sku : token;
        const explicitDecision =
          options.stockTypes[canonicalSku] ||
          options.stockTypes[token] ||
          (entry?.shopeeAdId ? options.stockTypes[String(entry.shopeeAdId).toUpperCase()] : null) ||
          options.stockTypes['*'] ||
          options.stockTypes['ALL'] ||
          null;

        if (explicitDecision) {
          options.stockTypes[canonicalSku] = explicitDecision;
          continue;
        }

        if (!options.forceAsk && entry?.savedTipoEstoque) {
          options.stockTypes[canonicalSku] = entry.savedTipoEstoque;
          reusedSkus.push({
            sku: canonicalSku,
            tipo_estoque: entry.savedTipoEstoque,
            title: entry.title || canonicalSku
          });
          continue;
        }

        pendingItems.push({
          sku: canonicalSku,
          title: entry?.title || canonicalSku,
          shopeeAdId: entry?.shopeeAdId || null,
          variationsCount: entry?.variationsCount || 1
        });
      }

      if (pendingItems.length > 0) {
        const approval = createSonicStockTypeApproval({
          items: pendingItems,
          reusedSkus,
          options
        });
        return {
          status: 'waiting_user',
          agent: 'agent5',
          approvalId: approval.approvalId,
          items: pendingItems,
          options
        };
      }

      if (reusedSkus.length > 0) {
        const reuseSummary = reusedSkus
          .map(r => `\`${r.sku}\` (${r.tipo_estoque === 'fabricacao' ? 'Fabricação' : 'Revenda'})`)
          .join(', ');
        addLog(`♻️ [SONIC CACHE] Reaproveitando tipo_estoque salvo para: ${reuseSummary}`);
        try {
          const reuseMsg = `♻️ **Sonic reportando:** Reaproveitando o tipo de estoque salvo anteriormente para ${reuseSummary} sem perguntar novamente.`;
          chatRepo.saveMessage({
            id: `ag5_reuse_${Date.now()}`,
            agentId: 'agent5',
            role: 'agent',
            senderId: 'agent5',
            type: 'status',
            content: reuseMsg,
            status: 'respondida'
          });
        } catch {}
      }
    }

    cwd = IMPORT_DIR;
    args = ['src/runner.mjs'];
    if (options.channel) {
      args.push('--channel', options.channel);
    }
    if (options.sync) {
      args.push('--sync');
    }
    if (options.import) {
      args.push('--import');
    }
    if (options.all) {
      args.push('--all');
    }
    if (options.dryRun) {
      args.push('--dry-run');
    }
    if (options.headed) {
      args.push('--headed');
    }
    if (options.ids) {
      args.push('--ids', options.ids);
    } else if (options.single) {
      args.push('--single', options.single);
    }
    if (options.sku) {
      args.push('--sku', options.sku);
    }
    if (options.lastAgent3) {
      args.push('--last-agent3');
    }
    if (options.stockTypes && Object.keys(options.stockTypes).length > 0) {
      args.push('--stock-types', JSON.stringify(options.stockTypes));
    }
    if (options.forceAsk) {
      args.push('--force-ask');
    }
    if (options.skipDownload) {
      args.push('--skip-download');
    }
    addLog(`📦 [AGENTE 5] Importador Shopee Magis5 (${options.channel || 'filial'})${options.ids ? ` | IDs: ${options.ids}` : options.single ? ` | ID: ${options.single}` : ''}${options.sku ? ` | SKU: ${options.sku}` : ''}${options.lastAgent3 ? ' | Último SKU do Agente 3' : ''}...`);
  } else if (agentId === 'sync-report') {
    cwd = __dirname;
    args = ['report.mjs'];
  } else {
    throw new ValidationError('Agente inválido.');
  }

  const cleanArgs = args.map(arg => String(arg));

  addLog(`🚀 Iniciando ${agentId.toUpperCase()}: node ${cleanArgs.join(' ')}`);
  addLog(`📂 Diretório de trabalho: ${cwd}`);

  const child = spawn(cmd, cleanArgs, {
    cwd,
    shell: false,
    env: { ...process.env, FORCE_COLOR: '1', CALLED_FROM_SERVER: '1' }
  });

  currentProcess = child;
  if (child.pid) {
    acquireAgentLock(agentId, child.pid);
  }

  const regAg = roomOrchestrator.AGENTS_REGISTRY[agentId];
  const agName = regAg ? regAg.name : agentId.toUpperCase();
  eventBus.emitEvent({
    agentId,
    type: 'manual_agent_started',
    priority: 'NORMAL',
    sku: options.sku || null,
    title: agName,
    text: `${agName.split('•')[0].trim()}: iniciou tarefa${options.sku ? ` para SKU ${options.sku}` : ''}`
  });

  child.stdout.on('data', (data) => {
    const text = data.toString();
    addLog(text, 'stdout');
    process.stdout.write(`[${agentId}] ${text}`);

    // Telemetria em tempo real das etapas
    const lines = text.split('\n');
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) continue;

      const progMatch = line.match(/\[(\d+)\/(\d+)\]/);
      if (progMatch) {
        agentTelemetry.progress = { current: parseInt(progMatch[1], 10), total: parseInt(progMatch[2], 10) };
      }

      const skuMatch = line.match(/Processando Produto:\s*\[([^\]]+)\]/i) || line.match(/Filtro SKU:\s*([A-Za-z0-9_-]+)/i);
      if (skuMatch) {
        agentTelemetry.currentSku = skuMatch[1];
        if (agentId === 'agent3') agentTelemetry.history.agent3.lastSku = skuMatch[1];
      }

      if (line.includes('Navegando para tela de criação')) {
        agentTelemetry.currentStep = 'Navegação Magis5';
        agentTelemetry.stepDetail = 'Abrindo formulário de criação Shopee';
      } else if (line.includes('Selecionando Marketplace Shopee')) {
        agentTelemetry.currentStep = 'Seleção de Canal';
        agentTelemetry.stepDetail = 'Definindo Marketplace Shopee';
      } else if (line.includes('Preenchendo campos do anúncio')) {
        agentTelemetry.currentStep = 'Dados Gerais & SEO';
        agentTelemetry.stepDetail = `Preenchendo Título, SKU ${agentTelemetry.currentSku || ''}, Marca e Dimensões`;
      } else if (line.includes('Configurando Categoria Shopee:')) {
        agentTelemetry.currentStep = 'Categoria Shopee';
        agentTelemetry.stepDetail = line.replace('📂', '').trim();
      } else if (line.includes('Gerando Ficha Técnica')) {
        agentTelemetry.currentStep = 'Ficha Técnica Oficial';
        agentTelemetry.stepDetail = 'Disparando criação de atributos Shopee';
      } else if (line.includes('Preenchendo campos da Ficha Técnica')) {
        agentTelemetry.currentStep = 'Ficha Técnica';
        agentTelemetry.stepDetail = line.replace('📋', '').trim();
      } else if (line.includes('Enviando') && line.includes('fotos')) {
        agentTelemetry.currentStep = 'Upload de Imagens HD';
        agentTelemetry.stepDetail = line.replace('📸', '').trim();
      } else if (line.includes('Configurando seção de Variações')) {
        agentTelemetry.currentStep = 'Variações & Grade';
        agentTelemetry.stepDetail = 'Configurando modelos, grades de tamanho e preços Sankhya';
      } else if (line.includes('Configurando fotos das variações')) {
        agentTelemetry.currentStep = 'Fotos das Variações';
        agentTelemetry.stepDetail = 'Vinculando 1 foto oficial por modelo/variação';
      } else if (line.includes('Salvando anúncio') || line.includes('Clicando em Salvar') || line.includes('DRY-RUN')) {
        agentTelemetry.currentStep = line.includes('DRY-RUN') ? 'Simulação Dry-Run Concluída' : 'Salvando Anúncio';
        agentTelemetry.stepDetail = line.trim();
      } else if (line.includes('Preparando correção de:')) {
        agentTelemetry.currentStep = 'Corrigindo Rascunho';
        agentTelemetry.stepDetail = line.trim();
      } else if (line.includes('Inserindo') && line.includes('variações novas')) {
        agentTelemetry.currentStep = 'Inserindo Tamanhos';
        agentTelemetry.stepDetail = line.trim();
      } else if (line.includes('Preenchendo códigos Sankhya')) {
        agentTelemetry.currentStep = 'Códigos Sankhya';
        agentTelemetry.stepDetail = line.trim();
      } else if (line.includes('Tabela de Medidas')) {
        agentTelemetry.currentStep = 'Tabela de Medidas';
        agentTelemetry.stepDetail = line.trim();
      } else if (line.includes('Salvando rascunho corrigido')) {
        agentTelemetry.currentStep = 'Salvando Rascunho';
        agentTelemetry.stepDetail = line.trim();
      } else if (line.includes('Screenshot comprobatório salvo em:') || line.includes('Screenshot:')) {
        const shotPath = (line.includes('salvo em:') ? line.split('salvo em:')[1] : line.split('Screenshot:')[1])?.trim();
        if (shotPath) {
          const fname = path.basename(shotPath);
          agentTelemetry.history.agent3.lastScreenshot = `/screenshots/${fname}`;
        }
      }

      // Captura erros específicos para detalhar ao usuário no chat
      if (line.includes('❌') || line.includes('Erro ao processar') || line.includes('FALHA NO SALVAMENTO') || line.includes('recusou salvar') || line.includes('Token expirado') || line.includes('não foi encontrado na pasta') || line.includes('CONFLITO DE SKU') || line.includes('já cadastrado')) {
        agentTelemetry.lastError = line.replace(/^[❌⚠️\s]+/, '').trim();
      }

      // Agente 2
      if (line.includes('Produto Pai:')) {
        const pMatch = line.match(/Produto Pai:\s*([A-Za-z0-9_-]+)/i);
        if (pMatch) agentTelemetry.currentSku = pMatch[1];
        const progMatch = line.match(/\[(\d+)\/(\d+)\]/);
        if (progMatch) {
          agentTelemetry.progress = { current: parseInt(progMatch[1], 10), total: parseInt(progMatch[2], 10) };
        }
        agentTelemetry.currentStep = 'Enriquecimento IA';
        agentTelemetry.stepDetail = line.trim();
      } else if (line.includes('Enviando ao Gemini') || line.includes('Tentando') || line.includes('Enriquecendo com IA')) {
        agentTelemetry.currentStep = 'Enriquecimento IA';
        agentTelemetry.stepDetail = line.trim();
      } else if (line.includes('JSON salvo') || line.includes('salvo com sucesso')) {
        agentTelemetry.currentStep = 'JSON Gravado';
        agentTelemetry.stepDetail = line.trim();
      } else if (line.includes('Gerando relatório HTML') || line.includes('Processando imagens:')) {
        agentTelemetry.currentStep = 'Gerando Relatório';
        agentTelemetry.stepDetail = line.trim();
      }

      // Agente 1
      if (line.includes('Baixando') || line.includes('Download')) {
        agentTelemetry.currentStep = 'Coleta de Fotos CDN';
        agentTelemetry.stepDetail = line.trim();
      } else if (line.includes('Extraindo lote') || line.includes('Lendo planilha')) {
        agentTelemetry.currentStep = 'Leitura de Planilha';
        agentTelemetry.stepDetail = line.trim();
      }

      // Agente 0 - Sankhya Web
      if (line.includes('TELA DE LOGIN DO SANKHYA ABERTA')) {
        agentTelemetry.currentStep = 'Aguardando Login';
        agentTelemetry.stepDetail = 'Por favor, insira suas credenciais no navegador aberto...';
      } else if (line.includes('Login detectado com sucesso')) {
        agentTelemetry.currentStep = 'Autenticado';
        agentTelemetry.stepDetail = 'Sessão Sankhya ativa.';
      } else if (line.includes('Navegando para a tela de Produtos')) {
        agentTelemetry.currentStep = 'Navegação Sankhya';
        agentTelemetry.stepDetail = 'Abrindo módulo de Produtos';
      } else if (line.includes('Consultando SKU:')) {
        const sMatch = line.match(/Consultando SKU:\s*([A-Za-z0-9_-]+)/i);
        if (sMatch) agentTelemetry.currentSku = sMatch[1];
        agentTelemetry.currentStep = 'Extração Sankhya';
        agentTelemetry.stepDetail = `Buscando dados de ${agentTelemetry.currentSku || ''}`;
      } else if (line.startsWith('AGENT0_RESULT ')) {
        try {
          const resJson = JSON.parse(line.replace('AGENT0_RESULT ', '').trim());
          agentTelemetry.agent0Result = resJson;
          const isValidAgent0 = Boolean(
            resJson.success &&
            resJson.file &&
            Number(resJson.comCodigo || 0) > 0 &&
            Number(resJson.semCodigo || 0) === 0 &&
            (!Array.isArray(resJson.naoEncontrados) || resJson.naoEncontrados.length === 0)
          );
          if (isValidAgent0) {
            const rawFile = resJson.file;
            const resolvedPath = path.isAbsolute(rawFile) ? rawFile : path.resolve(UPLOADS_DIR, rawFile);
            const normUploads = path.normalize(UPLOADS_DIR);
            const normResolved = path.normalize(resolvedPath);
            if (normResolved.startsWith(normUploads) && fs.existsSync(resolvedPath)) {
              activeSpreadsheetPath = resolvedPath;
              saveActiveBatchState(activeSpreadsheetPath);
              agentTelemetry.activeSpreadsheet = activeSpreadsheetPath;
              addLog(`📄 [LOTE VINCULADO] Planilha oficial ${path.basename(activeSpreadsheetPath)} definida como lote ativo.`);
              try {
                const script = path.join(SCRAPER_DIR, 'create_lote.mjs');
                const lotePath = path.join(SCRAPER_DIR, 'lote_d1fae5.csv');
                execFileSync(process.execPath, [script, '--input', activeSpreadsheetPath, '--output', lotePath], { cwd: SCRAPER_DIR });
                addLog(`⚡ [LOTE EXTRAÍDO] Produtos extraídos para ${path.basename(lotePath)} (Pronto para Agente 1, 2 e 3).`);
              } catch (e) {
                console.error('Erro ao extrair lote do Agente 0:', e.message);
              }
            }
          } else {
            const errReason = resJson.error || `Busca do Agente 0 incompleta (Com código: ${resJson.comCodigo || 0}, Sem código: ${resJson.semCodigo || 0}, Não encontrados: ${(resJson.naoEncontrados || []).join(', ') || 'nenhum'}).`;
            agentTelemetry.lastError = errReason;
            addLog(`❌ [AGENTE 0 BLOQUEADO] ${errReason} O lote ativo NÃO foi substituído e o Agente 1 não será liberado.`);
          }
        } catch (e) {
          console.warn('Erro ao interpretar AGENT0_RESULT:', e.message);
        }
      } else if (line.startsWith('AGENT1_RESULT ')) {
        try {
          const resJson = JSON.parse(line.replace('AGENT1_RESULT ', '').trim());
          agentTelemetry.agent1Result = resJson;
        } catch (e) {
          console.warn('Erro ao interpretar AGENT1_RESULT:', e.message);
        }
      } else if (line.startsWith('AGENT2_RESULT ')) {
        try {
          const resJson = JSON.parse(line.replace('AGENT2_RESULT ', '').trim());
          agentTelemetry.agent2Result = resJson;
        } catch (e) {
          console.warn('Erro ao interpretar AGENT2_RESULT:', e.message);
        }
      } else if (line.startsWith('LEONARDO_RESULT ')) {
        try {
          const resJson = JSON.parse(line.replace('LEONARDO_RESULT ', '').trim());
          agentTelemetry.agent6Result = resJson;
          agentTelemetry.currentStep = 'Estúdio Concluído';
          agentTelemetry.stepDetail = resJson.summary || `${resJson.totalPhotos || 0} fotos tratadas, ${resJson.errors || 0} erros`;
        } catch (e) {
          console.warn('Erro ao interpretar LEONARDO_RESULT:', e.message);
        }
      } else if (line.startsWith('LEONARDO_AI_RESULT ')) {
        try {
          const resJson = JSON.parse(line.replace('LEONARDO_AI_RESULT ', '').trim());
          agentTelemetry.agent6AiResult = resJson;
          agentTelemetry.currentStep = 'Foto Ambientada Criada';
          agentTelemetry.stepDetail = resJson.summary || `${resJson.totalGenerated || 0} foto(s) IA criada(s)`;
        } catch (e) {
          console.warn('Erro ao interpretar LEONARDO_AI_RESULT:', e.message);
        }
      } else if (line.startsWith('LEONARDO_RESTORE_RESULT ')) {
        try {
          const resJson = JSON.parse(line.replace('LEONARDO_RESTORE_RESULT ', '').trim());
          agentTelemetry.agent6Result = { ...resJson, isRestore: true };
          agentTelemetry.currentStep = 'Originais Restaurados';
          agentTelemetry.stepDetail = resJson.summary || `${resJson.restoredFiles || 0} fotos originais restauradas`;
        } catch (e) {
          console.warn('Erro ao interpretar LEONARDO_RESTORE_RESULT:', e.message);
        }
      } else if (agentId === 'agent6' && (line.includes('✨') || line.includes('⏭️') || line.includes('🔄'))) {
        agentTelemetry.currentStep = line.includes('🔄') ? 'Restaurando Originais' : 'Estúdio Sharp (1200x1200)';
        agentTelemetry.stepDetail = line.replace(/^[✨⏭️🔄\s]+/, '').trim();
      } else if (line.startsWith('SONIC_NEED_STOCK_TYPE ')) {
        try {
          const needJson = JSON.parse(line.replace('SONIC_NEED_STOCK_TYPE ', '').trim());
          agentTelemetry.agent5NeedStockType = needJson;
          agentTelemetry.currentStep = 'Aguardando você';
          agentTelemetry.stepDetail = 'Estes produtos são de revenda ou fabricação?';
        } catch (e) {
          console.warn('Erro ao interpretar SONIC_NEED_STOCK_TYPE:', e.message);
        }
      } else if (line.startsWith('SONIC_IMPORT_CONFIRMED ')) {
        try {
          const confJson = JSON.parse(line.replace('SONIC_IMPORT_CONFIRMED ', '').trim());
          if (!Array.isArray(agentTelemetry.agent5ConfirmedAds)) {
            agentTelemetry.agent5ConfirmedAds = [];
          }
          agentTelemetry.agent5ConfirmedAds.push(confJson);
          agentTelemetry.currentSku = confJson.sku || agentTelemetry.currentSku;
          agentTelemetry.currentStep = 'Depósito e Estoque Verificados';
          agentTelemetry.stepDetail = confJson.message;

          const confirmMsg = `✅ **Sonic reportando:** \`${confJson.message}\``;
          const msgId = `ag5_conf_${confJson.sku || 'item'}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
          chatRepo.saveMessage({
            id: msgId,
            agentId: 'agent5',
            role: 'agent',
            senderId: 'agent5',
            type: 'status',
            content: confirmMsg,
            metadata: {
              senderId: 'agent5',
              sku: confJson.sku,
              tipo_estoque: confJson.tipo_estoque,
              deposito: confJson.deposito,
              vendido_forma_diversa: confJson.vendido_forma_diversa,
              stageState: 'completed'
            },
            status: 'respondida'
          });
          chatRepo.saveMessage({
            id: `room_${msgId}`,
            agentId: 'group_room',
            role: 'agent',
            senderId: 'agent5',
            type: 'status',
            content: confirmMsg,
            metadata: {
              senderId: 'agent5',
              sku: confJson.sku,
              tipo_estoque: confJson.tipo_estoque,
              deposito: confJson.deposito,
              vendido_forma_diversa: confJson.vendido_forma_diversa,
              stageState: 'completed'
            },
            status: 'respondida'
          });
        } catch (e) {
          console.warn('Erro ao interpretar SONIC_IMPORT_CONFIRMED:', e.message);
        }
      } else if (line.startsWith('SONIC_RESULT ')) {
        try {
          const resJson = JSON.parse(line.replace('SONIC_RESULT ', '').trim());
          agentTelemetry.agent5Result = resJson;
        } catch (e) {
          console.warn('Erro ao interpretar SONIC_RESULT:', e.message);
        }
      } else if (line.includes('Planilha gerada com sucesso') || line.includes('planilha_sankhya_') || (line.includes('.xlsx') && line.includes('uploads'))) {
        agentTelemetry.currentStep = 'Concluído';
        agentTelemetry.stepDetail = 'Planilha .xlsx gerada e vinculada a todos os agentes';
      }

      if (typeof pipelineRunner.touchPipelineActivity === 'function') {
        const humanStep = [agentTelemetry.currentStep, agentTelemetry.stepDetail].filter(Boolean).join(' • ');
        pipelineRunner.touchPipelineActivity(agentId, humanStep || null);
      }
    }
  });

  child.stderr.on('data', (data) => {
    const text = data.toString();
    addLog(text, 'stderr');
    process.stderr.write(`[${agentId} ERROR] ${text}`);
    // Filtra mensagens informativas que não são erros reais
    // O PowerShell trata QUALQUER saída no stderr como erro, mesmo quando são apenas avisos informativos
    // dos agentes que possuem fallback interno. Isso causava falsos positivos de erro no painel.
    const ignoredPatterns = [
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
    const errLines = text.split('\n').map(l => l.trim()).filter(l => {
      if (l.length <= 5) return false;
      if (l.startsWith('at ') || l.startsWith('file:///')) return false;
      return !ignoredPatterns.some(p => l.includes(p));
    });
    if (errLines.length > 0) {
      const explicitError = errLines.find(l => l.startsWith('Error:') || l.includes('Error:'));
      agentTelemetry.lastError = explicitError ? explicitError.replace(/^Error:\s*/, '').trim() : errLines[errLines.length - 1];
      if (!agentTelemetry.lastStderrLines) agentTelemetry.lastStderrLines = [];
      agentTelemetry.lastStderrLines.push(...errLines);
      if (agentTelemetry.lastStderrLines.length > 5) {
        agentTelemetry.lastStderrLines = agentTelemetry.lastStderrLines.slice(-5);
      }
    }

  });

  child.on('close', (code) => {
    releaseAgentLock();
    if (child.__stoppedByOperator) {
      if (currentProcess === child) {
        currentProcess = null;
        currentAgent = null;
      }
      addLog(`🛑 ${agentId.toUpperCase()} encerrado após interrupção do operador (código: ${code}).`, 'stdout');
      return;
    }

    // Se o Sonic (agent5) pausou aguardando definição de Revenda vs. Fabricação para itens da fila/Shopee ID
    if (agentId === 'agent5' && (code === 4 || agentTelemetry.agent5NeedStockType)) {
      currentProcess = null;
      const need = agentTelemetry.agent5NeedStockType || {};
      const itemsToAsk = Array.isArray(need.items) && need.items.length > 0
        ? need.items
        : [{ sku: options.sku || options.single || 'ANUNCIO', title: options.sku || options.single || 'Anúncio Magis5', variationsCount: 1 }];
      createSonicStockTypeApproval({
        items: itemsToAsk,
        options: {
          ...options,
          channel: need.channel || options.channel || 'filial',
          ids: Array.isArray(need.targetAdIds) && need.targetAdIds.length > 0 ? need.targetAdIds.join(',') : options.ids,
          sku: need.explicitSku || options.sku,
          dryRun: Boolean(need.dryRun ?? options.dryRun),
          skipDownload: true
        }
      });
      return;
    }

    addLog(`AGENT_FINISHED ${JSON.stringify({ agentId, code })}`);
    addLog(`🏁 ${agentId.toUpperCase()} finalizou com código de saída: ${code}`, (code === 0 || (agentId === 'agent1' && code === 2)) ? 'stdout' : 'stderr');

    const isAgent1ZeroPending = agentId === 'agent1' && code === 2;
    const isAgent1Partial = agentId === 'agent1' && code === 3;
    const isAgent2ZeroPending = agentId === 'agent2' && code === 2;
    const isAgent2Partial = agentId === 'agent2' && code === 3;
    const isSuccess = code === 0 || isAgent1ZeroPending || isAgent1Partial || isAgent2ZeroPending || isAgent2Partial;

    agentStatus = isSuccess ? 'done' : 'error';
    agentTelemetry.status = isSuccess ? 'done' : 'error';
    if (isSuccess) {
      agentTelemetry.lastError = null;
    }
    if (agentTelemetry.startTime) {
      agentTelemetry.elapsedSeconds = Math.round((Date.now() - agentTelemetry.startTime) / 1000);
    }

    let summaryText = '';
    if (agentId === 'agent6' && agentTelemetry.agent6Result) {
      const r6 = agentTelemetry.agent6Result;
      summaryText = r6.summary || `${r6.totalPhotos ?? r6.processed ?? r6.restoredFiles ?? 0} fotos tratadas, ${r6.errors || 0} erros`;
      const addedCount = Number(r6.totalPhotos ?? r6.processed ?? r6.restoredFiles ?? 0);
      if (addedCount > 0 && agentTelemetry.history.agent6) {
        agentTelemetry.history.agent6.count = (agentTelemetry.history.agent6.count || 0) + addedCount;
      }
    } else if (agentId === 'agent5' && code === 0 && Array.isArray(agentTelemetry.agent5ConfirmedAds) && agentTelemetry.agent5ConfirmedAds.length > 0) {
      summaryText = agentTelemetry.agent5ConfirmedAds.map(c => c.message).join(' | ');
      if (agentTelemetry.history.agent5) {
        agentTelemetry.history.agent5.count = (agentTelemetry.history.agent5.count || 0) + agentTelemetry.agent5ConfirmedAds.length;
      }
    } else if (code === 0) {
      summaryText = `Execução concluída com sucesso (${agentTelemetry.currentSku ? 'SKU ' + agentTelemetry.currentSku : 'Concluído'})`;
    } else if (isAgent1Partial) {
      const res = agentTelemetry.agent1Result;
      summaryText = `Coleta parcial: ${res?.comFotos || res?.scraped || 0} com fotos, ${res?.erros || 0} sem foto/erro.`;
    } else if (isAgent1ZeroPending) {
      summaryText = '0 novos produtos baixados (todos processados ou nenhum SKU obteve fotos)';
    } else if (isAgent2Partial) {
      const res = agentTelemetry.agent2Result;
      summaryText = `Enriquecimento parcial: ${res?.enriquecidos || 0} enriquecidos, ${res?.erros || 0} erro(s).`;
    } else if (isAgent2ZeroPending) {
      summaryText = '0 produtos enriquecidos (nenhum produto pendente com fotos em disco)';
    } else {
      summaryText = `Execução finalizou com erro (código ${code})`;
    }

    if (agentTelemetry.history[agentId]) {
      agentTelemetry.history[agentId].status = isSuccess ? 'done' : 'error';
      agentTelemetry.history[agentId].lastRun = new Date().toISOString();
      agentTelemetry.history[agentId].lastAction = summaryText;
    }

    if (code === 0) {
      agentTelemetry.currentStep = 'Concluído com sucesso';
    } else if (isAgent1Partial) {
      agentTelemetry.currentStep = 'Coleta parcial finalizada';
      if (agentTelemetry.agent1Result) {
        const r = agentTelemetry.agent1Result;
        agentTelemetry.stepDetail = `${r.comFotos || r.scraped || 0} SKUs com fotos salvas; ${r.erros || 0} falharam. Você pode reprocessar erros ou prosseguir com os prontos.`;
      }
    } else if (isAgent1ZeroPending) {
      agentTelemetry.currentStep = '0 produtos com novas fotos';
      if (agentTelemetry.agent1Result) {
        const r = agentTelemetry.agent1Result;
        agentTelemetry.stepDetail = `Lote finalizado: ${r.comFotos || r.scraped || 0} já baixados, ${r.erros || 0} com erro.`;
      } else {
        agentTelemetry.stepDetail = "Todos os itens já foram processados anteriormente ou nenhum obteve fotos.";
      }
    } else if (isAgent2Partial) {
      agentTelemetry.currentStep = 'Enriquecimento parcial';
      if (agentTelemetry.agent2Result) {
        const r = agentTelemetry.agent2Result;
        agentTelemetry.stepDetail = `${r.enriquecidos || 0} produtos enriquecidos; ${r.erros || 0} com erro.`;
      }
    } else if (isAgent2ZeroPending) {
      agentTelemetry.currentStep = '0 produtos enriquecidos';
      if (agentTelemetry.agent2Result) {
        const r = agentTelemetry.agent2Result;
        agentTelemetry.stepDetail = r.ignoradosSemFotos > 0
          ? `${r.ignoradosSemFotos} produto(s) sem fotos em disco (baixe as fotos no Agente 1 primeiro).`
          : 'Todos os produtos já possuem JSON enriquecido ou estão pendentes de fotos.';
      } else {
        agentTelemetry.stepDetail = 'Nenhum produto pendente com fotos para enriquecer.';
      }
    } else {
      agentTelemetry.currentStep = 'Finalizado com erro';
      if (agentTelemetry.lastStderrLines && agentTelemetry.lastStderrLines.length > 0) {
        agentTelemetry.stepDetail = agentTelemetry.lastStderrLines.join('\n');
      } else if (agentTelemetry.lastError) {
        agentTelemetry.stepDetail = agentTelemetry.lastError;
      }
    }

    // Salva no histórico persistente do agente
    try {
      let executionFiles = [];
      let ag0Delivery = null;
      if (agentId === 'agent0' && options.action !== 'login') {
        const rawRes = agentTelemetry.agent0Result || {
          success: code === 0,
          file: code === 0 ? activeSpreadsheetPath : null,
          error: code !== 0 ? (agentTelemetry.lastError || `Execução finalizou com código ${code}`) : null,
        };
        ag0Delivery = buildAgent0ChatDelivery(rawRes, agentTelemetry.agent0Options || options);
        if (ag0Delivery.text) {
          summaryText = ag0Delivery.text;
          if (agentTelemetry.history.agent0) {
            agentTelemetry.history.agent0.lastAction = summaryText;
          }
        }
        if (Array.isArray(ag0Delivery.files) && ag0Delivery.files.length > 0) {
          executionFiles = ag0Delivery.files.map((f) => ({
            name: f.name,
            path: f.path,
            size: f.size,
            type: f.type,
            downloadUrl: f.downloadUrl,
          }));
        }

        // Persiste a mensagem única do Indiana Jones no SQLite (histórico do chat)
        try {
          const msgPayload = {
            id: ag0Delivery.msgKey,
            agentId: 'agent0',
            role: 'agent',
            senderId: 'agent0',
            type: ag0Delivery.isSuccess ? 'text' : 'error',
            content: ag0Delivery.text,
            metadata: {
              senderId: 'agent0',
              extraHtml: ag0Delivery.extraHtml || '',
              files: ag0Delivery.files || [],
              baseName: ag0Delivery.baseName || null,
              metrics: ag0Delivery.metrics || null,
              collection: ag0Delivery.collection || null,
              filterFull: ag0Delivery.filterFull || null,
              stageState: ag0Delivery.isSuccess ? 'completed' : 'failed',
            },
            status: ag0Delivery.isSuccess ? 'respondida' : 'erro',
          };
          chatRepo.saveMessage(msgPayload);

          if (!options.fromPipeline) {
            chatRepo.saveMessage({
              ...msgPayload,
              id: `room_${ag0Delivery.msgKey}`,
              agentId: 'group_room',
            });
          }
        } catch (chatErr) {
          console.warn('Erro ao salvar mensagem do Agente 0 no SQLite:', chatErr.message);
        }
      }

      recordExecution({
        agentId,
        status: code === 0 ? 'success' : 'error',
        summary: summaryText,
        durationSeconds: agentTelemetry.elapsedSeconds || 0,
        skus: (agentId === 'agent5' && Array.isArray(agentTelemetry.agent5ConfirmedAds) && agentTelemetry.agent5ConfirmedAds.length > 0)
          ? agentTelemetry.agent5ConfirmedAds.map(c => c.sku)
          : (agentTelemetry.currentSku ? [agentTelemetry.currentSku] : []),
        files: executionFiles,
        details: [
          ...(agentId === 'agent5' && Array.isArray(agentTelemetry.agent5ConfirmedAds)
            ? agentTelemetry.agent5ConfirmedAds.map(c => c.message)
            : []),
          agentTelemetry.stepDetail || summaryText,
          agentTelemetry.progress && agentTelemetry.progress.total > 0
            ? `Progresso: ${agentTelemetry.progress.current}/${agentTelemetry.progress.total}`
            : null
        ].filter(Boolean),
        metadata: {
          exitCode: code,
          model: agentTelemetry.currentModel,
          ...(agentId === 'agent5' && Array.isArray(agentTelemetry.agent5ConfirmedAds) && agentTelemetry.agent5ConfirmedAds.length > 0
            ? { confirmedAds: agentTelemetry.agent5ConfirmedAds }
            : {})
        }
      });

      const regAg = roomOrchestrator.AGENTS_REGISTRY[agentId];
      const agName = regAg ? regAg.name : agentId.toUpperCase();
      eventBus.emitEvent({
        agentId,
        type: code === 0 ? 'stage_completed' : 'stage_failed',
        priority: code === 0 ? 'NORMAL' : 'URGENT',
        sku: agentTelemetry.currentSku || null,
        title: agName,
        text: code === 0
          ? `${agName.split('•')[0].trim()}: tarefa finalizada com sucesso`
          : `${agName.split('•')[0].trim()}: falha na execução (código ${code})`
      });

      // Persiste mensagem de conclusão diretamente no SQLite quando disparado fora da esteira (ex: Código ALL / execução direta)
      if (!options.fromPipeline && agentId === 'agent3') {
        const finishedSku = agentTelemetry.currentSku || options.sku || 'Lote';
        const doneMsg = code === 0
          ? `✅ **Wall-E reportando:** Publicação do anúncio **\`${finishedSku}\`** concluída com sucesso no Magis5! (${agentTelemetry.stepDetail || summaryText})`
          : `❌ **Wall-E reportando:** A publicação do anúncio **\`${finishedSku}\`** encerrou com falha (${agentTelemetry.lastError || agentTelemetry.stepDetail || `código ${code}`}).`;
        try {
          chatRepo.saveMessage({
            id: `ag3_done_${finishedSku}_${Date.now()}`,
            agentId: 'agent3',
            role: 'agent',
            senderId: 'agent3',
            type: code === 0 ? 'status' : 'error',
            content: doneMsg,
            status: 'respondida'
          });
          chatRepo.saveMessage({
            id: `room_ag3_done_${finishedSku}_${Date.now()}`,
            agentId: 'group_room',
            role: 'agent',
            senderId: 'agent3',
            type: code === 0 ? 'status' : 'error',
            content: doneMsg,
            metadata: { senderId: 'agent3', sku: finishedSku, stageState: code === 0 ? 'completed' : 'failed' },
            status: 'respondida'
          });
        } catch (_) {}
      }

      if (!options.fromPipeline && agentId === 'agent6') {
        const finishedSku = agentTelemetry.currentSku || options.sku || (Array.isArray(options.skus) && options.skus[0]) || 'Lote Ativo';
        const r6 = agentTelemetry.agent6Result || {};
        const leoStatus = finishedSku !== 'Lote Ativo' ? pipelineRunner.inspectLeonardoSkuStatus(finishedSku) : null;

        if (code === 0 && !r6.isRestore && leoStatus && (leoStatus.hasAiImage || leoStatus.studioPhotoUrl)) {
          const fileName = leoStatus.aiImageFile || `${finishedSku}_ai_01.png`;
          const createdImgUrl = leoStatus.aiImageUrl || leoStatus.studioPhotoUrl || '';
          const refImgUrl = leoStatus.sourcePhotoUrl || leoStatus.originalPhotoUrl || createdImgUrl;
          const isAi = Boolean(leoStatus.hasAiImage && leoStatus.aiImageUrl);
          const cardId = `card_ag6_dm_${finishedSku}_${Date.now()}`;
          const extraHtml = `
            <div class="chat-approval-card" id="${cardId}" data-sku="${finishedSku}" data-file="${fileName}" style="border-left: 4px solid #EC4899; background: rgba(15, 23, 42, 0.95); border: 1px solid rgba(236, 72, 153, 0.38); border-radius: 12px; padding: 14px; margin-top: 8px; box-shadow: 0 4px 14px rgba(0,0,0,0.35);">
              <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 10px; flex-wrap: wrap; gap: 6px;">
                <div style="font-size: 0.76rem; font-weight: 800; color: #F472B6; letter-spacing: 0.04em; display: flex; align-items: center; gap: 6px;">
                  <span>✋</span> AGUARDANDO SUA APROVAÇÃO &bull; LEONARDO DA VINCI
                </div>
                <span class="leo-status-badge" style="font-size: 0.68rem; font-weight: 800; background: #F59E0B; color: #000; padding: 2px 8px; border-radius: 999px;">AGUARDANDO VOCÊ</span>
              </div>
              <div style="font-size: 0.85rem; color: #E2E8F0; margin-bottom: 10px;">
                SKU <code style="color: #38BDF8; font-weight: 700;">${finishedSku}</code>${leoStatus.descricao ? ` &bull; <strong>${leoStatus.descricao}</strong>` : ''}
              </div>
              <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 10px; margin-bottom: 12px;">
                <div style="background: rgba(0,0,0,0.35); border: 1px solid rgba(148,163,184,0.25); border-radius: 10px; padding: 8px; text-align: center;">
                  <div style="font-size: 0.68rem; font-weight: 800; color: #94A3B8; margin-bottom: 6px;">1. PEÇA ORIGINAL (SITE BRK)</div>
                  <a href="${refImgUrl}" target="_blank" style="display: block;">
                    <img src="${refImgUrl}" alt="Original ${finishedSku}" style="width: 100%; height: 220px; object-fit: contain; border-radius: 8px; background: #0f172a;" />
                  </a>
                </div>
                <div style="background: rgba(236, 72, 153, 0.08); border: 1.5px solid rgba(236, 72, 153, 0.45); border-radius: 10px; padding: 8px; text-align: center;">
                  <div style="font-size: 0.68rem; font-weight: 800; color: #F472B6; margin-bottom: 6px;">2. ${isAi ? 'FOTO CRIADA PELO LEONARDO (IA)' : 'FOTO TRATADA ESTÚDIO (1200x1200)'}</div>
                  <a href="${createdImgUrl}" target="_blank" style="display: block;">
                    <img src="${createdImgUrl}" alt="Criada ${finishedSku}" style="width: 100%; height: 220px; object-fit: contain; border-radius: 8px; background: #0f172a;" />
                  </a>
                </div>
              </div>
              <div class="leo-approval-actions" style="display: flex; gap: 8px; flex-wrap: wrap;">
                <button class="btn-action-primary" style="background: #10B981; border-color: #059669; color: #fff; font-weight: 700; padding: 8px 16px; font-size: 0.82rem; flex: 1; cursor: pointer;" onclick="approvePipelineLeonardo('${finishedSku}', '${fileName}', true, this)">
                  ✓ Aprovar Foto
                </button>
                <button class="btn-action-secondary" style="background: rgba(239, 68, 68, 0.2); border-color: rgba(239, 68, 68, 0.45); color: #FCA5A5; font-weight: 700; padding: 8px 14px; font-size: 0.82rem; cursor: pointer;" onclick="approvePipelineLeonardo('${finishedSku}', '${fileName}', false, this)">
                  ✕ Rejeitar Foto
                </button>
              </div>
            </div>
          `;
          try {
            chatRepo.saveMessage({
              id: `ag6_done_${Date.now()}`,
              agentId: 'agent6',
              role: 'agent',
              senderId: 'agent6',
              type: 'approval',
              content: `🎨 **Leonardo Da Vinci:** Criei a foto do SKU \`${finishedSku}\` (\`${fileName}\`) e tratei as fotos de estúdio em \`1200x1200\`. Aprove ou rejeite abaixo:`,
              metadata: {
                extraHtml,
                sku: finishedSku,
                file: fileName,
                isLeonardoCheckpoint: true,
                senderId: 'agent6',
                stageState: 'waiting_user'
              },
              status: 'enviada'
            });
          } catch (_) {}
        } else {
          const doneMsg = code === 0
            ? (r6.isRestore
                ? `🔄 **Leonardo Da Vinci:** Restauração concluída! **${r6.summary || summaryText}** a partir do backup \`originals/\`.`
                : `🎨 **Leonardo Da Vinci:** Tratamento de Estúdio Sharp (1200x1200 JPG MozJPEG 92%) concluído para **\`${finishedSku}\`** — **${r6.summary || summaryText}**.`)
            : `⚠️ **Leonardo Da Vinci:** O tratamento para **\`${finishedSku}\`** encerrou com erro (${agentTelemetry.lastError || summaryText}). As fotos originais permanecem preservadas.`;
          try {
            chatRepo.saveMessage({
              id: `ag6_done_${Date.now()}`,
              agentId: 'agent6',
              role: 'agent',
              senderId: 'agent6',
              type: code === 0 ? 'status' : 'error',
              content: doneMsg,
              status: 'respondida'
            });
          } catch (_) {}
        }
      }
    } catch (e) {
      console.error('Erro ao registrar histórico de execução:', e.message);
    }

    currentProcess = null;
    currentAgent = null;
  });

  child.on('error', (err) => {
    if (child.__stoppedByOperator) {
      if (currentProcess === child) {
        currentProcess = null;
        currentAgent = null;
      }
      return;
    }
    addLog(`❌ Falha ao iniciar processo: ${err.message}`, 'stderr');
    agentStatus = 'error';
    agentTelemetry.status = 'error';
    agentTelemetry.currentStep = 'Erro de inicialização';
    agentTelemetry.stepDetail = err.message;
    currentProcess = null;
    currentAgent = null;
  });

  if (options.fromPipeline || options.waitForCompletion) {
    return new Promise((resolve, reject) => {
      child.on('close', (code) => {
        if (child.__stoppedByOperator) {
          const cancelErr = new Error('Interrompido pelo operador');
          cancelErr.isOperatorCancelled = true;
          reject(cancelErr);
          return;
        }
        if (code === 0) {
          resolve({ success: true, agentId, code, telemetry: agentTelemetry });
        } else {
          const errMsg = agentTelemetry.lastError || `Processo do ${agentId} encerrou com código de saída ${code}`;
          reject(new Error(errMsg));
        }
      });
      child.on('error', (err) => {
        if (child.__stoppedByOperator) {
          const cancelErr = new Error('Interrompido pelo operador');
          cancelErr.isOperatorCancelled = true;
          reject(cancelErr);
          return;
        }
        reject(err);
      });
    });
  }

  return { success: true, agentId, cmd: `${cmd} ${cleanArgs.join(' ')}` };
}

function getPipelineStats() {
  let totalCsv = 0;
  let statusCounts = {};
  let corCounts = {};

  if (fs.existsSync(CSV_PATH)) {
    try {
      const content = fs.readFileSync(CSV_PATH, 'utf-8');
      const records = parse(content, { columns: true, skip_empty_lines: true, trim: true, bom: true });
      totalCsv = records.length;
      for (const r of records) {
        statusCounts[r.status] = (statusCounts[r.status] || 0) + 1;
        corCounts[r.cor] = (corCounts[r.cor] || 0) + 1;
      }
    } catch {}
  }

  let totalJsons = 0;
  let publishedJsons = 0;
  let pendingJsons = 0;

  if (fs.existsSync(PRODUTOS_DIR)) {
    try {
      const files = fs.readdirSync(PRODUTOS_DIR).filter(f => f.endsWith('.json'));
      totalJsons = files.length;
      for (const f of files) {
        const d = JSON.parse(fs.readFileSync(path.join(PRODUTOS_DIR, f), 'utf-8'));
        if (d.is_published || d.status === 'concluido' || d.status === 'publicado') {
          publishedJsons++;
        } else {
          pendingJsons++;
        }
      }
    } catch {}
  }

  return {
    totalCsv,
    statusCounts,
    corCounts,
    totalJsons,
    publishedJsons,
    pendingJsons,
    timestamp: new Date().toISOString()
  };
}

function getAvailableFiles() {
  const result = [];
  const seenPaths = new Set();

  const addFile = (item) => {
    if (!seenPaths.has(item.path)) {
      seenPaths.add(item.path);
      const ext = path.extname(item.path).toLowerCase();
      const inUploads = item.path.startsWith(UPLOADS_DIR) || item.source === 'Uploads';
      result.push({
        ...item,
        ext,
        isExcel: ext === '.xls' || ext === '.xlsx',
        isCsv: ext === '.csv',
        downloadUrl: inUploads ? `/uploads/${encodeURIComponent(item.name)}` : null
      });
    }
  };

  // 1. Arquivos da pasta uploads
  if (fs.existsSync(UPLOADS_DIR)) {
    const files = fs.readdirSync(UPLOADS_DIR);
    for (const f of files) {
      if (/\.(xlsx?|csv)$/i.test(f)) {
        const fPath = path.join(UPLOADS_DIR, f);
        const st = fs.statSync(fPath);
        addFile({
          name: f,
          path: fPath,
          size: st.size,
          mtime: st.mtime,
          source: 'Uploads'
        });
      }
    }
  }

  // 2. Arquivos padrão conhecidos
  const knownFiles = [
    { name: 'lote_d1fae5.csv', path: CSV_PATH, source: 'São Bento — Lote Ativo' },
    { name: 'Estoque Douglas IMP.xls', path: 'C:\\Users\\marke\\Downloads\\Estoque Douglas IMP.xls', source: 'Downloads' },
    { name: 'Estoque Douglas IMP - Conferido.xlsx', path: 'C:\\Users\\marke\\Downloads\\Estoque Douglas IMP - Conferido.xlsx', source: 'Downloads' }
  ];

  for (const k of knownFiles) {
    if (fs.existsSync(k.path)) {
      const st = fs.statSync(k.path);
      addFile({
        name: k.name,
        path: k.path,
        size: st.size,
        mtime: st.mtime,
        source: k.source
      });
    }
  }

  // 3. Outros CSVs no diretório do scraper
  if (fs.existsSync(SCRAPER_DIR)) {
    const files = fs.readdirSync(SCRAPER_DIR);
    for (const f of files) {
      if (f.endsWith('.csv')) {
        const fPath = path.join(SCRAPER_DIR, f);
        const st = fs.statSync(fPath);
        addFile({
          name: f,
          path: fPath,
          size: st.size,
          mtime: st.mtime,
          source: 'Scraper'
        });
      }
    }
  }

  // Ordena os arquivos mais recentes primeiro
  result.sort((a, b) => new Date(b.mtime) - new Date(a.mtime));

  return result;
}

function getBatchPreview(csvFilePath, limit = 10) {
  const activeCsv = csvFilePath && fs.existsSync(csvFilePath) ? csvFilePath : CSV_PATH;
  const csvMap = {};
  const csvOrder = [];

  if (fs.existsSync(activeCsv)) {
    try {
      const content = fs.readFileSync(activeCsv, 'utf-8');
      const records = parse(content, { columns: true, skip_empty_lines: true, trim: true, bom: true });
      for (const r of records) {
        if (!csvMap[r.sku]) {
          csvMap[r.sku] = r;
          csvOrder.push(r.sku);
        }
      }
    } catch (e) {
      console.error('Erro ao ler CSV para preview:', e.message);
    }
  }

  const products = [];
  if (fs.existsSync(PRODUTOS_DIR)) {
    try {
      const files = fs.readdirSync(PRODUTOS_DIR).filter(f => f.endsWith('.json'));
      for (const f of files) {
        try {
          const raw = fs.readFileSync(path.join(PRODUTOS_DIR, f), 'utf-8');
          const p = JSON.parse(raw);
          products.push(p);
        } catch {}
      }
    } catch {}
  }

  // Ordena produtos pela ordem em que aparecem no CSV
  products.sort((a, b) => {
    const idxA = csvOrder.indexOf(a.sku);
    const idxB = csvOrder.indexOf(b.sku);
    if (idxA !== -1 && idxB !== -1) return idxA - idxB;
    if (idxA !== -1) return -1;
    if (idxB !== -1) return 1;
    return a.sku.localeCompare(b.sku);
  });

  const pendingList = [];
  const publishedList = [];

  const COLOR_PUBLISHED = '#83E28E';
  const COLOR_CONCLUIDO = '#47D359';

  for (const p of products) {
    const csvRow = csvMap[p.sku] || {};
    const isPublished =
      p.is_published === true ||
      p.status === 'concluido' ||
      p.status === 'publicado' ||
      csvRow.status === 'publicado' ||
      csvRow.status === 'concluido' ||
      csvRow.cor === COLOR_PUBLISHED ||
      csvRow.cor === COLOR_CONCLUIDO;

    const varCount = p.variacoes ? p.variacoes.length : 0;
    const priceVal = p.preco?.preco_sem_promocao || p.preco?.preco_venda || (typeof p.preco === 'number' ? p.preco : null);
    const promoVal = p.preco?.em_promocao ? p.preco?.preco_com_promocao : null;
    const priceStr = priceVal ? `R$ ${Number(priceVal).toFixed(2).replace('.', ',')}` : 'Sob consulta';
    const promoStr = promoVal ? `R$ ${Number(promoVal).toFixed(2).replace('.', ',')}` : null;

    const item = {
      sku: p.sku,
      titulo: p.titulo_shopee || p.titulo_bruto || p.sku,
      marca: p.marca || 'N/A',
      modelo: p.modelo || 'N/A',
      cod_sankhya: p.cod_sankhya || csvRow.cod_sankhya || 'N/A',
      variacoesCount: varCount,
      variacoesNomes: p.variacoes ? p.variacoes.map(v => v.nome || v.sku).slice(0, 5) : [],
      preco: priceStr,
      precoPromocional: promoStr,
      precoManual: Boolean(p.preco?.manual),
      isPublished,
      status: isPublished ? (csvRow.status || p.status || 'publicado') : 'pendente',
      cor: csvRow.cor || '#D1FAE5'
    };

    if (isPublished) {
      publishedList.push(item);
    } else {
      pendingList.push(item);
    }
  }

  const numLimit = parseInt(limit, 10) || 10;
  const queueWithFlags = pendingList.map((item, idx) => ({
    ...item,
    queueIndex: idx + 1,
    willPublishInBatch: idx < numLimit
  }));

  return {
    csvFile: path.basename(activeCsv),
    csvPath: activeCsv,
    totalCatalog: products.length,
    totalPending: pendingList.length,
    totalPublished: publishedList.length,
    limit: numLimit,
    queue: queueWithFlags,
    published: publishedList
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Servidor HTTP
// ─────────────────────────────────────────────────────────────────────────────

const server = http.createServer(async (req, res) => {
  const urlPath = (req.url || '/').split('?')[0];
  const parsedUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);

  // Aplica cabeçalhos de segurança obrigatórios e política estrita de CORS em todas as respostas
  const origWriteHead = res.writeHead.bind(res);
  res.writeHead = (statusCode, statusMessage, headers) => {
    let hdrs = headers;
    if (typeof statusMessage === 'object' && statusMessage !== null) {
      hdrs = statusMessage;
    }
    const merged = { ...(hdrs || {}) };
    // Remove qualquer Access-Control-Allow-Origin legado e aplica apenas ALLOWED_ORIGIN se configurado
    delete merged['Access-Control-Allow-Origin'];
    delete merged['access-control-allow-origin'];
    if (ALLOWED_ORIGIN) {
      const reqOrigin = req.headers['origin'];
      if (!reqOrigin || reqOrigin === ALLOWED_ORIGIN) {
        merged['Access-Control-Allow-Origin'] = ALLOWED_ORIGIN;
        merged['Vary'] = 'Origin';
      }
    }
    merged['X-Content-Type-Options'] = 'nosniff';
    merged['Referrer-Policy'] = 'no-referrer';
    merged['X-Frame-Options'] = 'DENY';

    if (typeof statusMessage === 'string') {
      return origWriteHead(statusCode, statusMessage, merged);
    }
    return origWriteHead(statusCode, merged);
  };

  // Tratamento de Preflight CORS (OPTIONS)
  if (req.method === 'OPTIONS') {
    const preflightHeaders = {
      'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization, x-api-token, x-panel-token',
      'Access-Control-Max-Age': '86400',
    };
    res.writeHead(204, preflightHeaders);
    res.end();
    return;
  }

  const sendJson = (status, data) => {
    let payload = data;
    if (status >= 500) {
      const errorId = (data && data.errorId) ? data.errorId : crypto.randomBytes(6).toString('hex');
      const internalMsg = (data && data.error) ? data.error : 'Erro interno não especificado';
      console.error(`❌ [HTTP ${status}] [errorId=${errorId}] ${req.method} ${urlPath}:`, internalMsg);
      payload = {
        error: 'Erro interno do servidor.',
        errorId,
      };
    }
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
    });
    res.end(JSON.stringify(payload));
  };

  // Limite de tamanho de corpo: 25 MB para /api/upload, 1 MB para as demais rotas
  if (req.method === 'POST' || req.method === 'PUT' || req.method === 'PATCH') {
    const maxBodyBytes = urlPath === '/api/upload' ? MAX_UPLOAD_BYTES : MAX_JSON_BYTES;
    const declaredLen = parseInt(req.headers['content-length'] || '0', 10);
    if (declaredLen > maxBodyBytes) {
      sendJson(413, { error: 'Payload excede o limite máximo permitido.' });
      req.destroy();
      return;
    }

    let receivedBytes = 0;
    const chunks = [];
    let bodyTooLarge = false;
    try {
      for await (const chunk of req) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        receivedBytes += buf.length;
        if (receivedBytes > maxBodyBytes) {
          bodyTooLarge = true;
          break;
        }
        chunks.push(buf);
      }
    } catch {
      sendJson(400, { error: 'Falha ao ler corpo da requisição.' });
      return;
    }

    if (bodyTooLarge) {
      sendJson(413, { error: 'Payload excede o limite máximo permitido.' });
      req.destroy();
      return;
    }

    const rawBodyStr = Buffer.concat(chunks).toString('utf8');
    const origOn = req.on.bind(req);
    req.on = (event, listener) => {
      if (event === 'data') {
        if (rawBodyStr.length > 0) listener(rawBodyStr);
        return req;
      }
      if (event === 'end') {
        queueMicrotask(() => listener());
        return req;
      }
      return origOn(event, listener);
    };
  }

  // Rotas Públicas de Autenticação (/login e /api/login)
  if (req.method === 'GET' && urlPath === '/login') {
    const tokenQuery = parsedUrl.searchParams.get('token');
    if (tokenQuery && verifyTokenConstantTime(tokenQuery.trim())) {
      const isHttps = req.headers['x-forwarded-proto'] === 'https' || Boolean(req.socket?.encrypted);
      const cookieAttrs = [
        `panel_session=${encodeURIComponent(PANEL_TOKEN)}`,
        'HttpOnly',
        'SameSite=Strict',
        'Path=/',
        'Max-Age=86400',
      ];
      if (isHttps) cookieAttrs.push('Secure');
      const next = parsedUrl.searchParams.get('next') || '/ai-review.html';
      const safeNext = next.startsWith('/') && !next.startsWith('//') ? next : '/ai-review.html';
      res.writeHead(302, {
        'Location': safeNext,
        'Set-Cookie': cookieAttrs.join('; '),
        'Cache-Control': 'no-store',
      });
      res.end();
      return;
    }
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    res.end(renderLoginHtml());
    return;
  }

  if (req.method === 'POST' && urlPath === '/api/login-local') {
    const ip = req.socket?.remoteAddress || '';
    const isLocal = ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
    if (!isLocal) {
      return sendJson(403, { error: 'O login de 1 clique só é permitido para acessos locais (127.0.0.1).' });
    }
    const isHttps = req.headers['x-forwarded-proto'] === 'https' || Boolean(req.socket?.encrypted);
    const cookieAttrs = [
      `panel_session=${encodeURIComponent(PANEL_TOKEN)}`,
      'HttpOnly',
      'SameSite=Strict',
      'Path=/',
      'Max-Age=86400',
    ];
    if (isHttps) cookieAttrs.push('Secure');
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Set-Cookie': cookieAttrs.join('; '),
    });
    res.end(JSON.stringify({ success: true, message: 'Autenticado localmente com sucesso!' }));
    return;
  }

  if (req.method === 'POST' && urlPath === '/api/login') {
    const clientIp = req.socket?.remoteAddress || 'unknown';
    const rl = checkLoginRateLimit(clientIp);
    if (!rl.allowed) {
      res.writeHead(429, {
        'Content-Type': 'application/json; charset=utf-8',
        'Retry-After': String(rl.retryAfterSec),
      });
      res.end(JSON.stringify({ error: 'Muitas tentativas de login. Aguarde antes de tentar novamente.' }));
      return;
    }

    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      try {
        const parsed = JSON.parse(body || '{}');
        const token = typeof parsed.token === 'string' ? parsed.token.trim() : '';
        if (!verifyTokenConstantTime(token)) {
          return sendJson(401, { error: 'Token de autenticação inválido.' });
        }

        const isHttps = req.headers['x-forwarded-proto'] === 'https' || Boolean(req.socket?.encrypted);
        const cookieAttrs = [
          `panel_session=${encodeURIComponent(PANEL_TOKEN)}`,
          'HttpOnly',
          'SameSite=Strict',
          'Path=/',
          'Max-Age=86400',
        ];
        if (isHttps) cookieAttrs.push('Secure');

        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Set-Cookie': cookieAttrs.join('; '),
        });
        res.end(JSON.stringify({ success: true }));
      } catch {
        return sendJson(400, { error: 'JSON inválido.' });
      }
    });
    return;
  }

  if (req.method === 'POST' && urlPath === '/api/logout') {
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Set-Cookie': 'panel_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0',
    });
    res.end(JSON.stringify({ success: true }));
    return;
  }

  // Ativos estáticos públicos da interface (Avatares e Favicons)
  if (req.method === 'GET' && urlPath.startsWith('/avatars/')) {
    const allowedAvatars = new Set([
      'agent0.jpg',
      'agent0.png',
      'agent1.jpg',
      'agent1.png',
      'agent2.jpg',
      'agent2.png',
      'agent3.jpg',
      'agent3.png',
      'agent4.jpg',
      'agent4.png',
      'agent5.jpg',
      'agent5.png',
      'agent6.jpg',
      'agent6.png',
    ]);
    const avatarName = urlPath.slice('/avatars/'.length);
    const avatarsDir = path.join(__dirname, 'avatars');
    const avatarPath = resolveContainedPath(avatarsDir, avatarName, false);
    if (avatarPath && allowedAvatars.has(path.basename(avatarPath)) && fs.existsSync(avatarPath) && fs.statSync(avatarPath).isFile()) {
      const ext = path.extname(avatarPath).toLowerCase();
      res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'image/jpeg' });
      fs.createReadStream(avatarPath).pipe(res);
      return;
    }
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Avatar não encontrado.');
    return;
  }

  const ALLOWED_STATIC_MAP = {
    '/favicon.ico': path.join(__dirname, 'favicon.ico'),
    '/favicon.png': path.join(__dirname, 'favicon.png'),
    '/favicon.svg': path.join(__dirname, 'favicon.svg'),
  };

  if (req.method === 'GET' && Object.prototype.hasOwnProperty.call(ALLOWED_STATIC_MAP, urlPath)) {
    const staticFile = ALLOWED_STATIC_MAP[urlPath];
    if (isPathContained(__dirname, staticFile, false) && fs.existsSync(staticFile) && fs.statSync(staticFile).isFile()) {
      const ext = path.extname(staticFile).toLowerCase();
      res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
      fs.createReadStream(staticFile).pipe(res);
      return;
    }
  }

  // Exige autenticação em todas as demais rotas (/api/*, /screenshots/*, /uploads/*, /downloads/*, /produtos/* e HTMLs)
  if (!authenticateRequest(req, res)) {
    return;
  }

  // 0. API: Telemetria Visual em Tempo Real de Todos os Agentes
  if (req.method === 'GET' && urlPath === '/api/telemetry') {
    const elapsed = agentTelemetry.startTime && agentTelemetry.status === 'running'
      ? Math.round((Date.now() - agentTelemetry.startTime) / 1000)
      : agentTelemetry.elapsedSeconds || 0;

    return sendJson(200, {
      telemetry: {
        ...agentTelemetry,
        elapsedSeconds: elapsed
      },
      stats: getPipelineStats(),
      screenshots: getRecentScreenshots(8)
    });
  }

  // 1. API: Obter Status e Métricas
  if (req.method === 'GET' && urlPath === '/api/stats') {
    return sendJson(200, {
      stats: getPipelineStats(),
      agentRunning: Boolean(currentProcess),
      currentAgent,
      agentStatus,
      telemetry: agentTelemetry
    });
  }

  // 2. API: Obter Logs
  if (req.method === 'GET' && urlPath === '/api/agents/logs') {
    return sendJson(200, {
      logs: logBuffer,
      running: Boolean(currentProcess),
      currentAgent,
      agentStatus,
      telemetry: agentTelemetry
    });
  }

  // 2.5 API: Registro Dinâmico de Agentes & Configuração de Eventos
  if (req.method === 'GET' && urlPath === '/api/agents/registry') {
    return sendJson(200, {
      success: true,
      agents: roomOrchestrator.AGENTS_REGISTRY,
      eventConfig: eventBus.getEventConfig()
    });
  }

  // 2.6 API: Polling de Eventos Delta & Resumo WhatsApp em Tempo Real
  if (req.method === 'GET' && urlPath === '/api/events/poll') {
    if (!authenticateRequest(req, res)) return;
    try {
      const sinceParam = parsedUrl.searchParams.get('since');
      const maxSeq = eventBus.getLatestEventSeq();
      // Quando since=-1 ou init=1, sincroniza apenas o cursor atual sem reenviar histórico antigo
      if (sinceParam === '-1' || parsedUrl.searchParams.get('init') === '1') {
        const summary = chatRepo.getConversationsSummary();
        return sendJson(200, {
          success: true,
          events: [],
          lastSeq: maxSeq,
          maxSeq,
          conversations: summary,
          summary,
          serverTime: new Date().toISOString()
        });
      }
      const sinceSeq = parseInt(sinceParam || '0', 10) || 0;
      const events = eventBus.getEventsSince(sinceSeq, 50);
      const summary = chatRepo.getConversationsSummary();
      const lastSeq = events.length > 0 ? events[events.length - 1].seq : Math.max(sinceSeq, maxSeq);
      return sendJson(200, {
        success: true,
        events,
        lastSeq,
        maxSeq,
        conversations: summary,
        summary,
        serverTime: new Date().toISOString()
      });
    } catch (err) {
      return sendJson(500, { error: err.message });
    }
  }

  // 2.7 API: Simulação Segura de Eventos (Ambiente Local / Dev)
  if (req.method === 'POST' && urlPath === '/api/events/simulate') {
    if (!authenticateRequest(req, res)) return;
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      try {
        const payload = JSON.parse(body || '{}');
        const agentId = String(payload.agentId || '').trim();
        const type = String(payload.type || payload.eventType || '').trim();
        const text = String(payload.text || '').trim();
        const priority = payload.priority ? String(payload.priority).trim().toUpperCase() : null;
        const sku = payload.sku ? String(payload.sku).trim() : null;
        const messageId = payload.messageId ? String(payload.messageId).trim() : null;

        const validAgents = ['group_room', ...Object.keys(roomOrchestrator.AGENTS_REGISTRY)];
        if (!validAgents.includes(agentId)) {
          return sendJson(400, { error: `Agente inválido: "${agentId}". Permitidos: ${validAgents.join(', ')}` });
        }
        if (!type || !text) {
          return sendJson(400, { error: 'Campos obrigatórios: type, text' });
        }

        const evt = eventBus.emitEvent({
          agentId,
          type,
          priority,
          sku,
          messageId,
          title: payload.title || null,
          text,
          metadata: { simulated: true }
        });

        return sendJson(200, { success: true, event: evt });
      } catch (err) {
        return sendJson(400, { error: 'Payload JSON inválido: ' + err.message });
      }
    });
    return;
  }

  // 3. API: Listar Arquivos / Planilhas Disponíveis
  if (req.method === 'GET' && urlPath === '/api/files') {
    return sendJson(200, {
      files: getAvailableFiles()
    });
  }

  // 3.5 API: Preview de SKUs do Lote (Agente 3)
  if (req.method === 'GET' && urlPath === '/api/batch/preview') {
    const urlObj = new URL(req.url, 'http://localhost:3000');
    const fileParam = urlObj.searchParams.get('file');
    const limitParam = urlObj.searchParams.get('limit') || '10';
    return sendJson(200, getBatchPreview(fileParam, limitParam));
  }

  // 4. API: Upload de Nova Planilha / Fonte de Dados
  if (req.method === 'POST' && urlPath === '/api/upload') {
    if (!authenticateRequest(req, res)) return;
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      try {
        const { filename, base64, agent } = JSON.parse(body || '{}');
        if (!filename || !base64) {
          return sendJson(400, { error: 'Campos "filename" e "base64" são obrigatórios' });
        }

        const ext = path.extname(filename).toLowerCase();
        if (!['.xls', '.xlsx', '.csv'].includes(ext)) {
          return sendJson(400, { error: 'Formato inválido. Apenas planilhas .xls, .xlsx ou .csv são permitidas.' });
        }

        // Sanitiza o nome do arquivo
        const baseName = path.basename(filename, ext).replace(/[^a-zA-Z0-9_-]/g, '_');
        const safeName = `${baseName}_${Date.now()}${ext}`;
        const targetPath = path.join(UPLOADS_DIR, safeName);

        const buffer = Buffer.from(base64, 'base64');
        fs.writeFileSync(targetPath, buffer);

        console.log(`[Upload] Arquivo salvo: ${targetPath} (${buffer.length} bytes) para ${agent || 'geral'}`);

        let extractedCount = 0;
        if (ext === '.xlsx' || ext === '.xls') {
          try {
            const script = path.join(SCRAPER_DIR, 'create_lote.mjs');
            const outCsv = path.join(SCRAPER_DIR, 'lote_d1fae5.csv');

            // Arquiva lote anterior se existir para não sobrescrever sem histórico
            if (fs.existsSync(outCsv)) {
              try {
                const bakPath = path.join(SCRAPER_DIR, `lote_d1fae5_${Date.now()}.csv.bak`);
                fs.copyFileSync(outCsv, bakPath);
                addLog(`📦 [BACKUP LOTE] Lote anterior arquivado em: ${path.basename(bakPath)}`);
              } catch {}
            }

            execFileSync(process.execPath, [script, '--input', targetPath, '--output', outCsv], { cwd: SCRAPER_DIR });
            if (fs.existsSync(outCsv)) {
              const lines = fs.readFileSync(outCsv, 'utf-8').trim().split('\n');
              extractedCount = Math.max(0, lines.length - 1);
            }
            addLog(`📥 [PLANILHA ATIVADA] Arquivo ${filename} carregado e extraído com ${extractedCount} produtos no lote.`);
          } catch (e) {
            console.warn('Erro ao extrair planilha:', e.message);
          }
        }

        activeSpreadsheetPath = targetPath;
        saveActiveBatchState(activeSpreadsheetPath);
        agentTelemetry.activeSpreadsheet = activeSpreadsheetPath;

        return sendJson(200, {
          success: true,
          filename: safeName,
          originalName: filename,
          filePath: targetPath,
          size: buffer.length,
          extractedCount
        });
      } catch (err) {
        console.error('[Upload] Erro:', err);
        return sendJson(500, { error: err.message });
      }
    });
    return;
  }

  // 4.5 API: Lote / Planilha Ativa Compartilhada
  if (req.method === 'GET' && urlPath === '/api/active-batch') {
    const active = resolveActiveSpreadsheet();
    const base = active ? path.basename(active) : null;
    return sendJson(200, {
      activeSpreadsheet: active,
      filename: base,
      downloadUrl: base ? `/uploads/${encodeURIComponent(base)}` : null
    });
  }

  if (req.method === 'POST' && urlPath === '/api/active-batch') {
    if (!authenticateRequest(req, res)) return;
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      try {
        const payload = JSON.parse(body || '{}');
        const candidate = payload.path || payload.filePath || payload.filename || payload.query;
        const resolved = resolveActiveSpreadsheet(candidate);
        if (resolved && fs.existsSync(resolved)) {
          activeSpreadsheetPath = resolved;
          saveActiveBatchState(activeSpreadsheetPath);
          agentTelemetry.activeSpreadsheet = activeSpreadsheetPath;

          // Se for uma planilha Excel (.xlsx), extrai imediatamente para lote_d1fae5.csv
          if (/\.(xlsx?)$/i.test(activeSpreadsheetPath)) {
            try {
              const lotePath = path.resolve(SCRAPER_DIR, 'lote_d1fae5.csv');
              const script = path.join(SCRAPER_DIR, 'create_lote.mjs');
              execFileSync(process.execPath, [script, '--input', activeSpreadsheetPath, '--output', lotePath], { cwd: SCRAPER_DIR });
              addLog(`⚡ [LOTE SINCRONIZADO] Planilha ${path.basename(activeSpreadsheetPath)} extraída para ${path.basename(lotePath)}.`);
            } catch (e) {
              console.error('Erro ao extrair lote:', e.message);
            }
          }

          addLog(`📄 [LOTE DEFINIDO] Planilha ${path.basename(activeSpreadsheetPath)} definida como lote ativo.`);
          return sendJson(200, { success: true, activeSpreadsheet: activeSpreadsheetPath, filename: path.basename(activeSpreadsheetPath) });
        }
        return sendJson(400, { error: 'Caminho de arquivo inválido ou não encontrado' });
      } catch (e) {
        return sendJson(500, { error: e.message });
      }
    });
    return;
  }

  // 5. API: Iniciar Agente
  if (req.method === 'POST' && urlPath === '/api/agents/start') {
    if (!authenticateRequest(req, res)) return;
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', async () => {
      try {
        const payload = JSON.parse(body || '{}');
        const { agent, options } = payload;
        if (!agent || typeof agent !== 'string') {
          return sendJson(400, { error: 'Campo "agent" é obrigatório (agent0, agent1, agent2, agent3, agent4, agent5)' });
        }
        const validatedOpts = validateAgentOptions(agent, options || {}, UPLOADS_DIR);
        const result = await startAgent(agent, validatedOpts);
        return sendJson(200, result);
      } catch (err) {
        if (err instanceof ValidationError || err?.statusCode === 400) {
          return sendJson(400, { error: err.message });
        }
        if (err?.statusCode === 409) {
          return sendJson(409, { error: err.message });
        }
        return sendJson(500, { error: err.message });
      }
    });
    return;
  }

  // 5b. API: Gerar Kit / Combo de Múltiplos Produtos (Agente 2)
  if (req.method === 'POST' && urlPath === '/api/agents/create-kit') {
    if (!authenticateRequest(req, res)) return;
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', async () => {
      try {
        const payload = JSON.parse(body || '{}');
        const { skus, orientacao, model, discountPercent } = payload;
        if (!skus || !Array.isArray(skus) || skus.length < 2) {
          return sendJson(400, { error: 'Informe pelo menos 2 códigos SKUs para gerar o kit.' });
        }
        const validSkus = validateSkus(skus);
        const { generateKit } = await import('./kit_generator.mjs');
        const kit = await generateKit({
          skus: validSkus,
          orientacao: orientacao || '',
          model: model || agent2ActiveModel,
          discountPercent: Number(discountPercent) || 0
        });

        // Registra histórico
        try {
          recordExecution({
            agentId: 'agent2',
            agentName: 'Agente 2 — IA Vision & SEO',
            actionName: 'Criação de Kit / Combo',
            summary: `Kit gerado com sucesso: "${kit.titulo_shopee}" (${validSkus.join(' + ')})`,
            itemsProcessed: validSkus.length,
            status: 'success',
            details: { kitSku: kit.sku, skus: validSkus, preco: kit.preco }
          });
        } catch {}

        return sendJson(200, { success: true, kit });
      } catch (err) {
        if (err instanceof ValidationError || err?.statusCode === 400) {
          return sendJson(400, { error: err.message });
        }
        console.error('Erro ao gerar kit:', err);
        return sendJson(500, { error: err.message });
      }
    });
    return;
  }

  // 5c. API: Gerar Anúncio Multi-Modelo (Código ALL com SKU Pai, Título do SKU e Títulos das Variações)
  if (req.method === 'POST' && urlPath === '/api/agents/create-multi-model') {
    if (!authenticateRequest(req, res)) return;
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', async () => {
      try {
        const payload = JSON.parse(body || '{}');
        const { parentSku, modelos, nomesModelos, tamanhos, preco, titulo, genero, autoPublish, approvalId } = payload;

        if (approvalId && cancelledApprovalIds.has(approvalId)) {
          return sendJson(409, { error: 'Este card de Código ALL foi interrompido pelo operador.', cancelled: true });
        }
        if (approvalId) {
          pendingEstrutura1Approvals.delete(approvalId);
        }
        
        if (!parentSku || typeof parentSku !== 'string' || !parentSku.trim()) {
          return sendJson(400, { error: 'O SKU Pai mestre é obrigatório para preencher o campo Dados Gerais do Magis5.' });
        }
        if (!modelos || !Array.isArray(modelos) || modelos.length === 0) {
          return sendJson(400, { error: 'Informe pelo menos 1 modelo (ex: ADV256BL, ADV257BL, ADV341BL).' });
        }
        const safeParentSku = validateSku(parentSku);
        const safeModelos = validateSkus(modelos);

        agentTelemetry.currentAgent = 'agent2';
        agentTelemetry.status = 'running';
        agentTelemetry.currentSku = parentSku;
        agentTelemetry.currentStep = 'Criando Código ALL';
        agentTelemetry.stepDetail = `Processando modelos: ${modelos.join(', ')}`;
        agentTelemetry.startTime = Date.now();
        addLog(`🧩 [AGENTE 2] Iniciando geração do Código ALL para SKU Pai: ${parentSku}`);
        addLog(`   • Modelos selecionados (${modelos.length}): ${modelos.join(', ')}`);
        addLog(`   • Grade de tamanhos: ${(tamanhos || ['PP','P','M','G','GG','G1','G2']).join(', ')}`);

        const { generateMultiModelProduct } = await import('./multi_model_generator.mjs');
        const product = await generateMultiModelProduct({
          parentSku: safeParentSku,
          modelos: safeModelos,
          nomesModelos: (nomesModelos && typeof nomesModelos === 'object') ? nomesModelos : null,
          tamanhos,
          preco: preco ? Number(preco) : null,
          titulo: titulo || '',
          genero: genero || null
        });

        addLog(`✅ [AGENTE 2] Código ALL criado com sucesso: SKU Pai "${product.sku}" com ${product.total_variacoes} variações`);
        addLog(`   • Título Shopee: ${product.titulo_shopee}`);
        addLog(`   • Arquivo salvo em: produtos/${product.sku}.json`);
        agentTelemetry.status = 'done';
        agentTelemetry.currentStep = 'Código ALL Pronto';
        agentTelemetry.stepDetail = `${product.total_variacoes} variações salvas`;

        // Registra histórico
        try {
          recordExecution({
            agentId: 'agent2',
            agentName: 'Agente 2 — IA Vision & SEO',
            actionName: 'Criação Multi-Modelo (Código ALL)',
            summary: `Código ALL gerado com sucesso: SKU Pai "${product.sku}" com ${product.total_variacoes} variações (${modelos.join(', ')})`,
            itemsProcessed: product.total_variacoes,
            status: 'success',
            details: { parentSku: product.sku, modelos, variacoes: product.total_variacoes }
          });
        } catch {}

        return sendJson(200, { success: true, product });
      } catch (err) {
        addLog(`❌ [AGENTE 2 ERROR] Erro no Código ALL: ${err.message}`, 'stderr');
        agentTelemetry.status = 'error';
        console.error('Erro ao gerar multi-modelo:', err);
        return sendJson(500, { error: err.message });
      }
    });
    return;
  }

  // 5d. API: Edição em Massa — Pré-visualização (Bulk Preview)
  if (req.method === 'POST' && urlPath === '/api/bulk/preview') {
    if (!authenticateRequest(req, res)) return;
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', async () => {
      try {
        const payload = JSON.parse(body || '{}');
        const { previewBulkEdit } = await import('./bulk_editor.mjs');
        const result = previewBulkEdit(payload);
        return sendJson(200, { success: true, ...result });
      } catch (err) {
        console.error('Erro no preview de edição em massa:', err);
        return sendJson(500, { error: err.message });
      }
    });
    return;
  }

  // 5e. API: Edição em Massa — Aplicar (Bulk Apply)
  if (req.method === 'POST' && urlPath === '/api/bulk/apply') {
    if (!authenticateRequest(req, res)) return;
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', async () => {
      try {
        const payload = JSON.parse(body || '{}');
        const { applyBulkEdit } = await import('./bulk_editor.mjs');
        const result = applyBulkEdit(payload);
        addLog(`⚡ [EDIÇÃO EM MASSA] ${result.updatedCount} produtos atualizados com sucesso (${payload.targetField || 'campo'}).`);
        return sendJson(200, { success: true, ...result });
      } catch (err) {
        console.error('Erro ao aplicar edição em massa:', err);
        return sendJson(500, { error: err.message });
      }
    });
    return;
  }

  // 5f. API: Preset de Medidas FUSION
  if (req.method === 'POST' && urlPath === '/api/bulk/preset/fusion-measurements') {
    if (!authenticateRequest(req, res)) return;
    try {
      const { applyFusionMeasurementsPreset } = await import('./bulk_editor.mjs');
      const result = applyFusionMeasurementsPreset();
      addLog(`📏 [PRESET FUSION] ${result.updatedCount} camisas FUSION atualizadas com a tabela de medidas oficial da foto!`);
      return sendJson(200, { success: true, ...result });
    } catch (err) {
      return sendJson(500, { error: err.message });
    }
  }


  // 6. API: Parar Agente e Esteira
  if (req.method === 'POST' && urlPath === '/api/agents/stop') {
    if (!authenticateRequest(req, res)) return;
    const stopResult = stopCurrentAgent();
    return sendJson(200, {
      success: true,
      stopped: stopResult.stopped,
      killedPids: stopResult.killedPids,
      cancelledTasks: stopResult.cancelledTasks
    });
  }

  // 6b. API: Histórico de Ações por Agente
  if (req.method === 'GET' && urlPath === '/api/agents/history') {
    if (!authenticateRequest(req, res)) return;
    try {
      const history = loadHistory();
      const queryAgent = parsedUrl.searchParams.get('agent');
      if (queryAgent) {
        const filtered = history.filter(h => h.agentId === queryAgent);
        return sendJson(200, { success: true, count: filtered.length, history: filtered });
      }
      return sendJson(200, { success: true, count: history.length, history });
    } catch (e) {
      return sendJson(500, { error: e.message });
    }
  }

  // ─────────────────────────────────────────────────────────────────────────
  // 6c. APIs de Persistência de Conversas & Histórico (SQLite Nativo)
  // ─────────────────────────────────────────────────────────────────────────
  
  // Resumo de todas as conversas (sidebar)
  if (req.method === 'GET' && urlPath === '/api/chats') {
    if (!authenticateRequest(req, res)) return;
    try {
      const summary = chatRepo.getConversationsSummary();
      return sendJson(200, { success: true, conversations: summary });
    } catch (err) {
      return sendJson(500, { error: err.message });
    }
  }

  // Mensagens paginadas de uma conversa
  const chatMessagesGetMatch = urlPath.match(/^\/api\/chats\/([a-zA-Z0-9_-]+)(?:\/messages)?$/);
  if (req.method === 'GET' && chatMessagesGetMatch) {
    if (!authenticateRequest(req, res)) return;
    try {
      const targetAgent = chatMessagesGetMatch[1];
      const limit = parsedUrl.searchParams.get('limit') || 50;
      const before = parsedUrl.searchParams.get('before') || null;
      const result = chatRepo.getMessages(targetAgent, { limit, before });
      return sendJson(200, { success: true, ...result });
    } catch (err) {
      return sendJson(500, { error: err.message });
    }
  }

  // Salvar mensagem de forma idempotente (usuário, agente ou sistema)
  const chatMessagesPostMatch = urlPath.match(/^\/api\/chats\/([a-zA-Z0-9_-]+)\/messages$/);
  if (req.method === 'POST' && chatMessagesPostMatch) {
    if (!authenticateRequest(req, res)) return;
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      try {
        const targetAgent = chatMessagesPostMatch[1];
        const payload = JSON.parse(body || '{}');
        const message = chatRepo.saveMessage({
          id: payload.id || crypto.randomUUID(),
          agentId: targetAgent,
          role: payload.role || 'user',
          type: payload.type || 'text',
          content: payload.content || '',
          metadata: payload.metadata || null,
          status: payload.status || 'enviada',
          createdAt: payload.createdAt || new Date().toISOString()
        });
        return sendJson(200, { success: true, message });
      } catch (err) {
        return sendJson(500, { error: err.message });
      }
    });
    return;
  }

  // Resolver / Atualizar Card de Aprovação (Checkpoint)
  const chatApprovalMatch = urlPath.match(/^\/api\/chats\/messages\/([^/]+)\/approval$/);
  if (req.method === 'PATCH' && chatApprovalMatch) {
    if (!authenticateRequest(req, res)) return;
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      try {
        const messageId = chatApprovalMatch[1];
        const payload = JSON.parse(body || '{}');
        const result = chatRepo.updateApproval(messageId, {
          decision: payload.decision,
          decidedAt: payload.decidedAt || new Date().toISOString(),
          metadata: payload.metadata
        });
        return sendJson(200, { success: true, ...result });
      } catch (err) {
        return sendJson(500, { error: err.message });
      }
    });
    return;
  }

  // Marcar conversa como lida (zera contador)
  const chatReadMatch = urlPath.match(/^\/api\/chats\/([a-zA-Z0-9_-]+)\/read$/);
  if (req.method === 'POST' && chatReadMatch) {
    if (!authenticateRequest(req, res)) return;
    try {
      const targetAgent = chatReadMatch[1];
      const result = chatRepo.markAsRead(targetAgent);
      return sendJson(200, result);
    } catch (err) {
      return sendJson(500, { error: err.message });
    }
  }

  // Salvar rascunho de texto digitado no input
  const chatDraftMatch = urlPath.match(/^\/api\/chats\/([a-zA-Z0-9_-]+)\/draft$/);
  if (req.method === 'PUT' && chatDraftMatch) {
    if (!authenticateRequest(req, res)) return;
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      try {
        const targetAgent = chatDraftMatch[1];
        const payload = JSON.parse(body || '{}');
        const result = chatRepo.saveDraft(targetAgent, payload.draft || '');
        return sendJson(200, result);
      } catch (err) {
        return sendJson(500, { error: err.message });
      }
    });
    return;
  }

  // Limpar conversa do agente selecionado
  const chatDeleteMatch = urlPath.match(/^\/api\/chats\/([a-zA-Z0-9_-]+)$/);
  if (req.method === 'DELETE' && chatDeleteMatch) {
    if (!authenticateRequest(req, res)) return;
    try {
      const targetAgent = chatDeleteMatch[1];
      const result = chatRepo.clearConversation(targetAgent);
      return sendJson(200, result);
    } catch (err) {
      return sendJson(500, { error: err.message });
    }
  }

  // Exportar histórico da conversa (JSON ou TXT)
  const chatExportMatch = urlPath.match(/^\/api\/chats\/([a-zA-Z0-9_-]+)\/export$/);
  if (req.method === 'GET' && chatExportMatch) {
    if (!authenticateRequest(req, res)) return;
    try {
      const targetAgent = chatExportMatch[1];
      const format = parsedUrl.searchParams.get('format') || 'json';
      const exp = chatRepo.exportConversation(targetAgent, format);
      res.writeHead(200, {
        'Content-Type': exp.mime,
        'Content-Disposition': `attachment; filename="${exp.filename}"`,
        'Cache-Control': 'no-cache'
      });
      res.end(exp.data);
      return;
    } catch (err) {
      return sendJson(500, { error: err.message });
    }
  }

  // ═══════════════════════════════════════════════════════════════════════
  // APIs da Sala dos Agentes (Discussão Compartilhada & Ações Propostas)
  // ═══════════════════════════════════════════════════════════════════════

  // Registro de Agentes Participantes da Sala
  if (req.method === 'GET' && urlPath === '/api/room/registry') {
    if (!authenticateRequest(req, res)) return;
    return sendJson(200, {
      success: true,
      agents: roomOrchestrator.AGENTS_REGISTRY,
      config: roomOrchestrator.ROOM_CONFIG
    });
  }

  // Dispara uma rodada de discussão na Sala dos Agentes ou processa intenção da esteira
  if (req.method === 'POST' && urlPath === '/api/room/discuss') {
    if (!authenticateRequest(req, res)) return;
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', async () => {
      try {
        const payload = JSON.parse(body || '{}');
        const roomId = payload.roomId || 'group_room';

        // Se o usuário incluiu uma nova mensagem, grava antes de analisar
        if (payload.userMessage) {
          const userContent = payload.userMessage.content || '';
          chatRepo.saveMessage({
            id: payload.userMessage.id || crypto.randomUUID(),
            agentId: roomId,
            senderId: 'user',
            round: payload.round || 0,
            role: 'user',
            type: 'text',
            content: userContent,
            metadata: payload.userMessage.metadata || null,
            status: 'enviada',
            createdAt: payload.userMessage.createdAt || new Date().toISOString()
          });

          // Analisa a intenção da mensagem (Determinístico em código)
          const intent = pipelineRunner.parseRoomIntent(userContent);

          // 1. Comando da Esteira (pausar, retomar, cancelar, retomar falhos)
          if (intent.type === 'COMMAND') {
            if (intent.command === 'pausar') {
              pipelineRunner.pausePipeline();
              return sendJson(200, { success: true, isCommand: true, command: 'pausar' });
            }
            if (intent.command === 'retomar') {
              pipelineRunner.resumePipeline();
              return sendJson(200, { success: true, isCommand: true, command: 'retomar' });
            }
            if (intent.command === 'cancelar') {
              const stopRes = stopCurrentAgent();
              if (!stopRes.cancelledTasks.includes('pipeline')) {
                pipelineRunner.cancelPipeline();
              }
              return sendJson(200, { success: true, isCommand: true, command: 'cancelar', ...stopRes });
            }
            if (intent.command === 'retomar_falhos') {
              const retryRes = await pipelineRunner.retryFailedSkus((ag, opts) => startAgent(ag, { ...opts, fromPipeline: true }));
              return sendJson(200, { success: true, isCommand: true, command: 'retomar_falhos', retryRes });
            }
          }

          // 2. Disparo Determinístico da Esteira (apenas lista de SKUs ou comando /esteira)
          if (intent.type === 'PIPELINE_TRIGGER') {
            const skus = intent.skus;
            if (skus.length >= 2 && !payload.options?.structure) {
              // Quando há 2 ou mais SKUs, pergunta qual estrutura o operador deseja usar!
              const skusListStr = skus.join(', ');
              const decisionId = 'structure_prompt_' + Date.now();
              pendingEstrutura1Approvals.add(decisionId);
              const skusJson = JSON.stringify(skus).replace(/"/g, '&quot;');
              
              const promptCardHtml = `
                <div class="chat-approval-card" id="card-${decisionId}" style="border-left: 4px solid #8B5CF6; background: rgba(15, 23, 42, 0.95); border: 1px solid rgba(139, 92, 246, 0.35); border-radius: 12px; padding: 14px; margin-top: 8px; box-shadow: 0 4px 14px rgba(0,0,0,0.35);">
                  <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 8px; flex-wrap: wrap; gap: 6px;">
                    <div style="font-size: 0.76rem; font-weight: 800; color: #A78BFA; letter-spacing: 0.04em; display: flex; align-items: center; gap: 6px;">
                      <span>✋</span> AGUARDANDO VOCÊ &bull; ESTRUTURA DO LOTE (${skus.length} SKUs)
                    </div>
                    <span style="font-size: 0.68rem; font-weight: 800; background: #8B5CF6; color: #fff; padding: 2px 8px; border-radius: 999px;">ESCOLHA O FORMATO</span>
                  </div>

                  <div style="font-size: 0.92rem; font-weight: 700; color: #F8FAFC; margin-bottom: 8px;">
                    Como você deseja publicar estes ${skus.length} produtos na Shopee?
                  </div>

                  <div style="font-size: 0.82rem; color: #CBD5E1; line-height: 1.5; margin-bottom: 12px; background: rgba(0,0,0,0.25); padding: 10px; border-radius: 8px;">
                    <div><strong>Códigos identificados:</strong> <code style="color: #38BDF8;">${escapeHtml(skusListStr)}</code></div>
                    <div style="margin-top: 6px; color: #94A3B8; font-size: 0.78rem;">
                      • <strong>Código ALL (Recomendado):</strong> Unifica todos os modelos em 1 único anúncio campeão com as estampas como variações.<br/>
                      • <strong>Anúncios Separados:</strong> Cadastra cada SKU individualmente em anúncios separados na Shopee.
                    </div>
                  </div>

                  <div style="display: flex; gap: 8px; flex-wrap: wrap;">
                    <button class="btn-action-primary" style="background: #8B5CF6; border-color: #7C3AED; color: #fff; font-weight: 700; padding: 8px 16px; font-size: 0.82rem; cursor: pointer; border-radius: 6px;" onclick="chooseEstrutura1ForBatch(${skusJson}, '${decisionId}')">
                      🧩 Código ALL (1 Anúncio Campeão com Variações)
                    </button>
                    <button class="btn-action-secondary" style="background: rgba(255,255,255,0.08); border: 1px solid rgba(255,255,255,0.2); color: #E2E8F0; padding: 8px 16px; font-size: 0.82rem; cursor: pointer; border-radius: 6px;" onclick="chooseSeparatedForBatch(${skusJson}, '${decisionId}')">
                      📦 Anúncios Separados (Individual por SKU)
                    </button>
                  </div>
                </div>
              `;

              chatRepo.saveMessage({
                id: decisionId,
                agentId: 'group_room',
                role: 'agent',
                senderId: 'agent2',
                type: 'approval',
                content: `✋ **Mago reportando:** Identifiquei **${skus.length} SKUs** no seu lote (\`${skusListStr}\`). Como deseja que façamos o cadastro na Shopee?`,
                metadata: {
                  extraHtml: promptCardHtml,
                  isStructureDecision: true,
                  skus,
                  senderId: 'agent2',
                  stageState: 'waiting_user',
                  startedAt: new Date().toISOString()
                },
                status: 'enviada'
              });

              eventBus.emitEvent({
                agentId: 'agent2',
                type: 'decision_pending',
                priority: 'URGENT',
                sku: skus[0],
                messageId: decisionId,
                title: 'Mago • IA Vision & SEO',
                text: `Mago: lote de ${skus.length} SKUs detectado. Escolha a estrutura para publicar.`
              });

              return sendJson(200, { success: true, requiresStructureDecision: true, skus, decisionId });
            }

            const startRes = await pipelineRunner.startPipelineRun(
              intent.skus,
              payload.options || {},
              (ag, opts) => startAgent(ag, { ...opts, fromPipeline: true })
            );
            return sendJson(200, { success: true, isPipeline: true, ...startRes });
          }

          // 3. Mensagem Ambígua (texto misturado com SKUs) -> Pergunta ao operador
          if (intent.type === 'AMBIGUOUS') {
            const skusList = intent.skus;
            const skusAttr = (skusList.join(', ')).replace(/"/g, '&quot;');
            const skusJsonStr = JSON.stringify(skusList).replace(/"/g, '&quot;');
            const clarifyCard = `
              <div class="chat-ambiguous-card" style="border-left: 4px solid #F59E0B; background: rgba(245, 158, 11, 0.08); border-radius: 8px; padding: 12px; margin-top: 8px;">
                <div style="font-size: 0.75rem; font-weight: 700; color: #FBBF24; letter-spacing: 0.05em; margin-bottom: 4px;">
                  ⚠️ CONFIRMAÇÃO DE INTENÇÃO &bull; SALA DOS AGENTES
                </div>
                <div style="font-size: 0.85rem; color: #cbd5e1; margin-bottom: 10px; line-height: 1.4;">
                  Identifiquei <strong>${skusList.length} código(s) de SKU</strong> na sua mensagem (${skusList.map(s => `<code>${s}</code>`).join(', ')}). Deseja iniciar a esteira automática completa para eles ou continuar a discussão entre os agentes?
                </div>
                <div style="display: flex; gap: 8px; flex-wrap: wrap;">
                  <button class="btn-action-primary" style="background: #3B82F6; border-color: #2563EB; padding: 6px 14px; font-size: 0.82rem;" onclick="triggerPipelineForSkus(${skusJsonStr})">
                    🚀 Iniciar Esteira para ${skusAttr}
                  </button>
                  <button class="btn-action-secondary" style="background: rgba(255,255,255,0.08); border-color: rgba(255,255,255,0.15); padding: 6px 14px; font-size: 0.82rem;" onclick="triggerRoomDiscussionAfterAmbiguous()">
                    💬 Apenas Discutir na Sala
                  </button>
                </div>
              </div>
            `;
            chatRepo.sendMessage(roomId, {
              id: 'clarify_' + Date.now(),
              role: 'system',
              sender_id: 'system',
              type: 'status',
              content: `Aguardando sua escolha sobre como proceder com os SKUs identificados:`,
              metadata: { extraHtml: clarifyCard, ambiguousSkus: skusList },
              status: 'respondida'
            });
            return sendJson(200, { success: true, isAmbiguous: true, skus: skusList });
          }

          // Se a mensagem for discussão pura, coloca a sala em discussing
          chatRepo.updateRoomState(roomId, { status: 'discussing' });
        }

        const result = await roomOrchestrator.runDiscussionStep(roomId, {
          forceResume: payload.forceResume || false
        });

        return sendJson(200, { success: true, ...result });
      } catch (err) {
        return sendJson(500, { error: err.message });
      }
    });
    return;
  }

  // --- Rotas da Esteira Integrada (Pipeline) ---
  
  // Status da esteira ativa ou último run (Snapshot completo para Barra, Matriz, Sidebar e Perfil)
  if (req.method === 'GET' && urlPath === '/api/pipeline/active') {
    if (!authenticateRequest(req, res)) return;
    const snapshot = pipelineRunner.getPipelineSnapshot(agentTelemetry);
    return sendJson(200, snapshot);
  }

  // Iniciar esteira diretamente via API
  if (req.method === 'POST' && urlPath === '/api/pipeline/start') {
    if (!authenticateRequest(req, res)) return;
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', async () => {
      try {
        const payload = JSON.parse(body || '{}');
        const rawSkus = Array.isArray(payload.skus) ? payload.skus : (payload.sku ? [payload.sku] : []);
        const skus = validateSkus(rawSkus);
        const safeOpts = payload.options ? validateAgentOptions('agent0', payload.options, UPLOADS_DIR) : {};
        const result = await pipelineRunner.startPipelineRun(skus, safeOpts, (ag, opts) => startAgent(ag, { ...opts, fromPipeline: true }));
        return sendJson(200, result);
      } catch (e) {
        if (e instanceof ValidationError || e?.statusCode === 400) {
          return sendJson(400, { error: e.message });
        }
        return sendJson(500, { error: e.message });
      }
    });
    return;
  }

  // Escolha de estrutura para lote (Estrutura 1 vs Anúncios Separados)
  if (req.method === 'POST' && urlPath === '/api/pipeline/structure-choice') {
    if (!authenticateRequest(req, res)) return;
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', async () => {
      try {
        const payload = JSON.parse(body || '{}');
        const { skus, choice, decisionId, parentSku } = payload;
        if (!skus || !Array.isArray(skus) || skus.length === 0) {
          return sendJson(400, { error: 'Lista de SKUs obrigatória' });
        }

        if (decisionId) {
          if (cancelledApprovalIds.has(decisionId)) {
            return sendJson(409, { error: 'Esta decisão de lote foi interrompida pelo operador.', cancelled: true });
          }
          pendingEstrutura1Approvals.delete(decisionId);
          try {
            const label = choice === 'estrutura1'
              ? '✓ Código ALL (1 Anúncio Campeão com Variações) selecionado pelo operador'
              : '✓ Anúncios Separados (Individual por SKU) selecionados pelo operador';
            const color = choice === 'estrutura1' ? '#10B981' : '#38BDF8';
            chatRepo.saveMessage({
              id: decisionId,
              agentId: 'group_room',
              role: 'agent',
              senderId: 'agent2',
              type: 'approval',
              content: `✋ **Mago reportando:** Identifiquei **${skus.length} SKUs** no seu lote (\`${skus.join(', ')}\`). Formato definido pelo operador.`,
              metadata: {
                extraHtml: `<div class="chat-approval-card" id="card-${decisionId}" style="border-left: 4px solid ${color}; background: rgba(15, 23, 42, 0.7); border-radius: 8px; padding: 10px 14px; margin-top: 8px;"><div style="font-size: 0.84rem; color: ${color}; font-weight: 700;">${label}</div></div>`,
                isStructureDecision: true,
                skus,
                senderId: 'agent2',
                stageState: 'completed',
                decidedAt: new Date().toISOString()
              },
              status: 'respondida'
            });
          } catch (_) {}
        }

        if (choice === 'individual') {
          const startRes = await pipelineRunner.startPipelineRun(
            skus,
            { structure: 'individual', ...payload.options },
            (ag, opts) => startAgent(ag, { ...opts, fromPipeline: true })
          );
          return sendJson(200, { success: true, choice: 'individual', ...startRes });
        }

        if (choice === 'estrutura1') {
          const abortSignal = startInProcessTask();
          const isBandana = skus.some(s => /^T\d+/i.test(s));
          const effectiveParentSku = parentSku || (isBandana ? `BANDANA_BRK_${skus[0]}_${skus[skus.length - 1]}` : `${skus[0]}_M${skus.length}`);
          const { generateMultiModelProduct, findLocalPhotos, loadSankhyaCodeMap } = await import('./multi_model_generator.mjs');

          const buildAndEmitEstrutura1Card = async () => {
            if (abortSignal.aborted) {
              const cancelErr = new Error('Interrompido pelo operador');
              cancelErr.isOperatorCancelled = true;
              throw cancelErr;
            }
            if (pipelineRunner.getLeonardoEnabled()) {
              const unenhanced = skus.filter(s => {
                const st = pipelineRunner.inspectLeonardoSkuStatus(s);
                return st.photoCount > 0 && !st.isEnhanced;
              });
              if (unenhanced.length > 0) {
                try {
                  await startAgent('agent6', { sku: unenhanced.join(','), fromPipeline: true });
                } catch (e6) {
                  if (e6?.isOperatorCancelled || abortSignal.aborted) throw e6;
                }
              }
            }
            if (abortSignal.aborted) {
              const cancelErr = new Error('Interrompido pelo operador');
              cancelErr.isOperatorCancelled = true;
              throw cancelErr;
            }
            const prod = await generateMultiModelProduct({
              parentSku: effectiveParentSku,
              modelos: skus,
              preco: isBandana ? 34.90 : null
            });
            if (abortSignal.aborted) {
              const cancelErr = new Error('Interrompido pelo operador');
              cancelErr.isOperatorCancelled = true;
              throw cancelErr;
            }

            const approvalId = 'approval_publish_' + effectiveParentSku + '_' + Date.now();
            pendingEstrutura1Approvals.add(approvalId);
            const varInputsHtml = (prod.modelos_info || []).map((mInfo, idx) => `
              <div style="display: flex; align-items: center; gap: 8px; margin-bottom: 6px;">
                <span style="min-width: 78px; font-family: var(--font-mono, monospace); font-size: 0.78rem; font-weight: 700; color: #38BDF8; background: rgba(56,189,248,0.12); border: 1px solid rgba(56,189,248,0.3); padding: 4px 8px; border-radius: 5px; text-align: center;">
                  ${escapeHtml(mInfo.sku)}
                </span>
                <input
                  type="text"
                  class="all-var-input-${approvalId}"
                  data-sku="${escapeHtml(mInfo.sku)}"
                  value="${escapeHtml(mInfo.nome)}"
                  maxlength="20"
                  placeholder="Título da variação ${idx + 1} (ex: ${escapeHtml(mInfo.nome)})"
                  style="flex: 1; background: rgba(0,0,0,0.45); border: 1px solid rgba(255,255,255,0.2); color: #F8FAFC; padding: 6px 10px; border-radius: 6px; font-size: 0.83rem; font-weight: 600;"
                />
              </div>
            `).join('');

            const skusJsonAttr = JSON.stringify(skus).replace(/"/g, '&quot;');
            const defaultPrice = (prod.preco.preco_sem_promocao || (isBandana ? 34.90 : 139.90));

            const cardHtml = `
              <div class="chat-approval-card" id="card-${approvalId}" data-is-fallback="false" style="border-left: 4px solid #10B981; background: rgba(15, 23, 42, 0.96); border: 1px solid rgba(16, 185, 129, 0.38); border-radius: 12px; padding: 14px; margin-top: 8px; box-shadow: 0 4px 14px rgba(0,0,0,0.35);">
                <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 10px; flex-wrap: wrap; gap: 6px;">
                  <div style="font-size: 0.76rem; font-weight: 800; color: #34D399; letter-spacing: 0.04em; display: flex; align-items: center; gap: 6px;">
                    <span>✋</span> DEFINA O TÍTULO DO SKU E DAS VARIAÇÕES &bull; CÓDIGO ALL
                  </div>
                  <span style="font-size: 0.68rem; font-weight: 800; background: #10B981; color: #000; padding: 2px 8px; border-radius: 999px;">${prod.total_variacoes} VARIAÇÕES</span>
                </div>

                <div style="margin-bottom: 10px;">
                  <label style="display: block; font-size: 0.74rem; font-weight: 700; color: #94A3B8; text-transform: uppercase; margin-bottom: 4px;">
                    🏷️ Código / SKU Pai no Magis5:
                  </label>
                  <input
                    type="text"
                    id="all-parent-${approvalId}"
                    value="${escapeHtml(effectiveParentSku)}"
                    style="width: 100%; background: rgba(0,0,0,0.45); border: 1px solid rgba(56,189,248,0.35); color: #38BDF8; padding: 7px 10px; border-radius: 6px; font-family: var(--font-mono, monospace); font-size: 0.85rem; font-weight: 700;"
                  />
                </div>

                <div style="margin-bottom: 12px;">
                  <label style="display: block; font-size: 0.74rem; font-weight: 700; color: #94A3B8; text-transform: uppercase; margin-bottom: 4px;">
                    ✨ Qual será o Título do SKU / Anúncio na Shopee? (até 60 caracteres):
                  </label>
                  <input
                    type="text"
                    id="all-title-${approvalId}"
                    value="${escapeHtml(prod.titulo_shopee)}"
                    maxlength="60"
                    placeholder="Digite o título principal do anúncio..."
                    style="width: 100%; background: rgba(0,0,0,0.45); border: 1px solid rgba(16,185,129,0.45); color: #F8FAFC; padding: 8px 10px; border-radius: 6px; font-size: 0.88rem; font-weight: 700;"
                  />
                </div>

                <div style="margin-bottom: 12px; background: rgba(0,0,0,0.25); padding: 10px; border-radius: 8px; border: 1px solid rgba(255,255,255,0.08);">
                  <label style="display: block; font-size: 0.74rem; font-weight: 700; color: #A78BFA; text-transform: uppercase; margin-bottom: 8px;">
                    🎨 Qual será o Título de cada Variação no Magis5? (até 20 caracteres):
                  </label>
                  ${varInputsHtml}
                </div>

                <div style="font-size: 0.78rem; color: #94A3B8; margin-bottom: 12px; display: flex; gap: 12px; flex-wrap: wrap;">
                  <span><strong>Preço:</strong> R$ ${defaultPrice.toFixed(2).replace('.', ',')}</span>
                  <span><strong>Fotos:</strong> ${prod.imagens.length} fotos oficiais</span>
                  <span><strong>Categoria:</strong> ${escapeHtml(prod.categoria_sugerida)}</span>
                </div>

                <div style="display: flex; gap: 8px;">
                  <button class="btn-action-primary" style="background: #10B981; border-color: #059669; color: #fff; font-weight: 700; padding: 9px 16px; font-size: 0.84rem; flex: 1; cursor: pointer; border-radius: 6px;" onclick="confirmCodigoAllAndPublish('${approvalId}', ${skusJsonAttr}, ${defaultPrice})">
                    ✓ Confirmar Títulos e Publicar na Magis5 (Código ALL)
                  </button>
                </div>
              </div>
            `;

            chatRepo.saveMessage({
              id: approvalId,
              agentId: 'group_room',
              role: 'agent',
              senderId: 'agent2',
              type: 'approval',
              content: `✋ **Mago & Wall-E reportando:** Antes de preencher o **Código ALL** no Magis5, confirme ou edite abaixo **qual será o Título do SKU (Anúncio)** e **qual será o Título de cada Variação**:`,
              metadata: {
                extraHtml: cardHtml,
                sku: effectiveParentSku,
                isPipelineCheckpoint: true,
                senderId: 'agent2',
                stageState: 'waiting_user',
                startedAt: new Date().toISOString()
              },
              status: 'enviada'
            });

            eventBus.emitEvent({
              agentId: 'agent2',
              type: 'approval_pending',
              priority: 'URGENT',
              sku: effectiveParentSku,
              messageId: approvalId,
              title: 'Mago • Código ALL',
              text: `Mago: defina o título do SKU e os títulos das variações antes de enviar ao Magis5`
            });

            return { prod, approvalId };
          };

          const sankhyaMap = loadSankhyaCodeMap();
          const hasSankhyaEntry = (rawSku) => {
            const u = String(rawSku).trim().toUpperCase();
            const base = u.replace(/_FULL$/i, '');
            return Boolean(
              sankhyaMap[u] ||
              sankhyaMap[base] ||
              sankhyaMap[`${base}_FULL`] ||
              sankhyaMap[`${base}M`] ||
              sankhyaMap[`${base}P`] ||
              sankhyaMap[`${base}G`]
            );
          };
          const missingSankhyaSkus = skus.filter(s => !hasSankhyaEntry(s));
          const missingPhotoSkus = skus.filter(s => findLocalPhotos(s).length === 0);
          if (missingSankhyaSkus.length > 0 || missingPhotoSkus.length > 0) {
            const needPrepSkus = Array.from(new Set([...missingSankhyaSkus, ...missingPhotoSkus]));
            const prepMsgId = 'est1_prep_' + Date.now();
            chatRepo.saveMessage({
              id: prepMsgId,
              agentId: 'group_room',
              role: 'agent',
              senderId: 'agent1',
              type: 'status',
              content: `📸 **Coletor reportando:** Identifiquei que **${needPrepSkus.length} SKU(s)** (\`${needPrepSkus.join(', ')}\`) ainda precisam de código Sankhya ou fotos oficiais. Coletando antes de montar o **Código ALL**...`,
              metadata: { senderId: 'agent1', stageState: 'running' },
              status: 'enviada'
            });

            (async () => {
              try {
                if (abortSignal.aborted) return;
                if (missingSankhyaSkus.length > 0) {
                  try {
                    await startAgent('agent0', { sku: missingSankhyaSkus.join(','), fromPipeline: true });
                  } catch (e0) {
                    if (e0?.isOperatorCancelled || abortSignal.aborted) throw e0;
                  }
                }
                if (abortSignal.aborted) return;
                if (missingPhotoSkus.length > 0) {
                  try {
                    await startAgent('agent1', { sku: missingPhotoSkus.join(','), fromPipeline: true });
                  } catch (e1) {
                    if (e1?.isOperatorCancelled || abortSignal.aborted) throw e1;
                  }
                }
                if (abortSignal.aborted) return;
                if (pipelineRunner.getLeonardoEnabled()) {
                  try {
                    await startAgent('agent6', { sku: skus.join(','), fromPipeline: true });
                  } catch (e6) {
                    if (e6?.isOperatorCancelled || abortSignal.aborted) throw e6;
                  }
                }
                if (abortSignal.aborted) return;
                await buildAndEmitEstrutura1Card();
              } catch (bgErr) {
                if (bgErr?.isOperatorCancelled || abortSignal.aborted || /interrompid[oa] pelo operador/i.test(bgErr?.message || '')) {
                  chatRepo.updateMessage(prepMsgId, {
                    content: `⏹️ **Preparação do Código ALL (\`${effectiveParentSku}\`) interrompida pelo operador.**`,
                    status: 'respondida',
                    metadata: { senderId: 'agent1', stageState: 'interrupted' }
                  });
                  return;
                }
                chatRepo.saveMessage({
                  id: 'est1_err_' + Date.now(),
                  agentId: 'group_room',
                  role: 'agent',
                  senderId: 'agent2',
                  type: 'error',
                  content: `❌ **Falha ao gerar Código ALL (${effectiveParentSku}):** ${bgErr.message}`,
                  metadata: { senderId: 'agent2', stageState: 'failed' },
                  status: 'enviada'
                });
              }
            })();

            return sendJson(200, { success: true, choice: 'estrutura1', collectingPhotosFirst: true, missingPhotoSkus: needPrepSkus, parentSku: effectiveParentSku });
          }

          const { prod, approvalId } = await buildAndEmitEstrutura1Card();
          return sendJson(200, { success: true, choice: 'estrutura1', product: prod, approvalId });
        }
      } catch (e) {
        if (e?.isOperatorCancelled || /interrompid[oa] pelo operador/i.test(e?.message || '')) {
          return sendJson(409, { error: 'Interrompido pelo operador', cancelled: true });
        }
        return sendJson(500, { error: e.message });
      }
    });
    return;
  }

  // Controle Liga/Desliga do Leonardo Da Vinci na esteira (padrão: ligado)
  if (urlPath === '/api/pipeline/toggle-leonardo' && (req.method === 'POST' || req.method === 'GET')) {
    if (!authenticateRequest(req, res)) return;
    if (req.method === 'GET') {
      return sendJson(200, { success: true, enableLeonardo: pipelineRunner.getLeonardoEnabled() });
    }
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      try {
        const payload = JSON.parse(body || '{}');
        const nextVal = payload.enabled !== undefined
          ? Boolean(payload.enabled)
          : !pipelineRunner.getLeonardoEnabled();
        const updated = pipelineRunner.setLeonardoEnabled(nextVal);
        addLog(`🎨 [ESTEIRA] Leonardo Da Vinci • Estúdio & Realismo ${updated ? 'ATIVADO' : 'DESATIVADO'} na esteira.`);
        return sendJson(200, { success: true, enableLeonardo: updated });
      } catch (e) {
        return sendJson(400, { error: e.message });
      }
    });
    return;
  }

  // Comandos de controle da esteira (pausar, retomar, cancelar, retomar_falhos)
  if (req.method === 'POST' && urlPath === '/api/pipeline/command') {
    if (!authenticateRequest(req, res)) return;
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', async () => {
      try {
        const payload = JSON.parse(body || '{}');
        const cmd = (payload.command || '').toLowerCase();
        if (cmd === 'pausar') {
          pipelineRunner.pausePipeline();
          return sendJson(200, { success: true, command: 'pausar' });
        }
        if (cmd === 'retomar') {
          pipelineRunner.resumePipeline();
          return sendJson(200, { success: true, command: 'retomar' });
        }
        if (cmd === 'cancelar') {
          const stopRes = stopCurrentAgent();
          if (!stopRes.cancelledTasks.includes('pipeline')) {
            pipelineRunner.cancelPipeline();
          }
          return sendJson(200, { success: true, command: 'cancelar', ...stopRes });
        }
        if (cmd === 'retomar_falhos') {
          const resRetry = await pipelineRunner.retryFailedSkus((ag, opts) => startAgent(ag, { ...opts, fromPipeline: true }));
          return sendJson(200, { success: true, command: 'retomar_falhos', ...resRetry });
        }
        return sendJson(400, { error: 'Comando desconhecido.' });
      } catch (e) {
        return sendJson(500, { error: e.message });
      }
    });
    return;
  }

  // Checkpoint de aprovação de publicação (Wall-E)
  if (req.method === 'POST' && urlPath === '/api/pipeline/approve-publish') {
    if (!authenticateRequest(req, res)) return;
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', async () => {
      try {
        const payload = JSON.parse(body || '{}');
        const { sku, approved } = payload;
        if (!sku) return sendJson(400, { error: 'SKU é obrigatório' });
        const safeSku = validateSku(sku);
        const resolved = pipelineRunner.resolvePublishApproval(safeSku, Boolean(approved));
        return sendJson(200, { success: true, resolved, sku: safeSku, approved: Boolean(approved) });
      } catch (e) {
        if (e instanceof ValidationError || e?.statusCode === 400) {
          return sendJson(400, { error: e.message });
        }
        return sendJson(500, { error: e.message });
      }
    });
    return;
  }

  // Checkpoint de aprovação da foto criada pelo Leonardo Da Vinci (Etapa 2)
  if (req.method === 'POST' && urlPath === '/api/pipeline/approve-leonardo') {
    if (!authenticateRequest(req, res)) return;
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', async () => {
      try {
        const payload = JSON.parse(body || '{}');
        const { sku, approved } = payload;
        if (!sku) return sendJson(400, { error: 'SKU é obrigatório' });
        const safeSku = validateSku(sku);
        const resolved = pipelineRunner.resolveLeonardoApproval(safeSku, Boolean(approved));
        return sendJson(200, { success: true, resolved, sku: safeSku, approved: Boolean(approved) });
      } catch (e) {
        if (e instanceof ValidationError || e?.statusCode === 400) {
          return sendJson(400, { error: e.message });
        }
        return sendJson(500, { error: e.message });
      }
    });
    return;
  }

  // Checkpoint do Sonic (Agente 5): Confirmação de Revenda vs. Fabricação antes de importar no Magis5
  if (req.method === 'POST' && urlPath === '/api/agent5/confirm-stock-type') {
    if (!authenticateRequest(req, res)) return;
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', async () => {
      try {
        const payload = JSON.parse(body || '{}');
        const approvalId = String(payload.approvalId || '').trim();
        const rawDecisions = payload.decisions && typeof payload.decisions === 'object' ? payload.decisions : {};

        if (!approvalId) {
          return sendJson(400, { error: 'Campo "approvalId" é obrigatório.' });
        }

        if (cancelledApprovalIds.has(approvalId)) {
          return sendJson(409, { error: 'Este checkpoint já foi interrompido pelo operador.', cancelled: true });
        }

        const pending = pendingSonicApprovals.get(approvalId);
        if (!pending) {
          return sendJson(404, { error: 'Checkpoint do Sonic não encontrado ou já respondido.' });
        }

        // Normaliza decisões recebidas
        const cleanDecisions = {};
        for (const [k, v] of Object.entries(rawDecisions)) {
          const cleanKey = String(k || '').trim().toUpperCase();
          const cleanVal = String(v || '').trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
          if (cleanKey && (cleanVal === 'revenda' || cleanVal === 'fabricacao')) {
            cleanDecisions[cleanKey] = cleanVal;
          }
        }

        // Garante que TODOS os SKUs do lote têm resposta válida antes de liberar a importação
        const missingSkus = [];
        for (const item of (pending.items || [])) {
          const skuKey = String(item.sku || '').trim().toUpperCase();
          const choice = cleanDecisions[skuKey] || cleanDecisions['*'] || cleanDecisions['ALL'];
          if (choice !== 'revenda' && choice !== 'fabricacao') {
            missingSkus.push(skuKey);
          } else {
            cleanDecisions[skuKey] = choice;
            if (item.shopeeAdId) {
              cleanDecisions[String(item.shopeeAdId).trim().toUpperCase()] = choice;
            }
          }
        }

        if (missingSkus.length > 0) {
          return sendJson(400, {
            error: `Responda todos os SKUs do lote antes de importar. Pendentes: ${missingSkus.join(', ')}`,
            missingSkus
          });
        }

        // Persiste imediatamente tipo_estoque em agent2-enricher/produtos/<sku>.json
        for (const item of (pending.items || [])) {
          const skuKey = String(item.sku || '').trim().toUpperCase();
          const choice = cleanDecisions[skuKey];
          if (choice) {
            saveSonicTipoEstoqueToJson(skuKey, choice);
          }
        }

        pendingSonicApprovals.delete(approvalId);
        eventBus.resolveEvent(approvalId);

        const summaryBadges = (pending.items || []).map(it => {
          const skuKey = String(it.sku || '').trim().toUpperCase();
          const ch = cleanDecisions[skuKey];
          const isFab = ch === 'fabricacao';
          return `<span style="display:inline-flex;align-items:center;gap:4px;background:${isFab ? 'rgba(245,158,11,0.18)' : 'rgba(56,189,248,0.18)'};border:1px solid ${isFab ? 'rgba(251,191,36,0.45)' : 'rgba(56,189,248,0.45)'};color:${isFab ? '#FDE68A' : '#7DD3FC'};padding:3px 8px;border-radius:6px;font-size:0.76rem;font-weight:700;"><code>${escapeHtml(skuKey)}</code>: ${isFab ? '🏭 Fabricação (Depósito FABRICACAO · Diversa: Sim)' : '📦 Revenda (Depósito ESTOQUE REVENDA · Diversa: Não)'}</span>`;
        }).join(' ');

        const completedCardHtml = `
          <div class="chat-approval-card" id="card-${approvalId}" style="border-left: 4px solid #10B981; background: rgba(15, 23, 42, 0.92); border: 1px solid rgba(16, 185, 129, 0.4); border-radius: 10px; padding: 12px 14px; margin-top: 8px;">
            <div style="font-size: 0.82rem; color: #10B981; font-weight: 800; margin-bottom: 6px;">
              ✓ Tipo de estoque confirmado pelo operador — Sonic preenchendo Magis5...
            </div>
            <div style="display: flex; gap: 6px; flex-wrap: wrap;">
              ${summaryBadges}
            </div>
          </div>
        `;

        try {
          for (const msgId of [approvalId, pending.roomApprovalId].filter(Boolean)) {
            chatRepo.updateApproval(msgId, {
              decision: 'aprovado',
              metadata: { decisions: cleanDecisions }
            });
            chatRepo.updateMessage(msgId, {
              status: 'respondida',
              metadata: {
                stageState: 'completed',
                decisions: cleanDecisions,
                decidedAt: new Date().toISOString(),
                extraHtml: completedCardHtml
              }
            });
          }
        } catch {}

        const mergedStockTypes = {
          ...(pending.options?.stockTypes || {}),
          ...cleanDecisions
        };

        const resumeOptions = {
          ...(pending.options || {}),
          stockTypes: mergedStockTypes,
          forceAsk: false
        };

        currentAgent = null;
        agentStatus = 'idle';
        const startRes = await startAgent('agent5', resumeOptions);
        return sendJson(200, {
          success: true,
          approvalId,
          decisions: cleanDecisions,
          agentResult: startRes
        });
      } catch (e) {
        if (e instanceof ValidationError || e?.statusCode === 400) {
          return sendJson(400, { error: e.message });
        }
        return sendJson(500, { error: e.message });
      }
    });
    return;
  }

  // Pausar discussão da sala
  if (req.method === 'POST' && urlPath === '/api/room/pause') {
    if (!authenticateRequest(req, res)) return;
    try {
      const state = chatRepo.updateRoomState('group_room', { status: 'paused' });
      return sendJson(200, { success: true, state });
    } catch (err) {
      return sendJson(500, { error: err.message });
    }
  }

  // Retomar discussão da sala
  if (req.method === 'POST' && urlPath === '/api/room/resume') {
    if (!authenticateRequest(req, res)) return;
    try {
      chatRepo.updateRoomState('group_room', { status: 'discussing' });
      const result = await roomOrchestrator.runDiscussionStep('group_room', { forceResume: true });
      return sendJson(200, { success: true, ...result });
    } catch (err) {
      return sendJson(500, { error: err.message });
    }
  }

  // Encerrar discussão da sala (volta para idle e reseta rodada)
  if (req.method === 'POST' && urlPath === '/api/room/stop') {
    if (!authenticateRequest(req, res)) return;
    try {
      chatRepo.saveMessage({
        id: 'sys_stop_' + Date.now(),
        agentId: 'group_room',
        senderId: 'system',
        round: 0,
        role: 'system',
        type: 'status',
        content: '⏹️ **Discussão encerrada manualmente pelo usuário.** Os agentes aguardam novo chamado.',
        status: 'enviada'
      });
      const state = chatRepo.updateRoomState('group_room', { status: 'idle', currentRound: 0 });
      return sendJson(200, { success: true, state });
    } catch (err) {
      return sendJson(500, { error: err.message });
    }
  }

  // Executar Ação Aprovada pelo Usuário
  if (req.method === 'POST' && urlPath === '/api/room/execute-action') {
    if (!authenticateRequest(req, res)) return;
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', async () => {
      try {
        const payload = JSON.parse(body || '{}');
        const roomId = payload.roomId || 'group_room';
        const messageId = payload.messageId;
        const proposal = payload.proposal;

        if (!messageId || !proposal) {
          return sendJson(400, { error: 'messageId e proposal são obrigatórios' });
        }

        const result = await roomOrchestrator.executeApprovedProposal(roomId, messageId, proposal);
        return sendJson(200, { success: true, ...result });
      } catch (err) {
        return sendJson(500, { error: err.message });
      }
    });
    return;
  }

  // 6c. API: Abrir Pasta Localmente (exclusivamente via POST e spawn sem shell)
  if (urlPath === '/api/open-folder') {
    if (req.method !== 'POST') {
      res.writeHead(405, {
        'Content-Type': 'application/json; charset=utf-8',
        'Allow': 'POST',
      });
      res.end(JSON.stringify({ error: 'Método não permitido. Use POST.' }));
      return;
    }

    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      try {
        let payload = {};
        if (body && body.trim()) {
          try {
            payload = JSON.parse(body);
          } catch {
            return sendJson(400, { error: 'Corpo JSON inválido.' });
          }
        }
        const downloadsDir = path.join(SCRAPER_DIR, 'downloads');
        const absPath = validateOpenFolderParam(payload.folder, {
          uploadsDir: UPLOADS_DIR,
          produtosDir: PRODUTOS_DIR,
          downloadsDir,
        });

        const baseRoots = [
          path.resolve(UPLOADS_DIR),
          path.resolve(PRODUTOS_DIR),
          path.resolve(downloadsDir),
        ];
        const isRootFolder = baseRoots.includes(absPath);
        if (isRootFolder) {
          if (!fs.existsSync(absPath)) {
            fs.mkdirSync(absPath, { recursive: true });
          }
        } else {
          if (!fs.existsSync(absPath) || !fs.statSync(absPath).isDirectory()) {
            return sendJson(400, { error: 'Subpasta solicitada não encontrada.' });
          }
        }

        if (process.platform === 'win32') {
          const child = spawn('explorer.exe', [absPath], { detached: true, stdio: 'ignore', shell: false });
          child.unref();
        } else if (process.platform === 'darwin') {
          const child = spawn('open', [absPath], { detached: true, stdio: 'ignore', shell: false });
          child.unref();
        } else {
          const child = spawn('xdg-open', [absPath], { detached: true, stdio: 'ignore', shell: false });
          child.unref();
        }

        return sendJson(200, {
          success: true,
          path: absPath,
          opened: true,
          message: 'Comando de abertura de pasta enviado com sucesso.'
        });
      } catch (err) {
        if (err instanceof ValidationError || err?.statusCode === 400) {
          return sendJson(400, { error: err.message });
        }
        if (err?.statusCode === 409) {
          return sendJson(409, { error: err.message });
        }
        return sendJson(500, { error: err.message });
      }
    });
    return;
  }

  // 6d. API: Informações da Pasta de Fotos
  if (req.method === 'GET' && urlPath === '/api/downloads/info') {
    try {
      const downloadsDir = path.join(SCRAPER_DIR, 'downloads');
      const absPath = path.resolve(downloadsDir);
      let folderCount = 0;
      let fileCount = 0;
      const subfolders = [];

      if (fs.existsSync(downloadsDir)) {
        const items = fs.readdirSync(downloadsDir, { withFileTypes: true });
        for (const item of items) {
          if (item.isDirectory()) {
            folderCount++;
            const subPath = path.join(downloadsDir, item.name);
            let imgCount = 0;
            try {
              imgCount += fs.readdirSync(subPath).filter(f => /\.(png|jpe?g|webp|gif)$/i.test(f)).length;
              const d1x1 = path.join(subPath, '1x1');
              if (fs.existsSync(d1x1)) imgCount = Math.max(imgCount, fs.readdirSync(d1x1).filter(f => /\.(png|jpe?g|webp|gif)$/i.test(f)).length);
              const d3x4 = path.join(subPath, '3x4');
              if (fs.existsSync(d3x4)) imgCount = Math.max(imgCount, fs.readdirSync(d3x4).filter(f => /\.(png|jpe?g|webp|gif)$/i.test(f)).length);
            } catch {}
            fileCount += imgCount;
            subfolders.push({ name: item.name, imageCount: imgCount });
          } else if (/\.(png|jpe?g|webp|gif)$/i.test(item.name)) {
            fileCount++;
          }
        }
      }

      return sendJson(200, {
        success: true,
        path: absPath,
        exists: fs.existsSync(downloadsDir),
        totalFolders: folderCount,
        totalImages: fileCount,
        folders: subfolders
      });
    } catch (err) {
      return sendJson(500, { error: err.message });
    }
  }

  // 6e. API: Últimos códigos com fotos baixadas pelo Agente 1 (para Estrutura 1 e Kits)
  if (req.method === 'GET' && (urlPath === '/api/agent1/recent-skus' || urlPath === '/api/agents/agent1-recent-skus')) {
    try {
      const downloadsDir = path.join(SCRAPER_DIR, 'downloads');
      const nonSkus = new Set(['Planilha', 'Revenda', 'SaoBento', 'São Bento', 'produtos']);
      let items = [];
      if (fs.existsSync(downloadsDir)) {
        items = fs.readdirSync(downloadsDir)
          .filter(f => !nonSkus.has(f))
          .filter(f => {
            try {
              return fs.statSync(path.join(downloadsDir, f)).isDirectory();
            } catch { return false; }
          })
          .map(f => {
            const p = path.join(downloadsDir, f);
            const st = fs.statSync(p);
            let photos = 0;
            try {
              photos += fs.readdirSync(p).filter(x => /\.(jpg|jpeg|png|webp)$/i.test(x)).length;
              const d1x1 = path.join(p, '1x1');
              if (fs.existsSync(d1x1)) photos = Math.max(photos, fs.readdirSync(d1x1).filter(x => /\.(jpg|jpeg|png|webp)$/i.test(x)).length);
              const d3x4 = path.join(p, '3x4');
              if (fs.existsSync(d3x4)) photos = Math.max(photos, fs.readdirSync(d3x4).filter(x => /\.(jpg|jpeg|png|webp)$/i.test(x)).length);
            } catch {}
            return { sku: f, mtime: st.mtime, photos };
          })
          .filter(item => item.photos > 0)
          .sort((a, b) => new Date(b.mtime).getTime() - new Date(a.mtime).getTime());
      }

      // Se o usuário executou recentemente o Agente 1 com SKUs específicos, dá preferência
      const memorySkus = (agentTelemetry.lastAgent1Skus || []).filter(Boolean);
      let topSkus = [];
      if (memorySkus.length > 0) {
        topSkus = memorySkus;
      } else if (items.length > 0) {
        topSkus = items.slice(0, 3).map(i => i.sku);
      }

      return sendJson(200, {
        success: true,
        skus: topSkus,
        allRecent: items.slice(0, 15)
      });
    } catch (err) {
      return sendJson(500, { error: err.message });
    }
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // 6f. ROTAS DO AGENTE 6 — ESTÚDIO DE IMAGENS COM MODELO & REVISÃO HUMANA
  // ═══════════════════════════════════════════════════════════════════════════

  if (req.method === 'GET' && urlPath === '/api/agent6/base-model-image') {
    const fileParam = parsedUrl.searchParams.get('file') || '';
    if (!fileParam || !/^[A-Za-z0-9_.-]{1,80}$/.test(fileParam)) {
      return sendJson(400, { error: 'Nome de arquivo inválido.' });
    }
    const targetPath = resolveContainedPath(BASE_MODEL_DIR, fileParam, false);
    const ext = targetPath ? path.extname(targetPath).toLowerCase() : '';
    if (!targetPath || !['.png', '.jpg', '.jpeg', '.webp'].includes(ext) || !fs.existsSync(targetPath)) {
      return sendJson(404, { error: 'Foto de modelo base não encontrada.' });
    }
    res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'image/png', 'Cache-Control': 'no-cache' });
    fs.createReadStream(targetPath).pipe(res);
    return;
  }

  if (req.method === 'GET' && urlPath === '/api/agent6/status') {
    try {
      const skuFilterRaw = parsedUrl.searchParams.get('sku');
      const skuFilter = skuFilterRaw ? validateSku(skuFilterRaw) : null;

      const baseModels = listAgent6BaseModels().map((b) => ({
        fileName: b.fileName,
        relPath: b.relPath,
        url: `/api/agent6/base-model-image?file=${encodeURIComponent(b.fileName)}`,
      }));

      const downloadsRoot = path.resolve(SCRAPER_DIR, 'downloads');
      const candidateSkus = new Set();

      if (skuFilter) {
        candidateSkus.add(skuFilter);
      } else {
        // 1. Produtos enriquecidos (SKUs pai oficiais)
        if (fs.existsSync(PRODUTOS_DIR)) {
          for (const f of fs.readdirSync(PRODUTOS_DIR)) {
            if (f.endsWith('.json')) {
              const s = f.replace(/\.json$/i, '');
              if (/^[A-Za-z0-9_-]{1,40}$/.test(s)) candidateSkus.add(s);
            }
          }
        }
        // 2. Pastas em downloads (raiz e prefixos de 2 letras) que já tenham ai_model/ai_manifest.json
        if (fs.existsSync(downloadsRoot)) {
          for (const d of fs.readdirSync(downloadsRoot)) {
            if (!/^[A-Za-z0-9_-]{1,40}$/.test(d)) continue;
            const fullD = path.join(downloadsRoot, d);
            const mPath = path.join(fullD, 'ai_model', 'ai_manifest.json');
            if (fs.existsSync(mPath)) {
              candidateSkus.add(d);
            } else if (d.length === 2) {
              try {
                if (fs.statSync(fullD).isDirectory()) {
                  for (const sub of fs.readdirSync(fullD)) {
                    if (!/^[A-Za-z0-9_-]{1,40}$/.test(sub)) continue;
                    const subMPath = path.join(fullD, sub, 'ai_model', 'ai_manifest.json');
                    if (fs.existsSync(subMPath)) candidateSkus.add(sub);
                  }
                }
              } catch {}
            }
          }
        }
      }

      const totals = {
        skusTotal: 0,
        skusWithManifest: 0,
        generated: 0,
        approved: 0,
        rejected: 0,
        failed: 0,
        pending: 0,
      };

      const items = [];
      for (const sku of candidateSkus) {
        let skuFolder;
        try {
          skuFolder = resolveAgent6SkuFolder(sku);
        } catch {
          continue;
        }
        if (!fs.existsSync(skuFolder) || !isPathContained(downloadsRoot, skuFolder, false)) {
          continue;
        }

        const bestSource = selectAgent6BestPhoto(skuFolder);
        if (!bestSource) continue;

        const folderRel = path.relative(downloadsRoot, skuFolder).replace(/\\/g, '/');
        const sourcePhotoUrl = `/downloads/${folderRel}/${bestSource.relPath}`;

        const aiModelDir = path.join(skuFolder, 'ai_model');
        const manifestPath = path.join(aiModelDir, 'ai_manifest.json');
        let manifest = null;

        if (fs.existsSync(manifestPath)) {
          try {
            manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
          } catch {
            manifest = null;
          }
        }

        const garmentMeta = resolveAgent6GarmentMeta(sku);
        const { tipoPeca, descricao, warning } = garmentMeta;
        const { rendered: promptRendered, promptHash } = renderAgent6Prompt(garmentMeta, 1);

        const counts = { generated: 0, approved: 0, rejected: 0, failed: 0, pending: 0 };
        const enrichedImages = [];

        if (manifest && Array.isArray(manifest.images)) {
          totals.skusWithManifest++;
          for (const img of manifest.images) {
            const st = img.status || 'pendente';
            if (st === 'falha') {
              counts.failed++;
              totals.failed++;
            } else {
              counts.generated++;
              totals.generated++;
              if (st === 'aprovada') {
                counts.approved++;
                totals.approved++;
              } else if (st === 'rejeitada') {
                counts.rejected++;
                totals.rejected++;
              } else {
                counts.pending++;
                totals.pending++;
              }
            }
            const imgAbs = resolveContainedPath(aiModelDir, img.file || '', false);
            const existsOnDisk = Boolean(imgAbs && fs.existsSync(imgAbs));
            enrichedImages.push({
              ...img,
              existsOnDisk,
              url: existsOnDisk ? `/downloads/${folderRel}/ai_model/${encodeURIComponent(img.file)}` : null,
              approvedUrl:
                st === 'aprovada'
                  ? `/downloads/${folderRel}/ai_model/approved/${encodeURIComponent(img.file)}`
                  : null,
            });
          }
        }

        totals.skusTotal++;
        items.push({
          sku,
          folderName: folderRel,
          tipoPeca: manifest?.tipo_peca || tipoPeca,
          descricao: manifest?.descricao || descricao,
          warning,
          promptHash: manifest?.prompt_hash || promptHash,
          promptRendered: manifest?.prompt_rendered || promptRendered,
          sourcePhoto: manifest?.source_photo || bestSource.relPath,
          sourceDimensions: `${bestSource.width}x${bestSource.height}`,
          sourcePhotoUrl,
          baseModelPhoto: manifest?.base_model_photo || (baseModels[0]?.relPath || null),
          hasManifest: Boolean(manifest),
          images: enrichedImages,
          manifest: manifest
            ? {
                ...manifest,
                images: enrichedImages,
              }
            : null,
          counts,
        });
      }

      // Ordena: primeiro os que têm manifesto ou imagens geradas, depois por SKU
      items.sort((a, b) => {
        if (a.hasManifest !== b.hasManifest) return a.hasManifest ? -1 : 1;
        if (b.counts.generated !== a.counts.generated) return b.counts.generated - a.counts.generated;
        return a.sku.localeCompare(b.sku);
      });

      return sendJson(200, {
        success: true,
        config: {
          hasApiKey: Boolean((process.env.GEMINI_IMAGE_API_KEY || '').trim()),
          model: (process.env.GEMINI_IMAGE_MODEL || '').trim(),
          maxImagesPerRun: Number.parseInt(process.env.MAX_IMAGES_PER_RUN || '20', 10) || 20,
          baseModels,
        },
        totals,
        items,
      });
    } catch (err) {
      if (err instanceof ValidationError) {
        return sendJson(400, { error: err.message });
      }
      return sendJson(500, { error: 'Falha ao consultar status do Agente 6.' });
    }
  }

  if (req.method === 'POST' && urlPath === '/api/agent6/base-model-upload') {
    let body = '';
    let size = 0;
    let aborted = false;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_UPLOAD_BYTES) {
        aborted = true;
        sendJson(413, { error: 'Payload excede o tamanho máximo permitido.' });
        req.destroy();
        return;
      }
      body += chunk;
    });
    req.on('end', () => {
      if (aborted) return;
      try {
        const parsed = JSON.parse(body || '{}');
        const rawName = String(parsed.filename || 'modelo_base.png').trim();
        const base64 = String(parsed.base64 || '').replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, '');
        if (!base64) {
          return sendJson(400, { error: 'Imagem em base64 é obrigatória.' });
        }
        const buf = Buffer.from(base64, 'base64');
        if (buf.length < 32) {
          return sendJson(400, { error: 'Arquivo de imagem inválido ou vazio.' });
        }
        const isPng = buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
        const isJpg = buf[0] === 0xff && buf[1] === 0xd8;
        const isWebp = buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP';
        if (!isPng && !isJpg && !isWebp) {
          return sendJson(400, { error: 'Formato de imagem não suportado (use PNG, JPG ou WebP).' });
        }
        const ext = isPng ? '.png' : isWebp ? '.webp' : '.jpg';
        fs.mkdirSync(BASE_MODEL_DIR, { recursive: true });
        const existing = listAgent6BaseModels();
        const safeBase = path.basename(rawName, path.extname(rawName)).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 30) || 'modelo_base';
        const indexNum = Math.min(3, existing.length + 1);
        const finalName = `${safeBase}_0${indexNum}${ext}`;
        const targetPath = resolveContainedPath(BASE_MODEL_DIR, finalName, false);
        if (!targetPath) {
          return sendJson(400, { error: 'Destino de arquivo inválido.' });
        }
        fs.writeFileSync(targetPath, buf);
        return sendJson(200, {
          success: true,
          fileName: finalName,
          relPath: `assets/modelo_base/${finalName}`,
          url: `/api/agent6/base-model-image?file=${encodeURIComponent(finalName)}`,
        });
      } catch {
        return sendJson(400, { error: 'Requisição inválida ao salvar foto de modelo base.' });
      }
    });
    return;
  }

  if (req.method === 'POST' && urlPath === '/api/agent6/upload-variation') {
    let body = '';
    let size = 0;
    let aborted = false;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_UPLOAD_BYTES) {
        aborted = true;
        sendJson(413, { error: 'Imagem excede o limite de tamanho permitido.' });
        req.destroy();
        return;
      }
      body += chunk;
    });
    req.on('end', () => {
      if (aborted) return;
      try {
        const parsed = JSON.parse(body || '{}');
        const sku = validateSku(parsed.sku);
        const rawBase64 = String(parsed.base64 || '').replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, '');
        if (!rawBase64) {
          return sendJson(400, { error: 'Imagem em base64 é obrigatória.' });
        }

        const buf = Buffer.from(rawBase64, 'base64');
        const isPng = buf.length > 16 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
        const isJpg = buf.length > 16 && buf[0] === 0xff && buf[1] === 0xd8;
        const isWebp = buf.length > 16 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP';
        if (!isPng && !isJpg && !isWebp) {
          return sendJson(400, { error: 'Os dados enviados não correspondem a uma imagem válida (PNG/JPG/WebP).' });
        }

        const downloadsRoot = path.resolve(SCRAPER_DIR, 'downloads');
        const skuFolder = resolveAgent6SkuFolder(sku);
        if (!fs.existsSync(skuFolder) || !isPathContained(downloadsRoot, skuFolder, false)) {
          return sendJson(404, { error: 'Pasta de fotos originais do SKU não encontrada.' });
        }

        const bestSource = selectAgent6BestPhoto(skuFolder);
        if (!bestSource) {
          return sendJson(400, { error: 'O SKU não possui foto original para referência.' });
        }

        const baseModels = listAgent6BaseModels();
        // Modelo base é opcional: a IA cria rostos diferentes a cada variação.

        const aiModelDir = path.join(skuFolder, 'ai_model');
        const approvedDir = path.join(aiModelDir, 'approved');
        fs.mkdirSync(approvedDir, { recursive: true });

        const manifestPath = path.join(aiModelDir, 'ai_manifest.json');
        let manifest = null;
        if (fs.existsSync(manifestPath)) {
          try {
            manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
          } catch {
            manifest = null;
          }
        }

        const currentImages = Array.isArray(manifest?.images) ? manifest.images : [];
        const validImagesCount = currentImages.filter((i) => i.status !== 'falha').length;
        if (validImagesCount >= 4 && !parsed.replaceFile) {
          return sendJson(400, { error: 'Limite máximo de 4 variações por SKU atingido.' });
        }

        let targetFileName;
        let variationIdx;
        if (parsed.replaceFile && /^[A-Za-z0-9_-]+_ai_0[1-4]\.png$/.test(String(parsed.replaceFile))) {
          targetFileName = String(parsed.replaceFile);
          variationIdx = Number.parseInt(targetFileName.match(/_ai_0([1-4])\.png$/)?.[1] || '1', 10);
        } else {
          variationIdx = currentImages.length + 1;
          while (
            variationIdx <= 4 &&
            currentImages.some((img) => img.file === `${sku}_ai_${String(variationIdx).padStart(2, '0')}.png`)
          ) {
            variationIdx++;
          }
          if (variationIdx > 4) variationIdx = 4;
          targetFileName = `${sku}_ai_${String(variationIdx).padStart(2, '0')}.png`;
        }

        const targetAbs = resolveContainedPath(aiModelDir, targetFileName, false);
        if (!targetAbs) {
          return sendJson(400, { error: 'Caminho de destino inválido.' });
        }

        fs.writeFileSync(targetAbs, buf);

        // Se substituiu uma imagem que já estava em approved/, remove de approved/ para exigir nova aprovação humana
        const oldApproved = resolveContainedPath(approvedDir, targetFileName, false);
        if (oldApproved && fs.existsSync(oldApproved)) {
          fs.unlinkSync(oldApproved);
        }

        const garmentMeta = resolveAgent6GarmentMeta(sku);
        const { tipoPeca, descricao } = garmentMeta;
        const { rendered: promptRendered, promptHash } = renderAgent6Prompt(garmentMeta, variationIdx);
        const modelUsed = (process.env.GEMINI_IMAGE_MODEL || 'chatgpt-web-gpt4o').trim();
        const chosenBaseModel = baseModels.length ? baseModels[(variationIdx - 1) % baseModels.length].relPath : null;

        const newImageEntry = {
          file: targetFileName,
          variation_index: variationIdx,
          status: 'pendente',
          reason: null,
          reviewed_at: null,
          base_model_photo: chosenBaseModel,
          created_at: new Date().toISOString(),
        };

        const updatedImages = [...currentImages.filter((i) => i.file !== targetFileName), newImageEntry].sort(
          (a, b) => (a.variation_index || 0) - (b.variation_index || 0)
        );

        const updatedManifest = {
          sku,
          ai_generated: true,
          model: modelUsed,
          prompt_hash: promptHash,
          prompt_rendered: promptRendered,
          tipo_peca: tipoPeca,
          descricao,
          source_photo: bestSource.relPath,
          source_dimensions: `${bestSource.width}x${bestSource.height}`,
          base_model_photo: baseModels[0]?.relPath || null,
          base_model_candidates: baseModels.map((b) => b.relPath),
          created_at: manifest?.created_at || new Date().toISOString(),
          updated_at: new Date().toISOString(),
          images: updatedImages,
        };

        atomicWriteFileSync(manifestPath, JSON.stringify(updatedManifest, null, 2));

        recordExecution({
          agentId: 'agent6',
          status: 'success',
          summary: `Variação ${targetFileName} adicionada para o SKU ${sku} (${modelUsed})`,
          durationSeconds: 1,
          skus: [sku],
          details: [
            `Arquivo salvo: ai_model/${targetFileName}`,
            `Modelo: ${modelUsed}`,
            `Status inicial: pendente de revisão humana`,
          ],
          metadata: { sku, file: targetFileName, model: modelUsed },
        });

        return sendJson(200, {
          success: true,
          sku,
          file: targetFileName,
          manifest: updatedManifest,
        });
      } catch (err) {
        if (err instanceof ValidationError) {
          return sendJson(400, { error: err.message });
        }
        return sendJson(500, { error: 'Não foi possível salvar a variação de imagem.' });
      }
    });
    return;
  }

  if (req.method === 'POST' && urlPath === '/api/agent6/review') {
    let body = '';
    let size = 0;
    let aborted = false;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_JSON_BYTES) {
        aborted = true;
        sendJson(413, { error: 'Payload excede o limite permitido.' });
        req.destroy();
        return;
      }
      body += chunk;
    });
    req.on('end', () => {
      if (aborted) return;
      try {
        const parsed = JSON.parse(body || '{}');
        const sku = validateSku(parsed.sku);
        const fileName = String(parsed.file || '').trim();
        const decision = String(parsed.decision || '').trim().toLowerCase();
        const reason = parsed.reason ? String(parsed.reason).trim().slice(0, 300) : null;
        const checklist = parsed.checklist && typeof parsed.checklist === 'object' ? parsed.checklist : null;

        if (!/^[A-Za-z0-9_-]+_ai_0[1-4]\.png$/.test(fileName)) {
          return sendJson(400, { error: 'Nome de arquivo da imagem gerada inválido.' });
        }
        if (decision !== 'aprovada' && decision !== 'rejeitada') {
          return sendJson(400, { error: 'Decisão inválida. Use "aprovada" ou "rejeitada".' });
        }

        const downloadsRoot = path.resolve(SCRAPER_DIR, 'downloads');
        const skuFolder = resolveAgent6SkuFolder(sku);
        if (!fs.existsSync(skuFolder) || !isPathContained(downloadsRoot, skuFolder, false)) {
          return sendJson(404, { error: 'Pasta do SKU não encontrada.' });
        }

        const aiModelDir = path.join(skuFolder, 'ai_model');
        const approvedDir = path.join(aiModelDir, 'approved');
        const manifestPath = path.join(aiModelDir, 'ai_manifest.json');

        if (!fs.existsSync(manifestPath)) {
          return sendJson(404, { error: 'Manifesto ai_manifest.json não encontrado para este SKU.' });
        }

        const imgSourceAbs = resolveContainedPath(aiModelDir, fileName, false);
        const imgApprovedAbs = resolveContainedPath(approvedDir, fileName, false);
        if (!imgSourceAbs || !imgApprovedAbs || !fs.existsSync(imgSourceAbs)) {
          return sendJson(404, { error: 'Arquivo de imagem gerada não encontrado em ai_model/.' });
        }

        const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
        const imgEntry = (manifest.images || []).find((i) => i.file === fileName);
        if (!imgEntry) {
          return sendJson(404, { error: 'Imagem não consta no manifesto do SKU.' });
        }

        fs.mkdirSync(approvedDir, { recursive: true });

        if (decision === 'aprovada') {
          fs.copyFileSync(imgSourceAbs, imgApprovedAbs);
          imgEntry.status = 'aprovada';
          imgEntry.reason = null;
          imgEntry.reviewed_at = new Date().toISOString();
          if (checklist) imgEntry.checklist = checklist;
        } else {
          if (fs.existsSync(imgApprovedAbs)) {
            fs.unlinkSync(imgApprovedAbs);
          }
          imgEntry.status = 'rejeitada';
          imgEntry.reason = reason || 'Rejeitada na revisão humana';
          imgEntry.reviewed_at = new Date().toISOString();
          if (checklist) imgEntry.checklist = checklist;
        }

        manifest.updated_at = new Date().toISOString();
        atomicWriteFileSync(manifestPath, JSON.stringify(manifest, null, 2));

        // Se a esteira estiver aguardando aprovação do Leonardo para este SKU, libera imediatamente
        try {
          pipelineRunner.resolveLeonardoApproval(sku, decision === 'aprovada');
        } catch {}

        return sendJson(200, {
          success: true,
          sku,
          file: fileName,
          status: imgEntry.status,
          reason: imgEntry.reason,
          reviewed_at: imgEntry.reviewed_at,
        });
      } catch (err) {
        if (err instanceof ValidationError) {
          return sendJson(400, { error: err.message });
        }
        return sendJson(500, { error: 'Falha ao processar revisão da imagem.' });
      }
    });
    return;
  }

  if (req.method === 'POST' && urlPath === '/api/agent6/regenerate') {
    let body = '';
    let size = 0;
    let aborted = false;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_JSON_BYTES) {
        aborted = true;
        sendJson(413, { error: 'Payload excede o limite permitido.' });
        req.destroy();
        return;
      }
      body += chunk;
    });
    req.on('end', async () => {
      if (aborted) return;
      try {
        const parsed = JSON.parse(body || '{}');
        const sku = validateSku(parsed.sku);
        const variations = parsed.variations ? validatePositiveInt(parsed.variations, 'variations') : 2;
        const dryRun = Boolean(parsed.dryRun);
        const rpa = parsed.rpa !== undefined ? Boolean(parsed.rpa) : true;

        await startAgent('agent6', {
          sku,
          force: true,
          variations: Math.min(4, variations),
          dryRun,
          rpa,
        });

        return sendJson(200, {
          success: true,
          message: `Agente 6 iniciado para regerar SKU ${sku}.`,
          sku,
        });
      } catch (err) {
        if (err instanceof ValidationError) {
          return sendJson(400, { error: err.message });
        }
        return sendJson(400, { error: 'Não foi possível iniciar a regeração do SKU.' });
      }
    });
    return;
  }

  if (req.method === 'POST' && urlPath === '/api/agent6/launch-login') {
    if (!authenticateRequest(req, res)) return;
    try {
      const batPath = path.join(AGENT6_DIR, 'conectar_chatgpt.bat');
      if (process.platform === 'win32' && fs.existsSync(batPath)) {
        const child = spawn('cmd.exe', ['/c', 'start', '""', batPath], {
          detached: true,
          stdio: 'ignore',
          shell: false,
        });
        child.unref();
      } else {
        const loginScript = path.join(AGENT6_DIR, 'scripts', 'login_chatgpt.mjs');
        const child = spawn(process.execPath, [loginScript], {
          cwd: AGENT6_DIR,
          detached: true,
          stdio: 'ignore',
          shell: false,
        });
        child.unref();
      }
      return sendJson(200, {
        success: true,
        message: 'Janela do navegador abrindo na sua tela para login no ChatGPT. Faça seu login e depois retorne a esta página.',
      });
    } catch {
      return sendJson(500, { error: 'Não foi possível iniciar o assistente de login do ChatGPT.' });
    }
  }

  // 6f. API: Relatório Consolidado da Esteira (Agente 4)
  if (req.method === 'GET' && (urlPath === '/api/agent4/report' || urlPath === '/api/agents/agent4-report')) {
    try {
      const { generatePipelineReport } = await import('../agent4-diagnostician/pipeline_reporter.mjs');
      const report = generatePipelineReport();
      return sendJson(200, { success: true, report });
    } catch (err) {
      console.error('Erro ao gerar relatório do Agente 4:', err);
      return sendJson(500, { error: err.message });
    }
  }

  // 7. API: Atualização manual de status de produto (existente)
  if (req.method === 'POST' && urlPath === '/api/status') {
    if (!authenticateRequest(req, res)) return;
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      try {
        const { sku, status } = JSON.parse(body || '{}');
        if (!sku || !status) {
          return sendJson(400, { error: 'sku e status são obrigatórios' });
        }
        const safeSku = validateSku(sku);

        const isPublished = status === 'publicado' || status === 'concluido';
        const newStatus = isPublished ? 'concluido' : 'enriched';
        const newCor = isPublished ? '#83E28E' : '#D1FAE5';

        let updatedCount = 0;
        if (fs.existsSync(CSV_PATH)) {
          const content = fs.readFileSync(CSV_PATH, 'utf-8');
          const records = parse(content, { columns: true, skip_empty_lines: true, trim: true, bom: true });
          for (const r of records) {
            const pSku = extractParentSku(r.sku);
            if (r.sku === safeSku || pSku === safeSku) {
              r.status = newStatus;
              r.cor = newCor;
              updatedCount++;
            }
          }
          const updatedCsv = stringify(records, { header: true });
          atomicWriteFileSync(CSV_PATH, updatedCsv);
        }

        const jsonPath = resolveContainedPath(PRODUTOS_DIR, `${safeSku}.json`, false);
        if (jsonPath && fs.existsSync(jsonPath)) {
          try {
            const prodData = JSON.parse(fs.readFileSync(jsonPath, 'utf-8'));
            prodData.is_published = isPublished;
            prodData.status = newStatus;
            fs.writeFileSync(jsonPath, JSON.stringify(prodData, null, 2), 'utf-8');
          } catch (e) {
            console.error(`Erro ao atualizar JSON ${safeSku}.json:`, e);
          }
        }

        return sendJson(200, {
          success: true,
          sku: safeSku,
          status: newStatus,
          cor: newCor,
          updatedRows: updatedCount
        });
      } catch (err) {
        if (err instanceof ValidationError || err?.statusCode === 400) {
          return sendJson(400, { error: err.message });
        }
        if (err?.statusCode === 409) {
          return sendJson(409, { error: err.message });
        }
        return sendJson(500, { error: err.message });
      }
    });
    return;
  }

  // 8. API: Quotas e Limites de IA
  if (req.method === 'GET' && urlPath === '/api/quotas') {
    return sendJson(200, { quotas: getQuotaData() });
  }

  // 9. API: Resetar Limites de Quota de IA
  if (req.method === 'POST' && urlPath === '/api/quotas/reset') {
    if (!authenticateRequest(req, res)) return;
    resetAllQuotas();
    addLog('🔄 Todas as quotas e limites diários de IA foram resetados manualmente.');
    return sendJson(200, { success: true, message: 'Quotas resetadas com sucesso' });
  }

  // 9.1 API: Obter Modelo Ativo do Agente 2 e Opções Disponíveis
  if (req.method === 'GET' && urlPath === '/api/agents/model') {
    return sendJson(200, {
      activeModel: agent2ActiveModel,
      availableModels: [
        { id: 'gemini-flash-lite-latest', name: 'Gemini Flash Lite', desc: 'Ultra Rápido & Sem Espera (Recomendado)', tag: 'Google AI' },
        { id: 'gemini-3.5-flash-lite', name: 'Gemini 3.5 Flash Lite', desc: 'Rápido & Alta Eficiência', tag: 'Google AI' },
        { id: 'gemini-3.5-flash', name: 'Gemini 3.5 Flash', desc: 'Alta Inteligência & Estabilidade', tag: 'Google AI' },
        { id: 'groq', name: 'Groq / Qwen 3.8', desc: 'Ultra Rápido (Sem Cota do Gemini)', tag: 'Groq Cloud' }
      ]
    });
  }

  // 9.2 API: Mudar Rapidamente de Modelo (com Hot-Swap se estiver rodando)
  if (req.method === 'POST' && urlPath === '/api/agents/change-model') {
    if (!authenticateRequest(req, res)) return;
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      try {
        const { model } = JSON.parse(body || '{}');
        if (!model || typeof model !== 'string') return sendJson(400, { error: 'Campo "model" é obrigatório' });
        const validated = validateAgentOptions('agent2', { model }, UPLOADS_DIR);
        const safeModel = validated.model;

        agent2ActiveModel = safeModel;
        agentTelemetry.currentModel = safeModel;
        const wasRunning = Boolean(currentProcess && currentAgent === 'agent2');

        if (wasRunning) {
          addLog(`🔄 Alternando modelo para '${safeModel}' em tempo de execução... Reiniciando enricher imediatamente.`);
          const previousOptions = { ...currentAgentOptions, model: safeModel };
          stopCurrentAgent();
          setTimeout(() => {
            try {
              startAgent('agent2', previousOptions);
            } catch (err) {
              addLog(`❌ Falha ao reiniciar com o novo modelo: ${err.message}`, 'stderr');
            }
          }, 800);
          return sendJson(200, {
            success: true,
            model: safeModel,
            restarted: true,
            message: `Modelo trocado para ${safeModel}! O robô foi reiniciado e continuará de onde parou.`
          });
        } else {
          addLog(`⚡ Modelo ativo do Agente 2 configurado para: ${safeModel}`);
          return sendJson(200, {
            success: true,
            model: safeModel,
            restarted: false,
            message: `Modelo ativo configurado para ${safeModel}. Próxima execução usará esse modelo.`
          });
        }
      } catch (err) {
        if (err instanceof ValidationError || err?.statusCode === 400) {
          return sendJson(400, { error: err.message });
        }
        if (err?.statusCode === 409) {
          return sendJson(409, { error: err.message });
        }
        return sendJson(500, { error: err.message });
      }
    });
    return;
  }

  // 10. API: Obter Diagnóstico de Rejeições (Agente 4)
  if (req.method === 'GET' && urlPath === '/api/diagnostics') {
    if (!authenticateRequest(req, res)) return;
    try {
      const diagResultPath = path.resolve(__dirname, '../agent4-diagnostician/diagnostics_result.json');
      const shouldRefresh = req.url.includes('refresh=true') || !fs.existsSync(diagResultPath);
      if (shouldRefresh) {
        const data = await runDiagnostics();
        return sendJson(200, data);
      }
      const data = JSON.parse(fs.readFileSync(diagResultPath, 'utf-8'));
      return sendJson(200, data);
    } catch (err) {
      return sendJson(500, { error: err.message });
    }
  }

  // 9. API: Aplicar Solução Automática a Produto Rejeitado (Agente 4)
  if (req.method === 'POST' && urlPath === '/api/diagnostics/fix') {
    if (!authenticateRequest(req, res)) return;
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', async () => {
      try {
        const { sku, fixType } = JSON.parse(body || '{}');
        if (!sku || !fixType) {
          return sendJson(400, { error: 'sku e fixType são obrigatórios' });
        }
        const safeSku = validateSku(sku);
        const result = await applySolution(safeSku, fixType);
        return sendJson(200, result);
      } catch (err) {
        if (err instanceof ValidationError || err?.statusCode === 400) {
          return sendJson(400, { error: err.message });
        }
        if (err?.statusCode === 409) {
          return sendJson(409, { error: err.message });
        }
        return sendJson(500, { error: err.message });
      }
    });
    return;
  }

  // 9.5. API: Aplicar Correção em Massa de Categorias (Agente 4)
  if (req.method === 'POST' && urlPath === '/api/diagnostics/fix-all') {
    if (!authenticateRequest(req, res)) return;
    try {
      const result = await applyAllCategoryFixes();
      return sendJson(200, result);
    } catch (err) {
      return sendJson(500, { error: err.message });
    }
  }

  // 9.6. API: Solicitação e Resposta de Preços Interativos (Decisão D1)
  if (req.method === 'GET' && urlPath === '/api/price-requests/pending') {
    if (!authenticateRequest(req, res)) return;
    const list = Array.from(pendingPriceRequests.values()).map(req => ({
      sku: req.sku,
      title: req.title || req.sku,
      requestedAt: req.requestedAt,
      timeoutAt: req.timeoutAt,
      status: req.status
    }));
    return sendJson(200, { success: true, pending: list });
  }

  if (req.method === 'POST' && urlPath === '/api/price-requests/create') {
    if (!authenticateRequest(req, res)) return;
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      try {
        const { sku, title, timeoutSec = 60 } = JSON.parse(body || '{}');
        if (!sku) return sendJson(400, { error: 'SKU é obrigatório' });
        const cleanSku = validateSku(sku).toUpperCase();
        const reqItem = {
          sku: cleanSku,
          title: title || cleanSku,
          requestedAt: new Date().toISOString(),
          timeoutAt: new Date(Date.now() + timeoutSec * 1000).toISOString(),
          status: 'pending',
          price: null,
          responded: false
        };
        pendingPriceRequests.set(cleanSku, reqItem);
        addLog(`💬 [PREÇO D1] Solicitação de preço aberta para SKU "${cleanSku}". Aguardando humano via painel...`);
        return sendJson(200, { success: true, request: reqItem });
      } catch (err) {
        if (err instanceof ValidationError || err?.statusCode === 400) {
          return sendJson(400, { error: err.message });
        }
        if (err?.statusCode === 409) {
          return sendJson(409, { error: err.message });
        }
        return sendJson(500, { error: err.message });
      }
    });
    return;
  }

  if (req.method === 'GET' && urlPath.startsWith('/api/price-requests/status/')) {
    if (!authenticateRequest(req, res)) return;
    try {
      const skuParam = validateSku(decodeURIComponent(urlPath.replace('/api/price-requests/status/', ''))).toUpperCase();
      const reqItem = pendingPriceRequests.get(skuParam);
      if (!reqItem) {
        return sendJson(404, { error: 'Solicitação não encontrada' });
      }
      return sendJson(200, { success: true, request: reqItem });
    } catch {
      return sendJson(400, { error: 'SKU inválido.' });
    }
  }

  if (req.method === 'POST' && urlPath === '/api/price-requests/respond') {
    if (!authenticateRequest(req, res)) return;
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      try {
        const { sku, price } = JSON.parse(body || '{}');
        if (!sku || price === undefined || price === null) {
          return sendJson(400, { error: 'Campos sku e price são obrigatórios' });
        }
        const cleanSku = validateSku(sku).toUpperCase();
        const numPrice = typeof price === 'string' ? parseFloat(price.replace(',', '.')) : Number(price);
        if (isNaN(numPrice) || numPrice <= 0) {
          return sendJson(400, { error: 'Preço inválido. Deve ser um número maior que zero.' });
        }
        if (numPrice < MIN_MANUAL_PRICE || numPrice > MAX_MANUAL_PRICE) {
          return sendJson(400, { error: `Preço fora dos limites permitidos (mínimo: R$ ${MIN_MANUAL_PRICE.toFixed(2)}, máximo: R$ ${MAX_MANUAL_PRICE.toFixed(2)}).` });
        }

        const responderIp = req.socket?.remoteAddress || 'local';
        const answeredAt = new Date().toISOString();

        const existing = pendingPriceRequests.get(cleanSku) || {
          sku: cleanSku,
          title: cleanSku,
          requestedAt: new Date().toISOString(),
        };

        existing.price = numPrice;
        existing.status = 'answered';
        existing.responded = true;
        existing.answeredAt = answeredAt;
        existing.answeredByIp = responderIp;
        pendingPriceRequests.set(cleanSku, existing);

        // Se o produto já possui JSON gerado em produtos/, atualiza o preço diretamente
        const jsonPath = resolveContainedPath(PRODUTOS_DIR, `${cleanSku}.json`, false);
        if (jsonPath && fs.existsSync(jsonPath)) {
          try {
            const pData = JSON.parse(fs.readFileSync(jsonPath, 'utf-8'));
            pData.preco = {
              preco_sem_promocao: numPrice,
              preco_com_promocao: null,
              preco_atual: numPrice,
              em_promocao: false,
              desconto_percentual: 0,
              manual: true,
              answeredAt,
              answeredBy: responderIp,
            };
            if (Array.isArray(pData.variacoes)) {
              for (const v of pData.variacoes) {
                if (!v.preco_sem_promocao) {
                  v.preco_sem_promocao = numPrice;
                  v.preco_atual = numPrice;
                }
              }
            }
            pData.status = 'enriched';
            fs.writeFileSync(jsonPath, JSON.stringify(pData, null, 2), 'utf-8');
            addLog(`📝 [JSON ATUALIZADO] Preço manual gravado com sucesso em ${cleanSku}.json.`);
          } catch (e) {
            console.error(`Erro ao atualizar JSON com preço manual: ${e.message}`);
          }
        }

        // Atualiza status no CSV ativo de "aguardando preço" para "enriched"
        if (fs.existsSync(CSV_PATH)) {
          try {
            const content = fs.readFileSync(CSV_PATH, 'utf-8');
            const records = parse(content, { columns: true, skip_empty_lines: true, trim: true, bom: true });
            let updated = 0;
            for (const r of records) {
              const pSku = extractParentSku(r.sku);
              if (r.sku === cleanSku || pSku === cleanSku || r.sku?.startsWith(cleanSku + '_') || r.sku?.startsWith(cleanSku)) {
                if (r.status === 'aguardando preço' || !r.status) {
                  r.status = 'enriched';
                  r.cor = '#D1FAE5';
                  updated++;
                }
              }
            }
            if (updated > 0) {
              const updatedCsv = stringify(records, { header: true });
              atomicWriteFileSync(CSV_PATH, updatedCsv);
              addLog(`📝 [LOTE ATUALIZADO] ${updated} linha(s) de ${cleanSku} atualizadas para 'enriched' no lote CSV.`);
            }
          } catch (e) {
            console.error(`Erro ao atualizar CSV de lote com preço respondido: ${e.message}`);
          }
        }

        addLog(`💰 [PREÇO INFORMADO] SKU "${cleanSku}" recebeu preço regular R$ ${numPrice.toFixed(2)} via painel (${responderIp}) em ${answeredAt}.`);
        return sendJson(200, { success: true, request: existing });
      } catch (err) {
        if (err instanceof ValidationError || err?.statusCode === 400) {
          return sendJson(400, { error: err.message });
        }
        if (err?.statusCode === 409) {
          return sendJson(409, { error: err.message });
        }
        return sendJson(500, { error: err.message });
      }
    });
    return;
  }

  // 10. Servir screenshots do Agente 3 (com contenção estrita via path.relative)
  if (req.method === 'GET' && urlPath.startsWith('/screenshots/')) {
    let rawShot = '';
    try {
      rawShot = decodeURIComponent(urlPath.slice('/screenshots/'.length));
    } catch {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Caminho inválido.');
      return;
    }
    const shotsBase = path.join(RPA_DIR, 'screenshots');
    const shotPath = resolveContainedPath(shotsBase, rawShot, false);
    if (!shotPath) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Acesso negado.');
      return;
    }
    const ext = path.extname(shotPath).toLowerCase();
    if (['.png', '.jpg', '.jpeg', '.webp'].includes(ext) && fs.existsSync(shotPath) && fs.statSync(shotPath).isFile()) {
      res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'image/png' });
      fs.createReadStream(shotPath).pipe(res);
      return;
    }
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Screenshot não encontrado.');
    return;
  }

  // 10b. Servir JSON de produto individual enriquecido (/produtos/<sku>.json) com contenção
  if (req.method === 'GET' && urlPath.startsWith('/produtos/')) {
    let rawProd = '';
    try {
      rawProd = decodeURIComponent(urlPath.slice('/produtos/'.length));
    } catch {
      return sendJson(400, { error: 'Caminho inválido.' });
    }
    const prodPath = resolveContainedPath(PRODUTOS_DIR, rawProd, false);
    if (!prodPath || path.extname(prodPath).toLowerCase() !== '.json') {
      return sendJson(403, { error: 'Acesso negado.' });
    }
    const skuCandidate = path.basename(prodPath, '.json');
    try {
      validateSku(skuCandidate);
    } catch {
      return sendJson(400, { error: 'SKU inválido.' });
    }
    if (fs.existsSync(prodPath) && fs.statSync(prodPath).isFile()) {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      fs.createReadStream(prodPath).pipe(res);
      return;
    }
    return sendJson(404, { error: 'Produto não encontrado.' });
  }

  // 11. Páginas HTML (Lista Explícita)
  const isAgentRoute = /^\/agent[0-6](\.html)?$/i.test(urlPath);
  const isChatRoute = /^\/chat(\/[a-zA-Z0-9_-]+)?$/i.test(urlPath);
  if (urlPath === '/' || urlPath === '/index.html' || urlPath === '/painel' || urlPath === '/painel.html' || isAgentRoute || isChatRoute) {
    if (fs.existsSync(PAINEL_PATH)) {
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-cache, no-store, must-revalidate',
        'Pragma': 'no-cache',
        'Expires': '0'
      });
      fs.createReadStream(PAINEL_PATH).pipe(res);
      return;
    }
  }

  const PAINEL_CLASSIC_PATH = path.join(__dirname, 'painel_classic.html');
  if (urlPath === '/painel-classic' || urlPath === '/painel_classic.html') {
    if (fs.existsSync(PAINEL_CLASSIC_PATH)) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      fs.createReadStream(PAINEL_CLASSIC_PATH).pipe(res);
      return;
    }
  }

  const ESTEIRA_PATH = path.join(__dirname, 'esteira.html');
  if (urlPath === '/esteira' || urlPath === '/esteira.html') {
    if (fs.existsSync(ESTEIRA_PATH)) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      fs.createReadStream(ESTEIRA_PATH).pipe(res);
      return;
    }
  }

  if (urlPath === '/relatorio' || urlPath === '/relatorio.html') {
    if (fs.existsSync(RELATORIO_PATH)) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      fs.createReadStream(RELATORIO_PATH).pipe(res);
      return;
    } else {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('relatorio.html não encontrado. Execute: node report.mjs');
      return;
    }
  }

  const REJEITADOS_PATH = path.join(__dirname, 'rejeitados.html');
  if (urlPath === '/rejeitados' || urlPath === '/rejeitados.html') {
    if (fs.existsSync(REJEITADOS_PATH)) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      fs.createReadStream(REJEITADOS_PATH).pipe(res);
      return;
    } else {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('rejeitados.html não encontrado.');
      return;
    }
  }

  if (urlPath === '/ai-review' || urlPath === '/ai-review.html') {
    if (fs.existsSync(AI_REVIEW_PATH)) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      fs.createReadStream(AI_REVIEW_PATH).pipe(res);
      return;
    } else {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('ai-review.html não encontrado.');
      return;
    }
  }

  const RELATORIO_ESTEIRA_PATH = path.resolve(__dirname, '../agent4-diagnostician/relatorio_esteira.html');
  const RELATORIO_ESTEIRA_LOCAL = path.join(__dirname, 'relatorio-esteira.html');
  if (urlPath === '/relatorio-esteira' || urlPath === '/relatorio-esteira.html' || urlPath === '/relatorio_esteira.html') {
    const targetRelEsteira = fs.existsSync(RELATORIO_ESTEIRA_PATH) ? RELATORIO_ESTEIRA_PATH : RELATORIO_ESTEIRA_LOCAL;
    if (fs.existsSync(targetRelEsteira)) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      fs.createReadStream(targetRelEsteira).pipe(res);
      return;
    } else {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('relatorio_esteira.html ainda não foi gerado. Execute o Agente 4 para gerar.');
      return;
    }
  }

  // 11.4 Roadmap Estratégico Shopee & Quadro Kanban
  if (urlPath === '/roadmap' || urlPath === '/roadmap.html' || urlPath === '/roadmap_shopee_brk.html' || urlPath === '/kanban' || urlPath === '/kanban.html' || urlPath === '/quadro-kanban') {
    if (fs.existsSync(ROADMAP_PATH)) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      fs.createReadStream(ROADMAP_PATH).pipe(res);
      return;
    } else {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('roadmap_shopee_brk.html não encontrado.');
      return;
    }
  }

  // 11.5 Rota para download direto de planilhas geradas e /api/download (contenção via path.relative)
  if (urlPath.startsWith('/uploads/') || urlPath === '/api/download') {
    if (!authenticateRequest(req, res)) return;

    let targetFile = null;
    let fileName = null;

    if (urlPath === '/api/download') {
      const qPath = parsedUrl.searchParams.get('path') || parsedUrl.searchParams.get('file');
      if (qPath) {
        const inUploads = resolveContainedPath(UPLOADS_DIR, qPath, false);
        const inScraper = resolveContainedPath(SCRAPER_DIR, qPath, false);
        if (inUploads && fs.existsSync(inUploads) && fs.statSync(inUploads).isFile()) {
          targetFile = inUploads;
          fileName = path.basename(inUploads);
        } else if (inScraper && fs.existsSync(inScraper) && fs.statSync(inScraper).isFile()) {
          targetFile = inScraper;
          fileName = path.basename(inScraper);
        } else {
          res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Acesso negado.');
          return;
        }
      } else {
        const latest = resolveActiveSpreadsheet();
        if (latest && fs.existsSync(latest)) {
          targetFile = latest;
          fileName = path.basename(latest);
        }
      }
    } else {
      let reqName = '';
      try {
        reqName = decodeURIComponent(urlPath.slice('/uploads/'.length));
      } catch {
        res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Caminho inválido.');
        return;
      }
      const inUploads = resolveContainedPath(UPLOADS_DIR, reqName, false);
      if (!inUploads) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Acesso negado.');
        return;
      }
      if (fs.existsSync(inUploads) && fs.statSync(inUploads).isFile()) {
        targetFile = inUploads;
        fileName = path.basename(inUploads);
      } else {
        // Caso o usuário peça .csv ou .txt de uma planilha .xlsx existente que ainda não tinha companion gerado
        const reqExt = path.extname(inUploads).toLowerCase();
        if (reqExt === '.csv' || reqExt === '.txt') {
          const xlsxTwin = inUploads.slice(0, -reqExt.length) + '.xlsx';
          if (isPathContained(UPLOADS_DIR, xlsxTwin, false) && fs.existsSync(xlsxTwin)) {
            ensureCompanionFilesFromXlsx(xlsxTwin);
            if (fs.existsSync(inUploads) && fs.statSync(inUploads).isFile()) {
              targetFile = inUploads;
              fileName = path.basename(inUploads);
            }
          }
        }
      }
    }

    if (targetFile && fs.existsSync(targetFile) && fs.statSync(targetFile).isFile()) {
      const isAllowedLocation =
        isPathContained(UPLOADS_DIR, targetFile, false) ||
        isPathContained(SCRAPER_DIR, targetFile, false);
      const ext = path.extname(targetFile).toLowerCase();
      if (!isAllowedLocation || !['.csv', '.txt', '.xls', '.xlsx'].includes(ext)) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Acesso negado.');
        return;
      }

      const contentTypeMap = {
        '.csv': 'text/csv; charset=utf-8',
        '.txt': 'text/plain; charset=utf-8',
        '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        '.xls': 'application/vnd.ms-excel',
      };
      const contentType = contentTypeMap[ext] || 'application/octet-stream';
      const asciiFallback = fileName
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^\x20-\x7E]/g, '_')
        .replace(/["\\]/g, '_');
      const encodedUtf8Name = encodeURIComponent(fileName)
        .replace(/['()]/g, escape)
        .replace(/\*/g, '%2A');

      res.writeHead(200, {
        'Content-Type': contentType,
        'Content-Disposition': `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodedUtf8Name}`,
        'Cache-Control': 'no-cache',
      });
      fs.createReadStream(targetFile).pipe(res);
      return;
    } else {
      res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'Arquivo não encontrado' }));
      return;
    }
  }

  // 11.6 Servir imagens e arquivos da pasta de downloads do Agente 1 (contenção via path.relative)
  if (urlPath === '/downloads' || urlPath.startsWith('/downloads/')) {
    let rawSub = '';
    try {
      rawSub = decodeURIComponent(urlPath.replace(/^\/downloads\/?/, ''));
    } catch {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Caminho inválido.');
      return;
    }
    const downloadsBase = path.resolve(SCRAPER_DIR, 'downloads');
    const safePath = resolveContainedPath(downloadsBase, rawSub, true);

    if (!safePath) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Acesso negado');
      return;
    }

    if (fs.existsSync(safePath)) {
      const st = fs.statSync(safePath);
      if (st.isFile()) {
        const ext = path.extname(safePath).toLowerCase();
        if (!['.jpg', '.jpeg', '.png', '.webp', '.gif', '.svg'].includes(ext)) {
          res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Tipo de arquivo não permitido.');
          return;
        }
        const contentType = MIME_TYPES[ext] || 'application/octet-stream';
        res.writeHead(200, { 'Content-Type': contentType });
        fs.createReadStream(safePath).pipe(res);
        return;
      } else if (st.isDirectory()) {
        const entries = fs.readdirSync(safePath);
        const subDirs = [];
        const imageFiles = [];

        for (const item of entries) {
          try {
            const fullItem = path.join(safePath, item);
            const isDir = fs.statSync(fullItem).isDirectory();
            const relHref = `/downloads/${path.relative(downloadsBase, fullItem).replace(/\\/g, '/')}`;
            if (isDir) {
              const subItems = fs.readdirSync(fullItem);
              const imgCount = subItems.filter(f => /\.(webp|png|jpe?g)$/i.test(f)).length;
              subDirs.push({ name: item, href: relHref, imgCount });
            } else if (/\.(webp|png|jpe?g|gif|svg)$/i.test(item)) {
              imageFiles.push({ name: item, href: relHref });
            }
          } catch {}
        }

        const subDirsHtml = subDirs.map(d => `
          <a href="${d.href}" class="folder-card">
            <span class="f-icon">📁</span>
            <div class="f-info">
              <span class="f-name">${escapeHtml(d.name)}</span>
              <span class="f-count">${d.imgCount > 0 ? d.imgCount + ' foto(s)' : 'Pasta'}</span>
            </div>
          </a>
        `).join('');

        const imagesHtml = imageFiles.map(img => `
          <div class="img-card">
            <a href="${img.href}" target="_blank" title="Clique para abrir imagem original">
              <img src="${img.href}" alt="${escapeHtml(img.name)}" loading="lazy" class="img-thumb" />
            </a>
            <div class="img-meta">
              <span class="img-title" title="${escapeHtml(img.name)}">${escapeHtml(img.name)}</span>
              <a href="${img.href}" download class="img-btn-dl">📥 Baixar</a>
            </div>
          </div>
        `).join('');

        const html = `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8">
  <title>Galeria de Fotos - Agente 1</title>
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <style>
    :root {
      --bg: #0b0f19;
      --card-bg: rgba(30, 41, 59, 0.7);
      --border: rgba(255, 255, 255, 0.1);
      --primary: #38bdf8;
      --text: #f8fafc;
      --muted: #94a3b8;
    }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background: var(--bg); color: var(--text); padding: 24px; min-height: 100vh; }
    .container { max-width: 1200px; margin: 0 auto; }
    .header-box { background: var(--card-bg); border: 1px solid var(--border); border-radius: 14px; padding: 20px 24px; margin-bottom: 24px; backdrop-filter: blur(12px); }
    .title-row { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 12px; margin-bottom: 12px; }
    h1 { font-size: 1.4rem; color: var(--primary); display: flex; align-items: center; gap: 8px; font-weight: 700; }
    .btn-group { display: flex; gap: 8px; flex-wrap: wrap; }
    .btn { display: inline-flex; align-items: center; gap: 6px; padding: 8px 14px; border-radius: 8px; text-decoration: none; font-weight: 600; font-size: 0.85rem; cursor: pointer; border: none; transition: 0.2s; }
    .btn-primary { background: #0284c7; color: #fff; }
    .btn-primary:hover { background: #0369a1; }
    .btn-success { background: #10b981; color: #fff; }
    .btn-success:hover { background: #059669; }
    .btn-secondary { background: rgba(255,255,255,0.08); color: #e2e8f0; border: 1px solid var(--border); }
    .btn-secondary:hover { background: rgba(255,255,255,0.15); }
    .path-bar { background: rgba(0,0,0,0.5); border: 1px solid var(--border); padding: 8px 12px; border-radius: 8px; font-family: monospace; font-size: 0.8rem; color: var(--muted); word-break: break-all; }
    
    .section-title { font-size: 1rem; color: #e2e8f0; font-weight: 700; margin: 24px 0 12px; display: flex; align-items: center; gap: 6px; text-transform: uppercase; letter-spacing: 0.05em; }
    
    .folders-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 12px; margin-bottom: 24px; }
    .folder-card { background: rgba(255,255,255,0.04); border: 1px solid var(--border); border-radius: 10px; padding: 12px 14px; display: flex; align-items: center; gap: 12px; text-decoration: none; color: var(--text); transition: all 0.2s; }
    .folder-card:hover { background: rgba(56,189,248,0.1); border-color: var(--primary); transform: translateY(-2px); }
    .f-icon { font-size: 1.6rem; }
    .f-info { display: flex; flex-direction: column; overflow: hidden; }
    .f-name { font-weight: 600; font-size: 0.9rem; color: #f1f5f9; text-overflow: ellipsis; white-space: nowrap; overflow: hidden; }
    .f-count { font-size: 0.75rem; color: var(--muted); }

    .images-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(180px, 1fr)); gap: 14px; }
    .img-card { background: rgba(255,255,255,0.03); border: 1px solid var(--border); border-radius: 10px; overflow: hidden; display: flex; flex-direction: column; transition: all 0.2s; }
    .img-card:hover { border-color: var(--primary); transform: translateY(-2px); box-shadow: 0 10px 25px rgba(0,0,0,0.5); }
    .img-thumb { width: 100%; height: 170px; object-fit: cover; display: block; background: #020617; }
    .img-meta { padding: 10px; display: flex; flex-direction: column; gap: 6px; }
    .img-title { font-size: 0.75rem; color: #cbd5e1; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-family: monospace; }
    .img-btn-dl { display: inline-block; background: rgba(56,189,248,0.15); color: var(--primary); padding: 4px 8px; border-radius: 6px; text-decoration: none; font-size: 0.75rem; font-weight: 600; text-align: center; }
    .img-btn-dl:hover { background: var(--primary); color: #000; }
    
    .empty-state { text-align: center; padding: 40px; color: var(--muted); background: var(--card-bg); border-radius: 12px; border: 1px dashed var(--border); }
  </style>
</head>
<body>
  <div class="container">
    <div class="header-box">
      <div class="title-row">
        <h1>📸 Fotos & Downloads do Agente 1</h1>
        <div class="btn-group">
          <a href="/painel.html" class="btn btn-secondary">&larr; Voltar ao Painel</a>
          <button class="btn btn-success" onclick="openComputerFolder()">💻 Abrir Pasta no Windows</button>
          <a href="/downloads/" class="btn btn-primary">Raiz de Fotos</a>
        </div>
      </div>
      <div class="path-bar">📍 ${escapeHtml(safePath)}</div>
    </div>

    ${subDirs.length > 0 ? `
      <div class="section-title">📁 Subpastas (${subDirs.length})</div>
      <div class="folders-grid">${subDirsHtml}</div>
    ` : ''}

    ${imageFiles.length > 0 ? `
      <div class="section-title">🖼️ Fotos em Alta Resolução (${imageFiles.length})</div>
      <div class="images-grid">${imagesHtml}</div>
    ` : ''}

    ${subDirs.length === 0 && imageFiles.length === 0 ? `
      <div class="empty-state">
        <div style="font-size: 2.5rem; margin-bottom: 8px;">📂</div>
        <p>Nenhuma foto ou pasta encontrada neste diretório.</p>
      </div>
    ` : ''}
  </div>

  <script>
    async function openComputerFolder() {
      try {
        const res = await fetch('/api/open-folder', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}) });
        const data = await res.json();
        if (data.success) {
          alert('Pasta aberta com sucesso no Explorador de Arquivos do Windows!');
        } else {
          alert('Aviso: ' + (data.error || 'Não foi possível abrir localmente'));
        }
      } catch (e) {
        alert('Erro de conexão ao abrir pasta local.');
      }
    }
  </script>
</body>
</html>`;
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(html);
        return;
      }
    }

    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Pasta ou arquivo de fotos não encontrado.');
    return;
  }

  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('404 Not Found');
});

server.on('error', (err) => {
  if (err.code === 'EACCES' || err.code === 'EADDRINUSE') {
    console.error(`\n❌ Porta ${PORT} indisponível ou permissão negada (${err.code}).`);
    if (PORT === 80) {
      console.log(`⚠️ Tentando iniciar na porta 3000 (${HOST}) como fallback...`);
      server.listen(3000, HOST);
    }
  } else {
    console.error('Erro no servidor HTTP:', err.message);
  }
});

process.on('uncaughtException', (err) => {
  console.error('⚠️ [server] uncaughtException interceptado para evitar queda:', err?.message || err);
});

process.on('unhandledRejection', (reason) => {
  console.error('⚠️ [server] unhandledRejection interceptado para evitar queda:', reason?.message || reason);
});

const PRIMARY_PORT = process.env.PORT && process.env.PORT !== '80' ? parseInt(process.env.PORT, 10) : 3000;
const ALT_PORT = 80;

server.listen(PRIMARY_PORT, HOST, () => {
  console.log(`\n=============================================================`);
  console.log(`🚀 Painel de Automação ativo em: http://${HOST}:${PRIMARY_PORT}`);
  console.log(`🌐 Painel Principal:             http://${HOST}:${PRIMARY_PORT}/painel.html`);
  if (IS_GENERATED_TOKEN) {
    console.warn(`⚠️ [AVISO DE SEGURANÇA] PANEL_TOKEN não estava definido no .env.`);
    console.warn(`🔑 Token temporário gerado para esta sessão: ${PANEL_TOKEN}`);
  } else {
    console.log(`🔒 [AUTH] Autenticação obrigatória por PANEL_TOKEN ativada.`);
  }
  if (NGROK_URL) {
    console.log(`🌐 Link Túnel Configurado:       ${NGROK_URL}`);
  }
  console.log(`📊 Relatório de Auditoria:       http://${HOST}:${PRIMARY_PORT}/relatorio.html`);
  console.log(`🗺️ Roadmap Estratégico Shopee:   http://${HOST}:${PRIMARY_PORT}/roadmap.html`);
  console.log(`📋 Quadro Kanban Interativo:     http://${HOST}:${PRIMARY_PORT}/kanban`);
  console.log(`📂 Pasta de Uploads:             ${UPLOADS_DIR}`);
  console.log(`=============================================================\n`);
});

// Listener redundante na porta 80 (usando o mesmo HOST seguro)
try {
  const altServer = http.createServer(server._events.request);
  altServer.on('error', () => {
    // Silencioso se a porta 80 estiver ocupada
  });
  altServer.listen(ALT_PORT, HOST, () => {
    console.log(`✨ Listener redundante ativo em: http://${HOST}:${ALT_PORT}`);
  });
} catch (e) {}

