import { createRequire } from 'module';
import fs from 'fs';
import path from 'path';

const require = createRequire(import.meta.url);
const { chromium } = require(path.resolve('agent3-rpa-magis5/node_modules/playwright'));

async function main() {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  
  let panelToken = '';
  try {
    const envContent = fs.readFileSync('agent2-enricher/.env', 'utf8');
    const m = envContent.match(/PANEL_TOKEN=([^\r\n]+)/);
    if (m) panelToken = m[1].trim();
  } catch (e) {}

  await context.addCookies([
    {
      name: 'panel_session',
      value: panelToken,
      domain: '127.0.0.1',
      path: '/'
    }
  ]);

  const page = await context.newPage();
  await page.goto('http://127.0.0.1:3000/painel.html', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1000);

  // Switch to group_room
  await page.evaluate(() => {
    if (typeof selectAgentConversation === 'function') {
      selectAgentConversation('group_room');
    }
  });
  await page.waitForTimeout(500);

  const chipsInfo = await page.evaluate(() => {
    const el = document.getElementById('quick-chips-row');
    if (!el) return { found: false };
    const style = window.getComputedStyle(el);
    return {
      found: true,
      display: style.display,
      visibility: style.visibility,
      height: style.height,
      childCount: el.children.length,
      innerHTML: el.innerHTML.trim()
    };
  });
  console.log('Chips row info in group_room:', JSON.stringify(chipsInfo, null, 2));

  const outDir = 'C:\\Users\\thalgy lino\\.gemini\\antigravity\\brain\\f5c0601f-d123-4a4b-a54b-b71957632929\\screenshots';
  if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });

  const inputArea = page.locator('footer.wa-chat-footer');
  await inputArea.screenshot({ path: path.join(outDir, 'chat_input_no_chips_confirmed.png') });
  console.log('Saved screenshot: chat_input_no_chips_confirmed.png');

  for (const ag of ['agent4', 'agent2', 'agent0']) {
    await page.evaluate((a) => {
      if (typeof selectAgentConversation === 'function') selectAgentConversation(a);
    }, ag);
    await page.waitForTimeout(300);
    const visibleChips = await page.evaluate(() => {
      const el = document.getElementById('quick-chips-row');
      return el && window.getComputedStyle(el).display !== 'none';
    });
    console.log(`Agent ${ag} chips visible:`, visibleChips);
  }

  await browser.close();
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
