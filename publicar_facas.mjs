import { spawn } from 'node:child_process';
import path from 'node:path';

const skus = ['FACA01', 'FACA02', 'FACA03', 'FACA04', 'FACA05', 'FACA06', 'KITFACA-BAINHA01'];
const rpaDir = path.resolve('agent3-rpa-magis5');

console.log('═══════════════════════════════════════════════════════════');
console.log('  🚀 PUBLICACAO EM LOTE NO MAGIS5: FACAS E KITS');
console.log('  SKUs:', skus.join(', '));
console.log('═══════════════════════════════════════════════════════════\n');

async function runSku(sku) {
  return new Promise((resolve) => {
    console.log(`\n▶️ INICIANDO PUBLICACAO: ${sku}...`);
    const proc = spawn(process.execPath, ['src/runner.mjs', '--sku', sku, '--publish', '--headed'], {
      cwd: rpaDir,
      stdio: 'inherit'
    });

    proc.on('close', (code) => {
      console.log(`⏹️ Finalizado ${sku} com codigo ${code}`);
      resolve(code === 0);
    });

    proc.on('error', (err) => {
      console.error(`❌ Erro no processo de ${sku}:`, err.message);
      resolve(false);
    });
  });
}

async function main() {
  const results = {};
  for (const sku of skus) {
    const success = await runSku(sku);
    results[sku] = success ? 'SUCESSO' : 'ERRO';
  }

  console.log('\n═══════════════════════════════════════════════════════════');
  console.log('  📊 RESULTADO DA PUBLICACAO');
  console.log('═══════════════════════════════════════════════════════════');
  for (const [s, res] of Object.entries(results)) {
    console.log(`  ${s}: ${res === 'SUCESSO' ? '✅ PUBLICADO' : '❌ FALHOU'}`);
  }
}

main();
