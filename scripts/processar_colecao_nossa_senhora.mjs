import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const AGENT1_DIR = path.join(ROOT_DIR, 'agent1-scraper');
const AGENT2_DIR = path.join(ROOT_DIR, 'agent2-enricher');
const AGENT3_DIR = path.join(ROOT_DIR, 'agent3-rpa-magis5');

const COLLECTION_URL = 'https://www.brkagro.com.br/collections/nossa-senhora-aparecida/products.json?limit=250';

async function fetchCollection() {
  console.log('📡 Buscando coleção na Shopify...');
  const res = await fetch(COLLECTION_URL, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
    }
  });
  if (!res.ok) throw new Error(`Falha HTTP ao buscar coleção: ${res.status}`);
  const data = await res.json();
  return data.products || [];
}

async function downloadImage(url, destPath) {
  if (fs.existsSync(destPath)) {
    const stat = fs.statSync(destPath);
    if (stat.size > 1000) return destPath;
  }
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  const cleanUrl = url.replace(/\?.*$/, '');
  const res = await fetch(cleanUrl, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
    }
  });
  if (!res.ok) throw new Error(`Falha ao baixar imagem ${cleanUrl}: ${res.status}`);
  const buffer = Buffer.from(await res.arrayBuffer());
  fs.writeFileSync(destPath, buffer);
  return destPath;
}

function detectGenderAndTitle(rawTitle, handle) {
  const isFem = rawTitle.toLowerCase().includes('feminina') || handle.includes('feminina');
  return {
    isFeminina: isFem,
    genero: isFem ? 'Feminino' : 'Masculino',
    tipo: isFem ? 'Camisa Blusa Feminina' : 'Camisa Masculina Manga Longa'
  };
}

function generateCleanModelName(rawTitle) {
  let model = rawTitle
    .replace(/^camisa\s+(feminina\s+)?(brk\s+)?(agro\s+)?/i, '')
    .replace(/\s+com\s+prote[çc][ãa]o\s+solar\s+uv50\+?/i, '')
    .replace(/\s+com\s+uv50\+?/i, '')
    .replace(/\s+uv50\+?/i, '')
    .trim();
  return `BRK ${model.toUpperCase()}`;
}

function generateShopeeTitle(product, isFeminina) {
  // Regra Inegociável: Sem SKU, < 120 caracteres, Title Case de Alta Conversão
  let cleanName = product.title
    .replace(/^camisa\s+(feminina\s+)?(brk\s+)?(agro\s+)?/i, '')
    .replace(/\s+com\s+prote[çc][ãa]o\s+solar\s+uv50\+?/i, '')
    .replace(/\s+com\s+uv50\+?/i, '')
    .replace(/\s+uv50\+?/i, '')
    .trim();

  let title = '';
  if (isFeminina) {
    title = `Camisa Blusa Feminina BRK Agro ${cleanName} Proteção UV50+ Conforto Térmico`;
  } else {
    title = `Camisa Masculina BRK Agro ${cleanName} Manga Longa Proteção Solar UV50+ Conforto Térmico`;
  }

  if (title.length > 120) {
    if (isFeminina) {
      title = `Camisa Blusa Feminina BRK Agro ${cleanName} Proteção Solar UV50+ Térmica`;
    } else {
      title = `Camisa Masculina BRK Agro ${cleanName} Manga Longa Proteção UV50+ Térmica`;
    }
  }

  if (title.length > 120) {
    title = title.substring(0, 120);
  }

  return title;
}

function generateDescription(product, isFeminina, cleanModel) {
  const genderTxt = isFeminina ? "Feminina (Modelagem Baby Look Confortável)" : "Masculina (Modelagem Tradicional Confortável)";
  
  return `Camisa ${genderTxt} BRK Agro - Coleção Especial Nossa Senhora Aparecida

A Linha Religiosa BRK une fé, devoção e a mais avançada tecnologia têxtil em vestuário esportivo e agro. Desenvolvida para quem busca estilo exclusivo e máxima proteção durante o trabalho no campo, cavalgadas, romarias, pesca ou no dia a dia.

DIFERENCIAIS EXCLUSIVOS DA CAMISA BRK:
- Tecido Exclusivo XTech-Pro®: Toque suave, maleabilidade e conforto térmico incomparável.
- Proteção Solar UV50+ Homologada: Bloqueia até 98% dos raios solares nocivos (UVA e UVB).
- Secagem Ultra Rápida (Dry Fit): Mantém o corpo seco e fresco mesmo sob sol intenso.
- Estampa Sublimática em Alta Resolução: Cores vivas que não desbotam e não descascam após lavagens.
- Gola Padre com Zíper: Elegância, praticidade e maior proteção para o pescoço.
- Não Amassa: Dispensa o uso de ferro elétrico.
- Costura Reforçada: Durabilidade superior para o trabalho pesado.

ESPECIFICAÇÕES TÉCNICAS:
- Marca: BRK
- Modelo: ${cleanModel}
- Material: 100% Poliéster de Alta Performance (Tecido XTech-Pro®)
- Gola: Gola Padre com Fechamento em Zíper
- Manga: Manga Longa
- Estilo: Agro / Sertanejo / Religioso
- Condição: Produto Novo e Original
- Origem: Fabricado no Brasil com Garantia Oficial BRK

CUIDADOS E CONSERVAÇÃO:
- Lavar em água fria com sabão neutro líquido.
- Secar à sombra em local ventilado.
- Não utilizar alvejante ou máquina de secar.
- Não passar a ferro.

TABELA DE MEDIDAS OFICIAL BRK:
${isFeminina ? `
Feminino (Baby Look):
PP: Tórax: 81cm | Altura: 54cm | Manga: 61cm
P: Tórax: 86cm | Altura: 56cm | Manga: 62cm
M: Tórax: 94cm | Altura: 58cm | Manga: 63cm
G: Tórax: 97cm | Altura: 60cm | Manga: 65,5cm
GG: Tórax: 102cm | Altura: 62cm | Manga: 66,5cm
G1: Tórax: 110cm | Altura: 65cm | Manga: 67cm
G2: Tórax: 118cm | Altura: 66cm | Manga: 69cm
` : `
Masculino (Tradicional):
PP: Tórax: 99cm | Altura: 67cm | Manga: 56cm
P: Tórax: 103cm | Altura: 69cm | Manga: 59,5cm
M: Tórax: 108cm | Altura: 71cm | Manga: 62cm
G: Tórax: 112cm | Altura: 72cm | Manga: 64cm
GG: Tórax: 118cm | Altura: 74cm | Manga: 64,5cm
G1: Tórax: 124cm | Altura: 75cm | Manga: 66cm
G2: Tórax: 130cm | Altura: 76,5cm | Manga: 66,5cm
`}

Envio rápido com nota fiscal e garantia de fábrica BRK!`;
}

function extractParentSkuFromVariants(variants) {
  for (const v of variants) {
    if (v.sku) {
      // Ex: C02855BLPP -> C02855BL, C02858PP -> C02858
      const m = v.sku.match(/^(C0\d{4}(?:BL)?)/i);
      if (m) return m[1].toUpperCase();
    }
  }
  return null;
}

export async function processCollection() {
  const products = await fetchCollection();
  console.log(`📦 Encontrados ${products.length} produtos na coleção.`);

  const csvRows = ['sku,cod_sankhya,titulo_bruto,status,cor,classificacao,colecao'];
  const enrichedList = [];

  for (const p of products) {
    const parentSku = extractParentSkuFromVariants(p.variants);
    if (!parentSku) {
      console.warn(`⚠️ Não foi possível determinar parent SKU para ${p.title}`);
      continue;
    }

    const { isFeminina, genero } = detectGenderAndTitle(p.title, p.handle);
    const cleanModel = generateCleanModelName(p.title);
    const shopeeTitle = generateShopeeTitle(p, isFeminina);
    const categoriaSugerida = isFeminina
      ? 'Roupas Femininas > Blusas > Camisas e Blusas'
      : 'Roupas Masculinas > Tops > Camisetas';

    console.log(`\n--------------------------------------------------`);
    console.log(`👕 Processando: [${parentSku}] ${shopeeTitle} (${shopeeTitle.length} carac)`);

    // 1. Download de Imagens
    const parentDir = path.join(AGENT1_DIR, 'downloads', 'C0', parentSku);
    const flatDir = path.join(AGENT1_DIR, 'downloads', parentSku);
    fs.mkdirSync(parentDir, { recursive: true });
    fs.mkdirSync(flatDir, { recursive: true });

    const localImages = [];
    let imgIdx = 1;
    for (const img of p.images) {
      const ext = path.extname(img.src.replace(/\?.*$/, '')) || '.jpg';
      const fileName = `foto_${String(imgIdx).padStart(2, '0')}${ext}`;
      const dest1 = path.join(parentDir, fileName);
      const dest2 = path.join(flatDir, fileName);

      try {
        await downloadImage(img.src, dest1);
        if (!fs.existsSync(dest2)) {
          fs.copyFileSync(dest1, dest2);
        }
        localImages.push(dest1);
        imgIdx++;
      } catch (err) {
        console.warn(`  ⚠️ Erro ao baixar imagem ${img.src}: ${err.message}`);
      }
    }

    // 2. Mapeamento de Variações
    const variacoes = [];
    const regularPrice = parseFloat(p.variants[0]?.compare_at_price || p.variants[0]?.price || '169.90');
    const promoPrice = parseFloat(p.variants[0]?.price || '152.91');

    for (const v of p.variants) {
      const sizeName = v.option1 || v.title || 'M';
      const childSku = v.sku || `${parentSku}${sizeName}`;
      
      csvRows.push(`${childSku},,${p.title} - TAMANHO:${sizeName},scraped,SEM_COR,Camisas,Nossa Senhora Aparecida`);

      variacoes.push({
        sku: childSku,
        cod_sankhya: '',
        nome: sizeName,
        preco_sem_promocao: regularPrice,
        preco_com_promocao: promoPrice < regularPrice ? promoPrice : null,
        preco_atual: regularPrice,
        em_promocao: promoPrice < regularPrice,
        desconto_percentual: promoPrice < regularPrice ? Math.round((1 - (promoPrice / regularPrice)) * 100) : 0,
        imagens: localImages.slice(0, 1)
      });
    }

    // 3. Montagem do JSON do Agente 2
    const productJson = {
      sku: parentSku,
      titulo_shopee: shopeeTitle,
      titulos_alternativos: [
        isFeminina 
          ? `Camisa Feminina BRK Nossa Senhora ${p.title} Manga Longa UV50+`
          : `Camisa Masculina BRK Agro Nossa Senhora ${p.title} UV50+ Térmica`
      ],
      marca: "BRK",
      modelo: cleanModel,
      categoria_sugerida: categoriaSugerida,
      descricao: generateDescription(p, isFeminina, cleanModel),
      atributos: {
        pais_de_origem: "Brasil",
        material: "XTech-Pro",
        gola: "Gola Padre",
        ocasiao: "Fazenda",
        estampa: cleanModel.replace(/^BRK\s+/i, ''),
        comprimento_da_manga: "Manga Comprida",
        compimento_da_manga: "Manga Comprida",
        estilo: "Agro",
        condicao: "Novo",
        quantidade_da_embalagem: 1,
        quantidade_por_pacote: 1,
        modelo: cleanModel,
        comprimento_da_parte_de_cima: "",
        tipo_de_colarinho: "",
        tipos_de_punho: "",
        tipo_de_roupas_da_parte_de_cima: "",
        tamanho_grande: "",
        plus_size: "",
        tamanho_do_pacote: "",
        produto_personalizado: "Não"
      },
      variacoes: variacoes,
      palavras_chave: [
        "camisa nossa senhora",
        "camisa brk agro",
        "camisa uv50",
        "camisa baby look nossa senhora",
        "camisa de romaria",
        "blusa nossa senhora aparecida",
        "tecido xtech pro",
        "roupa agro uv50"
      ],
      medidas: {
        altura_cm: 3,
        largura_cm: 20,
        comprimento_cm: 30,
        peso_kg: 0.25
      },
      preco: {
        preco_sem_promocao: regularPrice,
        preco_com_promocao: promoPrice < regularPrice ? promoPrice : null,
        preco_atual: regularPrice,
        em_promocao: promoPrice < regularPrice,
        desconto_percentual: promoPrice < regularPrice ? Math.round((1 - (promoPrice / regularPrice)) * 100) : 0
      },
      parent_sku: parentSku,
      is_parent: true,
      cod_sankhya: "",
      imagens: localImages
    };

    const outJsonPath = path.join(AGENT2_DIR, 'produtos', `${parentSku}.json`);
    fs.writeFileSync(outJsonPath, JSON.stringify(productJson, null, 2), 'utf8');
    console.log(`  💾 JSON gerado: agent2-enricher/produtos/${parentSku}.json`);

    enrichedList.push({
      parentSku,
      title: shopeeTitle,
      variationsCount: variacoes.length,
      imagesCount: localImages.length,
      price: regularPrice
    });
  }

  // Grava lote CSV
  const csvPath = path.join(AGENT1_DIR, 'lote_nossa_senhora.csv');
  fs.writeFileSync(csvPath, csvRows.join('\n'), 'utf8');
  console.log(`\n📄 Lote CSV gravado com sucesso em: ${csvPath}`);

  return enrichedList;
}

processCollection().then(list => {
  console.log(`\n🎉 SUCESSO! ${list.length} produtos enriquecidos e salvos.`);
}).catch(err => {
  console.error('❌ Erro no processamento:', err);
  process.exit(1);
});
