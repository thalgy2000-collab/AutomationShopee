/**
 * Pesquisa de Mercado Shopee — Kits de Facas / Faca + Bainha
 *
 * Abre a busca pública da Shopee (shopee.com.br) com o perfil persistente
 * `browser_profile_shopee`, captura os dados que a própria página carrega
 * (resposta da busca) e, em último caso, lê os cards do DOM.
 *
 * Saídas em pesquisa-mercado/resultados/<data>/:
 *   - concorrentes_facas.json  (dados brutos normalizados)
 *   - concorrentes_facas.xlsx  (abas: Anúncios, Lojas, Palavras-chave, Resumo)
 *   - concorrentes_facas.csv
 *
 * Uso:
 *   node pesquisa-mercado/pesquisa_facas.mjs
 *   node pesquisa-mercado/pesquisa_facas.mjs --limit 50 --keywords "kit faca e chaira,faca com bainha"
 *
 * Se aparecer captcha/login, resolva manualmente na janela — o script aguarda.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const require = createRequire(import.meta.url);
const { chromium } = require(path.join(ROOT, 'agent3-rpa-magis5/node_modules/playwright'));
const XLSX = require(path.join(ROOT, 'agent3-rpa-magis5/node_modules/xlsx'));

// ---------- Parâmetros ----------
const args = process.argv.slice(2);
const getArg = (name, def) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : def;
};
const LIMIT = Number(getArg('limit', 50));
const DEFAULT_KEYWORDS = [
  'kit faca e chaira',
  'kit faca chaira bainha couro',
  'faca com bainha de couro',
  'kit faca churrasco com bainha',
  'faca campeira com bainha',
  'kit faca gaucha'
];
const KEYWORDS = getArg('keywords', '') ? getArg('keywords').split(',').map(s => s.trim()).filter(Boolean) : DEFAULT_KEYWORDS;
const USER_DATA_DIR = path.resolve(ROOT, process.env.SHOPEE_USER_DATA_DIR || 'browser_profile_shopee');
const today = new Date().toISOString().slice(0, 10);
const OUT_DIR = path.join(__dirname, 'resultados', today);
fs.mkdirSync(OUT_DIR, { recursive: true });

const sleep = ms => new Promise(r => setTimeout(r, ms));
const rand = (a, b) => a + Math.floor(Math.random() * (b - a));

// ---------- Normalização da resposta da busca ----------
const money = v => (typeof v === 'number' && v > 0 ? +(v / 100000).toFixed(2) : null);

function normalizeApiItem(raw, keyword, position) {
  const b = raw.item_basic || raw.item_data || raw;
  if (!b || !b.itemid) return null;
  const rating = b.item_rating || {};
  const ratingCount = Array.isArray(rating.rating_count) ? rating.rating_count[0] : null;
  const variations = (b.tier_variations || [])
    .map(t => `${t.name}: ${(t.options || []).join(' / ')}`)
    .join(' | ');
  return {
    palavra_chave: keyword,
    posicao: position,
    patrocinado: !!(raw.adsid || raw.campaignid || b.adsid),
    titulo: b.name,
    preco: money(b.price),
    preco_min: money(b.price_min),
    preco_max: money(b.price_max),
    preco_original: money(b.price_before_discount),
    desconto: b.raw_discount || (b.discount ? parseInt(String(b.discount), 10) : null) || null,
    vendidos_total: b.historical_sold ?? null,
    vendidos_30d: b.sold ?? null,
    avaliacao: rating.rating_star ? +rating.rating_star.toFixed(2) : null,
    num_avaliacoes: ratingCount,
    curtidas: b.liked_count ?? null,
    estoque: b.stock ?? null,
    local_loja: b.shop_location || null,
    loja_nome: b.shop_name || null,
    shopid: b.shopid,
    itemid: b.itemid,
    loja_oficial: !!b.is_official_shop,
    loja_indicada: !!(b.shopee_verified || b.is_preferred_plus_seller),
    frete_gratis: !!(b.show_free_shipping),
    marca: b.brand || null,
    variacoes: variations || null,
    criado_em: b.ctime ? new Date(b.ctime * 1000).toISOString().slice(0, 10) : null,
    imagem: b.image ? `https://down-br.img.susercontent.com/file/${b.image}` : null,
    link: `https://shopee.com.br/product/${b.shopid}/${b.itemid}`,
    fonte: 'api'
  };
}

// ---------- Fallback: leitura dos cards ----------
async function scrapeDom(page, keyword) {
  const cards = await page.$$eval('a[href*="-i."]', as => as.map(a => {
    const href = a.href;
    const m = href.match(/-i\.(\d+)\.(\d+)/);
    const text = a.innerText || '';
    const img = a.querySelector('img');
    return {
      href, shopid: m ? +m[1] : null, itemid: m ? +m[2] : null,
      titulo: (img && img.alt) || text.split('\n')[0],
      text
    };
  }));
  const seen = new Set();
  const out = [];
  for (const c of cards) {
    if (!c.itemid || seen.has(c.itemid)) continue;
    seen.add(c.itemid);
    const priceM = c.text.match(/R\$\s*([\d.]+,\d{2})/);
    const soldM = c.text.match(/([\d.,]+)\s*(mil)?\s*vendidos?/i);
    let sold = null;
    if (soldM) {
      sold = parseFloat(soldM[1].replace(/\./g, '').replace(',', '.'));
      if (soldM[2]) sold *= 1000;
    }
    out.push({
      palavra_chave: keyword, posicao: out.length + 1, patrocinado: /Patrocinado|Ad\b/i.test(c.text),
      titulo: c.titulo, preco: priceM ? parseFloat(priceM[1].replace(/\./g, '').replace(',', '.')) : null,
      preco_min: null, preco_max: null, preco_original: null, desconto: null,
      vendidos_total: sold, vendidos_30d: null, avaliacao: null, num_avaliacoes: null, curtidas: null,
      estoque: null, local_loja: null, loja_nome: null, shopid: c.shopid, itemid: c.itemid,
      loja_oficial: false, loja_indicada: false, frete_gratis: /frete gr[aá]tis/i.test(c.text),
      marca: null, variacoes: null, criado_em: null, imagem: null, link: c.href.split('?')[0], fonte: 'dom'
    });
  }
  return out;
}

// ---------- Coleta por palavra-chave ----------
async function collectKeyword(page, keyword) {
  const captured = [];
  const onResponse = async res => {
    const url = res.url();
    if (!/\/api\/v4\/search\/search_items|\/api\/v4\/search\/search_items_v2|search_items/.test(url)) return;
    try {
      const json = await res.json();
      const items = json.items || json.data?.items || [];
      if (items.length) captured.push(...items);
    } catch { /* ignora */ }
  };
  page.on('response', onResponse);

  const results = [];
  const pages = Math.ceil(LIMIT / 60);
  for (let p = 0; p < pages && results.length < LIMIT; p++) {
    captured.length = 0;
    const url = `https://shopee.com.br/search?keyword=${encodeURIComponent(keyword)}&page=${p}`;
    console.log(`  → ${url}`);
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });

    // Aguarda o usuário resolver login/captcha se necessário (até 3 min)
    const t0 = Date.now();
    while (Date.now() - t0 < 180000) {
      const u = page.url();
      if (/captcha|verify|login|buyer\/login/i.test(u)) {
        if ((Date.now() - t0) % 15000 < 2000) console.log('  ⚠️  Login/captcha detectado — resolva na janela do navegador...');
        await sleep(2000);
        continue;
      }
      if (captured.length) break;
      const hasCards = await page.$('a[href*="-i."]').catch(() => null);
      if (hasCards && Date.now() - t0 > 8000) break;
      await sleep(1000);
    }
    // Rola a página para carregar tudo (imagens/cards lazy)
    for (let i = 0; i < 8; i++) { await page.mouse.wheel(0, 1200); await sleep(rand(400, 900)); }
    await sleep(1500);

    let pageItems;
    if (captured.length) {
      pageItems = captured.map((it, i) => normalizeApiItem(it, keyword, p * 60 + i + 1)).filter(Boolean);
    } else {
      console.log('  (dados da busca não capturados — usando leitura dos cards)');
      pageItems = (await scrapeDom(page, keyword)).map((it, i) => ({ ...it, posicao: p * 60 + i + 1 }));
    }
    results.push(...pageItems);
    await sleep(rand(3000, 6000));
  }
  page.off('response', onResponse);
  return results.slice(0, LIMIT);
}

// ---------- Análises ----------
const STOP = new Set('de da do das dos e com para em a o as os p/ c/ - | + kit 1 2 3 un und unid peça peças pc pcs'.split(' '));
function termFrequency(titles, n = 1) {
  const freq = new Map();
  for (const t of titles) {
    const words = t.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9" ]/g, ' ').split(/\s+/).filter(w => w && !STOP.has(w));
    const seen = new Set();
    for (let i = 0; i + n <= words.length; i++) {
      const g = words.slice(i, i + n).join(' ');
      if (seen.has(g)) continue;
      seen.add(g);
      freq.set(g, (freq.get(g) || 0) + 1);
    }
  }
  return [...freq.entries()].sort((a, b) => b[1] - a[1]);
}

const median = arr => {
  const s = arr.filter(v => typeof v === 'number').sort((a, b) => a - b);
  if (!s.length) return null;
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : +((s[m - 1] + s[m]) / 2).toFixed(2);
};

function buildAnalysis(rows) {
  const unique = [...new Map(rows.map(r => [r.itemid, r])).values()];
  // Lojas
  const shops = new Map();
  for (const r of unique) {
    const k = r.shopid;
    const s = shops.get(k) || { shopid: k, loja_nome: r.loja_nome, local: r.local_loja, anuncios: 0, vendidos_total: 0, vendidos_30d: 0, precos: [], aparicoes_palavras: new Set(), oficial: r.loja_oficial, indicada: r.loja_indicada, link_loja: `https://shopee.com.br/shop/${k}` };
    s.anuncios++;
    s.vendidos_total += r.vendidos_total || 0;
    s.vendidos_30d += r.vendidos_30d || 0;
    if (r.preco) s.precos.push(r.preco);
    shops.set(k, s);
  }
  for (const r of rows) shops.get(r.shopid)?.aparicoes_palavras.add(r.palavra_chave);
  const shopRows = [...shops.values()].map(s => ({
    ...s, preco_mediano: median(s.precos), precos: undefined,
    palavras_em_que_aparece: [...s.aparicoes_palavras].join(', '), aparicoes_palavras: undefined
  })).sort((a, b) => b.vendidos_total - a.vendidos_total);

  // Resumo por palavra-chave
  const resumo = KEYWORDS.map(k => {
    const rs = rows.filter(r => r.palavra_chave === k);
    return {
      palavra_chave: k, anuncios: rs.length,
      patrocinados: rs.filter(r => r.patrocinado).length,
      preco_min: Math.min(...rs.map(r => r.preco).filter(Boolean)),
      preco_mediano: median(rs.map(r => r.preco)),
      preco_max: Math.max(...rs.map(r => r.preco).filter(Boolean)),
      vendidos_mediano: median(rs.map(r => r.vendidos_total)),
      avaliacao_media: +(rs.map(r => r.avaliacao).filter(Boolean).reduce((a, b, _, arr) => a + b / arr.length, 0)).toFixed(2),
      perc_frete_gratis: rs.length ? Math.round(100 * rs.filter(r => r.frete_gratis).length / rs.length) : 0,
      perc_com_desconto: rs.length ? Math.round(100 * rs.filter(r => r.desconto).length / rs.length) : 0,
      tamanho_medio_titulo: rs.length ? Math.round(rs.reduce((a, r) => a + (r.titulo || '').length, 0) / rs.length) : 0
    };
  });

  // Termos: todos vs. top vendedores (top 20% em vendas)
  const sorted = [...unique].sort((a, b) => (b.vendidos_total || 0) - (a.vendidos_total || 0));
  const top = sorted.slice(0, Math.max(10, Math.round(sorted.length * 0.2)));
  const terms = [];
  for (const n of [1, 2, 3]) {
    const all = new Map(termFrequency(unique.map(r => r.titulo || ''), n));
    const topF = termFrequency(top.map(r => r.titulo || ''), n);
    for (const [term, cTop] of topF.slice(0, 40)) {
      terms.push({
        ngram: n, termo: term,
        perc_nos_top_vendedores: Math.round(100 * cTop / top.length),
        perc_em_todos: Math.round(100 * (all.get(term) || 0) / unique.length)
      });
    }
  }
  return { unique, shopRows, resumo, terms, top };
}

// ---------- Main ----------
async function main() {
  console.log(`🔎 Pesquisa de mercado — ${KEYWORDS.length} palavras-chave, top ${LIMIT} cada`);
  console.log(`   Perfil: ${USER_DATA_DIR}`);
  const context = await chromium.launchPersistentContext(USER_DATA_DIR, {
    headless: false,
    viewport: { width: 1440, height: 900 },
    locale: 'pt-BR',
    args: ['--disable-blink-features=AutomationControlled']
  });
  const page = context.pages()[0] || await context.newPage();

  const all = [];
  try {
    for (const kw of KEYWORDS) {
      console.log(`\n📦 "${kw}"`);
      try {
        const rows = await collectKeyword(page, kw);
        console.log(`  ✓ ${rows.length} anúncios (${rows[0]?.fonte || '-'})`);
        all.push(...rows);
        fs.writeFileSync(path.join(OUT_DIR, 'concorrentes_facas.json'), JSON.stringify(all, null, 2));
      } catch (e) {
        console.error(`  ✗ Erro em "${kw}": ${e.message}`);
      }
    }
  } finally {
    await context.close();
  }

  if (!all.length) { console.error('Nenhum dado coletado.'); process.exit(1); }

  const { unique, shopRows, resumo, terms } = buildAnalysis(all);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(resumo), 'Resumo');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(all), 'Anúncios (por busca)');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(unique.sort((a, b) => (b.vendidos_total || 0) - (a.vendidos_total || 0))), 'Anúncios únicos');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(shopRows), 'Lojas');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(terms), 'Termos títulos');
  XLSX.writeFile(wb, path.join(OUT_DIR, 'concorrentes_facas.xlsx'));
  fs.writeFileSync(path.join(OUT_DIR, 'concorrentes_facas.csv'), '\uFEFF' + XLSX.utils.sheet_to_csv(XLSX.utils.json_to_sheet(all), { FS: ';' }));
  fs.writeFileSync(path.join(OUT_DIR, 'analise.json'), JSON.stringify({ resumo, shopRows: shopRows.slice(0, 30), terms }, null, 2));

  console.log(`\n✅ ${all.length} linhas, ${unique.length} anúncios únicos, ${shopRows.length} lojas`);
  console.log(`   Arquivos em: ${OUT_DIR}`);
  console.table(resumo);
}

main().catch(e => { console.error(e); process.exit(1); });
