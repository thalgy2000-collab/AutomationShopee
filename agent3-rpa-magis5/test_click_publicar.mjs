import { chromium } from "playwright";
import { getAuthenticatedContext } from "./src/auth.mjs";

async function testClickPublicar() {
  const browser = await chromium.launch({ headless: true });
  try {
    const { page } = await getAuthenticatedContext(browser);
    await page.goto("https://app.magis5.com.br/v2/admin/product/variations/consult.php", { waitUntil: "networkidle" });
    
    // Filtra pelo SKU FUSION142 usando o campo de busca
    const skuInput = page.locator('input[placeholder*="sku" i]').first();
    await skuInput.fill("FUSION142");
    await page.locator('button:has-text("Buscar")').first().click();
    await page.waitForTimeout(2000);

    // Encontra o botão Publicar no card do FUSION142
    const pubBtn = page.locator('a.btn.btn-primary:has-text("Publicar")').first();
    console.log("Clicando no botão Publicar...");
    await pubBtn.click();
    await page.waitForTimeout(2000);

    // Tira screenshot do modal aberto
    await page.screenshot({ path: "screenshots/test_modal_opened.png" });

    // Inspeciona os elementos do modal
    const modalInfo = await page.evaluate(() => {
      const modals = Array.from(document.querySelectorAll('.modal.show, .modal[style*="display: block"]'));
      return modals.map(m => ({
        id: m.id,
        className: m.className,
        text: m.innerText,
        inputs: Array.from(m.querySelectorAll('input, select, button')).map(el => ({
          tag: el.tagName,
          type: el.type,
          name: el.name,
          id: el.id,
          text: el.innerText || el.value,
          checked: el.checked
        }))
      }));
    });

    console.log("Modal Info:", JSON.stringify(modalInfo, null, 2));

  } finally {
    await browser.close();
  }
}

testClickPublicar();
