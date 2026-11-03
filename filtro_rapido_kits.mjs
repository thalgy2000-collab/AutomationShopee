import fs from 'node:fs';

const raw = fs.readFileSync('facas_shopee_planilha.json', 'utf8');
const items = JSON.parse(raw);

const kits = items.filter(i => {
  const t = JSON.stringify(i).toUpperCase();
  return t.includes('KIT') || t.includes('CHAIRA') || t.includes('BAINHA0');
});

console.log('Total encontrados:', kits.length);
kits.forEach(k => console.log('SKU:', k.__EMPTY_1, '| Titulo:', k.__EMPTY));
