import { chromium } from "playwright";
import { getAuthenticatedContext } from "./src/auth.mjs";

async function check() {
  const browser = await chromium.launch({ headless: true });
  try {
    const { page } = await getAuthenticatedContext(browser);
    await page.goto("https://app.magis5.com.br/v2/admin/product/variations/consult.php", { waitUntil: "networkidle" });
    
    const card = page.locator('div:has-text("FUSION142")').filter({ hasText: "SKU Principal" }).first();
    const text = await card.innerText();
    console.log("TEXTO DO CARD FUSION142:\n" + text);
    
    // Procura qualquer mensagem de erro ou badge dentro do card
    const badges = await card.locator('span, div, a').evaluateAll(els => els.map(e => e.innerText.trim()).filter(Boolean));
    console.log("BADGES / TEXTOS DO CARD:", JSON.stringify([...new Set(badges)]));

  } finally {
    await browser.close();
  }
}
check();
