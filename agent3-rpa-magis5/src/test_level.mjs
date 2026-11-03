import { chromium } from 'playwright';

async function testLevel() {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ storageState: 'session.json' });
  const page = await context.newPage();
  await page.goto('https://app.magis5.com.br/v2/admin/product/variations/variation.php');

  // Seleciona Shopee e categoria
  const mpButton = page.locator('button[data-id="marketplaces"]');
  await mpButton.click();
  await page.locator('.dropdown-menu.show a:has-text("Shopee")').first().click();
  await page.locator('button:has-text("Prosseguir")').first().click();
  await page.waitForTimeout(1500);

  const curSelect = page.locator('.card:has-text("Categorias") select:visible').last();
  await curSelect.selectOption({ label: "Roupas Femininas" }).catch(() => {});
  await page.waitForTimeout(1000);

  // Click Gerar ficha técnica
  const btnFicha = page.locator('button:has-text("Gerar ficha técnica")').first();
  await btnFicha.click().catch(() => {});
  await page.waitForTimeout(2000);

  const fichaFields = page.locator('input[id*="field_"], select[id*="field_"]');
  const count = await fichaFields.count();
  console.log('Count:', count);

  for (let f = 0; f < Math.min(count, 5); f++) {
    const field = fichaFields.nth(f);
    const info = await field.evaluate((el) => {
      let p = el.parentElement;
      const levels = [];
      for (let i = 0; i < 6 && p; i++) {
        const lbl = p.querySelector("label");
        levels.push({ i, tag: p.tagName, class: p.className, hasLbl: Boolean(lbl), lblText: lbl ? lbl.innerText.trim() : null });
        p = p.parentElement;
      }
      return { id: el.id, levels };
    });
    console.log('Field:', info.id);
    info.levels.forEach(l => console.log(`  Level ${l.i}: tag=${l.tag} class=${l.class} hasLbl=${l.hasLbl} text="${l.lblText}"`));
  }
  await browser.close();
}

testLevel().catch(console.error);
