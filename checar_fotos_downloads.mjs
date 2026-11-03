import fs from 'node:fs';
import path from 'node:path';

const dlDir = path.resolve('agent1-scraper/downloads');
const facas = ['FACA11', 'FACA13', 'FACA17', 'FACA29', 'FACA30', 'FACA31', 'CARBONO25'];

console.log('--- FOTOS EM agent1-scraper/downloads/ ---');
facas.forEach(f => {
  const p = path.join(dlDir, f);
  if (fs.existsSync(p)) {
    const files = fs.readdirSync(p);
    console.log(`[${f}] -> ${files.length} fotos encontradas.`);
  } else {
    console.log(`[${f}] -> Pasta NÃO EXISTE.`);
  }
});
