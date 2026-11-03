import fs from 'node:fs';
import path from 'node:path';

const lastExec = JSON.parse(fs.readFileSync('agent2-enricher/historico_agentes.json', 'utf8'))[0];
console.log('Ultima execucao:', lastExec.id, lastExec.agentId, lastExec.summary);
console.log('Detalhes:', lastExec.details);
