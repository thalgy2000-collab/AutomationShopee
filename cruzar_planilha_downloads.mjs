import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import xlsx from 'xlsx';

function searchDownloads() {
  const homeDir = os.homedir();
  const possibleDirs = [
    path.join(homeDir, 'Downloads'),
    'C:\\Users\\thalgy lino\\Downloads',
    'C:\\Users\\marke\\Downloads'
  ];

  for (const dir of possibleDirs) {
    if (fs.existsSync(dir)) {
      const files = fs.readdirSync(dir);
      for (const f of files) {
        if (f.toLowerCase().includes('vendas_jan') || f.toLowerCase().includes('produtos_sem_vendas')) {
          return path.join(dir, f);
        }
      }
    }
  }
  return null;
}

const filePath = searchDownloads();
console.log('ARQUIVO_ENCONTRADO:', filePath);

if (!filePath) {
  console.log('Nao foi possivel encontrar a planilha em Downloads.');
  process.exit(1);
}

const wb = xlsx.readFile(filePath);
console.log('ABAS_ENCONTRADAS:', wb.SheetNames);

const facasQuery = ['FACA', 'CANIVETE', 'CUTELO', 'CHAIRA', 'BAINHA'];

const allShopeeProducts = [];

for (const name of wb.SheetNames) {
  const sheet = wb.Sheets[name];
  const rows = xlsx.utils.sheet_to_json(sheet);
  console.log(`\nLendo aba "${name}" com ${rows.length} registros...`);
  
  rows.forEach(r => {
    const rowStr = JSON.stringify(r);
    const upper = rowStr.toUpperCase();
    if (facasQuery.some(q => upper.includes(q))) {
      allShopeeProducts.push({
        aba: name,
        ...r
      });
    }
  });
}

console.log(`\nTOTAL DE PRODUTOS DE CUTELARIA NA PLANILHA DA SHOPEE: ${allShopeeProducts.length}`);
fs.writeFileSync('facas_shopee_planilha.json', JSON.stringify(allShopeeProducts, null, 2), 'utf8');

// Agora comparamos com a lista da colecao / lote_d1fae5
const activeCsvPath = path.resolve('agent1-scraper/lote_d1fae5.csv');
let activeList = [];
if (fs.existsSync(activeCsvPath)) {
  const csvContent = fs.readFileSync(activeCsvPath, 'utf8');
  const lines = csvContent.split('\n').filter(Boolean);
  const header = lines[0].split(',');
  for (let i = 1; i < lines.length; i++) {
    const parts = lines[i].split(',');
    activeList.push({
      sku: parts[0]?.trim(),
      cod_sankhya: parts[1]?.trim(),
      titulo: parts[2]?.trim()
    });
  }
}

console.log(`\nTOTAL DE ITENS NO LOTE SANKHYA: ${activeList.length}`);

const report = [];

for (const item of activeList) {
  if (!item.sku) continue;
  
  // Procura se o item esta na planilha da Shopee
  const match = allShopeeProducts.find(p => {
    const str = JSON.stringify(p).toUpperCase();
    return str.includes(item.sku.toUpperCase()) || (item.cod_sankhya && str.includes(item.cod_sankhya));
  });

  report.push({
    sku: item.sku,
    cod_sankhya: item.cod_sankhya,
    titulo: item.titulo,
    na_shopee: Boolean(match),
    dados_shopee: match ? { aba: match.aba, sku: match.SKU || match.sku || match['Código'] || match['Codigo'], titulo: match.Nome || match.nome || match.Titulo || match.titulo || match['Descrição'] } : null
  });
}

fs.writeFileSync('relatorio_cruzamento_facas.json', JSON.stringify(report, null, 2), 'utf8');
console.log('Relatorio de cruzamento salvo com sucesso em relatorio_cruzamento_facas.json!');
