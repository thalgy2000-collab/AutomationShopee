import fs from 'node:fs';

const report = JSON.parse(fs.readFileSync('relatorio_cruzamento_facas.json', 'utf8'));

const naShopee = report.filter(r => r.na_shopee);
const foraDaShopee = report.filter(r => !r.na_shopee && r.sku && r.sku !== '452');

console.log('--- RESUMO EXECUTIVO ---');
console.log(`TOTAL ANALISADOS: ${report.length}`);
console.log(`JA CADASTRADOS NA SHOPEE: ${naShopee.length}`);
console.log(`NAO CADASTRADOS NA SHOPEE (PENDENTES): ${foraDaShopee.length}`);

console.log('\n--- LISTA DOS QUE JA ESTAO NA SHOPEE ---');
naShopee.forEach(item => {
  console.log(`[${item.sku}] (Cód ${item.cod_sankhya}) - ${item.titulo} -> Aba: ${item.dados_shopee?.aba}`);
});

console.log('\n--- LISTA DOS QUE NAO ESTAO NA SHOPEE (FALTAM PUBLICAR) ---');
foraDaShopee.forEach(item => {
  console.log(`[${item.sku}] (Cód ${item.cod_sankhya}) - ${item.titulo}`);
});
