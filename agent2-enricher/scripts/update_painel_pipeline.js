import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const painelPath = path.resolve(__dirname, '../painel.html');
const rootPainelPath = path.resolve(__dirname, '../../painel.html');

let content = fs.readFileSync(painelPath, 'utf8').replace(/\r\n/g, '\n');

// 1. Remove the continuous pipeline button from HTML
const oldStrip = `      <!-- ⚡ BARRA DA ESTEIRA DE AUTOMAÇÃO (PIPELINE CONTÍNUO) -->
      <div class="wa-esteira-strip" style="display: flex; align-items: center; justify-content: space-between; padding: 0.45rem 1rem; background: rgba(16, 21, 36, 0.7); border-bottom: 1px solid rgba(255, 255, 255, 0.07); gap: 8px;">
        <div style="display: flex; align-items: center; gap: 6px; min-width: 0;">
          <!-- Toggle Esteira Contínua -->
          <button id="btn-toggle-continuous" onclick="toggleContinuousPipeline()" title="Esteira Contínua: avança automaticamente entre agentes sem intervenção" style="display: inline-flex; align-items: center; gap: 5px; padding: 4px 10px; border-radius: 6px; font-size: 0.72rem; font-weight: 700; cursor: pointer; border: 1px solid rgba(16, 185, 129, 0.35); background: rgba(16, 185, 129, 0.12); color: #34d399; transition: all 0.2s; white-space: nowrap;">
            <svg id="continuous-icon" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"></polyline><polyline points="1 20 1 14 7 14"></polyline><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"></path></svg>
            <span id="continuous-label">Esteira Contínua: ON</span>
          </button>
        </div>`;

const newStrip = `      <!-- ⚡ BARRA DE STATUS DA ESTEIRA & LOTE ATIVO -->
      <div class="wa-esteira-strip" style="display: flex; align-items: center; justify-content: space-between; padding: 0.45rem 1rem; background: rgba(16, 21, 36, 0.7); border-bottom: 1px solid rgba(255, 255, 255, 0.07); gap: 8px;">
        <div style="display: flex; align-items: center; gap: 6px; min-width: 0;">
          <span style="font-size: 0.72rem; font-weight: 700; color: #38bdf8; display: inline-flex; align-items: center; gap: 5px; background: rgba(56, 189, 248, 0.12); border: 1px solid rgba(56, 189, 248, 0.3); padding: 3px 8px; border-radius: 6px;">
            <span>👥</span> Sala dos Agentes = Esteira
          </span>
        </div>`;

if (content.includes(oldStrip)) {
  content = content.replace(oldStrip, newStrip);
  console.log('✓ Removed btn-toggle-continuous from HTML');
} else {
  console.warn('⚠️ oldStrip not matched');
}

// 2. Remove toggleContinuousPipeline JS and auto-advance
const oldToggleJs = `    // Esteira Contínua: padrão ATIVA (ON) por solicitação do usuário, com persistência em localStorage
    const savedPipelinePref = localStorage.getItem('shopee_continuous_pipeline_enabled');
    let isContinuousPipelineEnabled = savedPipelinePref !== null ? (savedPipelinePref === 'true') : true;

    function updateContinuousPipelineUi() {
      const btn = document.getElementById('btn-toggle-continuous');
      const label = document.getElementById('continuous-label');
      if (isContinuousPipelineEnabled) {
        if (btn) {
          btn.style.background = 'rgba(16, 185, 129, 0.15)';
          btn.style.borderColor = 'rgba(16, 185, 129, 0.4)';
          btn.style.color = '#34d399';
        }
        if (label) label.textContent = 'Esteira Contínua: ON';
      } else {
        if (btn) {
          btn.style.background = '';
          btn.style.borderColor = '';
          btn.style.color = '';
        }
        if (label) label.textContent = 'Esteira Contínua: OFF';
      }
    }

    function toggleContinuousPipeline() {
      isContinuousPipelineEnabled = !isContinuousPipelineEnabled;
      localStorage.setItem('shopee_continuous_pipeline_enabled', isContinuousPipelineEnabled ? 'true' : 'false');
      updateContinuousPipelineUi();
      if (isContinuousPipelineEnabled) {
        showToast('Esteira Contínua ATIVADA: os agentes executarão em sequência automaticamente.');
      } else {
        showToast('Esteira Contínua Desativada (modo avanço manual).');
      }
    }`;

const newToggleJs = `    // A esteira é disparada na Sala dos Agentes (grupo). Os chats individuais operam como tarefas isoladas sem auto-avanço.
    let isContinuousPipelineEnabled = false;

    function updateContinuousPipelineUi() {
      // Botão removido — a sala dos agentes comanda a esteira
    }

    function toggleContinuousPipeline() {
      showToast('A esteira roda na Sala dos Agentes enviando uma lista de SKUs!');
    }`;

if (content.includes(oldToggleJs)) {
  content = content.replace(oldToggleJs, newToggleJs);
  console.log('✓ Replaced toggleContinuousPipeline in JS');
} else {
  console.warn('⚠️ oldToggleJs not matched');
}

// 3. Remove auto-advance timeout in agent2 Estrutura 1 completion
const oldAg2Estr1 = `        if (autoPublish || isContinuousPipelineEnabled) {
          appendBotMessage('agent2', '🔄 *Esteira Contínua Ativada:* Avançando automaticamente para o **Agente 3 (Magis5 RPA)** em 3 segundos...');
          setTimeout(() => {
            publishEstrutura1Now(prod.sku);
          }, 3000);
        }`;
const newAg2Estr1 = `        if (autoPublish) {
          publishEstrutura1Now(prod.sku);
        }`;

if (content.includes(oldAg2Estr1)) {
  content = content.replace(oldAg2Estr1, newAg2Estr1);
  console.log('✓ Removed auto-advance from agent2 Estrutura 1');
}

// 4. Remove auto-advance in showAgent0ResultCard
const oldAg0Advance = `      if (isContinuousPipelineEnabled) {
        appendBotMessage('agent0', '🔄 *Esteira Contínua Ativada:* Avançando automaticamente para o **Agente 1 (Download de Fotos)** em 3 segundos...');
        setTimeout(() => {
          goToNextAgent('agent1', 'runAgent1Auto');
        }, 3000);
      }`;
if (content.includes(oldAg0Advance)) {
  content = content.replace(oldAg0Advance, '// Chat individual: tarefa isolada sem auto-avanço');
  console.log('✓ Removed auto-advance from agent0');
}

// 5. Remove auto-advance in agent2 enrichment
const oldAg2Advance = `      if (isContinuousPipelineEnabled && enriquecidos > 0) {
        appendBotMessage('agent2', \`🔄 *Esteira Contínua Ativada:* Avançando automaticamente para o **Agente 3 (Magis5 RPA)** com \${enriquecidos} produto(s) em 3 segundos...\`);
        setTimeout(() => {
          goToNextAgent('agent3', 'runAgent3Auto');
        }, 3000);
      }`;
if (content.includes(oldAg2Advance)) {
  content = content.replace(oldAg2Advance, '// Chat individual: tarefa isolada sem auto-avanço');
  console.log('✓ Removed auto-advance from agent2 completion');
}

// 6. Remove auto-advance in handleAgentCompletion (agent2 -> agent3)
const oldHandleCompletionAg2 = `        if (isContinuousPipelineEnabled) {
          appendBotMessage('agent2', '🔄 *Esteira Contínua Ativada:* Avançando automaticamente para o **Agente 3 (Magis5 RPA)** em 3 segundos...');
          setTimeout(() => {
            goToNextAgent('agent3', 'runAgent3Auto');
          }, 3000);
        }`;
if (content.includes(oldHandleCompletionAg2)) {
  content = content.replace(oldHandleCompletionAg2, '// Chat individual: tarefa isolada sem auto-avanço');
  console.log('✓ Removed auto-advance from handleAgentCompletion agent2');
}

// 7. Add client-side pipeline support functions if not already present
if (!content.includes('approvePipelinePublish(')) {
  const pipelineClientFunctions = `
    // ─────────────────────────────────────────────────────────────────────────
    // Integração da Esteira na Sala dos Agentes (Pipeline & Checkpoints)
    // ─────────────────────────────────────────────────────────────────────────
    async function approvePipelinePublish(sku, approved) {
      try {
        const res = await fetch('/api/pipeline/approve-publish', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...getPanelAuthHeaders() },
          body: JSON.stringify({ sku, approved })
        });
        const data = await res.json();
        if (data.success) {
          showToast(approved ? \`✓ Publicação do SKU \${sku} aprovada!\` : \`SKU \${sku} pulado.\`);
          const card = document.querySelector(\`[id^="card-approval_publish_\${sku}"]\`);
          if (card) {
            card.innerHTML = approved
              ? \`<div style="font-size: 0.82rem; color: #10B981; font-weight: 700;">✓ Publicação autorizada pelo operador. Wall-E executando publicação na Shopee...</div>\`
              : \`<div style="font-size: 0.82rem; color: #EF4444; font-weight: 700;">✕ Publicação pulada pelo operador.</div>\`;
          }
        }
      } catch (e) {
        showToast('Erro ao enviar decisão: ' + e.message, true);
      }
    }

    async function triggerPipelineRetryFailed() {
      try {
        const res = await fetch('/api/pipeline/command', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...getPanelAuthHeaders() },
          body: JSON.stringify({ command: 'retomar_falhos' })
        });
        const data = await res.json();
        if (data.success) {
          showToast('🔄 Retomando execução apenas para os SKUs que falharam...');
        }
      } catch (e) {
        showToast('Erro ao retomar falhas: ' + e.message, true);
      }
    }

    async function triggerPipelineForSkus(skus) {
      try {
        const res = await fetch('/api/pipeline/start', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...getPanelAuthHeaders() },
          body: JSON.stringify({ skus })
        });
        const data = await res.json();
        if (data.success) {
          showToast(\`🚀 Esteira iniciada para \${data.total} SKU(s)!\`);
        } else {
          showToast('Erro ao iniciar esteira: ' + data.error, true);
        }
      } catch (e) {
        showToast('Erro na requisição: ' + e.message, true);
      }
    }

    async function triggerRoomDiscussionAfterAmbiguous() {
      appendUserMessage('Por favor, discutam sobre esses SKUs e analisem eventuais divergências na sala.', 'group_room');
      await sendRoomDiscussionPrompt('Por favor, discutam sobre esses SKUs e analisem eventuais divergências na sala.');
    }

    // Inspeciona se há esteira ativa ou interrompida ao carregar a sala
    async function checkActivePipelineStatus() {
      try {
        const res = await fetch('/api/pipeline/active', { headers: getPanelAuthHeaders() });
        const data = await res.json();
        if (data.success && data.run && data.run.status === 'interrupted') {
          appendBotMessage('group_room', \`⚠️ **Uma esteira anterior foi interrompida.** Deseja retomar a execução?\`, \`
            <div style="margin-top: 8px;">
              <button class="btn-action-primary" style="background: #3B82F6; padding: 6px 14px; font-size: 0.82rem;" onclick="triggerPipelineRetryFailed()">
                ▶️ Retomar Esteira Interrompida
              </button>
            </div>
          \`);
        }
      } catch (e) {}
    }
`;

  const scriptEnd = '  </script>\n  </div><!-- fecha .shopee-main-wrapper -->';
  if (content.includes(scriptEnd)) {
    content = content.replace(scriptEnd, pipelineClientFunctions + '\n' + scriptEnd);
    console.log('✓ Added pipelineClientFunctions to painel.html');
  }
}

fs.writeFileSync(painelPath, content, 'utf8');
fs.writeFileSync(rootPainelPath, content, 'utf8');
console.log('Saved painel.html and agent2-enricher/painel.html successfully.');
