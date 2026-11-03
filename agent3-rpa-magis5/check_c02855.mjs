import { chromium } from 'playwright';
import { getAuthenticatedContext } from './src/auth.mjs';

async function check() {
  const browser = await chromium.launch({ headless: true });
  const { page } = await getAuthenticatedContext(browser);
  
  console.log('Navegando para a listagem de variacoes...');
  await page.goto('https://app.magis5.com.br/v2/admin/product/variations/consult.php', { waitUntil: 'networkidle' });
  await page.waitForTimeout(3000);

  const fullText = await page.innerText('body');
  console.log('Contém C02855BL no corpo?', fullText.includes('C02855BL'));
  console.log('Contém FLORAL?', fullText.includes('FLORAL'));

  const rows = await page.locator('table tbody tr').evaluateAll(trs => 
    trs.map(tr => tr.innerText.replace(/\s+/g, ' ').trim())
  );
  console.log(`Encontradas ${rows.length} linhas na tabela.`);
  for (let i = 0; i < Math.min(10, rows.length); i++) {
    console.log(`[Linha ${i + 1}]:`, rows[i]);
  }

  // Busca também no menu de produtos simples ou catálogo
  console.log('\nNavegando para produtos normais...');
  await page.goto('https://app.magis5.com.br/v2/admin/product/consult.php', { waitUntil: 'networkidle' });
  await page.waitForTimeout(2000);
  const textProd = await page.innerText('body');
  console.log('Contém C02855BL em product/consult?', textProd.includes('C02855BL'));

  await browser.close();
}

check().catch(console.error);
