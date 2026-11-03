import { chromium } from "playwright";
import { getAuthenticatedContext } from "./src/auth.mjs";

async function main() {
  const browser = await chromium.launch({ headless: true });
  try {
    const { page } = await getAuthenticatedContext(browser);

    await page.goto("https://app.magis5.com.br/v2/admin/product/variations/consult.php", { waitUntil: "networkidle" });
    await page.waitForTimeout(2000);

    const skuInput = page.locator('input[placeholder*="sku" i]').first();
    await skuInput.fill("FUSION142");
    await page.locator('button:has-text("Buscar")').first().click();
    await page.waitForTimeout(2000);

    const errorLink = page.locator('a:has-text("Veja o relatório de erros"), a:has-text("relatório de erros")').first();
    if (await errorLink.isVisible()) {
      console.log("Clicando no relatório de erros...");
      await errorLink.click();
      await page.waitForTimeout(3000);
      await page.screenshot({ path: "screenshots/modal-error-report-FUSION142.png" });
      
      // Captura o texto do modal/dialogo
      const modalText = await page.locator('.modal.show, .swal2-modal, [role="dialog"]').innerText().catch(() => "N/A");
      console.log("Texto do relatório de erros:\n", modalText);
    } else {
      console.log("Link 'Veja o relatório de erros' não encontrado para FUSION142");
      await page.screenshot({ path: "screenshots/consult-FUSION142.png" });
    }
  } finally {
    await browser.close();
  }
}

main().catch(console.error);
