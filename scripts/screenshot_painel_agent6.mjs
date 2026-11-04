import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '../agent3-rpa-magis5/node_modules/playwright/index.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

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
const outPath = path.join(outDir, 'fase_a_painel_agent6.png');

async function run() {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 960 },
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

  const page = await context.newPage();
  console.log('Navegando para http://127.0.0.1:3000/painel.html...');
  await page.goto('http://127.0.0.1:3000/painel.html', { waitUntil: 'networkidle' });

  // Seleciona o Agent 6 na lista lateral
  await page.waitForTimeout(2000);
  const agent6Item = await page.$('#wa-item-agent6');
  if (agent6Item) {
    await agent6Item.click();
    await page.waitForTimeout(1000);
  }

  await page.screenshot({ path: outPath });
  console.log(`Screenshot do painel salvo com sucesso em: ${outPath}`);

  await browser.close();
}

run().catch((err) => {
  console.error('Erro ao capturar screenshot do painel:', err);
  process.exit(1);
});
