import fs from 'node:fs';
import path from 'node:path';
import xlsx from 'xlsx';

const possiblePaths = [
  'C:\\Users\\thalgy lino\\Desktop\\Vendas_Jan-Out_e_Produtos_Sem_Vendas.xlsx',
  'C:\\Users\\thalgy lino\\Downloads\\Vendas_Jan-Out_e_Produtos_Sem_Vendas.xlsx',
  'C:\\Users\\marke\\Desktop\\Vendas_Jan-Out_e_Produtos_Sem_Vendas.xlsx',
  'C:\\Users\\marke\\Downloads\\Vendas_Jan-Out_e_Produtos_Sem_Vendas.xlsx',
  'C:\\Users\\thalgy lino\\.gemini\\antigravity-ide\\scratch\\shopee-automation\\uploads\\Vendas_Jan-Out_e_Produtos_Sem_Vendas.xlsx',
  'C:\\Users\\thalgy lino\\.gemini\\antigravity-ide\\scratch\\shopee-automation\\Vendas_Jan-Out_e_Produtos_Sem_Vendas.xlsx'
];

function findFile() {
  for (const p of possiblePaths) {
    if (fs.existsSync(p)) return p;
  }
  
  // Procura no Desktop e Downloads por nome parecido
  const dirs = [
    'C:\\Users\\thalgy lino\\Desktop',
    'C:\\Users\\thalgy lino\\Downloads',
    'C:\\Users\\marke\\Desktop',
    'C:\\Users\\marke\\Downloads'
  ];

  for (const d of dirs) {
    if (fs.existsSync(d)) {
      try {
        const files = fs.readdirSync(d);
        for (const f of files) {
          if (f.toLowerCase().includes('vendas_jan') || f.toLowerCase().includes('produtos_sem_vendas')) {
            return path.join(d, f);
          }
        }
      } catch (e) {}
    }
  }
  return null;
}

const found = findFile();
console.log('ARQUIVO_ENCONTRADO:', found);

if (found) {
  const wb = xlsx.readFile(found);
  console.log('ABAS_PLANILHA:', wb.SheetNames);
  
  const facasQuery = ['FACA', 'CANIVETE', 'CUTELO', 'CHAIRA', 'BAINHA'];
  
  for (const sheetName of wb.SheetNames) {
    const sheet = wb.Sheets[sheetName];
    const rows = xlsx.utils.sheet_to_json(sheet);
    console.log(`\nAba "${sheetName}": ${rows.length} linhas.`);
    
    const matches = rows.filter(r => {
      const str = JSON.stringify(r).toUpperCase();
      return facasQuery.some(q => str.includes(q));
    });
    
    console.log(`Itens relacionados a facas/cutelaria na aba "${sheetName}": ${matches.length}`);
    if (matches.length > 0) {
      console.log('Amostra de itens encontrados:', JSON.stringify(matches.slice(0, 10), null, 2));
    }
  }
}
