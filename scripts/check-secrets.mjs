#!/usr/bin/env node
/**
 * scripts/check-secrets.mjs
 * Varre o repositório em busca de padrões de segredos literais no código.
 * Zero dependências externas.
 * Saída exibe APENAS arquivo, linha e tipo de padrão — NUNCA o valor encontrado.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  'browser_profile',
  'browser_profile_shopee',
  '.thumb_cache',
  'downloads',
  'screenshots',
  'uploads',
  'bin',
  '.vercel',
  '.system_generated',
  '.agents',
  'data',
  'scratch',
]);

const IGNORED_FILES = new Set([
  'package-lock.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  '.env',
  '.env.local',
  '.env.production',
  '.env.development',
  '.env.example',
]);

const TEXT_EXTENSIONS = new Set([
  '.mjs',
  '.js',
  '.cjs',
  '.ts',
  '.tsx',
  '.jsx',
  '.json',
  '.html',
  '.css',
  '.md',
  '.bat',
  '.sh',
  '.ps1',
  '.yml',
  '.yaml',
]);

// Padrões de detecção de segredos literais (nunca imprime o match)
const SECRET_PATTERNS = [
  {
    id: 'LITERAL_PASSWORD_ASSIGNMENT',
    description: 'Atribuição literal de senha/credencial (PASS / PASSWORD / SECRET)',
    regex: /\b(?:const|let|var)\s+(?:PASS|PASSWORD|SHOPEE_PASS|MAGIS5_PASSWORD|SANKHYA_PASSWORD|API_SECRET)\s*=\s*['"`][^'"`\s]{4,}['"`]/i,
    allowIf: (line) => /process\.env|sua_senha|example|placeholder|YOUR_/i.test(line),
  },
  {
    id: 'OBJECT_PASSWORD_LITERAL',
    description: 'Propriedade password/senha com valor literal fixo',
    regex: /\b(?:password|passwd|senha)\s*:\s*['"`][^'"`\s]{6,}['"`]/i,
    allowIf: (line) => /process\.env|sua_senha|example|placeholder|\*{3,}/i.test(line),
  },
  {
    id: 'SHOPEE_SESSION_COOKIE',
    description: 'Cookie de sessão Shopee literal (SPC_EC / SPC_ST / SPC_F / SPC_U / SPC_STK / SPC_R_T_ID)',
    regex: /\bSPC_(?:EC|ST|F|U|STK|R_T_ID|R_T_IV|T_ID|T_IV|SI|CDS)\s*=\s*[A-Za-z0-9+/=._"-]{8,}/,
  },
  {
    id: 'GOOGLE_API_KEY',
    description: 'Chave de API Google / Gemini literal (AIza...)',
    regex: /\bAIza[0-9A-Za-z_-]{35}\b/,
  },
  {
    id: 'GROQ_API_KEY',
    description: 'Chave de API Groq literal (gsk_...)',
    regex: /\bgsk_[0-9A-Za-z]{20,}\b/,
  },
  {
    id: 'JWT_TOKEN',
    description: 'Token JWT literal (eyJ...)',
    regex: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/,
  },
  {
    id: 'PRIVATE_KEY',
    description: 'Chave privada PEM/RSA/EC/OPENSSH literal',
    regex: /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  },
  {
    id: 'GITHUB_PAT',
    description: 'Token pessoal GitHub (ghp_/github_pat_)',
    regex: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b|\bgithub_pat_[A-Za-z0-9_]{20,}\b/,
  },
  {
    id: 'OPENAI_API_KEY',
    description: 'Chave de API OpenAI/Anthropic literal (sk-...)',
    regex: /\bsk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{20,}\b/,
  },
  {
    id: 'POSTGRES_URI',
    description: 'String de conexão PostgreSQL com senha embutida',
    regex: /postgres(?:ql)?:\/\/[^:\s'"]+:[^@\s'"]+@/i,
  },
  {
    id: 'NGROK_TOKEN',
    description: 'Authtoken Ngrok literal',
    regex: /\b2[a-zA-Z0-9]{25,}_[a-zA-Z0-9]{15,}\b/,
  },
];

function shouldScanFile(filePath, fileName) {
  if (IGNORED_FILES.has(fileName)) return false;
  if (fileName.startsWith('.env')) return false;
  if (/^session.*\.json$/i.test(fileName) || /^cookies.*\.json$/i.test(fileName)) return false;
  // Ignorar o próprio scanner para evitar falso positivo em comentários/regexes
  if (path.resolve(filePath) === path.resolve(__filename)) return false;
  const ext = path.extname(fileName).toLowerCase();
  return TEXT_EXTENSIONS.has(ext);
}

function walkDirectory(dir, findings) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (IGNORED_DIRS.has(entry.name) || entry.name.endsWith('_profile')) continue;
      walkDirectory(path.join(dir, entry.name), findings);
    } else if (entry.isFile()) {
      const fullPath = path.join(dir, entry.name);
      if (!shouldScanFile(fullPath, entry.name)) continue;
      scanFile(fullPath, findings);
    }
  }
}

function scanFile(fullPath, findings) {
  let content;
  try {
    const stat = fs.statSync(fullPath);
    if (stat.size > 5 * 1024 * 1024) return; // Ignora arquivos > 5 MB
    content = fs.readFileSync(fullPath, 'utf8');
  } catch {
    return;
  }

  const lines = content.split(/\r?\n/);
  const relPath = path.relative(ROOT_DIR, fullPath).replace(/\\/g, '/');

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line || line.length > 20000) continue;

    for (const rule of SECRET_PATTERNS) {
      if (rule.regex.test(line)) {
        if (rule.allowIf && rule.allowIf(line)) continue;
        findings.push({
          file: relPath,
          line: i + 1,
          ruleId: rule.id,
          description: rule.description,
        });
      }
    }
  }
}

const findings = [];
walkDirectory(ROOT_DIR, findings);

for (const relMonitor of [
  'scratch/cancelamento_negado_monitor.mjs',
  'scratch/pedidos_atrasados_monitor.mjs',
]) {
  const fullMonitor = path.join(ROOT_DIR, relMonitor);
  if (fs.existsSync(fullMonitor)) {
    scanFile(fullMonitor, findings);
  }
}

if (findings.length > 0) {
  console.error(`❌ [check:secrets] Foram encontrados ${findings.length} possível(is) segredo(s) literal(is) no repositório:`);
  for (const f of findings) {
    console.error(`  - ${f.file}:${f.line} [${f.ruleId}] (${f.description})`);
  }
  process.exit(1);
} else {
  console.log('✅ [check:secrets] Nenhum segredo literal encontrado no repositório (exit 0).');
  process.exit(0);
}
