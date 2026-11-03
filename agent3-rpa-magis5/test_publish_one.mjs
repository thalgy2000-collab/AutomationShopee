import { chromium } from "playwright";
import { getAuthenticatedContext } from "./src/auth.mjs";

async function publishOne(targetSku = "FUSION142") {
  const browser = await chromium.launch({ headless: true });
  try {
    const { page } = await getAuthenticatedContext(browser);
    await page.goto("https://app.magis5.com.br/v2/admin/product/variations/consult.php", { waitUntil: "networkidle" });
    
    // Filtra pelo SKU
    const skuInput = page.locator('input[placeholder*="sku" i]').first();
    await skuInput.fill(targetSku);
    await page.locator('button:has-text("Buscar")').first().click();
    await page.waitForTimeout(2500);

    // Encontra o card
    const card = page.locator(`div:has-text("${targetSku}")`).filter({ hasText: "SKU Principal" }).first();
    const pubBtn = card.locator('a.btn.btn-primary:has-text("Publicar"), button:has-text("Publicar")').first();
    
    console.log(`Clicando em Publicar para ${targetSku}...`);
    await pubBtn.click();
    await page.waitForTimeout(2000);

    // Modal
    const modal = page.locator('#modal_publish_product.show, .modal.show').first();
    await modal.waitFor({ state: "visible", timeout: 8000 });
    console.log("Modal aberto!");

    // Clica no checkbox 'Selecionar todos'
    const selectAllLabel = modal.locator('label:has-text("Selecionar todos"), input[type="checkbox"]').first();
    await selectAllLabel.click();
    await page.waitForTimeout(500);
    console.log("Selecionar todos marcado!");

    // Monitora chamadas de rede no momento da publicação
    page.on("response", async (res) => {
      if (res.url().includes("publish") || res.url().includes("ordermanagement") || res.url().includes("marketplaces")) {
        console.log(`[NETWORK] ${res.status()} ${res.url()}`);
        try {
          const txt = await res.text();
          console.log(`[RESPONSE BODY] ${txt.slice(0, 300)}`);
        } catch {}
      }
    });

    // Clica no botão final de 'Publicar' do modal
    const confirmBtn = modal.locator('.modal-footer button:has-text("Publicar")').first();
    console.log("Clicando no botão de confirmação do modal...");
    await confirmBtn.click({ force: true, noWaitAfter: true });
    console.log("Clique efetuado!");

    // Aguarda resultado
    await page.waitForTimeout(6000);
    await page.screenshot({ path: `screenshots/modal-result-${targetSku}.png` });
    console.log(`Screenshot salvo: screenshots/modal-result-${targetSku}.png`);

    // Coleta toasts ou mensagens
    const messages = await page.locator('.toast, .alert, .swal2-modal, .swal-modal, .notification, [class*="alert"], [class*="toast"]').evaluateAll(els => els.map(e => e.innerText.trim()).filter(Boolean));
    console.log("Mensagens pós-publicação:", JSON.stringify(messages));

  } finally {
    await browser.close();
  }
}

publishOne();
