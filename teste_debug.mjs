import fs from 'node:fs';

const report = JSON.parse(fs.readFileSync('relatorio_cruzamento_facas.json', 'utf8'));
const facasShopee = JSON.parse(fs.readFileSync('facas_shopee_planilha.json', 'utf8'));

console.log('Total analisado:', report.length);
console.log('Facas na planilha Shopee:', facasShopee.length);
