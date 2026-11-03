import { chromium } from "playwright";
import { getAuthenticatedContext } from "./src/auth.mjs";

async function checkError() {
  const browser = await chromium.launch({ headless: true });
  try {
    const { page } = await getAuthenticatedContext(browser);
    await page.goto("https://app.magis5.com.br/v2/admin/product/variations/consult.php", { waitUntil: "networkidle" });
    
    // Filtra C02406
    const skuInput = page.locator('input[placeholder*="sku" i]').first();
    await skuInput.fill("C02406");
    await page.locator('button:has-text("Buscar")').first().click();
    await page.waitForTimeout(2000);

    const errorLink = page.locator('a:has-text("Veja o relatório de erros")').first();
    console.log("errorLink visible:", await errorLink.isVisible());
    if (await errorLink.isVisible()) {
      await errorLink.click();
      await page.waitForTimeout(3000);

      // Inspeciona qualquer modal ou popup aberto
      const text = await page.evaluate(() => {
        const modals = Array.from(document.querySelectorAll('.modal.show, .swal2-modal, [role="dialog"], .popover'));
        return modals.map(m => m.innerText).join('\n---\n');
      });
      console.log("TEXTO DO RELATORIO DE ERROS:\n", text);
      await page.screenshot({ path: "screenshots/error-details-FUSION142.png" });
    }
  } finally {
    await browser.close();
  }
}
checkError();
