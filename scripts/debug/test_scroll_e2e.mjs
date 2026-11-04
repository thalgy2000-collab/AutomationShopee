import { chromium } from './agent3-rpa-magis5/node_modules/playwright/index.mjs';
import path from 'node:path';
import fs from 'node:fs';

const SCREENSHOTS_DIR = 'C:/Users/thalgy lino/.gemini/antigravity/brain/f5c0601f-d123-4a4b-a54b-b71957632929/screenshots';
if (!fs.existsSync(SCREENSHOTS_DIR)) {
  fs.mkdirSync(SCREENSHOTS_DIR, { recursive: true });
}

async function runTest() {
  console.log('🚀 Iniciando Teste E2E de Rolagem Instantânea Fiel ao WhatsApp...');
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1360, height: 850 } });
  const page = await context.newPage();

  console.log('1. Acessando painel principal...');
  await page.goto('http://localhost:3000/painel.html', { waitUntil: 'networkidle' });
  await page.waitForTimeout(800);

  // 1. Abrir conversa longa (Sala dos Agentes) e verificar se abre já no fim
  console.log('2. Abrindo Sala dos Agentes...');
  await page.click('#wa-item-group_room');
  await page.waitForTimeout(600);

  const scrollStatus1 = await page.evaluate(() => {
    const area = document.getElementById('wa-messages-area');
    const distFromBottom = area.scrollHeight - area.scrollTop - area.clientHeight;
    return {
      scrollTop: area.scrollTop,
      scrollHeight: area.scrollHeight,
      clientHeight: area.clientHeight,
      distFromBottom,
      isAtBottom: distFromBottom <= 10
    };
  });
  console.log('Status de rolagem da Sala:', scrollStatus1);
  if (!scrollStatus1.isAtBottom) {
    throw new Error(`Falha: Sala dos Agentes não abriu no fim! Distância do fim: ${scrollStatus1.distFromBottom}px`);
  }
  await page.screenshot({ path: path.join(SCREENSHOTS_DIR, '01_abrir_conversa_ja_no_fim.png') });
  console.log('✓ Captura 01 salva: conversa aberta no fim');

  // 2. Trocar de agente e verificar se abre no fim do novo agente
  console.log('3. Alternando para o chat do Wall-E (agent3)...');
  await page.click('#wa-item-agent3');
  await page.waitForTimeout(600);

  const scrollStatus2 = await page.evaluate(() => {
    const area = document.getElementById('wa-messages-area');
    const distFromBottom = area.scrollHeight - area.scrollTop - area.clientHeight;
    return {
      distFromBottom,
      isAtBottom: distFromBottom <= 10
    };
  });
  console.log('Status de rolagem Wall-E:', scrollStatus2);
  if (!scrollStatus2.isAtBottom) {
    throw new Error(`Falha: Chat do Wall-E não abriu no fim! Distância: ${scrollStatus2.distFromBottom}px`);
  }
  await page.screenshot({ path: path.join(SCREENSHOTS_DIR, '02_troca_agente_abre_no_fim.png') });
  console.log('✓ Captura 02 salva: troca de agente no fim');

  // 3. Voltar para Sala dos Agentes e enviar mensagem
  console.log('4. Retornando para Sala dos Agentes e enviando mensagem...');
  await page.click('#wa-item-group_room');
  await page.waitForTimeout(600);

  await page.fill('#chat-input', 'Teste de rolagem instantânea para o final');
  await page.click('#btn-send-message');
  await page.waitForTimeout(400);

  const scrollStatus3 = await page.evaluate(() => {
    const area = document.getElementById('wa-messages-area');
    const distFromBottom = area.scrollHeight - area.scrollTop - area.clientHeight;
    return { isAtBottom: distFromBottom <= 10, distFromBottom };
  });
  console.log('Status pós-envio:', scrollStatus3);
  if (!scrollStatus3.isAtBottom) {
    throw new Error(`Falha: Mensagem enviada não rolou para o fim! Distância: ${scrollStatus3.distFromBottom}px`);
  }
  await page.screenshot({ path: path.join(SCREENSHOTS_DIR, '03_enviar_mensagem_rola_ao_fim.png') });
  console.log('✓ Captura 03 salva: mensagem enviada no fim');

  // 4. Rolar para cima e verificar surgimento do botão flutuante e recebimento sem pulo
  console.log('5. Rolando manualmente para cima...');
  await page.evaluate(() => {
    const area = document.getElementById('wa-messages-area');
    area.scrollTop = 300;
  });
  await page.waitForTimeout(300);

  // Simula recebimento de mensagem do agente enquanto operador lê mensagens antigas
  console.log('6. Injetando mensagem nova enquanto operador lê mensagens antigas...');
  await page.evaluate(() => {
    window.appendBotMessage('group_room', '🤖 Mensagem do robô recebida em background enquanto você lê mensagens antigas.', '', {
      id: 'test_msg_unread_' + Date.now(),
      status: 'respondida'
    });
  });
  await page.waitForTimeout(400);

  const buttonStatus = await page.evaluate(() => {
    const area = document.getElementById('wa-messages-area');
    const btn = document.getElementById('wa-btn-scroll-bottom');
    const badge = document.getElementById('wa-scroll-unread-badge');
    return {
      scrollTop: area.scrollTop,
      btnVisible: btn && window.getComputedStyle(btn).display !== 'none',
      badgeVisible: badge && window.getComputedStyle(badge).display !== 'none',
      badgeCount: badge?.textContent
    };
  });
  console.log('Status do botão flutuante:', buttonStatus);
  if (!buttonStatus.btnVisible || !buttonStatus.badgeVisible || !buttonStatus.badgeCount || parseInt(buttonStatus.badgeCount, 10) < 1) {
    throw new Error('Falha: Botão flutuante ou contador de mensagens não lidas não apareceu!');
  }
  await page.screenshot({ path: path.join(SCREENSHOTS_DIR, '04_botao_descer_com_contador.png') });
  console.log('✓ Captura 04 salva: botão flutuante com contador');

  // 5. Clicar no botão flutuante e verificar se desce e zera o contador
  console.log('7. Clicando no botão flutuante para descer...');
  await page.click('#wa-btn-scroll-bottom');
  await page.waitForFunction(() => {
    const area = document.getElementById('wa-messages-area');
    return (area.scrollHeight - area.scrollTop - area.clientHeight) <= 10;
  }, { timeout: 4000 });
  await page.waitForTimeout(300);

  const scrollStatus4 = await page.evaluate(() => {
    const area = document.getElementById('wa-messages-area');
    const btn = document.getElementById('wa-btn-scroll-bottom');
    const distFromBottom = area.scrollHeight - area.scrollTop - area.clientHeight;
    return {
      isAtBottom: distFromBottom <= 10,
      btnHidden: !btn || window.getComputedStyle(btn).display === 'none'
    };
  });
  console.log('Status após clicar no botão descer:', scrollStatus4);
  if (!scrollStatus4.isAtBottom || !scrollStatus4.btnHidden) {
    throw new Error('Falha: Clique no botão flutuante não rolou até o fim ou não ocultou o botão!');
  }
  await page.screenshot({ path: path.join(SCREENSHOTS_DIR, '05_clique_descer_reseta_contador.png') });
  console.log('✓ Captura 05 salva: clique descer zera e fecha');

  // 6. Testar abertura do painel de perfil mantendo o fim
  console.log('8. Abrindo painel de dados do agente (perfil)...');
  await page.click('#wa-header-left');
  await page.waitForTimeout(500);

  const profileScrollStatus = await page.evaluate(() => {
    const area = document.getElementById('wa-messages-area');
    const panel = document.getElementById('wa-profile-panel');
    const distFromBottom = area.scrollHeight - area.scrollTop - area.clientHeight;
    return {
      panelOpen: panel && window.getComputedStyle(panel).display !== 'none',
      isAtBottom: distFromBottom <= 10,
      distFromBottom
    };
  });
  console.log('Status com perfil aberto:', profileScrollStatus);
  if (!profileScrollStatus.panelOpen || !profileScrollStatus.isAtBottom) {
    throw new Error(`Falha: Painel de perfil abriu mas tirou o scroll do final! Distância: ${profileScrollStatus.distFromBottom}px`);
  }
  await page.screenshot({ path: path.join(SCREENSHOTS_DIR, '06_perfil_aberto_mantem_fim.png') });
  console.log('✓ Captura 06 salva: painel de perfil aberto mantendo fim');

  await page.click('#wa-profile-btn-close');
  await page.waitForTimeout(300);

  await browser.close();
  console.log('🎉 TODOS OS TESTES DE ROLAGEM FORAM CONCLUÍDOS COM 100% DE SUCESSO!');
}

runTest().catch(err => {
  console.error('❌ Erro no teste de rolagem:', err);
  process.exit(1);
});
