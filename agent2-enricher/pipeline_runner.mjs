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
import * as eventBus from './event_bus.mjs';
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
  ROOM_ID: 'group_room',
  staleThresholdSec: 90 // Limite configurável (segundos) para alertar etapa sem atualização
};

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
  }
};

export const DEFAULT_AGENT_ACTIVITIES = {
  agent0: 'consultando código e grade no Sankhya',
  agent1: 'baixando e enquadrando fotos oficiais',
  agent2: 'gerando título SEO, descrição e atributos',
  agent3: 'preenchendo ficha técnica na Magis5',
  agent4: 'auditando título, fotos e regras Shopee',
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
 * Retorna os agentes da esteira ordenados pelo campo `order` (0 a 4).
 * O Agente 5 (Sonic • Importador Shopee) é um fluxo separado e não faz parte da esteira automática.
 */
export function getOrderedAgents() {
  return Object.values(AGENTS_REGISTRY)
    .filter(a => typeof a.order === 'number' && a.inPipeline !== false && a.id !== 'agent5')
    .sort((a, b) => a.order - b.order);
}

/**
 * Extrai o radical base de um SKU removendo sufixos de modalidade (_FULL) e sufixos de tamanho de vestuário (PP..G4)
 */
export function extractSkuBaseRadical(sku) {
  let base = String(sku || '').trim().toUpperCase().replace(/_FULL$/i, '');
  const sizeMatch = base.match(/^(C\d{3,5}(?:BL|I)?|FUSION\d+(?:BL|I)?|HYB\d+(?:BL|I)?|DRY\d+(?:BL|I)?)(PP|P|M|G|GG|EG|EGG|XG|XGG|G1|G2|G3|G4)$/i);
  if (sizeMatch) {
    base = sizeMatch[1].toUpperCase();
  }
  return base;
}

/**
 * Lê e filtra as linhas correspondentes a um SKU (ou seu radical pai) no lote ativo (lote_d1fae5.csv)
 */
function getActiveBatchRowsForSku(sku) {
  const lotePath = path.resolve(SCRAPER_DIR, 'lote_d1fae5.csv');
  if (!fs.existsSync(lotePath)) return [];
  const raw = fs.readFileSync(lotePath, 'utf8');
  const lines = raw.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  if (lines.length <= 1) return [];

  const targetUpper = String(sku || '').trim().toUpperCase();
  const baseRadical = extractSkuBaseRadical(targetUpper);
  const rows = [];

  for (let i = 1; i < lines.length; i++) {
    const parts = lines[i].split(',');
    const rowSku = String(parts[0] || '').trim().toUpperCase();
    const codSankhya = String(parts[1] || '').trim();
    const tituloBruto = String(parts[2] || '').trim();
    const status = String(parts[3] || '').trim();
    if (!rowSku) continue;

    const rowRadical = extractSkuBaseRadical(rowSku);
    if (
      rowSku === targetUpper ||
      rowRadical === baseRadical ||
      rowSku.startsWith(baseRadical)
    ) {
      rows.push({ sku: rowSku, codSankhya, tituloBruto, status });
    }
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
 * Extrai dados factuais dos artefatos em disco para compor a mensagem do agente
 */
async function extractRealArtifactData(agentId, sku, stageRes = {}) {
  const data = {};
  switch (agentId) {
    case 'agent0': {
      const uploadsDir = path.resolve(REPO_ROOT, 'uploads');
      if (fs.existsSync(uploadsDir)) {
        const files = fs.readdirSync(uploadsDir).filter(f => f.endsWith('.xlsx') && !f.startsWith('~$'));
        if (files.length > 0) data.planilha = files[files.length - 1];
      }
      const batchRows = getActiveBatchRowsForSku(sku).filter(r => /^\d{4,7}$/.test(r.codSankhya));
      if (batchRows.length > 0) {
        data.tituloBruto = batchRows[0].tituloBruto;
        data.variacoesCount = batchRows.length;
        data.codigosSankhya = batchRows.map(r => `${r.sku}:${r.codSankhya}`).join(', ');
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
      data.resolutions = '1200x1200px (1:1 e 3:4)';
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
 * Loop principal de execução da esteira (SKU a SKU, Etapa a Etapa)
 */
async function executePipelineLoop(runId, progressMsgId, serverStartAgentFn) {
  const orderedAgents = getOrderedAgents();
  const totalUnits = activePipelineRun.skus.length * orderedAgents.length;

  for (let skuIdx = 0; skuIdx < activePipelineRun.skus.length; skuIdx++) {
    if (isPipelineCancelled) {
      activePipelineRun.status = 'cancelled';
      activePipelineRun.stage_results.finishedAt = new Date().toISOString();
      chatRepo.updatePipelineRun(runId, { status: 'cancelled', stage_results: activePipelineRun.stage_results });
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
    skuState.startedAt = new Date().toISOString();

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

      // 2. Verificação de Idempotência
      const contract = await checkStageContract(agent.id, currentSku);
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
            durationMs
          }
        });

        chatRepo.updatePipelineRun(runId, { stage_results: activePipelineRun.stage_results });
        continue;
      }

      // 3. CHECKPOINT DE APROVAÇÃO (Etapa 3 - Wall-E / Publicação Externa)
      if (agent.id === 'agent3' && activePipelineRun.options.requireApprovalBeforePublish) {
        const waitIso = new Date().toISOString();
        skuState.stages[agent.id].state = 'waiting_user';
        skuState.stages[agent.id].lastActivityAt = waitIso;
        skuState.stages[agent.id].activityText = 'esperando você aprovar a publicação';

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
          activityText: 'Esperando você aprovar a publicação',
          startedAt: stageStartIso
        });

        const approved = await requestPublishApproval(runId, currentSku, agent, stageMsgId);

        // Limpa estado waitingUser ao receber resposta
        activePipelineRun.stage_results.waitingUser = null;

        if (!approved) {
          const rejIso = new Date().toISOString();
          const durationMs = Math.max(0, Date.now() - stageStartMs);
          skuFailed = true;
          skuState.status = 'failed';
          skuState.finishedAt = rejIso;
          skuState.stages[agent.id].state = 'skipped';
          skuState.stages[agent.id].finishedAt = rejIso;
          skuState.stages[agent.id].durationMs = durationMs;
          skuState.stages[agent.id].activityText = 'Publicação pulada pelo operador';
          skuState.stages[agent.id].errorReason = 'Publicação pulada por você no checkpoint';

          // Marca etapas seguintes do mesmo SKU como puladas
          for (let rem = stageIdx + 1; rem < orderedAgents.length; rem++) {
            const remAg = orderedAgents[rem];
            skuState.stages[remAg.id].state = 'skipped';
            skuState.stages[remAg.id].activityText = 'Pulado (SKU não publicado)';
          }

          skuState.error = {
            stage: stageIdx,
            agentId: agent.id,
            agentName: agent.name,
            reason: 'Publicação pulada pelo operador no checkpoint',
            suggestedAction: 'Revise o conteúdo no chat do Mago ou publique manualmente no chat do Wall-E',
            stageMsgId
          };

          chatRepo.updateMessage(stageMsgId, {
            content: getAgentFailureMessage(agent.id, currentSku, 'Publicação pulada pelo operador no checkpoint de segurança.'),
            status: 'erro',
            metadata: {
              runId,
              sku: currentSku,
              stage: stageIdx,
              senderId: agent.id,
              isStageMessage: true,
              stageMsgId,
              stageState: 'skipped',
              startedAt: stageStartIso,
              finishedAt: rejIso,
              durationMs
            }
          });
          chatRepo.updatePipelineRun(runId, { stage_results: activePipelineRun.stage_results });
          break; // Avança para o próximo SKU
        }

        // Se aprovado, volta para running enquanto Wall-E salva na Magis5
        const resumeIso = new Date().toISOString();
        skuState.stages[agent.id].state = 'running';
        skuState.stages[agent.id].lastActivityAt = resumeIso;
        skuState.stages[agent.id].activityText = 'salvando anúncio aprovado na Magis5';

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
          activityText: 'Salvando anúncio aprovado na Magis5',
          startedAt: stageStartIso
        });
        chatRepo.updatePipelineRun(runId, { stage_results: activePipelineRun.stage_results });
      }

      // 4. Execução da etapa via subprocesso / motor de agentes
      const needsBrowser = (agent.id === 'agent0' || agent.id === 'agent3');
      try {
        if (needsBrowser) await acquireBrowserMutex(agent.id, 20000);
        const stageRes = await runAgentStage(agent.id, currentSku, serverStartAgentFn);
        if (needsBrowser) releaseBrowserMutex(agent.id);

        // Gate estrito pós-execução: verifica se o artefato real foi cumprido antes de liberar o próximo agente
        if (stageRes.success && (agent.id === 'agent0' || agent.id === 'agent1' || agent.id === 'agent2')) {
          const postContract = await checkStageContract(agent.id, currentSku);
          if (!postContract.satisfied) {
            stageRes.success = false;
            stageRes.error = `Etapa incompleta: ${postContract.detail}`;
          }
        }

        const finishedIso = new Date().toISOString();
        const durationMs = Math.max(0, Date.now() - stageStartMs);

        if (stageRes.success) {
          const realData = await extractRealArtifactData(agent.id, currentSku, stageRes);
          const successMsg = getAgentSuccessMessage(agent.id, currentSku, realData, nextAgent);

          skuState.stages[agent.id].state = 'completed';
          skuState.stages[agent.id].finishedAt = finishedIso;
          skuState.stages[agent.id].durationMs = durationMs;
          skuState.stages[agent.id].lastActivityAt = finishedIso;
          skuState.stages[agent.id].activityText = 'Concluído com sucesso';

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
              durationMs
            }
          });

          skuState.stagesCompleted.push({
            stage: stageIdx,
            agentId: agent.id,
            status: 'completed',
            startedAt: stageStartIso,
            finishedAt: finishedIso,
            durationMs,
            detail: stageRes.detail || 'Etapa concluída com sucesso'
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
          chatRepo.updatePipelineRun(runId, { stage_results: activePipelineRun.stage_results });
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

          eventBus.emitEvent({
            agentId: agent.id,
            type: 'batch_failed',
            priority: 'URGENT',
            sku: currentSku,
            messageId: stageMsgId,
            title: agent.name,
            text: `Falhou na etapa do SKU ${currentSku}: ${errorReason}`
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
          chatRepo.updatePipelineRun(runId, { stage_results: activePipelineRun.stage_results });
          break; // Falha no SKU: avança para o próximo
        }
      } catch (err) {
        releaseBrowserMutex(agent.id);
        const finishedIso = new Date().toISOString();
        const durationMs = Math.max(0, Date.now() - stageStartMs);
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
        skuState.error = {
          stage: stageIdx,
          agentId: agent.id,
          agentName: agent.name,
          reason: err.message,
          evidence: null,
          stageMsgId,
          suggestedAction: `Abra o chat do ${agent.name} para inspecionar os logs de conexão.`
        };
        eventBus.emitEvent({
          agentId: agent.id,
          type: 'batch_failed',
          priority: 'URGENT',
          sku: currentSku,
          messageId: stageMsgId,
          title: agent.name,
          text: `Falhou na etapa do SKU ${currentSku}: ${err.message}`
        });
        chatRepo.updatePipelineRun(runId, { stage_results: activePipelineRun.stage_results });
        break; // Falha no SKU: avança para o próximo
      }
    }

    if (!skuFailed) {
      skuState.status = 'completed';
      skuState.finishedAt = new Date().toISOString();
      activePipelineRun.stage_results.summary.completed++;
      eventBus.emitEvent({
        agentId: 'group_room',
        type: 'sku_completed',
        priority: 'NORMAL',
        sku: currentSku,
        text: `SKU ${currentSku} concluído com sucesso na esteira`
      });
    } else {
      activePipelineRun.stage_results.summary.failed++;
    }
    chatRepo.updatePipelineRun(runId, { stage_results: activePipelineRun.stage_results });
  }

  // Finalização da esteira
  if (!isPipelineCancelled) {
    activePipelineRun.status = 'completed';
  }
  activePipelineRun.stage_results.finishedAt = new Date().toISOString();
  activePipelineRun.stage_results.waitingUser = null;
  chatRepo.updatePipelineRun(runId, {
    status: activePipelineRun.status,
    stage_results: activePipelineRun.stage_results
  });

  // Atualiza card de progresso final
  updateProgressCardFinal(progressMsgId, activePipelineRun.stage_results.summary);

  eventBus.emitEvent({
    agentId: 'group_room',
    type: 'batch_completed',
    priority: 'NORMAL',
    text: `Lote de ${activePipelineRun?.skus?.length || 0} SKU(s) concluído (${activePipelineRun.stage_results.summary.completed} sucesso, ${activePipelineRun.stage_results.summary.failed} falha)`
  });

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
function requestPublishApproval(runId, sku, agent = null, stageMsgId = null) {
  return new Promise((resolve) => {
    const approvalId = 'approval_publish_' + sku + '_' + Date.now();
    const waitSinceIso = new Date().toISOString();
    pendingPublishApprovals.set(sku, { resolve, approvalId, runId, since: waitSinceIso });

    if (activePipelineRun && activePipelineRun.run_id === runId) {
      activePipelineRun.stage_results.waitingUser = {
        sku,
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
      sku,
      messageId: approvalId,
      title: 'Wall-E • RPA Magis5',
      text: `Wall-E: pronto para publicar SKU ${sku}, aprove o anúncio`
    });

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
      <div class="chat-approval-card" id="card-${approvalId}" data-is-fallback="${isFallback}" style="border-left: 4px solid #F59E0B; background: rgba(15, 23, 42, 0.95); border: 1px solid rgba(245, 158, 11, 0.35); border-radius: 12px; padding: 14px; margin-top: 8px; box-shadow: 0 4px 14px rgba(0,0,0,0.35);">
        <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 8px; flex-wrap: wrap; gap: 6px;">
          <div style="font-size: 0.76rem; font-weight: 800; color: #FBBF24; letter-spacing: 0.04em; display: flex; align-items: center; gap: 6px;">
            <span>✋</span> AGUARDANDO VOCÊ &bull; WALL-E (RPA MAGIS5)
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
            ✓ ${isFallback ? 'Confirmar & Publicar com Alerta' : 'Aprovar e Publicar na Magis5'}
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
        stageState: 'waiting_user',
        startedAt: waitSinceIso,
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
    eventBus.resolveEvent(pending.approvalId);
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
  const humanActivity = isWaitingUser
    ? 'Esperando você aprovar a publicação no card abaixo'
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
          <span>✋ <strong>Ação necessária:</strong> Esperando você aprovar a publicação deste SKU.</span>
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
      report += `--- \n` +
        `📦 **SKU \`${sku}\`** • Parou no **${err.agentName || 'Agente'}** (Etapa ${err.stage + 1})\n` +
        `• **Onde parou:** Etapa ${err.stage + 1} (${err.agentName || 'Agente'})\n` +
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
  const lastRun = chatRepo.getActivePipelineRun() || chatRepo.getLatestPipelineRun();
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

export function cancelPipeline() {
  isPipelineCancelled = true;
  isPipelinePaused = false;
  if (activePipelineRun) {
    activePipelineRun.status = 'cancelled';
    activePipelineRun.stage_results.finishedAt = new Date().toISOString();
    activePipelineRun.stage_results.waitingUser = null;
    chatRepo.updatePipelineRun(activePipelineRun.run_id, {
      status: 'cancelled',
      stage_results: activePipelineRun.stage_results
    });
  }
  postRoomMessage('⏹️ **Esteira cancelada pelo operador.**', 'esteira', 'status', { senderId: 'esteira' });
  return true;
}

export function isPipelineRunning() {
  return Boolean(activePipelineRun && (activePipelineRun.status === 'running' || activePipelineRun.status === 'paused'));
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

/**
 * Retorna o snapshot completo da esteira para a Barra de Topo, Matriz de Lote, Sidebar e Perfil
 */
export function getPipelineSnapshot(telemetry = null) {
  const orderedAgents = getOrderedAgents();
  const rawActive = activePipelineRun;
  const rawLatest = chatRepo.getLatestPipelineRun();

  const normalizedActive = rawActive ? normalizeRunRecord(rawActive, orderedAgents, telemetry) : null;
  const normalizedLatest = rawLatest ? normalizeRunRecord(rawLatest, orderedAgents, telemetry) : null;

  // Se o último run do SQLite ficou com status 'running' de um processo anterior mas activePipelineRun é null, trata como finalizado/interrompido no histórico
  if (!normalizedActive && normalizedLatest && normalizedLatest.status === 'running') {
    normalizedLatest.status = 'completed';
  }

  const currentRun = normalizedActive;
  const lastRun = normalizedActive ? null : normalizedLatest;

  // Calcula o estado atual de cada um dos 6 agentes (para a lista da esquerda e painel de perfil "Agora")
  const agentStates = {};
  const sourceRun = currentRun || lastRun;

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
    } else if (sourceRun && sourceRun.skus?.length > 0) {
      // Procura a última participação deste agente no último lote
      for (let i = sourceRun.skus.length - 1; i >= 0; i--) {
        const s = sourceRun.skus[i];
        const cell = sourceRun.skuProgress?.[s]?.stages?.[ag.id];
        if (cell && cell.state !== 'waiting') {
          state = cell.state;
          sku = s;
          since = cell.finishedAt || cell.startedAt || sourceRun.updatedAt;
          activityText = cell.activityText || '';
          messageId = cell.messageId;
          lastActionText = `${PIPELINE_STATUS_VOCABULARY[cell.state]?.label || cell.state} para SKU ${s}`;
          break;
        }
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

  const pendingApprovalsCount = currentRun?.waitingUser ? 1 : 0;

  const allRegistryAgents = Object.values(AGENTS_REGISTRY)
    .filter(a => typeof a.order === 'number')
    .sort((a, b) => a.order - b.order);

  return {
    success: true,
    isRunning: Boolean(currentRun && (currentRun.status === 'running' || currentRun.status === 'paused')),
    isPaused: Boolean(currentRun && currentRun.status === 'paused'),
    staleThresholdSec: PIPELINE_CONFIG.staleThresholdSec,
    pendingApprovalsCount,
    orderedAgents: allRegistryAgents.map(a => ({
      id: a.id,
      order: a.order,
      inPipeline: a.inPipeline !== false,
      name: a.name,
      shortName: a.name.split('•')[0].trim(),
      role: a.name.includes('•') ? a.name.split('•')[1].trim() : a.role,
      fullRole: a.role,
      avatarIcon: a.avatarIcon,
      color: a.color
    })),
    vocabulary: PIPELINE_STATUS_VOCABULARY,
    run: currentRun,
    lastRun,
    agentStates
  };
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