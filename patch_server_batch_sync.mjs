import fs from 'node:fs';
import path from 'node:path';

const serverFile = path.resolve('agent2-enricher/server.mjs');
let content = fs.readFileSync(serverFile, 'utf8');

// Modifica as linhas onde ele verifica se lotePath existe para SEMPRE extrair a planilha quando um inputFile for fornecido
const oldA2Check = `        // Se lote_d1fae5.csv ainda não existe ou se foi explicitamente solicitado recriar
        if (!fs.existsSync(lotePath) || options.forceExtract) {
          try {
            const script = path.join(SCRAPER_DIR, 'create_lote.mjs');
            execFileSync(process.execPath, [script, '--input', fullPath, '--output', lotePath, '--color', 'TODAS'], { cwd: SCRAPER_DIR });
            addLog(\`⚡ [LOTE SINCRONIZADO] Planilha \${path.basename(fullPath)} extraída para \${path.basename(lotePath)} (todos os produtos).\`);
          } catch (e) {
            console.error('Erro ao extrair lote para Agente 2:', e.message);
          }
        }`;

const newA2Check = `        // Sempre sincroniza a planilha selecionada para o lote ativo
        try {
          const script = path.join(SCRAPER_DIR, 'create_lote.mjs');
          execFileSync(process.execPath, [script, '--input', fullPath, '--output', lotePath, '--color', 'TODAS'], { cwd: SCRAPER_DIR });
          addLog(\`⚡ [LOTE SINCRONIZADO] Planilha \${path.basename(fullPath)} extraída para \${path.basename(lotePath)} (todos os produtos).\`);
        } catch (e) {
          console.error('Erro ao extrair lote para Agente 2:', e.message);
        }`;

if (content.includes(oldA2Check)) {
  content = content.replace(oldA2Check, newA2Check);
  fs.writeFileSync(serverFile, content, 'utf8');
  console.log('server.mjs atualizado para sincronizar qualquer nova planilha imediatamente!');
} else {
  console.log('Padrão já atualizado ou não encontrado.');
}
