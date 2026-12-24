import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { spawn, execFile, execFileSync } from 'node:child_process';
import { parse } from 'csv-parse/sync';
import { stringify } from 'csv-stringify/sync';
import { parseFlexibleCsv } from './csv_utils.mjs';
import { extractParentSku } from './grouping.mjs';
import { runDiagnostics, applySolution, applyAllCategoryFixes } from '../agent4-diagnostician/diagnose.mjs';
import { getQuotaData, isModelBlocked, resetAllQuotas, formatResetTime } from './quota_manager.mjs';
import { loadHistory, recordExecution } from './history_manager.mjs';
import { acquireAgentLock, releaseLock, checkAndCleanOrphanLock, LOCK_FILE } from './lock_manager.mjs';
import * as chatRepo from './chat_repository.mjs';
import * as roomOrchestrator from './room_orchestrator.mjs';
import * as pipelineRunner from './pipeline_runner.mjs';
import * as eventBus from './event_bus.mjs';
import { explainPipelineFailure, getAgentFailureMessage, extractMeaningfulStderrError } from './agent_voices.mjs';
import { inspectMagis5Session } from '../agent3-rpa-magis5/src/auth.mjs';
import { refreshShopifyPricesInBackgroundIfStale } from './shopify_prices.mjs';
import {
  enquadrarDual,
  classifyFramedPhotoTraits,
  sharp,
  ORIGINALS_DIRNAME,
} from '../agent1-scraper/image3x4.mjs';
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
import {
  RADAR_ACK_CATEGORIES,
  makeRadarAckKey,
  readRadarAcksFile,
  readJsonSafe,
  setRadarAck,
  buildRadarExecutivoPayload,
  evaluateMilestonesOverview,
  normalizeRadarRefreshScope,
  getRadarRefreshScripts,
  checkShopeeProfileLockStatus,
} from './radar_executivo.mjs';
import {
  AbFilterValidationError,
  readAbFotos34Series,
  computeAbFotos34Range,
  isValidIsoDate,
} from './ab_fotos34_filter.mjs';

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
// SEGURANÇA: Força escuta exclusivamente na interface local (loopback 127.0.0.1). Links públicos/externos desativados.
const HOST = '127.0.0.1';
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
const PANEL_TOKEN = resolvedPanelToken;
const MAX_JSON_BYTES = 1 * 1024 * 1024; // 1 MB
const MAX_UPLOAD_BYTES = 25 * 1024 * 1024; // 25 MB
const MIN_MANUAL_PRICE = process.env.MIN_MANUAL_PRICE ? parseFloat(process.env.MIN_MANUAL_PRICE) : 1.00;
const MAX_MANUAL_PRICE = process.env.MAX_MANUAL_PRICE ? parseFloat(process.env.MAX_MANUAL_PRICE) : 5000.00;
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
let agent1Process = null;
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

function isAgentLocked(agentId = null) {
  return checkAndCleanOrphanLock(agentId);
}

function releaseAgentLock(agentId = null) {
  releaseLock(true, agentId);
}

function getAgent1ModelCategory(skuOrModel) {
  if (!skuOrModel) return 'OUTROS';
  const up = String(skuOrModel).trim().toUpperCase();
  if (up.startsWith('C0')) return 'C0';
  if (up.startsWith('CAX')) return 'CAX';
  if (up.startsWith('FUSION')) return 'FUSION';
  if (up.startsWith('ADV')) return 'ADV';
  if (up.startsWith('BA')) return 'BA';
  if (up.startsWith('BT')) return 'BT';
  if (up.startsWith('CI')) return 'CI';
  if (up.startsWith('CMB')) return 'CMB';
  if (up.startsWith('CCPBR')) return 'CCPBR';
  if (up.startsWith('CPT')) return 'CPT';
  if (up.startsWith('CR')) return 'CR';
  if (up.startsWith('T') && /^T\d/i.test(up)) return 'T';
  if (up.startsWith('ISCA')) return 'ISCA';
  if (up.startsWith('ANZOL')) return 'ANZOL';
  if (up.startsWith('CALCA') || up.startsWith('CALÇA')) return 'CALCAS';
  if (up.startsWith('SANDALIA')) return 'CALCADOS';
  if (up.startsWith('OC')) return 'OC';
  if (up.startsWith('RAGLAN')) return 'RAGLAN';
  if (up.startsWith('SM')) return 'SM';
  return 'OUTROS';
}

function verifyAgent1SkuOnDisk(rawSku, collection = null) {
  const sku = String(rawSku || '').trim().toUpperCase();
  if (!sku) return { exists: false, jpgCount: 0, relFolder: null };
  const downloadsBase = path.join(SCRAPER_DIR, 'downloads');
  const cat = getAgent1ModelCategory(extractParentSku(sku) || sku);

  const candidates = [];
  if (collection) {
    candidates.push({
      abs: path.join(downloadsBase, collection, sku),
      rel: `downloads/${collection}/${sku}`
    });
  }
  candidates.push({
    abs: path.join(downloadsBase, sku),
    rel: `downloads/${sku}`
  });
  if (cat && cat !== 'OUTROS') {
    candidates.push({
      abs: path.join(downloadsBase, cat, sku),
      rel: `downloads/${cat}/${sku}`
    });
  }

  const countValidJpgs = (dir) => {
    if (!fs.existsSync(dir)) return 0;
    try {
      const files = fs.readdirSync(dir);
      let valid = 0;
      for (const f of files) {
        if (!/\.(jpe?g)$/i.test(f)) continue;
        try {
          const st = fs.statSync(path.join(dir, f));
          if (st.isFile() && st.size > 0) valid++;
        } catch (statErr) {
          // Arquivo inacessível no momento; não contabiliza
        }
      }
      return valid;
    } catch (readErr) {
      return 0;
    }
  };

  const readManifestIfPresent = (dir) => {
    const manifestPath = path.join(dir, 'fonte.json');
    if (!fs.existsSync(manifestPath)) return null;
    try {
      const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch (err) {
      console.warn(`[verifyAgent1SkuOnDisk] Manifesto fonte.json inválido em ${manifestPath}: ${err.message}`);
      return null;
    }
  };

  for (const cand of candidates) {
    if (!fs.existsSync(cand.abs)) continue;
    const rootJpgs = countValidJpgs(cand.abs);
    const sub1x1Jpgs = countValidJpgs(path.join(cand.abs, '1x1'));
    const bestCount = Math.max(rootJpgs, sub1x1Jpgs);
    if (bestCount > 0) {
      const manifest = readManifestIfPresent(cand.abs);
      return {
        exists: true,
        jpgCount: bestCount,
        relFolder: cand.rel,
        folderPath: cand.abs,
        manifest,
      };
    }
  }

  return { exists: false, jpgCount: 0, relFolder: null, folderPath: null, manifest: null };
}

function formatAgent1SourceTag(item) {
  if (!item || typeof item !== 'object') return '';
  const src = String(item.fonte || '').trim().toLowerCase();
  if (src === 'mercadolivre') {
    return item.mlb_id ? `fonte: Mercado Livre (${item.mlb_id})` : 'fonte: Mercado Livre';
  }
  if (src === 'shopify') {
    return item.fonte_dominio ? `fonte: Shopify (${item.fonte_dominio})` : 'fonte: Shopify';
  }
  if (src === 'cache_local') {
    return 'fonte: Cache local';
  }
  return '';
}

// ─────────────────────────────────────────────────────────────────────────────
// Autenticação via PANEL_TOKEN (Cookie HttpOnly + Header x-api-token) & Rate Limit
// ─────────────────────────────────────────────────────────────────────────────

const loginAttemptsByIp = new Map();
const LOGIN_WINDOW_MS = 60 * 1000;
const LOGIN_MAX_ATTEMPTS = 10;

// Crachás temporários de sessão na memória (evita expor o PANEL_TOKEN fixo em cookies)
const activeSessions = new Map();
const SESSION_TTL_MS = 24 * 60 * 60 * 1000; // 24 horas
const MAX_ACTIVE_SESSIONS = 100;

function createPanelSession() {
  const now = Date.now();
  for (const [sid, meta] of activeSessions.entries()) {
    if (now > meta.expiresAt) activeSessions.delete(sid);
  }
  if (activeSessions.size >= MAX_ACTIVE_SESSIONS) {
    const oldestKey = activeSessions.keys().next().value;
    if (oldestKey) activeSessions.delete(oldestKey);
  }
  const sessionId = crypto.randomBytes(32).toString('hex');
  activeSessions.set(sessionId, {
    createdAt: now,
    expiresAt: now + SESSION_TTL_MS,
  });
  return sessionId;
}

function isValidPanelSession(sessionId) {
  if (!sessionId || typeof sessionId !== 'string' || sessionId.length !== 64) return false;
  const entry = activeSessions.get(sessionId);
  if (!entry) return false;
  if (Date.now() > entry.expiresAt) {
    activeSessions.delete(sessionId);
    return false;
  }
  return true;
}

function revokePanelSession(sessionId) {
  if (sessionId && typeof sessionId === 'string') {
    activeSessions.delete(sessionId);
  }
}

function runNodeScriptAsync(scriptPath, args = [], cwd = REPO_ROOT, timeoutMs = 60000) {
  return new Promise((resolvePromise, rejectPromise) => {
    execFile(
      process.execPath,
      [scriptPath, ...args],
      { cwd, timeout: timeoutMs, windowsHide: true, maxBuffer: 10 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) {
          rejectPromise(err);
          return;
        }
        resolvePromise({ stdout, stderr });
      }
    );
  });
}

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

function extractHeaderToken(req) {
  const headerToken = req.headers['x-api-token'] || req.headers['x-panel-token'];
  if (headerToken && typeof headerToken === 'string') {
    return headerToken.trim();
  }
  const authHeader = req.headers['authorization'];
  if (authHeader && typeof authHeader === 'string') {
    return authHeader.replace(/^Bearer\s+/i, '').trim();
  }
  return null;
}

function isRequestAuthenticated(req) {
  const headerToken = extractHeaderToken(req);
  if (headerToken && verifyTokenConstantTime(headerToken)) {
    return true;
  }
  const cookies = parseCookies(req.headers['cookie']);
  if (cookies.panel_session && isValidPanelSession(cookies.panel_session)) {
    return true;
  }
  return false;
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

const TUNNEL_OR_PROXY_HEADERS = [
  'x-forwarded-for',
  'x-forwarded-host',
  'x-forwarded-proto',
  'forwarded',
  'cf-connecting-ip',
  'cf-ray',
  'true-client-ip',
  'x-real-ip',
  'x-original-host',
  'ngrok-skip-browser-warning',
  'x-ngrok-auth',
];

function isLocalHostname(rawHost) {
  if (!rawHost || typeof rawHost !== 'string') return false;
  const trimmed = rawHost.trim().toLowerCase();
  if (trimmed.startsWith('[')) {
    const endIdx = trimmed.indexOf(']');
    if (endIdx === -1) return false;
    const ipv6Host = trimmed.slice(0, endIdx + 1);
    const rest = trimmed.slice(endIdx + 1);
    if (rest && !/^:\d{1,5}$/.test(rest)) return false;
    return ipv6Host === '[::1]';
  }
  const parts = trimmed.split(':');
  if (parts.length > 2) return false;
  if (parts.length === 2 && !/^\d{1,5}$/.test(parts[1])) return false;
  return parts[0] === 'localhost' || parts[0] === '127.0.0.1';
}

function verifyStrictlyLocalRequest(req) {
  const remoteIp = req.socket?.remoteAddress || '';
  const isLoopbackSocket = remoteIp === '127.0.0.1' || remoteIp === '::1' || remoteIp === '::ffff:127.0.0.1';
  if (!isLoopbackSocket) {
    return { allowed: false, reason: 'IP de origem não é local (loopback).' };
  }

  for (const hdr of TUNNEL_OR_PROXY_HEADERS) {
    if (req.headers[hdr] !== undefined) {
      return { allowed: false, reason: `Cabeçalho de túnel/proxy externo bloqueado (${hdr}).` };
    }
  }

  if (!isLocalHostname(req.headers['host'] || '')) {
    return { allowed: false, reason: 'Host externo bloqueado. Use apenas localhost ou 127.0.0.1.' };
  }

  const originHeader = req.headers['origin'];
  if (originHeader) {
    try {
      const parsedOrigin = new URL(originHeader);
      if (parsedOrigin.protocol !== 'http:' || !isLocalHostname(parsedOrigin.host)) {
        return { allowed: false, reason: 'Origin externo bloqueado.' };
      }
    } catch {
      return { allowed: false, reason: 'Cabeçalho Origin inválido.' };
    }
  }

  return { allowed: true };
}

function renderLoginHtml() {
  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8">
  <title>Acesso Local — Central de Automação Shopee</title>
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <style>
    :root { --bg: #0b0f19; --card: #111827; --border: rgba(255,255,255,0.12); --primary: #059669; --text: #f8fafc; --muted: #94a3b8; }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background: var(--bg); color: var(--text); min-height: 100vh; display: flex; align-items: center; justify-content: center; padding: 20px; }
    .card { width: 100%; max-width: 410px; background: var(--card); border: 1px solid var(--border); border-radius: 14px; padding: 28px; box-shadow: 0 20px 40px rgba(0,0,0,0.45); text-align: center; }
    h1 { font-size: 1.2rem; margin-bottom: 8px; display: flex; align-items: center; justify-content: center; gap: 8px; }
    p { font-size: 0.85rem; color: var(--muted); margin-bottom: 18px; line-height: 1.45; }
    .badge { display: inline-block; font-size: 0.73rem; font-weight: 700; color: #34d399; background: rgba(16, 185, 129, 0.12); border: 1px solid rgba(16, 185, 129, 0.3); border-radius: 999px; padding: 4px 10px; margin-bottom: 16px; }
    button { width: 100%; padding: 12px 16px; border-radius: 8px; border: none; background: var(--primary); color: #fff; font-weight: 700; font-size: 0.95rem; cursor: pointer; }
    button:hover { background: #047857; }
    .err { color: #f87171; font-size: 0.82rem; margin-top: 10px; min-height: 1.2em; }
  </style>
</head>
<body>
  <div class="card">
    <div class="badge">🔒 MODO EXCLUSIVAMENTE LOCAL (127.0.0.1)</div>
    <h1>Central de Automação Shopee</h1>
    <p>Todos os links públicos e acessos externos estão desativados. O acesso é permitido somente neste computador.</p>
    <button type="button" id="localLoginBtn">⚡ Entrar no Painel Local</button>
    <div class="err" id="errMsg"></div>
  </div>
  <script>
    const errMsg = document.getElementById('errMsg');
    const localBtn = document.getElementById('localLoginBtn');

    localBtn?.addEventListener('click', async () => {
      errMsg.textContent = '';
      try {
        const res = await fetch('/api/login-local', { method: 'POST' });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data.success) {
          const params = new URLSearchParams(window.location.search);
          const next = params.get('next') || '/painel.html';
          window.location.href = next.startsWith('/') && !next.startsWith('//') ? next : '/painel.html';
        } else {
          errMsg.textContent = data.error || 'Falha ao autenticar localmente.';
        }
      } catch {
        errMsg.textContent = 'Erro ao conectar com o servidor local.';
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
  lastAgent1Skus: [],
  lastAgent1WasManualSku: false,
  progress: { current: 0, total: 0 },
  history: {
    agent0: { lastRun: null, status: 'idle', lastAction: 'Pronto para consultar produtos no Sankhya Web e gerar planilhas', count: 0 },
    agent1: { lastRun: null, status: 'idle', lastAction: 'Pronto para download de fotos e extração de planilhas', count: 0 },
    agent2: { lastRun: null, status: 'idle', lastAction: '17 JSONs enriquecidos com títulos e ficha técnica IA', count: 17, lastModel: 'gemini-2.5-flash' },
    agent3: { lastRun: null, status: 'idle', lastAction: '11 produtos publicados na Shopee via Magis5', count: 11, lastSku: 'C02821I', lastScreenshot: null },
    agent4: { lastRun: null, status: 'idle', lastAction: 'Catálogo de regras ativo e diagnóstico pronto', count: 0 }
  }
};

// Restaura lastAgent1Skus a partir do histórico persistido na inicialização do servidor
try {
  const initialHist = loadHistory();
  if (Array.isArray(initialHist)) {
    const lastAg1Exec = initialHist.find(
      (h) => h.agentId === 'agent1' && Array.isArray(h.skus) && h.skus.length > 0 && (h.status === 'success' || h.status === 'concluído' || h.status === 'parcial')
    );
    if (lastAg1Exec) {
      const validSkus = lastAg1Exec.skus.filter((s) => verifyAgent1SkuOnDisk(s).exists);
      if (validSkus.length > 0) {
        agentTelemetry.lastAgent1Skus = validSkus;
      }
      if (agentTelemetry.history.agent1) {
        agentTelemetry.history.agent1.lastRun = lastAg1Exec.timestamp || null;
        agentTelemetry.history.agent1.status = lastAg1Exec.status || 'concluído';
        agentTelemetry.history.agent1.lastAction = lastAg1Exec.summary || agentTelemetry.history.agent1.lastAction;
      }
    }
  }
} catch {}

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
    <div class="sonic-batch-bar">
      <span class="sonic-batch-label">Atalhos de lote (${total} SKUs)</span>
      <div class="sonic-batch-actions">
        <button type="button" class="sonic-batch-btn" data-batch-choice="revenda" onclick="sonicSelectAllStockType('${approvalId}', 'revenda')">
          <span aria-hidden="true">📦</span>
          <span>Tudo revenda</span>
        </button>
        <button type="button" class="sonic-batch-btn" data-batch-choice="fabricacao" onclick="sonicSelectAllStockType('${approvalId}', 'fabricacao')">
          <span aria-hidden="true">🏭</span>
          <span>Tudo fabricação</span>
        </button>
      </div>
    </div>
  ` : '';

  const rowsHtml = items.map((it) => {
    const skuSafe = escapeHtml(String(it.sku || 'SKU'));
    const fullTitle = escapeHtml(String(it.title || it.sku || ''));
    const metaParts = [];
    if (it.shopeeAdId) {
      metaParts.push(`ID: ${escapeHtml(String(it.shopeeAdId))}`);
    }
    if (Number(it.variationsCount) > 1) {
      metaParts.push(`${Number(it.variationsCount)} variações`);
    }
    const subMetaHtml = metaParts.length > 0
      ? `<span class="sonic-sku-id">${metaParts.join(' · ')}</span>`
      : '';

    return `
      <div class="sonic-sku-row" data-sonic-sku="${skuSafe}" data-sonic-choice="">
        <div class="sonic-sku-ident">
          <code class="sonic-sku-code">${skuSafe}</code>
          ${subMetaHtml}
        </div>
        <div class="sonic-sku-name">${fullTitle}</div>
        <div class="sonic-segmented" role="group" aria-label="Tipo de estoque para ${skuSafe}">
          <button type="button" class="sonic-choice-btn" data-sku="${skuSafe}" data-choice="revenda" aria-pressed="false" onclick="sonicSetSkuStockType('${approvalId}', '${skuSafe}', 'revenda', this)">
            Revenda
          </button>
          <button type="button" class="sonic-choice-btn" data-sku="${skuSafe}" data-choice="fabricacao" aria-pressed="false" onclick="sonicSetSkuStockType('${approvalId}', '${skuSafe}', 'fabricacao', this)">
            Fabricação
          </button>
        </div>
      </div>
    `;
  }).join('');

  const reusedBannerHtml = reusedSkus.length > 0 ? `
    <div class="sonic-reused-banner">
      <span>♻️ Reaproveitado do histórico:</span>
      ${reusedSkus.map(r => `<code class="sonic-mono-chip">${escapeHtml(r.sku)}</code> <span>(${r.tipo_estoque === 'fabricacao' ? 'Fabricação' : 'Revenda'})</span>`).join(', ')}
    </div>
  ` : '';

  return `
    <div class="chat-approval-card sonic-stock-card" id="card-${approvalId}" data-approval-id="${approvalId}" data-total="${total}">
      <div class="sonic-card-header">
        <div class="sonic-header-titles">
          <div class="sonic-agent-eyebrow">Sonic • Importador Shopee</div>
          <div class="sonic-card-title">Estes produtos são de revenda ou fabricação?</div>
        </div>
        <span class="sonic-status-badge">Aguardando você</span>
      </div>

      <div class="sonic-legend-box">
        <div class="sonic-legend-row">
          <span class="sonic-type-chip sonic-type-revenda">Revenda</span>
          <span class="sonic-legend-text">Depósito <code class="sonic-mono-chip">sankhya - ESTOQUE REVENDA</code></span>
          <span class="sonic-legend-sep" aria-hidden="true">·</span>
          <span class="sonic-legend-text">Vendido de forma diversa <code class="sonic-mono-chip">Não</code></span>
        </div>
        <div class="sonic-legend-row">
          <span class="sonic-type-chip sonic-type-fabricacao">Fabricação</span>
          <span class="sonic-legend-text">Depósito <code class="sonic-mono-chip">sankhya - FABRICACAO</code></span>
          <span class="sonic-legend-sep" aria-hidden="true">·</span>
          <span class="sonic-legend-text">Vendido de forma diversa <code class="sonic-mono-chip">Sim</code></span>
        </div>
      </div>

      ${reusedBannerHtml}
      ${batchBarHtml}

      <div class="sonic-sku-list">
        ${rowsHtml}
      </div>

      <div class="sonic-card-footer">
        <div class="sonic-progress-row">
          <span class="sonic-progress-text" id="sonic-prog-${approvalId}">
            <span class="sonic-progress-check" aria-hidden="true">○</span>
            <span>0/${total} respondidos</span>
          </span>
        </div>
        <button type="button" class="sonic-confirm-btn" id="sonic-confirm-${approvalId}" disabled onclick="sonicSubmitStockType('${approvalId}', this)">
          Confirmar e Importar no Magis5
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
    try {
      const extRun = pipelineRunner.getActiveExternalRun('codigo_all');
      if (extRun) {
        pipelineRunner.finishExternalPipelineRun(extRun.run_id, 'cancelled', 'Interrompido pelo operador');
      }
    } catch {}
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

  if (agent1Process && agent1Process !== currentProcess) {
    const ag1Ref = agent1Process;
    ag1Ref.__stoppedByOperator = true;
    const pid1 = ag1Ref.pid;
    addLog(`⚠️ Solicitada interrupção imediata da atividade paralela do agent1 (PID: ${pid1})...`, 'stderr');
    if (process.platform === 'win32' && pid1 && Number.isInteger(Number(pid1))) {
      try {
        execFileSync('taskkill', ['/pid', String(pid1), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
      } catch {}
    }
    try {
      ag1Ref.kill('SIGKILL');
    } catch {}
    if (pid1) killedPids.push(Number(pid1));
    agent1Process = null;
    releaseAgentLock('agent1');
    if (agentTelemetry.history.agent1) {
      agentTelemetry.history.agent1.status = 'interrupted';
      agentTelemetry.history.agent1.lastRun = new Date().toISOString();
      agentTelemetry.history.agent1.lastAction = 'Interrompido pelo operador';
    }
    cancelledTasks.push('agent:agent1');
  }

  pipelineRunner.releaseBrowserMutex();
  releaseAgentLock();
  releaseAgentLock('agent1');

  const stopped = killedPids.length > 0 || cancelledTasks.length > 0;
  return {
    stopped,
    killedPids,
    cancelledTasks
  };
}

async function waitForAgentAvailable(timeoutMs = 4000, targetAgentId = null) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (targetAgentId === 'agent1') {
      const ag1Lock = isAgentLocked('agent1');
      if (!agent1Process && !ag1Lock) return true;
    } else {
      const existingLock = isAgentLocked();
      const nonAg1Process = currentProcess && currentAgent !== 'agent1' ? currentProcess : null;
      if (!nonAg1Process && !existingLock) return true;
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

  if (agentId === 'agent3' && !options.headed && options.action !== 'login') {
    const magisSession = inspectMagis5Session();
    if (!magisSession.valid) {
      addLog(`❌ [MAGIS5_SESSION_EXPIRED] ${magisSession.reason}`, 'stderr');
      eventBus.emitEvent({
        agentId: 'agent3',
        type: 'session_expired',
        priority: 'URGENT',
        sku: options.sku || null,
        title: 'Sessão Magis5 Expirada',
        text: magisSession.reason,
      });
      const sessErr = new Error(`[MAGIS5_SESSION_EXPIRED] ${magisSession.reason}`);
      sessErr.code = 'MAGIS5_SESSION_EXPIRED';
      sessErr.statusCode = 401;
      throw sessErr;
    }
    if (magisSession.expiringSoon && magisSession.warning) {
      addLog(`⚠️ ${magisSession.warning}`, 'stdout');
    }
  }

  // O Agente 1 (Peter Parker) usa apenas HTTP + Sharp (sem navegador Playwright), podendo rodar em paralelo com outros agentes
  let isParallelAgent1 = false;
  let parallelOwnerAgent = null;

  if (agentId === 'agent1') {
    let ag1Lock = isAgentLocked('agent1');
    if (agent1Process || ag1Lock) {
      await waitForAgentAvailable(options.fromPipeline ? 120000 : 8000, 'agent1');
      ag1Lock = isAgentLocked('agent1');
      if (agent1Process || ag1Lock) {
        const busyErr = new Error('O Peter Parker (Agente 1) já está baixando um lote de fotos. Aguarde alguns segundos ou interrompa antes.');
        busyErr.statusCode = 409;
        throw busyErr;
      }
    }
    const otherRunning = (currentProcess && currentAgent && currentAgent !== 'agent1') || (agentStatus === 'waiting_user' && currentAgent && currentAgent !== 'agent1');
    if (otherRunning) {
      isParallelAgent1 = true;
      parallelOwnerAgent = currentAgent || agentTelemetry.currentAgent;
    }
  } else {
    // Grace period para aguardar processo anterior finalizar (evita rejeição no avanço entre etapas e em lotes Onda 1 + Onda 2)
    let existingLock = isAgentLocked();
    const blockingProcess = currentProcess && currentAgent !== 'agent1' ? currentProcess : null;
    if (blockingProcess || existingLock) {
      const waitTime = options.fromPipeline ? 300000 : 5000;
      await waitForAgentAvailable(waitTime, agentId);
      existingLock = isAgentLocked();
      const stillBlocking = currentProcess && currentAgent !== 'agent1' ? currentProcess : null;
      if (stillBlocking || existingLock) {
        const runningId = currentAgent || existingLock?.agentId || 'agente';
        const busyErr = new Error(`Um agente já está em execução (${runningId}). Aguarde a finalização ou interrompa antes.`);
        busyErr.statusCode = 409;
        throw busyErr;
      }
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

  const ag1StartTime = Date.now();
  if (!isParallelAgent1) {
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
    agentTelemetry.startTime = ag1StartTime;
    agentTelemetry.elapsedSeconds = 0;
    agentTelemetry.currentSku = options.sku || null;
    agentTelemetry.currentStep = `Iniciando ${agentId.toUpperCase()}...`;
    agentTelemetry.stepDetail = 'Carregando dependências e ambiente de execução...';
    agentTelemetry.progress = { current: 0, total: options.limit ? parseInt(options.limit, 10) : 0 };
  } else {
    agentTelemetry.agent1Result = null;
  }
  if (!agentTelemetry.history[agentId]) agentTelemetry.history[agentId] = {};
  agentTelemetry.history[agentId].lastRun = new Date().toISOString();
  agentTelemetry.history[agentId].status = 'running';

  const cmd = process.execPath;
  let args = [];
  let cwd = __dirname;
  const effectiveInput = options.inputFile || resolveActiveSpreadsheet();
  let requestedAgent1Skus = [];

  if (agentId === 'agent1') {
    cwd = SCRAPER_DIR;
    const action = options.action || 'auto';
    const inputFile = effectiveInput;
    const isExcel = inputFile && /\.(xlsx?)$/i.test(inputFile);
    agentTelemetry.lastAgent1WasManualSku = Boolean(options.sku || options.skus);

    if (options.reframe || action === 'reframe') {
      args = ['scraper.mjs', '--reframe'];
      if (options.sku || options.skus) {
        const skusVal = Array.isArray(options.skus)
          ? options.skus.join(',')
          : String(options.sku || '').trim();
        args.push('--sku', skusVal);
      }
      if (options.collection) {
        args.push('--collection', options.collection);
      }
      if (options.force) {
        args.push('--force');
      }
    } else if (options.sku || options.skus) {
      const skusVal = Array.isArray(options.skus) 
        ? options.skus.join(',') 
        : String(options.sku || '').trim();
      const splitted = (Array.isArray(options.skus) ? options.skus : skusVal.split(/[,;\s]+/))
        .map(s => s.trim().toUpperCase())
        .filter(Boolean);
      requestedAgent1Skus = splitted;
      args = ['scraper.mjs', '--sku', skusVal];
      if (options.collection) {
        args.push('--collection', options.collection);
      }
      if (options.retryErrors) {
        args.push('--retry-errors');
      }
      if (options.force) {
        args.push('--force');
      }
      if (options.fonte && options.fonte !== 'auto') {
        args.push('--fonte', options.fonte);
      }
      if (options.disableMercadoLivre || options.semMercadoLivre) {
        args.push('--sem-mercadolivre');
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
      if (options.force) {
        args.push('--force');
      }
      if (options.fonte && options.fonte !== 'auto') {
        args.push('--fonte', options.fonte);
      }
      if (options.disableMercadoLivre || options.semMercadoLivre) {
        args.push('--sem-mercadolivre');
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
      if (options.force) {
        args.push('--force');
      }
      if (options.fonte && options.fonte !== 'auto') {
        args.push('--fonte', options.fonte);
      }
      if (options.disableMercadoLivre || options.semMercadoLivre) {
        args.push('--sem-mercadolivre');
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
        const needsExtract =
          !fs.existsSync(lotePath) ||
          Boolean(options.forceExtract) ||
          (fs.existsSync(fullPath) && fs.statSync(fullPath).mtimeMs > fs.statSync(lotePath).mtimeMs);
        if (needsExtract) {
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
    if (options.skipReport || options.fromPipeline) {
      args.push('--skip-report');
    }
  } else if (agentId === 'agent3') {
    if (!options.fromPipeline) {
      try {
        const extRun = pipelineRunner.getActiveExternalRun('codigo_all');
        if (extRun) {
          pipelineRunner.updateExternalPipelineStage(
            extRun.run_id,
            options.sku || extRun.skus?.[0],
            'agent3',
            'running',
            'Publicando Código ALL no Magis5...'
          );
        }
      } catch {}
    }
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
      const hasBatchSkus = Array.isArray(options.skus) && options.skus.length > 0;
      const inputFile = ((options.sku || hasBatchSkus) && !options.inputFile) ? null : effectiveInput;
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
      if (hasBatchSkus) {
        args.push('--skus', options.skus.join(','));
      } else if (options.sku) {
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
    if (options.sku) {
      args = ['preflight_audit.mjs', '--sku', options.sku];
      agentTelemetry.currentStep = 'Auditoria Pré-Voo (Sherlock)';
      agentTelemetry.stepDetail = `Validando título, preço, medidas e duplicidade de ${options.sku}...`;
    } else {
      args = ['pipeline_reporter.mjs'];
    }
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
  child.__agent3SkuResults = {};
  child.__agent4PreflightResult = null;

  if (agentId === 'agent1') {
    agent1Process = child;
  }
  if (!isParallelAgent1) {
    currentProcess = child;
  }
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
          child.__agent1Result = resJson;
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
      } else if (line.startsWith('AGENT3_SKU_RESULT ')) {
        try {
          const resJson = JSON.parse(line.replace('AGENT3_SKU_RESULT ', '').trim());
          if (resJson && resJson.sku) {
            child.__agent3SkuResults[String(resJson.sku).trim().toUpperCase()] = resJson;
          }
        } catch (e) {
          console.warn('Erro ao interpretar AGENT3_SKU_RESULT:', e.message);
        }
      } else if (line.startsWith('AGENT4_PREFLIGHT_RESULT ')) {
        try {
          const resJson = JSON.parse(line.replace('AGENT4_PREFLIGHT_RESULT ', '').trim());
          child.__agent4PreflightResult = resJson;
          agentTelemetry.agent4PreflightResult = resJson;
          if (!resJson.success && Array.isArray(resJson.blockingErrors) && resJson.blockingErrors.length > 0) {
            agentTelemetry.lastError = resJson.blockingErrors.join('; ');
          }
        } catch (e) {
          console.warn('Erro ao interpretar AGENT4_PREFLIGHT_RESULT:', e.message);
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
    const parsedStderr = extractMeaningfulStderrError(text);
    if (parsedStderr.errLines.length > 0) {
      if (
        parsedStderr.errorLine &&
        (parsedStderr.isFatal ||
          !agentTelemetry.lastError ||
          !/MAGIS5_SESSION_EXPIRED|Erro fatal|CONFLITO DE SKU/i.test(agentTelemetry.lastError))
      ) {
        agentTelemetry.lastError = parsedStderr.errorLine;
      }
      if (!agentTelemetry.lastStderrLines) agentTelemetry.lastStderrLines = [];
      agentTelemetry.lastStderrLines.push(...parsedStderr.errLines);
      if (agentTelemetry.lastStderrLines.length > 5) {
        agentTelemetry.lastStderrLines = agentTelemetry.lastStderrLines.slice(-5);
      }
    }
  });

  child.on('close', (code) => {
    releaseAgentLock(agentId);
    if (agentId === 'agent1' && agent1Process === child) {
      agent1Process = null;
    }
    if (child.__stoppedByOperator) {
      if (!isParallelAgent1 && currentProcess === child) {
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

    // Verificação no disco obrigatória para Agente 1 (Peter Parker)
    let ag1VerifiedItems = [];
    let ag1OkItems = [];
    let ag1ErrItems = [];
    let ag1StatusLabel = null; // 'concluído' | 'parcial' | 'falhou'
    if (agentId === 'agent1') {
      const r1 = child.__agent1Result || agentTelemetry.agent1Result || {};
      const rawItems = Array.isArray(r1.items) && r1.items.length > 0
        ? r1.items
        : (options.sku
            ? String(options.sku).split(/[,;\s]+/).map(s => s.trim()).filter(Boolean).map(sku => ({
                sku,
                status: code === 0 ? 'ok' : 'erro',
                qtd_fotos: 0,
                pasta: null,
                motivo_erro: code === 0 ? null : (agentTelemetry.lastError || `processo encerrou com código ${code}`)
              }))
            : []);

      for (const it of rawItems) {
        const disk = verifyAgent1SkuOnDisk(it.sku, options.collection);
        if (disk.exists && disk.jpgCount > 0 && it.status !== 'erro') {
          const manifest = disk.manifest || null;
          const resolvedFonte = it.fonte || manifest?.fonte || null;
          const resolvedMlbId = it.mlb_id || manifest?.itemId || null;
          const resolvedDomain = it.fonte_dominio || manifest?.dominio || manifest?.sourceDomain || null;
          const resolvedUrl = it.fonte_url || manifest?.url || manifest?.sourceUrl || null;
          const resolvedReview = Boolean(it.revisar_manualmente || manifest?.revisarFotos);
          const resolvedReviewReason = it.motivo_revisao || manifest?.avisoTitulo || manifest?.motivoRevisao || (resolvedFonte === 'mercadolivre' ? 'revisar fotos' : null);

          ag1VerifiedItems.push({
            ...it,
            sku: String(it.sku || '').trim().toUpperCase(),
            status: 'ok',
            qtd_fotos: disk.jpgCount,
            pasta: disk.relFolder || it.pasta || `downloads/${getAgent1ModelCategory(it.sku)}/${String(it.sku).toUpperCase()}`,
            absPath: disk.folderPath,
            fonte: resolvedFonte,
            mlb_id: resolvedMlbId,
            fonte_dominio: resolvedDomain,
            fonte_url: resolvedUrl,
            revisar_manualmente: resolvedReview,
            motivo_revisao: resolvedReviewReason,
            motivo_erro: null
          });
        } else {
          ag1VerifiedItems.push({
            ...it,
            sku: String(it.sku || '').trim().toUpperCase(),
            status: 'erro',
            qtd_fotos: 0,
            pasta: null,
            motivo_erro: it.motivo_erro || (!disk.exists ? 'pasta não foi criada no disco' : 'pasta criada sem imagens .jpg válidas no disco')
          });
        }
      }

      ag1OkItems = ag1VerifiedItems.filter(i => i.status === 'ok' && i.qtd_fotos > 0);
      ag1ErrItems = ag1VerifiedItems.filter(i => i.status !== 'ok' || i.qtd_fotos === 0);

      const computedSourceCounts = ag1VerifiedItems.length > 0
        ? {
            shopify: ag1OkItems.filter(i => i.fonte === 'shopify').length,
            mercadolivre: ag1OkItems.filter(i => i.fonte === 'mercadolivre').length,
            cache_local: ag1OkItems.filter(i => i.fonte === 'cache_local').length,
          }
        : (r1.contagemPorFonte || { shopify: 0, mercadolivre: 0, cache_local: 0 });

      // Se foi execução em lote sem items individuais no resumo, usa contadores de r1
      const totalOkCount = ag1VerifiedItems.length > 0 ? ag1OkItems.length : Number(r1.comFotos || r1.scraped || 0);
      const totalErrCount = ag1VerifiedItems.length > 0 ? ag1ErrItems.length : Number(r1.erros || 0);

      if (totalOkCount === 0) {
        ag1StatusLabel = 'falhou';
      } else if (totalErrCount > 0 || code === 3) {
        ag1StatusLabel = 'parcial';
      } else {
        ag1StatusLabel = 'concluído';
      }

      const updatedR1 = {
        ...r1,
        comFotos: totalOkCount,
        scraped: totalOkCount,
        erros: totalErrCount,
        contagemPorFonte: computedSourceCounts,
        semFotos: ag1ErrItems.map(i => i.sku),
        items: ag1VerifiedItems,
        agentStatus: ag1StatusLabel
      };
      child.__agent1Result = updatedR1;
      agentTelemetry.agent1Result = updatedR1;

      if (ag1OkItems.length > 0) {
        agentTelemetry.lastAgent1Skus = ag1OkItems.map(i => i.sku);
      }
    }

    // Proteção Windows libuv: se o agente já salvou os artefatos e emitiu resultado estruturado de sucesso
    // (ex.: AGENT2_RESULT enriquecidos > 0 e erros === 0) antes de eventual Assertion UV_HANDLE_CLOSING no teardown,
    // preserva o código efetivo de sucesso (0).
    if (code !== 0) {
      if (agentId === 'agent2' && agentTelemetry.agent2Result) {
        const r2 = agentTelemetry.agent2Result;
        if (Number(r2.enriquecidos) > 0 && Number(r2.erros || 0) === 0) {
          code = 0;
        } else if (Number(r2.enriquecidos) > 0 && Number(r2.erros || 0) > 0) {
          code = 3;
        }
      } else if (agentId === 'agent0' && agentTelemetry.agent0Result?.success === true) {
        code = 0;
      } else if (agentId === 'agent4' && child.__agent4PreflightResult?.valid === true) {
        code = 0;
      } else if (
        agentId === 'agent3' &&
        Array.isArray(child.__agent3SkuResults) &&
        child.__agent3SkuResults.length > 0 &&
        child.__agent3SkuResults.every(r => r.success)
      ) {
        code = 0;
      }
      if (code === 0) {
        agentTelemetry.lastError = null;
      }
    }
    child.__effectiveExitCode = code;

    addLog(`AGENT_FINISHED ${JSON.stringify({ agentId, code, status: ag1StatusLabel || (code === 0 ? 'concluído' : 'falhou') })}`);
    addLog(`🏁 ${agentId.toUpperCase()} finalizou com código de saída: ${code}${ag1StatusLabel ? ` (${ag1StatusLabel})` : ''}`, (code === 0) ? 'stdout' : 'stderr');

    const isAgent1Partial = agentId === 'agent1' && ag1StatusLabel === 'parcial';
    const isAgent1Failed = agentId === 'agent1' && ag1StatusLabel === 'falhou';
    const isAgent2ZeroPending = agentId === 'agent2' && code === 2;
    const isAgent2Partial = agentId === 'agent2' && code === 3;
    const isSuccess = agentId === 'agent1'
      ? (ag1StatusLabel === 'concluído' || ag1StatusLabel === 'parcial')
      : (code === 0 || isAgent2ZeroPending || isAgent2Partial);

    if (!isParallelAgent1) {
      agentStatus = isSuccess ? 'done' : 'error';
      agentTelemetry.status = agentId === 'agent1' ? ag1StatusLabel : (isSuccess ? 'done' : 'error');
      if (isSuccess) {
        agentTelemetry.lastError = null;
      } else if (isAgent1Failed && ag1ErrItems.length > 0) {
        agentTelemetry.lastError = ag1ErrItems.map(i => `${i.sku}: ${i.motivo_erro}`).join('; ');
      }
      if (agentTelemetry.startTime) {
        agentTelemetry.elapsedSeconds = Math.round((Date.now() - agentTelemetry.startTime) / 1000);
      }
    }

    let summaryText = '';
    if (agentId === 'agent1') {
      if (ag1VerifiedItems.length > 0) {
        summaryText = ag1VerifiedItems.map(it => {
          if (it.status === 'ok') {
            const srcTag = formatAgent1SourceTag(it);
            return `${it.sku} · ${it.qtd_fotos} ${it.qtd_fotos === 1 ? 'foto' : 'fotos'}${srcTag ? ` · ${srcTag}` : ''} · ${it.pasta}`;
          }
          return `${it.sku} · falhou: ${it.motivo_erro}`;
        }).join(' | ');
      } else if (ag1StatusLabel === 'concluído') {
        const sc = agentTelemetry.agent1Result?.contagemPorFonte;
        const scStr = sc ? ` | Shopify: ${sc.shopify || 0}, Mercado Livre: ${sc.mercadolivre || 0}` : '';
        summaryText = `Coleta concluída (${agentTelemetry.agent1Result?.comFotos || 0} SKUs com fotos${scStr})`;
      } else if (ag1StatusLabel === 'parcial') {
        const res = agentTelemetry.agent1Result;
        const sc = res?.contagemPorFonte;
        const scStr = sc ? ` (Shopify: ${sc.shopify || 0}, Mercado Livre: ${sc.mercadolivre || 0})` : '';
        summaryText = `Coleta parcial: ${res?.comFotos || 0} com fotos${scStr}, ${res?.erros || 0} falharam.`;
      } else {
        summaryText = `Falhou: nenhum SKU obteve fotos válidas.`;
      }
    } else if (agentId === 'agent6' && agentTelemetry.agent6Result) {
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
    } else if (isAgent2Partial) {
      const res = agentTelemetry.agent2Result;
      summaryText = `Enriquecimento parcial: ${res?.enriquecidos || 0} enriquecidos, ${res?.erros || 0} erro(s).`;
    } else if (isAgent2ZeroPending) {
      summaryText = '0 produtos enriquecidos (nenhum produto pendente com fotos em disco)';
    } else {
      summaryText = `Execução finalizou com erro (código ${code})`;
    }

    if (agentTelemetry.history[agentId]) {
      agentTelemetry.history[agentId].status = agentId === 'agent1'
        ? ag1StatusLabel
        : (isSuccess ? 'done' : 'error');
      agentTelemetry.history[agentId].lastRun = new Date().toISOString();
      agentTelemetry.history[agentId].lastAction = summaryText;
      if (agentId === 'agent1' && ag1OkItems.length > 0) {
        agentTelemetry.history.agent1.count = (agentTelemetry.history.agent1.count || 0) + ag1OkItems.length;
      }
    }

    if (!isParallelAgent1) {
      if (agentId === 'agent1') {
        if (ag1StatusLabel === 'concluído') {
          agentTelemetry.currentStep = 'Concluído com sucesso';
          agentTelemetry.stepDetail = summaryText;
        } else if (ag1StatusLabel === 'parcial') {
          agentTelemetry.currentStep = 'Coleta parcial finalizada';
          agentTelemetry.stepDetail = summaryText;
        } else {
          agentTelemetry.currentStep = 'Falhou (0 fotos baixadas)';
          agentTelemetry.stepDetail = summaryText;
        }
      } else if (code === 0) {
        agentTelemetry.currentStep = 'Concluído com sucesso';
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
    }

    // Salva resposta direta do Peter Parker (agent1) no SQLite com verificação real de disco e sem emoji de abertura
    if (agentId === 'agent1' && !options.fromPipeline && ag1VerifiedItems.length > 0) {
      try {
        const r1 = child.__agent1Result || agentTelemetry.agent1Result || {};
        const lines = ag1VerifiedItems.map(it => {
          if (it.status === 'ok') {
            const srcTag = formatAgent1SourceTag(it);
            const srcSegment = srcTag ? ` · ${srcTag}` : '';
            let line = `${it.sku} · ${it.qtd_fotos} ${it.qtd_fotos === 1 ? 'foto' : 'fotos'}${srcSegment} · ${it.pasta}`;
            if (it.total_esperado && it.qtd_fotos < it.total_esperado && Array.isArray(it.fotos_falharam) && it.fotos_falharam.length > 0) {
              line = `${it.sku} · ${it.qtd_fotos} de ${it.total_esperado} fotos${srcSegment} · ${it.pasta} (falharam: ${it.fotos_falharam.join(', ')})`;
            } else if (it.reusedFromSku) {
              line += ` (reutilizado do modelo ${it.reusedFromSku})`;
            } else if (it.fromCache) {
              line += ` (cache local)`;
            }
            if (it.revisar_manualmente) {
              const reason = String(it.motivo_revisao || '').trim();
              if (reason === 'revisar fotos') {
                line += ' · revisar fotos';
              } else {
                line += ` · revisar manualmente (${reason || 'fundo complexo'})`;
              }
            }
            return line;
          }
          const ag1Diag = explainPipelineFailure('agent1', it.sku, it.motivo_erro || 'não encontrado no Shopify nem no Mercado Livre');
          return `⛔ ${ag1Diag.directSentence}\n💡 **Como resolver:** ${ag1Diag.howToFix}`;
        });

        const srcCounts = r1.contagemPorFonte || {
          shopify: ag1OkItems.filter(i => i.fonte === 'shopify').length,
          mercadolivre: ag1OkItems.filter(i => i.fonte === 'mercadolivre').length,
          cache_local: ag1OkItems.filter(i => i.fonte === 'cache_local').length,
        };
        if (ag1OkItems.length > 0) {
          const cacheSuffix = srcCounts.cache_local > 0 ? ` · Cache local: ${srcCounts.cache_local}` : '';
          lines.push(
            `Contagem por fonte: Shopify: ${srcCounts.shopify || 0} · Mercado Livre: ${srcCounts.mercadolivre || 0}${cacheSuffix}`
          );
        }

        const totalReenquadradas = Number(r1.fotosReenquadradas ?? 0);
        const totalJaNoPadrao = Number(r1.fotosJaNoPadrao ?? 0);
        const manualReviewList = Array.isArray(r1.skusRevisaoManual) ? r1.skusRevisaoManual : [];
        if (totalReenquadradas > 0 || totalJaNoPadrao > 0 || manualReviewList.length > 0) {
          const revStr = manualReviewList.length > 0
            ? manualReviewList.map(m => typeof m === 'string' ? m : `${m.sku}${m.motivo ? ` (${m.motivo})` : ''}`).join(', ')
            : 'nenhum';
          lines.push(
            `Enquadramento 3:4 (900x1200 #FFFFFF): ${totalReenquadradas} foto(s) reenquadrada(s), ${totalJaNoPadrao} já estavam no padrão | Revisão manual: ${revStr}`
          );
        }

        const chatContent = lines.join('\n');
        const failedSkuList = ag1ErrItems.map(i => i.sku);
        const okSkuList = ag1OkItems.map(i => i.sku);
        let buttonsHtml = '<div style="margin-top: 10px; display: flex; gap: 8px; flex-wrap: wrap;">';
        if (failedSkuList.length > 0) {
          const retryPayload = JSON.stringify(failedSkuList).replace(/"/g, '&quot;');
          buttonsHtml += `<button class="btn-action-primary" style="background: #F59E0B; border-color: #D97706; color: #000; font-weight: 700;" onclick="retryFailedAgent1Skus(${retryPayload})">Tentar novamente os que falharam (${failedSkuList.join(', ')})</button>`;
        }
        if (okSkuList.length > 0) {
          const firstOk = ag1OkItems[0];
          const subFolder = firstOk.pasta ? firstOk.pasta.replace(/^downloads\//i, '') : firstOk.sku;
          const safeSub = String(subFolder).replace(/'/g, "\\'");
          const okSkusCsv = okSkuList.join(',');
          buttonsHtml += `<button class="btn-action-secondary" onclick="openDownloadsFolder('${safeSub}')">Abrir pasta (${firstOk.pasta})</button>`;
          buttonsHtml += `<button class="btn-action-primary" onclick="switchAgent('agent2'); setTimeout(() => startAgent2WithSku('${okSkusCsv}'), 350);">Avançar para Agente 2 (Mago)</button>`;
        }
        buttonsHtml += '</div>';

        const msgId = `ag1_done_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        chatRepo.saveMessage({
          id: msgId,
          agentId: 'agent1',
          role: 'agent',
          senderId: 'agent1',
          type: ag1StatusLabel === 'falhou' ? 'error' : 'text',
          content: chatContent,
          metadata: {
            senderId: 'agent1',
            agentStatus: ag1StatusLabel,
            items: ag1VerifiedItems,
            okSkus: okSkuList,
            failedSkus: failedSkuList,
            contagemPorFonte: srcCounts,
            fotosReenquadradas: totalReenquadradas,
            fotosJaNoPadrao: totalJaNoPadrao,
            skusRevisaoManual: manualReviewList,
            extraHtml: buttonsHtml,
            stageState: ag1StatusLabel === 'falhou' ? 'failed' : 'completed'
          },
          status: ag1StatusLabel === 'falhou' ? 'erro' : 'respondida'
        });
      } catch (chatErr) {
        console.warn('Erro ao salvar mensagem do Agente 1 no SQLite:', chatErr.message);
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
        status: agentId === 'agent1'
          ? (ag1StatusLabel === 'falhou' ? 'error' : 'success')
          : (code === 0 ? 'success' : 'error'),
        summary: summaryText,
        durationSeconds: agentTelemetry.elapsedSeconds || 0,
        skus: agentId === 'agent1'
          ? ag1OkItems.map(i => i.sku)
          : (agentId === 'agent5' && Array.isArray(agentTelemetry.agent5ConfirmedAds) && agentTelemetry.agent5ConfirmedAds.length > 0)
            ? agentTelemetry.agent5ConfirmedAds.map(c => c.sku)
            : (agentTelemetry.currentSku ? [agentTelemetry.currentSku] : []),
        files: executionFiles,
        details: [
          ...(agentId === 'agent1' && ag1VerifiedItems.length > 0
            ? ag1VerifiedItems.map(it => it.status === 'ok' ? `${it.sku} · ${it.qtd_fotos} fotos · ${it.pasta}` : `${it.sku} · falhou: ${it.motivo_erro}`)
            : []),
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
          agentStatus: ag1StatusLabel || (code === 0 ? 'concluído' : 'falhou'),
          model: agentTelemetry.currentModel,
          ...(agentId === 'agent1' && ag1VerifiedItems.length > 0 ? { items: ag1VerifiedItems } : {}),
          ...(agentId === 'agent5' && Array.isArray(agentTelemetry.agent5ConfirmedAds) && agentTelemetry.agent5ConfirmedAds.length > 0
            ? { confirmedAds: agentTelemetry.agent5ConfirmedAds }
            : {})
        }
      });

      if (!options.fromPipeline) {
        const regAg = roomOrchestrator.AGENTS_REGISTRY[agentId];
        const agName = regAg ? regAg.name : agentId.toUpperCase();
        const targetSku = agentTelemetry.currentSku || options.sku || 'Lote';
        const rawErr = agentTelemetry.lastError || agentTelemetry.stepDetail || summaryText || `código ${code}`;
        eventBus.emitEvent({
          agentId,
          type: isSuccess ? 'stage_completed' : 'stage_failed',
          priority: isSuccess ? 'NORMAL' : 'URGENT',
          sku: agentTelemetry.currentSku || null,
          title: agName,
          text: isSuccess
            ? `${agName.split('•')[0].trim()}: ${agentId === 'agent1' ? summaryText : 'tarefa finalizada com sucesso'}`
            : explainPipelineFailure(agentId, targetSku, rawErr).plainTextAlert
        });
      }

      // Persiste mensagem de conclusão diretamente no SQLite quando disparado fora da esteira (ex: Código ALL / execução direta)
      if (!options.fromPipeline && agentId === 'agent3') {
        const finishedSku = agentTelemetry.currentSku || options.sku || 'Lote';
        const errDetail = agentTelemetry.lastError || agentTelemetry.stepDetail || `código ${code}`;
        try {
          const extRun = pipelineRunner.getActiveExternalRun('codigo_all');
          if (extRun) {
            pipelineRunner.updateExternalPipelineStage(
              extRun.run_id,
              finishedSku,
              'agent3',
              code === 0 ? 'completed' : 'failed',
              code === 0 ? 'Código ALL publicado no Magis5' : errDetail
            );
            pipelineRunner.finishExternalPipelineRun(
              extRun.run_id,
              code === 0 ? 'completed' : 'failed',
              code === 0 ? '' : errDetail
            );
          }
        } catch {}
        const doneMsg = code === 0
          ? `✅ **Wall-E reportando:** Publicação do anúncio **\`${finishedSku}\`** concluída com sucesso no Magis5! (${agentTelemetry.stepDetail || summaryText})`
          : getAgentFailureMessage('agent3', finishedSku, errDetail);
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

    if (!isParallelAgent1 && currentProcess === child) {
      currentProcess = null;
      currentAgent = null;
    }
  });

  child.on('error', (err) => {
    releaseAgentLock(agentId);
    if (agentId === 'agent1' && agent1Process === child) {
      agent1Process = null;
    }
    if (child.__stoppedByOperator) {
      if (!isParallelAgent1 && currentProcess === child) {
        currentProcess = null;
        currentAgent = null;
      }
      return;
    }
    addLog(`❌ Falha ao iniciar processo: ${err.message}`, 'stderr');
    if (!isParallelAgent1) {
      agentStatus = 'error';
      agentTelemetry.status = 'error';
      agentTelemetry.currentStep = 'Erro de inicialização';
      agentTelemetry.stepDetail = err.message;
      currentProcess = null;
      currentAgent = null;
    }
  });

  if (options.fromPipeline || options.waitForCompletion) {
    return new Promise((resolve, reject) => {
      child.on('close', (rawCode) => {
        const code = child.__effectiveExitCode ?? rawCode;
        if (child.__stoppedByOperator) {
          const cancelErr = new Error('Interrompido pelo operador');
          cancelErr.isOperatorCancelled = true;
          reject(cancelErr);
          return;
        }
        if (code === 0 || (agentId === 'agent1' && code === 3)) {
          const singleSkuKey = options.sku ? String(options.sku).trim().toUpperCase() : null;
          const singleSkuRes =
            singleSkuKey && child.__agent3SkuResults
              ? child.__agent3SkuResults[singleSkuKey] ||
                Object.values(child.__agent3SkuResults).find(r => r && r.alreadyExists) ||
                null
              : null;
          resolve({
            success: true,
            agentId,
            code,
            telemetry: agentTelemetry,
            skuResults: child.__agent3SkuResults || null,
            alreadyExists: Boolean(singleSkuRes?.alreadyExists),
            preflightResult: child.__agent4PreflightResult || null
          });
        } else {
          const errMsg = agentTelemetry.lastError || `Processo do ${agentId} encerrou com código de saída ${code}`;
          const errObj = new Error(errMsg);
          errObj.skuResults = child.__agent3SkuResults || null;
          errObj.preflightResult = child.__agent4PreflightResult || null;
          reject(errObj);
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

  return {
    success: true,
    agentId,
    runningInParallel: isParallelAgent1,
    parallelWith: parallelOwnerAgent,
    cmd: `${cmd} ${cleanArgs.join(' ')}`
  };
}

function getPipelineStats() {
  let totalCsv = 0;
  let statusCounts = {};
  let corCounts = {};

  if (fs.existsSync(CSV_PATH)) {
    try {
      const content = fs.readFileSync(CSV_PATH, 'utf-8');
      const records = parseFlexibleCsv(content);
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
      const records = parseFlexibleCsv(content);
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

// Estado de lock em memória para evitar concorrência no perfil Chromium Shopee via /api/radar-executivo/refresh
let radarRefreshState = { running: false, scope: null, startedAt: null };

// ─────────────────────────────────────────────────────────────────────────────
// Servidor HTTP
// ─────────────────────────────────────────────────────────────────────────────

const server = http.createServer(async (req, res) => {
  const urlPath = (req.url || '/').split('?')[0];
  const parsedUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);

  // Aplica cabeçalhos de segurança obrigatórios e bloqueia CORS externo em todas as respostas
  const origWriteHead = res.writeHead.bind(res);
  res.writeHead = (statusCode, statusMessage, headers) => {
    let hdrs = headers;
    if (typeof statusMessage === 'object' && statusMessage !== null) {
      hdrs = statusMessage;
    }
    const merged = { ...(hdrs || {}) };
    delete merged['Access-Control-Allow-Origin'];
    delete merged['access-control-allow-origin'];
    merged['X-Content-Type-Options'] = 'nosniff';
    merged['Referrer-Policy'] = 'no-referrer';
    merged['X-Frame-Options'] = 'DENY';

    if (typeof statusMessage === 'string') {
      return origWriteHead(statusCode, statusMessage, merged);
    }
    return origWriteHead(statusCode, merged);
  };

  // BARREIRA GLOBAL: Bloqueia qualquer túnel público (Ngrok/Cloudflare), proxy reverso ou Host/Origin externo
  const localCheck = verifyStrictlyLocalRequest(req);
  if (!localCheck.allowed) {
    res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({
      error: 'Acesso externo e links públicos foram desativados. Use exclusivamente o link local neste computador (http://localhost:3000).',
    }));
    return;
  }

  // Tratamento de Preflight OPTIONS local
  if (req.method === 'OPTIONS') {
    res.writeHead(204);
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

  // Limite de tamanho de corpo: 25 MB para uploads de planilhas e fotos do Agente 6, 1 MB para as demais rotas
  if (req.method === 'POST' || req.method === 'PUT' || req.method === 'PATCH') {
    const isLargeUploadRoute =
      urlPath === '/api/upload' ||
      urlPath === '/api/agent1/upload-photos' ||
      urlPath === '/api/agent6/base-model-upload' ||
      urlPath === '/api/agent6/upload-variation';
    const maxBodyBytes = isLargeUploadRoute ? MAX_UPLOAD_BYTES : MAX_JSON_BYTES;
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

  // Rotas de Autenticação Exclusivamente Locais (/login e /api/login-local)
  if (req.method === 'GET' && urlPath === '/login') {
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    res.end(renderLoginHtml());
    return;
  }

  if (req.method === 'POST' && urlPath === '/api/login-local') {
    const check = verifyStrictlyLocalRequest(req);
    if (!check.allowed) {
      return sendJson(403, { error: 'O login local só é permitido para acessos diretos nesta máquina (127.0.0.1).' });
    }
    const sessionId = createPanelSession();
    const cookieAttrs = [
      `panel_session=${encodeURIComponent(sessionId)}`,
      'HttpOnly',
      'SameSite=Strict',
      'Path=/',
      'Max-Age=86400',
    ];
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Set-Cookie': cookieAttrs.join('; '),
    });
    res.end(JSON.stringify({ success: true, message: 'Autenticado localmente com sucesso!' }));
    return;
  }

  if (req.method === 'POST' && urlPath === '/api/login') {
    return sendJson(403, {
      error: 'Outras formas de login externo foram desativadas. Utilize exclusivamente o acesso local nesta máquina.',
    });
  }

  if (req.method === 'POST' && urlPath === '/api/logout') {
    const cookies = parseCookies(req.headers['cookie']);
    if (cookies.panel_session) {
      revokePanelSession(cookies.panel_session);
    }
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
    '/sw.js': path.join(__dirname, 'sw.js'),
  };

  if (req.method === 'GET' && Object.prototype.hasOwnProperty.call(ALLOWED_STATIC_MAP, urlPath)) {
    const staticFile = ALLOWED_STATIC_MAP[urlPath];
    if (isPathContained(__dirname, staticFile, false) && fs.existsSync(staticFile) && fs.statSync(staticFile).isFile()) {
      const ext = path.extname(staticFile).toLowerCase();
      const headers = {
        'Content-Type': ext === '.js' ? 'application/javascript; charset=utf-8' : (MIME_TYPES[ext] || 'application/octet-stream'),
      };
      if (urlPath === '/sw.js') {
        headers['Service-Worker-Allowed'] = '/';
        headers['Cache-Control'] = 'no-cache, no-store, must-revalidate';
      }
      res.writeHead(200, headers);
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
        agent1Running: Boolean(agent1Process),
        elapsedSeconds: elapsed
      },
      stats: getPipelineStats(),
      screenshots: getRecentScreenshots(8),
      sessions: { magis5: inspectMagis5Session() }
    });
  }

  // 1. API: Obter Status e Métricas
  if (req.method === 'GET' && urlPath === '/api/stats') {
    return sendJson(200, {
      stats: getPipelineStats(),
      agentRunning: Boolean(currentProcess),
      agent1Running: Boolean(agent1Process),
      currentAgent,
      agentStatus,
      telemetry: agentTelemetry,
      sessions: { magis5: inspectMagis5Session() }
    });
  }

  // 2. API: Obter Logs
  if (req.method === 'GET' && urlPath === '/api/agents/logs') {
    return sendJson(200, {
      logs: logBuffer,
      running: Boolean(currentProcess),
      agent1Running: Boolean(agent1Process),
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

  // 2.6b API: Stream SSE de Eventos em Tempo Real (Sem throttling em aba oculta)
  if (req.method === 'GET' && urlPath === '/api/events/stream') {
    if (!authenticateRequest(req, res)) return;
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no'
    });

    const initSeq = eventBus.getLatestEventSeq();
    res.write(`event: connected\ndata: ${JSON.stringify({ lastSeq: initSeq, serverTime: new Date().toISOString() })}\n\n`);

    const unsubscribe = eventBus.subscribeEvents((evt) => {
      try {
        const summary = chatRepo.getConversationsSummary();
        const payload = JSON.stringify({
          event: evt,
          lastSeq: evt.seq,
          conversations: summary,
          serverTime: new Date().toISOString()
        });
        res.write(`data: ${payload}\n\n`);
      } catch {}
    });

    const heartbeat = setInterval(() => {
      try {
        res.write(`: heartbeat ${Date.now()}\n\n`);
      } catch {}
    }, 15000);

    req.on('close', () => {
      clearInterval(heartbeat);
      unsubscribe();
    });
    return;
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
    req.on('end', async () => {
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

            // Arquiva lote anterior em backups_lote/ mantendo apenas os 5 backups mais recentes
            if (fs.existsSync(outCsv)) {
              try {
                const backupsDir = path.join(SCRAPER_DIR, 'backups_lote');
                fs.mkdirSync(backupsDir, { recursive: true });
                const bakPath = path.join(backupsDir, `lote_d1fae5_${Date.now()}.csv.bak`);
                fs.copyFileSync(outCsv, bakPath);
                const allBaks = fs
                  .readdirSync(backupsDir)
                  .filter(f => /^lote_d1fae5_.*\.csv\.bak$/i.test(f))
                  .sort()
                  .reverse();
                for (const stale of allBaks.slice(5)) {
                  try { fs.unlinkSync(path.join(backupsDir, stale)); } catch {}
                }
                addLog(`📦 [BACKUP LOTE] Lote anterior arquivado em: backups_lote/${path.basename(bakPath)}`);
              } catch {}
            }

            await runNodeScriptAsync(script, ['--input', targetPath, '--output', outCsv], SCRAPER_DIR);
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
    req.on('end', async () => {
      try {
        const payload = JSON.parse(body || '{}');
        const candidate = payload.path || payload.filePath || payload.filename || payload.query;
        const resolved = resolveActiveSpreadsheet(candidate);
        if (resolved && fs.existsSync(resolved)) {
          activeSpreadsheetPath = resolved;
          saveActiveBatchState(activeSpreadsheetPath);
          agentTelemetry.activeSpreadsheet = activeSpreadsheetPath;

          // Se for uma planilha Excel (.xlsx), extrai de forma assíncrona sem travar o servidor
          if (/\.(xlsx?)$/i.test(activeSpreadsheetPath)) {
            try {
              const lotePath = path.resolve(SCRAPER_DIR, 'lote_d1fae5.csv');
              const script = path.join(SCRAPER_DIR, 'create_lote.mjs');
              await runNodeScriptAsync(script, ['--input', activeSpreadsheetPath, '--output', lotePath], SCRAPER_DIR);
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
          return sendJson(400, { error: 'Campo "agent" é obrigatório (agent0, agent1, agent2, agent3, agent4)' });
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
        if (err?.code === 'MAGIS5_SESSION_EXPIRED') {
          return sendJson(428, { error: err.message, code: 'MAGIS5_SESSION_EXPIRED' });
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

        let extRun = pipelineRunner.getActiveExternalRun('codigo_all');
        if (!extRun) {
          try {
            extRun = pipelineRunner.startExternalPipelineRun(safeParentSku, { modelos: safeModelos, source: 'codigo_all' });
            pipelineRunner.updateExternalPipelineStage(extRun.run_id, safeParentSku, 'agent0', 'completed', 'Códigos Sankhya já em cache');
            pipelineRunner.updateExternalPipelineStage(extRun.run_id, safeParentSku, 'agent1', 'completed', 'Fotos oficiais já disponíveis');
          } catch {}
        } else if (extRun.skus?.[0] && extRun.skus[0] !== safeParentSku) {
          try {
            pipelineRunner.renameExternalPipelineSku(extRun.run_id, extRun.skus[0], safeParentSku);
          } catch {}
        }
        if (extRun) {
          try {
            pipelineRunner.updateExternalPipelineStage(extRun.run_id, safeParentSku, 'agent2', 'running', 'Gerando ficha multi-modelo (Código ALL)...');
          } catch {}
        }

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
        if (extRun) {
          try {
            pipelineRunner.updateExternalPipelineStage(extRun.run_id, product.sku || safeParentSku, 'agent2', 'completed', `${product.total_variacoes} variações salvas`);
            pipelineRunner.updateExternalPipelineStage(extRun.run_id, product.sku || safeParentSku, 'agent4', 'skipped', 'Não aplicável em Código ALL');
            pipelineRunner.updateExternalPipelineStage(extRun.run_id, product.sku || safeParentSku, 'agent3', 'waiting', 'Pronto para publicar no Magis5');
          } catch {}
        }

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
        try {
          const activeExt = pipelineRunner.getActiveExternalRun('codigo_all');
          if (activeExt) {
            pipelineRunner.updateExternalPipelineStage(activeExt.run_id, activeExt.skus?.[0], 'agent2', 'failed', err.message);
            pipelineRunner.finishExternalPipelineRun(activeExt.run_id, 'failed', err.message);
          }
        } catch {}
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
      if (targetAgent === 'group_room' && typeof pipelineRunner.clearRoomPipelineDisplay === 'function') {
        pipelineRunner.clearRoomPipelineDisplay();
      }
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
            if (intent.command === 'aprovar_todos') {
              const batchRes = pipelineRunner.approveAllPendingPublishSkus(false);
              return sendJson(200, { success: true, isCommand: true, command: 'aprovar_todos', ...batchRes });
            }
            if (intent.command === 'retomar_interrompido') {
              const resumeRes = await pipelineRunner.resumeInterruptedRun((ag, opts) => startAgent(ag, { ...opts, fromPipeline: true }));
              return sendJson(200, { success: true, isCommand: true, command: 'retomar_interrompido', ...resumeRes });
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
          const extRun = (() => {
            try {
              return pipelineRunner.startExternalPipelineRun(effectiveParentSku, { modelos: skus, source: 'codigo_all' });
            } catch {
              return null;
            }
          })();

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
                    ✨ Qual será o Título do SKU / Anúncio na Shopee? (título qualificado Shopee — até 100 caracteres):
                  </label>
                  <input
                    type="text"
                    id="all-title-${approvalId}"
                    value="${escapeHtml(prod.titulo_shopee)}"
                    maxlength="100"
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

            if (extRun) {
              try {
                pipelineRunner.updateExternalPipelineStage(
                  extRun.run_id,
                  effectiveParentSku,
                  'agent2',
                  'waiting_user',
                  'Aguardando confirmação de títulos do Código ALL',
                  { approvalMessageId: approvalId }
                );
              } catch {}
            }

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
          if (extRun) {
            try {
              if (missingSankhyaSkus.length === 0) {
                pipelineRunner.updateExternalPipelineStage(extRun.run_id, effectiveParentSku, 'agent0', 'completed', 'Códigos Sankhya já em cache');
              }
              if (missingPhotoSkus.length === 0) {
                pipelineRunner.updateExternalPipelineStage(extRun.run_id, effectiveParentSku, 'agent1', 'completed', 'Fotos oficiais já disponíveis');
              }
            } catch {}
          }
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
                  if (extRun) {
                    try { pipelineRunner.updateExternalPipelineStage(extRun.run_id, effectiveParentSku, 'agent0', 'running', `Buscando códigos Sankhya (${missingSankhyaSkus.join(', ')})...`); } catch {}
                  }
                  try {
                    await startAgent('agent0', { sku: missingSankhyaSkus.join(','), fromPipeline: true });
                    if (extRun) {
                      try { pipelineRunner.updateExternalPipelineStage(extRun.run_id, effectiveParentSku, 'agent0', 'completed', 'Códigos Sankhya coletados'); } catch {}
                    }
                  } catch (e0) {
                    if (e0?.isOperatorCancelled || abortSignal.aborted) throw e0;
                    if (extRun) {
                      try { pipelineRunner.updateExternalPipelineStage(extRun.run_id, effectiveParentSku, 'agent0', 'failed', e0.message); } catch {}
                    }
                  }
                }
                if (abortSignal.aborted) return;
                if (missingPhotoSkus.length > 0) {
                  if (extRun) {
                    try { pipelineRunner.updateExternalPipelineStage(extRun.run_id, effectiveParentSku, 'agent1', 'running', `Coletando fotos (${missingPhotoSkus.join(', ')})...`); } catch {}
                  }
                  try {
                    await startAgent('agent1', { sku: missingPhotoSkus.join(','), fromPipeline: true });
                    if (extRun) {
                      try { pipelineRunner.updateExternalPipelineStage(extRun.run_id, effectiveParentSku, 'agent1', 'completed', 'Fotos oficiais coletadas'); } catch {}
                    }
                  } catch (e1) {
                    if (e1?.isOperatorCancelled || abortSignal.aborted) throw e1;
                    if (extRun) {
                      try { pipelineRunner.updateExternalPipelineStage(extRun.run_id, effectiveParentSku, 'agent1', 'failed', e1.message); } catch {}
                    }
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
                  if (extRun) {
                    try { pipelineRunner.finishExternalPipelineRun(extRun.run_id, 'cancelled', 'Interrompido pelo operador'); } catch {}
                  }
                  chatRepo.updateMessage(prepMsgId, {
                    content: `⏹️ **Preparação do Código ALL (\`${effectiveParentSku}\`) interrompida pelo operador.**`,
                    status: 'respondida',
                    metadata: { senderId: 'agent1', stageState: 'interrupted' }
                  });
                  return;
                }
                if (extRun) {
                  try { pipelineRunner.finishExternalPipelineRun(extRun.run_id, 'failed', bgErr.message); } catch {}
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

  // Controle Liga/Desliga do Leonardo Da Vinci na esteira (Agente 6 desativado e removido do Zapee)
  if (urlPath === '/api/pipeline/toggle-leonardo' && (req.method === 'POST' || req.method === 'GET')) {
    if (!authenticateRequest(req, res)) return;
    if (req.method === 'GET') {
      return sendJson(200, { success: true, enableLeonardo: false, disabled: true });
    }
    return sendJson(410, {
      success: false,
      enableLeonardo: false,
      error: 'Agente 6 (Leonardo) desativado e removido do Zapee.'
    });
  }

  // Torre Visual: painel executivo de projetos, marcos e datas no Zapee
  const TORRE_VISUAL_DATA_PATH = path.join(REPO_ROOT, 'docs', 'sprints', 'torre_visual_data.json');
  const TORRE_PRODIFY_PRODUCT_ID = '13fa2b6c-4965-4473-87c3-b11be13aaa5b';

  const detectLatestTorreReport = (dirAbs, baseRel) => {
    try {
      if (!fs.existsSync(dirAbs)) return null;
      let newest = null;
      for (const entry of fs.readdirSync(dirAbs, { withFileTypes: true })) {
        if (!entry.isFile()) continue;
        const full = path.join(dirAbs, entry.name);
        const st = fs.statSync(full);
        if (!newest || st.mtimeMs > newest.mtimeMs) {
          newest = {
            fileName: entry.name,
            relPath: `${baseRel}/${entry.name}`,
            modifiedAt: new Date(st.mtimeMs).toISOString(),
            mtimeMs: st.mtimeMs,
          };
        }
      }
      if (!newest) return null;
      return { fileName: newest.fileName, relPath: newest.relPath, modifiedAt: newest.modifiedAt };
    } catch {
      return null;
    }
  };

  const readTorreJsonFile = () => {
    try {
      if (!fs.existsSync(TORRE_VISUAL_DATA_PATH)) {
        return { updatedAt: null, sprintAtual: {}, agendaMarcos: [], projetos: [] };
      }
      const raw = fs.readFileSync(TORRE_VISUAL_DATA_PATH, 'utf8').trim();
      if (!raw) return { updatedAt: null, sprintAtual: {}, agendaMarcos: [], projetos: [] };
      const parsed = JSON.parse(raw);
      return {
        updatedAt: parsed.updatedAt || null,
        sprintAtual: parsed.sprintAtual || {},
        agendaMarcos: Array.isArray(parsed.agendaMarcos) ? parsed.agendaMarcos : [],
        projetos: Array.isArray(parsed.projetos) ? parsed.projetos : [],
      };
    } catch {
      return { updatedAt: null, sprintAtual: {}, agendaMarcos: [], projetos: [] };
    }
  };

  const TORRE_VALID_VEREDITOS = new Set(['aprovado', 'escalar', 'manter', 'ajustar', 'alerta']);

  const getTorreMarcoValidationSchema = (marco) => {
    if (Array.isArray(marco?.camposMonitoramento) && marco.camposMonitoramento.length > 0) {
      return marco.camposMonitoramento;
    }
    const id = String(marco?.id || '').toLowerCase();
    const cat = String(marco?.categoria || '').toLowerCase();
    const proj = String(marco?.projeto || '').toLowerCase();

    if (id.includes('cupom') || proj.includes('cupom') || proj.includes('brko')) {
      return [
        { key: 'resgates', label: 'Resgates acumulados', type: 'text', required: true, placeholder: 'Ex: 145 resgates' },
        { key: 'usos_pedidos', label: 'Usos / Pedidos pagos', type: 'text', required: true, placeholder: 'Ex: 24 pedidos (16,5% uso)' },
        { key: 'vendas_roi', label: 'Vendas com cupom & ROI', type: 'text', required: true, placeholder: 'Ex: R$ 4.180,00 (ROAS 17x)' },
        {
          key: 'limite_status',
          label: 'Status / Limite de 10.000 usos',
          type: 'select',
          required: true,
          options: ['Ativo e folgado', 'Atenção no limite', 'Expirando / renovar', 'Pausado / problema'],
        },
      ];
    }

    if (id.includes('1212') || proj.includes('12.12')) {
      return [
        { key: 'aprovados_rejeitados', label: 'Camisas FULL aprovadas / rejeitadas', type: 'text', required: true, placeholder: 'Ex: 280/280 aprovadas · 0 rejeitadas' },
        { key: 'vendas_pedidos', label: 'Pedidos pagos & Receita (R$)', type: 'text', required: true, placeholder: 'Ex: 42 pedidos · R$ 6.890,00' },
        { key: 'rupturas_estoque', label: 'Rupturas / Estoque baixo (< 5 un.)', type: 'text', required: true, placeholder: 'Ex: 3 SKUs abaixo de 5 un.' },
        {
          key: 'roi_taxa_5pct',
          label: 'Leitura frente à taxa extra de 5%',
          type: 'select',
          required: true,
          options: ['Compensando (ROI positivo)', 'Neutro — seguir observando', 'Não compensou — preparar saída', 'Pré-leitura / D+1'],
        },
      ];
    }

    if (id.includes('consulta') || proj.includes('consulta') || proj.includes('2131043134565343290')) {
      return [
        { key: 'status_chamado', label: 'Status do protocolo na Shopee', type: 'text', required: true, placeholder: 'Ex: Concluído / Em andamento (última atualiz. 11/12 10:15)' },
        { key: 'retorno_shopee', label: 'Retorno do suporte / e-mail Shopee', type: 'text', required: true, placeholder: 'Ex: Categoria liberada / Aguardando análise / Cobrado suporte' },
        { key: 'anuncios_liberados', label: 'Anúncios liberados (de 10)', type: 'text', required: true, placeholder: 'Ex: 10/10 sem limitação' },
        {
          key: 'proximo_passo',
          label: 'Decisão / Próximo passo',
          type: 'select',
          required: true,
          options: [
            'Resolvido — violações removidas',
            'Em andamento — aguardando especialista',
            'Prazo 48h vencido — cobrar suporte',
            'Recusado — ajustar categoria/estratégia',
          ],
        },
      ];
    }

    if (cat === 'fotos' || proj.includes('luva')) {
      return [
        { key: 'ctr_comparativo', label: 'CTR das novas capas (Pré → Pós)', type: 'text', required: true, placeholder: 'Ex: Fusion 3,02% → 3,85% | ArmorX 5,79% → 6,20%' },
        { key: 'descoberta_loja', label: 'Impressões / Buscas vs. Loja (Δ p.p.)', type: 'text', required: true, placeholder: 'Ex: Imp. +14% (+6 p.p. vs loja)' },
        { key: 'pedidos_receita', label: 'Visitantes, Carrinho e Pedidos Pagos', type: 'text', required: true, placeholder: 'Ex: 14 pedidos pagos · R$ 2.410,00' },
        { key: 'estoque_zerados', label: 'Conferência de estoque (zerados)', type: 'text', required: true, placeholder: 'Ex: 0/27 zerados' },
      ];
    }

    if (cat === 'seo' || proj.includes('títulos') || proj.includes('titulos')) {
      return [
        { key: 'descoberta_buscas', label: 'Impressões & Cliques de Busca (Δ% vs. Loja)', type: 'text', required: true, placeholder: 'Ex: Buscas +33% (+5,6 p.p. vs loja)' },
        { key: 'ctr_uv', label: 'CTR & Visitantes (Pré → Pós)', type: 'text', required: true, placeholder: 'Ex: CTR 4,62% → 4,49% | UV 1.412 → 1.377' },
        { key: 'conversao_vendas', label: 'Carrinho, Pedidos Pagos & Receita', type: 'text', required: true, placeholder: 'Ex: Carrinho 170 · 14 pedidos · R$ 2.330,58' },
        { key: 'estoque_limpeza', label: 'Estoque conferido / SKUs zerados', type: 'text', required: true, placeholder: 'Ex: 0/38 zerados' },
      ];
    }

    if (cat === 'ab' || proj.includes('teste a/b')) {
      return [
        { key: 'efeito_did', label: 'Efeito DiD (Grupo B vs. A)', type: 'text', required: true, placeholder: 'Ex: +8,4% no carrinho (IC 90% ...)' },
        { key: 'pares_b_vence', label: 'Pares em que B supera A', type: 'text', required: true, placeholder: 'Ex: 15/23 pares (meta ≥ 14/23)' },
        { key: 'guardrail_cancelamento', label: 'Guardrails (Cancelamento ≤ 25% & Vendas)', type: 'text', required: true, placeholder: 'Ex: Cancelamento 11,2% · Vendas OK' },
        {
          key: 'integridade_ab',
          label: 'Integridade dos 46 anúncios travados',
          type: 'select',
          required: true,
          options: ['Íntegro — nenhuma edição indevida', 'Houve ruptura de estoque em par', 'Houve edição/contaminação — registrar', 'Coleta encerrada / destravado'],
        },
      ];
    }

    if (cat === 'vitrine') {
      return [
        { key: 'ctr_vitrine', label: 'CTR da Vitrine (Meta > 3,0%)', type: 'text', required: true, placeholder: 'Ex: 3,13% (meta batida)' },
        { key: 'ticket_medio', label: 'Ticket Médio / Conversão observada', type: 'text', required: true, placeholder: 'Ex: R$ 241,48' },
        {
          key: 'visual_mobile_pc',
          label: 'Conferência ao vivo Mobile + PC',
          type: 'select',
          required: true,
          options: ['OK no Mobile e PC', 'Ajuste necessário no Mobile', 'Ajuste necessário no PC', 'Pendente correção'],
        },
      ];
    }

    if (cat === 'promo') {
      return [
        { key: 'campanhas_ativas', label: 'Campanhas conferidas / renovadas', type: 'text', required: true, placeholder: 'Ex: 10% FULL e 5% Prazo renovadas' },
        { key: 'skus_sem_promo', label: 'SKUs fora da promoção (Meta 0)', type: 'text', required: true, placeholder: 'Ex: 0 SKUs sem desconto' },
        { key: 'margem_impacto', label: 'Margem / Volume observado', type: 'text', required: true, placeholder: 'Ex: Margem preservada · 38 pedidos' },
      ];
    }

    if (cat === 'sprint') {
      return [
        { key: 'pontos_entregues', label: 'Pontos / entregas concluídas', type: 'text', required: true, placeholder: 'Ex: 32/38 pts entregues' },
        { key: 'desvios_bloqueios', label: 'Principais resultados ou bloqueios', type: 'text', required: true, placeholder: 'Ex: 12.12 entregue; pendência em ...' },
        { key: 'proxima_sprint', label: 'Prioridades aprovadas para próxima sprint', type: 'text', required: true, placeholder: 'Ex: Escalar títulos SEO + revisão pós-12.12' },
      ];
    }

    return [
      { key: 'metrica_principal', label: 'Métrica principal conferida', type: 'text', required: true, placeholder: 'Informe o número ou resultado verificado' },
      { key: 'estoque_status', label: 'Status operacional / Estoque', type: 'text', required: true, placeholder: 'Ex: Tudo ativo sem rupturas' },
      { key: 'evidencia_fonte', label: 'Fonte conferida (Shopee / Relatório)', type: 'text', required: true, placeholder: 'Ex: Seller Center + relatório diário' },
    ];
  };

  const validateTorreMarcoSubmission = (marco, input = {}) => {
    const schema = getTorreMarcoValidationSchema(marco);
    const rawValores = input && input.valores && typeof input.valores === 'object' ? input.valores : {};
    const sanitizedValores = {};
    const missingFields = [];

    for (const field of schema) {
      const val = String(rawValores[field.key] ?? '').trim();
      sanitizedValores[field.key] = val;
      if (field.required !== false && !val) {
        missingFields.push({ key: field.key, label: field.label });
      }
    }

    const vereditoRaw = String(input?.veredito ?? '').trim().toLowerCase();
    const veredito = TORRE_VALID_VEREDITOS.has(vereditoRaw) ? vereditoRaw : '';
    if (!veredito) {
      missingFields.push({ key: 'veredito', label: 'Veredito da validação' });
    }

    const observacoes = String(input?.observacoes ?? '').trim();
    if (observacoes.length < 3) {
      missingFields.push({ key: 'observacoes', label: 'Conclusão / Próximo passo (mín. 3 caracteres)' });
    }

    return {
      ok: missingFields.length === 0,
      missingFields,
      sanitizedValores,
      veredito,
      observacoes,
      schema,
    };
  };

  const readCampaign1212MonitorJson = () => {
    try {
      const c12Path = path.join(REPO_ROOT, 'scratch', 'campaign_1212_monitor_latest.json');
      if (!fs.existsSync(c12Path)) return null;
      return JSON.parse(fs.readFileSync(c12Path, 'utf8'));
    } catch {
      return null;
    }
  };

  const readCouponMonitorJson = () => {
    try {
      const cmPath = path.join(REPO_ROOT, 'scratch', 'coupon_monitor_latest.json');
      if (!fs.existsSync(cmPath)) return null;
      return JSON.parse(fs.readFileSync(cmPath, 'utf8'));
    } catch {
      return null;
    }
  };

  const readVitrineMonitorJson = () => {
    try {
      const vmPath = path.join(REPO_ROOT, 'scratch', 'vitrine_monitor_latest.json');
      if (!fs.existsSync(vmPath)) return null;
      return JSON.parse(fs.readFileSync(vmPath, 'utf8'));
    } catch {
      return null;
    }
  };

  let vitrineRefreshRunning = false;

  const buildLiveVitrineSummary = () => {
    try {
      const liveMonitor = readVitrineMonitorJson();
      const round1 = (v) => Number(Number(v || 0).toFixed(1));
      const round2 = (v) => Number(Number(v || 0).toFixed(2));
      const fmtDateBr = (iso) => (/^\d{4}-\d{2}-\d{2}$/.test(String(iso || '')) ? String(iso).split('-').reverse().join('/') : String(iso || '—'));
      const shopDir = path.join(REPO_ROOT, 'scratch', 'shop_decoration');
      if (!fs.existsSync(shopDir)) {
        return liveMonitor ? { atual: null, anterior: null, baseline: null, deltasVsAnterior: null, snapshots: [], dailySeries: [], liveMonitor } : null;
      }

      const labelMap = {
        '2026-11-09': { etapa: 'Baseline (Pré-decoração)', periodo: '02/11 a 08/11', alteracao: 'Marco zero antes da nova vitrine Mobile/PC' },
        '2026-11-23': { etapa: 'Pós-Decoração 1', periodo: '16/11 a 22/11', alteracao: 'Nova decoração + Esquenta Black Friday' },
        '2026-11-30': { etapa: 'Pós-Ajuste 23/11 (BF)', periodo: '23/11 a 29/11', alteracao: 'Coleções 2 colunas + Top Picks Black Friday (23/11)' },
        '2026-12-07': { etapa: 'D+7 Pós-Limpeza 30/11', periodo: '30/11 a 05/12', alteracao: 'Remoção dos 9 bonés do topo + título Campeões + Favoritos' },
      };

      const extractChannel = (bd, source) =>
        (Array.isArray(bd) ? bd : []).find((s) => s && s.source === source) || null;

      const toSnapRow = ({ date, fileName, days, shop, reco, km, probeTotal }) => {
        const meta = labelMap[date] || { etapa: `Snapshot ${fmtDateBr(date)}`, periodo: `7d até ${fmtDateBr(date)}`, alteracao: 'Coleta Business Insights' };
        const shopImp = Number(shop?.product_impressions || 0);
        const shopClicks = Number(shop?.product_clicks || 0);
        const shopSales = Number(shop?.sales || 0);
        const shopOrders = Number(shop?.orders || 0);
        const shopCtr = shopImp > 0 ? (shopClicks / shopImp) * 100 : Number(shop?.ctr || 0) * 100;
        const clicksPerDay = days > 0 ? shopClicks / days : 0;
        const ticketVitrine = shopOrders > 0 ? shopSales / shopOrders : Number(shop?.sales_per_order || 0);
        const ratioPct = Number(shop?.sales_ratio || 0) * 100;

        const recoClicks = Number(reco?.product_clicks || 0);
        const recoImp = Number(reco?.product_impressions || 0);
        const recoOrders = Number(reco?.orders || 0);
        const recoSales = Number(reco?.sales || 0);
        const recoConv = recoClicks > 0 ? (recoOrders / recoClicks) * 100 : Number(reco?.product_clicks_to_orders_rate || 0) * 100;
        const recoCtr = recoImp > 0 ? (recoClicks / recoImp) * 100 : Number(reco?.ctr || 0) * 100;

        const lojaGmv = km?.paid_gmv?.value != null ? Number(km.paid_gmv.value) : (probeTotal ? Number(probeTotal.sales || 0) : null);
        const lojaOrders = km?.paid_orders?.value != null ? Number(km.paid_orders.value) : (probeTotal ? Math.round(Number(probeTotal.orders || 0)) : null);
        const lojaTicket = lojaGmv && lojaOrders ? lojaGmv / lojaOrders : null;

        return {
          date,
          fileName,
          etapa: meta.etapa,
          periodo: meta.periodo,
          alteracao: meta.alteracao,
          days,
          vitrineImp: shopImp,
          vitrineCliques: shopClicks,
          vitrineCliquesDia: round2(clicksPerDay),
          vitrineCtr: round2(shopCtr),
          vitrineGmv: round2(shopSales),
          vitrinePedidos: round2(shopOrders),
          vitrineTicket: round2(ticketVitrine),
          vitrineShareGmv: round2(ratioPct),
          recoCtr: round2(recoCtr),
          recoConv: round2(recoConv),
          recoGmv: round2(recoSales),
          lojaGmv: lojaGmv != null ? round2(lojaGmv) : null,
          lojaOrders: lojaOrders != null ? lojaOrders : null,
          lojaTicket: lojaTicket != null ? round2(lojaTicket) : null,
        };
      };

      const histFiles = fs.readdirSync(shopDir)
        .filter((f) => /^metrics_historical_7d_30d_(\d{4}-\d{2}-\d{2})\.json$/i.test(f))
        .sort();

      const probeFiles = fs.readdirSync(shopDir)
        .filter((f) => /^traffic_sources_(\d{4})_(\d{2})_(\d{2})_probe\.json$/i.test(f))
        .sort();

      const probeByDate = {};
      const dailySeries = [];
      for (const pf of probeFiles) {
        const m = pf.match(/^traffic_sources_(\d{4})_(\d{2})_(\d{2})_probe\.json$/i);
        const pDate = m ? `${m[1]}-${m[2]}-${m[3]}` : '';
        try {
          const probe = JSON.parse(fs.readFileSync(path.join(shopDir, pf), 'utf8'));
          if (pDate) probeByDate[pDate] = { fileName: pf, probe };
          const perDay = probe?.perDay || {};
          for (const [day, rec] of Object.entries(perDay)) {
            const pc = rec?.result?.product_card;
            if (!pc || !Array.isArray(pc.breakdown)) continue;
            const shop = extractChannel(pc.breakdown, 'psd_label_shop');
            const reco = extractChannel(pc.breakdown, 'psd_label_recommendation');
            if (!shop) continue;
            dailySeries.push({
              date: day,
              imp: Number(shop.product_impressions || 0),
              clicks: Number(shop.product_clicks || 0),
              ctr: round2(Number(shop.ctr || 0) * 100),
              sales: round2(shop.sales || 0),
              orders: round2(shop.orders || 0),
              ticket: round2(shop.sales_per_order || 0),
              sharePct: round2(Number(shop.sales_ratio || 0) * 100),
              recoConv: round2(Number(reco?.product_clicks_to_orders_rate || 0) * 100),
              recoSales: round2(reco?.sales || 0),
            });
          }
        } catch {}
      }
      dailySeries.sort((a, b) => a.date.localeCompare(b.date));

      const snapshots = [];
      for (const hf of histFiles) {
        const m = hf.match(/(\d{4}-\d{2}-\d{2})/);
        if (!m) continue;
        const date = m[1];
        try {
          const raw = JSON.parse(fs.readFileSync(path.join(shopDir, hf), 'utf8'));
          const p7 = raw.past7days || raw.results?.past7days || {};
          const km = p7.keyMetrics?.result || null;
          let bd = p7.trafficSources?.result?.product_card?.breakdown || null;
          let days = 7;
          let probeTotal = null;
          let usedFile = hf;

          if ((!Array.isArray(bd) || bd.length === 0) && probeByDate[date]?.probe?.perDay) {
            const perDayEntries = Object.entries(probeByDate[date].probe.perDay).filter(([, rec]) => Array.isArray(rec?.result?.product_card?.breakdown));
            if (perDayEntries.length > 0) {
              days = perDayEntries.length;
              usedFile = `${hf} + ${probeByDate[date].fileName}`;
              const agg = {
                psd_label_shop: { source: 'psd_label_shop', product_impressions: 0, product_clicks: 0, sales: 0, orders: 0 },
                psd_label_recommendation: { source: 'psd_label_recommendation', product_impressions: 0, product_clicks: 0, sales: 0, orders: 0 },
                totalSales: 0,
                totalOrders: 0,
              };
              for (const [, rec] of perDayEntries) {
                const pc = rec.result.product_card;
                agg.totalSales += Number(pc.total?.sales || 0);
                agg.totalOrders += Number(pc.total?.orders || 0);
                const sh = extractChannel(pc.breakdown, 'psd_label_shop');
                const rc = extractChannel(pc.breakdown, 'psd_label_recommendation');
                if (sh) {
                  agg.psd_label_shop.product_impressions += Number(sh.product_impressions || 0);
                  agg.psd_label_shop.product_clicks += Number(sh.product_clicks || 0);
                  agg.psd_label_shop.sales += Number(sh.sales || 0);
                  agg.psd_label_shop.orders += Number(sh.orders || 0);
                }
                if (rc) {
                  agg.psd_label_recommendation.product_impressions += Number(rc.product_impressions || 0);
                  agg.psd_label_recommendation.product_clicks += Number(rc.product_clicks || 0);
                  agg.psd_label_recommendation.sales += Number(rc.sales || 0);
                  agg.psd_label_recommendation.orders += Number(rc.orders || 0);
                }
              }
              agg.psd_label_shop.sales_ratio = agg.totalSales > 0 ? agg.psd_label_shop.sales / agg.totalSales : 0;
              bd = [agg.psd_label_shop, agg.psd_label_recommendation];
              probeTotal = { sales: agg.totalSales, orders: agg.totalOrders };
            }
          }

          const shop = extractChannel(bd, 'psd_label_shop');
          const reco = extractChannel(bd, 'psd_label_recommendation');
          if (!shop && !km) continue;
          snapshots.push(toSnapRow({ date, fileName: usedFile, days, shop, reco, km, probeTotal }));
        } catch {}
      }

      if (snapshots.length === 0 && !liveMonitor) return null;
      const atual = snapshots.length > 0 ? snapshots[snapshots.length - 1] : null;
      const anterior = snapshots.length >= 2 ? snapshots[snapshots.length - 2] : null;
      const baseline = snapshots.length > 0 ? snapshots[0] : null;

      const pctDelta = (cur, prev) => (prev > 0 ? round1(((cur - prev) / prev) * 100) : null);
      const deltasVsAnterior = (atual && anterior) ? {
        ctrPp: round2(atual.vitrineCtr - anterior.vitrineCtr),
        cliquesDiaPct: pctDelta(atual.vitrineCliquesDia, anterior.vitrineCliquesDia),
        shareGmvPp: round2(atual.vitrineShareGmv - anterior.vitrineShareGmv),
        ticketPct: pctDelta(atual.vitrineTicket, anterior.vitrineTicket),
        recoConvPp: round2(atual.recoConv - anterior.recoConv),
      } : null;

      return {
        atual,
        anterior,
        baseline,
        deltasVsAnterior,
        snapshots,
        dailySeries,
        liveMonitor,
      };
    } catch {
      return null;
    }
  };

  const loadTorreVisualPayload = async ({ allowRemote = true } = {}) => {
    const localData = readTorreJsonFile();
    let source = 'local';
    let sprintAtual = { ...(localData.sprintAtual || {}) };

    // Suporte pronto para leitura ao vivo no Prodify/Supabase quando configurado no .env
    const supaUrl = (process.env.PRODIFY_SUPABASE_URL || '').trim().replace(/\/+$/, '');
    const supaKey = (process.env.PRODIFY_SUPABASE_KEY || '').trim();
    if (allowRemote && supaUrl && supaKey) {
      try {
        const ac = new AbortController();
        const timer = setTimeout(() => ac.abort(), 2500);
        const r = await fetch(
          `${supaUrl}/rest/v1/sprints?product_id=eq.${TORRE_PRODIFY_PRODUCT_ID}&status=eq.active&limit=1`,
          {
            headers: { apikey: supaKey, Authorization: `Bearer ${supaKey}` },
            signal: ac.signal,
          }
        );
        clearTimeout(timer);
        if (r.ok) {
          const rows = await r.json();
          if (Array.isArray(rows) && rows.length > 0 && rows[0]?.name) {
            source = 'supabase';
            sprintAtual = {
              ...sprintAtual,
              id: rows[0].id || sprintAtual.id,
              nome: rows[0].name || sprintAtual.nome,
              inicio: rows[0].start_date || sprintAtual.inicio,
              fim: rows[0].end_date || sprintAtual.fim,
              meta: rows[0].goal || sprintAtual.meta,
            };
          }
        }
      } catch {
        // Fallback silencioso para arquivo local mantido pelo PO
      }
    }

    const agendaMarcos = [...localData.agendaMarcos]
      .sort((a, b) => {
        const ka = `${a?.data || '9999-12-31'} ${a?.hora || '23:59'}`;
        const kb = `${b?.data || '9999-12-31'} ${b?.hora || '23:59'}`;
        return ka.localeCompare(kb);
      })
      .map((m) => ({
        ...m,
        camposMonitoramento: getTorreMarcoValidationSchema(m),
        validacao: m?.validacao || null,
      }));
    const projetos = [...localData.projetos];

    const nowDate = new Date();
    const hoje = `${nowDate.getFullYear()}-${String(nowDate.getMonth() + 1).padStart(2, '0')}-${String(nowDate.getDate()).padStart(2, '0')}`;
    const pendentes = agendaMarcos.filter((m) => m && m.status !== 'done');
    const concluidos = agendaMarcos.filter((m) => m && m.status === 'done');
    const pendenciasUsuario = pendentes.filter((m) => Boolean(m.dependeDeMim));

    const projetosResumo = { total: projetos.length, no_prazo: 0, atencao: 0, pausado: 0, concluido: 0 };
    for (const p of projetos) {
      const st = String(p?.status || 'no_prazo').toLowerCase();
      if (st === 'atencao') projetosResumo.atencao++;
      else if (st === 'pausado') projetosResumo.pausado++;
      else if (st === 'concluido') projetosResumo.concluido++;
      else projetosResumo.no_prazo++;
    }

    const abLatestReport = detectLatestTorreReport(path.join(REPO_ROOT, 'scratch', 'ab_fotos34_reports'), 'scratch/ab_fotos34_reports');
    const vitrineLatestFile = detectLatestTorreReport(path.join(REPO_ROOT, 'scratch', 'shop_decoration'), 'scratch/shop_decoration');
    const titleLatestReport = detectLatestTorreReport(path.join(REPO_ROOT, 'scratch', 'title_monitor_reports'), 'scratch/title_monitor_reports');
    const campaign1212LatestReport = detectLatestTorreReport(
      path.join(REPO_ROOT, 'scratch', 'campaign_1212_monitor_reports'),
      'scratch/campaign_1212_monitor_reports'
    );
    const csConsultaLatestReport = detectLatestTorreReport(
      path.join(REPO_ROOT, 'scratch', 'cs_consulta_monitor_reports'),
      'scratch/cs_consulta_monitor_reports'
    );

    let photoMonitor = null;
    try {
      const tmPath = path.join(REPO_ROOT, 'scratch', 'title_monitor_latest.json');
      if (fs.existsSync(tmPath)) {
        const tm = JSON.parse(fs.readFileSync(tmPath, 'utf8'));
        const targetLots = ['Fotos-Luva-Fusion-18', 'Fotos-Luva-ArmorX-9'];
        const lotes = {};
        for (const lotName of targetLots) {
          const lot = tm?.lotes?.[lotName];
          if (!lot) continue;
          const rawItems = Array.isArray(lot.items) ? lot.items : [];
          const activeItems = rawItems.filter((it) => !(it && it.live_stock !== null && it.live_stock !== undefined && it.live_stock !== '' && Number(it.live_stock) === 0));
          const zeroInRaw = rawItems.filter((it) => it && it.live_stock !== null && it.live_stock !== undefined && it.live_stock !== '' && Number(it.live_stock) === 0);
          const excludedZeroCount = Number(lot.excluded_zero_stock_count ?? zeroInRaw.length);
          const excludedZeroIds = Array.isArray(lot.excluded_zero_stock_ids) ? lot.excluded_zero_stock_ids : zeroInRaw.map((it) => it.id);
          const excludedZeroSkus = Array.isArray(lot.excluded_zero_stock_skus)
            ? lot.excluded_zero_stock_skus.map((z) => z?.sku || z)
            : zeroInRaw.map((it) => it.sku);
          lotes[lotName] = {
            changed_date: lot.changed_date,
            items_count: activeItems.length,
            excluded_zero_stock_count: excludedZeroCount,
            excluded_zero_stock_ids: excludedZeroIds,
            days_post_complete: lot.days_post_complete ?? 0,
            group_pre_28d: lot.group_pre_28d || null,
            group_pre_7d: lot.group_pre_7d || null,
            group_pre_comp: lot.group_pre_comp || null,
            group_post: lot.group_post || null,
            store_pre_comp: lot.store_pre_comp || null,
            store_post: lot.store_post || null,
            zero_stock_skus: excludedZeroSkus,
            items: activeItems.map((it) => ({
              id: it.id,
              sku: it.sku,
              live_stock: it.live_stock,
              live_status: it.live_status,
              pre_28d: it.pre_28d,
              pre_7d: it.pre_7d,
              pre_comp: it.pre_comp,
              post: it.post,
              diag: it.diag,
            })),
          };
        }
        if (Object.keys(lotes).length > 0) {
          photoMonitor = {
            generated_at: tm.generated_at || null,
            today_brt: tm.today_brt || null,
            yesterday_brt: tm.yesterday_brt || null,
            cached_days_count: tm.cached_days_count || 0,
            lotes,
          };
        }
      }
    } catch {
      photoMonitor = null;
    }

    const couponMonitor = readCouponMonitorJson();

    const campaign1212Monitor = readCampaign1212MonitorJson();

    let csConsultaMonitor = null;
    try {
      const csPath = path.join(REPO_ROOT, 'scratch', 'cs_consulta_monitor_latest.json');
      if (fs.existsSync(csPath)) {
        csConsultaMonitor = JSON.parse(fs.readFileSync(csPath, 'utf8'));
      }
    } catch {
      csConsultaMonitor = null;
    }

    const vitrineMonitor = buildLiveVitrineSummary();

    return {
      success: true,
      updatedAt: localData.updatedAt || new Date().toISOString(),
      source,
      liveSignals: {
        abLatestReport,
        vitrineLatestFile,
        titleLatestReport,
        campaign1212LatestReport,
        csConsultaLatestReport,
        photoMonitor,
        couponMonitor,
        campaign1212Monitor,
        csConsultaMonitor,
        vitrineMonitor,
      },
      sprintAtual,
      kpisResumo: {
        hoje,
        atrasadosOuHoje: pendentes.filter((m) => m.data && String(m.data) <= hoje).length,
        dependeDeMim: pendenciasUsuario.length,
        totalMarcos: agendaMarcos.length,
        marcosConcluidos: concluidos.length,
        marcosComValidacao: concluidos.filter((m) => m && m.validacao && m.validacao.validadoEm).length,
        marcosComRascunho: pendentes.filter((m) => m && m.validacao && (m.validacao.rascunhoAtualizadoEm || Object.values(m.validacao.valores || {}).some((v) => String(v || '').trim() !== ''))).length,
        proximoMarco: pendentes[0] || null,
        projetosResumo,
      },
      agendaMarcos,
      projetos,
      pendenciasUsuario,
    };
  };

  if (req.method === 'GET' && urlPath === '/api/torre-visual') {
    if (!authenticateRequest(req, res)) return;
    loadTorreVisualPayload({ allowRemote: true })
      .then((payload) => sendJson(200, payload))
      .catch((err) => sendJson(500, { error: err.message }));
    return;
  }

  if (req.method === 'POST' && urlPath === '/api/torre-visual/refresh-coupon-monitor') {
    if (!authenticateRequest(req, res)) return;
    const scriptPath = path.join(REPO_ROOT, 'scratch', 'coupon_monitor.mjs');
    if (!fs.existsSync(scriptPath)) {
      return sendJson(404, { error: 'Script scratch/coupon_monitor.mjs não encontrado.' });
    }
    execFile(process.execPath, [scriptPath], { cwd: REPO_ROOT, timeout: 90000 }, async (err, stdout, stderr) => {
      if (err) {
        return sendJson(500, { error: err.message, stderr: String(stderr || '').slice(0, 400) });
      }
      try {
        const updatedPayload = await loadTorreVisualPayload({ allowRemote: false });
        return sendJson(200, updatedPayload);
      } catch (e) {
        return sendJson(500, { error: e.message });
      }
    });
    return;
  }

  if (req.method === 'POST' && urlPath === '/api/torre-visual/refresh-campaign-1212-monitor') {
    if (!authenticateRequest(req, res)) return;
    const scriptPath = path.join(REPO_ROOT, 'scratch', 'campaign_1212_monitor.mjs');
    if (!fs.existsSync(scriptPath)) {
      return sendJson(404, { error: 'Script scratch/campaign_1212_monitor.mjs não encontrado.' });
    }
    execFile(process.execPath, [scriptPath], { cwd: REPO_ROOT, timeout: 120000 }, async (err, stdout, stderr) => {
      if (err) {
        return sendJson(500, { error: err.message, stderr: String(stderr || '').slice(0, 400) });
      }
      try {
        const updatedPayload = await loadTorreVisualPayload({ allowRemote: false });
        return sendJson(200, updatedPayload);
      } catch (e) {
        return sendJson(500, { error: e.message });
      }
    });
    return;
  }

  if (req.method === 'POST' && urlPath === '/api/torre-visual/refresh-cs-consulta-monitor') {
    if (!authenticateRequest(req, res)) return;
    const scriptPath = path.join(REPO_ROOT, 'scratch', 'cs_consulta_monitor.mjs');
    if (!fs.existsSync(scriptPath)) {
      return sendJson(404, { error: 'Script scratch/cs_consulta_monitor.mjs não encontrado.' });
    }
    execFile(process.execPath, [scriptPath], { cwd: REPO_ROOT, timeout: 90000 }, async (err, stdout, stderr) => {
      if (err) {
        return sendJson(500, { error: err.message, stderr: String(stderr || '').slice(0, 400) });
      }
      try {
        const updatedPayload = await loadTorreVisualPayload({ allowRemote: false });
        return sendJson(200, updatedPayload);
      } catch (e) {
        return sendJson(500, { error: e.message });
      }
    });
    return;
  }

  if (req.method === 'GET' && urlPath === '/api/torre-visual/vitrine-monitor') {
    if (!authenticateRequest(req, res)) return;
    try {
      return sendJson(200, {
        success: true,
        vitrineMonitor: readVitrineMonitorJson(),
        vitrineSummary: buildLiveVitrineSummary(),
      });
    } catch (err) {
      return sendJson(500, { error: err.message });
    }
  }

  if (req.method === 'POST' && urlPath === '/api/torre-visual/refresh-vitrine-monitor') {
    if (!authenticateRequest(req, res)) return;
    if (vitrineRefreshRunning || radarRefreshState.running) {
      return sendJson(409, {
        success: false,
        code: 'REFRESH_IN_PROGRESS',
        error: 'Já existe uma coleta em andamento no perfil browser_profile_shopee.',
      });
    }
    const lockStatus = checkShopeeProfileLockStatus(REPO_ROOT);
    if (lockStatus.busy) {
      const holder = lockStatus.holder || {};
      return sendJson(409, {
        success: false,
        code: 'PERFIL_EM_USO',
        error: `Perfil browser_profile_shopee em uso por ${holder.script || 'outro processo'} (PID ${holder.pid || '?'}).`,
        holder,
      });
    }
    const scriptPath = path.join(REPO_ROOT, 'scratch', 'vitrine_monitor.mjs');
    if (!fs.existsSync(scriptPath)) {
      return sendJson(404, { error: 'Script scratch/vitrine_monitor.mjs não encontrado.' });
    }
    vitrineRefreshRunning = true;
    execFile(process.execPath, [scriptPath], { cwd: REPO_ROOT, timeout: 90000 }, async (err, stdout, stderr) => {
      vitrineRefreshRunning = false;
      const outText = `${String(stdout || '')}\n${String(stderr || '')}`;
      if (err) {
        const code = /CAPTCHA_BLOQUEIO/i.test(outText)
          ? 'CAPTCHA_BLOQUEIO'
          : (/SESSAO_EXPIRADA/i.test(outText)
            ? 'SESSAO_EXPIRADA'
            : (/PERFIL_EM_USO/i.test(outText) ? 'PERFIL_EM_USO' : 'EXEC_ERROR'));
        return sendJson(code === 'PERFIL_EM_USO' ? 409 : 500, {
          success: false,
          code,
          error: err.message,
          stderr: String(stderr || '').slice(0, 400),
        });
      }
      try {
        const updatedPayload = await loadTorreVisualPayload({ allowRemote: false });
        return sendJson(200, updatedPayload);
      } catch (e) {
        return sendJson(500, { error: e.message });
      }
    });
    return;
  }

  const torrePatchMatch = req.method === 'PATCH' ? urlPath.match(/^\/api\/torre-visual\/marcos?\/([^/]+)$/) : null;
  if ((req.method === 'POST' && urlPath === '/api/torre-visual/toggle') || torrePatchMatch) {
    if (!authenticateRequest(req, res)) return;
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', async () => {
      try {
        const payload = body.trim() ? JSON.parse(body) : {};
        const marcoId = String((torrePatchMatch ? decodeURIComponent(torrePatchMatch[1]) : payload.id) || '').trim();
        if (!marcoId) {
          return sendJson(400, { error: 'Informe o id do marco para atualizar.' });
        }

        const current = readTorreJsonFile();
        const idx = current.agendaMarcos.findIndex((m) => String(m?.id || '') === marcoId);
        if (idx === -1) {
          return sendJson(404, { error: `Marco "${marcoId}" não encontrado.` });
        }

        const prevStatus = current.agendaMarcos[idx].status === 'done' ? 'done' : 'pending';
        let nextStatus = prevStatus === 'done' ? 'pending' : 'done';
        if (payload.status === 'done' || payload.status === 'open' || payload.status === 'pending') {
          nextStatus = payload.status === 'done' ? 'done' : 'pending';
        }

        const nowIso = new Date().toISOString();
        if (nextStatus === 'done') {
          const existingVal = current.agendaMarcos[idx].validacao && typeof current.agendaMarcos[idx].validacao === 'object'
            ? current.agendaMarcos[idx].validacao
            : {};
          const inputVal = payload.validacao && typeof payload.validacao === 'object' ? payload.validacao : payload;
          const candidate = {
            valores: inputVal.valores && typeof inputVal.valores === 'object' ? inputVal.valores : (existingVal.valores || {}),
            veredito: inputVal.veredito !== undefined ? inputVal.veredito : (existingVal.veredito || ''),
            observacoes: inputVal.observacoes !== undefined ? inputVal.observacoes : (existingVal.observacoes || ''),
          };
          const check = validateTorreMarcoSubmission(current.agendaMarcos[idx], candidate);
          if (!check.ok) {
            return sendJson(400, {
              success: false,
              requiresValidation: true,
              error: 'Preencha os campos obrigatórios de monitoramento antes de validar este marco.',
              missingFields: check.missingFields,
            });
          }
          current.agendaMarcos[idx] = {
            ...current.agendaMarcos[idx],
            status: 'done',
            validacao: {
              ...existingVal,
              valores: check.sanitizedValores,
              veredito: check.veredito,
              observacoes: check.observacoes,
              validadoEm: nowIso,
            },
          };
        } else {
          current.agendaMarcos[idx] = {
            ...current.agendaMarcos[idx],
            status: 'pending',
          };
        }
        current.updatedAt = nowIso;

        fs.mkdirSync(path.dirname(TORRE_VISUAL_DATA_PATH), { recursive: true });
        fs.writeFileSync(TORRE_VISUAL_DATA_PATH, JSON.stringify(current, null, 2) + '\n', 'utf8');

        const updatedPayload = await loadTorreVisualPayload({ allowRemote: false });
        return sendJson(200, {
          ...updatedPayload,
          marco: current.agendaMarcos[idx],
        });
      } catch (e) {
        return sendJson(400, { error: e.message });
      }
    });
    return;
  }

  // =========================================================================
  // Diário de Decisões & Relatório de Testes (PO + Monitor de Impacto Shopee)
  // =========================================================================
  const DIARIO_DECISOES_JSON_PATH = path.join(REPO_ROOT, 'docs', 'monitoramento', 'diario_decisoes.json');
  const DIARIO_DECISOES_MD_PATH = path.join(REPO_ROOT, 'docs', 'monitoramento', 'diario-otimizacoes.md');
  const DIARIO_VALID_DECISIONS = new Set(['escalar', 'manter', 'ajustar', 'reverter', 'observar']);
  const DIARIO_DECISION_LABELS = {
    escalar: 'Escalar',
    manter: 'Manter',
    ajustar: 'Ajustar',
    reverter: 'Reverter',
    observar: 'Observar',
  };

  const sanitizeDiarioDecision = (val) => {
    const k = String(val || '').trim().toLowerCase();
    return DIARIO_VALID_DECISIONS.has(k) ? k : 'observar';
  };

  const sortDiarioEntries = (entries) => [...entries].sort((a, b) => {
    const cmpDate = String(b?.data || '').localeCompare(String(a?.data || ''));
    if (cmpDate !== 0) return cmpDate;
    return String(b?.createdAt || b?.updatedAt || '').localeCompare(String(a?.createdAt || a?.updatedAt || ''));
  });

  const readDiarioJsonFile = () => {
    try {
      if (!fs.existsSync(DIARIO_DECISOES_JSON_PATH)) {
        return { updatedAt: null, entries: [] };
      }
      const raw = fs.readFileSync(DIARIO_DECISOES_JSON_PATH, 'utf8').trim();
      if (!raw) return { updatedAt: null, entries: [] };
      const parsed = JSON.parse(raw);
      return {
        updatedAt: parsed.updatedAt || null,
        entries: Array.isArray(parsed.entries) ? parsed.entries : [],
      };
    } catch {
      return { updatedAt: null, entries: [] };
    }
  };

  const formatDiarioDateBr = (iso) => {
    if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(String(iso))) return String(iso || '—');
    const [y, m, d] = String(iso).split('-');
    return `${d}/${m}/${y}`;
  };

  const renderDiarioMarkdown = (entriesInput = []) => {
    const entries = sortDiarioEntries(entriesInput);
    const lines = [
      '# Diário de Decisões & Relatório de Testes (Shopee BRK)',
      '',
      '> Registro consolidado do impacto real dos experimentos e otimizações (títulos SEO, fotos com luva, teste A/B 3:4 e vitrine), utilizando os 5 campos definidos pelo Product Owner e efeito líquido contra a loja (`Δ% Lote − Δ% Loja`).',
      '',
      '## Resumo Cronológico',
      '',
      '| Data | Lote / Teste | Marco | Decisão | Resumo de Impacto |',
      '| :--- | :--- | :--- | :--- | :--- |',
    ];

    if (entries.length === 0) {
      lines.push('| — | Nenhuma decisão registrada ainda | — | — | — |');
    } else {
      for (const e of entries) {
        const decLabel = DIARIO_DECISION_LABELS[sanitizeDiarioDecision(e.decisao)] || 'Observar';
        const resumo = String(e.sinalInteresseVenda || e.sinalDescoberta || e.observacoes || '—').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
        lines.push(`| ${formatDiarioDateBr(e.data)} | ${String(e.loteOuProjeto || '').replace(/\|/g, '\\|')} | ${String(e.marco || '—').replace(/\|/g, '\\|')} | **${decLabel}** | ${resumo} |`);
      }
    }

    lines.push('', '---', '', '## Fichas Detalhadas', '');
    for (const e of entries) {
      const decKey = sanitizeDiarioDecision(e.decisao);
      const decUpper = (DIARIO_DECISION_LABELS[decKey] || 'Observar').toUpperCase();
      lines.push(
        `### ${formatDiarioDateBr(e.data)} — ${e.loteOuProjeto || 'Teste'} (${e.marco || 'Livre'}) · Decisão: \`${decUpper}\``,
        `- **1. Data e Marco:** \`${e.data || '—'}\` · \`${e.marco || '—'}\``,
        `- **2. Limpeza de Estoque:** ${e.estoqueLimpeza || '—'}`,
        `- **3. Sinal de Descoberta (vs. Loja):** ${e.sinalDescoberta || '—'}`,
        `- **4. Sinal de Interesse e Venda:** ${e.sinalInteresseVenda || '—'}`,
        `- **5. Fator Externo & Decisão:** ${e.fatorExterno || '—'} · **Decisão: ${decUpper}**`,
        `- **Conclusão / Próximo passo:** ${e.observacoes || '—'}`,
        ''
      );
    }

    return lines.join('\n');
  };

  const writeDiarioFiles = (data) => {
    const clean = {
      updatedAt: data.updatedAt || new Date().toISOString(),
      entries: sortDiarioEntries(Array.isArray(data.entries) ? data.entries : []),
    };
    fs.mkdirSync(path.dirname(DIARIO_DECISOES_JSON_PATH), { recursive: true });
    fs.writeFileSync(DIARIO_DECISOES_JSON_PATH, JSON.stringify(clean, null, 2) + '\n', 'utf8');
    fs.writeFileSync(DIARIO_DECISOES_MD_PATH, renderDiarioMarkdown(clean.entries), 'utf8');
    return clean;
  };

  if (req.method === 'POST' && urlPath === '/api/torre-visual/validate') {
    if (!authenticateRequest(req, res)) return;
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', async () => {
      try {
        const payload = body.trim() ? JSON.parse(body) : {};
        const marcoId = String(payload.id || '').trim();
        if (!marcoId) {
          return sendJson(400, { success: false, error: 'Informe o id do marco para validar.' });
        }

        const current = readTorreJsonFile();
        const idx = current.agendaMarcos.findIndex((m) => String(m?.id || '') === marcoId);
        if (idx === -1) {
          return sendJson(404, { success: false, error: `Marco "${marcoId}" não encontrado.` });
        }

        const action = String(payload.action || 'validate').trim().toLowerCase();
        const nowIso = new Date().toISOString();
        const marco = current.agendaMarcos[idx];
        const prevVal = marco.validacao && typeof marco.validacao === 'object' ? marco.validacao : {};
        let diarioEntryId = prevVal.diarioEntryId || null;

        if (action === 'reopen') {
          current.agendaMarcos[idx] = {
            ...marco,
            status: 'pending',
          };
        } else if (action === 'draft') {
          const schema = getTorreMarcoValidationSchema(marco);
          const rawValores = payload.valores && typeof payload.valores === 'object' ? payload.valores : {};
          const draftValores = {};
          for (const field of schema) {
            draftValores[field.key] = String(rawValores[field.key] ?? '').trim();
          }
          const vereditoRaw = String(payload.veredito ?? '').trim().toLowerCase();
          const draftVeredito = TORRE_VALID_VEREDITOS.has(vereditoRaw) ? vereditoRaw : '';
          const draftObs = String(payload.observacoes ?? '').trim();
          current.agendaMarcos[idx] = {
            ...marco,
            status: 'pending',
            validacao: {
              ...prevVal,
              valores: draftValores,
              veredito: draftVeredito,
              observacoes: draftObs,
              rascunhoAtualizadoEm: nowIso,
              ...(prevVal.validadoEm ? { validadoEm: prevVal.validadoEm } : {}),
              ...(prevVal.diarioEntryId ? { diarioEntryId: prevVal.diarioEntryId } : {}),
            },
          };
        } else {
          const check = validateTorreMarcoSubmission(marco, payload);
          if (!check.ok) {
            return sendJson(400, {
              success: false,
              requiresValidation: true,
              error: 'Preencha todos os campos obrigatórios de monitoramento antes de validar.',
              missingFields: check.missingFields,
            });
          }

          if (payload.espelharDiario === true && !diarioEntryId) {
            const diarioMap = {
              aprovado: 'manter',
              alerta: 'ajustar',
              escalar: 'escalar',
              manter: 'manter',
              ajustar: 'ajustar',
            };
            const diarioDecision = sanitizeDiarioDecision(diarioMap[check.veredito] || 'observar');
            const stockKeys = new Set(['estoque_zerados', 'estoque_limpeza', 'rupturas_estoque', 'estoque_status', 'integridade_ab', 'skus_sem_promo']);
            const stockParts = [];
            const otherParts = [];
            for (const f of check.schema) {
              const v = check.sanitizedValores[f.key];
              if (!v) continue;
              const chunk = `${f.label}: ${v}`;
              if (stockKeys.has(f.key)) stockParts.push(chunk);
              else otherParts.push(chunk);
            }
            const splitIdx = Math.ceil(otherParts.length / 2);
            const sinalDescoberta = otherParts.slice(0, splitIdx).join(' | ') || 'Conferido na Torre Visual';
            const sinalInteresseVenda = otherParts.slice(splitIdx).join(' | ') || check.observacoes;
            const estoqueLimpeza = stockParts.join(' | ') || 'Conferido na Torre Visual';

            const dataIso = nowIso.slice(0, 10);
            const slug = String(marco.projeto || marco.id || 'marco').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 28) || 'marco';
            const diarioCur = readDiarioJsonFile();
            diarioEntryId = `dec-${dataIso}-torre-${slug}-${Date.now().toString(36)}`;
            diarioCur.entries.push({
              id: diarioEntryId,
              data: dataIso,
              marco: marco.titulo || marco.id,
              loteOuProjeto: marco.projeto || marco.titulo || marco.id,
              categoria: String(marco.categoria || 'geral').trim().toLowerCase() || 'geral',
              estoqueLimpeza,
              sinalDescoberta,
              sinalInteresseVenda,
              fatorExterno: `Validado na Torre Visual (${marco.projeto || marco.categoria || 'Geral'})`,
              decisao: diarioDecision,
              observacoes: check.observacoes,
              metricas: {
                fonteRelatorio: 'docs/sprints/torre_visual_data.json',
                vereditoTorre: check.veredito,
                camposTorre: check.sanitizedValores,
              },
              marcoTorreId: marco.id,
              createdAt: nowIso,
              updatedAt: nowIso,
            });
            diarioCur.updatedAt = nowIso;
            writeDiarioFiles(diarioCur);
          }

          current.agendaMarcos[idx] = {
            ...marco,
            status: 'done',
            validacao: {
              ...prevVal,
              valores: check.sanitizedValores,
              veredito: check.veredito,
              observacoes: check.observacoes,
              validadoEm: nowIso,
              ...(diarioEntryId ? { diarioEntryId } : {}),
            },
          };
        }

        current.updatedAt = nowIso;
        fs.mkdirSync(path.dirname(TORRE_VISUAL_DATA_PATH), { recursive: true });
        fs.writeFileSync(TORRE_VISUAL_DATA_PATH, JSON.stringify(current, null, 2) + '\n', 'utf8');

        const updatedPayload = await loadTorreVisualPayload({ allowRemote: false });
        return sendJson(200, {
          ...updatedPayload,
          marco: current.agendaMarcos[idx],
          diarioEntryId,
        });
      } catch (e) {
        return sendJson(400, { success: false, error: e.message });
      }
    });
    return;
  }

  let diarioDailyCacheMemo = { sig: '', days: [] };

  const loadTitleMonitorDailyCache = () => {
    try {
      const cacheDir = path.join(REPO_ROOT, 'scratch', 'title_monitor_cache');
      if (!fs.existsSync(cacheDir)) return [];
      const files = fs.readdirSync(cacheDir)
        .filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f))
        .sort();
      if (files.length === 0) return [];
      const lastStat = fs.statSync(path.join(cacheDir, files[files.length - 1]));
      const sig = `${files.length}:${files[0]}:${files[files.length - 1]}:${lastStat.mtimeMs}`;
      if (diarioDailyCacheMemo.sig === sig && diarioDailyCacheMemo.days.length > 0) {
        return diarioDailyCacheMemo.days;
      }

      const round2 = (v) => Math.round(Number(v || 0) * 100) / 100;
      const days = [];
      for (const fileName of files) {
        try {
          const d = JSON.parse(fs.readFileSync(path.join(cacheDir, fileName), 'utf8'));
          const date = d.date || fileName.slice(0, 10);
          const sSum = d.storeSum || {};
          const sKm = d.storeKm || {};
          const imp = Number(sSum.imp || 0);
          const clicks = Number(sSum.clicks ?? sKm.product_clicks ?? 0);
          days.push({
            date,
            itemsById: d.itemsById || {},
            store: {
              imp,
              clicks,
              ctr: imp > 0 ? round2((clicks / imp) * 100) : 0,
              search_clicks: Number(sSum.search_clicks || 0),
              uv: Number(sKm.shop_uv ?? sSum.uv ?? 0),
              atc_units: Number(sSum.atc_units || 0),
              paid_orders: Number(sKm.paid_orders ?? sSum.paid_orders ?? 0),
              paid_sales: round2(sKm.paid_gmv ?? sSum.paid_sales ?? 0),
            },
          });
        } catch {}
      }
      diarioDailyCacheMemo = { sig, days };
      return days;
    } catch {
      return [];
    }
  };

  const computeDiarioBlockMetrics = (preComp = {}, post = {}, storePre = {}, storePost = {}, pre28d = {}, pre7d = {}) => {
    const round1 = (v) => Number(Number(v || 0).toFixed(1));
    const round2 = (v) => Number(Number(v || 0).toFixed(2));
    const deltaPct = (afterV, beforeV) => {
      const a = Number(afterV || 0);
      const b = Number(beforeV || 0);
      if (b <= 0) return a > 0 ? null : 0;
      return round1(((a - b) / b) * 100);
    };
    const netPp = (lotAfter, lotBefore, stAfter, stBefore) => {
      const la = Number(lotAfter || 0), lb = Number(lotBefore || 0);
      const sa = Number(stAfter || 0), sb = Number(stBefore || 0);
      if (lb <= 0 || sb <= 0) return null;
      return round1((((la - lb) / lb) - ((sa - sb) / sb)) * 100);
    };
    const calcCtr = (clicks, imp) => (Number(imp || 0) > 0 ? round2((Number(clicks || 0) / Number(imp || 0)) * 100) : null);
    const perDay = (wObj = {}) => {
      const d = Math.max(0, Number(wObj.days || 0));
      const imp = Number(wObj.imp || 0);
      const clicks = Number(wObj.clicks || 0);
      if (d <= 0) {
        return { days: 0, imp: 0, clicks: 0, ctr: null, search_clicks: 0, uv: 0, atc_units: 0, paid_orders: 0, paid_sales: 0 };
      }
      return {
        days: d,
        imp: round1(imp / d),
        clicks: round1(clicks / d),
        ctr: calcCtr(clicks, imp),
        search_clicks: round1(Number(wObj.search_clicks || 0) / d),
        uv: round1(Number(wObj.uv || 0) / d),
        atc_units: round1(Number(wObj.atc_units || 0) / d),
        paid_orders: round2(Number(wObj.paid_orders || 0) / d),
        paid_sales: round2(Number(wObj.paid_sales || 0) / d),
      };
    };

    const ctrPre = calcCtr(preComp.clicks, preComp.imp);
    const ctrPos = calcCtr(post.clicks, post.imp);
    const stSalesPre = Number(storePre.paid_gmv ?? storePre.paid_sales ?? 0);
    const stSalesPos = Number(storePost.paid_gmv ?? storePost.paid_sales ?? 0);

    return {
      pre_28d: pre28d,
      pre_7d: pre7d,
      pre_comp: preComp,
      post,
      perDay: {
        pre_28d: perDay(pre28d),
        pre_7d: perDay(pre7d),
        pre_comp: perDay(preComp),
        post: perDay(post),
      },
      impDeltaPct: deltaPct(post.imp, preComp.imp),
      impLiquidoPp: netPp(post.imp, preComp.imp, storePost.imp, storePre.imp),
      buscasDeltaPct: deltaPct(post.search_clicks, preComp.search_clicks),
      buscasLiquidoPp: netPp(post.search_clicks, preComp.search_clicks, storePost.search_clicks, storePre.search_clicks),
      uvDeltaPct: deltaPct(post.uv, preComp.uv),
      uvLiquidoPp: netPp(post.uv, preComp.uv, storePost.shop_uv, storePre.shop_uv),
      atcDeltaPct: deltaPct(post.atc_units, preComp.atc_units),
      atcLiquidoPp: netPp(post.atc_units, preComp.atc_units, storePost.atc_units, storePre.atc_units),
      ordersDeltaPct: deltaPct(post.paid_orders, preComp.paid_orders),
      ordersLiquidoPp: netPp(post.paid_orders, preComp.paid_orders, storePost.paid_orders, storePre.paid_orders),
      salesDeltaPct: deltaPct(post.paid_sales, preComp.paid_sales),
      salesLiquidoPp: netPp(post.paid_sales, preComp.paid_sales, stSalesPos, stSalesPre),
      storeImpDeltaPct: deltaPct(storePost.imp, storePre.imp),
      storeBuscasDeltaPct: deltaPct(storePost.search_clicks, storePre.search_clicks),
      storeUvDeltaPct: deltaPct(storePost.shop_uv, storePre.shop_uv),
      storeAtcDeltaPct: deltaPct(storePost.atc_units, storePre.atc_units),
      storeOrdersDeltaPct: deltaPct(storePost.paid_orders, storePre.paid_orders),
      storeSalesDeltaPct: deltaPct(stSalesPos, stSalesPre),
      ctrPre,
      ctrPos,
      ctrDiffPp: ctrPre !== null && ctrPos !== null ? round2(ctrPos - ctrPre) : null,
    };
  };

  const sumMonitorItemsWindow = (itemsList, key) => {
    const acc = {
      days: 0, imp: 0, clicks: 0, search_clicks: 0, uv: 0, pv: 0,
      atc_units: 0, placed_orders: 0, placed_units: 0, placed_sales: 0,
      paid_orders: 0, paid_units: 0, paid_sales: 0,
    };
    for (const it of itemsList) {
      const m = it?.[key];
      if (!m) continue;
      if (Number(m.days || 0) > acc.days) acc.days = Number(m.days || 0);
      acc.imp += Number(m.imp || 0);
      acc.clicks += Number(m.clicks || 0);
      acc.search_clicks += Number(m.search_clicks || 0);
      acc.uv += Number(m.uv || 0);
      acc.pv += Number(m.pv || 0);
      acc.atc_units += Number(m.atc_units || 0);
      acc.placed_orders += Number(m.placed_orders || 0);
      acc.placed_units += Number(m.placed_units || 0);
      acc.placed_sales += Number(m.placed_sales || 0);
      acc.paid_orders += Number(m.paid_orders || 0);
      acc.paid_units += Number(m.paid_units || 0);
      acc.paid_sales += Number(m.paid_sales || 0);
    }
    acc.placed_sales = Number(acc.placed_sales.toFixed(2));
    acc.paid_sales = Number(acc.paid_sales.toFixed(2));
    return acc;
  };

  const sumIdsInMonitorDay = (itemsById = {}, idList = []) => {
    let imp = 0, clicks = 0, search_clicks = 0, uv = 0, atc_units = 0, paid_orders = 0, paid_sales = 0;
    for (const id of idList) {
      const m = itemsById[id];
      if (!m) continue;
      imp += Number(m.imp || 0);
      clicks += Number(m.clicks || 0);
      search_clicks += Number(m.search_clicks || 0);
      uv += Number(m.uv || 0);
      atc_units += Number(m.atc_units || 0);
      paid_orders += Number(m.paid_orders || 0);
      paid_sales += Number(m.paid_sales || 0);
    }
    paid_sales = Math.round(paid_sales * 100) / 100;
    return {
      imp,
      clicks,
      ctr: imp > 0 ? Math.round((clicks / imp) * 10000) / 100 : 0,
      search_clicks,
      uv,
      atc_units,
      paid_orders,
      paid_sales,
    };
  };

  const buildWeeklyMonitorBuckets = (dailySeries = []) => {
    const round1 = (v) => Number(Number(v || 0).toFixed(1));
    const round2 = (v) => Number(Number(v || 0).toFixed(2));
    const aggregateSlice = (slice, prop) => {
      const n = slice.length;
      const tot = { imp: 0, clicks: 0, search_clicks: 0, uv: 0, atc_units: 0, paid_orders: 0, paid_sales: 0 };
      for (const row of slice) {
        const g = row[prop] || {};
        tot.imp += Number(g.imp || 0);
        tot.clicks += Number(g.clicks || 0);
        tot.search_clicks += Number(g.search_clicks || 0);
        tot.uv += Number(g.uv || 0);
        tot.atc_units += Number(g.atc_units || 0);
        tot.paid_orders += Number(g.paid_orders || 0);
        tot.paid_sales += Number(g.paid_sales || 0);
      }
      tot.paid_sales = round2(tot.paid_sales);
      tot.ctr = tot.imp > 0 ? round2((tot.clicks / tot.imp) * 100) : 0;
      const avg = n > 0 ? {
        imp: round1(tot.imp / n),
        clicks: round1(tot.clicks / n),
        ctr: tot.ctr,
        search_clicks: round1(tot.search_clicks / n),
        uv: round1(tot.uv / n),
        atc_units: round1(tot.atc_units / n),
        paid_orders: round2(tot.paid_orders / n),
        paid_sales: round2(tot.paid_sales / n),
      } : { imp: 0, clicks: 0, ctr: 0, search_clicks: 0, uv: 0, atc_units: 0, paid_orders: 0, paid_sales: 0 };
      return { total: tot, perDay: avg };
    };

    const makeBucket = (label, phase, slice) => {
      const a = aggregateSlice(slice, 'all');
      const c = aggregateSlice(slice, 'clean');
      const s = aggregateSlice(slice, 'store');
      return {
        label,
        phase,
        startDate: slice[0]?.date || null,
        endDate: slice[slice.length - 1]?.date || null,
        days: slice.length,
        allTotal: a.total,
        allPerDay: a.perDay,
        cleanTotal: c.total,
        cleanPerDay: c.perDay,
        storePerDay: s.perDay,
      };
    };

    const preDays = dailySeries.filter((d) => d.phase === 'pre');
    const changeDays = dailySeries.filter((d) => d.phase === 'change');
    const postDays = dailySeries.filter((d) => d.phase === 'post');

    const preChunks = [];
    for (let end = preDays.length, wNum = 1; end > 0; end -= 7, wNum++) {
      const start = Math.max(0, end - 7);
      const slice = preDays.slice(start, end);
      const lbl = wNum === 1 ? 'Sem -1 (Pré)' : `Sem -${wNum}`;
      preChunks.unshift(makeBucket(lbl, 'pre', slice));
    }

    const changeChunks = changeDays.length > 0 ? [makeBucket('Troca (D0)', 'change', changeDays)] : [];

    const postChunks = [];
    for (let start = 0, wNum = 1; start < postDays.length; start += 7, wNum++) {
      const slice = postDays.slice(start, Math.min(postDays.length, start + 7));
      const endOffset = start + slice.length;
      const lbl = wNum === 1 ? `Pós Sem 1 (D+${endOffset})` : `Pós Sem ${wNum}`;
      postChunks.push(makeBucket(lbl, 'post', slice));
    }

    return [...preChunks, ...changeChunks, ...postChunks];
  };

  const buildTitleChangesSummary = (items, registryById, registryBySkuLot, lotName) => {
    const stopwords = new Set([
      'para', 'com', 'sem', 'dos', 'das', 'que', 'por', 'uma', 'uns', 'umas',
      'camisa', 'camiseta', 'brk', 'solar', 'protecao', 'proteção', 'uv50',
      'uv50+', 'masculina', 'masculino', 'feminina', 'feminino', 'infantil', 'unissex',
    ]);
    const normWord = (w) => String(w || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9+]/g, '');

    const changes = [];
    let dupRemoved = 0;
    let uvStandardized = 0;
    let babyLookAdded = 0;
    let genderAdded = 0;
    let brandUpper = 0;
    let typoFixed = 0;
    const addedFreq = new Map();

    const typoRe = /\b(infatil|prota[çc][ãa]o|basica|masculia|femina|prot[eé]cao)\b/i;

    for (const it of (Array.isArray(items) ? items : [])) {
      const idKey = String(it?.id || '');
      const skuLotKey = `${String(it?.sku || '').toUpperCase()}__${String(lotName || '').toLowerCase()}`;
      const reg = registryById.get(idKey) || registryBySkuLot.get(skuLotKey) || null;
      const oldTitle = String(it?.old_title || reg?.old_title || '').trim();
      const newTitle = String(it?.new_title || reg?.new_title || '').trim();
      if (!oldTitle || !newTitle || oldTitle === newTitle) continue;

      changes.push({
        id: it.id,
        sku: it.sku,
        old_title: oldTitle,
        new_title: newTitle,
        old_len: oldTitle.length,
        new_len: newTitle.length,
      });

      if (/camisa\s+camiseta/i.test(oldTitle) && !/camisa\s+camiseta/i.test(newTitle)) dupRemoved++;
      if (/prote[çc][ãa]o\s+solar\s+uv50\+/i.test(newTitle) && !/prote[çc][ãa]o\s+solar\s+uv50\+/i.test(oldTitle)) uvStandardized++;
      if (/baby\s+look/i.test(newTitle) && !/baby\s+look/i.test(oldTitle)) babyLookAdded++;
      if (/\b(masculina|feminina|infantil|unissex)\b/i.test(newTitle) && !/\b(masculina|feminina|infantil|unissex)\b/i.test(oldTitle)) genderAdded++;
      if (/\b(Brk|brk)\b/.test(oldTitle) && /\bBRK\b/.test(newTitle)) brandUpper++;
      if (
        (typoRe.test(oldTitle) && !typoRe.test(newTitle)) ||
        (/\bbasica\b/i.test(oldTitle) && /\bb[áa]sica\b/i.test(newTitle)) ||
        (/\binfatil\b/i.test(oldTitle) && /\binfantil\b/i.test(newTitle)) ||
        (/\bprota[çc][ãa]o\b/i.test(oldTitle) && /\bprote[çc][ãa]o\b/i.test(newTitle))
      ) {
        typoFixed++;
      }

      const oldSet = new Set(oldTitle.split(/\s+/).map(normWord).filter(Boolean));
      const seenNew = new Set();
      for (const rawTok of newTitle.split(/\s+/)) {
        const cleanTok = rawTok.replace(/^[^A-Za-zÀ-ÖØ-öø-ÿ0-9]+|[^A-Za-zÀ-ÖØ-öø-ÿ0-9+]+$/g, '');
        const key = normWord(cleanTok);
        if (!key || key.length < 4 || stopwords.has(key) || oldSet.has(key) || seenNew.has(key)) continue;
        seenNew.add(key);
        const cur = addedFreq.get(key) || { word: cleanTok, count: 0 };
        cur.count++;
        addedFreq.set(key, cur);
      }
    }

    if (changes.length === 0) return null;

    const avgOldLen = Math.round(changes.reduce((s, c) => s + c.old_len, 0) / changes.length);
    const avgNewLen = Math.round(changes.reduce((s, c) => s + c.new_len, 0) / changes.length);

    const highlights = [];
    if (dupRemoved > 0) highlights.push(`Removeu duplicidade "Camisa Camiseta" (${dupRemoved})`);
    if (uvStandardized > 0) highlights.push(`Padronizou "Proteção Solar UV50+" (${uvStandardized})`);
    if (babyLookAdded > 0) highlights.push(`Incluiu "Baby Look" (${babyLookAdded})`);
    if (genderAdded > 0) highlights.push(`Especificou gênero/público (${genderAdded})`);
    if (brandUpper > 0) highlights.push(`Padronizou marca "BRK" em caixa alta (${brandUpper})`);
    if (typoFixed > 0) highlights.push(`Corrigiu ortografia/acentuação (${typoFixed})`);
    if (highlights.length < 5 && (avgNewLen - avgOldLen) >= 8) {
      highlights.push(`Enriqueceu atributos/uso (média +${avgNewLen - avgOldLen} carac.)`);
    } else if (highlights.length === 0) {
      highlights.push(`Reescreveu títulos para busca e leitura (${changes.length})`);
    }

    const addedKeywords = Array.from(addedFreq.values())
      .sort((a, b) => b.count - a.count || a.word.localeCompare(b.word))
      .slice(0, 6)
      .map((x) => x.word);

    return {
      changedCount: changes.length,
      avgOldLen,
      avgNewLen,
      highlights: highlights.slice(0, 5),
      addedKeywords,
      changes,
    };
  };

  const buildLiveTitleMonitorSummary = () => {
    try {
      const tmPath = path.join(REPO_ROOT, 'scratch', 'title_monitor_latest.json');
      if (!fs.existsSync(tmPath)) return null;
      const tm = JSON.parse(fs.readFileSync(tmPath, 'utf8'));
      const rawAlerts = Array.isArray(tm.critical_alerts) ? tm.critical_alerts : [];
      const dailyCache = loadTitleMonitorDailyCache();

      const registryById = new Map();
      const registryBySkuLot = new Map();
      try {
        const regPath = path.join(REPO_ROOT, 'scratch', 'title_monitor_registry.json');
        if (fs.existsSync(regPath)) {
          const regJson = JSON.parse(fs.readFileSync(regPath, 'utf8'));
          for (const entry of (Array.isArray(regJson?.items) ? regJson.items : [])) {
            if (entry?.id) registryById.set(String(entry.id), entry);
            if (entry?.sku && entry?.lote) {
              registryBySkuLot.set(`${String(entry.sku).toUpperCase()}__${String(entry.lote).toLowerCase()}`, entry);
            }
          }
        }
      } catch {}

      const lotesOut = {};
      let totalAnuncios = 0;
      let totalZeroStock = 0;

      for (const [lotName, lot] of Object.entries(tm.lotes || {})) {
        const items = Array.isArray(lot.items) ? lot.items : [];
        const isExplicitZeroStock = (it) =>
          it && it.live_stock !== null && it.live_stock !== undefined && it.live_stock !== '' && Number(it.live_stock) === 0;
        const zeroStockItems = items.filter((it) => isExplicitZeroStock(it));
        const activeItems = items.filter((it) => !isExplicitZeroStock(it));
        const unknownStockCount = activeItems.filter((it) => it && (it.live_stock === null || it.live_stock === undefined || it.live_stock === '')).length;
        const excludedZeroCount = Number(lot.excluded_zero_stock_count ?? zeroStockItems.length);
        const excludedZeroIds = Array.isArray(lot.excluded_zero_stock_ids)
          ? lot.excluded_zero_stock_ids
          : zeroStockItems.map((it) => String(it.id || ''));
        const excludedZeroSkus = Array.isArray(lot.excluded_zero_stock_skus)
          ? lot.excluded_zero_stock_skus
          : zeroStockItems.map((it) => ({ id: it.id, sku: it.sku }));
        totalAnuncios += activeItems.length;
        totalZeroStock += excludedZeroCount;

        const activeIds = activeItems.map((it) => String(it.id || ''));
        const changedDate = lot.changed_date || '';
        const dailySeries = dailyCache.map((dayRec) => {
          const phase = !changedDate
            ? 'pre'
            : (dayRec.date < changedDate ? 'pre' : (dayRec.date === changedDate ? 'change' : 'post'));
          const activeSum = sumIdsInMonitorDay(dayRec.itemsById, activeIds);
          return {
            date: dayRec.date,
            phase,
            all: activeSum,
            clean: activeSum,
            store: dayRec.store,
          };
        });
        const weeklyBuckets = buildWeeklyMonitorBuckets(dailySeries);

        const activeItemIds = new Set(activeIds);
        const activeItemSkus = new Set(activeItems.map((it) => String(it.sku || '')));
        const lotAlerts = rawAlerts.filter((al) => activeItemIds.has(String(al.id || '')) || activeItemSkus.has(String(al.sku || '')));

        const cleanMetrics = computeDiarioBlockMetrics(
          sumMonitorItemsWindow(activeItems, 'pre_comp'),
          sumMonitorItemsWindow(activeItems, 'post'),
          lot.store_pre_comp || {},
          lot.store_post || {},
          sumMonitorItemsWindow(activeItems, 'pre_28d'),
          sumMonitorItemsWindow(activeItems, 'pre_7d')
        );
        const allMetrics = zeroStockItems.length > 0
          ? cleanMetrics
          : computeDiarioBlockMetrics(
              lot.group_pre_comp || {},
              lot.group_post || {},
              lot.store_pre_comp || {},
              lot.store_post || {},
              lot.group_pre_28d || {},
              lot.group_pre_7d || {}
            );

        const classifyTipoTeste = (name) => {
          if (/video|vídeo/i.test(String(name || ''))) return 'video';
          if (/^(Fotos|Capas)-/i.test(String(name || ''))) return 'foto';
          return 'titulo';
        };
        const tipoTeste = classifyTipoTeste(lotName);
        const tipoTesteBadge = tipoTeste === 'video'
          ? (/postitulo|pos-titulo|pós-título/i.test(lotName) ? '🎬+📝 Vídeo Pós-Título' : '🎬 Vídeo (Puro)')
          : (tipoTeste === 'foto' ? '🖼️ Capa' : '📝 Título');

        const isFacas = /faca|cutelo|chaira/i.test(String(lotName || ''));
        const cenarioFacas = !isFacas
          ? null
          : (tipoTeste === 'titulo'
            ? 'titulo'
            : (/postitulo|pos-titulo|pós-título/i.test(lotName) ? 'video_postitulo' : 'video_puro'));

        const titleChangesSummary = buildTitleChangesSummary(activeItems, registryById, registryBySkuLot, lotName);

        lotesOut[lotName] = {
          lotName,
          categoria: /^(Fotos|Capas)-/i.test(lotName) ? 'fotos' : 'seo',
          tipo_teste: tipoTeste,
          tipo_teste_badge: tipoTesteBadge,
          is_facas: isFacas,
          linha: isFacas ? 'facas' : 'camisas',
          cenario_facas: cenarioFacas,
          changed_date: lot.changed_date || null,
          items_count: activeItems.length,
          active_stock_count: activeItems.length,
          zero_stock_count: excludedZeroCount,
          excluded_zero_stock_count: excludedZeroCount,
          excluded_zero_stock_ids: excludedZeroIds,
          unknown_stock_count: unknownStockCount,
          zero_stock_skus: excludedZeroSkus,
          days_post_complete: Number(lot.days_post_complete || 0),
          store_pre_comp: lot.store_pre_comp || null,
          store_post: lot.store_post || null,
          allMetrics,
          cleanMetrics,
          dailySeries,
          weeklyBuckets,
          criticalAlerts: lotAlerts,
          titleChangesSummary,
          items: activeItems.map((it) => {
            const reg = registryById.get(String(it.id || ''))
              || registryBySkuLot.get(`${String(it.sku || '').toUpperCase()}__${String(lotName || '').toLowerCase()}`)
              || null;
            return {
              id: it.id,
              sku: it.sku,
              old_title: it.old_title || reg?.old_title || null,
              new_title: it.new_title || reg?.new_title || null,
              live_stock: it.live_stock,
              live_status: it.live_status,
              pre_28d: it.pre_28d || null,
              pre_7d: it.pre_7d || null,
              pre_comp: it.pre_comp || null,
              post: it.post || null,
              diag: it.diag || null,
            };
          }),
        };
      }

      const activeIdSetAll = new Set(Object.values(lotesOut).flatMap((l) => (l.items || []).map((it) => String(it.id || ''))));
      const activeAlerts = rawAlerts.filter((al) => activeIdSetAll.has(String(al.id || '')));

      return {
        generated_at: tm.generated_at || null,
        today_brt: tm.today_brt || null,
        yesterday_brt: tm.yesterday_brt || null,
        cached_days_count: tm.cached_days_count || 0,
        milestones_reached: Array.isArray(tm.milestones_reached) ? tm.milestones_reached : [],
        critical_alerts: activeAlerts,
        lotesCount: Object.keys(lotesOut).length,
        totalAnuncios,
        totalZeroStock,
        lotes: lotesOut,
      };
    } catch {
      return null;
    }
  };

  const buildLiveAbFotos34Summary = () => {
    try {
      const abDir = path.join(REPO_ROOT, 'scratch', 'ab_fotos34_reports');
      if (!fs.existsSync(abDir)) return null;
      let newest = null;
      for (const entry of fs.readdirSync(abDir, { withFileTypes: true })) {
        if (!entry.isFile() || !/^relatorio_.*\.md$/i.test(entry.name)) continue;
        const full = path.join(abDir, entry.name);
        const st = fs.statSync(full);
        if (!newest || st.mtimeMs > newest.mtimeMs) {
          newest = { fileName: entry.name, full, relPath: `scratch/ab_fotos34_reports/${entry.name}`, modifiedAt: new Date(st.mtimeMs).toISOString(), mtimeMs: st.mtimeMs };
        }
      }
      if (!newest) return null;

      const rawMarkdown = fs.readFileSync(newest.full, 'utf8');
      const parseRow = (prefix) => {
        const m = rawMarkdown.match(new RegExp(`\\|\\s*${prefix}[^|]*\\|\\s*(\\d+)\\s*\\|\\s*(\\d+)\\s*\\|\\s*([\\d.,]+%)\\s*\\|\\s*(\\d+)\\s*\\|\\s*([\\d.,]+%)\\s*\\|\\s*([\\d.,]+%)\\s*\\|\\s*([\\d.,]+%)\\s*\\|`));
        if (!m) return null;
        return {
          visitantes: Number(m[1]),
          carrinho: Number(m[2]),
          taxaCarrinho: m[3],
          pedidos: Number(m[4]),
          conversao: m[5],
          cancelamento: m[6],
          ctr: m[7],
        };
      };

      const mSem = rawMarkdown.match(/semanas completas:\s*\**(\d+)\s+de\s+(\d+)\**/i);
      const mStart = rawMarkdown.match(/Início do teste:\s*([\d/]+)/i);
      const mTitle = rawMarkdown.match(/^#\s*(.+)$/m);
      const mDid = rawMarkdown.match(/diferença-em-diferenças\*\*[^:]*:\s*\*\*([+-]?[\d.,]+%)\*\*\s*\|\s*IC 90%[^:]*:\s*\*\*([^*\n]+)\*\*([^\n]*)/i);
      const mPares = rawMarkdown.match(/Pares em que B supera A:\s*\*\*(\d+\/\d+)\*\*\s*\(([^)]+)\)/i);
      const mShare = rawMarkdown.match(/Participação de B nos visitantes:\s*([^\n]+)/i);
      const mGuard = rawMarkdown.match(/Guardrail pedidos:\s*([^\n]+)/i);
      const mBase = rawMarkdown.match(/\*\*Base antes do teste[^:]*:\*\*\s*([^\n]+)/i);
      const mVeredito = rawMarkdown.match(/##\s*4\.\s*Veredito\s*\r?\n([^\r\n]+)/i);

      const mdSummary = {
        fileName: newest.fileName,
        relPath: newest.relPath,
        modifiedAt: newest.modifiedAt,
        titulo: mTitle ? mTitle[1].trim() : 'Teste A/B Fotos 3:4',
        inicioTeste: mStart ? mStart[1] : null,
        semanasCompletas: mSem ? Number(mSem[1]) : null,
        semanasTotal: mSem ? Number(mSem[2]) : null,
        grupoA: parseRow('A \\(sem 3:4\\)'),
        grupoB: parseRow('B \\(com 3:4\\)'),
        basePre: mBase ? mBase[1].trim() : null,
        didEfeito: mDid ? mDid[1].trim() : null,
        didIc90: mDid ? `${mDid[2].trim()}${mDid[3] ? ` ${mDid[3].trim()}` : ''}` : null,
        paresBSuperaA: mPares ? `${mPares[1]} (${mPares[2]})` : null,
        participacaoB: mShare ? mShare[1].trim() : null,
        guardrailPedidos: mGuard ? mGuard[1].trim() : null,
        veredito: mVeredito ? mVeredito[1].trim() : null,
        rawMarkdown,
        seriesAvailable: false,
        minDate: null,
        maxDate: null,
        availableDates: [],
        closedWeeks: [],
        appliedRange: null,
      };

      const series = readAbFotos34Series(REPO_ROOT);
      if (series && Array.isArray(series.availableDates) && series.availableDates.length > 0) {
        try {
          const computed = computeAbFotos34Range(series, {});
          return {
            ...mdSummary,
            ...computed,
            fileName: mdSummary.fileName,
            relPath: mdSummary.relPath,
            modifiedAt: series.updatedAt || mdSummary.modifiedAt,
            titulo: mdSummary.titulo,
            rawMarkdown: mdSummary.rawMarkdown,
          };
        } catch {
          return mdSummary;
        }
      }
      return mdSummary;
    } catch {
      return null;
    }
  };

  const loadDiarioDecisoesPayload = () => {
    const fileData = readDiarioJsonFile();
    const entries = sortDiarioEntries(fileData.entries);
    const titleMonitor = buildLiveTitleMonitorSummary();
    const abFotos34 = buildLiveAbFotos34Summary();
    const vitrine = buildLiveVitrineSummary();
    const campaign1212 = readCampaign1212MonitorJson();
    const coupon = null; // Cupom BRKO12 desativado pelo usuário
    const torreData = readTorreJsonFile();
    const titleRegistry = readJsonSafe(path.join(REPO_ROOT, 'scratch', 'title_monitor_registry.json'));
    const acksFile = readRadarAcksFile(REPO_ROOT);
    const marcosOverview = evaluateMilestonesOverview({
      torreData,
      titleRegistry,
      titleMonitor,
      abFotos34,
      acks: acksFile.acks,
      nowMs: Date.now(),
    });

    const porDecisao = { escalar: 0, manter: 0, ajustar: 0, reverter: 0, observar: 0 };
    for (const e of entries) {
      const k = sanitizeDiarioDecision(e?.decisao);
      porDecisao[k] = (porDecisao[k] || 0) + 1;
    }

    const lotesCount = titleMonitor?.lotesCount || 0;
    return {
      success: true,
      updatedAt: fileData.updatedAt || new Date().toISOString(),
      kpis: {
        totalDecisoes: entries.length,
        porDecisao,
        lotesMonitorados: lotesCount + (abFotos34 ? 1 : 0) + (vitrine ? 1 : 0) + (campaign1212 ? 1 : 0),
        lotesTitleMonitor: lotesCount,
        anunciosMonitorados: titleMonitor?.totalAnuncios || 0,
        anunciosSemEstoque: titleMonitor?.totalZeroStock || 0,
        alertasCriticos: titleMonitor?.critical_alerts?.length || 0,
      },
      liveReports: {
        titleMonitor,
        abFotos34,
        vitrine,
        campaign1212,
        coupon,
      },
      projetosDisponiveis: (torreData.projetos || []).map((p) => p.nome).filter(Boolean),
      marcosPendentes: (torreData.agendaMarcos || []).filter(
        (m) => m && m.status !== 'done' && !/\bbrko12\b|marco-cupom-seguidores/i.test(`${m.id || ''} ${m.titulo || ''} ${m.projeto || ''}`)
      ),
      marcosOverview,
      entries,
    };
  };

  if (req.method === 'GET' && urlPath === '/api/diario-decisoes') {
    if (!authenticateRequest(req, res)) return;
    try {
      return sendJson(200, loadDiarioDecisoesPayload());
    } catch (err) {
      return sendJson(500, { error: err.message });
    }
  }

  if (req.method === 'GET' && urlPath === '/api/diario-decisoes/markdown') {
    if (!authenticateRequest(req, res)) return;
    try {
      const current = readDiarioJsonFile();
      const md = renderDiarioMarkdown(current.entries);
      fs.mkdirSync(path.dirname(DIARIO_DECISOES_MD_PATH), { recursive: true });
      fs.writeFileSync(DIARIO_DECISOES_MD_PATH, md, 'utf8');
      res.writeHead(200, {
        'Content-Type': 'text/markdown; charset=utf-8',
        'Content-Disposition': 'attachment; filename="diario-otimizacoes.md"',
      });
      res.end(md);
    } catch (err) {
      sendJson(500, { error: err.message });
    }
    return;
  }

  if (req.method === 'GET' && urlPath === '/api/diario-decisoes/ab-fotos34') {
    if (!authenticateRequest(req, res)) return;
    const startParam = parsedUrl.searchParams.get('start');
    const endParam = parsedUrl.searchParams.get('end');
    const start = startParam && startParam.trim() ? startParam.trim() : null;
    const end = endParam && endParam.trim() ? endParam.trim() : null;

    if (start !== null && !isValidIsoDate(start)) {
      return sendJson(400, { success: false, error: 'Parâmetro start inválido. Use YYYY-MM-DD.' });
    }
    if (end !== null && !isValidIsoDate(end)) {
      return sendJson(400, { success: false, error: 'Parâmetro end inválido. Use YYYY-MM-DD.' });
    }
    if (start && end && start > end) {
      return sendJson(400, { success: false, error: 'Data inicial (start) não pode ser maior que a data final (end).' });
    }

    try {
      const series = readAbFotos34Series(REPO_ROOT);
      const mdBase = buildLiveAbFotos34Summary();
      if (series && series.daily && Object.keys(series.daily).length > 0) {
        const computed = computeAbFotos34Range(series, { start, end });
        return sendJson(200, {
          success: true,
          source: 'series',
          abFotos34: {
            ...(mdBase || {}),
            ...computed,
            titulo: mdBase?.titulo || 'Teste A/B Fotos 3:4',
            fileName: mdBase?.fileName || 'ab_fotos34_series.json',
            rawMarkdown: mdBase?.rawMarkdown || '',
          },
        });
      }

      if (mdBase) {
        return sendJson(200, {
          success: true,
          source: 'markdown_fallback',
          fallback: true,
          abFotos34: {
            ...mdBase,
            seriesAvailable: false,
          },
        });
      }

      return sendJson(404, { success: false, error: 'Nenhum relatório ou série diária do Teste A/B 3:4 encontrado.' });
    } catch (err) {
      if (err instanceof AbFilterValidationError || err?.status === 400) {
        return sendJson(400, { success: false, error: err.message });
      }
      return sendJson(500, { error: err.message });
    }
  }

  if (req.method === 'GET' && urlPath === '/api/radar-executivo') {
    if (!authenticateRequest(req, res)) return;
    try {
      const payload = buildRadarExecutivoPayload({
        repoRoot: REPO_ROOT,
        loaders: {
          buildLiveAbFotos34Summary,
          buildLiveTitleMonitorSummary,
          buildLiveVitrineSummary,
          readCampaign1212MonitorJson,
        },
      });
      return sendJson(200, {
        ...payload,
        refreshState: { ...radarRefreshState },
      });
    } catch (err) {
      return sendJson(500, { error: err.message });
    }
  }

  if (req.method === 'POST' && urlPath === '/api/radar-executivo/refresh') {
    if (!authenticateRequest(req, res)) return;
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', async () => {
      let reqPayload = {};
      try {
        reqPayload = body.trim() ? JSON.parse(body) : {};
      } catch {
        return sendJson(400, { success: false, error: 'JSON inválido no corpo da requisição.' });
      }

      const scope = normalizeRadarRefreshScope(reqPayload?.scope || 'all');
      if (!scope) {
        return sendJson(400, {
          success: false,
          error: "Escopo inválido. Use 'envios', 'cancelamentos', 'account_health' ou 'all'.",
        });
      }

      if (radarRefreshState.running) {
        return sendJson(409, {
          success: false,
          code: 'REFRESH_IN_PROGRESS',
          error: `Já existe uma coleta em andamento (${radarRefreshState.scope}) no perfil browser_profile_shopee.`,
          refreshState: { ...radarRefreshState },
        });
      }

      const lockStatus = checkShopeeProfileLockStatus(REPO_ROOT);
      if (lockStatus.busy) {
        const holder = lockStatus.holder || {};
        return sendJson(409, {
          success: false,
          code: 'PERFIL_EM_USO',
          error: `Perfil browser_profile_shopee em uso por ${holder.script || 'outro processo'} (PID ${holder.pid || '?'}).`,
          holder,
        });
      }

      const relScripts = getRadarRefreshScripts(scope);
      const missingScripts = relScripts.filter((rel) => !fs.existsSync(path.join(REPO_ROOT, rel)));
      if (missingScripts.length === relScripts.length) {
        return sendJson(404, {
          success: false,
          error: `Nenhum script encontrado para o escopo "${scope}": ${missingScripts.join(', ')}`,
        });
      }

      const runNodeScriptAsync = (absScriptPath, timeoutMs = 150000) =>
        new Promise((resolve) => {
          execFile(
            process.execPath,
            [absScriptPath],
            { cwd: REPO_ROOT, timeout: timeoutMs },
            (err, stdout, stderr) => {
              const outText = String(stdout || '');
              const errText = String(stderr || '');
              const statusMatch = outText.match(/^STATUS:\s*(.+)$/m);
              const statusLine = statusMatch ? statusMatch[1].trim() : null;
              const captchaBlocked = /CAPTCHA_BLOQUEIO/i.test(outText);
              const sessionExpired = /SESSAO_EXPIRADA/i.test(outText);
              const profileBusy = /PERFIL_EM_USO/i.test(outText);
              resolve({
                script: path.relative(REPO_ROOT, absScriptPath).replace(/\\/g, '/'),
                ok: !err && !captchaBlocked && !sessionExpired && !profileBusy,
                exitCode: err && typeof err.code === 'number' ? err.code : 0,
                statusLine,
                captchaBlocked,
                sessionExpired,
                profileBusy,
                error: err || captchaBlocked || sessionExpired || profileBusy
                  ? (statusLine || err?.message || errText.slice(0, 300) || 'Falha na coleta')
                  : null,
              });
            }
          );
        });

      radarRefreshState = { running: true, scope, startedAt: new Date().toISOString() };
      const results = [];
      let blockedReason = null;

      try {
        for (const rel of relScripts) {
          const abs = path.join(REPO_ROOT, rel);
          if (!fs.existsSync(abs)) {
            results.push({ script: rel, ok: false, error: 'Script não encontrado' });
            continue;
          }
          const resScript = await runNodeScriptAsync(abs);
          results.push(resScript);
          if (resScript.captchaBlocked) {
            blockedReason = 'CAPTCHA_BLOQUEIO';
            break;
          }
          if (resScript.sessionExpired) {
            blockedReason = 'SESSAO_EXPIRADA';
            break;
          }
          if (resScript.profileBusy) {
            blockedReason = 'PERFIL_EM_USO';
            break;
          }
        }

        const updated = buildRadarExecutivoPayload({
          repoRoot: REPO_ROOT,
          loaders: {
            buildLiveAbFotos34Summary,
            buildLiveTitleMonitorSummary,
            buildLiveVitrineSummary,
            readCampaign1212MonitorJson,
          },
        });

        return sendJson(200, {
          ...updated,
          refresh: {
            scope,
            blockedReason,
            results,
          },
          refreshState: { running: false, scope: null, startedAt: null },
        });
      } catch (err) {
        return sendJson(500, { error: err.message });
      } finally {
        radarRefreshState = { running: false, scope: null, startedAt: null };
      }
    });
    return;
  }

  if (req.method === 'POST' && urlPath === '/api/radar-executivo/ack') {
    if (!authenticateRequest(req, res)) return;
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      let reqPayload = null;
      try {
        reqPayload = body.trim() ? JSON.parse(body) : {};
      } catch {
        return sendJson(400, { success: false, error: 'JSON inválido no corpo da requisição.' });
      }

      const category = String(reqPayload?.category || '').trim().toLowerCase();
      const id = String(reqPayload?.id || '').trim();
      const treated = reqPayload?.treated;
      const note = reqPayload?.note !== undefined ? String(reqPayload.note || '').trim() : '';

      if (!RADAR_ACK_CATEGORIES.has(category)) {
        return sendJson(400, {
          success: false,
          error: "Categoria inválida (cancelamentos, envios, compliance ou marcos).",
        });
      }
      if (!id || id.length > 160 || !makeRadarAckKey(category, id)) {
        return sendJson(400, {
          success: false,
          error: 'Informe um identificador válido (id) para o alerta.',
        });
      }
      if (typeof treated !== 'boolean') {
        return sendJson(400, {
          success: false,
          error: 'O campo "treated" é obrigatório e deve ser booleano (true ou false).',
        });
      }

      try {
        const acked = setRadarAck({
          repoRoot: REPO_ROOT,
          category,
          id,
          treated,
          note,
        });
        const radarPayload = buildRadarExecutivoPayload({
          repoRoot: REPO_ROOT,
          loaders: {
            buildLiveAbFotos34Summary,
            buildLiveTitleMonitorSummary,
            buildLiveVitrineSummary,
            readCampaign1212MonitorJson,
          },
        });
        return sendJson(200, {
          success: true,
          acked,
          marcosOverview: radarPayload.proximosCheckins || null,
          radar: {
            ...radarPayload,
            refreshState: { ...radarRefreshState },
          },
        });
      } catch (err) {
        return sendJson(500, { error: err.message });
      }
    });
    return;
  }

  if (req.method === 'POST' && urlPath === '/api/diario-decisoes') {
    if (!authenticateRequest(req, res)) return;
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      try {
        const payload = body.trim() ? JSON.parse(body) : {};
        const loteOuProjeto = String(payload.loteOuProjeto || '').trim();
        if (!loteOuProjeto) {
          return sendJson(400, { error: 'Informe o campo loteOuProjeto para registrar a decisão.' });
        }

        const nowIso = new Date().toISOString();
        const dataIso = /^\d{4}-\d{2}-\d{2}$/.test(String(payload.data || '').trim())
          ? String(payload.data).trim()
          : nowIso.slice(0, 10);
        const slug = loteOuProjeto.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 28) || 'registro';
        const current = readDiarioJsonFile();
        let newId = String(payload.id || '').trim() || `dec-${dataIso}-${slug}-${Date.now().toString(36)}`;
        if (current.entries.some((e) => e && e.id === newId)) {
          newId = `${newId}-${Math.random().toString(36).slice(2, 6)}`;
        }

        const entry = {
          id: newId,
          data: dataIso,
          marco: String(payload.marco || 'Livre').trim() || 'Livre',
          loteOuProjeto,
          categoria: String(payload.categoria || 'geral').trim().toLowerCase() || 'geral',
          estoqueLimpeza: String(payload.estoqueLimpeza || '').trim(),
          sinalDescoberta: String(payload.sinalDescoberta || '').trim(),
          sinalInteresseVenda: String(payload.sinalInteresseVenda || '').trim(),
          fatorExterno: String(payload.fatorExterno || '').trim(),
          decisao: sanitizeDiarioDecision(payload.decisao),
          observacoes: String(payload.observacoes || '').trim(),
          metricas: payload.metricas && typeof payload.metricas === 'object' ? payload.metricas : null,
          marcoTorreId: payload.marcoTorreId ? String(payload.marcoTorreId).trim() : null,
          createdAt: nowIso,
          updatedAt: nowIso,
        };

        current.entries.push(entry);
        current.updatedAt = nowIso;
        writeDiarioFiles(current);

        if (payload.marcarMarcoTorre === true && entry.marcoTorreId) {
          const torreCur = readTorreJsonFile();
          const mIdx = torreCur.agendaMarcos.findIndex((m) => String(m?.id || '') === entry.marcoTorreId);
          if (mIdx !== -1) {
            const prevMarco = torreCur.agendaMarcos[mIdx];
            const prevVal = prevMarco?.validacao && typeof prevMarco.validacao === 'object' ? prevMarco.validacao : {};
            torreCur.agendaMarcos[mIdx] = {
              ...prevMarco,
              status: 'done',
              validacao: {
                ...prevVal,
                via: 'diario_decisoes',
                diarioEntryId: entry.id,
                veredito: entry.decisao,
                observacoes: entry.observacoes || entry.sinalInteresseVenda || 'Validado via Diário de Decisões',
                validadoEm: nowIso,
                valores: {
                  ...(prevVal.valores || {}),
                  ...(entry.estoqueLimpeza ? { estoque_limpeza: entry.estoqueLimpeza } : {}),
                  ...(entry.sinalDescoberta ? { descoberta_diario: entry.sinalDescoberta } : {}),
                  ...(entry.sinalInteresseVenda ? { interesse_venda_diario: entry.sinalInteresseVenda } : {}),
                },
              },
            };
            torreCur.updatedAt = nowIso;
            fs.mkdirSync(path.dirname(TORRE_VISUAL_DATA_PATH), { recursive: true });
            fs.writeFileSync(TORRE_VISUAL_DATA_PATH, JSON.stringify(torreCur, null, 2) + '\n', 'utf8');
          }
        }

        return sendJson(201, {
          ...loadDiarioDecisoesPayload(),
          entry,
        });
      } catch (e) {
        return sendJson(400, { error: e.message });
      }
    });
    return;
  }

  const diarioItemMatch = urlPath.match(/^\/api\/diario-decisoes\/([^/]+)$/);
  if (diarioItemMatch && diarioItemMatch[1] !== 'markdown') {
    const entryId = decodeURIComponent(diarioItemMatch[1]);
    if (req.method === 'PUT' || req.method === 'PATCH') {
      if (!authenticateRequest(req, res)) return;
      let body = '';
      req.on('data', (chunk) => { body += chunk; });
      req.on('end', () => {
        try {
          const payload = body.trim() ? JSON.parse(body) : {};
          const current = readDiarioJsonFile();
          const idx = current.entries.findIndex((e) => String(e?.id || '') === entryId);
          if (idx === -1) {
            return sendJson(404, { error: `Decisão "${entryId}" não encontrada.` });
          }
          const prev = current.entries[idx];
          const nextLote = payload.loteOuProjeto !== undefined ? String(payload.loteOuProjeto).trim() : prev.loteOuProjeto;
          if (!nextLote) {
            return sendJson(400, { error: 'O campo loteOuProjeto não pode ficar vazio.' });
          }
          const nowIso = new Date().toISOString();
          const updatedEntry = {
            ...prev,
            data: payload.data !== undefined && /^\d{4}-\d{2}-\d{2}$/.test(String(payload.data).trim()) ? String(payload.data).trim() : prev.data,
            marco: payload.marco !== undefined ? String(payload.marco).trim() : prev.marco,
            loteOuProjeto: nextLote,
            categoria: payload.categoria !== undefined ? String(payload.categoria).trim().toLowerCase() : prev.categoria,
            estoqueLimpeza: payload.estoqueLimpeza !== undefined ? String(payload.estoqueLimpeza).trim() : prev.estoqueLimpeza,
            sinalDescoberta: payload.sinalDescoberta !== undefined ? String(payload.sinalDescoberta).trim() : prev.sinalDescoberta,
            sinalInteresseVenda: payload.sinalInteresseVenda !== undefined ? String(payload.sinalInteresseVenda).trim() : prev.sinalInteresseVenda,
            fatorExterno: payload.fatorExterno !== undefined ? String(payload.fatorExterno).trim() : prev.fatorExterno,
            decisao: payload.decisao !== undefined ? sanitizeDiarioDecision(payload.decisao) : prev.decisao,
            observacoes: payload.observacoes !== undefined ? String(payload.observacoes).trim() : prev.observacoes,
            metricas: payload.metricas !== undefined ? payload.metricas : prev.metricas,
            marcoTorreId: payload.marcoTorreId !== undefined ? (payload.marcoTorreId ? String(payload.marcoTorreId).trim() : null) : prev.marcoTorreId,
            updatedAt: nowIso,
          };
          current.entries[idx] = updatedEntry;
          current.updatedAt = nowIso;
          writeDiarioFiles(current);
          return sendJson(200, {
            ...loadDiarioDecisoesPayload(),
            entry: updatedEntry,
          });
        } catch (e) {
          return sendJson(400, { error: e.message });
        }
      });
      return;
    }

    if (req.method === 'DELETE') {
      if (!authenticateRequest(req, res)) return;
      try {
        const current = readDiarioJsonFile();
        const idx = current.entries.findIndex((e) => String(e?.id || '') === entryId);
        if (idx === -1) {
          return sendJson(404, { error: `Decisão "${entryId}" não encontrada.` });
        }
        const [removed] = current.entries.splice(idx, 1);
        current.updatedAt = new Date().toISOString();
        writeDiarioFiles(current);
        return sendJson(200, {
          ...loadDiarioDecisoesPayload(),
          removed,
        });
      } catch (e) {
        return sendJson(500, { error: e.message });
      }
    }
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
          const resRetry = await pipelineRunner.retryFailedSkus(
            (ag, opts) => startAgent(ag, { ...opts, fromPipeline: true }),
            payload.runId || null
          );
          return sendJson(200, { success: true, command: 'retomar_falhos', ...resRetry });
        }
        if (cmd === 'retomar_interrompido') {
          const resResume = await pipelineRunner.resumeInterruptedRun((ag, opts) => startAgent(ag, { ...opts, fromPipeline: true }));
          return sendJson(200, { success: true, command: 'retomar_interrompido', ...resResume });
        }
        if (cmd === 'aprovar_todos') {
          const batchRes = pipelineRunner.approveAllPendingPublishSkus(Boolean(payload.includeFallbacks));
          return sendJson(200, { success: true, command: 'aprovar_todos', ...batchRes });
        }
        return sendJson(400, { error: 'Comando desconhecido.' });
      } catch (e) {
        return sendJson(500, { error: e.message });
      }
    });
    return;
  }

  // Checkpoint de aprovação de publicação (Wall-E) com edições inline e aprovação em lote
  if (req.method === 'POST' && urlPath === '/api/pipeline/approve-publish') {
    if (!authenticateRequest(req, res)) return;
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', async () => {
      try {
        const payload = JSON.parse(body || '{}');
        if (payload.approveAll === true) {
          const batchRes = pipelineRunner.approveAllPendingPublishSkus(Boolean(payload.includeFallbacks));
          return sendJson(200, { success: true, approveAll: true, ...batchRes });
        }
        const { sku, approved, customTitle, customPrice, excludedPhotos } = payload;
        if (!sku) return sendJson(400, { error: 'SKU é obrigatório' });
        const safeSku = validateSku(sku);
        const overrides = {
          customTitle: typeof customTitle === 'string' ? customTitle.trim() : undefined,
          customPrice: customPrice !== undefined && customPrice !== null && customPrice !== '' ? Number(customPrice) : undefined,
          excludedPhotos: Array.isArray(excludedPhotos) ? excludedPhotos.filter(p => typeof p === 'string').slice(0, 30) : undefined
        };
        const resolved = pipelineRunner.resolvePublishApproval(safeSku, Boolean(approved), overrides);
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

  // Upload manual self-service de fotos para SKU que falhou no Agente 1 (Peter Parker)
  if (req.method === 'POST' && urlPath === '/api/agent1/upload-photos') {
    if (!authenticateRequest(req, res)) return;
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', async () => {
      try {
        const parsed = JSON.parse(body || '{}');
        const safeSku = validateSku(parsed.sku);
        const files = Array.isArray(parsed.files) ? parsed.files : [];
        if (files.length === 0 || files.length > 9) {
          return sendJson(400, { error: 'Envie de 1 a 9 fotos válidas (JPG, PNG ou WebP).' });
        }

        const preparedImages = [];
        for (let idx = 0; idx < files.length; idx++) {
          const item = files[idx] || {};
          const rawBase64 = String(item.base64 || '').replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, '');
          if (!rawBase64) {
            return sendJson(400, { error: `Arquivo #${idx + 1} (${item.filename || 'sem nome'}) está vazio.` });
          }
          const buf = Buffer.from(rawBase64, 'base64');
          const isPng = buf.length > 16 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
          const isJpg = buf.length > 16 && buf[0] === 0xff && buf[1] === 0xd8;
          const isWebp = buf.length > 16 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP';
          if (!isPng && !isJpg && !isWebp) {
            return sendJson(400, { error: `Formato inválido em ${item.filename || `#${idx + 1}`}. Envie apenas JPG, PNG ou WebP.` });
          }
          let meta;
          try {
            meta = await sharp(buf).metadata();
          } catch {
            meta = null;
          }
          const w = Number(meta?.width || 0);
          const h = Number(meta?.height || 0);
          if (w < 200 || h < 200) {
            return sendJson(400, {
              error: `A foto "${item.filename || `#${idx + 1}`}" tem resolução muito baixa (${w}x${h}px). Mínimo exigido: 200x200px.`,
            });
          }
          preparedImages.push({
            filename: String(item.filename || `foto_${idx + 1}.jpg`),
            rawBuffer: buf,
            format: String(meta?.format || '').toLowerCase(),
          });
        }

        const downloadsRoot = path.resolve(SCRAPER_DIR, 'downloads');
        const skuDir = resolveContainedPath(downloadsRoot, safeSku, false);
        if (!skuDir || !isPathContained(downloadsRoot, skuDir, false)) {
          return sendJson(400, { error: 'Caminho de destino inválido para o SKU.' });
        }

        const origDir = path.join(skuDir, ORIGINALS_DIRNAME);
        const dir1x1 = path.join(skuDir, '1x1');
        const dir3x4 = path.join(skuDir, '3x4');

        // Remove imagens anteriores desta pasta antes de salvar as novas
        for (const sub of [skuDir, dir1x1, dir3x4, origDir]) {
          if (!fs.existsSync(sub)) continue;
          for (const f of fs.readdirSync(sub)) {
            if (/\.(jpe?g|png|webp)$/i.test(f) || f === '.reframe_manifest.json') {
              try { fs.unlinkSync(path.join(sub, f)); } catch {}
            }
          }
        }

        fs.mkdirSync(origDir, { recursive: true });
        fs.mkdirSync(dir1x1, { recursive: true });
        fs.mkdirSync(dir3x4, { recursive: true });

        const savedFileNames = [];
        const previewUrls = [];
        const photoFlags = {};

        for (let idx = 0; idx < preparedImages.length; idx++) {
          const entry = preparedImages[idx];
          const numStr = String(idx + 1).padStart(2, '0');
          const fileName = `${numStr}.jpg`;

          const jpgOrigBuf = await sharp(entry.rawBuffer)
            .rotate()
            .flatten({ background: '#FFFFFF' })
            .jpeg({ quality: 95, mozjpeg: true })
            .toBuffer();

          atomicWriteFileSync(path.join(origDir, fileName), jpgOrigBuf);

          const dual = await enquadrarDual(jpgOrigBuf, { fileName, force: true });
          atomicWriteFileSync(path.join(dir1x1, fileName), dual.buffer1x1);
          atomicWriteFileSync(path.join(dir3x4, fileName), dual.buffer3x4);
          atomicWriteFileSync(path.join(skuDir, fileName), dual.buffer3x4);

          const traits = await classifyFramedPhotoTraits(jpgOrigBuf, dual.res3x4 || dual.res1x1, {
            sourceUrl: entry.filename,
            index: idx,
            source: 'upload_operador',
          });

          savedFileNames.push(fileName);
          photoFlags[fileName] = {
            isStudioWhite: Boolean(traits.isStudioWhite),
            isLifestyle: Boolean(traits.isLifestyle),
            suspectedBannerOrTable: Boolean(traits.suspectedBannerOrTable),
            needsManualReview: Boolean(traits.needsManualReview),
            reason: traits.reviewReason || null,
          };
          previewUrls.push(`/downloads/${encodeURIComponent(safeSku)}/${encodeURIComponent(fileName)}`);
        }

        const parentSku = extractParentSku(safeSku) || safeSku;
        const fontePayload = {
          sku: safeSku,
          parentSku,
          fonte: 'upload_operador',
          dominio: 'operador.local',
          itemId: null,
          url: null,
          resolvedUrl: null,
          vendedor: 'Operador BRK',
          sellerId: null,
          descoberta: 'upload_operador',
          tituloAnuncio: safeSku,
          revisarFotos: false,
          photoFlags,
          qtdFotosSalvas: savedFileNames.length,
          qtdFotosGaleriaBruta: preparedImages.length,
          ignoradasPequenas: 0,
          ignoradasDuplicadas: 0,
          imagensOriginais: preparedImages.map(p => p.filename),
          arquivosSalvos: savedFileNames,
          coletadoEm: new Date().toISOString(),
        };
        atomicWriteFileSync(path.join(skuDir, 'fonte.json'), JSON.stringify(fontePayload, null, 2));

        // Atualiza status no lote ativo (lote_d1fae5.csv) caso o SKU esteja presente
        try {
          if (fs.existsSync(CSV_PATH)) {
            const rawCsv = fs.readFileSync(CSV_PATH, 'utf-8');
            const rows = parseFlexibleCsv(rawCsv);
            let csvChanged = false;
            for (const r of rows) {
              if (String(r.sku || '').trim().toUpperCase() === safeSku) {
                r.status = 'scraped';
                csvChanged = true;
              }
            }
            if (csvChanged && rows.length > 0) {
              const updatedCsv = stringify(rows, { header: true, columns: Object.keys(rows[0]) });
              atomicWriteFileSync(CSV_PATH, updatedCsv);
            }
          }
        } catch (csvErr) {
          console.warn(`[agent1/upload-photos] Aviso ao atualizar CSV: ${csvErr.message}`);
        }

        addLog(`📤 [AGENTE 1 UPLOAD] ${savedFileNames.length} foto(s) recebida(s) manualmente para ${safeSku} em downloads/${safeSku}/ (1:1 + 3:4 #FFFFFF).`);

        let resumed = false;
        let alreadyRunning = false;
        const shouldResume = parsed.resumePipeline !== false;

        if (shouldResume) {
          if (!pipelineRunner.isPipelineRunning()) {
            const startRes = await pipelineRunner.startPipelineRun(
              [safeSku],
              {},
              (ag, opts) => startAgent(ag, { ...opts, fromPipeline: true })
            );
            resumed = Boolean(startRes?.success);
          } else {
            alreadyRunning = true;
            try {
              chatRepo.saveMessage({
                id: `agent1_upload_${safeSku}_${Date.now()}`,
                agentId: 'group_room',
                role: 'agent',
                senderId: 'agent1',
                type: 'status',
                content: `📸 **Peter Parker:** Recebi e enquadrei **${savedFileNames.length} foto(s)** em \`900x1200\` e \`1200x1200\` (#FFFFFF) para \`${safeSku}\` em \`downloads/${safeSku}/\`. Como outra esteira está em andamento, envie \`${safeSku}\` ou clique em **Retomar falhos** assim que finalizar.`,
                status: 'enviada',
                metadata: { sku: safeSku, senderId: 'agent1' }
              });
            } catch {}
          }
        }

        return sendJson(200, {
          success: true,
          sku: safeSku,
          savedCount: savedFileNames.length,
          folder: `downloads/${safeSku}`,
          resumed,
          alreadyRunning,
          previewUrls,
        });
      } catch (e) {
        if (e instanceof ValidationError || e?.statusCode === 400) {
          return sendJson(400, { error: e.message });
        }
        console.error('[agent1/upload-photos] Erro:', e);
        return sendJson(500, { error: e.message || 'Falha ao processar envio manual de fotos.' });
      }
    });
    return;
  }

  // Agente 5 (Sonic) desativado e removido do Zapee
  if (req.method === 'POST' && urlPath === '/api/agent5/confirm-stock-type') {
    if (!authenticateRequest(req, res)) return;
    return sendJson(410, { error: 'Agente desativado e removido do Zapee.' });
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

  // Executar Ação Aprovada pelo Usuário (validando a proposta real salva no banco SQLite)
  if (req.method === 'POST' && urlPath === '/api/room/execute-action') {
    if (!authenticateRequest(req, res)) return;
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', async () => {
      try {
        const payload = JSON.parse(body || '{}');
        const roomId = payload.roomId || 'group_room';
        const messageId = payload.messageId;

        if (!messageId || typeof messageId !== 'string') {
          return sendJson(400, { error: 'messageId é obrigatório' });
        }

        const result = await roomOrchestrator.executeApprovedProposal(roomId, messageId);
        return sendJson(200, { success: true, ...result });
      } catch (err) {
        if (err?.statusCode === 400 || err?.statusCode === 404 || err?.statusCode === 409) {
          return sendJson(err.statusCode, { error: err.message });
        }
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
      const nonSkus = new Set(['Planilha', 'Revenda', 'SaoBento', 'São Bento', 'produtos', 'Lote_Enriquecido', 'Lote_Sankhya']);
      const seenSkus = new Map();

      const registerCandidateDir = (skuName, dirPath) => {
        const cleanSku = String(skuName || '').trim().toUpperCase();
        if (!cleanSku || nonSkus.has(cleanSku) || nonSkus.has(skuName)) return;
        // Categorias de 1 ou 2 letras (ex.: T, C, CL, B) são pastas-mãe de categoria, não SKUs
        if (/^[A-Z]{1,3}$/.test(cleanSku) && !/\d/.test(cleanSku)) return;
        const disk = verifyAgent1SkuOnDisk(cleanSku);
        if (!disk.exists || disk.jpgCount === 0) return;
        try {
          const st = fs.statSync(disk.folderPath || dirPath);
          const prev = seenSkus.get(cleanSku);
          if (!prev || new Date(st.mtime).getTime() > new Date(prev.mtime).getTime()) {
            seenSkus.set(cleanSku, {
              sku: cleanSku,
              mtime: st.mtime,
              photos: disk.jpgCount,
              folder: disk.relFolder
            });
          }
        } catch {}
      };

      if (fs.existsSync(downloadsDir)) {
        for (const f of fs.readdirSync(downloadsDir)) {
          if (nonSkus.has(f)) continue;
          const p = path.join(downloadsDir, f);
          let isDir = false;
          try { isDir = fs.statSync(p).isDirectory(); } catch {}
          if (!isDir) continue;
          if (/^[A-Za-z]{1,3}$/.test(f) && !/\d/.test(f)) {
            // Pasta de categoria (ex.: downloads/T/T677)
            try {
              for (const sub of fs.readdirSync(p)) {
                const sp = path.join(p, sub);
                try {
                  if (fs.statSync(sp).isDirectory()) registerCandidateDir(sub, sp);
                } catch {}
              }
            } catch {}
          } else {
            registerCandidateDir(f, p);
          }
        }
      }

      const items = Array.from(seenSkus.values())
        .filter(item => item.photos > 0)
        .sort((a, b) => new Date(b.mtime).getTime() - new Date(a.mtime).getTime());

      // Se o usuário executou recentemente o Agente 1 com SKUs específicos, dá preferência somente aos que realmente têm fotos no disco
      const verifiedMemorySkus = (agentTelemetry.lastAgent1Skus || [])
        .map(s => String(s || '').trim().toUpperCase())
        .filter(Boolean)
        .filter(sku => {
          const check = verifyAgent1SkuOnDisk(sku);
          return check.exists && check.jpgCount > 0;
        });

      let topSkus = [];
      if (verifiedMemorySkus.length > 0) {
        topSkus = verifiedMemorySkus;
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
  // 6f. ROTAS DO AGENTE 6 — DESATIVADO E REMOVIDO DO ZAPEE
  // ═══════════════════════════════════════════════════════════════════════════
  if (urlPath.startsWith('/api/agent6/')) {
    if (!authenticateRequest(req, res)) return;
    return sendJson(410, { error: 'Agente desativado e removido do Zapee.' });
  }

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
        const newStatus = isPublished ? (status === 'publicado' ? 'publicado' : 'concluido') : 'enriched';
        const newCor = isPublished ? '#83E28E' : '#D1FAE5';

        let updatedCount = 0;
        if (fs.existsSync(CSV_PATH)) {
          const content = fs.readFileSync(CSV_PATH, 'utf-8');
          const records = parseFlexibleCsv(content);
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
            const records = parseFlexibleCsv(content);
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
  const isAgentRoute = /^\/(group_room|agent[0-6])(\.html)?$/i.test(urlPath);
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

// Limpeza automática periódica de memória (sessões expiradas, tentativas de login e filas antigas)
setInterval(() => {
  const now = Date.now();
  for (const [sid, meta] of activeSessions.entries()) {
    if (now > meta.expiresAt) activeSessions.delete(sid);
  }
  for (const [ipKey, entry] of loginAttemptsByIp.entries()) {
    if (now > entry.resetAt) loginAttemptsByIp.delete(ipKey);
  }
  const dayMs = 24 * 60 * 60 * 1000;
  for (const [skuKey, reqItem] of pendingPriceRequests.entries()) {
    const reqTime = reqItem?.requestedAt ? new Date(reqItem.requestedAt).getTime() : 0;
    if (reqTime && now - reqTime > dayMs) {
      pendingPriceRequests.delete(skuKey);
    }
  }
  while (cancelledApprovalIds.size > 500) {
    const oldest = cancelledApprovalIds.values().next().value;
    if (oldest === undefined) break;
    cancelledApprovalIds.delete(oldest);
  }
}, 10 * 60 * 1000).unref();

const PRIMARY_PORT = process.env.PORT && process.env.PORT !== '80' ? parseInt(process.env.PORT, 10) : 3000;
const ALT_PORT = 80;

server.listen(PRIMARY_PORT, HOST, () => {
  console.log(`\n=============================================================`);
  console.log(`🚀 Painel Local ativo em:        http://localhost:${PRIMARY_PORT}`);
  console.log(`🌐 Sala dos Agentes:             http://localhost:${PRIMARY_PORT}/painel.html`);
  console.log(`🔒 [MODO LOCAL EXCLUSIVO] Links públicos e acessos externos desativados (127.0.0.1).`);
  console.log(`📊 Relatório de Auditoria:       http://localhost:${PRIMARY_PORT}/relatorio.html`);
  console.log(`🗺️ Roadmap Estratégico Shopee:   http://localhost:${PRIMARY_PORT}/roadmap.html`);
  console.log(`📋 Quadro Kanban Interativo:     http://localhost:${PRIMARY_PORT}/kanban`);
  console.log(`📂 Pasta de Uploads:             ${UPLOADS_DIR}`);
  console.log(`=============================================================\n`);

  // Recuperação resiliente de esteira interrompida (SQLite Crash Recovery)
  try {
    const rec = pipelineRunner.rehydrateInterruptedPipelineOnBoot();
    if (rec?.recovered) {
      addLog(`🔄 [ESTEIRA] Lote interrompido ${rec.runId} recuperado do SQLite (${rec.remainingSkus?.length || 0} SKU(s) prontos para retomada).`);
    }
  } catch (e) {
    console.warn('⚠️ [server] Falha ao verificar esteira interrompida no boot:', e.message);
  }

  // Atualização assíncrona em background do cache de preços Shopify (TTL 12h, zero bloqueio)
  refreshShopifyPricesInBackgroundIfStale({
    logger: (msg) => addLog(msg)
  }).catch(() => {});

  setInterval(() => {
    refreshShopifyPricesInBackgroundIfStale({
      logger: (msg) => addLog(msg)
    }).catch(() => {});
  }, 6 * 60 * 60 * 1000).unref();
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

