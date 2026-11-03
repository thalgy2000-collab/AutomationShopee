import fs from 'node:fs';
import path from 'node:path';

console.log('--- APLICANDO PATCH COMPLETO ---');

// 1. Atualizar publisher.mjs (RPA Magis5 - Bluetooth/RF e locator)
const pubFile = path.resolve('agent3-rpa-magis5/src/publisher.mjs');
if (fs.existsSync(pubFile)) {
  let pubContent = fs.readFileSync(pubFile, 'utf8');

  // Ajusta locator de ficha técnica para pegar opcionais e obrigatórios
  const oldPubLine = 'page.locator(\'input[id^="field_optional_"], select[id^="field_optional_"]\')';
  const newPubLine = `page.locator('input[id*="field_"], select[id*="field_"]')`;
  if (pubContent.includes(oldPubLine)) {
    pubContent = pubContent.replace(oldPubLine, newPubLine);
    console.log('✓ publisher.mjs: locator de campos atualizado.');
  }

  // Bloco de RF
  const anchor = 'console.log("⚙️ Gerando Ficha Técnica...");';
  const rfLogic = `console.log("⚙️ Gerando Ficha Técnica...");

    // Garante resposta "Não" para campos de Rádio Frequência / Bluetooth / Wi-Fi obrigatórios
    await page.waitForTimeout(1500);
    try {
      const rfLabels = page.locator('label:has-text("bluetoo"), label:has-text("Radio"), label:has-text("Frequência"), label:has-text("Frequencia"), label:has-text("RF")');
      const rfCount = await rfLabels.count();
      for (let r = 0; r < rfCount; r++) {
        const lbl = rfLabels.nth(r);
        if (await lbl.isVisible().catch(() => false)) {
          const parentBox = lbl.locator('xpath=..');
          const sel = parentBox.locator('select').first();
          const inp = parentBox.locator('input').first();
          if (await sel.isVisible().catch(() => false)) {
            await sel.selectOption({ label: "Não" }).catch(() => sel.selectOption("Não").catch(() => {}));
            console.log('  • Informações Obrigatórias (Bluetooth/RF): selecionado "Não"');
          } else if (await inp.isVisible().catch(() => false)) {
            await inp.fill("Não");
            console.log('  • Informações Obrigatórias (Bluetooth/RF): preenchido "Não"');
          }
        }
      }
    } catch (e) {
      console.warn("  ⚠️ Falha ao preencher RF:", e.message);
    }
`;
  if (!pubContent.includes('Informações Obrigatórias (Bluetooth/RF)')) {
    pubContent = pubContent.replace(anchor, rfLogic);
    console.log('✓ publisher.mjs: lógica de Bluetooth/RF inserida.');
  }

  fs.writeFileSync(pubFile, pubContent, 'utf8');
}

// 2. Atualizar painel.html
const painelFile = path.resolve('agent2-enricher/painel.html');
if (fs.existsSync(painelFile)) {
  let pContent = fs.readFileSync(painelFile, 'utf8');

  // A. Botão na barra de modelos do Agente 2
  const oldBarBtn = '<button class="model-btn btn-quota-reset" onclick="resetAiQuotas()"';
  const newBarBtn = `<button class="model-btn" id="btn-toggle-force-overwrite" onclick="toggleForceOverwrite()"
        title="Quando ativado, o Agente 2 regrava e sobrescreve mesmo produtos que já foram enriquecidos anteriormente">
        <span class="m-title" id="force-overwrite-title">⚡ Sobrescrever: OFF</span>
        <span class="m-badge" id="badge-force-overwrite" style="display:none; background: #EF4444; color: #fff;">ATIVO</span>
      </button>

      <button class="model-btn btn-quota-reset" onclick="resetAiQuotas()"`;
  if (!pContent.includes('toggleForceOverwrite()')) {
    pContent = pContent.replace(oldBarBtn, newBarBtn);
    console.log('✓ painel.html: botão toggleForceOverwrite inserido na barra.');
  }

  // B. Chips do Agente 2
  const oldChips = "{ label: 'Resetar Limites de IA', action: 'resetAiQuotas' }";
  const newChips = "{ label: '⚡ Forçar Reenriquecer Lote (Sobrescrever)', action: 'runAgent2ForceAll' },\n          { label: 'Resetar Limites de IA', action: 'resetAiQuotas' }";
  if (!pContent.includes('runAgent2ForceAll')) {
    pContent = pContent.replace(oldChips, newChips);
    console.log('✓ painel.html: chip runAgent2ForceAll inserido.');
  }

  // C. Variável e função toggleForceOverwrite e ajuste no startAgent2WithActiveModel
  const oldFn = 'function startAgent2WithActiveModel(force = false) {';
  const newFn = `let isForceOverwriteEnabled = false;

    function toggleForceOverwrite() {
      isForceOverwriteEnabled = !isForceOverwriteEnabled;
      const btn = document.getElementById('btn-toggle-force-overwrite');
      const title = document.getElementById('force-overwrite-title');
      const badge = document.getElementById('badge-force-overwrite');
      if (isForceOverwriteEnabled) {
        if (btn) {
          btn.style.borderColor = 'rgba(239, 68, 68, 0.7)';
          btn.style.background = 'rgba(239, 68, 68, 0.15)';
        }
        if (title) {
          title.textContent = '⚡ Sobrescrever: ON';
          title.style.color = '#EF4444';
        }
        if (badge) badge.style.display = 'inline-block';
        showToast('⚡ Modo Sobrescrever ATIVADO: A IA reprocessará e substituirá todos os produtos!');
      } else {
        if (btn) {
          btn.style.borderColor = '';
          btn.style.background = '';
        }
        if (title) {
          title.textContent = '⚡ Sobrescrever: OFF';
          title.style.color = '';
        }
        if (badge) badge.style.display = 'none';
        showToast('Modo Sobrescrever desativado.');
      }
    }

    function startAgent2WithActiveModel(force = false) {
      const shouldForce = Boolean(force || isForceOverwriteEnabled);`;

  if (!pContent.includes('function toggleForceOverwrite()')) {
    pContent = pContent.replace(oldFn, newFn);
    console.log('✓ painel.html: função toggleForceOverwrite adicionada.');
  }

  // D. Ajustar chamada no startAgent2WithActiveModel para usar shouldForce
  pContent = pContent.replace(
    'force: Boolean(force)',
    'force: Boolean(shouldForce)'
  );

  // E. Ajustar startAgentWithFile para repassar force se o toggle estiver ativo OU dar opção de sobrescrever no card de upload!
  const oldStartWithFileA2 = `      if (agentId === 'agent2') {
        appendUserMessage(\`Executar Agente 2 com a planilha enviada (\${selectedAiModel})\`);
        appendBotMessage('agent2', \`Iniciando enriquecimento com IA Vision (**\${selectedAiModel}**) para os produtos da planilha...\`);
        sendAgentStartRequest({
          agent: 'agent2',
          options: {
            inputFile: filePath,
            model: selectedAiModel,
            limit: 0
          }
        });`;

  const newStartWithFileA2 = `      if (agentId === 'agent2') {
        const forceFlag = Boolean(isForceOverwriteEnabled || dryRun === true || dryRun === 'force');
        appendUserMessage(\`Executar Agente 2 com a planilha enviada (\${selectedAiModel})\${forceFlag ? ' [Modo Sobrescrever]' : ''}\`);
        appendBotMessage('agent2', \`Iniciando enriquecimento com IA Vision (**\${selectedAiModel}**) para os produtos da planilha\${forceFlag ? ' (sobrescrevendo dados existentes)' : ''}...\`);
        sendAgentStartRequest({
          agent: 'agent2',
          options: {
            inputFile: filePath,
            model: selectedAiModel,
            limit: 0,
            force: forceFlag
          }
        });`;

  if (pContent.includes(oldStartWithFileA2)) {
    pContent = pContent.replace(oldStartWithFileA2, newStartWithFileA2);
    console.log('✓ painel.html: startAgentWithFile agora respeita modo sobrescrever.');
  }

  // F. Adicionar botão "⚡ Forçar Sobrescrever Tudo" no card de planilha ativada
  const oldActionBtnsA2 = `<button class="btn-action-primary" style="background: #8B5CF6; border-color: #7C3AED; padding: 9px 16px; font-size: 0.85rem; display: inline-flex; align-items: center; gap: 6px; font-weight: 600;" onclick="startAgentWithFile('agent2', '\${escapeHtml(filePath)}')">
                  <span>⚡</span> Enriquecer Produtos com IA Agora
                </button>`;

  const newActionBtnsA2 = `<button class="btn-action-primary" style="background: #8B5CF6; border-color: #7C3AED; padding: 9px 16px; font-size: 0.85rem; display: inline-flex; align-items: center; gap: 6px; font-weight: 600;" onclick="startAgentWithFile('agent2', '\${escapeHtml(filePath)}')">
                  <span>⚡</span> Enriquecer Produtos Pendentes
                </button>
                <button class="btn-action-primary" style="background: #EF4444; border-color: #DC2626; padding: 9px 16px; font-size: 0.85rem; display: inline-flex; align-items: center; gap: 6px; font-weight: 600;" onclick="startAgentWithFile('agent2', '\${escapeHtml(filePath)}', 'force')" title="Regrava e substitui todos os dados mesmo que já estejam no relatório">
                  <span>🔄</span> Sobrescrever Tudo (Forçar)
                </button>`;

  if (pContent.includes(oldActionBtnsA2)) {
    pContent = pContent.replace(oldActionBtnsA2, newActionBtnsA2);
    console.log('✓ painel.html: botão Sobrescrever Tudo adicionado ao card de envio de planilha.');
  }

  // G. Adicionar o case runAgent2ForceAll no switch de chips
  const oldCase = "case 'runAgent2WithActiveBatch':\n          startAgent2WithActiveModel();\n          break;";
  const newCase = `case 'runAgent2WithActiveBatch':
          startAgent2WithActiveModel();
          break;

        case 'runAgent2ForceAll':
          appendUserMessage('Forçar Reenriquecimento Completo do Lote (Sobrescrever)');
          startAgent2WithActiveModel(true);
          break;`;

  if (!pContent.includes('runAgent2ForceAll') && pContent.includes(oldCase)) {
    pContent = pContent.replace(oldCase, newCase);
    console.log('✓ painel.html: case runAgent2ForceAll adicionado.');
  }

  fs.writeFileSync(painelFile, pContent, 'utf8');
}

console.log('--- PATCH COMPLETO CONCLUIDO COM SUCESSO! ---');
