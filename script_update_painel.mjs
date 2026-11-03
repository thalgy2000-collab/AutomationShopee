import fs from 'node:fs';
import path from 'node:path';

const file = path.resolve('agent2-enricher/painel.html');
let content = fs.readFileSync(file, 'utf8');

// 1. Função toggleForceOverwrite e startAgent2WithActiveModel
const target1 = `    function startAgent2WithActiveModel(force = false) {
      const inputPath = latestSpreadsheetFile ? latestSpreadsheetFile.path : null;
      const fileName = latestSpreadsheetFile ? latestSpreadsheetFile.name : 'lote ativo';
      appendUserMessage(\`Enriquecer produtos com \${selectedAiModel}\${force ? ' (modo forçado)' : ''}\`);
      appendBotMessage('agent2', \`Iniciando enriquecimento com IA Vision (**\${selectedAiModel}**) de **todos os produtos pendentes**\${inputPath ? \` a partir do lote ativo (**\${fileName}**)...\` : '...'}\`);
      sendAgentStartRequest({
        agent: 'agent2',
        options: {
          model: selectedAiModel,
          limit: 0,
          inputFile: inputPath,
          force: Boolean(force)
        }
      });
    }`;

const repl1 = `    let isForceOverwriteEnabled = false;

    function toggleForceOverwrite() {
      isForceOverwriteEnabled = !isForceOverwriteEnabled;
      const btn = document.getElementById('btn-toggle-force-overwrite');
      const title = document.getElementById('force-overwrite-title');
      const badge = document.getElementById('badge-force-overwrite');
      if (isForceOverwriteEnabled) {
        if (btn) {
          btn.style.borderColor = '#EF4444';
          btn.style.background = 'rgba(239, 68, 68, 0.22)';
        }
        if (title) {
          title.textContent = '⚡ Sobrescrever: ATIVADO';
          title.style.color = '#FCA5A5';
        }
        if (badge) badge.style.display = 'inline-block';
        showToast('⚡ Modo Sobrescrever ATIVADO: A IA regrava e substitui todos os produtos!');
      } else {
        if (btn) {
          btn.style.borderColor = 'rgba(239, 68, 68, 0.4)';
          btn.style.background = 'rgba(239, 68, 68, 0.08)';
        }
        if (title) {
          title.textContent = '⚡ Sobrescrever: OFF';
          title.style.color = '#F87171';
        }
        if (badge) badge.style.display = 'none';
        showToast('Modo Sobrescrever desativado.');
      }
    }

    function startAgent2WithActiveModel(force = false) {
      const shouldForce = Boolean(force || isForceOverwriteEnabled);
      const inputPath = latestSpreadsheetFile ? latestSpreadsheetFile.path : null;
      const fileName = latestSpreadsheetFile ? latestSpreadsheetFile.name : 'lote ativo';
      appendUserMessage(\`Enriquecer produtos com \${selectedAiModel}\${shouldForce ? ' (modo sobrescrever ativo)' : ''}\`);
      appendBotMessage('agent2', \`Iniciando enriquecimento com IA Vision (**\${selectedAiModel}**) de **\${shouldForce ? 'TODOS os produtos (sobrescrevendo existentes)' : 'todos os produtos pendentes'}**\${inputPath ? \` a partir do lote ativo (**\${fileName}**)...\` : '...'}\`);
      sendAgentStartRequest({
        agent: 'agent2',
        options: {
          model: selectedAiModel,
          limit: 0,
          inputFile: inputPath,
          force: shouldForce
        }
      });
    }`;

if (content.includes('function startAgent2WithActiveModel(force = false) {')) {
  content = content.replace(target1.replace(/\r\n/g, '\n'), repl1.replace(/\r\n/g, '\n'));
  console.log('Target 1 substituido.');
}

// 2. Chip case em executeChipAction
const target2 = `case 'runAgent2WithActiveBatch':
          startAgent2WithActiveModel();
          break;`;

const repl2 = `case 'runAgent2WithActiveBatch':
          startAgent2WithActiveModel();
          break;

        case 'runAgent2ForceAll':
          appendUserMessage('Forçar Reenriquecimento Completo do Lote (Sobrescrever)');
          startAgent2WithActiveModel(true);
          break;`;

if (!content.includes('runAgent2ForceAll') && content.includes('case \'runAgent2WithActiveBatch\':')) {
  content = content.replace(target2.replace(/\r\n/g, '\n'), repl2.replace(/\r\n/g, '\n'));
  console.log('Target 2 substituido.');
}

// 3. Botões no upload da planilha para dar o botão de sobrescrever
const target3 = `<button class="btn-action-primary" style="background: #8B5CF6; border-color: #7C3AED; padding: 9px 16px; font-size: 0.85rem; display: inline-flex; align-items: center; gap: 6px; font-weight: 600;" onclick="startAgentWithFile('agent2', '\${escapeHtml(filePath)}')">
                  <span>⚡</span> Enriquecer Produtos com IA Agora
                </button>`;

const repl3 = `<button class="btn-action-primary" style="background: #8B5CF6; border-color: #7C3AED; padding: 9px 16px; font-size: 0.85rem; display: inline-flex; align-items: center; gap: 6px; font-weight: 600;" onclick="startAgentWithFile('agent2', '\${escapeHtml(filePath)}')">
                  <span>⚡</span> Enriquecer Pendentes
                </button>
                <button class="btn-action-primary" style="background: #EF4444; border-color: #DC2626; padding: 9px 16px; font-size: 0.85rem; display: inline-flex; align-items: center; gap: 6px; font-weight: 600;" onclick="startAgentWithFile('agent2', '\${escapeHtml(filePath)}', 'force')" title="Regrava e substitui todos os dados mesmo que ja estejam no relatorio">
                  <span>🔄</span> Sobrescrever Tudo (Forçar)
                </button>`;

if (content.includes(target3.replace(/\r\n/g, '\n'))) {
  content = content.replace(target3.replace(/\r\n/g, '\n'), repl3.replace(/\r\n/g, '\n'));
  console.log('Target 3 substituido.');
}

// 4. startAgentWithFile para repassar o forceFlag
const target4 = `      if (agentId === 'agent2') {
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

const repl4 = `      if (agentId === 'agent2') {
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

if (content.includes(target4.replace(/\r\n/g, '\n'))) {
  content = content.replace(target4.replace(/\r\n/g, '\n'), repl4.replace(/\r\n/g, '\n'));
  console.log('Target 4 substituido.');
}

fs.writeFileSync(file, content, 'utf8');
console.log('Arquivo gravado com sucesso!');
