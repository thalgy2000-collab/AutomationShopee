import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const TARGET_SKUS = [
  'C02860BL',
  'C02861BL',
  'C02867BL',
  'C02858',
  'C02858BL'
];

function runSku(sku) {
  return new Promise((resolve) => {
    console.log(`\n================================================================`);
    console.log(`🚀 Cadastrando no Magis5: ${sku} (com códigos numéricos Sankhya)`);
    console.log(`================================================================\n`);

    const runnerPath = path.join(ROOT_DIR, 'agent3-rpa-magis5', 'src', 'runner.mjs');
    const child = spawn(process.execPath, [runnerPath, '--sku', sku, '--publish', '--headless'], {
      cwd: ROOT_DIR,
      stdio: 'inherit'
    });

    child.on('close', (code) => {
      console.log(`🏁 Concluído ${sku} com código ${code}`);
      resolve(code === 0);
    });

    child.on('error', (err) => {
      console.error(`❌ Erro no processo do SKU ${sku}:`, err.message);
      resolve(false);
    });
  });
}

async function main() {
  console.log(`📋 Total de produtos para cadastrar no Magis5: ${TARGET_SKUS.length}`);
  const results = [];

  for (let i = 0; i < TARGET_SKUS.length; i++) {
    const sku = TARGET_SKUS[i];
    console.log(`\n[${i + 1}/${TARGET_SKUS.length}] Processando ${sku}...`);
    const ok = await runSku(sku);
    results.push({ sku, success: ok });
  }

  console.log(`\n══════════════════════════════════════════════════════`);
  console.log(`📊 RESUMO FINAL DE SALVAMENTO NO MAGIS5:`);
  console.log(`Total: ${results.length}`);
  console.log(`Sucessos: ${results.filter(r => r.success).length}`);
  console.log(`Falhas: ${results.filter(r => !r.success).length}`);
  results.forEach(r => {
    console.log(`  • ${r.sku}: ${r.success ? '✅ Cadastrado' : '❌ Falha'}`);
  });
  console.log(`══════════════════════════════════════════════════════`);
}

main().catch(console.error);
