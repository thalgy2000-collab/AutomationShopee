import { chromium } from 'playwright';

async function testDom() {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ storageState: 'session.json' });
  const page = await context.newPage();

  console.log('Navigating to variation.php...');
  await page.goto('https://app.magis5.com.br/v2/admin/product/variations/variation.php', { waitUntil: 'networkidle' });

  // Select Shopee
  const shopeeSelect = page.locator('#select_marketplace_account');
  const shopeeOpt = page.locator('#select_marketplace_account option:has-text("Shopee")').first();
  if (await shopeeOpt.count() > 0) {
    const val = await shopeeOpt.getAttribute('value');
    await shopeeSelect.selectOption(val);
    console.log('Selected Shopee:', val);
    await page.waitForTimeout(2000);
  }

  // Set category: Roupas Femininas > Blusas > Camisas e Blusas
  const catParts = ["Roupas Femininas", "Blusas", "Camisas e Blusas"];
  for (let c = 0; c < catParts.length; c++) {
    const curSelect = page.locator('.card:has-text("Categorias") select:visible').last();
    let validOptions = [];
    for (let w = 0; w < 10; w++) {
      const options = await curSelect.locator("option").evaluateAll((nodes) =>
        nodes.map((n) => ({ value: n.value, text: n.innerText.trim() }))
      ).catch(() => []);
      validOptions = options.filter(o => o.value && !o.text.toLowerCase().includes("selecione"));
      if (validOptions.length > 0) break;
      await page.waitForTimeout(500);
    }
    const matched = validOptions.find(o => o.text.toLowerCase().includes(catParts[c].toLowerCase()));
    if (matched) {
      await curSelect.selectOption(matched.value);
      console.log(`Selected cat ${c+1}: ${matched.text}`);
      await page.waitForTimeout(1500);
    }
  }

  // Click Gerar Ficha Técnica
  const btnFicha = page.locator('button:has-text("Gerar ficha técnica")').first();
  if (await btnFicha.isVisible().catch(() => false)) {
    await btnFicha.click();
    console.log('Clicked Gerar ficha técnica');
    await page.waitForTimeout(3000);
  }

  // Click Informações opcionais
  const optCard = page.locator('text="Informações opcionais"').first();
  if (await optCard.isVisible()) {
    await optCard.click();
    console.log('Clicked Informações opcionais');
    await page.waitForTimeout(1000);
  }

  // Find all inputs, selects, typeahead inside ficha técnica
  const fieldSummary = await page.evaluate(() => {
    const results = [];
    // All inputs, selects, div[role="combobox"] inside Ficha técnica container
    const all = document.querySelectorAll('input, select, textarea');
    for (const el of all) {
      if (el.type === 'hidden') continue;
      // Get label
      let label = '';
      let p = el.parentElement;
      for (let i = 0; i < 5 && p; i++) {
        const l = p.querySelector('label');
        if (l && l.innerText.trim()) {
          label = l.innerText.trim();
          break;
        }
        p = p.parentElement;
      }
      results.push({
        label,
        id: el.id,
        name: el.name,
        tagName: el.tagName,
        className: el.className,
        isTypeahead: el.classList.contains('tt-input') || el.classList.contains('typeahead'),
        hasDataProvide: el.getAttribute('data-provide'),
        placeholder: el.placeholder,
        value: el.value,
        outerHTML: el.outerHTML.slice(0, 300)
      });
    }
    return results;
  });

  console.log('--- ALL VISIBLE FIELDS WITH LABELS ---');
  fieldSummary.filter(f => f.label).forEach(f => {
    console.log(`[${f.label}] Tag: ${f.tagName} | ID: "${f.id}" | Name: "${f.name}" | Class: "${f.className}" | Val: "${f.value}"`);
  });

  await browser.close();
}

testDom().catch(console.error);
