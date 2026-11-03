import { SankhyaClient } from "../agent0-sankhya/src/sankhya_client.mjs";
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const PRODUTOS_DIR = path.join(ROOT_DIR, 'agent2-enricher', 'produtos');

const ALL_SKUS = [
  'C02855BL',
  'C02856BL',
  'C02857BL',
  'C02858',
  'C02858BL',
  'C02859',
  'C02859BL',
  'C02860BL',
  'C02861BL',
  'C02862BL',
  'C02863BL',
  'C02864',
  'C02864BL',
  'C02865',
  'C02865BL',
  'C02866BL',
  'C02867BL',
  'C02869BL'
];

async function main() {
  console.log(`🚀 Iniciando extração dos códigos Sankhya para ${ALL_SKUS.length} modelos...`);
  const client = new SankhyaClient({ headless: true });

  const sankhyaMap = new Map(); // childSku -> cod_sankhya

  // Primeiro já coloca os que obtivemos da C02855BL
  sankhyaMap.set('C02855BLPP', '77953');
  sankhyaMap.set('C02855BLP', '77954');
  sankhyaMap.set('C02855BLM', '77955');
  sankhyaMap.set('C02855BLG', '77956');
  sankhyaMap.set('C02855BLGG', '77957');
  sankhyaMap.set('C02855BLG1', '77958');
  sankhyaMap.set('C02855BLG2', '77959');

  try {
    await client.init();
    await client.authenticate();
    await client.page.waitForTimeout(2000);

    const skusToQuery = ALL_SKUS.filter(s => s !== 'C02855BL');

    for (let i = 0; i < skusToQuery.length; i++) {
      const parentSku = skusToQuery[i];
      console.log(`\n[${i + 1}/${skusToQuery.length}] 🔍 Consultando SKU no Sankhya: ${parentSku}...`);

      await client.closeProductsScreen().catch(() => {});
      await client.page.waitForTimeout(1000);
      await client.openProductsScreen();

      try {
        const items = await client.querySku(parentSku);
        if (items && items.length > 0) {
          console.log(`   ✅ Encontradas ${items.length} variações no Sankhya para ${parentSku}`);
          items.forEach(it => {
            const cleanChildSku = it.sku ? it.sku.trim().toUpperCase() : '';
            const cod = it.cod_sankhya ? String(it.cod_sankhya).trim() : '';
            if (cleanChildSku && cod) {
              sankhyaMap.set(cleanChildSku, cod);
              console.log(`      • ${cleanChildSku} -> Código Sankhya: ${cod}`);
            }
          });
        } else {
          console.warn(`   ⚠️ Nenhuma variação encontrada para ${parentSku}`);
        }
      } catch (err) {
        console.warn(`   ⚠️ Erro ao consultar ${parentSku}:`, err.message);
      }
    }
  } finally {
    await client.close();
  }

  console.log(`\n📊 Total de mapeamentos SKU -> Código Sankhya obtidos: ${sankhyaMap.size}`);

  // Salva mapa em disco
  const mapPath = path.join(ROOT_DIR, 'agent2-enricher', 'sankhya_nossa_senhora_map.json');
  fs.writeFileSync(mapPath, JSON.stringify(Object.fromEntries(sankhyaMap), null, 2), 'utf8');
  console.log(`💾 Mapa salvo em: ${mapPath}`);

  // Atualiza os JSONs dos 18 produtos
  let totalVarsUpdated = 0;
  for (const parentSku of ALL_SKUS) {
    const jsonPath = path.join(PRODUTOS_DIR, `${parentSku}.json`);
    if (!fs.existsSync(jsonPath)) continue;

    const data = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
    let changed = false;

    if (Array.isArray(data.variacoes)) {
      data.variacoes.forEach(v => {
        const cleanSku = v.sku.toUpperCase();
        if (sankhyaMap.has(cleanSku)) {
          v.cod_sankhya = sankhyaMap.get(cleanSku);
          totalVarsUpdated++;
          changed = true;
        }
      });
    }

    if (changed) {
      fs.writeFileSync(jsonPath, JSON.stringify(data, null, 2), 'utf8');
      console.log(`✅ Atualizado JSON com códigos Sankhya: ${parentSku}.json`);
    }
  }

  console.log(`\n🎉 Concluído! ${totalVarsUpdated} variações atualizadas com sucesso com o Código Sankhya.`);
}

main().catch(console.error);
