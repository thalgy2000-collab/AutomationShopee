import { existsSync, readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import {
  MAGIS5_LOGIN_URL,
  MAGIS5_BASE_URL,
  MAGIS5_EMAIL,
  MAGIS5_PASSWORD,
  SESSION_FILE,
  HEADLESS,
  NAVIGATION_TIMEOUT_MS,
  ACTION_TIMEOUT_MS,
} from "./config.mjs";

const NON_AUTH_COOKIE_RE = /^(?:_ga|_gid|cw_|_chatwoot|_grecaptcha)/i;

/**
 * Inspeciona localmente a validade do cookie de sessão da Magis5 (`session.json`)
 * sem abrir o navegador, evitando bloqueio em login headless com reCAPTCHA.
 *
 * @param {string} [sessionPath]
 * @param {number} [nowMs]
 */
export function inspectMagis5Session(sessionPath = SESSION_FILE, nowMs = Date.now()) {
  if (!existsSync(sessionPath)) {
    return {
      valid: false,
      status: "missing",
      expiringSoon: false,
      reason: "Arquivo session.json da Magis5 não encontrado. Execute Login_Magis5.bat para autenticar.",
      warning: null,
      expiresAt: null,
      remainingMinutes: 0,
      cookieName: null,
      filePath: sessionPath,
    };
  }

  let sessionData;
  try {
    sessionData = JSON.parse(readFileSync(sessionPath, "utf8"));
  } catch {
    return {
      valid: false,
      status: "invalid",
      expiringSoon: false,
      reason: "Arquivo session.json da Magis5 está corrompido. Execute Login_Magis5.bat para renovar.",
      warning: null,
      expiresAt: null,
      remainingMinutes: 0,
      cookieName: null,
      filePath: sessionPath,
    };
  }

  const cookies = Array.isArray(sessionData?.cookies) ? sessionData.cookies : [];
  const isAuthName = (c) => !NON_AUTH_COOKIE_RE.test(String(c?.name || "").trim());

  let authCookies = cookies.filter((c) => {
    const dom = String(c?.domain || "").toLowerCase().replace(/^\./, "");
    return dom === "app.magis5.com.br" && isAuthName(c);
  });

  if (authCookies.length === 0) {
    authCookies = cookies.filter((c) => {
      const dom = String(c?.domain || "").toLowerCase().replace(/^\./, "");
      return (dom === "magis5.com.br" || dom.endsWith(".magis5.com.br")) && isAuthName(c);
    });
  }

  if (authCookies.length === 0) {
    return {
      valid: false,
      status: "missing_auth_cookie",
      expiringSoon: false,
      reason: "Cookie de autenticação da Magis5 ausente em session.json. Execute Login_Magis5.bat para renovar.",
      warning: null,
      expiresAt: null,
      remainingMinutes: 0,
      cookieName: null,
      filePath: sessionPath,
    };
  }

  const expiringCookies = authCookies.filter((c) => typeof c?.expires === "number" && c.expires > 0);
  if (expiringCookies.length === 0) {
    return {
      valid: true,
      status: "valid",
      expiringSoon: false,
      reason: null,
      warning: null,
      expiresAt: null,
      remainingMinutes: null,
      cookieName: authCookies[0].name,
      filePath: sessionPath,
    };
  }

  const minCookie = expiringCookies.reduce((a, b) => (a.expires <= b.expires ? a : b));
  const expiresMs = minCookie.expires * 1000;
  const remainingMs = expiresMs - nowMs;
  const remainingMinutes = Math.round(remainingMs / 60000);
  const expiresAt = new Date(expiresMs).toISOString();
  const expiresAtBr = new Date(expiresMs).toLocaleString("pt-BR");

  if (remainingMs <= 0) {
    return {
      valid: false,
      status: "expired",
      expiringSoon: false,
      reason: `Sessão da Magis5 expirada em ${expiresAtBr}. Execute Login_Magis5.bat para renovar antes de rodar o Wall-E.`,
      warning: null,
      expiresAt,
      remainingMinutes: Math.min(0, remainingMinutes),
      cookieName: minCookie.name,
      filePath: sessionPath,
    };
  }

  if (remainingMinutes <= 30) {
    return {
      valid: true,
      status: "expiring_soon",
      expiringSoon: true,
      reason: null,
      warning: `Sessão da Magis5 expira em ${remainingMinutes} min (${expiresAtBr}). Recomenda-se renovar via Login_Magis5.bat.`,
      expiresAt,
      remainingMinutes,
      cookieName: minCookie.name,
      filePath: sessionPath,
    };
  }

  return {
    valid: true,
    status: "valid",
    expiringSoon: false,
    reason: null,
    warning: null,
    expiresAt,
    remainingMinutes,
    cookieName: minCookie.name,
    filePath: sessionPath,
  };
}

/**
 * Obtém ou cria um contexto de navegador autenticado na Magis5.
 * Reutiliza `session.json` se existir para economizar tempo e evitar rate-limit.
 *
 * @param {import('playwright').Browser} browser
 * @param {{ headed?: boolean }} [options]
 * @returns {Promise<{ context: import('playwright').BrowserContext, page: import('playwright').Page }>}
 */
export async function getAuthenticatedContext(browser, options = {}) {
  const headed = options?.headed !== undefined ? Boolean(options.headed) : !HEADLESS;

  if (!headed) {
    const preCheck = inspectMagis5Session(SESSION_FILE);
    if (!preCheck.valid) {
      console.error(`❌ [MAGIS5_SESSION_EXPIRED] ${preCheck.reason}`);
      throw new Error(`[MAGIS5_SESSION_EXPIRED] ${preCheck.reason}`);
    }
  }

  const hasSession = existsSync(SESSION_FILE);

  let context;
  if (hasSession) {
    try {
      context = await browser.newContext({ storageState: SESSION_FILE });
      const page = await context.newPage();
      page.setDefaultTimeout(ACTION_TIMEOUT_MS);
      page.setDefaultNavigationTimeout(NAVIGATION_TIMEOUT_MS);

      // Testa se a sessão ainda está ativa navegando para a tela de produtos
      let isUnauthorized = false;
      page.on("response", (res) => {
        if (res.status() === 401 && res.url().includes("magis5.com.br")) {
          isUnauthorized = true;
        }
      });

      await page.goto("https://app.magis5.com.br/v2/admin/product/variations/variation.php", { waitUntil: "networkidle" });
      const currentUrl = page.url();

      if (!isUnauthorized && !currentUrl.includes("login") && !currentUrl.includes("autenticacao")) {
        console.log("🔑 Sessão existente reutilizada com sucesso (session.json).");
        return { context, page };
      }
      console.log("⚠️ Sessão salva expirada ou retornou 401. Realizando novo login...");
      await page.close();
      await context.close();

      if (!headed) {
        const msg =
          "[MAGIS5_SESSION_EXPIRED] Sessão da Magis5 expirada ou recusada (401/login). O login headless é bloqueado pelo reCAPTCHA — execute Login_Magis5.bat para renovar agent3-rpa-magis5/session.json.";
        console.error(`❌ ${msg}`);
        throw new Error(msg);
      }
    } catch (err) {
      if (err?.message?.includes("[MAGIS5_SESSION_EXPIRED]")) {
        throw err;
      }
      console.log(`⚠️ Falha ao reutilizar sessão: ${err.message}. Criando nova...`);
    }
  }

  // Cria novo contexto e realiza login
  context = await browser.newContext();
  const page = await context.newPage();
  page.setDefaultTimeout(ACTION_TIMEOUT_MS);
  page.setDefaultNavigationTimeout(NAVIGATION_TIMEOUT_MS);

  if (!MAGIS5_EMAIL || !MAGIS5_PASSWORD) {
    console.log("\n⚠️ Credenciais da Magis5 não encontradas no arquivo .env.");
    console.log("👉 Por favor, faça login manualmente na janela do navegador que se abriu.");
    console.log("⏳ Aguardando autenticação manual (você tem até 5 minutos para logar)...");
    
    page.setDefaultTimeout(300000);
    await page.goto(MAGIS5_LOGIN_URL, { waitUntil: "domcontentloaded" });
    
    // Aguarda até 5 minutos para o usuário logar e a URL mudar
    await page.waitForURL((url) => !url.href.includes("/login"), { timeout: 300000 });

    // Aguarda carregar o painel
    await page.waitForLoadState("domcontentloaded").catch(() => {});
    await page.waitForTimeout(2000);
    await context.storageState({ path: SESSION_FILE });
    console.log(`\n✅ Login manual concluído com sucesso! Sessão salva em: ${SESSION_FILE}`);
    
    // Restaura timeouts normais
    page.setDefaultTimeout(ACTION_TIMEOUT_MS);
    return { context, page };
  }

  console.log(`🔐 Acessando tela de login: ${MAGIS5_LOGIN_URL}`);
  await page.goto(MAGIS5_LOGIN_URL, { waitUntil: "networkidle" });

  const emailInput = page.locator('#login, input[type="email"], input[name="username"], input[name="email"], input[placeholder*="Email"]').first();
  const passInput = page.locator('#password, input[type="password"], input[name="password"], input[placeholder*="Senha"]').first();
  const submitBtn = page.locator('#kt_login_signin_submit, button[type="submit"]:has-text("Entrar"), button:has-text("Entrar")').first();

  await emailInput.waitFor({ state: "visible", timeout: ACTION_TIMEOUT_MS });
  await emailInput.fill(MAGIS5_EMAIL);

  await passInput.waitFor({ state: "visible", timeout: ACTION_TIMEOUT_MS });
  await passInput.fill(MAGIS5_PASSWORD);

  console.log("Submetendo formulário de login...");
  await submitBtn.click();

  // Aguarda confirmação de saída da página de login e entrada no dashboard
  await page.waitForURL(
    (url) => !url.href.includes("autenticacao") && !url.href.includes("login.php"),
    { timeout: NAVIGATION_TIMEOUT_MS }
  );

  await page.waitForLoadState("domcontentloaded").catch(() => {});
  await page.waitForTimeout(2000);

  // Salva o estado da sessão para próximos usos
  await context.storageState({ path: SESSION_FILE });
  console.log(`✅ Login concluído e sessão salva em: ${SESSION_FILE}`);

  return { context, page };
}
