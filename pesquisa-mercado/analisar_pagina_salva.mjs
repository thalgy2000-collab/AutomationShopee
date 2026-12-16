/**
 * Lê uma página de busca da Shopee salva manualmente (Ctrl+S) e gera planilha.
 * Uso: node pesquisa-mercado/analisar_pagina_salva.mjs "<arquivo.html>" ["palavra-chave"]
 * Não acessa a internet — só lê o arquivo local.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const XLSX = require(path.join(__dirname, '../agent3-rpa-magis5/node_modules/xlsx'));

const file = process.argv[2];
const html = fs.readFileSync(file, 'utf8');
const keyword = process.argv[3] || ((html.match(/<title>([^<]*?) em Promo/) || [])[1]) || 'busca';
const decode = s => s.replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ');
const num = s => (s ? parseFloat(s.replace(/\./g, '').replace(',', '.')) : null);

const re = /<a[^>]+href="([^"]*-i\.(\d+)\.(\d+)[^"]*)"[^>]*>([\s\S]*?)<\/a>/g;
const rows = []; const seen = new Set(); let m;
while ((m = re.exec(html))) {
  if (seen.has(m[3])) continue; seen.add(m[3]);
  const inner = m[4];
  const titulo = decode((inner.match(/alt="([^"]*)"/) || [])[1] || '');
  const parts = inner.replace(/<[^>]+>/g, '\n').split('\n').map(s => decode(s).trim()).filter(Boolean);
  const text = parts.join(' | ');
  const preco = num((text.match(/R\$ \| ([\d.]+,\d{2})/) || [])[1]);
  const soldM = text.match(/([\d.,]+)(mil)?\+? [Vv]endido/);
  let vendidos = soldM ? num(soldM[1]) : 0;
  if (soldM && soldM[2]) vendidos *= 1000;
  const nota = parseFloat((text.match(/\| ([1-5]\.\d) \|/) || [])[1]) || null;
  const desconto = parseInt((text.match(/-(\d+)%/) || [])[1]) || null;
  const local = (text.match(/\| ([A-ZÁÉÍÓÚÂÊÔÃÕ][^|…]+?) \| …/) || [])[1] || null;
  const t = titulo.toLowerCase();
  rows.push({
    palavra_chave: keyword,
    posicao: rows.length + 1,
    bloco: local ? 'resultado' : 'topo (anúncio de loja)',
    titulo, preco, tipo_preco: /no Pix/.test(text) ? 'Pix' : /com cupom/.test(text) ? 'cupom' : '',
    desconto_perc: desconto, vendidos, nota, local,
    tem_bainha: /bainha|estojo/.test(t), tem_chaira: /chaira|afiador/.test(t), tem_garfo: /garfo|tridente/.test(t),
    personalizado: /personaliz|laser|gravação|nome/.test(t),
    medida: (titulo.match(/(\d{1,2})\s*(pol|''|'|"|p\b)/i) || [])[1] || null,
    aco: /carbono/.test(t) ? 'Carbono' : /inox|steel/.test(t) ? 'Inox' : /disco/.test(t) ? 'Disco de arado' : null,
    tamanho_titulo: titulo.length,
    shopid: m[2], itemid: m[3],
    link: `https://shopee.com.br/product/${m[2]}/${m[3]}`
  });
}

const outDir = path.join(__dirname, 'resultados', new Date().toISOString().slice(0, 10));
fs.mkdirSync(outDir, { recursive: true });
const base = 'concorrentes_' + keyword.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\W+/g, '_');
const wb = XLSX.utils.book_new();
XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), 'Anúncios');
XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet([...rows].sort((a, b) => b.vendidos - a.vendidos)), 'Por vendidos');
XLSX.writeFile(wb, path.join(outDir, base + '.xlsx'));
fs.writeFileSync(path.join(outDir, base + '.json'), JSON.stringify(rows, null, 2));
console.log(`${rows.length} anúncios → ${path.join(outDir, base + '.xlsx')}`);
console.table(rows.map(r => ({ pos: r.posicao, bloco: r.bloco, preco: r.preco, vend: r.vendidos, nota: r.nota, uf: r.local, titulo: r.titulo.slice(0, 60) })));
