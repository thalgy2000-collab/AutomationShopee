import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { parse } from 'csv-parse/sync';
import { enhanceDirectory, DEFAULT_STUDIO_PROFILE } from './imageEnhancer.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_DIR = path.join(__dirname, 'downloads');

function extractSkusFromInputCsv(csvPath) {
  try {
    if (!csvPath || !fs.existsSync(csvPath)) return [];
    const ext = path.extname(csvPath).toLowerCase();
    if (ext !== '.csv') return [];
    const content = fs.readFileSync(csvPath, 'utf8');
    const records = parse(content, {
      columns: true,
      skip_empty_lines: true,
      relax_column_count: true,
      bom: true,
    });
    const skus = new Set();
    for (const row of records) {
      const candidate =
        row.SKU ||
        row.sku ||
        row.Codigo ||
        row.CODIGO ||
        row['Código'] ||
        row.Referencia ||
        row.REFERENCIA ||
        Object.values(row)[0];
      if (candidate && typeof candidate === 'string' && candidate.trim()) {
        skus.add(candidate.trim());
      }
    }
    return Array.from(skus);
  } catch {
    return [];
  }
}

async function run() {
  const args = process.argv.slice(2);
  let targetDir = DEFAULT_DIR;
  let skuFilter = null;
  let limit = null;
  let profile = DEFAULT_STUDIO_PROFILE;
  let force = false;
  let inputFile = null;

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--dir' && args[i + 1]) {
      targetDir = path.resolve(args[i + 1]);
      i++;
    } else if (args[i] === '--sku' && args[i + 1]) {
      skuFilter = args[i + 1];
      i++;
    } else if (args[i] === '--limit' && args[i + 1]) {
      limit = parseInt(args[i + 1], 10);
      i++;
    } else if (args[i] === '--profile' && args[i + 1]) {
      profile = args[i + 1];
      i++;
    } else if (args[i] === '--input' && args[i + 1]) {
      inputFile = path.resolve(args[i + 1]);
      i++;
    } else if (args[i] === '--force') {
      force = true;
    }
  }

  // Se recebeu --input (CSV do lote ativo) e não recebeu --sku explícito, filtra pelos SKUs do lote
  if (!skuFilter && inputFile) {
    const csvSkus = extractSkusFromInputCsv(inputFile);
    if (csvSkus.length > 0) {
      skuFilter = csvSkus.join(',');
    }
  }

  console.log('==============================================================');
  console.log('🎨 LEONARDO DA VINCI — Estúdio & Realismo (Sharp Pipeline)');
  console.log(`📂 Diretório Alvo: ${targetDir}`);
  console.log(`🎛️ Perfil: ${profile}${force ? ' (forçar reprocessamento)' : ' (idempotente)'}`);
  if (skuFilter) console.log(`🔍 Filtro SKU(s): ${skuFilter}`);
  if (limit) console.log(`🔢 Limite de Fotos: ${limit}`);
  console.log('==============================================================\n');

  const startTime = Date.now();
  const res = await enhanceDirectory(targetDir, {
    skuFilter,
    limit,
    profile,
    force,
    enforceShopee1200: true,
  });
  const durationSec = ((Date.now() - startTime) / 1000).toFixed(2);
  const totalPhotosOk = res.totalProcessed + res.totalSkipped;

  console.log('\n==============================================================');
  console.log(`✅ Concluído em ${durationSec}s!`);
  console.log(`   ✨ Fotos tratadas agora: ${res.totalProcessed}`);
  console.log(`   ⏭️ Fotos já tratadas (idempotente): ${res.totalSkipped}`);
  console.log(`   📦 SKUs cobertos (${res.skusTreated.length}): ${res.skusTreated.join(', ') || 'nenhum'}`);
  console.log(`   ❌ Erros: ${res.totalErrors}`);
  console.log('==============================================================');

  // Linha estruturada para telemetria do server.mjs e pipeline_runner.mjs
  const telemetryPayload = {
    success: res.totalErrors === 0 || totalPhotosOk > 0,
    processed: res.totalProcessed,
    skipped: res.totalSkipped,
    totalPhotos: totalPhotosOk,
    errors: res.totalErrors,
    skusTreated: res.skusTreated,
    profile: res.profile,
    durationSec: Number(durationSec),
    summary: `${totalPhotosOk} fotos tratadas, ${res.totalErrors} erros`,
  };
  console.log(`LEONARDO_RESULT ${JSON.stringify(telemetryPayload)}`);
}

run().catch((err) => {
  console.error('❌ Erro fatal no script de melhoria:', err);
  console.log(
    `LEONARDO_RESULT ${JSON.stringify({
      success: false,
      processed: 0,
      skipped: 0,
      totalPhotos: 0,
      errors: 1,
      error: err.message,
      summary: `0 fotos tratadas, 1 erro`,
    })}`
  );
  process.exit(1);
});
