import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { restoreFromLocalOriginals } from './imageEnhancer.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_DOWNLOADS_DIR = path.join(__dirname, 'downloads');
const SHOPIFY_BASE_URL = 'https://www.brkagro.com.br';

async function searchShopifyProduct(sku) {
  const url = `${SHOPIFY_BASE_URL}/search/suggest.json?q=${encodeURIComponent(sku)}&resources[type]=product`;
  const res = await fetch(url, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
    },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) return null;
  const data = await res.json();

  const products = data?.resources?.results?.products || [];
  if (products.length === 0) return null;

  const exactMatch = products.find(
    (p) =>
      p.title?.toUpperCase().includes(sku.toUpperCase()) ||
      p.url?.toUpperCase().includes(sku.toUpperCase())
  );
  const chosen = exactMatch || products[0];

  const handleMatch = chosen.url?.match(/\/products\/([^?/#]+)/);
  if (!handleMatch) return null;

  const prodUrl = `${SHOPIFY_BASE_URL}/products/${handleMatch[1]}.js`;
  const prodRes = await fetch(prodUrl, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
    },
    signal: AbortSignal.timeout(15000),
  });
  if (!prodRes.ok) return null;

  return await prodRes.json();
}

async function downloadOriginalImage(imageUrl, destPath) {
  const cleanUrl = imageUrl.startsWith('//') ? `https:${imageUrl}` : imageUrl;
  const maxResUrl = cleanUrl.replace(/_(\d+x\d+|\d+x|x\d+|small|medium|large|grande|compact|master)\./i, '.');

  const response = await fetch(maxResUrl, {
    signal: AbortSignal.timeout(20000),
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
    },
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const arrBuf = await response.arrayBuffer();
  fs.writeFileSync(destPath, Buffer.from(arrBuf));
  return arrBuf.byteLength;
}

async function run() {
  const args = process.argv.slice(2);
  let targetDir = DEFAULT_DOWNLOADS_DIR;
  let skuFilter = null;
  let forceRemote = false;

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--dir' && args[i + 1]) {
      targetDir = path.resolve(args[i + 1]);
      i++;
    } else if (args[i] === '--sku' && args[i + 1]) {
      skuFilter = args[i + 1];
      i++;
    } else if (args[i] === '--remote') {
      forceRemote = true;
    }
  }

  console.log('==============================================================');
  console.log('🔄 RESTAURADOR DE IMAGENS ORIGINAIS (Backup Local originals/ + Fallback Shopify)');
  console.log(`📂 Diretório: ${targetDir}`);
  if (skuFilter) console.log(`🔍 Filtro SKU(s): ${skuFilter}`);
  console.log('==============================================================\n');

  let restoredSkusCount = 0;
  let restoredFilesCount = 0;
  let errorsCount = 0;

  // 1. Prioriza restauração instantânea a partir da pasta local `originals/`
  if (!forceRemote) {
    const localSummary = restoreFromLocalOriginals(targetDir, { skuFilter });
    restoredSkusCount += localSummary.restoredSkus.length;
    restoredFilesCount += localSummary.restoredFiles;
    errorsCount += localSummary.errors;

    if (localSummary.restoredFiles > 0 && localSummary.missingBackupSkus.length === 0) {
      console.log('\n==============================================================');
      console.log('🎉 Restauração local (originals/) concluída com sucesso!');
      console.log(`   ✅ SKUs Restaurados: ${restoredSkusCount}`);
      console.log(`   📸 Imagens Originais Restauradas: ${restoredFilesCount}`);
      console.log(`   ❌ Erros: ${errorsCount}`);
      console.log('==============================================================');
      console.log(
        `LEONARDO_RESTORE_RESULT ${JSON.stringify({
          success: errorsCount === 0,
          restoredSkus: restoredSkusCount,
          restoredFiles: restoredFilesCount,
          errors: errorsCount,
          summary: `${restoredFilesCount} fotos originais restauradas (${restoredSkusCount} SKUs)`,
        })}`
      );
      return;
    }
  }

  // 2. Fallback: caso algum SKU não possua pasta `originals/`, baixa novamente da Shopify
  if (!fs.existsSync(targetDir)) {
    console.error('❌ Pasta downloads não encontrada.');
    process.exit(1);
  }

  const skuFilterSet = skuFilter
    ? new Set(
        String(skuFilter)
          .split(',')
          .map((s) => s.trim().toUpperCase())
          .filter(Boolean)
      )
    : null;

  const entries = fs.readdirSync(targetDir, { withFileTypes: true });
  const skuFolders = entries.filter((e) => {
    if (!e.isDirectory() || e.name === 'originals' || e.name === '3x4' || e.name.startsWith('.')) return false;
    if (!skuFilterSet) return true;
    const upper = e.name.toUpperCase();
    for (const f of skuFilterSet) {
      if (upper === f || upper.startsWith(f)) return true;
    }
    return false;
  });

  for (const folder of skuFolders) {
    const sku = folder.name;
    const skuPath = path.join(targetDir, sku);
    // Se já tem originals/ e não estamos forçando remoto, já foi restaurado no passo 1
    if (!forceRemote && fs.existsSync(path.join(skuPath, 'originals'))) {
      continue;
    }

    const existingFiles = fs
      .readdirSync(skuPath)
      .filter((f) => /\.(jpe?g|png|webp)$/i.test(f))
      .sort();

    if (existingFiles.length === 0) continue;

    process.stdout.write(`🔍 [${sku}] Buscando originais na loja (fallback remoto)... `);
    try {
      const productData = await searchShopifyProduct(sku);
      if (!productData || !productData.images || productData.images.length === 0) {
        console.log('⚠️ Produto não encontrado na busca.');
        errorsCount++;
        continue;
      }

      const images = productData.images;
      const countToRestore = Math.min(existingFiles.length, images.length);
      let skuRestoredCount = 0;

      for (let i = 0; i < countToRestore; i++) {
        const fileName = existingFiles[i];
        const destFile = path.join(skuPath, fileName);
        const imgUrl = images[i];
        await downloadOriginalImage(imgUrl, destFile);
        skuRestoredCount++;
        restoredFilesCount++;
      }

      console.log(`✅ Restaurado! (${skuRestoredCount} fotos originais salvas)`);
      restoredSkusCount++;
    } catch (err) {
      console.log(`❌ Erro: ${err.message}`);
      errorsCount++;
    }
  }

  console.log('\n==============================================================');
  console.log('🎉 Restauração concluída!');
  console.log(`   ✅ SKUs Restaurados: ${restoredSkusCount}`);
  console.log(`   📸 Imagens Originais Baixadas/Restauradas: ${restoredFilesCount}`);
  console.log(`   ❌ Erros/Avisos: ${errorsCount}`);
  console.log('==============================================================');
  console.log(
    `LEONARDO_RESTORE_RESULT ${JSON.stringify({
      success: restoredFilesCount > 0 || errorsCount === 0,
      restoredSkus: restoredSkusCount,
      restoredFiles: restoredFilesCount,
      errors: errorsCount,
      summary: `${restoredFilesCount} fotos originais restauradas (${restoredSkusCount} SKUs)`,
    })}`
  );
}

run().catch((err) => {
  console.error('❌ Erro fatal:', err);
  process.exit(1);
});
