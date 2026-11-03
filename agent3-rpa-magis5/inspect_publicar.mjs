import { chromium } from "playwright";
import { getAuthenticatedContext } from "./src/auth.mjs";

async function inspect() {
  const browser = await chromium.launch({ headless: true });
  try {
    const { page } = await getAuthenticatedContext(browser);
    await page.goto("https://app.magis5.com.br/v2/admin/product/variations/consult.php", { waitUntil: "networkidle" });
    
    // Procura todos os botões ou links que contenham "Publicar"
    const buttons = await page.locator('button:has-text("Publicar"), a:has-text("Publicar")').evaluateAll(els => els.map(el => {
      // Sobe até encontrar o container do card
      let container = el.parentElement;
      for (let i = 0; i < 6; i++) {
        if (!container) break;
        if (container.innerText && container.innerText.includes("SKU Principal")) break;
        container = container.parentElement;
      }
      return {
        tag: el.tagName,
        id: el.id,
        className: el.className,
        text: el.innerText.trim(),
        skuMatch: container ? container.innerText.match(/SKU Principal\s*([A-Za-z0-9_-]+)/)?.[1] : null,
        statusText: container ? container.innerText.match(/(Não publicado|Publicado parcialmente|Publicado|Erros de publicação)/)?.[1] : null
      };
    }));

    console.log("Total botões Publicar:", buttons.length);
    console.log("Primeiros 15:", JSON.stringify(buttons.slice(0, 15), null, 2));

  } finally {
    await browser.close();
  }
}

inspect();
