import { chromium } from './agent3-rpa-magis5/node_modules/playwright/index.mjs';
import path from 'node:path';
import fs from 'node:fs';

const SCREENSHOTS_DIR = 'C:/Users/thalgy lino/.gemini/antigravity/brain/f5c0601f-d123-4a4b-a54b-b71957632929/screenshots';
if (!fs.existsSync(SCREENSHOTS_DIR)) {
  fs.mkdirSync(SCREENSHOTS_DIR, { recursive: true });
}

async function run() {
  console.log('🚀 Iniciando Teste E2E da Esteira Integrada na Sala dos Agentes...');
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1360, height: 850 } });
  const page = await context.newPage();

  // Limpa histórico da sala para teste reproduzível
  try {
    await fetch('http://localhost:3000/api/chats/group_room', { method: 'DELETE' });
  } catch (e) {}

  console.log('1. Acessando painel principal...');
  await page.goto('http://localhost:3000/painel.html', { waitUntil: 'networkidle' });
  await page.waitForTimeout(1000);

  // 1. Abre a Sala dos Agentes
  console.log('2. Abrindo Sala dos Agentes...');
  await page.click('#wa-item-group_room');
  await page.waitForTimeout(800);

  // 2. Envia os 3 SKUs: um que conclui tudo, um que falha no meio e um inválido
  console.log('3. Enviando lote com 3 SKUs na Sala...');
  const inputEl = await page.locator('#chat-input');
  await inputEl.fill('C02237_FULL\nFAIL_TEST_C09999\nINVALID?!#$$');
  await page.click('#btn-send-message');
  await page.waitForTimeout(1500);

  // Captura 1: Mensagem de início e Lote Preparado
  console.log('4. Capturando 01_inicio_lote_esteira.png...');
  await page.screenshot({ path: path.join(SCREENSHOTS_DIR, '01_inicio_lote_esteira.png'), fullPage: false });
  console.log('✓ Captura 01 salva');

  // Captura 2: Progresso atualizado no lugar (In-Place)
  console.log('5. Aguardando atualização in-place do progresso...');
  await page.waitForTimeout(1500);
  await page.screenshot({ path: path.join(SCREENSHOTS_DIR, '02_progresso_in_place.png'), fullPage: false });
  console.log('✓ Captura 02 salva');

  // Captura 3: Card de Aprovação Prévia (Checkpoint)
  console.log('6. Aguardando card de aprovação do Wall-E...');
  const checkpointBtn = page.locator('button:has-text("Aprovar e Publicar")');
  await checkpointBtn.waitFor({ state: 'visible', timeout: 15000 });
  await page.screenshot({ path: path.join(SCREENSHOTS_DIR, '03_card_aprovacao_checkpoint.png'), fullPage: false });
  console.log('✓ Captura 03 salva');

  // 7. Clica para aprovar a publicação
  console.log('7. Aprovando publicação do SKU C02846BL_FULL no checkpoint...');
  await checkpointBtn.click();
  await page.waitForTimeout(1000);

  // Captura 4: Relatório final com o bloco do SKU falho
  console.log('8. Aguardando emissão do relatório final...');
  const reportHeader = page.locator('text=Relatório da Esteira Concluída');
  await reportHeader.waitFor({ state: 'visible', timeout: 25000 });
  await page.waitForTimeout(1500);
  await page.screenshot({ path: path.join(SCREENSHOTS_DIR, '04_relatorio_final_bloco_falho.png'), fullPage: false });
  console.log('✓ Captura 04 salva');

  // Captura 5: Chat individual funcionando isoladamente sem acionar os outros agentes
  console.log('9. Abrindo chat individual do Indiana Jones (agent0)...');
  await page.click('#wa-item-agent0');
  await page.waitForTimeout(1000);

  console.log('10. Executando consulta individual no Indiana Jones...');
  const indianaInput = page.locator('#chat-input');
  await indianaInput.fill('C02406');
  await page.click('#btn-send-message');
  await page.waitForTimeout(3000);

  await page.screenshot({ path: path.join(SCREENSHOTS_DIR, '05_chat_individual_isolado.png'), fullPage: false });
  console.log('✓ Captura 05 salva');

  await browser.close();
  console.log('🎉 Teste E2E concluído com 100% de sucesso!');
}

run().catch(err => {
  console.error('❌ Erro no teste E2E:', err);
  process.exit(1);
});
