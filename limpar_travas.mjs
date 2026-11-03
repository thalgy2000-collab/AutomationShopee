import fs from 'node:fs';
import path from 'node:path';

const quotasFile = path.resolve('agent2-enricher/.quota_limits.json');
const lockFile = path.resolve('agent2-enricher/.agent_lock');

if (fs.existsSync(quotasFile)) {
  fs.unlinkSync(quotasFile);
  console.log('Quotas resetadas!');
}
if (fs.existsSync(lockFile)) {
  fs.unlinkSync(lockFile);
  console.log('Lock liberado!');
}
