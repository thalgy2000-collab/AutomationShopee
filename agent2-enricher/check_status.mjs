import fs from 'node:fs';
import { parse } from 'csv-parse/sync';
import { groupRecordsByParent } from './grouping.mjs';

const csvContent = fs.readFileSync('../agent1-scraper/lote_d1fae5.csv', 'utf-8');
const records = parse(csvContent, { columns: true, skip_empty_lines: true });
const groups = groupRecordsByParent(records);

for (const g of groups) {
  const jsonExists = fs.existsSync(`produtos/${g.parentSku}.json`);
  const statuses = [...new Set(g.items.map(it => it.status))];
  console.log(`${g.parentSku.padEnd(16)} | JSON: ${String(jsonExists).padEnd(5)} | Statuses: ${statuses.join(', ')}`);
}
