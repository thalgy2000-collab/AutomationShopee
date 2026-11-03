import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';

const url = 'https://www.brkagro.com.br/collections/nossa-senhora-aparecida/products.json?limit=250';
const outputTxt = path.resolve('agent1-scraper/skus_faltando_nossa_senhora.txt');
const csvLote = path.resolve('agent1-scraper/lote_d1fae5.csv');

console.log('=====================================================');
console.log('🔍 INICIANDO VARREDURA: COLEÇÃO NOSSA SENHORA APARECIDA');
console.log('=====================================================\n');

function fetchJson(endpoint) {
  return new Promise((resolve, reject) => {
    https.get(endpoint, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        try {
          resolve(JSON.parse(data));
        } catch (e) {
          reject(e);
        }
      });
    }).on('error', reject);
  });
}

async function run() {
  try {
    console.log('📡 Buscando produtos direto da API da BRK Agro...');
    const result = await fetchJson(url);
    const products = result.products || [];
    console.log(`✓ Encontrados ${products.length} produtos na coleção do site.\n`);

    const siteSkus = [];
    for (const p of products) {
      for (const v of (p.variants || [])) {
        if (v.sku) {
          siteSkus.push({
            sku: v.sku.trim(),
            titulo: p.title,
            opcao: v.title,
            preco: v.price
          });
        }
      }
    }

    console.log(`✓ Total de variações com SKU no site: ${siteSkus.length}`);

    // Carrega SKUs conhecidos da Shopee / lote
    const knownSkus = new Set();
    const produtosDir = path.resolve('agent2-enricher/produtos');
    if (fs.existsSync(produtosDir)) {
      fs.readdirSync(produtosDir).forEach(f => {
        if (f.endsWith('.json')) knownSkus.add(f.replace('.json', '').toUpperCase());
      });
    }

    console.log('\n-----------------------------------------------------');
    console.log('📊 RESULTADO DOS PRODUTOS DA COLEÇÃO:');
    console.log('-----------------------------------------------------');

    const lines = [];
    lines.push(`VARREDURA DA COLECAO NOSSA SENHORA APARECIDA - ${new Date().toLocaleString()}`);
    lines.push('--------------------------------------------------------------------------------');

    let countFaltando = 0;
    const parentSkusFaltando = new Map();

    for (const item of siteSkus) {
      const cleanSku = item.sku.toUpperCase();
      // Pega o código pai aproximado (ex: C02855BL-M -> C02855BL)
      const baseSku = cleanSku.split('-')[0];

      if (!knownSkus.has(cleanSku) && !knownSkus.has(baseSku)) {
        countFaltando++;
        if (!parentSkusFaltando.has(baseSku)) {
          parentSkusFaltando.set(baseSku, {
            titulo: item.titulo,
            variacoes: []
          });
        }
        parentSkusFaltando.get(baseSku).variacoes.push(item.sku);
      }
    }

    console.log(`\n❌ Total de SKUs base faltantes: ${parentSkusFaltando.size}`);
    lines.push(`\nPRODUTOS QUE ESTAO NO SITE E NAO ESTAO NA SHOPEE (${parentSkusFaltando.size} modelos):\n`);

    for (const [base, info] of parentSkusFaltando.entries()) {
      console.log(`\n👉 SKU BASE: ${base} | Produto: ${info.titulo}`);
      lines.push(`[SKU BASE: ${base}] - ${info.titulo}`);
      lines.push(`   Variações: ${info.variacoes.join(', ')}`);
      lines.push('');
    }

    fs.writeFileSync(outputTxt, lines.join('\n'), 'utf8');
    console.log(`\n💾 Relatório salvo em: ${outputTxt}`);
    console.log('=====================================================');

  } catch (err) {
    console.error('❌ Erro na varredura:', err.message);
  }
}

run();
