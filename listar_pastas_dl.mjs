import fs from 'node:fs';
import path from 'node:path';

const dlDir = path.resolve('agent1-scraper/downloads');
if (fs.existsSync(dlDir)) {
  const dirs = fs.readdirSync(dlDir);
  const facaDirs = dirs.filter(d => d.toUpperCase().includes('FACA') || d.toUpperCase().includes('CARBONO'));
  console.log('Pastas de facas em downloads:', facaDirs);
}
