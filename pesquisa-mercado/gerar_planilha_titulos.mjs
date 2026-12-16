/**
 * Gera a planilha de melhoria de títulos das facas BRK.
 * Uso: node pesquisa-mercado/gerar_planilha_titulos.mjs
 */
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const XLSX = require(path.join(__dirname, '../agent3-rpa-magis5/node_modules/xlsx'));

// [prioridade, linha, sku, itemid, preço vitrine, visitas, situação, atual, sugerido, a confirmar]
const L = [
  ['Teste 1', 'Resina + abridor', 'FACA14', '48918446900', 186.12, 142, 'Ativo', 'Faca Brk Nossa Senhora Cabo Madeira e Resina com Abridor e Bainha', 'Faca Artesanal Nossa Senhora BRK Cabo Madeira e Resina Abridor Bainha de Couro Churrasco Presente', 'Couro legítimo?'],
  ['Teste 1', 'Resina + abridor', 'FACA18', '46468607687', 186.12, 141, 'Ativo', 'Faca BRK São Bento Cabo de Madeira e Resina com Abridor Integrado e Bainha de Couro', 'Faca Artesanal São Bento BRK Cabo Madeira e Resina Abridor Bainha de Couro Churrasco Presente', 'Couro legítimo?'],
  ['Fase 2', 'Resina + abridor', 'FACA19', '41184842594', 186.12, 135, 'Ativo', 'Faca BRK Brasil Cabo de Madeira e Resina com Abridor de Garrafa Integrado e Bainha de Couro', 'Faca Artesanal Brasil BRK Cabo Madeira e Resina Abridor Bainha de Couro Churrasco Caça Pesca', 'Couro legítimo?'],
  ['Fase 2', 'Resina + abridor', 'FACA22', '26745975833', 186.12, 164, 'Ativo', 'Faca BRK Nelore Cabo de Madeira e Resina com Abridor de Garrafa Integrado e Bainha de Couro', 'Faca Artesanal Nelore BRK Cabo Madeira e Resina Abridor Bainha de Couro Churrasco Presente Agro', 'Couro legítimo?'],
  ['Fase 2', 'Resina + abridor', 'FACA21', '46818583817', 186.12, 118, 'Ativo', 'Faca BRK Cabo de Madeira e Resina Azul com Abridor de Garrafa Integrado e Bainha de Couro', 'Faca Artesanal Rifle BRK Cabo Madeira e Resina Azul Abridor Bainha de Couro Caça Pesca Churrasco', 'Tema "Rifle" está correto?'],
  ['Fase 2', 'Resina + abridor', 'FACA16', '57518577636', 186.12, 118, 'Ativo', 'Faca Brk Cabo Madeira e Resina Bala 12mm com Abridor e Bainha', 'Faca Artesanal Munição 12mm BRK Cabo Madeira e Resina Abridor Bainha de Couro Caça Churrasco', 'Detalhe do cabo é munição/cartucho?'],
  ['Fase 2', 'Resina', 'FACA15', '54518563122', 186.12, 95, 'Ativo', 'Faca Artesanal De Churrasco Caçador E Javali Em Aço Com Cabo de Resina E Bainha De Couro', 'Faca Artesanal Caçador e Javali BRK Cabo de Resina Bainha de Couro Caça Churrasco Presente', 'É marca BRK?'],
  ['Fase 2', 'Resina', 'FACA17 (confirmar)', '45369737753', 177.57, '', 'Ativo', 'Faca De Caça E Pesca Espingarda Brk Cabo Resina E Bainha', 'Faca Artesanal Espingarda BRK Cabo de Resina 26cm Bainha de Couro Caça Pesca Churrasco Presente', '26cm é o comprimento total?'],
  ['Fase 2', 'Resina + isca', 'FACA27', '49168456655', '', 136, 'Ativo', 'Faca Brk Pescaria Cabo Madeira e Resina Transparente com Isca Azul e Bainha de Couro', 'Faca Pescaria BRK Artesanal Cabo Madeira e Resina com Isca Bainha de Couro Pesca Presente Pescador', 'Couro legítimo?'],
  ['Teste 1', 'Cabo madeira', 'FACA08', '53568431205', 115.34, 102, 'Ativo', 'Faca Brk Nossa Senhora Cabo Madeira com Bainha', 'Faca Artesanal Nossa Senhora BRK Cabo de Madeira Bainha de Couro Churrasco Presente Religioso', 'Bainha é de couro?'],
  ['Fase 2', 'Cabo madeira', 'FACA10', '56818426686', 115.34, 96, 'Ativo', 'Faca Brk Medalha de São Bento Cabo Madeira com Bainha', 'Faca Artesanal Medalha de São Bento BRK Cabo de Madeira 26,5cm Bainha de Couro Churrasco Presente', '26,5cm é o comprimento total?'],
  ['Fase 2', 'Cabo madeira', 'FACA07', '44434769805', 115.34, 136, 'Ativo', 'Faca Brk Agro É Top Personalizada O Agro é Top Cabo Madeira com Bainha', 'Faca Artesanal Agro É Top BRK Cabo de Madeira Bainha de Couro Churrasco Presente Fazendeiro', 'Removido "Personalizada" (não tem gravação)'],
  ['Teste 1', 'Cabo madeira', 'FACA09', '52518426720', 115.34, 96, 'Ativo', 'Faca Brk Heróis da Estrada Cabo Madeira com Bainha', 'Faca Artesanal Heróis da Estrada BRK Cabo de Madeira Bainha de Couro Churrasco Presente Caminhoneiro', 'Bainha é de couro?'],
  ['Fase 2', 'Cabo madeira', 'FACA12', '54468436160', 115.34, 85, 'Ativo', 'Faca Brk Abridor de Garrafa e Cabo Madeira com Bainha', 'Faca Artesanal Campeira BRK Abridor de Garrafa Cabo de Madeira Bainha de Couro Churrasco Pesca', 'Formato combina com "Campeira"?'],
  ['Fase 2', 'Cabo madeira', 'FACA11 (confirmar)', '52469713881', 146.12, '', 'Ativo', 'Faca De Cozinha Artesanal Brk A Roça Venceu Com Cabo De Madeira', 'Faca Artesanal A Roça Venceu BRK Cabo de Madeira Bainha de Couro Churrasco Cozinha Presente Agro', 'Acompanha bainha?'],
  ['Teste 1', 'Kit', 'KITFACA-BAINHA02 (confirmar)', '45719676161', 194.67, '', 'Ativo', 'Kit Faca Brk Cabo De Madeira Chaira E Bainha Dupla De Couro', 'Kit Faca e Chaira Campeira BRK Bainha Dupla Couro Trabalhado Cabo de Madeira Churrasco Presente', 'Couro legítimo? Estilo "Campeira"?'],
  ['Fase 2', 'Premium', '(confirmar)', '42435397742', 356.35, '', 'Ativo', 'Faca Artesanal Gaúcha Churrasco Aço Carbono 12 Cabo Híbrido', 'Faca Gaúcha Artesanal Aço Carbono 12 Polegadas Cabo Híbrido Churrasco Campeira Picanheira', '"12" é polegadas? É marca BRK (incluir BRK)?'],
  ['Fase 2', 'Cutelo', 'FACA05 (confirmar)', '45419668639', 123.04, '', 'Ativo', 'Faca Cutelo Brk Agro Cabo Madeira Lâmina Larga Inox Churrasco', 'Cutelo Artesanal BRK Agro Lâmina Larga Aço Inox Cabo de Madeira Churrasco Cozinha Açougue', ''],
  ['Fase 2', 'Curva / campo', '(confirmar)', '45969659709', 72.81, '', 'Ativo', 'Faca Artesanal BRK Curva Nelore Cabo de Madeira com Bainha de Couro Caramelo Passador de Cinto', 'Faca Campeira Curva Nelore BRK Cabo de Madeira Bainha de Couro Caramelo para Cinto Lida no Campo', 'Formato combina com "Campeira"?'],
  ['Fase 2', 'Curva / campo', '(confirmar)', '51669648974', 72.81, '', 'Ativo', 'Faca Curva BRK Cabo de Madeira com Bainha em Couro para Cinto', 'Faca Campeira Curva BRK Cabo de Madeira Bainha de Couro para Cinto Pesca Caça Lida no Campo', 'Formato combina com "Campeira"?'],
  ['Após repor', 'Pesca', '(confirmar)', '49369685556', 72.81, '', 'Esgotado', 'Faca De Pesca Esportiva Cabo De Madeira Com Bainha De Couro Caramelo', 'Faca de Pesca Esportiva BRK Cabo de Madeira Bainha de Couro Caramelo para Cinto Camping', 'Repor estoque'],
  ['Após repor', 'Pesca', '(confirmar)', '44719681240', 72.81, '', 'Esgotado', 'Faca De Pesca Esportiva Brk Nelore Curva 8cm Cabo De Madeira Com Bainha', 'Faca de Pesca Curva Nelore BRK Lâmina 8cm Cabo de Madeira Bainha de Couro para Cinto', 'Repor estoque'],
];

const header = ['#', 'Prioridade', 'Linha', 'SKU', 'ID Shopee', 'Link', 'Preço vitrine (Pix)', 'Visitas (planilha jan–out)', 'Situação',
  'Título atual', 'Car. atual', 'Título sugerido', 'Car. sugerido', 'A confirmar', 'Confirmado? (S/N)', 'Título final aplicado',
  'Data da troca', 'Visitas antes (14 dias)', 'Visitas depois (14 dias)', 'Vendas depois', 'Observações'];

const aoa = [header];
L.forEach((r, i) => {
  const row = i + 2;
  aoa.push([i + 1, r[0], r[1], r[2], r[3], `https://shopee.com.br/product/1111622900/${r[3]}`, r[4], r[5], r[6],
    r[7], { f: `LEN(J${row})` }, r[8], { f: `LEN(L${row})` }, r[9], '', '', '', '', '', '', '']);
});
const ws = XLSX.utils.aoa_to_sheet(aoa);
ws['!cols'] = [4, 11, 16, 24, 14, 20, 11, 11, 10, 60, 8, 70, 8, 34, 10, 50, 12, 12, 12, 10, 30].map(w => ({ wch: w }));
ws['!autofilter'] = { ref: `A1:U${aoa.length}` };
ws['!freeze'] = { xSplit: 0, ySplit: 1 };
ws['!views'] = [{ state: 'frozen', ySplit: 1 }];

const dup = [
  ['SKU', 'ID Shopee', 'Título', 'Visitas', 'Parece duplicar', 'Ação sugerida'],
  ['FACA13', '53419713728', 'Faca Artesanal BRK Nossa Senhora Cabo Madeira Resina e Bainha Couro (esgotada)', '', 'FACA14', 'Pausar um dos dois'],
  ['FACA23', '47068460934', 'Faca Brk Nelore Cabo Madeira e Resina com Abridor e Bainha', 1, 'FACA22', 'Verificar / pausar'],
  ['FACA24', '57918421583', 'Faca Brk Brasil Cabo Madeira e Resina Transparente com Abridor e Bainha', 1, 'FACA19', 'Verificar / pausar'],
  ['FACA20', '51018568763', 'Faca BRK Cabo de Madeira e Resina com Abridor de Garrafa Integrado e Bainha de Couro', 1, 'FACA21', 'Verificar / pausar'],
  ['FACA25', '57418435870', 'Faca Brk Pescaria Cabo Madeira e Resina Transparente com Isca e Bainha', 1, 'FACA27', 'Verificar / pausar'],
  ['FACA26', '44084769838', 'Faca Brk Pescaria Cabo Madeira e Resina Azul com Isca Artificial e Bainha de Couro', 1, 'FACA27', 'Verificar / pausar (SKU cadastrado como "FACA26FACA26")'],
  ['FACA01–06', '', 'Facas "Compacta" com 1 visita cada (IDs diferentes dos anúncios curvos da loja)', 1, 'Facas curvas', 'Conferir se estão ativas e na categoria certa'],
];
const wsDup = XLSX.utils.aoa_to_sheet(dup);
wsDup['!cols'] = [12, 14, 80, 8, 16, 50].map(w => ({ wch: w }));

const regras = [
  ['Regras de título (skill shopee-titulos-facas)'],
  [''],
  ['Estrutura', '[Termo de busca] [Tema/Estilo] BRK [Cabo] [Diferenciais] [Uso] [Presente + Público]'],
  ['Tamanho', 'MÁXIMO 100 caracteres (ideal 80 a 100)'],
  ['1ª palavra', 'Termo de busca: Faca Artesanal / Kit Faca e Chaira / Faca Campeira / Faca de Pesca / Cutelo'],
  ['Marca', 'BRK depois do tema, nunca como 1ª palavra'],
  ['Evitar', 'SKU, emojis, CAIXA ALTA, | + *, "Personalizada" sem gravação, times de futebol, repetir palavras, excesso de especificação'],
  ['Confirmar', 'Medida, aço e "Couro Legítimo" só se confirmados'],
  ['Teste', 'Trocar 3 a 5 anúncios (Prioridade "Teste 1"), comparar visitas após 2–3 semanas, depois aplicar nos demais'],
  ['Validar', 'node .agents/skills/shopee-titulos-facas/scripts/validar_titulo.mjs "Título"'],
];
const wsReg = XLSX.utils.aoa_to_sheet(regras);
wsReg['!cols'] = [{ wch: 14 }, { wch: 110 }];

const wb = XLSX.utils.book_new();
XLSX.utils.book_append_sheet(wb, ws, 'Títulos');
XLSX.utils.book_append_sheet(wb, wsDup, 'Possíveis duplicados');
XLSX.utils.book_append_sheet(wb, wsReg, 'Regras');
const out = path.join(__dirname, 'resultados', '2026-11-05', process.argv[2] || 'titulos_facas_brk.xlsx');
XLSX.writeFile(wb, out);
console.log('OK →', out, `(${L.length} anúncios)`);
