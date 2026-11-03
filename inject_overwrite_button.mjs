import fs from 'node:fs';
import path from 'node:path';

const file = path.resolve('agent2-enricher/painel.html');
let content = fs.readFileSync(file, 'utf8');

// Detecta quebra de linha (\r\n ou \n)
const isCRLF = content.includes('\r\n');
const eol = isCRLF ? '\r\n' : '\n';

console.log('Detectado line ending:', isCRLF ? 'CRLF' : 'LF');

// 1. Inserir botão de sobrescrever diretamente ao lado do botão de anexo na barra de chat inferior
const attachBtnTarget = '<button class="btn-attach" title="Anexar Planilha (.xlsx, .xls, .csv)"';
const attachBtnRepl = `<button type="button" id="btn-dock-overwrite" onclick="toggleForceOverwrite()"
          title="Ativar ou desativar modo sobrescrever para forçar reprocessamento de produtos já existentes"
          style="background: rgba(239, 68, 68, 0.14); border: 1px solid rgba(239, 68, 68, 0.45); color: #FCA5A5; padding: 0 12px; border-radius: 6px; font-size: 0.78rem; font-weight: 700; cursor: pointer; display: flex; align-items: center; gap: 6px; height: 38px; white-space: nowrap; margin-right: 4px; transition: all 0.2s;">
          <span style="font-size: 0.95rem;">⚡</span>
          <span id="dock-overwrite-label">Sobrescrever: OFF</span>
        </button>
        <button class="btn-attach" title="Anexar Planilha (.xlsx, .xls, .csv)"`;

if (!content.includes('id="btn-dock-overwrite"')) {
  content = content.replace(attachBtnTarget, attachBtnRepl);
  console.log('✓ Botão adicionado na barra de digitação/anexo inferior!');
}

// 2. Garantir toggleForceOverwrite no script
const scriptTarget = 'let currentAgent = \'agent0\';';
const scriptRepl = `let isForceOverwriteEnabled = false;

    function toggleForceOverwrite() {
      isForceOverwriteEnabled = !isForceOverwriteEnabled;
      
      // Atualiza botão da barra de modelos (se visível)
      const btnModel = document.getElementById('btn-toggle-force-overwrite');
      const titleModel = document.getElementById('force-overwrite-title');
      const badgeModel = document.getElementById('badge-force-overwrite');
      
      // Atualiza botão fixo do rodapé (sempre visível ao lado do clipe)
      const btnDock = document.getElementById('btn-dock-overwrite');
      const labelDock = document.getElementById('dock-overwrite-label');

      if (isForceOverwriteEnabled) {
        if (btnModel) {
          btnModel.style.borderColor = '#EF4444';
          btnModel.style.background = 'rgba(239, 68, 68, 0.22)';
        }
        if (titleModel) {
          titleModel.textContent = '⚡ Sobrescrever: ATIVADO';
          titleModel.style.color = '#FCA5A5';
        }
        if (badgeModel) badgeModel.style.display = 'inline-block';

        if (btnDock) {
          btnDock.style.background = '#EF4444';
          btnDock.style.borderColor = '#DC2626';
          btnDock.style.color = '#FFFFFF';
          btnDock.style.boxShadow = '0 0 14px rgba(239, 68, 68, 0.5)';
        }
        if (labelDock) {
          labelDock.textContent = '⚡ Sobrescrever: LIGADO';
        }

        showToast('⚡ Modo Sobrescrever LIGADO: A IA regrava e substitui todos os produtos!');
      } else {
        if (btnModel) {
          btnModel.style.borderColor = 'rgba(239, 68, 68, 0.4)';
          btnModel.style.background = 'rgba(239, 68, 68, 0.08)';
        }
        if (titleModel) {
          titleModel.textContent = '⚡ Sobrescrever: OFF';
          titleModel.style.color = '#F87171';
        }
        if (badgeModel) badgeModel.style.display = 'none';

        if (btnDock) {
          btnDock.style.background = 'rgba(239, 68, 68, 0.14)';
          btnDock.style.borderColor = 'rgba(239, 68, 68, 0.45)';
          btnDock.style.color = '#FCA5A5';
          btnDock.style.boxShadow = 'none';
        }
        if (labelDock) {
          labelDock.textContent = 'Sobrescrever: OFF';
        }

        showToast('Modo Sobrescrever desligado.');
      }
    }

    let currentAgent = 'agent0';`;

if (!content.includes('function toggleForceOverwrite()')) {
  content = content.replace(scriptTarget, scriptRepl);
  console.log('✓ Função toggleForceOverwrite registrada globalmente!');
}

// 3. Atualizar sendAgentStartRequest para sempre ler isForceOverwriteEnabled se for agent2
const startReqTarget = 'const res = await fetch(\'/api/agents/start\', {';
const startReqRepl = `if (payload.agent === 'agent2' && isForceOverwriteEnabled) {
          if (!payload.options) payload.options = {};
          payload.options.force = true;
        }
        const res = await fetch('/api/agents/start', {`;

if (!content.includes('payload.agent === \'agent2\' && isForceOverwriteEnabled')) {
  content = content.replace(startReqTarget, startReqRepl);
  console.log('✓ Interceptor em sendAgentStartRequest adicionado: qualquer chamada do Agente 2 com botão ativo sobrescreverá 100%!');
}

// 4. Inserir botão de sobrescrever também nos cartões de upload de planilha
const oldActionBtnsA2 = 'onclick="startAgentWithFile(\'agent2\', \'${escapeHtml(filePath)}\')"';
const newActionBtnsA2 = 'onclick="startAgentWithFile(\'agent2\', \'${escapeHtml(filePath)}\')"';

fs.writeFileSync(file, content, 'utf8');
console.log('Salvo com sucesso!');
