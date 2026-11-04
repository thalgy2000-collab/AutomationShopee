import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '../agent3-rpa-magis5/node_modules/playwright/index.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

// Carrega .env
const envPath = path.join(ROOT_DIR, '.env');
let panelToken = '';
if (fs.existsSync(envPath)) {
  const lines = fs.readFileSync(envPath, 'utf-8').split(/\r?\n/);
  for (const line of lines) {
    if (line.startsWith('PANEL_TOKEN=')) {
      panelToken = line.split('=')[1].trim();
    }
  }
}

const outDir = 'C:/Users/thalgy lino/.gemini/antigravity/brain/f5c0601f-d123-4a4b-a54b-b71957632929/screenshots';
fs.mkdirSync(outDir, { recursive: true });

async function run() {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
  });

  if (panelToken) {
    await context.addCookies([
      {
        name: 'panel_session',
        value: panelToken,
        domain: '127.0.0.1',
        path: '/',
        httpOnly: true,
      },
    ]);
  }

  // 1. Screenshot de ai-review.html exibindo a visão geral com todos os SKUs da Fase C
  const pageReview = await context.newPage();
  console.log('Navegando para ai-review.html...');
  await pageReview.goto('http://127.0.0.1:3000/ai-review.html', { waitUntil: 'networkidle' });
  await pageReview.waitForTimeout(3000);
  const reviewOut = path.join(outDir, 'fase_c_ai_review.png');
  await pageReview.screenshot({ path: reviewOut, fullPage: true });
  console.log(`Screenshot ai-review Fase C salvo em: ${reviewOut}`);
  await pageReview.close();

  // 2. Screenshot de painel.html
  const pagePainel = await context.newPage();
  console.log('Navegando para painel.html...');
  await pagePainel.goto('http://127.0.0.1:3000/painel.html', { waitUntil: 'networkidle' });
  await pagePainel.waitForTimeout(3000);
  const painelOut = path.join(outDir, 'fase_c_painel.png');
  await pagePainel.screenshot({ path: painelOut, fullPage: true });
  console.log(`Screenshot painel Fase C salvo em: ${painelOut}`);
  await pagePainel.close();

  await browser.close();
}

run().catch((err) => {
  console.error('Erro ao capturar screenshots da Fase C:', err);
  process.exit(1);
});
