import fs from 'node:fs';

const facasShopee = JSON.parse(fs.readFileSync('facas_shopee_planilha.json', 'utf8'));

console.log('--- BUSCANDO QUALQUER MENCAO DE KITFACA OU CHAIRA NA SHOPEE ---');
facasShopee.forEach(item => {
  const str = JSON.stringify(item);
  if (str.toUpperCase().includes('KITFACA') || str.toUpperCase().includes('CHAIRA')) {
    console.log(`[ABA: ${item.aba}] SKU: ${item.__EMPTY_1} | Titulo: ${item.__EMPTY}`);
  }
});
