import https from 'node:https';

function fetchUrl(url) {
  return new Promise((resolve, reject) => {
    https.get(url, { headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' } }, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => resolve(data));
    }).on('error', reject);
  });
}

async function main() {
  try {
    const jsonStr = await fetchUrl('https://www.brkagro.com.br/collections/facas-de-churrasco/products.json?limit=250');
    const data = JSON.parse(jsonStr);
    console.log(`TOTAL_PRODUTOS_COLECAO: ${data.products.length}`);
    const list = data.products.map(p => ({
      id: p.id,
      title: p.title,
      handle: p.handle,
      variants: p.variants.map(v => ({ sku: v.sku, title: v.title, price: v.price, available: v.available }))
    }));
    console.log(JSON.stringify(list, null, 2));
  } catch (err) {
    console.error('Erro ao buscar produtos.json:', err.message);
  }
}

main();
