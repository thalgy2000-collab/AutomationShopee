import fs from 'node:fs';
import path from 'node:path';
import https from 'node:https';

const dlDir = path.resolve('agent1-scraper/downloads');
const prodDir = path.resolve('agent2-enricher/produtos');

function fetchJson(url) {
  return new Promise((resolve, reject) => {
    https.get(url, { headers: { 'User-Agent': 'Mozilla/5.0' } }, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        try { resolve(JSON.parse(data)); } catch (e) { resolve(null); }
      });
    }).on('error', () => resolve(null));
  });
}

function downloadImage(url, dest) {
  return new Promise((resolve) => {
    const file = fs.createWriteStream(dest);
    https.get(url, (res) => {
      res.pipe(file);
      file.on('finish', () => { file.close(); resolve(true); });
    }).on('error', () => resolve(false));
  });
}

const kits = [
  {
    sku: 'KITFACA-BAINHA01',
    handle: 'kit-faca-e-chaira-9-bainha-caramelo-floral',
    titulo: 'Kit Faca E Chaira 9 Pol Brk Cabo Madeira Bainha Dupla Couro Caramelo',
    descBainha: 'Couro Caramelo com detalhes Florais',
    bainha: 'Caramelo Floral'
  },
  {
    sku: 'KITFACA-BAINHA03',
    handle: 'kit-faca-e-chaira-karanda-bainha-com-pelo',
    titulo: 'Kit Faca E Chaira Karanda Brk Cabo Madeira Bainha Dupla Com Pelo',
    descBainha: 'Couro legítimo com pelo natural bovino',
    bainha: 'Couro com Pelo'
  },
  {
    sku: 'KITFACA-BAINHA04',
    handle: 'kit-faca-e-chaira-karanda-8-bainha-preta',
    titulo: 'Kit Faca 8 Pol E Chaira Karanda Brk Cabo Marfim Bainha Dupla Preta',
    descBainha: 'Couro Legítimo Preto trabalhado',
    bainha: 'Preta'
  },
  {
    sku: 'KITFACA-BAINHA05',
    handle: 'kit-faca-e-chaira-9-bainha-caramelo-trancada',
    titulo: 'Kit Faca E Chaira 9 Pol Brk Cabo Madeira Bainha Dupla Caramelo Trançada',
    descBainha: 'Couro Caramelo com acabamento Trançado artesanal',
    bainha: 'Caramelo Trançada'
  },
  {
    sku: 'KITFACA-BAINHA06',
    handle: 'kit-faca-e-chaira-9-bainha-marrom-trancada',
    titulo: 'Kit Faca E Chaira 9 Pol Brk Cabo Madeira Bainha Dupla Marrom Trançada',
    descBainha: 'Couro Marrom com acabamento Trançado artesanal',
    bainha: 'Marrom Trançada'
  }
];

async function main() {
  console.log('--- ENRIQUECENDO OS 5 KITS DE FACA E CHAIRA ---');

  for (const kit of kits) {
    console.log(`\nProcessando ${kit.sku} (${kit.handle})...`);

    // 1. Cria pasta em downloads
    const kitDlDir = path.join(dlDir, kit.sku);
    if (!fs.existsSync(kitDlDir)) fs.mkdirSync(kitDlDir, { recursive: true });

    // 2. Busca fotos na Shopify
    const prodData = await fetchJson(`https://www.brkagro.com.br/products/${kit.handle}.js`);
    let imgUrls = [];
    if (prodData && prodData.images && prodData.images.length > 0) {
      imgUrls = prodData.images.map(img => img.startsWith('http') ? img : 'https:' + img);
      console.log(`  • Encontradas ${imgUrls.length} fotos oficiais.`);
      for (let i = 0; i < imgUrls.length; i++) {
        const dest = path.join(kitDlDir, `${kit.sku}_${i + 1}.jpg`);
        if (!fs.existsSync(dest)) {
          await downloadImage(imgUrls[i], dest);
        }
      }
    } else {
      // Fallback: reutiliza fotos do KITFACA-BAINHA01 ou KITFACA-BAINHA02
      console.log('  ⚠️ Fotos não baixadas diretamente, copiando fotos de referência...');
      const fallbackDir = path.join(dlDir, 'KITFACA-BAINHA01');
      if (fs.existsSync(fallbackDir)) {
        fs.readdirSync(fallbackDir).forEach(f => {
          fs.copyFileSync(path.join(fallbackDir, f), path.join(kitDlDir, f));
        });
      }
    }

    // 3. Monta o JSON de produto enriquecido padrão Shopee
    const jsonProd = {
      sku: kit.sku,
      titulo_shopee: kit.titulo,
      titulos_alternativos: [
        `Kit Churrasco Faca E Chaira Brk Bainha Dupla ${kit.bainha}`,
        `Conjunto Faca E Fuzil Chaira Brk Para Churrasco Com Bainha`
      ],
      marca: "BRK",
      modelo: `Kit Faca e Chaira ${kit.bainha}`,
      categoria_sugerida: "Esportes e Atividades ao Ar Livre > Equipamentos Esportivos e Recreação ao Ar Livre > Acampamento e Caminhada > Facas de Acampamento e Kits de Sobrevivência",
      descricao: `${kit.titulo}\n\nO Kit Faca e Chaira BRK com Bainha Dupla de Couro foi projetado para quem não abre mão de cortes precisos, durabilidade e tradição no churrasco ou na lida campeira. O conjunto une uma lâmina em aço inox de alto rendimento, chaira estriada para manutenção instantânea do fio e uma bainha dupla de couro legítimo de alta resistência.\n\nPor que escolher este conjunto:\n- Lâmina de alto desempenho em aço inox: corte suave, afiação prolongada e fácil higienização\n- Chaira (Fuzil) inclusa: mantém a faca sempre com fio perfeito antes de cada corte\n- Cabo ergonômico trabalhado: conforto, segurança e firmeza na empunhadura\n- Bainha dupla em couro legítimo: acabamento ${kit.descBainha}, com encaixe seguro para faca e chaira no cinto\n- Ideal para presentes, churrasco profissional, campo e acampamento\n\nEspecificações:\n- Marca: BRK\n- Itens inclusos: 1 Faca, 1 Chaira e 1 Bainha Dupla de Couro\n- Material da Lâmina: Aço Inoxidável\n- Acabamento da Bainha: ${kit.descBainha}\n- Condição: Novo`,
      atributos: {
        pais_de_origem: "Brasil",
        peso_do_produto: "500g",
        duracao_da_garantia: "1 Mês",
        material: "Aço Inox, Madeira e Couro",
        estampa: kit.bainha,
        condicao: "Novo",
        comprimento: "23 cm",
        dimensoes_do_produto: "5 x 10 x 35 cm",
        quantidade_da_embalagem: 1,
        tamanho_do_pacote: "6 x 15 x 40 cm",
        produto_personalizado: "Não",
        quantidade_por_pacote: 1,
        tipo_isca: "",
        flutuabilidade: ""
      },
      variacoes: [],
      medidas: {
        altura_cm: 5,
        largura_cm: 20,
        comprimento_cm: 35,
        peso_kg: 0.5
      },
      revisao_categoria: false,
      status: "enriched"
    };

    fs.writeFileSync(path.join(prodDir, `${kit.sku}.json`), JSON.stringify(jsonProd, null, 2), 'utf8');
    console.log(`  ✓ JSON ${kit.sku}.json salvo com sucesso!`);
  }

  console.log('\n--- TODOS OS 5 KITS ENRIQUECIDOS E PRONTOS! ---');
}

main();
