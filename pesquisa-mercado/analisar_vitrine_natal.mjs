/**
 * Analisa páginas de LOJA da Shopee salvas manualmente (Ctrl+S) e procura sinais de
 * decoração/campanha de Natal na vitrine. Não acessa a internet: só lê os arquivos locais.
 *
 * Uso:
 *   node pesquisa-mercado/analisar_vitrine_natal.mjs                 (lê páginas de loja salvas em Downloads nos últimos 3 dias)
 *   node pesquisa-mercado/analisar_vitrine_natal.mjs --dias 7
 *   node pesquisa-mercado/analisar_vitrine_natal.mjs "<arquivo1.html>" "<arquivo2.html>"
 *
 * Saída em pesquisa-mercado/resultados/<data>/vitrine_natal/:
 *   - resumo_vitrine_natal.xlsx / .json
 *   - <loja>_banners.jpg  (imagens largas da página, para conferência visual)
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const require = createRequire(import.meta.url);
const XLSX = require(path.join(ROOT, 'agent3-rpa-magis5/node_modules/xlsx'));
let sharp = null;
for (const p of ['agent1-scraper', 'agent2-enricher', 'agent6-ai-images', 'agent3-rpa-magis5']) {
  try { sharp = require(path.join(ROOT, p, 'node_modules/sharp')); break; } catch { /* tenta o próximo */ }
}

// ---------- Arquivos de entrada ----------
const args = process.argv.slice(2);
const diasIdx = args.indexOf('--dias');
const DIAS = diasIdx >= 0 ? Number(args[diasIdx + 1]) : 3;
let files = args.filter((a, i) => !a.startsWith('--') && args[i - 1] !== '--dias');
if (!files.length) {
  const dl = path.join(os.homedir(), 'Downloads');
  const limite = Date.now() - DIAS * 864e5;
  files = fs.readdirSync(dl)
    .filter(f => /\.html?$/i.test(f) && /Loja Online|Shopee Brasil/i.test(f) && !/em Promo/i.test(f))
    .map(f => path.join(dl, f))
    .filter(f => fs.statSync(f).mtimeMs >= limite);
}
if (!files.length) {
  console.log('Nenhuma página de loja encontrada. Salve as lojas com Ctrl+S em Downloads e rode de novo.');
  process.exit(1);
}

// ---------- Palavras-chave ----------
const NATAL = /\b(natal|natalin[oa]s?|papai noel|noel|feliz natal|boas festas|christmas|xmas|merry|árvore de natal|arvore de natal|amigo secreto|fim de ano|final de ano|ano novo|r[eé]veillon)\b/gi;
const PRESENTE = /\b(presentes?|presentear|dia dos pais|kit presente)\b/gi;
const CAMPANHA = /\b(12\.12|12\/12|dezembro|black friday|cyber monday|frete gr[aá]tis|cupom|cupons|desconto de loja)\b/gi;

const decode = s => s.replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ');
const count = (txt, re) => { const m = txt.match(re) || []; const by = {}; m.forEach(w => { const k = w.toLowerCase(); by[k] = (by[k] || 0) + 1; }); return { total: m.length, by }; };
const fmt = c => Object.entries(c.by).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} (${v})`).join(', ');

const outDir = path.join(__dirname, 'resultados', new Date().toISOString().slice(0, 10), 'vitrine_natal');
fs.mkdirSync(outDir, { recursive: true });

async function bannersSheet(file, slug) {
  if (!sharp) return { n: 0, sheet: null };
  const dir = file.replace(/\.html?$/i, '_files');
  if (!fs.existsSync(dir)) return { n: 0, sheet: null };
  const wide = [];
  for (const f of fs.readdirSync(dir)) {
    const p = path.join(dir, f);
    if (fs.statSync(p).size < 15000 || /\.(js|css|download|html?|svg)$/i.test(f)) continue;
    try {
      const m = await sharp(p).metadata();
      // Banners de decoração de loja são largos (ex.: 1200x600, 1200x400) ou grandes
      if (m.width >= 600 && m.width / m.height >= 1.4) wide.push({ p, w: m.width, h: m.height });
    } catch { /* não é imagem */ }
  }
  if (!wide.length) return { n: 0, sheet: null };
  const tiles = [];
  for (const b of wide.slice(0, 12)) {
    tiles.push(await sharp(b.p).resize(600, 300, { fit: 'contain', background: '#fff' }).jpeg().toBuffer());
  }
  const cols = 2, rows = Math.ceil(tiles.length / cols);
  const sheet = path.join(outDir, `${slug}_banners.jpg`);
  await sharp({ create: { width: cols * 600, height: rows * 300, channels: 3, background: '#fff' } })
    .composite(tiles.map((t, i) => ({ input: t, left: (i % cols) * 600, top: Math.floor(i / cols) * 300 })))
    .jpeg({ quality: 80 }).toFile(sheet);
  return { n: wide.length, sheet };
}

const resumo = [];
for (const file of files) {
  const html = fs.readFileSync(file, 'utf8');
  const title = decode((html.match(/<title>([^<]*)<\/title>/) || [])[1] || path.basename(file));
  const loja = title.replace(/,?\s*Loja Online.*$/i, '').replace(/\s*\|\s*Shopee.*$/i, '').trim();
  const slug = loja.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\W+/g, '_').slice(0, 40);
  const shopid = (html.match(/shop\/(\d{6,})/) || html.match(/-i\.(\d+)\.\d+/) || [])[1] || '';

  const body = html.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ');
  const texto = decode(body.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ');
  const alts = [...body.matchAll(/alt="([^"]*)"/g)].map(m => decode(m[1])).join(' | ');

  // Produtos da vitrine com tema de Natal/presente no título
  const prods = []; const seen = new Set();
  for (const m of body.matchAll(/<a[^>]+href="[^"]*-i\.(\d+)\.(\d+)[^"]*"[^>]*>([\s\S]*?)<\/a>/g)) {
    if (seen.has(m[2])) continue; seen.add(m[2]);
    const t = decode((m[3].match(/alt="([^"]*)"/) || [])[1] || '');
    if (t) prods.push(t);
  }
  const prodNatal = prods.filter(t => new RegExp(NATAL.source, 'i').test(t));
  const prodPresente = prods.filter(t => new RegExp(PRESENTE.source, 'i').test(t));

  const cN = count(texto + ' ' + alts, NATAL);
  const cP = count(texto + ' ' + alts, PRESENTE);
  const cC = count(texto, CAMPANHA);
  const { n: nBanners, sheet } = await bannersSheet(file, slug);

  resumo.push({
    loja, shopid,
    natal_ocorrencias: cN.total, natal_termos: fmt(cN),
    presente_ocorrencias: cP.total, presente_termos: fmt(cP),
    campanha_termos: fmt(cC),
    produtos_na_pagina: prods.length,
    produtos_com_natal_no_titulo: prodNatal.length,
    exemplos_natal: prodNatal.slice(0, 5).join(' || '),
    produtos_com_presente_no_titulo: prodPresente.length,
    exemplos_presente: prodPresente.slice(0, 5).join(' || '),
    banners_largos: nBanners,
    imagem_banners: sheet || '',
    arquivo: file
  });
}

const wb = XLSX.utils.book_new();
XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(resumo), 'Vitrine Natal');
XLSX.writeFile(wb, path.join(outDir, 'resumo_vitrine_natal.xlsx'));
fs.writeFileSync(path.join(outDir, 'resumo_vitrine_natal.json'), JSON.stringify(resumo, null, 2));

console.log(`\n${resumo.length} loja(s) analisada(s) → ${outDir}`);
console.table(resumo.map(r => ({
  loja: r.loja.slice(0, 30), natal: r.natal_ocorrencias, presente: r.presente_ocorrencias,
  prod_natal: r.produtos_com_natal_no_titulo, prod_presente: r.produtos_com_presente_no_titulo,
  banners: r.banners_largos
})));
console.log('\nConfira as imagens *_banners.jpg: a decoração da vitrine costuma ser imagem, não texto.');
