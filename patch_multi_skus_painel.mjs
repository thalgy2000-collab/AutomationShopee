import fs from 'node:fs';
import path from 'node:path';

const file = path.resolve('agent2-enricher/painel.html');
let content = fs.readFileSync(file, 'utf8');

// Modifica o tratamento de input do Agente 3 para permitir multiplos SKUs separados por virgula ou espaco
const target = `        // 3. Detecção de SKU individual para publicação (ex: C02826 ou C02822)
        const cleanSku = raw.replace(/^(publicar|enviar|magis5|shopee|sku)\\s*[:=]?\\s*/i, '').trim();
        if (/^[A-Za-z0-9_-]{3,25}$/.test(cleanSku)) {
          appendBotMessage('agent3', \`Iniciando publicação do SKU **\${cleanSku.toUpperCase()}** no Magis5...\`);
          sendAgentStartRequest({
            agent: 'agent3',
            options: {
              sku: cleanSku.toUpperCase(),
              dryRun: false
            }
          });
          return;
        }`;

const replacement = `        // 3. Detecção de múltiplos SKUs ou SKU individual para publicação (ex: FACA11, FACA13 ou C02826)
        const cleanSkusStr = raw.replace(/^(publicar|enviar|magis5|shopee|skus?|codigos?)\\s*[:=]?\\s*/i, '').trim();
        const detectedSkus = cleanSkusStr
          .split(/[,\\s\\+;]+/)
          .map(s => s.trim().toUpperCase())
          .filter(s => /^[A-Z0-9_\\-]{3,30}$/.test(s));

        if (detectedSkus.length > 0) {
          if (detectedSkus.length === 1) {
            appendBotMessage('agent3', \`Iniciando publicação do SKU **\${detectedSkus[0]}** no Magis5...\`);
          } else {
            appendBotMessage('agent3', \`🚀 **Iniciando publicação em lote de \${detectedSkus.length} produtos no Magis5:**\\n\` + detectedSkus.map((s, idx) => \`• [\${idx + 1}/\${detectedSkus.length}] \`\${s}\`\`).join('\\n'));
          }

          sendAgentStartRequest({
            agent: 'agent3',
            options: {
              sku: detectedSkus.join(','),
              dryRun: false
            }
          });
          return;
        }`;

if (content.includes('// 3. Detecção de SKU individual para publicação')) {
  content = content.replace(target, replacement);
  fs.writeFileSync(file, content, 'utf8');
  console.log('Painel atualizado para aceitar múltiplos SKUs no Agente 3!');
} else {
  console.log('Alvo já modificado ou não encontrado.');
}
