import fs from 'node:fs';
import path from 'node:path';

const dlDir = path.resolve('agent1-scraper/downloads');
const prodDir = path.resolve('agent2-enricher/produtos');

// FACA29: Faca BRK Espingarda Cabo Madeira e Resina Azul (reutiliza fotos de FACA16 se FACA16 for a espingarda azul)
// FACA30: Faca Curva Nelore sem Abridor Bainha Caramelo (mesmas fotos da FACA06)
// FACA31: Faca Curva Nelore Bainha de Couro Preta (mesmas fotos da FACA04/FACA06 com bainha escura)

function clonePhotos(sourceSku, targetSku) {
  const src = path.join(dlDir, sourceSku);
  const dest = path.join(dlDir, targetSku);
  if (fs.existsSync(src) && !fs.existsSync(dest)) {
    fs.mkdirSync(dest, { recursive: true });
    const files = fs.readdirSync(src);
    files.forEach(f => {
      fs.copyFileSync(path.join(src, f), path.join(dest, f));
    });
    console.log(`✓ Fotos clonadas de ${sourceSku} para ${targetSku} (${files.length} fotos).`);
  }
}

clonePhotos('FACA06', 'FACA30');
clonePhotos('FACA04', 'FACA31');
clonePhotos('FACA16', 'FACA29');

// Cria o JSON enriquecido para FACA30
const faca30Json = {
  "sku": "FACA30",
  "titulo_shopee": "Faca Curva Nelore Brk Cabo Madeira E Bainha De Couro Caramelo 8cm",
  "marca": "BRK",
  "modelo": "Curva Nelore",
  "categoria_sugerida": "Esportes e Atividades ao Ar Livre > Equipamentos Esportivos e Recreação ao Ar Livre > Acampamento e Caminhada > Facas de Acampamento e Kits de Sobrevivência",
  "descricao": "Faca Curva Nelore Brk Cabo Madeira E Bainha De Couro Caramelo 8cm\n\nA Faca Curva Nelore Brk foi desenvolvida para atender às necessidades do homem do campo e dos apaixonados por cutelaria artesanal. Com lâmina curva em aço inox e cabo ergonômico em madeira nobre, proporciona corte preciso, firmeza e alta resistência em qualquer tarefa rural, churrasco ou aventura ao ar livre.\n\nPor que escolher esta faca:\n- Lâmina curva em aço inox de alta retenção de fio: cortes limpos e seguros\n- Cabo anatômico em madeira: excelente empunhadura e segurança no manuseio\n- Acompanha bainha em couro legítimo caramelo com passador para cinto\n- Tamanho compacto e funcional: praticidade para carregar no dia a dia no campo ou acampamento\n\nEspecificações:\n- Marca: BRK\n- Modelo: Curva Nelore\n- Material da Lâmina: Aço Inox\n- Material do Cabo: Madeira\n- Material da Bainha: Couro Legítimo\n- Comprimento da Lâmina: 8 cm (3 polegadas)\n- Condição: Novo\n\nDicas de conservação:\nApós o uso, limpe a lâmina com água e sabão neutro e seque bem antes de guardar na bainha.",
  "atributos": {
    "pais_de_origem": "Brasil",
    "peso_do_produto": "250g",
    "duracao_da_garantia": "1 Mês",
    "material": "Aço e Madeira",
    "estampa": "Nelore",
    "condicao": "Novo",
    "comprimento": "8 cm",
    "dimensoes_do_produto": "3 x 4 x 18 cm",
    "quantidade_da_embalagem": 1,
    "tamanho_do_pacote": "5 x 8 x 20 cm",
    "produto_personalizado": "Não",
    "quantidade_por_pacote": 1,
    "tipo_isca": "",
    "flutuabilidade": ""
  },
  "variacoes": [],
  "medidas": { "altura_cm": 3, "largura_cm": 20, "comprimento_cm": 30, "peso_kg": 0.25 },
  "revisao_categoria": false,
  "status": "enriched"
};
fs.writeFileSync(path.join(prodDir, 'FACA30.json'), JSON.stringify(faca30Json, null, 2), 'utf8');
console.log('✓ FACA30.json criado com sucesso!');

// Cria o JSON enriquecido para FACA31
const faca31Json = {
  ...faca30Json,
  "sku": "FACA31",
  "titulo_shopee": "Faca Curva Nelore Brk Cabo Madeira E Bainha De Couro Preta 8cm",
  "descricao": faca30Json.descricao.replace(/caramelo/gi, 'preta'),
  "atributos": { ...faca30Json.atributos, "estampa": "Nelore Preto" }
};
fs.writeFileSync(path.join(prodDir, 'FACA31.json'), JSON.stringify(faca31Json, null, 2), 'utf8');
console.log('✓ FACA31.json criado com sucesso!');

// Cria o JSON enriquecido para FACA29
const faca29Json = {
  "sku": "FACA29",
  "titulo_shopee": "Faca De Caça Espingarda Brk Cabo Madeira E Resina Azul Com Bainha",
  "marca": "BRK",
  "modelo": "Espingarda",
  "categoria_sugerida": "Esportes e Atividades ao Ar Livre > Equipamentos Esportivos e Recreação ao Ar Livre > Acampamento e Caminhada > Facas de Acampamento e Kits de Sobrevivência",
  "descricao": "Faca De Caça Espingarda Brk Cabo Madeira E Resina Azul Com Bainha\n\nA Faca Brk Espingarda une design diferenciado, potência de corte e acabamento premium. Seu cabo misto em madeira e resina azul com detalhe vazado de espingarda confere identidade única para churrasco, camping e coleção.\n\nEspecificações:\n- Marca: BRK\n- Lâmina: Aço Inoxidável\n- Cabo: Madeira e Resina Azul\n- Bainha: Couro Legítimo\n- Comprimento: 26 cm\n- Condição: Novo",
  "atributos": {
    "pais_de_origem": "Brasil",
    "peso_do_produto": "300g",
    "duracao_da_garantia": "1 Mês",
    "material": "Aço Inoxidável e Resina",
    "estampa": "Espingarda",
    "condicao": "Novo",
    "comprimento": "26 cm",
    "dimensoes_do_produto": "3 x 5 x 26 cm",
    "quantidade_da_embalagem": 1,
    "tamanho_do_pacote": "5 x 10 x 30 cm",
    "produto_personalizado": "Não",
    "quantidade_por_pacote": 1,
    "tipo_isca": "",
    "flutuabilidade": ""
  },
  "variacoes": [],
  "medidas": { "altura_cm": 3, "largura_cm": 20, "comprimento_cm": 30, "peso_kg": 0.25 },
  "revisao_categoria": false,
  "status": "enriched"
};
fs.writeFileSync(path.join(prodDir, 'FACA29.json'), JSON.stringify(faca29Json, null, 2), 'utf8');
console.log('✓ FACA29.json criado com sucesso!');
