import fs from 'node:fs';
import path from 'node:path';

const runnerFile = path.resolve('agent3-rpa-magis5/src/runner.mjs');
let content = fs.readFileSync(runnerFile, 'utf8');

const oldTarget = `  // Se um targetSku específico foi informado, prioriza o produto diretamente do catálogo enriquecido
  if (targetSku) {
    const found = candidates.find((i) => i.sku.toUpperCase() === targetSku.toUpperCase());
    if (!found) {
      console.error(\`❌ O SKU '\${targetSku}' não foi encontrado na pasta de produtos enriquecidos (\${PRODUTOS_DIR}) ou possui dados inválidos.\`);
      process.exit(1);
    }
    candidates = [found];
  }`;

const newTarget = `  // Se targetSku (um ou múltiplos SKUs separados por vírgula) foi informado
  if (targetSku) {
    const requestedSkus = targetSku.split(',').map(s => s.trim().toUpperCase()).filter(Boolean);
    const matched = candidates.filter(i => requestedSkus.includes(i.sku.toUpperCase()));
    if (matched.length === 0) {
      console.error(\`❌ Nenhum dos SKUs solicitados ('\${targetSku}') foi encontrado na pasta produtos/ com enriquecimento concluído.\`);
      process.exit(1);
    }
    candidates = matched;
    console.log(\`🎯 Processando especificamente \${candidates.length} SKU(s) solicitados via comando: \${candidates.map(c => c.sku).join(', ')}\`);
  }`;

if (content.includes("const found = candidates.find((i) => i.sku.toUpperCase() === targetSku.toUpperCase());")) {
  content = content.replace(oldTarget, newTarget);
  fs.writeFileSync(runnerFile, content, 'utf8');
  console.log('runner.mjs atualizado para aceitar multiplos SKUs via CLI!');
} else {
  console.log('runner.mjs já atualizado.');
}
