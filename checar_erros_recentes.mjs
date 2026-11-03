import fs from 'node:fs';
import path from 'node:path';

const shotsDir = path.resolve('agent3-rpa-magis5/screenshots');
if (fs.existsSync(shotsDir)) {
  const files = fs.readdirSync(shotsDir).map(f => {
    const stat = fs.statSync(path.join(shotsDir, f));
    return { name: f, time: stat.mtimeMs, date: stat.mtime.toLocaleString('pt-BR') };
  }).sort((a, b) => b.time - a.time);

  console.log('--- ULTIMOS SCREENSHOTS DE ERRO/SUCESSO (AGENTE 3) ---');
  files.slice(0, 10).forEach(f => console.log(`${f.date} -> ${f.name}`));
} else {
  console.log('Pasta screenshots nao existe.');
}
