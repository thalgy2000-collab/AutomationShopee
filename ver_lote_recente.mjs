import xlsx from 'xlsx';
import path from 'node:path';
import fs from 'node:fs';

const p = path.resolve('uploads/planilha_sankhya_1792669368707.xlsx');
if (fs.existsSync(p)) {
  const wb = xlsx.readFile(p);
  const sheet = wb.Sheets[wb.SheetNames[0]];
  const rows = xlsx.utils.sheet_to_json(sheet);
  console.log(`Planilha tem ${rows.length} linhas.`);
  console.log('SKUs na planilha:', rows.map(r => r.sku || r.SKU || r['Código'] || r['Codigo']));
} else {
  console.log('Nao existe');
}
