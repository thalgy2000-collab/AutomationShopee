import fs from 'node:fs';
import path from 'node:path';

const uploadsDir = path.resolve('uploads');
if (fs.existsSync(uploadsDir)) {
  const files = fs.readdirSync(uploadsDir);
  fs.writeFileSync('uploads_list.txt', files.join('\n'), 'utf8');
  console.log('Arquivos em uploads gravados.');
} else {
  console.log('Uploads nao existe.');
}
