import { chromium } from "playwright";
import { getAuthenticatedContext } from "./src/auth.mjs";

async function fixC02855BL() {
  console.log("🚀 Iniciando correção dos códigos Sankhya no rascunho C02855BL...");
  const browser = await chromium.launch({ headless: true });
  try {
    const { page } = await getAuthenticatedContext(browser);
    await page.goto("https://app.magis5.com.br/v2/admin/product/variations/consult.php", { waitUntil: "networkidle" });
    await page.waitForTimeout(3000);

    // Localiza o card ou linha do C02855BL e pega o link Editar
    const editBtn = page.locator('div:has-text("C02855BL") a:has-text("Editar"), tr:has-text("C02855BL") a:has-text("Editar"), a[href*="id="]:has-text("Editar")').first();
    const href = await editBtn.getAttribute("href");
    console.log("🔗 Link de edição do C02855BL:", href);

    if (!href) {
      throw new Error("Botão Editar do C02855BL não encontrado na listagem.");
    }

    const editUrl = href.startsWith("http") ? href : `https://app.magis5.com.br${href}`;
    console.log("Navegando para:", editUrl);
    await page.goto(editUrl, { waitUntil: "networkidle" });
    await page.waitForTimeout(4000);

    const codes = [
      { size: "PP", code: "77953" },
      { size: "P", code: "77954" },
      { size: "M", code: "77955" },
      { size: "G", code: "77956" },
      { size: "GG", code: "77957" },
      { size: "G1", code: "77958" },
      { size: "G2", code: "77959" }
    ];

    console.log("📝 Preenchendo campos de SKU das variações com os Códigos Sankhya...");
    for (let i = 0; i < codes.length; i++) {
      const input = page.locator(`#variationSKU-${i}`);
      if (await input.isVisible()) {
        await input.scrollIntoViewIfNeeded();
        await input.click({ clickCount: 3 });
        await input.fill(codes[i].code);
        await input.dispatchEvent("input");
        await input.dispatchEvent("change");
        console.log(`  • Variação ${i} (${codes[i].size}): SKU atualizado para -> ${codes[i].code}`);
      }
    }

    // Salva o produto
    console.log("💾 Clicando no botão Salvar...");
    const saveBtn = page.locator('button:has-text("Salvar")').first();
    await saveBtn.scrollIntoViewIfNeeded();
    await page.waitForTimeout(500);

    try {
      await page.evaluate(() => {
        if (window.variations && typeof window.variations.handleSubmitForm === 'function') {
          window.variations.handleSubmitForm();
        }
      });
    } catch (_) {}

    await saveBtn.click({ force: true });
    await page.waitForTimeout(4000);

    const finalScreenshot = "screenshots/c02855bl_corrigido.png";
    await page.screenshot({ path: finalScreenshot, fullPage: true });
    console.log(`📸 Screenshot salvo com sucesso em: ${finalScreenshot}`);
    console.log("🎉 Correção do C02855BL concluída!");

  } catch (err) {
    console.error("❌ Erro ao corrigir C02855BL:", err);
  } finally {
    await browser.close();
  }
}

fixC02855BL();
