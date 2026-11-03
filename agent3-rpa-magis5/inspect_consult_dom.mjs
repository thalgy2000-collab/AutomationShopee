import { chromium } from 'playwright';
import { getAuthenticatedContext } from './src/auth.mjs';

async function check() {
  const browser = await chromium.launch({ headless: true });
  const { page } = await getAuthenticatedContext(browser);
  
  await page.goto('https://app.magis5.com.br/v2/admin/product/variations/consult.php', { waitUntil: 'networkidle' });
  await page.waitForTimeout(3000);

  // Look for any elements containing C02855BL
  const elementsWithSku = await page.evaluate(() => {
    const results = [];
    const all = Array.from(document.querySelectorAll('*'));
    for (const el of all) {
      if (el.children.length === 0 && (el.innerText || '').includes('C02855BL')) {
        results.push({
          tag: el.tagName,
          text: el.innerText.trim(),
          parentTag: el.parentElement ? el.parentElement.tagName : null,
          parentClass: el.parentElement ? el.parentElement.className : null
        });
      }
    }
    return results;
  });

  console.log('Elements containing C02855BL:', JSON.stringify(elementsWithSku, null, 2));

  // Check filters on page
  const filters = await page.evaluate(() => {
    return Array.from(document.querySelectorAll('select, .select2-selection, button[data-toggle="dropdown"], .nav-tabs li')).map(el => ({
      tag: el.tagName,
      name: el.getAttribute('name'),
      id: el.id,
      text: (el.innerText || '').replace(/\s+/g, ' ').trim()
    })).filter(f => f.text || f.name);
  });
  console.log('Filters and Tabs on page:', JSON.stringify(filters.slice(0, 15), null, 2));

  await page.screenshot({ path: 'screenshots/consult_page_view.png', fullPage: true });

  await browser.close();
}

check().catch(console.error);
