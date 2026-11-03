import fs from 'node:fs';
import path from 'node:path';

const prodDir = path.resolve('agent2-enricher/produtos');
const facas = ['FACA11', 'FACA13', 'FACA17', 'FACA29', 'FACA30', 'FACA31', 'CARBONO25', 'KITFACA-BAINHA01', '04074', '04075', '04083', '05060', '04008', 'CT-01'];

console.log('--- VERIFICANDO ARQUIVOS JSON ENRIQUECIDOS EM PRODUTOS/ ---');
facas.forEach(f => {
  const p = path.join(prodDir, `${f}.json`);
  if (fs.existsSync(p)) {
    try {
      const data = JSON.parse(fs.readFileSync(p, 'utf8'));
      console.log(`[${f}] -> EXISTE! Título: "${data.titulo_shopee}" | Status: ${data.status || 'enriched'}`);
    } catch (e) {
      console.log(`[${f}] -> Arquivo corrompido ou erro JSON.`);
    }
  } else {
    console.log(`[${f}] -> NÃO EXISTE`);
  }
});
