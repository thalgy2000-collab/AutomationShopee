import fs from 'node:fs';
import path from 'node:path';

const dir = 'agent3-rpa-magis5/screenshots';
try {
  const files = fs.readdirSync(dir)
    .map(f => ({ name: f, time: fs.statSync(path.join(dir, f)).mtime.getTime() }))
    .sort((a, b) => b.time - a.time)
    .slice(0, 10);
  console.log(JSON.stringify(files, null, 2));
} catch (e) {
  console.error(e.message);
}
