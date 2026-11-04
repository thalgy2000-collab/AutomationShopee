import fs from 'fs';

let c = fs.readFileSync('agent2-enricher/painel.html', 'utf8');

const target = 'async function approvePipelinePublish(sku, approved, isFallback = false) {';
const functionsToAdd = `
    async function chooseEstrutura1ForBatch(skus, decisionId) {
      try {
        const res = await fetch('/api/pipeline/structure-choice', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...getPanelAuthHeaders() },
          body: JSON.stringify({ choice: 'estrutura1', skus, decisionId })
        });
        const data = await res.json();
        if (data.success) {
          showToast('✓ Estrutura 1 ativada! Unificando em 1 anúncio com variações...');
          const card = document.getElementById('decision-card-' + decisionId);
          if (card) {
            card.innerHTML = '<div style="font-size: 0.85rem; color: #10B981; font-weight: 700;">✓ Estrutura 1 selecionada! Gerando anúncio campeão com os modelos...</div>';
          }
        } else {
          showToast('Erro: ' + (data.error || 'Falha ao acionar Estrutura 1'), true);
        }
      } catch (e) {
        showToast('Erro ao processar: ' + e.message, true);
      }
    }

    async function chooseSeparatedForBatch(skus, decisionId) {
      try {
        const res = await fetch('/api/pipeline/structure-choice', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...getPanelAuthHeaders() },
          body: JSON.stringify({ choice: 'individual', skus, decisionId })
        });
        const data = await res.json();
        if (data.success) {
          showToast('✓ Anúncios separados selecionados! Iniciando esteira sequencial...');
          const card = document.getElementById('decision-card-' + decisionId);
          if (card) {
            card.innerHTML = '<div style="font-size: 0.85rem; color: #38BDF8; font-weight: 700;">✓ Anúncios individuais selecionados. Esteira iniciando SKU a SKU...</div>';
          }
        } else {
          showToast('Erro: ' + (data.error || 'Falha ao acionar esteira'), true);
        }
      } catch (e) {
        showToast('Erro ao processar: ' + e.message, true);
      }
    }

`;

if (!c.includes('chooseEstrutura1ForBatch')) {
  c = c.replace(target, functionsToAdd + target);
  fs.writeFileSync('agent2-enricher/painel.html', c, 'utf8');
  fs.writeFileSync('painel.html', c, 'utf8');
  console.log('Successfully injected structure choice functions');
} else {
  console.log('Already present');
}
