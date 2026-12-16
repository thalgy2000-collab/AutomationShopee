/**
 * agent2-enricher/validators.mjs
 * Validadores estritos de entrada e contenção de caminhos para o servidor HTTP.
 * Nenhuma mensagem de erro ecoa o valor recebido do cliente.
 */

import path from 'node:path';

export class ValidationError extends Error {
  constructor(message = 'Parâmetro de entrada inválido.') {
    super(message);
    this.name = 'ValidationError';
    this.statusCode = 400;
  }
}

const SKU_REGEX = /^[A-Za-z0-9_-]{1,40}$/;
const COLLECTION_REGEX = /^[A-Za-zÀ-ÖØ-öø-ÿ0-9 -]{1,60}$/;
const COLOR_HEX_REGEX = /^#?[0-9A-Fa-f]{6}$/;
const FILTER_FULL_ENUM = new Set(['all', 'full', 'standard']);
const ALLOWED_AGENTS = new Set([
  'agent0',
  'agent1',
  'agent2',
  'agent3',
  'agent4',
  'sync-report',
]);
const ALLOWED_CHANNELS = new Set(['matriz', 'filial', 'all', 'ambos']);
const ALLOWED_AGENT1_SOURCES = new Set(['auto', 'shopify', 'mercadolivre', 'ml']);
const SAFE_ID_LIST_REGEX = /^[A-Za-z0-9_,\s-]{1,500}$/;
const SAFE_MODEL_REGEX = /^[A-Za-z0-9._/-]{1,80}$/;
const SAFE_ACTION_REGEX = /^[A-Za-z0-9_-]{1,40}$/;

/**
 * Verifica se `targetPath` está estritamente contido dentro de `baseDir` usando `path.relative`.
 * Se `allowBaseItself` for true, permite que `targetPath` seja o próprio `baseDir`.
 */
export function isPathContained(baseDir, targetPath, allowBaseItself = false) {
  if (!baseDir || !targetPath || typeof targetPath !== 'string') return false;
  if (targetPath.includes('\0')) return false;
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(targetPath);
  const rel = path.relative(resolvedBase, resolvedTarget);
  if (rel === '') return Boolean(allowBaseItself);
  if (rel.startsWith('..') || path.isAbsolute(rel)) return false;
  return true;
}

/**
 * Resolve `subPath` dentro de `baseDir` e retorna o caminho absoluto se contido, ou `null` caso contrário.
 */
export function resolveContainedPath(baseDir, subPath, allowBaseItself = false) {
  if (typeof subPath !== 'string' || subPath.includes('\0')) return null;
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, subPath);
  if (!isPathContained(resolvedBase, resolvedTarget, allowBaseItself)) {
    return null;
  }
  return resolvedTarget;
}

export function validateSku(value) {
  if (typeof value !== 'string') {
    throw new ValidationError('SKU inválido.');
  }
  const trimmed = value.trim();
  if (!SKU_REGEX.test(trimmed)) {
    throw new ValidationError('SKU inválido.');
  }
  return trimmed;
}

export function validateSkus(value) {
  if (!Array.isArray(value) || value.length === 0 || value.length > 500) {
    throw new ValidationError('Lista de SKUs inválida (permitido de 1 a 500 itens).');
  }
  return value.map((item) => validateSku(item));
}

export function validateCollection(value) {
  if (typeof value !== 'string') {
    throw new ValidationError('Coleção inválida.');
  }
  const trimmed = value.trim();
  if (!COLLECTION_REGEX.test(trimmed)) {
    throw new ValidationError('Coleção inválida.');
  }
  return trimmed;
}

export function validateFilterFull(value) {
  if (typeof value !== 'string') {
    throw new ValidationError('Parâmetro filterFull inválido.');
  }
  const trimmed = value.trim().toLowerCase();
  if (!FILTER_FULL_ENUM.has(trimmed)) {
    throw new ValidationError('Parâmetro filterFull inválido.');
  }
  return trimmed;
}

export function validateColor(value) {
  if (typeof value !== 'string') {
    throw new ValidationError('Parâmetro color inválido.');
  }
  const trimmed = value.trim();
  if (trimmed.toUpperCase() === 'TODAS') return 'TODAS';
  if (!COLOR_HEX_REGEX.test(trimmed)) {
    throw new ValidationError('Parâmetro color inválido.');
  }
  return trimmed.startsWith('#') ? trimmed.toUpperCase() : `#${trimmed.toUpperCase()}`;
}

export function validatePositiveInt(value, fieldName = 'limite') {
  const num = typeof value === 'number' ? value : Number(String(value).trim());
  if (!Number.isInteger(num) || num < 1 || num > 1000) {
    throw new ValidationError(`Parâmetro ${fieldName} inválido (deve ser inteiro entre 1 e 1000).`);
  }
  return num;
}

export function validateInputFile(value, uploadsDir) {
  if (typeof value !== 'string' || !value.trim() || value.includes('\0')) {
    throw new ValidationError('Arquivo de entrada inválido.');
  }
  const resolvedBase = path.resolve(uploadsDir);
  const raw = value.trim();
  const resolvedTarget = path.isAbsolute(raw)
    ? path.resolve(raw)
    : path.resolve(resolvedBase, raw);

  if (!isPathContained(resolvedBase, resolvedTarget, false)) {
    throw new ValidationError('Arquivo de entrada fora do diretório permitido.');
  }

  const ext = path.extname(resolvedTarget).toLowerCase();
  if (!['.xls', '.xlsx', '.csv'].includes(ext)) {
    throw new ValidationError('Extensão de arquivo de entrada não permitida.');
  }
  return resolvedTarget;
}

export function validateAgentOptions(agentId, rawOptions = {}, uploadsDir) {
  if (typeof agentId !== 'string' || !ALLOWED_AGENTS.has(agentId)) {
    throw new ValidationError('Identificador de agente inválido.');
  }
  if (!rawOptions || typeof rawOptions !== 'object' || Array.isArray(rawOptions)) {
    throw new ValidationError('Opções de execução inválidas.');
  }

  const sanitized = {};

  if (rawOptions.fromPipeline !== undefined) {
    sanitized.fromPipeline = Boolean(rawOptions.fromPipeline);
  }

  if (rawOptions.sku !== undefined && rawOptions.sku !== null && rawOptions.sku !== '') {
    // Suporta lista separada por vírgula se enviado em string para agent1, validando cada item
    if (typeof rawOptions.sku === 'string' && rawOptions.sku.includes(',')) {
      const parts = rawOptions.sku.split(',').map((s) => s.trim()).filter(Boolean);
      const validParts = validateSkus(parts);
      sanitized.sku = validParts.join(',');
    } else {
      sanitized.sku = validateSku(rawOptions.sku);
    }
  }

  if (rawOptions.skus !== undefined && rawOptions.skus !== null) {
    sanitized.skus = validateSkus(rawOptions.skus);
  }

  if (rawOptions.collection !== undefined && rawOptions.collection !== null && rawOptions.collection !== '') {
    sanitized.collection = validateCollection(rawOptions.collection);
  }

  if (rawOptions.filterFull !== undefined && rawOptions.filterFull !== null && rawOptions.filterFull !== '') {
    sanitized.filterFull = validateFilterFull(rawOptions.filterFull);
  }

  if (rawOptions.color !== undefined && rawOptions.color !== null && rawOptions.color !== '') {
    sanitized.color = validateColor(rawOptions.color);
  }

  if (rawOptions.limit !== undefined && rawOptions.limit !== null && rawOptions.limit !== '') {
    sanitized.limit = validatePositiveInt(rawOptions.limit, 'limit');
  }

  if (rawOptions.batch !== undefined && rawOptions.batch !== null && rawOptions.batch !== '') {
    sanitized.batch = validatePositiveInt(rawOptions.batch, 'batch');
  }

  if (rawOptions.variations !== undefined && rawOptions.variations !== null && rawOptions.variations !== '') {
    const v = validatePositiveInt(rawOptions.variations, 'variations');
    if (v > 4) {
      throw new ValidationError('Parâmetro variations inválido (máximo 4 por SKU).');
    }
    sanitized.variations = v;
  }

  if (rawOptions.maxImages !== undefined && rawOptions.maxImages !== null && rawOptions.maxImages !== '') {
    sanitized.maxImages = validatePositiveInt(rawOptions.maxImages, 'maxImages');
  }

  if (rawOptions.inputFile !== undefined && rawOptions.inputFile !== null && rawOptions.inputFile !== '') {
    sanitized.inputFile = validateInputFile(rawOptions.inputFile, uploadsDir);
  }

  if (rawOptions.action !== undefined && rawOptions.action !== null && rawOptions.action !== '') {
    if (typeof rawOptions.action !== 'string' || !SAFE_ACTION_REGEX.test(rawOptions.action.trim())) {
      throw new ValidationError('Parâmetro action inválido.');
    }
    sanitized.action = rawOptions.action.trim();
  }

  if (rawOptions.profile !== undefined && rawOptions.profile !== null && rawOptions.profile !== '') {
    if (typeof rawOptions.profile !== 'string' || !SAFE_ACTION_REGEX.test(rawOptions.profile.trim())) {
      throw new ValidationError('Parâmetro profile inválido.');
    }
    sanitized.profile = rawOptions.profile.trim();
  }

  if (rawOptions.mode !== undefined && rawOptions.mode !== null && rawOptions.mode !== '') {
    if (typeof rawOptions.mode !== 'string' || !SAFE_ACTION_REGEX.test(rawOptions.mode.trim())) {
      throw new ValidationError('Parâmetro mode inválido.');
    }
    sanitized.mode = rawOptions.mode.trim();
  }

  if (rawOptions.model !== undefined && rawOptions.model !== null && rawOptions.model !== '') {
    if (typeof rawOptions.model !== 'string' || !SAFE_MODEL_REGEX.test(rawOptions.model.trim())) {
      throw new ValidationError('Modelo inválido.');
    }
    sanitized.model = rawOptions.model.trim();
  }

  if (rawOptions.channel !== undefined && rawOptions.channel !== null && rawOptions.channel !== '') {
    const ch = String(rawOptions.channel).trim().toLowerCase();
    if (!ALLOWED_CHANNELS.has(ch)) {
      throw new ValidationError('Canal inválido.');
    }
    sanitized.channel = ch;
  }

  const rawSourceOpt = rawOptions.fonte ?? rawOptions.source;
  if (rawSourceOpt !== undefined && rawSourceOpt !== null && rawSourceOpt !== '') {
    const srcNorm = String(rawSourceOpt).trim().toLowerCase();
    if (!ALLOWED_AGENT1_SOURCES.has(srcNorm)) {
      throw new ValidationError('Parâmetro fonte inválido (use auto, shopify ou mercadolivre).');
    }
    sanitized.fonte = srcNorm === 'ml' ? 'mercadolivre' : srcNorm;
  }

  if (rawOptions.ids !== undefined && rawOptions.ids !== null && rawOptions.ids !== '') {
    if (typeof rawOptions.ids !== 'string' || !SAFE_ID_LIST_REGEX.test(rawOptions.ids.trim())) {
      throw new ValidationError('Parâmetro ids inválido.');
    }
    sanitized.ids = rawOptions.ids.trim();
  }

  if (rawOptions.single !== undefined && rawOptions.single !== null && rawOptions.single !== '') {
    if (typeof rawOptions.single === 'string' && rawOptions.single.includes(',')) {
      if (!SAFE_ID_LIST_REGEX.test(rawOptions.single.trim())) {
        throw new ValidationError('Parâmetro single inválido.');
      }
      sanitized.single = rawOptions.single.trim();
    } else {
      sanitized.single = validateSku(rawOptions.single);
    }
  }

  if (rawOptions.stockTypes !== undefined && rawOptions.stockTypes !== null) {
    if (typeof rawOptions.stockTypes !== 'object' || Array.isArray(rawOptions.stockTypes)) {
      throw new ValidationError('Parâmetro stockTypes inválido.');
    }
    const cleanStockTypes = {};
    for (const [k, v] of Object.entries(rawOptions.stockTypes)) {
      const cleanKey = String(k || '').trim().toUpperCase();
      const cleanVal = String(v || '')
        .trim()
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '');
      if (
        cleanKey &&
        (cleanKey === '*' || cleanKey === 'ALL' || SKU_REGEX.test(cleanKey)) &&
        (cleanVal === 'revenda' || cleanVal === 'fabricacao')
      ) {
        cleanStockTypes[cleanKey] = cleanVal;
      } else {
        throw new ValidationError('Valor inválido em stockTypes (use "revenda" ou "fabricacao").');
      }
    }
    sanitized.stockTypes = cleanStockTypes;
  }

  // Flags booleanas
  for (const flag of [
    'retryErrors',
    'forceExtract',
    'force',
    'fixDrafts',
    'onlyFusion',
    'headed',
    'publish',
    'dryRun',
    'headless',
    'rpa',
    'sync',
    'import',
    'all',
    'lastAgent3',
    'restore',
    'reframe',
    'forceAsk',
    'skipDownload',
    'skipReport',
    'onlySharp',
    'disableMercadoLivre',
    'semMercadoLivre',
  ]) {
    if (rawOptions[flag] !== undefined) {
      sanitized[flag] = Boolean(rawOptions[flag]);
    }
  }

  return sanitized;
}

export function validateOpenFolderParam(folderParam, { uploadsDir, produtosDir, downloadsDir }) {
  if (folderParam === undefined || folderParam === null || folderParam === '' || folderParam === 'downloads') {
    return path.resolve(downloadsDir);
  }
  if (folderParam === 'uploads') {
    return path.resolve(uploadsDir);
  }
  if (folderParam === 'produtos') {
    return path.resolve(produtosDir);
  }
  if (typeof folderParam === 'string' && SKU_REGEX.test(folderParam.trim())) {
    const candidate = resolveContainedPath(downloadsDir, folderParam.trim(), false);
    if (candidate) return candidate;
  }
  throw new ValidationError('Pasta solicitada inválida ou não permitida.');
}
