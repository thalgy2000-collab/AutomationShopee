import fs from 'node:fs';
import path from 'node:path';

const file = path.resolve('agent2-enricher/painel.html');
let content = fs.readFileSync(file, 'utf8');

// 1. Inserir botão de alternância de Forçar/Sobrescrever na barra de modelos do Agente 2
const oldModelBarAnchor = '<button class="model-btn btn-quota-reset" onclick="resetAiQuotas()"';
const newToggleBtn = `<button class="model-btn" id="btn-toggle-force-overwrite" onclick="toggleForceOverwrite()"
        title="Quando ativado, o Agente 2 regrava e sobrescreve mesmo produtos que já foram enriquecidos anteriormente">
        <span class="m-title" id="force-overwrite-title">⚡ Sobrescrever: OFF</span>
        <span class="m-badge" id="badge-force-overwrite" style="display:none; background: #EF4444; color: #fff;">ATIVO</span>
      </button>

      <button class="model-btn btn-quota-reset" onclick="resetAiQuotas()"`;

if (!content.includes('toggleForceOverwrite()')) {
  content = content.replace(oldModelBarAnchor, newToggleBtn);
}

// 2. Adicionar o chip "Forçar Re-enriquecer Lote" nas opções do Agente 2
const oldChipAnchor = "{ label: 'Resetar Limites de IA', action: 'resetAiQuotas' }";
const newChipGroup = "{ label: '⚡ Forçar Reenriquecer Lote (Sobrescrever)', action: 'runAgent2ForceAll' },\n          { label: 'Resetar Limites de IA', action: 'resetAiQuotas' }";
if (!content.includes('runAgent2ForceAll')) {
  content = content.replace(oldChipAnchor, newChipGroup);
}

// 3. Atualizar função startAgent2WithActiveModel e adicionar toggleForceOverwrite
const oldFuncAnchor = 'function startAgent2WithActiveModel(force = false) {';
const newFuncs = `let isForceOverwriteEnabled = false;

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
        showToast('⚡ Modo Sobrescrever ATIVADO: A IA reprocessará todos os produtos!');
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

if (!content.includes('toggleForceOverwrite() {')) {
  content = content.replace(oldFuncAnchor, newFuncs);
  content = content.replace('force: Boolean(force)', 'force: Boolean(shouldForce)');
}

// 4. Adicionar o case no executeChipAction
const oldCaseAnchor = "case 'runAgent2WithActiveBatch':\n          startAgent2WithActiveModel();\n          break;";
const newCaseGroup = `case 'runAgent2WithActiveBatch':
          startAgent2WithActiveModel();
          break;

        case 'runAgent2ForceAll':
          appendUserMessage('Forçar Reenriquecimento Completo do Lote (Sobrescrever)');
          startAgent2WithActiveModel(true);
          break;`;

if (!content.includes('runAgent2ForceAll')) {
  content = content.replace(oldCaseAnchor, newCaseGroup);
}

fs.writeFileSync(file, content, 'utf8');
console.log('Painel HTML atualizado com sucesso com opção de sobrescrever!');
