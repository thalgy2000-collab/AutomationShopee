import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const ROOT_DIR = path.resolve(process.cwd(), '..');
const SHOPEE_PROFILE_DIR = path.resolve(ROOT_DIR, 'browser_profile_shopee');
const LOTE_CSV_PATH = path.resolve(ROOT_DIR, 'agent1-scraper', 'lote_d1fae5.csv');
const HISTORICO_PATH = path.resolve(ROOT_DIR, 'agent2-enricher', 'historico_agentes.json');
const PRODUTOS_DIR = path.resolve(ROOT_DIR, 'agent2-enricher', 'produtos');

/**
 * Obtém o último SKU publicado ou processado pelo Agente 3.
 * @returns {string|null}
 */
export function getLastAgent3Sku() {
  // 1. Tenta pegar do historico_agentes.json
  if (fs.existsSync(HISTORICO_PATH)) {
    try {
      const hist = JSON.parse(fs.readFileSync(HISTORICO_PATH, 'utf-8'));
      const agent3Execs = hist.filter(h => h.agentId === 'agent3' && h.skus && h.skus.length > 0);
      if (agent3Execs.length > 0) {
        const lastExec = agent3Execs[0];
        const lastSku = lastExec.skus[lastExec.skus.length - 1];
        if (lastSku) return String(lastSku).trim();
      }
    } catch {}
  }

  // 2. Tenta pegar do lote_d1fae5.csv (último SKU marcado como publicado)
  if (fs.existsSync(LOTE_CSV_PATH)) {
    try {
      const content = fs.readFileSync(LOTE_CSV_PATH, 'utf-8');
      const lines = content.split(/[\r\n]+/).filter(Boolean);
      for (let i = lines.length - 1; i >= 1; i--) {
        const parts = lines[i].split(',');
        const sku = parts[0]?.trim();
        const status = parts[3]?.trim();
        if (sku && (status === 'publicado' || status === 'concluido')) {
          return sku;
        }
      }
    } catch {}
  }

  // 3. Fallback: produto mais recente no diretório de produtos
  if (fs.existsSync(PRODUTOS_DIR)) {
    try {
      const files = fs.readdirSync(PRODUTOS_DIR)
        .filter(f => f.endsWith('.json'))
        .map(f => ({ name: f, mtime: fs.statSync(path.join(PRODUTOS_DIR, f)).mtime }))
        .sort((a, b) => b.mtime - a.mtime);

      if (files.length > 0) {
        return files[0].name.replace('.json', '');
      }
    } catch {}
  }

  return null;
}

/**
 * Consulta a Shopee (ou Magis5) para encontrar o ID do anúncio a partir do SKU.
 * @param {string} rawSku
 * @param {object} [options]
 * @returns {Promise<{ success: boolean, sku: string, adId: string|null, source?: string, error?: string }>}
 */
export async function findShopeeAdId(rawSku, options = {}) {
  const sku = String(rawSku).trim();
  const cleanSku = sku.replace(/_FULL$/i, '').trim();

  console.log(`\n🔍 [Shopee Resolver] Buscando ID do anúncio para o SKU: ${sku} (termo limpo: ${cleanSku})...`);

  // ESTRATÉGIA 1: Shopee Seller Center via Perfil Persistente
  if (fs.existsSync(SHOPEE_PROFILE_DIR)) {
    try {
      console.log(`🌐 Acessando Shopee Seller Center com perfil persistente...`);
      const context = await chromium.launchPersistentContext(SHOPEE_PROFILE_DIR, {
        headless: options.headed !== true,
        viewport: { width: 1440, height: 900 },
        userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36',
        args: ['--no-sandbox', '--disable-setuid-sandbox']
      });

      const page = await context.newPage();
      page.setDefaultTimeout(25000);

      // Acessa listagem com filtro do SKU
      const searchUrl = `https://seller.shopee.com.br/portal/product/list/all?page=1&keyword=${encodeURIComponent(cleanSku)}`;
      await page.goto(searchUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
      await page.waitForTimeout(4000);

      // Procura ID no link de edição ou nas tags da tabela
      const foundId = await page.evaluate((skuQuery) => {
        // 1. Links diretos para edição de produto (/portal/product/{id})
        const links = Array.from(document.querySelectorAll('a[href*="/portal/product/"]'));
        for (const link of links) {
          const match = link.href.match(/\/portal\/product\/(\d+)/);
          if (match && match[1]) {
            return match[1];
          }
        }

        // 2. Busca por elementos que contenham o ID ou atributos de produto
        const rows = Array.from(document.querySelectorAll('.shopee-table__row, tr, [class*="product-item"]'));
        for (const row of rows) {
          const text = row.innerText || '';
          if (text.toLowerCase().includes(skuQuery.toLowerCase())) {
            const rowLinks = Array.from(row.querySelectorAll('a'));
            for (const a of rowLinks) {
              const m = (a.href || '').match(/\/portal\/product\/(\d+)/);
              if (m) return m[1];
            }
            // ID nos dados do elemento
            const idMatch = text.match(/\b(48\d{9,11}|\d{10,12})\b/);
            if (idMatch) return idMatch[1];
          }
        }

        // 3. Fallback: procura qualquer número de 10 a 12 dígitos próximo ao SKU
        const bodyText = document.body.innerText || '';
        const regex = new RegExp(`${skuQuery}[^0-9]*([0-9]{10,12})`, 'i');
        const m = bodyText.match(regex);
        if (m) return m[1];

        return null;
      }, cleanSku);

      await page.close().catch(() => {});
      await context.close().catch(() => {});

      if (foundId) {
        console.log(`✅ [Shopee Resolver] ID encontrado no Seller Center: ${foundId}`);
        return { success: true, sku, adId: foundId, source: 'shopee_seller_center' };
      }
    } catch (err) {
      console.warn(`⚠️ [Shopee Resolver] Aviso ao consultar Seller Center: ${err.message}`);
    }
  }

  // ESTRATÉGIA 2: Fallback - Consulta no JSON do produto enriquecido (se já tiver salvo shopee_product_id)
  const jsonFile = path.join(PRODUTOS_DIR, `${cleanSku}.json`);
  if (fs.existsSync(jsonFile)) {
    try {
      const data = JSON.parse(fs.readFileSync(jsonFile, 'utf-8'));
      if (data.shopee_product_id) {
        console.log(`✅ [Shopee Resolver] ID resgatado do JSON local: ${data.shopee_product_id}`);
        return { success: true, sku, adId: String(data.shopee_product_id), source: 'local_json' };
      }
    } catch {}
  }

  return {
    success: false,
    sku,
    adId: null,
    error: `Não foi possível encontrar o ID do anúncio na Shopee para o SKU "${sku}". Insira o ID manualmente no chat ou verifique se o produto já está ativo na loja.`
  };
}
