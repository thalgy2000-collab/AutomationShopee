import fs from 'node:fs';
import path from 'node:path';

const dlDir = path.resolve('agent1-scraper/downloads');
const prodDir = path.resolve('agent2-enricher/produtos');

const kits = [
  {
    sku: 'KITFACA-BAINHA01',
    titulo: 'Kit Faca E Chaira 9 Pol Brk Cabo Madeira Bainha Dupla Couro Caramelo',
    descBainha: 'Couro Caramelo com detalhes Florais',
    bainha: 'Caramelo Floral',
    comp: '23 cm'
  },
  {
    sku: 'KITFACA-BAINHA03',
    titulo: 'Kit Faca E Chaira Karanda Brk Cabo Madeira Bainha Dupla Com Pelo',
    descBainha: 'Couro legítimo com pelo natural bovino',
    bainha: 'Couro com Pelo',
    comp: '23 cm'
  },
  {
    sku: 'KITFACA-BAINHA04',
    titulo: 'Kit Faca 8 Pol E Chaira Karanda Brk Cabo Marfim Bainha Dupla Preta',
    descBainha: 'Couro Legítimo Preto trabalhado',
    bainha: 'Preta',
    comp: '21 cm'
  },
  {
    sku: 'KITFACA-BAINHA05',
    titulo: 'Kit Faca E Chaira 9 Pol Brk Cabo Madeira Bainha Dupla Caramelo Trançada',
    descBainha: 'Couro Caramelo com acabamento Trançado artesanal',
    bainha: 'Caramelo Trançada',
    comp: '23 cm'
  },
  {
    sku: 'KITFACA-BAINHA06',
    titulo: 'Kit Faca E Chaira 9 Pol Brk Cabo Madeira Bainha Dupla Marrom Trançada',
    descBainha: 'Couro Marrom com acabamento Trançado artesanal',
    bainha: 'Marrom Trançada',
    comp: '23 cm'
  }
];

// Fallback de imagens: busca pasta base no Planilha ou na raiz
let fallbackSrc = path.join(dlDir, 'Planilha', 'KITFACA-BAINHA01');
if (!fs.existsSync(fallbackSrc)) {
  fallbackSrc = path.join(dlDir, 'KITFACA-BAINHA01');
}

for (const k of kits) {
  // Procura pasta de fotos em Planilha/ ou raiz
  let kitFolder = path.join(dlDir, 'Planilha', k.sku);
  if (!fs.existsSync(kitFolder)) {
    kitFolder = path.join(dlDir, k.sku);
    if (!fs.existsSync(kitFolder)) fs.mkdirSync(kitFolder, { recursive: true });
  }

  const existingFiles = fs.readdirSync(kitFolder);
  if (existingFiles.length === 0 && fs.existsSync(fallbackSrc)) {
    fs.readdirSync(fallbackSrc).forEach(file => {
      fs.copyFileSync(path.join(fallbackSrc, file), path.join(kitFolder, file));
    });
    console.log(`[${k.sku}] Fotos copiadas com sucesso de ${fallbackSrc}.`);
  }

  // Coleta caminhos das fotos encontradas para preencher imagens[]
  const finalFiles = fs.readdirSync(kitFolder).filter(f => /\.(jpe?g|png|webp)$/i.test(f));
  const imagensList = finalFiles.map(f => path.join(kitFolder, f));

  const jsonProd = {
    sku: k.sku,
    titulo_shopee: k.titulo,
    titulos_alternativos: [
      `Kit Churrasco Faca E Chaira Brk Bainha Dupla ${k.bainha}`,
      `Conjunto Faca E Fuzil Chaira Brk Para Churrasco Com Bainha`
    ],
    marca: "BRK",
    modelo: `Kit Faca e Chaira ${k.bainha}`,
    categoria_sugerida: "Esportes e Atividades ao Ar Livre > Equipamentos Esportivos e Recreação ao Ar Livre > Acampamento e Caminhada > Facas de Acampamento e Kits de Sobrevivência",
    descricao: `${k.titulo}\n\nO Kit Faca e Chaira BRK com Bainha Dupla de Couro foi projetado para quem não abre mão de cortes precisos, durabilidade e tradição no churrasco ou na lida campeira. O conjunto une uma lâmina em aço inox de alto rendimento, chaira estriada para manutenção instantânea do fio e uma bainha dupla de couro legítimo de alta resistência.\n\nPor que escolher este conjunto:\n- Lâmina de alto desempenho em aço inox: corte suave, afiação prolongada e fácil higienização\n- Chaira (Fuzil) inclusa: mantém a faca sempre com fio perfeito antes de cada corte\n- Cabo ergonômico trabalhado: conforto, segurança e firmeza na empunhadura\n- Bainha dupla em couro legítimo: acabamento ${k.descBainha}, com encaixe seguro para faca e chaira no cinto\n- Ideal para presentes, churrasco profissional, campo e acampamento\n\nEspecificações:\n- Marca: BRK\n- Itens inclusos: 1 Faca, 1 Chaira e 1 Bainha Dupla de Couro\n- Material da Lâmina: Aço Inoxidável\n- Acabamento da Bainha: ${k.descBainha}\n- Condição: Novo`,
    atributos: {
      pais_de_origem: "Brasil",
      peso_do_produto: "500g",
      duracao_da_garantia: "1 Mês",
      material: "Aço Inox, Madeira e Couro",
      estampa: k.bainha,
      condicao: "Novo",
      comprimento: k.comp,
      dimensoes_do_produto: "5 x 10 x 35 cm",
      quantidade_da_embalagem: 1,
      tamanho_do_pacote: "6 x 15 x 40 cm",
      produto_personalizado: "Não",
      quantidade_por_pacote: 1,
      tipo_isca: "",
      flutuabilidade: ""
    },
    palavras_chave: [
      "kit faca e chaira",
      "faca brk",
      "churrasco",
      "bainha dupla",
      "faca artesanal"
    ],
    preco: {
      preco_sem_promocao: 249.9,
      preco_com_promocao: null,
      preco_atual: 249.9,
      em_promocao: false,
      desconto_percentual: 0,
      manual: false
    },
    parent_sku: k.sku,
    is_parent: false,
    cod_sankhya: "",
    medidas: {
      altura_cm: 5,
      largura_cm: 20,
      comprimento_cm: 35,
      peso_kg: 0.5
    },
    revisao_categoria: false,
    status: "enriched",
    imagens: imagensList
  };

  fs.writeFileSync(path.join(prodDir, `${k.sku}.json`), JSON.stringify(jsonProd, null, 2), 'utf8');
  console.log(`✓ [${k.sku}] Salvo em produtos/${k.sku}.json`);
}

// Atualiza o lote CSV para status 'enriched'
const csvPath = path.resolve('agent1-scraper/lote_d1fae5.csv');
if (fs.existsSync(csvPath)) {
  let lines = fs.readFileSync(csvPath, 'utf8').split('\n');
  const newLines = lines.map((line, idx) => {
    if (idx === 0) return line;
    const parts = line.split(',');
    if (parts[0] && parts[0].startsWith('KITFACA-BAINHA')) {
      parts[3] = 'enriched';
      return parts.join(',');
    }
    return line;
  });
  fs.writeFileSync(csvPath, newLines.join('\n'), 'utf8');
  console.log('✓ Lote CSV atualizado com status enriched.');
}
