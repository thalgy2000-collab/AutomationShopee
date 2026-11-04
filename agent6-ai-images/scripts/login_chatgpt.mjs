import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '../../agent3-rpa-magis5/node_modules/playwright/index.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const AGENT6_DIR = path.resolve(__dirname, '..');
const PROFILE_DIR = path.resolve(AGENT6_DIR, '.chatgpt_profile');

fs.mkdirSync(PROFILE_DIR, { recursive: true });

async function checkOrLogin() {
  console.log('=============================================================');
  console.log('🤖 AGENTE 6 — ASSISTENTE DE LOGIN CHATGPT WEB');
  console.log('=============================================================');
  console.log(`📁 Perfil persistente: ${PROFILE_DIR}`);
  console.log('🌐 Abrindo o navegador para verificar/realizar login no ChatGPT...');

  const context = await chromium.launchPersistentContext(PROFILE_DIR, {
    headless: false,
    viewport: { width: 1280, height: 800 },
    args: [
      '--disable-blink-features=AutomationControlled',
      '--start-maximized',
    ],
  });

  const page = context.pages()[0] || (await context.newPage());
  page.setDefaultTimeout(60000);

  try {
    await page.goto('https://chatgpt.com', { waitUntil: 'domcontentloaded' });
    console.log('Acessando https://chatgpt.com...');

    // Aguarda carregar ou detectar se já está logado
    console.log('Verificando se a sessão já está logada...');

    let isLoggedIn = false;
    const startWait = Date.now();
    const maxWaitMs = 180000; // 3 minutos para o usuário logar caso necessário

    while (Date.now() - startWait < maxWaitMs) {
      // Verifica seletores de usuário logado
      const hasPromptTextarea = await page.$('#prompt-textarea, textarea[placeholder*="Ask"], textarea[placeholder*="Pergunte"]');
      const hasNewChat = await page.$('a[href="/"], button[aria-label*="New chat"], button[aria-label*="Novo chat"]');
      const hasUserMenu = await page.$('button[data-testid="profile-button"], button[aria-label*="User menu"]');

      if (hasPromptTextarea || hasUserMenu || hasNewChat) {
        // Confirma que não está na tela de login/signup
        const hasLoginBtn = await page.$('button[data-testid="login-button"], a[href*="/login"]');
        if (!hasLoginBtn) {
          isLoggedIn = true;
          break;
        }
      }

      await page.waitForTimeout(2000);
    }

    if (isLoggedIn) {
      console.log('\n✅ Login confirmado com sucesso! A sessão está salva no perfil.');
      console.log('O robô do Agente 6 agora poderá usar essa sessão automaticamente.');
    } else {
      console.warn('\n⚠️ Tempo limite de espera atingido sem confirmação de login.');
    }
  } catch (err) {
    console.error('Erro durante a verificação de login:', err.message);
  } finally {
    console.log('Finalizando assistente de login...');
    await context.close();
  }
}

checkOrLogin();
