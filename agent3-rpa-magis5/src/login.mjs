/**
 * login.mjs — Login Manual Assistido para renovar `session.json` da Magis5.
 * Abre navegador visível para superar verificação CAPTCHA/anti-bot e salva cookies httpOnly + localStorage.
 */

import { chromium } from "playwright";
import { MAGIS5_LOGIN_URL, SESSION_FILE } from "./config.mjs";

async function launchVisibleBrowser() {
  const launchOpts = {
    headless: false,
    ignoreDefaultArgs: ["--enable-automation"],
    args: ["--disable-blink-features=AutomationControlled", "--start-maximized"],
  };
  try {
    return await chromium.launch({ ...launchOpts, channel: "chrome" });
  } catch {
    return await chromium.launch(launchOpts);
  }
}

async function main() {
  const browser = await launchVisibleBrowser();
  try {
    const context = await browser.newContext({ viewport: null });
    const page = await context.newPage();

    console.log("🔐 Abrindo tela de login da Magis5:", MAGIS5_LOGIN_URL);
    await page.goto(MAGIS5_LOGIN_URL, { waitUntil: "domcontentloaded", timeout: 45000 });

    console.log("👉 Faça o login e conclua o CAPTCHA na janela aberta (limite: 5 minutos)...");
    await page.waitForURL(
      (url) =>
        url.href.includes("app.magis5.com.br") &&
        !url.href.includes("autenticacao") &&
        !url.href.includes("login.php"),
      { timeout: 300000 }
    );

    await page.waitForLoadState("domcontentloaded").catch(() => {});
    await page.waitForTimeout(2500);
    await context.storageState({ path: SESSION_FILE });
    console.log(`✅ Sessão da Magis5 renovada e salva em: ${SESSION_FILE}`);
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error("❌ Erro no login da Magis5:", err.message);
  process.exit(1);
});
