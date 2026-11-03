import fs from 'node:fs';

const facasShopee = JSON.parse(fs.readFileSync('facas_shopee_planilha.json', 'utf8'));

console.log('--- TODOS OS ITENS DE CUTELARIA NA SHOPEE ENCONTRADOS NA SUA PLANILHA ---');
const list = facasShopee.map(item => {
  return {
    item_id: item["Anúncios ATIVOS sem nenhuma venda (jan–ago + 1–15/out). Setembro sem dado por produto – confira antes de agir."] || item.item_id || item.Item_ID,
    titulo: item["__EMPTY"] || item.Nome || item.Titulo || item.item_name,
    sku: item["__EMPTY_1"] || item.SKU || item.sku,
    aba: item.aba,
    status_shopee: item["__EMPTY_11"] || "Ativo"
  };
});

fs.writeFileSync('tabela_resumo_shopee.json', JSON.stringify(list, null, 2), 'utf8');
console.log(`Total: ${list.length}`);
console.log(JSON.stringify(list, null, 2));
