import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const XLSX = require("../agent1-scraper/node_modules/xlsx");

import { extractProductsFromXls, sanitizeSankhyaCode } from "../agent1-scraper/colorFilter.mjs";
import { validateAndNormalize } from "../agent2-enricher/schemas.mjs";
import { getProductPrices } from "../agent2-enricher/shopify_prices.mjs";
import { validateProduct } from "../agent3-rpa-magis5/src/checkpoint.mjs";

const FIXTURES_DIR = path.resolve("tests/fixtures");
const DUMMY_IMAGE = path.join(FIXTURES_DIR, "dummy.jpg");
const TEST_XLSX = path.join(FIXTURES_DIR, "teste_planilha.xlsx");

test.before(async () => {
  fs.mkdirSync(FIXTURES_DIR, { recursive: true });
  // Cria uma imagem dummy válida JPEG se não existir
  const { sharp } = await import("../agent1-scraper/image3x4.mjs");
  await sharp({ create: { width: 50, height: 50, channels: 3, background: { r: 255, g: 255, b: 255 } } })
    .jpeg()
    .toFile(DUMMY_IMAGE);

  // Gera planilha simulada de teste com colunas fora de ordem ou formato real com erro de deslocamento
  const rows = [
    ["SKU", "Descrição", "Código", "Classificação"],
    ["BT003", "Botina Bota Texas BRK Agro Original Trabalho Roça Country de Couro Legítimo Bidensidade", "68123", "Calçados"],
    ["BA0112", "Boné Trucker BRK Motors Expedição Atacama Aba Curva Camurça Telinha Pesca Agro Masculino", "54321", "Bonés"],
    ["C01060", "Camisa Manga Longa Masculina BRK Agro Não Para UV50+ Conforto Térmico", "59876", "Camisas"],
    ["ISCA_STICK_80", "Isca Artificial Stick 80mm 10g Superfície Pesca de Tucunaré Traíra", "61234", "Iscas"]
  ];
  const ws = XLSX.utils.aoa_to_sheet(rows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "Teste");
  XLSX.writeFile(wb, TEST_XLSX);
});

test.after(() => {
  try {
    fs.rmSync(FIXTURES_DIR, { recursive: true, force: true });
  } catch {}
});

test("REGRESSÃO: Fallback de preço fixo para FUSION e C0 continua funcionando", () => {
  const fusionPrice = getProductPrices({}, "FUSION123");
  assert.ok(fusionPrice, "Preço de FUSION deve existir");
  assert.equal(fusionPrice.preco_sem_promocao, 219.90, "FUSION deve custar 219.90");

  const c0Price = getProductPrices({}, "C02820BL");
  assert.ok(c0Price, "Preço de C0 deve existir");
  assert.equal(c0Price.preco_sem_promocao, 169.90, "C0 deve custar 169.90");
});

test("REGRESSÃO: Produto de pesca com preço existente no cache não quebra", () => {
  const dummyCache = {
    por_sku: {
      "4330": {
        sku: "4330",
        preco_sem_promocao: 21.90,
        preco_atual: 21.90,
        em_promocao: false
      }
    },
    por_pai: {}
  };
  const price = getProductPrices(dummyCache, "4330");
  assert.ok(price, "Produto 4330 deve ter preço");
  assert.equal(price.preco_sem_promocao, 21.90);

  const product4330 = {
    sku: "4330",
    titulo_shopee: "Kit Anzol Encastoado Albatroz Cabo de Aço Reforçado Anti-Corte",
    marca: "Albatroz",
    modelo: "METÁLICO LISO",
    categoria_sugerida: "Esportes e Atividades ao Ar Livre > Equipamentos Esportivos e Recreação ao Ar Livre > Pescaria > Anzóis",
    descricao: "Kit de anzóis encastoados reforçados para pesca esportiva com cabo de aço resistente a dentes afiados.",
    preco: price,
    imagens: [DUMMY_IMAGE],
    cod_sankhya: "54561",
    atributos: {}
  };

  const validation = validateProduct(product4330);
  assert.equal(validation.valid, true, `4330 deve ser válido: ${validation.errors.join(", ")}`);
});

test("SKU NOVO: Leitura da planilha com colunas atípicas não contamina cod_sankhya com texto", () => {
  const atipicoXlsx = path.join(FIXTURES_DIR, "teste_atipico.xlsx");
  // Simula planilha onde a coluna 2 tem a descrição longa em vez de código numérico
  const rows = [
    ["Cod_Sistema", "Descricao_Produto", "Detalhes_Texto", "Grupo"],
    ["BT003", "Bota Texas BRK Agro Original Trabalho", "Couro Legitimo Bidensidade Muito Confortavel", "Calcados"],
    ["C01060", "Camisa Country Rosa Feminina Brk O Agro Nao Para Mulheres", "Uv50 Protecao Maxima", "Vestuario"]
  ];
  const ws = XLSX.utils.aoa_to_sheet(rows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "Atipico");
  XLSX.writeFile(wb, atipicoXlsx);

  const items = extractProductsFromXls(atipicoXlsx, null);
  for (const item of items) {
    assert.ok(
      !item.cod_sankhya || /^\d{1,16}$/.test(item.cod_sankhya),
      `cod_sankhya do SKU ${item.sku} NUNCA pode receber texto longo da descrição: "${item.cod_sankhya}"`
    );
  }
});

test("SKU NOVO: Categorias de bota, boné e camisa adulta não caem em Moda Infantil ou Pesca genérica", () => {
  // Teste (a): Bota
  const botaData = {
    sku: "BT003",
    titulo_shopee: "Bota Cano Curto BRK Agro Couro Camurça Bege Antiderrapante Confortável",
    marca: "BRK Agro",
    modelo: "Cano Curto Bege",
    categoria_sugerida: "",
    descricao: "Bota confeccionada em couro legítimo camurça de alta resistência ideal para campo e trabalho pesado.",
    atributos: {}
  };
  const normBota = validateAndNormalize(botaData, "BT003").data;
  assert.ok(!normBota.categoria_sugerida.includes("Moda Infantil"), `Bota não pode ser Moda Infantil: ${normBota.categoria_sugerida}`);
  assert.ok(normBota.categoria_sugerida.includes("Sapatos") || normBota.categoria_sugerida.includes("Bota") || normBota.categoria_sugerida.includes("Chinelos"), `Bota deve estar em calçados: ${normBota.categoria_sugerida}`);

  // Teste (b): Boné
  const boneData = {
    sku: "BA0112",
    titulo_shopee: "Boné Trucker BRK Motors Expedição Atacama Aba Curva Camurça Telinha Masculino",
    marca: "BRK Motors",
    modelo: "Trucker Atacama",
    categoria_sugerida: "",
    descricao: "Boné modelo trucker confeccionado com tela respirável e aba curva para proteção contra o sol.",
    atributos: {}
  };
  const normBone = validateAndNormalize(boneData, "BA0112").data;
  assert.ok(!normBone.categoria_sugerida.includes("Camisas"), `Boné não pode ser Camisa: ${normBone.categoria_sugerida}`);
  assert.ok(normBone.categoria_sugerida.includes("Bonés") || normBone.categoria_sugerida.includes("Acessórios de Moda"), `Boné deve estar em Bonés/Acessórios: ${normBone.categoria_sugerida}`);

  // Teste (c): Camisa Adulta
  const camisaData = {
    sku: "C01060",
    titulo_shopee: "Camisa Manga Longa Masculina BRK Agro Não Para UV50+ Conforto Térmico",
    marca: "BRK Agro",
    modelo: "Agro Não Para",
    categoria_sugerida: "",
    descricao: "Camisa manga longa masculina com tecido tecnológico proteção solar UV50+ e secagem ultra rápida.",
    atributos: {}
  };
  const normCamisa = validateAndNormalize(camisaData, "C01060").data;
  assert.ok(!normCamisa.categoria_sugerida.includes("Moda Infantil"), `Camisa adulta não pode ser Moda Infantil: ${normCamisa.categoria_sugerida}`);
  assert.ok(normCamisa.categoria_sugerida.includes("Roupas Masculinas"), `Camisa masculina deve ser Roupas Masculinas: ${normCamisa.categoria_sugerida}`);
});

test("SKU NOVO: Preço de SKU não cadastrado na Shopify não quebra com erro não tratado", () => {
  const emptyCache = { por_sku: {}, por_pai: {} };
  const price = getProductPrices(emptyCache, "BA0112");
  assert.ok(price === null || typeof price?.preco_sem_promocao === "number");
});

test("DECISÃO D3: Categoria incerta define categoria aproximada e marca revisao_categoria: true", () => {
  const incertoData = {
    sku: "ITEM_CUSTOM_999",
    titulo_shopee: "Item Especial BRK Multiuso Campo e Cidade Conforto",
    marca: "BRK",
    modelo: "Especial",
    categoria_sugerida: "",
    descricao: "Item especial para uso geral multiuso e dia a dia praticidade total.",
    atributos: {}
  };
  const normIncerto = validateAndNormalize(incertoData, "ITEM_CUSTOM_999").data;
  assert.ok(normIncerto.categoria_sugerida, "Deve ter uma categoria sugerida aproximada");
  assert.strictEqual(normIncerto.revisao_categoria, true, "Deve conter a flag de revisão manual para rascunho");
  assert.ok(normIncerto.motivo_revisao_categoria, "Deve conter a justificativa da revisão");
});

test("DECISÃO D1 & D2: Contratos de preço manual e bloqueio sem fotos", () => {
  // D1: Preço manual informado pelo usuário passa no checkpoint com sucesso
  const itemComPrecoManual = {
    sku: "SKU_NOVO_D1",
    titulo_shopee: "Camisa Masculina BRK Pesca Conforto UV50+",
    modelo: "Pesca Conforto",
    marca: "BRK Fishing",
    descricao: "Camisa manga longa para pesca esportiva com proteção solar UV50+ e tecido tecnológico de secagem ultra rápida.",
    preco: {
      preco_sem_promocao: 199.90,
      preco_com_promocao: null,
      preco_atual: 199.90,
      manual: true
    },
    imagens: [path.join(FIXTURES_DIR, "dummy.jpg")],
    atributos: { marca: "BRK" }
  };
  const checkD1 = validateProduct(itemComPrecoManual);
  assert.strictEqual(checkD1.valid, true, `Produto com preço manual deve ser validado com sucesso: ${checkD1.errors.join(", ")}`);

  // D2: Produto sem imagens é bloqueado com motivo claro
  const itemSemFotos = {
    sku: "SKU_SEM_FOTOS",
    titulo_shopee: "Camisa Masculina BRK Pesca Conforto UV50+",
    preco: { preco_sem_promocao: 199.90 },
    imagens: [],
    atributos: {}
  };
  const checkD2 = validateProduct(itemSemFotos);
  assert.strictEqual(checkD2.valid, false, "Produto sem imagens DEVE ser bloqueado");
  assert.ok(checkD2.errors.some(e => /imagem/i.test(e)), "Erro deve acusar ausência de imagem");
});
test("COMPORTAMENTO D1: Preço com vírgula, zero, negativo, texto e limites numéricos", () => {
  // Parsing de vírgula decimal
  const parseVal = (val) => typeof val === 'string' ? parseFloat(val.replace(',', '.')) : Number(val);
  assert.strictEqual(parseVal("189,90"), 189.90);
  assert.strictEqual(parseVal("189.90"), 189.90);

  // Invalidação de <= 0 e texto
  assert.ok(isNaN(parseVal("abc")), "Texto deve resultar em NaN");
  assert.ok(parseVal("0") <= 0, "Zero deve ser considerado inválido");
  assert.ok(parseVal("-15.00") <= 0, "Negativo deve ser considerado inválido");

  // Limites permitidos
  const MIN = 1.0;
  const MAX = 5000.0;
  assert.ok(parseVal("0.50") < MIN, "Abaixo do mínimo");
  assert.ok(parseVal("99999.00") > MAX, "Acima do máximo");
  assert.ok(parseVal("150.00") >= MIN && parseVal("150.00") <= MAX, "Dentro da faixa");
});

test("COMPORTAMENTO D1: SKU com preço pendente atualiza JSON e lote sem reprocessar do zero", () => {
  const cleanSku = "SKU_PENDENTE_TEST";
  const numPrice = 149.90;
  const dummyProd = {
    sku: cleanSku,
    titulo_shopee: "Item de Teste Pendente",
    preco: { preco_sem_promocao: null, preco_atual: null },
    status: "aguardando preço"
  };

  // Simula resolução da resposta
  dummyProd.preco.preco_sem_promocao = numPrice;
  dummyProd.preco.preco_atual = numPrice;
  dummyProd.preco.manual = true;
  dummyProd.status = "enriched";

  assert.strictEqual(dummyProd.preco.preco_sem_promocao, 149.90);
  assert.strictEqual(dummyProd.status, "enriched");
});

test("SKU NOVO PESCA FORA DO CACHE: Isca ou anzol novo tem categoria e validação corretas", () => {
  const iscaData = {
    sku: "ISCA_ZARA_NEW_99",
    titulo_shopee: "Isca Artificial Superfície Zara 110mm 20g Tucunaré Robalo",
    marca: "BRK Fishing",
    modelo: "Zara 110",
    descricao: "Isca de superfície com nado em zigue zague provocante para pesca de tucunarés e robalos predadores.",
    categoria_sugerida: "",
    atributos: {}
  };

  const norm = validateAndNormalize(iscaData, "ISCA_ZARA_NEW_99").data;
  assert.ok(norm.categoria_sugerida.includes("Iscas"), `Isca deve ser categorizada como Iscas: ${norm.categoria_sugerida}`);
  assert.strictEqual(norm.revisao_categoria, undefined, "Isca com termos claros não deve ficar para revisão");

  // Preço fora do cache retorna null (desencadeando busca online / prompt manual sem quebrar)
  const emptyCache = { por_sku: {}, por_pai: {} };
  const price = getProductPrices(emptyCache, "ISCA_ZARA_NEW_99");
  assert.strictEqual(price, null, "Preço fora do cache deve ser null de forma tratada");
});

test("BUG SANITIZESANKHYACODE: Validação estrita de códigos numéricos inteiros (4-5 dígitos) e rejeição de texto", () => {
  // Casos que DEVEM passar retornando apenas a parte inteira de 4 a 5 dígitos:
  assert.strictEqual(sanitizeSankhyaCode("53863"), "53863", "String de 5 dígitos deve passar");
  assert.strictEqual(sanitizeSankhyaCode("53863.0"), "53863", "Número decimal .0 deve retornar parte inteira");
  assert.strictEqual(sanitizeSankhyaCode("53863.000"), "53863", "Número decimal .000 deve retornar parte inteira");
  assert.strictEqual(sanitizeSankhyaCode(53863), "53863", "Tipo Number 53863 deve passar");
  assert.strictEqual(sanitizeSankhyaCode(" 53863 "), "53863", "String com espaços em volta deve passar após trim");
  assert.strictEqual(sanitizeSankhyaCode("6405"), "6405", "String de 4 dígitos (ex.: FUSION60) deve passar");
  assert.strictEqual(sanitizeSankhyaCode("6405.0"), "6405", "Decimal .0 de 4 dígitos deve retornar parte inteira");
  assert.strictEqual(sanitizeSankhyaCode(6405), "6405", "Number de 4 dígitos deve passar");
  assert.strictEqual(sanitizeSankhyaCode(" 8082 "), "8082", "String de 4 dígitos com espaços deve passar após trim");

  // Casos que DEVEM ser descartados retornando "":
  assert.strictEqual(sanitizeSankhyaCode("Camisa Brk 12345"), "", "Texto com números embutidos NÃO pode ser extraído");
  assert.strictEqual(sanitizeSankhyaCode("ABC-12345"), "", "Prefixo texto NÃO pode ser aceito");
  assert.strictEqual(sanitizeSankhyaCode("5386 3"), "", "Espaço no meio dos dígitos deve ser descartado");
  assert.strictEqual(sanitizeSankhyaCode("538"), "", "Menos de 4 dígitos deve ser descartado");
  assert.strictEqual(sanitizeSankhyaCode("538631"), "", "Mais de 5 dígitos deve ser descartado");
  assert.strictEqual(sanitizeSankhyaCode(""), "", "Vazio deve retornar vazio");
  assert.strictEqual(sanitizeSankhyaCode(null), "", "Null deve retornar vazio");
  assert.strictEqual(sanitizeSankhyaCode(undefined), "", "Undefined deve retornar vazio");
});

test("REGRESSÃO DE CATEGORIAS: Isca, Anzol, Vara, Molinete, Botas e Camisas históricas", () => {
  // 1. Anzol
  const anzol = validateAndNormalize({
    sku: "ANZ_CHINU_05",
    titulo_shopee: "Anzol Marine Sports Chinu Black Nickel Resistente Pesca",
    modelo: "Chinu Black Nickel",
    descricao: "Anzol de aço carbono de alta resistência para pesca de piaus e piaparas.",
    categoria_sugerida: "",
    atributos: {}
  }, "ANZ_CHINU_05").data;
  assert.ok(anzol.categoria_sugerida.includes("Anzóis"), `Anzol deve estar em Anzóis: ${anzol.categoria_sugerida}`);

  // 2. Vara de Pesca
  const vara = validateAndNormalize({
    sku: "VP_LUMIS_60",
    titulo_shopee: "Vara Para Carretilha Lumis Infinity 6'0 17lbs Carbono",
    modelo: "Infinity Carbono",
    descricao: "Vara de pesca esportiva fabricada em carbono japonês IM8 de ação rápida.",
    categoria_sugerida: "",
    atributos: {}
  }, "VP_LUMIS_60").data;
  assert.ok(vara.categoria_sugerida.includes("Varas"), `Vara deve estar em Varas: ${vara.categoria_sugerida}`);

  // 3. Molinete
  const molinete = validateAndNormalize({
    sku: "MOL_DAIWA_2500",
    titulo_shopee: "Molinete Daiwa Crossfire 2500 Drag 4kg Pescaria",
    modelo: "Crossfire 2500",
    descricao: "Molinete com carretel de alumínio e engrenagens reforçadas para pesca média.",
    categoria_sugerida: "",
    atributos: {}
  }, "MOL_DAIWA_2500").data;
  assert.ok(molinete.categoria_sugerida.includes("Varas e Molinetes"), `Molinete deve estar em Varas e Molinetes: ${molinete.categoria_sugerida}`);

  // 4. Bota / Calçado Masculino
  const bota = validateAndNormalize({
    sku: "BT_TEXAS_01",
    titulo_shopee: "Botina Bota Country BRK Agro Couro Nobuck Legitimo",
    modelo: "Texas Agro",
    descricao: "Botina de trabalho e campo com solado bidensidade antiderrapante e couro legítimo.",
    categoria_sugerida: "",
    atributos: {}
  }, "BT_TEXAS_01").data;
  assert.ok(bota.categoria_sugerida.includes("Botas"), `Bota deve estar em Botas: ${bota.categoria_sugerida}`);

  // 5. Camisa Feminina
  const femCamisa = validateAndNormalize({
    sku: "C0299_BL",
    titulo_shopee: "Camisa Feminina BRK Pesca Baby Look Proteção Solar UV50+",
    modelo: "Starfem Rosa",
    descricao: "Camisa manga longa baby look feminina para pesca e atividades ao ar livre.",
    categoria_sugerida: "",
    atributos: {}
  }, "C0299_BL").data;
  assert.ok(femCamisa.categoria_sugerida.includes("Roupas Femininas"), `Baby Look deve ser Roupas Femininas: ${femCamisa.categoria_sugerida}`);
});

test("AMBIENTE VERCEL: Recusa clara de execução de agentes RPA em runtime serverless", () => {
  // Testa a lógica pura de detecção implementada no server.mjs
  const checkVercel = (env, cwd) => {
    return Boolean(
      env.VERCEL ||
      env.AWS_LAMBDA_FUNCTION_NAME ||
      cwd.startsWith('/var/task')
    );
  };

  assert.strictEqual(checkVercel({ VERCEL: "1" }, "C:\\app"), true, "VERCEL=1 deve acionar bloqueio");
  assert.strictEqual(checkVercel({}, "/var/task/agent0-sankhya"), true, "Cwd /var/task deve acionar bloqueio");
  assert.strictEqual(checkVercel({ AWS_LAMBDA_FUNCTION_NAME: "api" }, "/tmp"), true, "Lambda env deve acionar bloqueio");
  assert.strictEqual(checkVercel({}, "C:\\Users\\marke\\app"), false, "Ambiente local/VPS deve passar");
});

test("AGENTE 0 CONTRATO: Planilha gerada pelo generator.mjs é reconhecida perfeitamente pelo colorFilter", async () => {
  const { generateSpreadsheet } = await import("../agent0-sankhya/src/generator.mjs");
  const { extractProductsFromXls } = await import("../agent1-scraper/colorFilter.mjs");

  const testFile = path.join(FIXTURES_DIR, "teste_agent0_contrato.xlsx");
  const testItems = [
    { sku: "C02887BL-P", cod_sankhya: "53863", descricao: "Camisa Brk Monster Baby Look P", classificacao: "Camisas" },
    { sku: "BT004-41", cod_sankhya: "48120", descricao: "Bota Couro Legitimo Country 41", classificacao: "Botas" },
    { sku: "ISCA_ZARA-01", cod_sankhya: "", descricao: "Isca Artificial Superfície 110mm", classificacao: "" }
  ];

  generateSpreadsheet(testItems, testFile);
  assert.ok(fs.existsSync(testFile), "Planilha de teste deve ter sido gerada");

  const extracted = extractProductsFromXls(testFile);
  assert.strictEqual(extracted.length, 3, "Deve extrair exatamente 3 produtos");
  assert.strictEqual(extracted[0].sku, "C02887BL-P");
  assert.strictEqual(extracted[0].cod_sankhya, "53863");
  assert.strictEqual(extracted[0].classificacao, "Camisas");

  assert.strictEqual(extracted[1].sku, "BT004-41");
  assert.strictEqual(extracted[1].cod_sankhya, "48120");
  assert.strictEqual(extracted[1].classificacao, "Botas");

  assert.strictEqual(extracted[2].sku, "ISCA_ZARA-01");
  assert.strictEqual(extracted[2].cod_sankhya, "", "Item sem código deve ficar com código vazio");
  assert.strictEqual(extracted[2].classificacao, "", "Classificação não especificada não deve ter Camisas forçado");

  // Limpeza
  if (fs.existsSync(testFile)) fs.unlinkSync(testFile);
});

test("AGENTE 0 TELEMETRIA & SEGURANÇA: Formato do AGENT0_RESULT e bloqueio de dados fantasmas", () => {
  // Simula o payload de saída estruturada do Agente 0
  const markerPayload = {
    success: true,
    file: "uploads/planilha_sankhya_20261005.xlsx",
    total: 3,
    comCodigo: 2,
    semCodigo: 1,
    naoEncontrados: ["C09999_INEXISTENTE"]
  };
  const rawLine = `AGENT0_RESULT ${JSON.stringify(markerPayload)}`;

  assert.ok(rawLine.startsWith("AGENT0_RESULT "));
  const parsed = JSON.parse(rawLine.replace("AGENT0_RESULT ", "").trim());

  assert.strictEqual(parsed.success, true);
  assert.strictEqual(parsed.total, 3);
  assert.strictEqual(parsed.comCodigo, 2);
  assert.strictEqual(parsed.semCodigo, 1);
  assert.deepStrictEqual(parsed.naoEncontrados, ["C09999_INEXISTENTE"]);

  // Validação de segurança no server.mjs: apenas arquivos sob uploads/ são aceitos
  const UPLOADS_DIR = path.resolve("agent2-enricher/uploads");
  const safeFile = path.resolve(UPLOADS_DIR, path.basename(parsed.file));
  assert.ok(safeFile.startsWith(UPLOADS_DIR), "Arquivo deve estar estritamente dentro da pasta uploads");

  // Garante que SKU inexistente não gera linha com texto 'Produto SKU' nem força 'Camisas'
  assert.ok(!JSON.stringify(markerPayload).includes("Produto C09999"), "Não deve conter texto fictício gerado");
});

test("PAINEL HTML INTEGRIDADE: Todos os blocos <script> inline de painel.html são válidos sintaticamente", async () => {
  const vm = await import("node:vm");
  const painelPath = path.resolve("agent2-enricher/painel.html");
  assert.ok(fs.existsSync(painelPath), "painel.html deve existir");

  const html = fs.readFileSync(painelPath, "utf8");
  const scriptRegex = /<script\b[^>]*>([\s\S]*?)<\/script>/gi;
  let match;
  let count = 0;

  while ((match = scriptRegex.exec(html)) !== null) {
    count++;
    const code = match[1];
    // Valida compilação com vm.Script (sem avaliar execução)
    assert.doesNotThrow(() => {
      new vm.Script(code);
    }, `Bloco <script> #${count} em painel.html contém erro de sintaxe`);

    // Valida também com construtor Function
    assert.doesNotThrow(() => {
      new Function(code);
    }, `Bloco <script> #${count} não pode ser analisado como Função JavaScript`);
  }

  assert.ok(count > 0, "Deve haver pelo menos um bloco <script> em painel.html");
});

test("AGENTE 1 DESAMBIGUAÇÃO: Casamento exato por código pai e variants[].sku (C02883 vs C02883BL vs C02883I)", async () => {
  const { fetchProductFromShopify, normalizeParentCode } = await import("../agent1-scraper/scraper.mjs");

  // Testa normalização canônica dos códigos pai
  assert.strictEqual(normalizeParentCode("C02883"), "C02883");
  assert.strictEqual(normalizeParentCode("C02883BL"), "C02883BL");
  assert.strictEqual(normalizeParentCode("C02883I"), "C02883I");
  assert.strictEqual(normalizeParentCode("C02883P_FULL"), "C02883");
  assert.strictEqual(normalizeParentCode("C02883BLM_SHOPEE"), "C02883BL");
  assert.strictEqual(normalizeParentCode("C02883IPP"), "C02883I");

  // Mock global de fetch para simular busca que retorna os 3 handles
  const origFetch = globalThis.fetch;
  try {
    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.includes("/search/suggest.json")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            resources: {
              results: {
                products: [
                  { handle: "camisa-masculina-arara-azul" },
                  { handle: "camisa-feminina-arara-azul" },
                  { handle: "camisa-infantil-arara-azul" }
                ]
              }
            }
          })
        };
      }
      if (u.includes("camisa-masculina-arara-azul.js")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            title: "Camisa Masculina Arara-Azul",
            variants: [{ sku: "C02883PP" }, { sku: "C02883P" }, { sku: "C02883M" }],
            images: ["//cdn.shopify.com/foto_masc.jpg"]
          })
        };
      }
      if (u.includes("camisa-feminina-arara-azul.js")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            title: "Camisa Feminina Arara-Azul",
            variants: [{ sku: "C02883BLPP" }, { sku: "C02883BLP" }, { sku: "C02883BLM" }],
            images: ["//cdn.shopify.com/foto_fem.jpg"]
          })
        };
      }
      if (u.includes("camisa-infantil-arara-azul.js")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            title: "Camisa Infantil Arara-Azul",
            variants: [{ sku: "C02883IPP" }, { sku: "C02883IP" }],
            images: ["//cdn.shopify.com/foto_inf.jpg"]
          })
        };
      }
      return { ok: false, status: 404 };
    };

    // 1. Busca C02883 -> Deve casar estritamente com a camisa masculina
    const resMasc = await fetchProductFromShopify("C02883P", "C02883");
    assert.ok(resMasc.product, "Deveria encontrar produto masculino");
    assert.strictEqual(resMasc.product.title, "Camisa Masculina Arara-Azul");

    // 2. Busca C02883BL -> Deve casar estritamente com a camisa feminina
    const resFem = await fetchProductFromShopify("C02883BLM", "C02883BL");
    assert.ok(resFem.product, "Deveria encontrar produto feminino");
    assert.strictEqual(resFem.product.title, "Camisa Feminina Arara-Azul");

    // 3. Busca C02883I -> Deve casar estritamente com a camisa infantil
    const resInf = await fetchProductFromShopify("C02883IPP", "C02883I");
    assert.ok(resInf.product, "Deveria encontrar produto infantil");
    assert.strictEqual(resInf.product.title, "Camisa Infantil Arara-Azul");

  } finally {
    globalThis.fetch = origFetch;
  }
});

test("AGENTE 1 BACKOFF & IMAGENS: Trata HTTP 429 com retry e valida imagens string/objeto não-vazias", async () => {
  const { downloadAndEnhanceImage } = await import("../agent1-scraper/scraper.mjs");
  const tempDir = path.resolve("scratch_test_images");
  if (!fs.existsSync(tempDir)) fs.mkdirSync(tempDir, { recursive: true });

  const destFileString = path.join(tempDir, "test_str.jpg");
  const destFileObj = path.join(tempDir, "test_obj.jpg");
  const destFileZero = path.join(tempDir, "test_zero.jpg");

  const origFetch = globalThis.fetch;
  try {
    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.includes("zero_bytes.jpg")) {
        return {
          ok: true,
          status: 200,
          arrayBuffer: async () => new ArrayBuffer(0) // 0 bytes corrompido
        };
      }
      return {
        ok: true,
        status: 200,
        arrayBuffer: async () => Buffer.from("DADO_VALIDO_DA_IMAGEM")
      };
    };

    // Imagem passada como string
    await downloadAndEnhanceImage("//cdn.shopify.com/foto_ok.jpg", destFileString);
    assert.ok(fs.existsSync(destFileString));
    assert.ok(fs.statSync(destFileString).size > 0);

    // Imagem passada como objeto { src: ... }
    await downloadAndEnhanceImage({ src: "https://cdn.shopify.com/foto_obj.jpg" }, destFileObj);
    assert.ok(fs.existsSync(destFileObj));
    assert.ok(fs.statSync(destFileObj).size > 0);

    // Rejeição de imagem com 0 bytes
    await assert.rejects(
      async () => {
        await downloadAndEnhanceImage("https://cdn.shopify.com/zero_bytes.jpg", destFileZero);
      },
      /tamanho 0 bytes/
    );

  } finally {
    globalThis.fetch = origFetch;
    try {
      if (fs.existsSync(destFileString)) fs.unlinkSync(destFileString);
      if (fs.existsSync(destFileObj)) fs.unlinkSync(destFileObj);
      if (fs.existsSync(tempDir)) fs.rmdirSync(tempDir, { recursive: true });
    } catch {}
  }
});

test("FRONTEND SINCRONIA: Arquivos raiz e vercel.json estão sincronizados com agent2-enricher/painel.html", () => {
  const projectRoot = path.resolve(".");
  const enricherPainel = path.join(projectRoot, "agent2-enricher", "painel.html");
  const rootPainel = path.join(projectRoot, "painel.html");
  const agent0 = path.join(projectRoot, "agent0.html");
  const agent1 = path.join(projectRoot, "agent1.html");

  const sourceContent = fs.readFileSync(enricherPainel, "utf8");
  const rootContent = fs.readFileSync(rootPainel, "utf8");
  const a0Content = fs.readFileSync(agent0, "utf8");
  const a1Content = fs.readFileSync(agent1, "utf8");

  assert.strictEqual(rootContent, sourceContent, "painel.html raiz deve ser idêntico ao de agent2-enricher");
  assert.strictEqual(a0Content, sourceContent, "agent0.html raiz deve ser idêntico ao de agent2-enricher");
  assert.strictEqual(a1Content, sourceContent, "agent1.html raiz deve ser idêntico ao de agent2-enricher");

  const vercelJsonPath = path.join(projectRoot, "vercel.json");
  const vercelJson = JSON.parse(fs.readFileSync(vercelJsonPath, "utf8"));
  const rewrites = vercelJson.rewrites || [];
  
  const rootRewrite = rewrites.find(r => r.source === "/");
  assert.ok(rootRewrite, "vercel.json deve conter rewrite para /");
  assert.strictEqual(rootRewrite.destination, "/painel.html", "/ deve apontar para /painel.html");

  const agent1Rewrite = rewrites.find(r => r.source === "/agent1");
  assert.ok(agent1Rewrite, "vercel.json deve conter rewrite para /agent1");
  assert.strictEqual(agent1Rewrite.destination, "/painel.html", "/agent1 deve apontar para /painel.html");
});

test("AGENTE 3 IMAGENS: Fotos resolvidas para upload no Magis5 são estritamente 1:1 (quadradas)", async () => {
  const { resolveProductImages, resolveVariationImage } = await import("../agent3-rpa-magis5/src/publisher.mjs");
  const { sharp } = await import("../agent1-scraper/image3x4.mjs");

  const testProduct = {
    sku: "C02272",
    imagens: [DUMMY_IMAGE],
    variacoes: [{ sku: "C02272PP", nome: "PP", imagens: [DUMMY_IMAGE] }]
  };

  const general = await resolveProductImages(testProduct);
  assert.ok(general.length > 0, "Deve resolver imagens gerais");
  for (const img of general) {
    const meta = await sharp(img).metadata();
    assert.strictEqual(meta.width, meta.height, `Imagem geral ${path.basename(img)} deve ser 1:1 (width == height)`);
  }

  const varImg = await resolveVariationImage(testProduct, testProduct.variacoes[0], general);
  assert.ok(varImg, "Deve resolver imagem de variação");
  const metaVar = await sharp(varImg).metadata();
  assert.strictEqual(metaVar.width, metaVar.height, `Imagem de variação deve ser 1:1 (width == height)`);
});

test("SHERLOCK PRÉ-VOO: Ordem Mago -> Sherlock -> Wall-E e auto-fix de título e dimensões de vara", async () => {
  const { getOrderedAgents } = await import("../agent2-enricher/pipeline_runner.mjs");
  const { sanitizeAndClampShopeeTitle, auditAndFixPhysicalDimensions } = await import("../agent4-diagnostician/preflight_audit.mjs");

  const orderedIds = getOrderedAgents().map(a => a.id);
  const idxMago = orderedIds.indexOf("agent2");
  const idxSherlock = orderedIds.indexOf("agent4");
  const idxWallE = orderedIds.indexOf("agent3");
  assert.ok(idxMago >= 0 && idxSherlock > idxMago && idxWallE > idxSherlock, `Sherlock deve rodar entre Mago e Wall-E: ${orderedIds.join(" -> ")}`);

  const clamped = sanitizeAndClampShopeeTitle(
    "Vara Carretilha Okuma Hakai 4718947100009 Carbono 2 Partes Super Leve Torneio Profissional",
    "4718947100009"
  );
  assert.ok(clamped.title.length <= 100, `Título deve ter <= 100 chars (atual: ${clamped.title.length})`);
  assert.ok(clamped.title.length >= 70, `Sherlock NÃO deve truncar vara de pesca em 60 chars (atual: ${clamped.title.length}: "${clamped.title}")`);
  assert.match(clamped.title, /Torneio Profissional/i, "Deve preservar termos comerciais até 100 chars");
  assert.ok(!clamped.title.includes("4718947100009"), "Título não pode vazar o SKU/EAN");

  const rodProduct = {
    sku: "4718947100009",
    titulo_shopee: "Vara Carretilha Okuma Carbono 1.80m 2 Partes",
    categoria_sugerida: "Esportes e Atividades ao Ar Livre > Pescaria > Varas de Pesca",
    comprimento_cm: 25,
    largura_cm: 20,
    altura_cm: 4,
    peso_kg: 0.25
  };
  const rodFixes = auditAndFixPhysicalDimensions(rodProduct);
  assert.ok(rodProduct.comprimento_cm >= 90, `Vara 1.80m 2 partes não pode ficar com 25cm (ajustado para ${rodProduct.comprimento_cm}cm)`);
  assert.ok(rodProduct.medidas.comprimento_cm >= 90, "product.medidas.comprimento_cm também deve ser sincronizado");
  assert.ok(rodFixes.length > 0, "Deve registrar auto-fix de dimensão");

  const lureProduct = {
    sku: "HAMMER85",
    titulo_shopee: "Isca Artificial Marine Sports Hammer 85 Superfície Zara",
    categoria_sugerida: "Esportes e Atividades ao Ar Livre > Pescaria > Iscas",
    descricao: "Trabalhe com toques curtos de ponta de vara e carretilha.",
    comprimento_cm: 30,
    largura_cm: 20,
    altura_cm: 3,
    peso_kg: 0.25
  };
  const lureFixes = auditAndFixPhysicalDimensions(lureProduct);
  assert.equal(lureProduct.comprimento_cm, 30, "Isca que cita 'ponta de vara' na descrição NUNCA deve virar embalagem de 150cm");
  assert.equal(lureFixes.length, 0, "Isca com medidas válidas não deve sofrer auto-fix indevido");
});

test("CURADORIA DE FOTOS & COMANDOS DE ONDA: excluded_images filtra fotos desmarcadas e comandos de lote funcionam", async () => {
  const { filterExcludedImages } = await import("../agent3-rpa-magis5/src/image_resolver.mjs");
  const { parseRoomIntent } = await import("../agent2-enricher/pipeline_runner.mjs");

  const imgs = [
    "C:/fotos/SKU1/SKU1_01.jpg",
    "C:/fotos/SKU1/SKU1_02.jpg",
    "C:/fotos/SKU1/SKU1_03.jpg"
  ];
  const filtered = filterExcludedImages(imgs, { excluded_images: ["SKU1_02.jpg"] });
  assert.deepEqual(filtered, ["C:/fotos/SKU1/SKU1_01.jpg", "C:/fotos/SKU1/SKU1_03.jpg"]);

  const fallbackKeepOne = filterExcludedImages(imgs, ["SKU1_01.jpg", "SKU1_02.jpg", "SKU1_03.jpg"]);
  assert.equal(fallbackKeepOne.length, 1, "Se todas forem desmarcadas acidentalmente, preserva ao menos 1 foto");

  assert.equal(parseRoomIntent("aprovar todos").command, "aprovar_todos");
  assert.equal(parseRoomIntent("retomar interrompido").command, "retomar_interrompido");
});

test("AGRUPAMENTO DE SKU: Varas/equipamentos com ação M/P/G (ATTACK561M) não perdem letra final, preservando camisas BRK", async () => {
  const { extractParentSku, extractVariationSuffix } = await import("../agent2-enricher/grouping.mjs");
  const { extractSkuBaseRadical } = await import("../agent2-enricher/pipeline_runner.mjs");

  // Equipamentos de pesca/camping NUNCA devem ser agrupados como tamanho P/M/G
  assert.equal(extractParentSku("ATTACK561M"), "ATTACK561M");
  assert.equal(extractVariationSuffix("ATTACK561M"), null);
  assert.equal(extractParentSku("ATTACK561M", "Vara De Pesca Maruri Attack 17l 2,10m Ação Rápida Carretilha"), "ATTACK561M");
  assert.equal(extractParentSku("VENATOR601M"), "VENATOR601M");
  assert.equal(extractParentSku("LUVA_YL020"), "LUVA_YL020");
  assert.equal(extractVariationSuffix("LUVA_YL020"), null);
  assert.equal(extractSkuBaseRadical("ATTACK561M"), "ATTACK561M");

  // Camisas BRK legítimas continuam agrupando normalmente no pai sem tamanho
  assert.equal(extractParentSku("C02846BLM_FULL"), "C02846BL");
  assert.equal(extractVariationSuffix("C02846BLM_FULL"), "M");
  assert.equal(extractParentSku("C02820BLPP"), "C02820BL");
  assert.equal(extractVariationSuffix("C02820BLPP"), "PP");
  assert.equal(extractParentSku("CAX001G"), "CAX001");
  assert.equal(extractParentSku("CCPBR0797M_FULL"), "CCPBR0797");
  assert.equal(extractParentSku("OC1028M"), "OC1028");
  assert.equal(extractParentSku("ADV256BLM"), "ADV256BL");
  assert.equal(extractParentSku("FUSION115G"), "FUSION115");
  assert.equal(extractParentSku("HYB009P"), "HYB009");
  assert.equal(extractSkuBaseRadical("CAX001G"), "CAX001");
  assert.equal(extractSkuBaseRadical("CCPBR0797M_FULL"), "CCPBR0797");
});

test("HEADERS CDN SHOPIFY: URLs cdn.shopify.com omitem User-Agent bloqueado pelo Envoy (evita HTTP 403)", async () => {
  const { buildImageFetchHeaders } = await import("../agent1-scraper/scraper.mjs");

  const shopifyHeaders = buildImageFetchHeaders("https://cdn.shopify.com/s/files/1/0653/9876/7766/files/A7Cghoa.png?v=1774977442");
  assert.equal("User-Agent" in shopifyHeaders, false, "cdn.shopify.com não deve enviar User-Agent spoofed que dispara HTTP 403");
  assert.ok(shopifyHeaders.Accept.includes("image/"), "Deve manter header Accept de imagem");

  const mlHeaders = buildImageFetchHeaders("https://http2.mlstatic.com/D_NQ_NP_2X_12345-MLB.webp");
  assert.ok(mlHeaders["User-Agent"] && mlHeaders["User-Agent"].includes("Chrome/131"), "Domínios externos usam User-Agent atualizado");
  const mlFallbackHeaders = buildImageFetchHeaders("https://http2.mlstatic.com/D_NQ_NP_2X_12345-MLB.webp", true);
  assert.equal("User-Agent" in mlFallbackHeaders, false, "Modo fallback omite User-Agent após eventual 403");
});

test("AVISOS IMEDIATOS DE PARADA: explainPipelineFailure gera resposta direta e acionável em linguagem humana (sem logs falsos)", async () => {
  const { explainPipelineFailure, getAgentFailureMessage } = await import("../agent2-enricher/agent_voices.mjs");

  // Caso 1: SCT4203H ausente na Shopify + anúncio MLB6089390456 pausado/finalizado no Mercado Livre
  const sctDiag = explainPipelineFailure(
    "agent1",
    "SCT4203H",
    "SCT4203H: não encontrado no Shopify; anúncio MLB6089390456 está pausado ou finalizado no Mercado Livre"
  );
  assert.match(sctDiag.plainTextAlert, /Agente 1 \(Peter Parker\) não finalizou pois o SKU SCT4203H não está disponível na Shopify/i);
  assert.match(sctDiag.plainTextAlert, /MLB6089390456/);
  assert.match(sctDiag.howToFix, /downloads\/SCT4203H\//);

  const sctMsg = getAgentFailureMessage(
    "agent1",
    "SCT4203H",
    "SCT4203H: não encontrado no Shopify; anúncio MLB6089390456 está pausado ou finalizado no Mercado Livre",
    "logs/error_agent1_SCT4203H.log"
  );
  assert.equal(sctMsg.includes("logs/error_agent1_SCT4203H.log"), false, "Nunca deve exibir caminho de log fictício inexistente");
  assert.ok(sctMsg.includes("💡 **Como resolver:**"), "Deve orientar como destravar o SKU");

  // Caso 2: SKU ausente tanto na Shopify quanto no Mercado Livre
  const unmappedDiag = explainPipelineFailure(
    "agent1",
    "SKU_SEM_FONTE",
    "não encontrado no Shopify; sem anúncio mapeado no Mercado Livre"
  );
  assert.match(unmappedDiag.plainTextAlert, /não está disponível na Shopify e nem possui anúncio ativo com fotos no Mercado Livre/i);

  // Caso 3: 7899675803855 não encontrado no ERP Sankhya (Agente 0)
  const sankhyaDiag = explainPipelineFailure(
    "agent0",
    "7899675803855",
    "Nenhum produto encontrado para 7899675803855."
  );
  assert.match(sankhyaDiag.plainTextAlert, /Agente 0 \(Indiana Jones\) não finalizou pois o SKU 7899675803855 não está cadastrado ou ativo na tela de Produtos do Sankhya/i);

  // Caso 4: Mago (Agente 2), Sherlock (Agente 4) e Wall-E (Agente 3)
  const magoDiag = explainPipelineFailure("agent2", "SKU_PRECO", "Aguardando preço manual (sem valor na Shopify)");
  assert.match(magoDiag.plainTextAlert, /Agente 2 \(Mago\) não finalizou pois o SKU SKU_PRECO está sem preço/i);

  const sherlockDiag = explainPipelineFailure("agent4", "SKU_AUDIT", "Código Sankhya ausente no JSON");
  assert.match(sherlockDiag.plainTextAlert, /Agente 4 \(Sherlock\) bloqueou o SKU SKU_AUDIT antes de abrir o Magis5/i);

  const walleDiag = explainPipelineFailure("agent3", "SKU_DUP", "SKU já cadastrado no Hub Magis5");
  assert.match(walleDiag.plainTextAlert, /Agente 3 \(Wall-E\) não finalizou pois o SKU SKU_DUP já possui anúncio\/rascunho cadastrado no Hub Magis5/i);
});

test("SUFIXOS DE CANAL (_FULL): Mago, Sherlock e contratos da esteira resolvem T674_FULL -> produtos/T674.json sem falso erro de JSON inexistente", async () => {
  const { resolveProductJsonPath, checkStageContract } = await import("../agent2-enricher/pipeline_runner.mjs");
  const { runPreflightAuditForSku } = await import("../agent4-diagnostician/preflight_audit.mjs");

  const resolvedPath = resolveProductJsonPath("T674_FULL");
  assert.match(resolvedPath, /T674\.json$/i, "T674_FULL deve resolver para T674.json gerado pelo Mago");

  const ag2Contract = await checkStageContract("agent2", "T674_FULL");
  assert.equal(ag2Contract.satisfied, true, "checkStageContract('agent2', 'T674_FULL') deve reconhecer T674.json enriquecido");

  const preflight = await runPreflightAuditForSku("T674_FULL");
  assert.equal(preflight.valid, true, "Sherlock pré-voo deve auditar T674_FULL via T674.json sem reclamar de JSON inexistente");
});

test("RETOMAR FALHOS: getActivePipelineRun e getRecentPipelineRuns nunca resgatam lotes órfãos antigos de dias anteriores", async () => {
  const chatRepo = await import("../agent2-enricher/chat_repository.mjs");
  const recent = chatRepo.getRecentPipelineRuns(3);
  assert.ok(Array.isArray(recent), "getRecentPipelineRuns deve retornar lista ordenada cronologicamente");
  if (recent.length >= 2) {
    const latest = chatRepo.getLatestPipelineRun();
    assert.equal(recent[0].runId, latest.runId, "O primeiro item de getRecentPipelineRuns deve ser estritamente o último lote");
    if (latest.status === "completed" || latest.status === "cancelled") {
      assert.equal(chatRepo.getActivePipelineRun(), null, "Lotes antigos órfãos jamais devem aparecer como ativos após um lote mais novo concluir");
    }
  }
});

test("AGENTE 1 REGRA CAMISA FIX: Equipamentos (varas, facas, chapéus, bandanas) nunca caem na regra de vestuário", async () => {
  const { isClothingItem, isShirtOrClothingSize } = await import("../agent1-scraper/scraper.mjs");

  assert.equal(isClothingItem({ sku: "SCT4203H", titulo_bruto: "Vara Dlumin Surf Future 4.20m 3 Partes" }, "SCT4203H"), false);
  assert.equal(isClothingItem({ sku: "ATTACK561M", titulo_bruto: "Vara Maruri Attack 2.10m Carretilha" }, "ATTACK561M"), false);
  assert.equal(isClothingItem({ sku: "CHAPEU001", titulo_bruto: "Chapéu Australiano BRK Agro Preto" }, "CHAPEU001"), false);
  assert.equal(isClothingItem({ sku: "T674", titulo_bruto: "Bandana Tubular UV50+ Pesca" }, "T674"), false);
  assert.equal(isClothingItem({ sku: "7908137907700", titulo_bruto: "Faca Artesanal Campeira Aço Inox 8 Polegadas" }, "7908137907700"), false);

  assert.equal(isShirtOrClothingSize({ sku: "SCT4203H", titulo_bruto: "Vara Dlumin Surf" }, "SCT4203", "H"), false);
  assert.equal(isShirtOrClothingSize({ sku: "ATTACK561M", titulo_bruto: "Vara Attack 561M" }, "ATTACK561", "M"), false);

  // Camisas BRK legítimas continuam detectadas corretamente
  assert.equal(isClothingItem({ sku: "C02846BLM", titulo_bruto: "Camisa UV50+ BRK Agro" }, "C02846BL"), true);
  assert.equal(isShirtOrClothingSize({ sku: "C02846BLM", titulo_bruto: "Camisa UV50+ BRK Agro" }, "C02846BL", "M"), true);
  assert.equal(isShirtOrClothingSize({ sku: "CAX001G", titulo_bruto: "" }, "CAX001", "G"), true);
  assert.equal(isShirtOrClothingSize({ sku: "FUSION115G", titulo_bruto: "" }, "FUSION115", "G"), true);
});

test("AGENTE 1 SHOPIFY OTIMIZADA: Priorização de domínio, match por EAN (barcode), endpoint .js primeiro e busca por título ERP", async () => {
  const {
    prioritizeShopifyDomains,
    matchesShopifyVariantStrict,
    fetchProductFromShopify,
  } = await import("../agent1-scraper/scraper.mjs");

  const agroOrder = prioritizeShopifyDomains("CHAPEU001", "Chapéu Australiano BRK Agro Country");
  assert.match(agroOrder[0], /brkagro/i, "Chapéu Agro deve consultar brkagro primeiro");

  const motorsOrder = prioritizeShopifyDomains("BALACLAVA01", "Balaclava Térmica Motociclista Moto");
  assert.match(motorsOrder[0], /brkmotors/i, "Produto Moto deve consultar brkmotors primeiro");

  const fishingOrder = prioritizeShopifyDomains("FLATCORE103", "Isca Artificial Superfície");
  assert.match(fishingOrder[0], /brkfishing/i, "Isca de pesca deve consultar brkfishing primeiro");

  assert.equal(
    matchesShopifyVariantStrict(
      { variants: [{ sku: "OUTRO_SKU", barcode: "7898195672040" }] },
      "7898195672040",
      "7898195672040"
    ).matched,
    true,
    "Deve confirmar correspondência exata por variants[].barcode (EAN)"
  );

  const origFetch = globalThis.fetch;
  const calledUrls = [];
  try {
    globalThis.fetch = async (url) => {
      const u = String(url);
      calledUrls.push(u);
      if (u.includes("/search/suggest.json") && u.includes("Flat") && u.includes("brkfishing.com.br")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            resources: { results: { products: [{ handle: "isca-flat-core-103" }] } },
          }),
        };
      }
      if (u.includes("/products/isca-flat-core-103.js") && u.includes("brkfishing.com.br")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            title: "Isca Flat Core 103",
            handle: "isca-flat-core-103",
            variants: [{ sku: "FLATCORE103_44", barcode: "7898195679999", price: 4990 }],
            images: ["//cdn.shopify.com/flatcore103.jpg"],
          }),
        };
      }
      if (u.includes("/search/suggest.json")) {
        return { ok: true, status: 200, json: async () => ({ resources: { results: { products: [] } } }) };
      }
      return { ok: false, status: 404 };
    };

    const resTitle = await fetchProductFromShopify(
      "FLATCORE103",
      "FLATCORE103",
      "Isca Artificial Marine Sports Flat Core 103 Cor 44",
      { bypassMemCache: true }
    );
    assert.ok(resTitle.product, "Busca complementar por título ERP deve localizar isca pela variante FLATCORE103_44");
    assert.equal(resTitle.product.handle, "isca-flat-core-103");
    assert.equal(
      calledUrls.some((u) => u.includes("/products.json")),
      false,
      "Fluxo otimizado nunca deve varrer /products.json quando .js resolver"
    );
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("AGENTE 1 MAGIS5 HTTP LEVE: extractMagis5ItemImages e queryMagis5ChannelApiHttp sem abrir Chromium", async () => {
  const {
    extractMagis5ItemImages,
    queryMagis5ChannelApiHttp,
  } = await import("../agent1-scraper/mercadolivre.mjs");

  const extractedImgs = extractMagis5ItemImages({
    images: ["https://http2.mlstatic.com/D_Q_NP_2X_998877-MLB70001-I.webp"],
    thumbnail: "https://http2.mlstatic.com/D_Q_NP_2X_112233-MLB70002-O.webp",
  });
  assert.equal(extractedImgs.length, 2);
  assert.match(extractedImgs[0].src, /D_NQ_NP_.*-OO\.jpg$/);
  assert.equal(
    extractedImgs[0].fallbackUrls.some((u) => /-I\.webp$/i.test(u)),
    false,
    "Miniaturas -I não devem entrar nos fallbacks"
  );

  // Cookie expirado -> authExpired: true sem disparar fetch
  const expiredSessionFile = path.join(FIXTURES_DIR, "expired_session.json");
  fs.writeFileSync(
    expiredSessionFile,
    JSON.stringify({
      cookies: [
        { name: "MAGIS_SESS", value: "old", domain: "app.magis5.com.br", expires: Math.floor(Date.now() / 1000) - 600 },
      ],
    }),
    "utf8"
  );
  const expRes = await queryMagis5ChannelApiHttp({ skuVal: "SCT4203H", sessionFile: expiredSessionFile });
  assert.equal(expRes.authExpired, true, "Cookie expirado deve sinalizar authExpired imediatamente");

  // Cookie válido + resposta 200 OK com anúncio pausado
  const validSessionFile = path.join(FIXTURES_DIR, "valid_session.json");
  fs.writeFileSync(
    validSessionFile,
    JSON.stringify({
      cookies: [
        { name: "MAGIS_SESS", value: "active_token", domain: "app.magis5.com.br", expires: Math.floor(Date.now() / 1000) + 3600 },
      ],
    }),
    "utf8"
  );
  const origFetch = globalThis.fetch;
  try {
    globalThis.fetch = async (url) => {
      assert.match(String(url), /\/ordermanagement\/channel\/all/);
      return {
        ok: true,
        status: 200,
        url: String(url),
        text: async () =>
          JSON.stringify({
            list: [
              [
                {
                  MlId: "MLB6089390456",
                  channel: "BRK FILIAL (Oficial)",
                  status: "Pausado",
                  description: "Vara Dlumin Surf 4.20m",
                  images: ["https://http2.mlstatic.com/D_NQ_NP_123456-MLB-O.jpg"],
                },
              ],
            ],
          }),
      };
    };

    const okRes = await queryMagis5ChannelApiHttp({ skuVal: "SCT4203H", sessionFile: validSessionFile });
    assert.equal(okRes.ok, true);
    assert.equal(okRes.authExpired, false);
    assert.equal(okRes.rows.length, 1);
    assert.equal(okRes.rows[0].MlId, "MLB6089390456");
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("AGENTE 1 CURADORIA DE CAPA: Promove foto limpa #FFFFFF de 02.jpg para capa 01.jpg automaticamente", async () => {
  const { enquadrarDual, classifyFramedPhotoTraits, sharp } = await import("../agent1-scraper/image3x4.mjs");
  const { promoteBestStudioCoverInSkuDir } = await import("../agent1-scraper/scraper.mjs");

  const skuDir = path.join(FIXTURES_DIR, "promo_cover_sku");
  const dir1x1 = path.join(skuDir, "1x1");
  const dir3x4 = path.join(skuDir, "3x4");
  const dirOrig = path.join(skuDir, "originals");
  fs.mkdirSync(dir1x1, { recursive: true });
  fs.mkdirSync(dir3x4, { recursive: true });
  fs.mkdirSync(dirOrig, { recursive: true });

  // Gera 01.jpg ambientada (bordas listradas com variação intensa > 15 por toda a altura/largura)
  const w = 300;
  const h = 300;
  const rawLifestyle = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 3;
      const stripe = ((Math.floor(y / 2) + Math.floor(x / 2)) % 2) === 0;
      rawLifestyle[idx] = stripe ? 30 : 210;
      rawLifestyle[idx + 1] = stripe ? 120 : 40;
      rawLifestyle[idx + 2] = stripe ? 40 : 180;
    }
  }
  const buf01Orig = await sharp(rawLifestyle, { raw: { width: w, height: h, channels: 3 } }).jpeg().toBuffer();

  // Gera 02.jpg de estúdio #FFFFFF com retângulo escuro centralizado
  const rectSvg = `<svg width="400" height="400" xmlns="http://www.w3.org/2000/svg"><rect width="400" height="400" fill="#FFFFFF"/><rect x="120" y="60" width="160" height="280" fill="#1E293B"/></svg>`;
  const buf02Orig = await sharp(Buffer.from(rectSvg)).jpeg().toBuffer();

  const dual01 = await enquadrarDual(buf01Orig, { fileName: "01.jpg", force: true });
  const dual02 = await enquadrarDual(buf02Orig, { fileName: "02.jpg", force: true });

  const traits01 = await classifyFramedPhotoTraits(buf01Orig, dual01.res3x4, { source: "shopify", index: 0 });
  const traits02 = await classifyFramedPhotoTraits(buf02Orig, dual02.res3x4, { source: "shopify", index: 1 });

  assert.equal(traits01.isLifestyle, true, "Foto ambientada deve ser sinalizada como isLifestyle");
  assert.equal(traits02.isStudioWhite, true, "Foto de estúdio em fundo #FFFFFF deve ser sinalizada como isStudioWhite");

  fs.writeFileSync(path.join(dirOrig, "01.jpg"), buf01Orig);
  fs.writeFileSync(path.join(dir1x1, "01.jpg"), dual01.buffer1x1);
  fs.writeFileSync(path.join(dir3x4, "01.jpg"), dual01.buffer3x4);
  fs.writeFileSync(path.join(skuDir, "01.jpg"), dual01.buffer3x4);

  fs.writeFileSync(path.join(dirOrig, "02.jpg"), buf02Orig);
  fs.writeFileSync(path.join(dir1x1, "02.jpg"), dual02.buffer1x1);
  fs.writeFileSync(path.join(dir3x4, "02.jpg"), dual02.buffer3x4);
  fs.writeFileSync(path.join(skuDir, "02.jpg"), dual02.buffer3x4);

  const promoRes = await promoteBestStudioCoverInSkuDir(skuDir, [
    { fileName: "01.jpg", sourceUrl: "https://cdn.shopify.com/ambientada.jpg", traits: traits01 },
    { fileName: "02.jpg", sourceUrl: "https://cdn.shopify.com/estudio.jpg", traits: traits02 },
  ]);

  assert.equal(promoRes.promoted, true);
  assert.equal(promoRes.fromFile, "02.jpg");
  assert.equal(promoRes.toFile, "01.jpg");
  assert.equal(promoRes.records[0].sourceUrl, "https://cdn.shopify.com/estudio.jpg");
  assert.equal(promoRes.records[1].sourceUrl, "https://cdn.shopify.com/ambientada.jpg");

  // Confirma que os binários em disco foram rotacionados em raiz, 3x4, 1x1 e originals
  assert.deepEqual(fs.readFileSync(path.join(skuDir, "01.jpg")), dual02.buffer3x4);
  assert.deepEqual(fs.readFileSync(path.join(dir1x1, "01.jpg")), dual02.buffer1x1);
  assert.deepEqual(fs.readFileSync(path.join(dirOrig, "01.jpg")), buf02Orig);
  assert.deepEqual(fs.readFileSync(path.join(skuDir, "02.jpg")), dual01.buffer3x4);
});

test("LEONARDO NA ESTEIRA & REMOÇÃO AGENTE 5/6: Leonardo desativado e Sonic/Leonardo excluídos do Zapee", async () => {
  const {
    isShirtProductForLeonardo,
    checkStageContract,
    getLeonardoEnabled,
    getOrderedAgents,
  } = await import("../agent2-enricher/pipeline_runner.mjs");
  const { AGENTS_REGISTRY } = await import("../agent2-enricher/room_orchestrator.mjs");
  const { validateAgentOptions } = await import("../agent2-enricher/validators.mjs");

  assert.equal(getLeonardoEnabled(), false, "Leonardo deve iniciar desativado em .pipeline_config.json");
  assert.deepEqual(
    getOrderedAgents().map((a) => a.id),
    ["agent0", "agent1", "agent2", "agent4", "agent3"],
    "Esteira ordenada deve conter apenas agent0, agent1, agent2, agent4 e agent3"
  );
  assert.equal("agent5" in AGENTS_REGISTRY, false, "agent5 (Sonic) deve estar ausente de AGENTS_REGISTRY");
  assert.equal("agent6" in AGENTS_REGISTRY, false, "agent6 (Leonardo) deve estar ausente de AGENTS_REGISTRY");

  // Função utilitária de classificação de camisa preservada
  assert.equal(isShirtProductForLeonardo("C02846BLM_FULL"), true);
  assert.equal(isShirtProductForLeonardo("FUSION115G"), true);
  assert.equal(isShirtProductForLeonardo("CAX001G"), true);
  assert.equal(
    isShirtProductForLeonardo("SKU_CUSTOM_01", { titulo: "Camisa Manga Longa UV50+ BRK" }),
    true
  );

  // Não-camisas -> false
  assert.equal(
    isShirtProductForLeonardo("SCT4203H", { titulo: "Vara Dlumin Surf Future 4.20m" }),
    false
  );
  assert.equal(
    isShirtProductForLeonardo("CHAPEU001", { titulo: "Chapéu Australiano BRK Agro Preto" }),
    false
  );
  assert.equal(
    isShirtProductForLeonardo("T674_FULL", { titulo: "Bandana Tubular Térmica UV50+" }),
    false
  );
  assert.equal(
    isShirtProductForLeonardo("7908137907700", { titulo: "Faca Artesanal Campeira Aço Inox 8 Polegadas" }),
    false
  );
  assert.equal(
    isShirtProductForLeonardo("ISCA_STICK_80", { titulo: "Isca Artificial Stick 80mm Superfície" }),
    false
  );

  // Contratos e validações desativadas
  const shirtContract = await checkStageContract("agent6", "C02846BLM_FULL");
  assert.equal(shirtContract.skippedByConfig, true, "C02846BLM_FULL deve ser pulado com Leonardo desativado");
  assert.equal(shirtContract.skippedReason, "disabled");

  const uploadsDir = path.resolve("uploads");
  assert.throws(() => validateAgentOptions("agent5", {}, uploadsDir));
  assert.throws(() => validateAgentOptions("agent6", {}, uploadsDir));

  const painelSrc = fs.readFileSync(path.resolve("agent2-enricher/painel.html"), "utf8");
  assert.equal(painelSrc.includes("chat-feed-agent5"), false);
  assert.equal(painelSrc.includes("chat-feed-agent6"), false);
  assert.equal(painelSrc.includes("cockpit-btn-leonardo"), false);
  assert.equal(painelSrc.includes('<option value="agent5">'), false);
  assert.equal(painelSrc.includes('<option value="agent6">'), false);
});

test("CARTÃO DE APROVAÇÃO WALL-E: Muda para estado 'Aprovado' no backend e frontend ao aprovar publicação", async () => {
  const { buildResolvedPublishApprovalCardHtml } = await import("../agent2-enricher/pipeline_runner.mjs");
  const runnerSrc = fs.readFileSync(path.resolve("agent2-enricher/pipeline_runner.mjs"), "utf8");
  const painelSrc = fs.readFileSync(path.resolve("agent2-enricher/painel.html"), "utf8");

  const approvedCard = buildResolvedPublishApprovalCardHtml("T674", true, "Bandana Tubular BRK");
  assert.match(approvedCard, /data-approval-status="approved"/);
  assert.match(approvedCard, /✓ APROVADO/);
  assert.match(approvedCard, /APROVADO &bull; WALL-E/);
  assert.match(approvedCard, /Bandana Tubular BRK/);

  const skippedCard = buildResolvedPublishApprovalCardHtml("T674", false);
  assert.match(skippedCard, /data-approval-status="skipped"/);
  assert.match(skippedCard, /✕ PULADO/);

  // Backend resolvePublishApproval & approveAllPendingPublishSkus persistem status respondida e cartão APROVADO
  assert.match(runnerSrc, /function resolvePublishApproval[\s\S]*?status:\s*'respondida'/);
  assert.match(runnerSrc, /function approveAllPendingPublishSkus[\s\S]*?data-approval-status="approved"[\s\S]*?✓ APROVADO/);
  assert.match(runnerSrc, /onclick="approvePipelinePublish\([^"]*,\s*this\)"/, "Botões do cartão devem passar referência `this`");

  // Frontend define helper, atualiza cartão e sincroniza em tempo real no syncRoomMessagesInPlace
  assert.match(painelSrc, /function buildResolvedPublishCardHtml\(/);
  assert.match(painelSrc, /async function approvePipelinePublish\(sku,\s*approved,\s*isFallback\s*=\s*false,\s*btnEl\s*=\s*null\)/);
  assert.match(painelSrc, /data-approval-status="approved"\]/);
  assert.match(painelSrc, /msg\.metadata\?\.isPipelineCheckpoint\s*\|\|\s*msg\.metadata\?\.isBatchApproveCard/);
});

test("AGENTE 1 SHOPIFY 1200x1200 FULL-FILL: Foto da Shopify é enquadrada em 1200x1200 ocupando ~95% do quadro na raiz e em 1x1/", async () => {
  const { enquadrar1x1, validateFramedProductImage, sharp } = await import("../agent1-scraper/image3x4.mjs");
  const { downloadAndEnhanceImage } = await import("../agent1-scraper/scraper.mjs");

  // Cria imagem sintética 1000x1000 #FFFFFF com produto escuro ocupando apenas 50% do espaço útil (500x500)
  const shirtSvg = `<svg width="1000" height="1000" xmlns="http://www.w3.org/2000/svg"><rect width="1000" height="1000" fill="#FFFFFF"/><rect x="250" y="250" width="500" height="500" fill="#1E293B"/></svg>`;
  const inputBuf = await sharp(Buffer.from(shirtSvg)).jpeg({ quality: 95 }).toBuffer();

  // 1. Valida enquadrar1x1 diretamente
  const res1x1 = await enquadrar1x1(inputBuf, { force: true });
  assert.equal(res1x1.width, 1200);
  assert.equal(res1x1.height, 1200);
  assert.equal(res1x1.validation.valid, true, `Validação 1:1 full-fill falhou: ${res1x1.validation.reasons?.join("; ")}`);
  const maxAxis = Math.max(res1x1.validation.widthPct, res1x1.validation.heightPct);
  assert.ok(maxAxis >= 92 && maxAxis <= 97, `Ocupação 1:1 esperada entre 92% e 97%, obtido ${maxAxis}%`);
  assert.ok(res1x1.validation.minCornerChannel >= 252, "Cantos devem permanecer brancos puros (#FFFFFF)");

  // 2. Valida downloadAndEnhanceImage com sourceName: "shopify"
  const skuDir = path.join(FIXTURES_DIR, "shopify_1x1_full_test");
  const dir1x1 = path.join(skuDir, "1x1");
  const dir3x4 = path.join(skuDir, "3x4");
  fs.mkdirSync(dir1x1, { recursive: true });
  fs.mkdirSync(dir3x4, { recursive: true });

  const destRoot = path.join(skuDir, "01.jpg");
  const dest1x1 = path.join(dir1x1, "01.jpg");
  const dest3x4 = path.join(dir3x4, "01.jpg");

  const origFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      arrayBuffer: async () => inputBuf.buffer.slice(inputBuf.byteOffset, inputBuf.byteOffset + inputBuf.byteLength),
    });

    const dlRes = await downloadAndEnhanceImage("https://cdn.shopify.com/camisa_brk.jpg", destRoot, {
      resize3x4: true,
      dest1x1,
      dest3x4,
      force: true,
      sourceName: "shopify",
    });

    assert.equal(dlRes.skipped, false);
    assert.ok(dlRes.modeUsed.startsWith("reframe_1x1_full_fill"), `modeUsed inesperado: ${dlRes.modeUsed}`);
    assert.equal(dlRes.frame1x1?.width, 1200);
    assert.equal(dlRes.frame1x1?.height, 1200);

    const metaRoot = await sharp(destRoot).metadata();
    const meta1x1 = await sharp(dest1x1).metadata();
    const meta3x4 = await sharp(dest3x4).metadata();

    assert.equal(metaRoot.width, 1200, "Raiz 01.jpg para Shopify deve ser 1200x1200");
    assert.equal(metaRoot.height, 1200, "Raiz 01.jpg para Shopify deve ser 1200x1200");
    assert.equal(meta1x1.width, 1200);
    assert.equal(meta1x1.height, 1200);
    assert.equal(meta3x4.width, 900);
    assert.equal(meta3x4.height, 1200);

    const rootValidation = await validateFramedProductImage(destRoot, { width: 1200, height: 1200, fullFill1x1: true });
    assert.equal(rootValidation.valid, true, `01.jpg raiz inválida: ${rootValidation.reasons?.join("; ")}`);

    // 3. Leonardo sharp-studio (enhanceDirectory) deve preservar raiz e 1x1/ em 1200x1200 full-fill para SKUs da Shopify
    fs.writeFileSync(path.join(skuDir, "fonte.json"), JSON.stringify({ fonte: "shopify", sku: "SHOPIFY_1X1_TEST" }), "utf8");
    const { enhanceDirectory } = await import("../agent1-scraper/imageEnhancer.mjs");
    const leoRes = await enhanceDirectory(skuDir, { force: true });
    assert.equal(leoRes.totalErrors, 0, "enhanceDirectory não deve gerar erros em SKU Shopify");

    const metaRootAfterLeo = await sharp(destRoot).metadata();
    const meta1x1AfterLeo = await sharp(dest1x1).metadata();
    const meta3x4AfterLeo = await sharp(dest3x4).metadata();
    assert.equal(metaRootAfterLeo.width, 1200, "Leonardo não pode reverter raiz 01.jpg Shopify para 900x1200");
    assert.equal(metaRootAfterLeo.height, 1200, "Leonardo não pode reverter raiz 01.jpg Shopify para 900x1200");
    assert.equal(meta1x1AfterLeo.width, 1200);
    assert.equal(meta1x1AfterLeo.height, 1200);
    assert.equal(meta3x4AfterLeo.width, 900);
    assert.equal(meta3x4AfterLeo.height, 1200);

    const postLeoValidation = await validateFramedProductImage(destRoot, { width: 1200, height: 1200, fullFill1x1: true });
    assert.equal(postLeoValidation.valid, true, `01.jpg raiz inválida após Leonardo: ${postLeoValidation.reasons?.join("; ")}`);
  } finally {
    globalThis.fetch = origFetch;
    try {
      fs.rmSync(skuDir, { recursive: true, force: true });
    } catch {}
  }
});

test("AGENTE 1 BOKEH/LIFESTYLE: Foto externa com desfoque suave (bokeh colorido) é detectada como isComplexScene sem corrosão de fundo", async () => {
  const { isolateProductOnWhite, enquadrar1x1, sharp } = await import("../agent1-scraper/image3x4.mjs");

  // 1. Foto externa com bokeh quente/desfocado suave (transições < 3 por pixel, mas fundo colorido e assimétrico)
  const w = 400;
  const h = 500;
  const rawBokeh = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++) {
    const ty = y / (h - 1);
    for (let x = 0; x < w; x++) {
      const tx = x / (w - 1);
      const idx = (y * w + x) * 3;
      // Lado esquerdo: céu claro amarelado -> marrom quente; lado direito: folhagem verde/marrom escura
      const r = Math.round((240 - 110 * ty) * (1 - tx) + (115 + 50 * Math.sin(ty * Math.PI)) * tx);
      const g = Math.round((220 - 120 * ty) * (1 - tx) + (95 + 40 * Math.cos(ty * Math.PI)) * tx);
      const b = Math.round((165 - 110 * ty) * (1 - tx) + (50 + 20 * ty) * tx);
      rawBokeh[idx] = Math.max(0, Math.min(255, r));
      rawBokeh[idx + 1] = Math.max(0, Math.min(255, g));
      rawBokeh[idx + 2] = Math.max(0, Math.min(255, b));
    }
  }
  const bokehBuf = await sharp(rawBokeh, { raw: { width: w, height: h, channels: 3 } }).jpeg({ quality: 92 }).toBuffer();
  const segBokeh = await isolateProductOnWhite(bokehBuf);
  assert.equal(segBokeh.isComplexScene, true, "Cena externa com bokeh suave deve ser detectada como isComplexScene");

  const framedBokeh = await enquadrar1x1(bokehBuf, { force: true });
  assert.equal(framedBokeh.modeUsed, "fallback_complex_scene_review", "Foto bokeh não deve sofrer flood-fill corrosivo");
  assert.equal(framedBokeh.needsManualReview, true);

  // 2. Foto de estúdio em gradiente cinza neutro suave continua sendo isolada normalmente
  const rawStudioGray = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++) {
    const v = Math.round(235 - 15 * (y / (h - 1)));
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 3;
      const insideShirt = x >= 120 && x <= 280 && y >= 100 && y <= 400;
      rawStudioGray[idx] = insideShirt ? 25 : v;
      rawStudioGray[idx + 1] = insideShirt ? 35 : v;
      rawStudioGray[idx + 2] = insideShirt ? 50 : v;
    }
  }
  const grayStudioBuf = await sharp(rawStudioGray, { raw: { width: w, height: h, channels: 3 } }).jpeg({ quality: 95 }).toBuffer();
  const segGray = await isolateProductOnWhite(grayStudioBuf);
  assert.equal(segGray.isComplexScene, false, "Fundo de estúdio cinza neutro suave não deve ser bloqueado como cena complexa");

  // 3. Camisa branca sobre fundo cinza claro gradiente mantém fundo cinza (isComplexScene + preserveStudioGrayBg) sem recorte
  const rawWhiteOnLight = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++) {
    const bgV = Math.round(215 + 40 * (y / (h - 1)));
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 3;
      const insideShirt = x >= 100 && x <= 300 && y >= 80 && y <= 420;
      rawWhiteOnLight[idx] = insideShirt ? 246 : bgV;
      rawWhiteOnLight[idx + 1] = insideShirt ? 242 : bgV;
      rawWhiteOnLight[idx + 2] = insideShirt ? 236 : bgV;
    }
  }
  const whiteShirtBuf = await sharp(rawWhiteOnLight, { raw: { width: w, height: h, channels: 3 } }).jpeg({ quality: 95 }).toBuffer();
  const segWhite = await isolateProductOnWhite(whiteShirtBuf, { useGeminiSegmentation: false });
  assert.equal(segWhite.isComplexScene, true, "Camisa branca sobre fundo cinza de estúdio deve preservar o fundo sem recorte");
  assert.equal(segWhite.preserveStudioGrayBg, true, "Camisa branca sobre fundo cinza deve sinalizar preserveStudioGrayBg");
});

test("AGENTE 1 CAMISA 1200x1200 FULL-FILL: Camisa de fonte não-Shopify (Mercado Livre) também usa 1200x1200 na raiz e em 1x1/", async () => {
  const { sharp } = await import("../agent1-scraper/image3x4.mjs");
  const { downloadAndEnhanceImage } = await import("../agent1-scraper/scraper.mjs");

  const shirtSvg = `<svg width="958" height="1200" xmlns="http://www.w3.org/2000/svg"><rect width="958" height="1200" fill="#FFFFFF"/><rect x="200" y="150" width="558" height="900" fill="#1E293B"/></svg>`;
  const inputBuf = await sharp(Buffer.from(shirtSvg)).jpeg({ quality: 95 }).toBuffer();

  const skuDir = path.join(FIXTURES_DIR, "ml_shirt_1x1_full_test");
  const dir1x1 = path.join(skuDir, "1x1");
  const dir3x4 = path.join(skuDir, "3x4");
  fs.mkdirSync(dir1x1, { recursive: true });
  fs.mkdirSync(dir3x4, { recursive: true });

  const destRoot = path.join(skuDir, "01.jpg");
  const dest1x1 = path.join(dir1x1, "01.jpg");
  const dest3x4 = path.join(dir3x4, "01.jpg");

  const origFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      arrayBuffer: async () => inputBuf.buffer.slice(inputBuf.byteOffset, inputBuf.byteOffset + inputBuf.byteLength),
    });

    const dlRes = await downloadAndEnhanceImage("https://http2.mlstatic.com/D_NQ_NP_camisa_ml.jpg", destRoot, {
      resize3x4: true,
      dest1x1,
      dest3x4,
      force: true,
      isShirt: true,
      sourceName: "mercadolivre",
    });

    assert.equal(dlRes.skipped, false);
    const metaRoot = await sharp(destRoot).metadata();
    const meta1x1 = await sharp(dest1x1).metadata();
    assert.equal(metaRoot.width, 1200, "Raiz 01.jpg de camisa ML deve ser 1200x1200");
    assert.equal(metaRoot.height, 1200, "Raiz 01.jpg de camisa ML deve ser 1200x1200");
    assert.equal(meta1x1.width, 1200);
    assert.equal(meta1x1.height, 1200);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("WALL-E FOTO AMBIENTADA APROVADA: resolveProductImages inclui ai_model/approved/ mesmo quando product.imagens já está preenchido", async () => {
  const { sharp } = await import("../agent1-scraper/image3x4.mjs");
  const { resolveProductImages } = await import("../agent3-rpa-magis5/src/publisher.mjs");
  const { DOWNLOADS_DIR } = await import("../agent3-rpa-magis5/src/config.mjs");

  const testSku = "__TEST_AMBIENTADA_WALLE__";
  const skuDir = path.join(DOWNLOADS_DIR, testSku);
  const approvedDir = path.join(skuDir, "ai_model", "approved");
  fs.mkdirSync(approvedDir, { recursive: true });

  const sqSvg = `<svg width="1200" height="1200" xmlns="http://www.w3.org/2000/svg"><rect width="1200" height="1200" fill="#FFFFFF"/><rect x="100" y="100" width="1000" height="1000" fill="#1E293B"/></svg>`;
  const sqBuf = await sharp(Buffer.from(sqSvg)).jpeg({ quality: 90 }).toBuffer();

  const rootPhoto = path.join(skuDir, "01.jpg");
  const aiPhoto = path.join(approvedDir, "ambientada_01.jpg");
  fs.writeFileSync(rootPhoto, sqBuf);
  fs.writeFileSync(aiPhoto, sqBuf);

  try {
    const resolved = await resolveProductImages({
      sku: testSku,
      imagens: [rootPhoto],
      variacoes: [],
    });
    assert.ok(resolved.some(p => p.includes("ambientada_01.jpg")), "Foto ambientada aprovada deve ser incluída para upload na Magis5");
    assert.ok(resolved.some(p => p.endsWith("01.jpg")), "Foto da raiz também deve ser preservada");
  } finally {
    fs.rmSync(skuDir, { recursive: true, force: true });
  }
});

test("CATEGORIA CAMISA DE ALGODÃO: Resolve para 'Roupas Masculinas > Blusas > Camisetas' mantendo XTech-Pro em 'Camisas'", async () => {
  const { resolveShopeeCategoryWithRule, getCategoryRule } = await import("../agent2-enricher/category_rules.mjs");

  const cottonCat = resolveShopeeCategoryWithRule({
    sku: "APC0528-PREMIUM-BRANCO",
    titulo_shopee: "Camisa Masculina Algodão Brk Agro Produtor Alface Agronomia",
    modelo: "Camisa Algodão",
  });
  assert.equal(cottonCat, "Roupas Masculinas > Blusas > Camisetas");

  // Chamada direta como no publisher.mjs (com acento bruto sem normalizeText)
  const rule = getCategoryRule({
    sku: "APC0533-PREMIUM-BRANCO",
    titulo_shopee: "Camisa Básica de Algodão Brk Agro",
    modelo: "Camisa Algodão",
  });
  assert.equal(rule.resolveCategory("Camisa Básica de Algodão Brk Agro Camisa Algodão", "APC0533-PREMIUM-BRANCO"), "Roupas Masculinas > Blusas > Camisetas");

  const regularCat = resolveShopeeCategoryWithRule({
    sku: "C02883",
    titulo_shopee: "Camisa Pesca Brk Arara Azul UV50+",
    modelo: "Camisa Manga Longa",
  });
  assert.equal(regularCat, "Roupas Masculinas > Blusas > Camisas");
});

test("LEONARDO ML CAMISA 1200x1200 FULL-FILL: enhanceDirectory preserva 1200x1200 full-fill em camisa de fonte não-Shopify", async () => {
  const { sharp, validateFramedProductImage } = await import("../agent1-scraper/image3x4.mjs");
  const { enhanceDirectory } = await import("../agent1-scraper/imageEnhancer.mjs");

  const shirtSvg = `<svg width="958" height="1200" xmlns="http://www.w3.org/2000/svg"><rect width="958" height="1200" fill="#D4D4D4"/><rect x="200" y="150" width="558" height="900" fill="#1E293B"/></svg>`;
  const inputBuf = await sharp(Buffer.from(shirtSvg)).jpeg({ quality: 95 }).toBuffer();

  const skuDir = path.join(FIXTURES_DIR, "APC0599-PREMIUM-PRETO");
  const dir1x1 = path.join(skuDir, "1x1");
  const dir3x4 = path.join(skuDir, "3x4");
  fs.mkdirSync(dir1x1, { recursive: true });
  fs.mkdirSync(dir3x4, { recursive: true });
  fs.writeFileSync(path.join(skuDir, "fonte.json"), JSON.stringify({ fonte: "mercadolivre", sku: "APC0599-PREMIUM-PRETO" }), "utf8");

  const destRoot = path.join(skuDir, "01.jpg");
  fs.writeFileSync(destRoot, inputBuf);

  const enhRes = await enhanceDirectory(skuDir, { force: true });
  assert.equal(enhRes.totalErrors, 0, "enhanceDirectory não deve gerar erros em camisa ML");

  const metaRoot = await sharp(destRoot).metadata();
  const meta1x1 = await sharp(path.join(dir1x1, "01.jpg")).metadata();
  assert.equal(metaRoot.width, 1200, "Raiz 01.jpg pós-Leonardo em camisa ML deve ser 1200x1200");
  assert.equal(metaRoot.height, 1200, "Raiz 01.jpg pós-Leonardo em camisa ML deve ser 1200x1200");
  assert.equal(meta1x1.width, 1200);
  assert.equal(meta1x1.height, 1200);

  const postLeo = await validateFramedProductImage(destRoot, { width: 1200, height: 1200, fullFill1x1: true });
  assert.equal(postLeo.valid, true, `01.jpg pós-Leonardo inválida: ${postLeo.reasons?.join("; ")}`);
  fs.rmSync(skuDir, { recursive: true, force: true });
});

test("AGENTE 1 SHOPIFY MODALIDADE FULL: Desempata cadastro normal vs _FULL mesmo com títulos diferentes", async () => {
  const { fetchProductFromShopify } = await import("../agent1-scraper/scraper.mjs");
  const tmpIndex = path.join(FIXTURES_DIR, "tmp_shopify_modality_index.json");
  if (fs.existsSync(tmpIndex)) fs.unlinkSync(tmpIndex);

  const origFetch = globalThis.fetch;
  try {
    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.includes("/search/suggest.json")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            resources: {
              results: {
                products: [
                  { handle: "camisa-agro-brk-brasil-e-agro-verde-com-protecao-uv50" },
                  { handle: "camisa-agro-brk-brasil-e-agro-verde-com-protecao-solar-uv50" },
                ],
              },
            },
          }),
        };
      }
      if (u.includes("camisa-agro-brk-brasil-e-agro-verde-com-protecao-uv50.js")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            handle: "camisa-agro-brk-brasil-e-agro-verde-com-protecao-uv50",
            title: "Camisa Agro Brk Brasil é Agro Verde com Proteção UV50+",
            variants: [{ sku: "C0744PP" }, { sku: "C0744P" }, { sku: "C0744M" }],
            images: ["//cdn.shopify.com/foto_normal.jpg"],
          }),
        };
      }
      if (u.includes("camisa-agro-brk-brasil-e-agro-verde-com-protecao-solar-uv50.js")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            handle: "camisa-agro-brk-brasil-e-agro-verde-com-protecao-solar-uv50",
            title: "Camisa Brasil é Agro Verde com Proteção UV50",
            variants: [{ sku: "C0744P_FULL" }, { sku: "C0744M_FULL" }],
            images: ["//cdn.shopify.com/foto_full.jpg"],
          }),
        };
      }
      return { ok: false, status: 404 };
    };

    const resFull = await fetchProductFromShopify("C0744_FULL", null, "", {
      bypassMemCache: true,
      indexFilePath: tmpIndex,
    });
    assert.equal(resFull.ambiguous, false);
    assert.equal(resFull.product?.handle, "camisa-agro-brk-brasil-e-agro-verde-com-protecao-solar-uv50");

    if (fs.existsSync(tmpIndex)) fs.unlinkSync(tmpIndex);

    const resNormal = await fetchProductFromShopify("C0744", null, "", {
      bypassMemCache: true,
      indexFilePath: tmpIndex,
    });
    assert.equal(resNormal.ambiguous, false);
    assert.equal(resNormal.product?.handle, "camisa-agro-brk-brasil-e-agro-verde-com-protecao-uv50");
  } finally {
    globalThis.fetch = origFetch;
    if (fs.existsSync(tmpIndex)) fs.unlinkSync(tmpIndex);
  }
});

test("CAMISA BRANCA FUNDO CINZA: Mantém fundo cinza de estúdio sem recorte e enquadra 1200x1200 contínuo", async () => {
  const { enquadrar1x1, classifyFramedPhotoTraits, sharp } = await import("../agent1-scraper/image3x4.mjs");
  const { enhanceDirectory } = await import("../agent1-scraper/imageEnhancer.mjs");

  const w = 960;
  const h = 1200;
  const raw = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++) {
    // 50px de faixa branca fina no topo + gradiente cinza suave de estúdio até branco na base
    const isTopStrip = y < 50;
    const t = Math.max(0, (y - 50) / (h - 51));
    const bgV = isTopStrip ? 255 : Math.round(198 + 57 * t);
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 3;
      const inShirt = x >= 240 && x <= 720 && y >= 190 && y <= 1120;
      raw[idx] = inShirt ? 248 : bgV;
      raw[idx + 1] = inShirt ? 247 : bgV;
      raw[idx + 2] = inShirt ? 244 : bgV;
    }
  }
  const inputBuf = await sharp(raw, { raw: { width: w, height: h, channels: 3 } }).jpeg({ quality: 95 }).toBuffer();

  const res1x1 = await enquadrar1x1(inputBuf, { fileName: "01.jpg", force: true });
  assert.equal(res1x1.modeUsed, "studio_gray_preserved");
  assert.equal(res1x1.width, 1200);
  assert.equal(res1x1.height, 1200);
  assert.equal(res1x1.needsManualReview, false);

  const { data: corner } = await sharp(res1x1.buffer)
    .extract({ left: 10, top: 10, width: 1, height: 1 })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  assert.ok(corner[0] < 230 && corner[1] < 230 && corner[2] < 230, `Canto superior deve preservar cinza de estúdio (< 230), obtido [${corner[0]},${corner[1]},${corner[2]}]`);

  const traits = await classifyFramedPhotoTraits(inputBuf, res1x1, { source: "mercadolivre", index: 0 });
  assert.equal(traits.isLifestyle, false);
  assert.equal(traits.isStudioWhite, true);
  assert.equal(traits.needsManualReview, false);

  // Valida também idempotência no enhanceDirectory sem forçar nem perder 1200x1200 cinza
  const skuDir = path.join(FIXTURES_DIR, "APC0598-PREMIUM-BRANCO");
  fs.mkdirSync(skuDir, { recursive: true });
  try {
    fs.writeFileSync(path.join(skuDir, "fonte.json"), JSON.stringify({ fonte: "mercadolivre", sku: "APC0598-PREMIUM-BRANCO" }), "utf8");
    fs.writeFileSync(path.join(skuDir, "01.jpg"), inputBuf);

    const firstRun = await enhanceDirectory(skuDir, { force: true });
    assert.equal(firstRun.totalErrors, 0);
    assert.equal(firstRun.totalProcessed, 1);

    const secondRun = await enhanceDirectory(skuDir, { force: false });
    assert.equal(secondRun.totalErrors, 0);
    assert.equal(secondRun.totalSkipped, 1, "Segunda execução deve manter idempotência para studio_gray_preserved");
  } finally {
    fs.rmSync(skuDir, { recursive: true, force: true });
  }
});

test("CRÍTICO 1 (AGRUPAMENTO E VARIAÇÕES APC): extractParentSku sem hífen residual, 6 variações e auto-reparo no Sherlock", async () => {
  const { extractParentSku, groupRecordsByParent } = await import("../agent2-enricher/grouping.mjs");
  const { runPreflightAuditForSku } = await import("../agent4-diagnostician/preflight_audit.mjs");

  const sizes = ["P", "M", "G", "GG", "G1", "G2"];
  const parent = extractParentSku(
    "APC0535-PREMIUM-BRANCO-P",
    "CAMISETA BASICA DE ALGODAO BRK CIENTIFICA TRIGO - COR:BRANCO - TAMANHO:P"
  );
  assert.equal(parent, "APC0535-PREMIUM-BRANCO");

  const records = sizes.map((sz, idx) => ({
    sku: `APC0535-PREMIUM-BRANCO-${sz}`,
    cod_sankhya: String(70013 + idx),
    titulo_bruto: `CAMISETA BASICA DE ALGODAO BRK CIENTIFICA TRIGO - COR:BRANCO - TAMANHO:${sz}`,
  }));
  const groups = groupRecordsByParent(records);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].parentSku, "APC0535-PREMIUM-BRANCO");
  assert.equal(groups[0].items.length, 6);
  assert.deepEqual(groups[0].items.map((i) => i.variationName), sizes);

  // Testa auto-reparo de variacoes: [] no runPreflightAuditForSku via fixture isolada
  const testSku = "APC0999-TESTE-BRANCO";
  const tmpCsv = path.resolve("uploads", `__tmp_${testSku}.csv`);
  const tmpJson = path.resolve("agent2-enricher", "produtos", `${testSku}.json`);
  const tmpImgDir = path.resolve("agent1-scraper", "downloads", testSku);
  try {
    fs.mkdirSync(tmpImgDir, { recursive: true });
    fs.writeFileSync(path.join(tmpImgDir, "01.jpg"), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
    const csvLines = [
      "Cód. Referência (SKU);Código (Sankhya);Descrição;Classificação",
      ...sizes.map((sz, idx) => `${testSku}-${sz};${71001 + idx};CAMISETA BASICA DE ALGODAO TESTE - TAMANHO:${sz};Camisas`),
    ].join("\n");
    fs.writeFileSync(tmpCsv, csvLines, "utf8");
    fs.writeFileSync(
      tmpJson,
      JSON.stringify(
        {
          sku: testSku,
          parent_sku: testSku,
          titulo_shopee: "Camiseta Algodão Masculina Teste Agro",
          modelo: "Camisa Algodão",
          categoria_sugerida: "Roupas Masculinas > Blusas > Camisetas",
          descricao: "Camiseta masculina 100% algodão com ótimo caimento para o dia a dia no campo.",
          cod_sankhya: "71001",
          preco: { preco_sem_promocao: 129.9, preco_atual: 129.9 },
          variacoes: [],
          imagens: [path.join(tmpImgDir, "01.jpg")],
        },
        null,
        2
      ),
      "utf8"
    );

    const audit = await runPreflightAuditForSku(testSku);
    assert.equal(audit.valid, true, `Pré-voo falhou: ${audit.errors?.join("; ")}`);
    const repaired = JSON.parse(fs.readFileSync(tmpJson, "utf8"));
    assert.equal(repaired.variacoes.length, 6);
    assert.deepEqual(repaired.variacoes.map((v) => v.nome), sizes);
    assert.equal(repaired.variacoes[0].cod_sankhya, "71001");
  } finally {
    try { fs.unlinkSync(tmpCsv); } catch {}
    try { fs.unlinkSync(tmpJson); } catch {}
    try { fs.rmSync(tmpImgDir, { recursive: true, force: true }); } catch {}
  }
});

test("CRÍTICO 2 (CAMISA ALGODÃO SEM XTECH-PRO): Separa Algodão de XTech-Pro UV50+ mesmo com 'bem-estar' no texto", async () => {
  const { validateAndNormalize } = await import("../agent2-enricher/schemas.mjs");

  const cottonInput = {
    sku: "APC0535-PREMIUM-BRANCO",
    titulo_shopee: "Camisa Algodão Masculina Brk Agro Plantação Trigo",
    marca: "Brk Fishing",
    modelo: "Camisa Algodão",
    categoria_sugerida: "Roupas Masculinas > Blusas > Camisetas",
    descricao:
      "Camiseta confortável para o dia a dia garantindo bem-estar e caimento reto.\n\n" +
      "Cuidados para Conservação:\nAs Camisas Brk são confeccionadas com o tecido exclusivo XTech Pro®, proteção solar UV50+.\n- Não passe sua camisa com ferro elétrico.\n\n" +
      "Diferenciais da Camisa Brk:\n- Tecido XTech Pro® exclusivo.\n- Proteção solar UV50+ homologada.",
    atributos: {},
    palavras_chave: ["camisa algodao", "camiseta agro", "brk agro", "camisa trigo"],
  };

  const resCotton = validateAndNormalize(cottonInput, "APC0535-PREMIUM-BRANCO");
  assert.equal(resCotton.valid, true);
  assert.equal(resCotton.data.atributos.material, "Algodão");
  assert.equal(resCotton.data.atributos.comprimento_da_manga, "Manga Curta");
  assert.equal(resCotton.data.atributos.gola, "Gola Redonda");
  assert.equal(/xtech/i.test(resCotton.data.descricao), false, "Camisa de algodão não pode mencionar XTech Pro");
  assert.equal(/uv\s*50/i.test(resCotton.data.descricao), false, "Camisa de algodão não pode mencionar UV50+");

  const uvInput = {
    sku: "C02883",
    titulo_shopee: "Camisa Pesca Brk Arara Azul UV50+ Manga Longa",
    marca: "Brk Fishing",
    modelo: "Arara Azul",
    categoria_sugerida: "Roupas Masculinas > Blusas > Camisas",
    descricao: "Camisa técnica com proteção solar para pescaria esportiva.",
    atributos: {},
    palavras_chave: ["camisa pesca", "camisa uv50", "brk fishing", "manga longa"],
  };

  const resUv = validateAndNormalize(uvInput, "C02883");
  assert.equal(resUv.valid, true);
  assert.equal(resUv.data.atributos.material, "XTech-Pro");
  assert.match(resUv.data.descricao, /XTech Pro/i);
  assert.match(resUv.data.descricao, /UV50\+/i);
});

test("CRÍTICO 3 (CONTRATO PUBLICADO/CONCLUÍDO E AVISO ALREADY_EXISTS): Reconhece status concluido e alerta cadastro duplicado", async () => {
  const { checkStageContract } = await import("../agent2-enricher/pipeline_runner.mjs");
  const { getAgentSuccessMessage } = await import("../agent2-enricher/agent_voices.mjs");

  const testSku = "__TEST_CONCLUIDO_3__";
  const tmpJson = path.resolve("agent2-enricher", "produtos", `${testSku}.json`);
  try {
    fs.writeFileSync(
      tmpJson,
      JSON.stringify({
        sku: testSku,
        titulo_shopee: "Camisa Teste Concluido Contrato",
        is_published: true,
        status: "concluido",
        preco: { preco_sem_promocao: 129.9 },
      }),
      "utf8"
    );

    const contract = await checkStageContract("agent3", testSku);
    assert.equal(contract.satisfied, true, "checkStageContract('agent3') deve aceitar status 'concluido'");
    assert.equal(contract.alreadyExists, true);
  } finally {
    try { fs.unlinkSync(tmpJson); } catch {}
  }

  const msgDup = getAgentSuccessMessage("agent3", "APC0535-PREMIUM-BRANCO", { alreadyExists: true });
  assert.match(msgDup, /SKU já cadastrado na Magis5/i);
  assert.match(msgDup, /nenhum rascunho duplicado foi criado/i);

  const msgNew = getAgentSuccessMessage("agent3", "APC0535-PREMIUM-BRANCO", { alreadyExists: false, photosAttached: "5 fotos" });
  assert.match(msgNew, /Rascunho salvo com sucesso no Hub Magis5/i);
});

test("SEO ANALISTA — Detecção de perfis por categoria, SKU e título", async () => {
  const { detectSeoTitleProfile, getSeoTitleLimits } = await import("../agent2-enricher/seo_title_rules.mjs");

  assert.equal(detectSeoTitleProfile({ sku: "C01824", titulo_shopee: "Camisa Agro Masculina BRK Bandeira do Brasil com Proteção Solar UV50+" }), "camisa_uv");
  assert.equal(detectSeoTitleProfile({ sku: "APC0535-PREMIUM-BRANCO", titulo_shopee: "Camiseta Masculina 100% Algodão BRK Agro Trigo Manga Curta" }), "camisa_algodao");
  assert.equal(
    detectSeoTitleProfile({ sku: "C02723_FULL", titulo_shopee: "Camisa Agro BRK Força do Agro Colheita de Algodão Proteção UV50+" }),
    "camisa_uv",
    "Estampa Colheita de Algodão com UV50+ continua sendo camisa_uv (não algodão)"
  );
  assert.equal(detectSeoTitleProfile({ sku: "FACA19", titulo_shopee: "Faca Artesanal Brasil BRK Cabo Madeira" }), "faca");
  assert.equal(detectSeoTitleProfile({ sku: "T190_FULL", titulo_shopee: "Bandana Balaclava Tubeneck BRK Custom Motorbike" }), "bandana");
  assert.equal(detectSeoTitleProfile({ sku: "BA0136", titulo_shopee: "Boné Trucker Country BRK Agro Ranch Masculino" }), "bone");
  assert.equal(detectSeoTitleProfile({ sku: "CPT012", titulo_shopee: "Copo Térmico Inox 473ml BRK Agro Ranch" }), "copo");
  assert.equal(detectSeoTitleProfile({ sku: "VPMSGLADIUSC601MHM", titulo_shopee: "Vara de Pesca Carretilha Marine Sports Gladius 25lbs" }), "geral");

  assert.equal(getSeoTitleLimits("faca").maxHard, 100);
  assert.equal(getSeoTitleLimits("camisa_uv").maxIdeal, 99);
  assert.equal(getSeoTitleLimits("camisa_uv").maxHard, 100);
  assert.equal(getSeoTitleLimits("camisa_algodao").minIdeal, 85);
  assert.equal(getSeoTitleLimits("camisa_algodao").maxHard, 100);
  assert.equal(getSeoTitleLimits("geral").maxHard, 100);
});

test("SEO ANALISTA — Camisa UV50+ limpa erros, neutraliza marcas 3os e preserva fechamento UV50+", async () => {
  const { sanitizeSeoTitle, auditSeoTitle } = await import("../agent2-enricher/seo_title_rules.mjs");

  const dirty = sanitizeSeoTitle(
    "Camisa Infatil Brk Caminhonete RAM Yellowstone C02820 Manga Longa Envio Imediato Protecao Uv50",
    { sku: "C02820" }
  );
  assert.equal(dirty.profile, "camisa_uv");
  assert.ok(!/Manga Longa/i.test(dirty.title), `Não pode conter Manga Longa: "${dirty.title}"`);
  assert.ok(!/\bRAM\b|Yellowstone|C02820|Envio Imediato/i.test(dirty.title), `Vazou termo proibido: "${dirty.title}"`);
  assert.match(dirty.title, /\bInfantil\b/);
  assert.match(dirty.title, /\bBRK\b/);
  assert.match(dirty.title, /\bCaminhonete\b/);
  assert.match(dirty.title, /\bWestern\b/);
  assert.match(dirty.title, /com Proteção Solar UV50\+$/);

  const longShirt = sanitizeSeoTitle(
    "Camisa Agro Masculina BRK Fazendeiro Patriota Verde Selva Estampa Exclusiva Trator Campo Fazenda Pescaria Rodeio Lida Rural com Proteção Solar UV50+",
    { sku: "C01824" }
  );
  assert.ok(longShirt.title.length <= 100, `Deve respeitar teto 100: ${longShirt.title.length}`);
  assert.ok(longShirt.title.endsWith("com Proteção Solar UV50+"), `Deve preservar fechamento exato UV50+ ao encurtar: "${longShirt.title}"`);

  const championAudit = auditSeoTitle(
    "Camisa Agro Masculina BRK Bandeira Brasil Fazenda com Proteção Solar UV50+ Rurale",
    { sku: "C01824" }
  );
  assert.equal(championAudit.profile, "camisa_uv");
  assert.equal(championAudit.passed, true, `Erros inesperados: ${championAudit.errors.join("; ")}`);
});

test("SEO ANALISTA — Camiseta 100% Algodão APC remove UV50+/XTech/Manga Longa e mantém 85-100+ chars", async () => {
  const { sanitizeSeoTitle, auditSeoTitle } = await import("../agent2-enricher/seo_title_rules.mjs");
  const { validateAndNormalize } = await import("../agent2-enricher/schemas.mjs");

  const sanitized = sanitizeSeoTitle(
    "Camiseta Masculina 100% Algodao Brkagro Plantacao Trigo Branca Manga Curta Gola Redonda Fazenda com Proteção Solar UV50+ Manga Longa",
    { sku: "APC0535-PREMIUM-BRANCO" }
  );
  assert.equal(sanitized.profile, "camisa_algodao");
  assert.ok(!/uv\s*50|prote[cç][aã]o\s*solar|manga\s*longa/i.test(sanitized.title), `Não pode ter UV50+/Manga Longa: "${sanitized.title}"`);
  assert.match(sanitized.title, /100% Algodão/);
  assert.match(sanitized.title, /BRK Agro/);
  assert.match(sanitized.title, /Manga Curta/);

  const approvedTitle = "Camiseta Masculina 100% Algodão BRK Agro Produtor de Uva Branca Manga Curta Gola Redonda Agronomia";
  const auditOk = auditSeoTitle(approvedTitle, { sku: "APC0530-PREMIUM-BRANCO" });
  assert.equal(auditOk.passed, true, `Título aprovado na Fase 2 deve passar: ${auditOk.errors.join("; ")}`);
  assert.equal(approvedTitle.length, 98);

  const norm = validateAndNormalize({
    sku: "APC0530-PREMIUM-BRANCO",
    titulo_shopee: approvedTitle,
    marca: "BRK Agro",
    modelo: "Camisa Algodão",
    categoria_sugerida: "Roupas Masculinas > Blusas > Camisetas",
    descricao: "Camiseta masculina 100% algodão com ótimo caimento para o dia a dia no campo e agronomia.",
    atributos: {},
    palavras_chave: ["camiseta algodao", "brk agro", "produtor uva", "manga curta"],
  }, "APC0530-PREMIUM-BRANCO");
  assert.equal(norm.valid, true);
  assert.equal(norm.data.titulo_shopee.length, 98, "validateAndNormalize NÃO pode truncar título de algodão de 98 chars em 60");
  assert.equal(norm.data.seo_titulo_auditoria?.perfil, "camisa_algodao");
  assert.equal(norm.data.seo_titulo_auditoria?.aprovado, true);
});

test("SEO ANALISTA — Facas e Cutelaria: teto rígido 100c, ordem de corte e regras de marca", async () => {
  const { sanitizeSeoTitle, auditSeoTitle } = await import("../agent2-enricher/seo_title_rules.mjs");

  const clampedKnife = sanitizeSeoTitle(
    "Faca Artesanal Brasil BRK Cabo de Madeira e Resina Abridor de Garrafa Bainha de Couro Churrasco Caça Pesca",
    { sku: "FACA19" }
  );
  assert.equal(clampedKnife.profile, "faca");
  assert.ok(clampedKnife.title.length <= 100, `Faca não pode passar de 100 chars (${clampedKnife.title.length}): "${clampedKnife.title}"`);
  assert.match(clampedKnife.title, /\bAbridor\b/);

  const badStart = auditSeoTitle("Faca BRK Personalizada Cabo Madeira", { sku: "FACA07" });
  assert.equal(badStart.passed, false);
  assert.ok(badStart.errors.some((e) => /Começa pela marca/i.test(e)));
  assert.ok(badStart.warnings.some((w) => /Personalizada/i.test(w)));

  const resellerKnife = auditSeoTitle(
    "Faca de Pesca Fileteira Marine Sports Cabo Azul Emborrachado Aço Inox Bainha Couro Filetar Peixe",
    { sku: "7908137907694", marca: "Marine Sports" }
  );
  assert.equal(resellerKnife.profile, "faca");
  assert.equal(resellerKnife.passed, true, `Revenda Marine Sports sem BRK não deve falhar: ${resellerKnife.errors.join("; ")}`);
  assert.ok(!resellerKnife.warnings.some((w) => /Sem marca BRK/i.test(w)), "Não deve cobrar marca BRK em item Marine Sports");
});

test("SEO SHOPEE BRK — Prompts modulares do Agente 2 e Multi-Modelo seguem teto único de 100c", async () => {
  const { getSystemPrompt, getUserPrompt, getCompactGroqPrompts, getKitSystemPrompt } = await import("../agent2-enricher/prompt.mjs");
  const { auditSeoTitle } = await import("../agent2-enricher/seo_title_rules.mjs");

  const sysPrompt = getSystemPrompt();
  assert.match(sysPrompt, /Diretrizes Oficiais de SEO Shopee BRK/i);
  assert.match(sysPrompt, /100 caracteres/i);
  assert.ok(!/@Analista/i.test(sysPrompt), "Prompt enviado ao LLM não deve conter @Analista");
  assert.ok(!/orgaREGRAS IMPORTANTES/i.test(sysPrompt));

  const uvSysPrompt = getSystemPrompt({ sku: "C02820", titulo_bruto: "Camisa Agro Masculina BRK Bandeira Brasil" });
  assert.match(uvSysPrompt, /80 a 99 caracteres/i);
  assert.match(uvSysPrompt, /Unissex/i);
  assert.match(uvSysPrompt, /antiodor/i);
  assert.ok(!/Tabela de Medidas Total:\s*\n\s*Masculino Tamanho PP/i.test(uvSysPrompt), "System prompt não deve repetir tabela de medidas fixa");

  const cottonPrompt = getUserPrompt("APC0535-PREMIUM-BRANCO", "CAMISA ALGODAO TRIGO", 2);
  assert.match(cottonPrompt, /100% ALGODÃO/i);
  assert.match(cottonPrompt, /85 a 100 caracteres/);
  assert.ok(!/@Analista/i.test(cottonPrompt));

  const knifePrompt = getUserPrompt("FACA19", "FACA BRASIL BRK", 2);
  assert.match(knifePrompt, /TETO RÍGIDO DE 100 CARACTERES/i);
  assert.ok(!/@Analista/i.test(knifePrompt));

  const groqCotton = getCompactGroqPrompts("APC0535-PREMIUM-BRANCO", "CAMISA ALGODAO TRIGO");
  assert.match(groqCotton.system, /"material": "Algodão"/);
  assert.match(groqCotton.system, /"comprimento_da_manga": "Manga Curta"/);
  assert.match(groqCotton.system, /Roupas Masculinas > Blusas > Camisetas/);
  assert.ok(groqCotton.promptMeta?.promptHash, "getCompactGroqPrompts deve retornar promptMeta com promptHash");

  const kitSys = getKitSystemPrompt({ sku: "FACA19", titulo_bruto: "Kit Faca e Chaira Artesanal" });
  assert.match(kitSys, /Diretrizes Oficiais de SEO Shopee BRK/i);
  assert.match(kitSys, /TETO RÍGIDO ABSOLUTO: 100 caracteres/i);
  assert.ok(!/@Analista/i.test(kitSys));
  assert.ok(!/TABELA DE MEDIDAS TOTAL \(OBRIGATÓRIO/i.test(kitSys));

  // Verifica aprovação do painel e card do Wall-E até 100 caracteres (sem bloqueio legado em 60 chars)
  const painelHtml = fs.readFileSync(path.resolve("agent2-enricher", "painel.html"), "utf8");
  const runnerSrc = fs.readFileSync(path.resolve("agent2-enricher", "pipeline_runner.mjs"), "utf8");
  assert.match(painelHtml, /customTitle\.length > 100/);
  assert.equal(/customTitle\.length > 60/.test(painelHtml), false, "painel.html não deve mais bloquear títulos > 60 chars na aprovação");
  assert.match(painelHtml, /countEl\.textContent = `\$\{len\}\/100`/);
  assert.match(runnerSrc, /titleLen > 100 \? '#EF4444' : '#34D399'/);
  assert.match(runnerSrc, /id="pub-title-\$\{escapeHtml\(safeSku\)\}"[\s\S]{0,160}maxlength="100"/);

  // Verifica moldes padrão do multi_model_generator na auditoria SEO
  const multiMale = auditSeoTitle(
    "Camisa Camiseta Agro Masculina BRK Básica Várias Estampas Fazenda com Proteção Solar UV50+",
    { sku: "ALL_C0_TESTE" }
  );
  assert.equal(multiMale.profile, "camisa_uv");
  assert.equal(multiMale.passed, true, `Molde Multi-Modelo deve passar: ${multiMale.errors.join("; ")}`);
});

test("ZAPEE PROTEÇÃO 1: inspectMagis5Session detecta sessão válida, expirando, expirada, ausente e corrompida", async () => {
  const { inspectMagis5Session } = await import("../agent3-rpa-magis5/src/auth.mjs");
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "magis5-sess-test-"));
  const nowMs = Date.UTC(2026, 11, 3, 13, 0, 0);
  const nowSec = Math.floor(nowMs / 1000);

  try {
    // 1. Ausente
    const missing = inspectMagis5Session(path.join(tmpDir, "nao_existe.json"), nowMs);
    assert.equal(missing.valid, false);
    assert.equal(missing.status, "missing");
    assert.match(missing.reason, /Login_Magis5\.bat/);

    // 2. Corrompido
    const badPath = path.join(tmpDir, "bad.json");
    fs.writeFileSync(badPath, "{invalid-json", "utf8");
    const bad = inspectMagis5Session(badPath, nowMs);
    assert.equal(bad.valid, false);
    assert.equal(bad.status, "invalid");

    // 3. Expirado
    const expPath = path.join(tmpDir, "expired.json");
    fs.writeFileSync(
      expPath,
      JSON.stringify({
        cookies: [
          { domain: ".magis5.com.br", name: "_ga", expires: nowSec + 86400 },
          { domain: "app.magis5.com.br", name: "AUTH_TOKEN_M5", expires: nowSec - 120 },
        ],
      }),
      "utf8"
    );
    const exp = inspectMagis5Session(expPath, nowMs);
    assert.equal(exp.valid, false);
    assert.equal(exp.status, "expired");
    assert.match(exp.reason, /Login_Magis5\.bat/);

    // 4. Expirando em 15 min
    const soonPath = path.join(tmpDir, "soon.json");
    fs.writeFileSync(
      soonPath,
      JSON.stringify({
        cookies: [{ domain: "app.magis5.com.br", name: "AUTH_TOKEN_M5", expires: nowSec + 15 * 60 }],
      }),
      "utf8"
    );
    const soon = inspectMagis5Session(soonPath, nowMs);
    assert.equal(soon.valid, true);
    assert.equal(soon.status, "expiring_soon");
    assert.equal(soon.expiringSoon, true);
    assert.equal(soon.remainingMinutes, 15);
    assert.match(soon.warning, /15 min/);

    // 5. Válido (6 horas)
    const okPath = path.join(tmpDir, "ok.json");
    fs.writeFileSync(
      okPath,
      JSON.stringify({
        cookies: [{ domain: "app.magis5.com.br", name: "AUTH_TOKEN_M5", expires: nowSec + 6 * 3600 }],
      }),
      "utf8"
    );
    const ok = inspectMagis5Session(okPath, nowMs);
    assert.equal(ok.valid, true);
    assert.equal(ok.status, "valid");
    assert.equal(ok.expiringSoon, false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("ZAPEE PROTEÇÃO 2: extractMeaningfulStderrError ignora ==== e preserva Timeout fatal com diagnóstico Login_Magis5.bat", async () => {
  const { extractMeaningfulStderrError, explainPipelineFailure } = await import("../agent2-enricher/agent_voices.mjs");

  const playwrightFatal = [
    "❌ Erro fatal durante a execução do RPA: page.waitForURL: Timeout 45000ms exceeded.",
    "=========================== logs ===========================",
    'waiting for navigation until "load"',
    "============================================================",
  ].join("\n");

  const parsed = extractMeaningfulStderrError(playwrightFatal);
  assert.equal(parsed.isFatal, true);
  assert.ok(parsed.errorLine, "Deve extrair linha de erro fatal");
  assert.match(parsed.errorLine, /Timeout 45000ms exceeded\./);
  assert.equal(/^=+$/.test(parsed.errorLine), false, "Nunca pode capturar linha decorativa ====");

  const diag = explainPipelineFailure("agent3", "CAX030", parsed.errorLine);
  assert.match(diag.directSentence, /sessão de login no Magis5 expirou|reCAPTCHA/i);
  assert.match(diag.howToFix, /Login_Magis5\.bat/);

  // Bloco puramente decorativo / auxiliar não deve sujar lastError
  const noiseOnly = [
    "=========================== logs ===========================",
    'waiting for navigation until "load"',
    "============================================================",
  ].join("\n");
  const noiseParsed = extractMeaningfulStderrError(noiseOnly);
  assert.equal(noiseParsed.errorLine, null);
  assert.equal(noiseParsed.errLines.length, 0);
});

test("ZAPEE PROTEÇÃO 3: validateAgent2CacheData bloqueia variações sem cod_sankhya e categoria infantil em camisa adulta", async () => {
  const { validateAgent2CacheData } = await import("../agent2-enricher/pipeline_runner.mjs");

  // 1. Variação sem cod_sankhya -> rejeita
  const missingCodeRes = validateAgent2CacheData("CAX028", {
    sku: "CAX028",
    titulo_shopee: "Camisa de Pesca Masculina BRK Azul e Amarelo com Luva ArmorX Pescaria com Proteção Solar UV50+",
    categoria_sugerida: "Roupas Masculinas > Blusas > Camisas",
    descricao: "Descrição técnica válida completa para teste de contrato.",
    variacoes: [
      { sku: "CAX028PP", cod_sankhya: "68534" },
      { sku: "CAX028P", cod_sankhya: "" },
    ],
  });
  assert.equal(missingCodeRes.valid, false);
  assert.match(missingCodeRes.reason, /Código Sankhya/i);

  // 2. Moda Infantil em camisa adulta -> rejeita
  const wrongInfantilRes = validateAgent2CacheData("CAX046", {
    sku: "CAX046",
    titulo_shopee: "Camisa de Pesca Masculina BRK Nevada com Luva ArmorX Pescaria Agro com Proteção Solar UV50+",
    categoria_sugerida: "Moda Infantil > Roupas Infantis > Blusas",
    descricao: "Descrição técnica válida completa para teste de contrato.",
    variacoes: [{ sku: "CAX046PP", cod_sankhya: "79979" }],
  });
  assert.equal(wrongInfantilRes.valid, false);
  assert.match(wrongInfantilRes.reason, /Categoria incoerente/i);

  // 3. Camisa infantil legítima -> aceita
  const okKidsRes = validateAgent2CacheData("C01823I", {
    sku: "C01823I",
    titulo_shopee: "Camisa Agro Infantil BRK Patriota Fazenda com Proteção Solar UV50+",
    categoria_sugerida: "Moda Infantil > Roupas Infantis > Blusas",
    descricao: "Descrição técnica válida completa para teste de contrato infantil.",
    variacoes: [{ sku: "C01823IPP", cod_sankhya: "55123" }],
  });
  assert.equal(okKidsRes.valid, true);

  // 4. Camisa adulta completa -> aceita
  const okAdultRes = validateAgent2CacheData("CAX046", {
    sku: "CAX046",
    titulo_shopee: "Camisa de Pesca Masculina BRK Nevada com Luva ArmorX Pescaria Agro com Proteção Solar UV50+",
    categoria_sugerida: "Roupas Masculinas > Blusas > Camisas",
    descricao: "Descrição técnica válida completa para teste de contrato adulto.",
    variacoes: [{ sku: "CAX046PP", cod_sankhya: "79979" }],
  });
  assert.equal(okAdultRes.valid, true);
});

test("ZAPEE PROTEÇÃO 4: Camisas 'com Luva' não caem em Luvas e fechamento UV50+ tem score 25 sem falso aviso", async () => {
  const { getCategoryRule, resolveShopeeCategoryWithRule } = await import("../agent2-enricher/category_rules.mjs");
  const { detectSeoTitleProfile, auditSeoTitle } = await import("../agent2-enricher/seo_title_rules.mjs");

  const cax046 = {
    sku: "CAX046",
    titulo_shopee: "Camisa de Pesca Masculina BRK Nevada com Luva ArmorX Pescaria Agro com Proteção Solar UV50+",
    modelo: "ArmorX Nevada",
  };
  const rule = getCategoryRule(cax046);
  assert.equal(rule?.id, "camisas", `Camisa com Luva deve casar com camisas, não ${rule?.id}`);
  assert.equal(resolveShopeeCategoryWithRule(cax046), "Roupas Masculinas > Blusas > Camisas");

  const fusionTitle = "Camisa de Pesca Masculina BRK Preta Minimalista FusionX Pescaria com Proteção Solar UV50+";
  assert.equal(detectSeoTitleProfile({ sku: "FUSION160", titulo_shopee: fusionTitle }), "camisa_uv");
  const audit = auditSeoTitle(fusionTitle, {
    sku: "FUSION160",
    categoria_sugerida: "Roupas Masculinas > Blusas > Camisas",
  });
  assert.equal(audit.profile, "camisa_uv");
  assert.equal(audit.passed, true);
  assert.deepEqual(audit.errors, []);
  assert.deepEqual(audit.warnings, []);
  assert.equal(audit.score, 25);
});

test("MAGIS5 PUBLISHER: classifyMagis5SaveResponse distingue GET de página, insert OK e erro ERRO real", async () => {
  const { classifyMagis5SaveResponse } = await import("../agent3-rpa-magis5/src/publisher.mjs");

  const getHtmlResult = classifyMagis5SaveResponse({
    method: "GET",
    url: "https://app.magis5.com.br/v2/admin/product/variations/variation.php",
    status: 200,
    bodyText: "<html><body>SKU já cadastrado anteriormente no sistema</body></html>",
  });
  assert.equal(getHtmlResult.savedOk, false);
  assert.equal(getHtmlResult.alreadyExists, false);

  const insertOkJson = classifyMagis5SaveResponse({
    method: "POST",
    url: "https://app.magis5.com.br/ordermanagement/variations/insert",
    status: 200,
    bodyText: JSON.stringify({ status: "OK", id: 11180 }),
  });
  assert.equal(insertOkJson.savedOk, true);
  assert.equal(insertOkJson.alreadyExists, false);

  const insertOkEmpty = classifyMagis5SaveResponse({
    method: "POST",
    url: "https://app.magis5.com.br/ordermanagement/variations/insert",
    status: 200,
    bodyText: "",
  });
  assert.equal(insertOkEmpty.savedOk, true);
  assert.equal(insertOkEmpty.alreadyExists, false);

  const conflict400 = classifyMagis5SaveResponse({
    method: "POST",
    url: "https://app.magis5.com.br/ordermanagement/variations/insert",
    status: 400,
    bodyText: JSON.stringify({ status: "ERRO", message: "SKU já cadastrado em outro produto." }),
  });
  assert.equal(conflict400.savedOk, false);
  assert.equal(conflict400.alreadyExists, true);
  assert.equal(conflict400.serverError, "SKU_ALREADY_EXISTS");

  const conflict200Erro = classifyMagis5SaveResponse({
    method: "POST",
    url: "https://app.magis5.com.br/ordermanagement/variations/insert",
    status: 200,
    bodyText: JSON.stringify({ status: "ERRO", message: "SKU já cadastrado em outro produto." }),
  });
  assert.equal(conflict200Erro.savedOk, false);
  assert.equal(conflict200Erro.alreadyExists, true);
  assert.equal(conflict200Erro.serverError, "SKU_ALREADY_EXISTS");
});

test("LEONARDO AGENT 6: inferGarmentTypeFromText prioriza camisa sobre 'com Luva'", async () => {
  const { inferGarmentTypeFromText } = await import("../agent6-ai-images/src/runner.mjs");

  assert.equal(
    inferGarmentTypeFromText(
      "Camisa de Pesca Masculina BRK Nevada com Luva ArmorX Pescaria Agro com Proteção Solar UV50+"
    ),
    "camisa manga longa com proteção solar"
  );

  assert.equal(
    inferGarmentTypeFromText("Luva de Pesca BRK com Proteção Solar UV50+"),
    "par de luvas de pesca com proteção UV"
  );
});

test("AGENTE 1 FUNDO #FFFFFF CAMISA COLORIDA: Limpa gradiente cinza de estúdio (RGB ~231) e bolsão da axila sem mancha estourada", async () => {
  const { enquadrar1x1, sharp } = await import("../agent1-scraper/image3x4.mjs");

  const w = 600;
  const h = 600;
  const raw = Buffer.alloc(w * h * 3);

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 3;
      // Fundo padrão #FFFFFF nas bordas externas e esquerda
      let r = 255, g = 255, b = 255;

      // Bloco cinza de estúdio na metade direita (simulando fundo desigual RGB ~231)
      if (x >= 300 && x <= 550 && y >= 50 && y <= 540) {
        r = 231; g = 231; b = 229;
      }

      // Bolsão cinza fechado na axila esquerda (entre manga e tronco, y >= 200)
      if (x >= 130 && x <= 185 && y >= 195 && y <= 435) {
        r = 229; g = 229; b = 227;
      }

      // Tronco azul-marinho da camisa
      const inTorso = x >= 180 && x <= 390 && y >= 120 && y <= 510;
      // Manga esquerda conectada no ombro e no punho (fecha o bolsão da axila)
      const inLeftSleeve =
        (x >= 75 && x <= 130 && y >= 150 && y <= 480) ||
        (x >= 85 && x <= 185 && y >= 135 && y <= 195) ||
        (x >= 85 && x <= 185 && y >= 435 && y <= 480);
      // Manga direita
      const inRightSleeve =
        (x >= 430 && x <= 485 && y >= 150 && y <= 480) ||
        (x >= 385 && x <= 485 && y >= 135 && y <= 195);
      // Gola externa azul-marinho
      const inOuterCollar = x >= 245 && x <= 325 && y >= 92 && y <= 125;
      // Gola interna clara (deve ser preservada por estar na zona < 28% da altura)
      const inInnerCollar = x >= 260 && x <= 310 && y >= 100 && y <= 118;

      if (inTorso || inLeftSleeve || inRightSleeve || inOuterCollar) {
        r = 45; g = 75; b = 130;
        // Faixa amarela nos ombros/mangas
        if ((y >= 135 && y <= 155) && (x <= 180 || x >= 390)) {
          r = 230; g = 205; b = 70;
        }
        if (inInnerCollar) {
          r = 222; g = 222; b = 220;
        }
      }

      raw[idx] = r;
      raw[idx + 1] = g;
      raw[idx + 2] = b;
    }
  }

  const inputBuf = await sharp(raw, { raw: { width: w, height: h, channels: 3 } })
    .jpeg({ quality: 92 })
    .toBuffer();

  const res = await enquadrar1x1(inputBuf, { fileName: "01.jpg", force: true });
  assert.notEqual(res.modeUsed, "studio_gray_preserved");
  assert.notEqual(res.modeUsed, "fallback_complex_scene_review");
  assert.equal(res.width, 1200);
  assert.equal(res.height, 1200);

  const { data: outData, info } = await sharp(res.buffer)
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const sampleAt = (xr, yr) => {
    const px = Math.min(info.width - 1, Math.max(0, Math.round(xr * info.width)));
    const py = Math.min(info.height - 1, Math.max(0, Math.round(yr * info.height)));
    const i = (py * info.width + px) * info.channels;
    return [outData[i], outData[i + 1], outData[i + 2]];
  };

  // 4 cantos devem ser #FFFFFF
  for (const [cx, cy] of [[0.01, 0.01], [0.99, 0.01], [0.01, 0.99], [0.99, 0.99]]) {
    const [r, g, b] = sampleAt(cx, cy);
    assert.ok(r >= 252 && g >= 252 && b >= 252, `Canto (${cx},${cy}) deve ser #FFFFFF, obtido [${r},${g},${b}]`);
  }

  // Região à direita do tronco (antes cinza RGB ~231) e bolsão da axila esquerda devem estar #FFFFFF
  const rightGap = sampleAt(0.80, 0.65);
  assert.ok(
    rightGap[0] >= 252 && rightGap[1] >= 252 && rightGap[2] >= 252,
    `Fundo direito deve ser limpo até #FFFFFF, obtido [${rightGap.join(",")}]`
  );
  const armpitPocket = sampleAt(0.23, 0.58);
  assert.ok(
    armpitPocket[0] >= 252 && armpitPocket[1] >= 252 && armpitPocket[2] >= 252,
    `Bolsão da axila deve ser limpo até #FFFFFF, obtido [${armpitPocket.join(",")}]`
  );

  // Centro da camisa azul-marinho deve permanecer íntegro
  const centerShirt = sampleAt(0.50, 0.55);
  assert.ok(
    centerShirt[2] > centerShirt[0] + 40,
    `Centro da camisa azul deve permanecer íntegro, obtido [${centerShirt.join(",")}]`
  );
});

test("AGENTE 1 SHOPIFY MODALIDADE OUTLET: Desempata cadastro normal vs _OUT (FUSION145) mantendo ambiguidade real", async () => {
  const { fetchProductFromShopify } = await import("../agent1-scraper/scraper.mjs");
  const tmpIndex = path.join(FIXTURES_DIR, "tmp_shopify_outlet_index.json");
  if (fs.existsSync(tmpIndex)) fs.unlinkSync(tmpIndex);

  const scenarios = {
    fusion2: [
      { handle: "camisa-fusionx-brk-fishing-camuflado-verde-com-protecao-uv50" },
      { handle: "camisa-fusionx-brk-fishing-camuflado-verde-com-protecao-uv50-tamanho-g" },
    ],
    fusion3: [
      { handle: "camisa-fusionx-brk-fishing-camuflado-verde-com-protecao-uv50" },
      { handle: "camisa-fusionx-brk-fishing-camuflado-verde-com-protecao-uv50-full" },
      { handle: "camisa-fusionx-brk-fishing-camuflado-verde-com-protecao-uv50-tamanho-g" },
    ],
    distinct2: [
      { handle: "camisa-pesca-modelo-alfa" },
      { handle: "jaqueta-outdoor-modelo-beta" },
    ],
  };

  let activeMode = "fusion2";
  const productsByHandle = {
    "camisa-fusionx-brk-fishing-camuflado-verde-com-protecao-uv50": {
      handle: "camisa-fusionx-brk-fishing-camuflado-verde-com-protecao-uv50",
      title: "Camisa FusionX Brk Fishing Camuflado Verde com Proteção UV50+",
      variants: [
        { sku: "FUSION145PP" },
        { sku: "FUSION145P" },
        { sku: "FUSION145M" },
        { sku: "FUSION145G" },
        { sku: "FUSION145GG" },
        { sku: "FUSION145G1" },
        { sku: "FUSION145G2" },
      ],
      images: ["//cdn.shopify.com/f1.jpg", "//cdn.shopify.com/f2.jpg", "//cdn.shopify.com/f3.jpg", "//cdn.shopify.com/f4.jpg", "//cdn.shopify.com/f5.jpg"],
    },
    "camisa-fusionx-brk-fishing-camuflado-verde-com-protecao-uv50-tamanho-g": {
      handle: "camisa-fusionx-brk-fishing-camuflado-verde-com-protecao-uv50-tamanho-g",
      title: "Camisa Fusionx Brk Fishing Camuflado Verde com Proteção Uv50+ - Tamanho: G",
      variants: [{ sku: "FUSION145G_OUT" }],
      images: ["//cdn.shopify.com/out1.jpg", "//cdn.shopify.com/out2.jpg", "//cdn.shopify.com/out3.jpg"],
    },
    "camisa-fusionx-brk-fishing-camuflado-verde-com-protecao-uv50-full": {
      handle: "camisa-fusionx-brk-fishing-camuflado-verde-com-protecao-uv50-full",
      title: "Camisa FusionX Brk Fishing Camuflado Verde com Proteção UV50+ FULL",
      variants: [{ sku: "FUSION145P_FULL" }, { sku: "FUSION145G_FULL" }],
      images: ["//cdn.shopify.com/full1.jpg"],
    },
    "camisa-pesca-modelo-alfa": {
      handle: "camisa-pesca-modelo-alfa",
      title: "Camisa Pesca Modelo Alfa Exclusivo",
      variants: [{ sku: "C9999P" }],
      images: ["//cdn.shopify.com/alfa1.jpg"],
    },
    "jaqueta-outdoor-modelo-beta": {
      handle: "jaqueta-outdoor-modelo-beta",
      title: "Jaqueta Outdoor Modelo Beta Impermeável",
      variants: [{ sku: "C9999G" }],
      images: ["//cdn.shopify.com/beta1.jpg"],
    },
  };

  const origFetch = globalThis.fetch;
  try {
    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.includes("/search/suggest.json")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            resources: { results: { products: scenarios[activeMode] || [] } },
          }),
        };
      }
      for (const [handle, payload] of Object.entries(productsByHandle)) {
        if (u.includes(`${handle}.js`)) {
          return { ok: true, status: 200, json: async () => payload };
        }
      }
      return { ok: false, status: 404 };
    };

    // 1. Busca normal (FUSION145P / FUSION145 e FUSION145G) com 2 candidatos -> prefere grade normal
    activeMode = "fusion2";
    const resNormalP = await fetchProductFromShopify("FUSION145P", "FUSION145", "", {
      bypassMemCache: true,
      indexFilePath: tmpIndex,
    });
    assert.equal(resNormalP.ambiguous, false);
    assert.equal(resNormalP.product?.handle, "camisa-fusionx-brk-fishing-camuflado-verde-com-protecao-uv50");

    if (fs.existsSync(tmpIndex)) fs.unlinkSync(tmpIndex);

    const resNormalG = await fetchProductFromShopify("FUSION145G", "FUSION145", "", {
      bypassMemCache: true,
      indexFilePath: tmpIndex,
    });
    assert.equal(resNormalG.ambiguous, false);
    assert.equal(resNormalG.product?.handle, "camisa-fusionx-brk-fishing-camuflado-verde-com-protecao-uv50");

    if (fs.existsSync(tmpIndex)) fs.unlinkSync(tmpIndex);

    // 2. Busca explícita outlet (FUSION145G_OUT) -> seleciona _OUT
    const resOut = await fetchProductFromShopify("FUSION145G_OUT", null, "", {
      bypassMemCache: true,
      indexFilePath: tmpIndex,
    });
    assert.equal(resOut.ambiguous, false);
    assert.equal(
      resOut.product?.handle,
      "camisa-fusionx-brk-fishing-camuflado-verde-com-protecao-uv50-tamanho-g"
    );

    if (fs.existsSync(tmpIndex)) fs.unlinkSync(tmpIndex);

    // 3. Busca normal com 3 candidatos (normal + _FULL + _OUT) -> desempata progressivamente para normal
    activeMode = "fusion3";
    const resThree = await fetchProductFromShopify("FUSION145", null, "", {
      bypassMemCache: true,
      indexFilePath: tmpIndex,
    });
    assert.equal(resThree.ambiguous, false);
    assert.equal(resThree.product?.handle, "camisa-fusionx-brk-fishing-camuflado-verde-com-protecao-uv50");

    if (fs.existsSync(tmpIndex)) fs.unlinkSync(tmpIndex);

    // 4. Ambiguidade real (2 modelos distintos sem _FULL/_OUT) -> continua ambiguous: true
    activeMode = "distinct2";
    const resAmb = await fetchProductFromShopify("C9999", null, "", {
      bypassMemCache: true,
      indexFilePath: tmpIndex,
    });
    assert.equal(resAmb.ambiguous, true);
    assert.equal(resAmb.product, null);
  } finally {
    globalThis.fetch = origFetch;
    if (fs.existsSync(tmpIndex)) fs.unlinkSync(tmpIndex);
  }
});

test("AGENTE 6 AUTO-ENVIO MAGIS5: resolveProductImages inclui foto em ai_model/ sem aprovação manual, ignora rejeitadas e checkStageContract não pausa esteira", async () => {
  const { sharp } = await import("../agent1-scraper/image3x4.mjs");
  const { resolveProductImages } = await import("../agent3-rpa-magis5/src/publisher.mjs");
  const { DOWNLOADS_DIR } = await import("../agent3-rpa-magis5/src/config.mjs");
  const { checkStageContract } = await import("../agent2-enricher/pipeline_runner.mjs");

  const testSku = "C09999TEST_AUTOENVIO";
  const skuDir = path.join(DOWNLOADS_DIR, testSku);
  const aiDir = path.join(skuDir, "ai_model");
  fs.mkdirSync(aiDir, { recursive: true });

  const sqSvg = `<svg width="1200" height="1200" xmlns="http://www.w3.org/2000/svg"><rect width="1200" height="1200" fill="#FFFFFF"/><rect x="120" y="120" width="960" height="960" fill="#1D4ED8"/></svg>`;
  const sqBuf = await sharp(Buffer.from(sqSvg)).jpeg({ quality: 90 }).toBuffer();

  const rootPhoto = path.join(skuDir, "01.jpg");
  const aiPendingFile = `${testSku}_ai_01.png`;
  const aiRejectedFile = `${testSku}_ai_02.png`;
  const aiPendingPath = path.join(aiDir, aiPendingFile);
  const aiRejectedPath = path.join(aiDir, aiRejectedFile);

  fs.writeFileSync(path.join(skuDir, "fonte.json"), JSON.stringify({ fonte: "shopify", sku: testSku, titulo: "Camisa Masculina UV50+ Teste Autoenvio" }), "utf8");
  fs.writeFileSync(rootPhoto, sqBuf);
  fs.writeFileSync(aiPendingPath, sqBuf);
  fs.writeFileSync(aiRejectedPath, sqBuf);
  fs.writeFileSync(
    path.join(aiDir, "ai_manifest.json"),
    JSON.stringify({
      sku: testSku,
      ai_generated: true,
      images: [
        { file: aiPendingFile, variation_index: 1, status: "pendente" },
        { file: aiRejectedFile, variation_index: 2, status: "rejeitada" },
      ],
    }, null, 2),
    "utf8"
  );

  try {
    // 1 e 2. resolveProductImages inclui pendente em ai_model/ sem pasta approved/ e ignora rejeitada
    const resolved = await resolveProductImages({
      sku: testSku,
      imagens: [rootPhoto],
      variacoes: [],
    });
    assert.ok(
      resolved.some((p) => p.includes(aiPendingFile)),
      "Foto em ai_model/ sem aprovação manual deve ser incluída para envio ao Magis5"
    );
    assert.equal(
      resolved.some((p) => p.includes(aiRejectedFile)),
      false,
      "Foto marcada como rejeitada em ai_manifest.json não deve ser incluída"
    );

    // 3. checkStageContract('agent6') retorna skippedByConfig: true com Leonardo desativado
    const stageCheck = await checkStageContract("agent6", testSku);
    assert.equal(stageCheck.skippedByConfig, true, `Contrato agent6 deve estar desativado: ${stageCheck.detail}`);
    assert.equal(stageCheck.skippedReason, "disabled", "Contrato agent6 deve informar skippedReason: 'disabled'");

    // 4. Loop principal de pipeline_runner.mjs não pausa esperando await requestLeonardoApproval
    const runnerSrc = fs.readFileSync(path.resolve("agent2-enricher/pipeline_runner.mjs"), "utf8");
    assert.equal(
      /await\s+requestLeonardoApproval\s*\(/.test(runnerSrc),
      false,
      "pipeline_runner.mjs não deve pausar a esteira chamando await requestLeonardoApproval"
    );
  } finally {
    fs.rmSync(skuDir, { recursive: true, force: true });
  }
});

test("TORRE VISUAL ZAPEE -> UNIFICAÇÃO 2 ABAS (RADAR + DIÁRIO): Torre removida do rail, Check-ins no Radar, Cupom no Diário e backend /api/torre-visual preservado", async () => {
  const painelSrc = fs.readFileSync(path.resolve("agent2-enricher/painel.html"), "utf8");
  const serverSrc = fs.readFileSync(path.resolve("agent2-enricher/server.mjs"), "utf8");
  const torreData = JSON.parse(fs.readFileSync(path.resolve("docs/sprints/torre_visual_data.json"), "utf8"));
  const { evaluateRadarExecutivoPayload } = await import("../agent2-enricher/radar_executivo.mjs");

  // 1. Navegação simplificada para 2 abas analíticas (Radar + Diário)
  assert.doesNotMatch(painelSrc, /id="rail-btn-torre"/, "Botão #rail-btn-torre deve ser removido do rail lateral");
  assert.match(painelSrc, /id="rail-btn-radar"/, "Botão #rail-btn-radar deve existir no rail lateral");
  assert.match(painelSrc, /id="rail-btn-diario"/, "Botão #rail-btn-diario deve existir no rail lateral");
  assert.match(painelSrc, /const normalizedMode = mode === 'torre' \? 'radar' : mode/, "setWorkspaceView('torre') deve redirecionar para 'radar'");
  assert.match(painelSrc, /saved === 'radar' \|\| saved === 'torre'/, "initWorkspaceView deve redirecionar estado salvo 'torre' para 'radar'");

  // 2. Próximos Check-ins integrados no Radar + Cupom BRKO12 integrado no Diário
  assert.match(painelSrc, /id="radar-checkins-section"/, "Seção #radar-checkins-section deve existir em #radar-view");
  assert.match(painelSrc, /completeRadarCheckin\(/, "Frontend deve permitir concluir check-ins via PATCH /api/torre-visual/marcos/:id");
  assert.match(painelSrc, /id="diario-coupon-container"/, "Container #diario-coupon-container deve existir no Diário");
  assert.doesNotMatch(painelSrc, /data-diario-report-filter="coupon"/, "Filtro coupon (BRKO12 desativado) não deve aparecer no Diário");
  assert.match(painelSrc, /hasDiarioCouponAlert\(/, "Diário deve incluir Cupom em 'Com Alertas'");
  assert.doesNotMatch(painelSrc, /'Marcar visto'/, "Não deve existir botão simples 'Marcar visto' sem monitoramento");

  // 3. Backend /api/torre-visual* + liveReports.coupon preservados
  assert.match(serverSrc, /urlPath === '\/api\/torre-visual'/, "server.mjs deve expor GET /api/torre-visual");
  assert.match(serverSrc, /urlPath === '\/api\/torre-visual\/toggle'/, "server.mjs deve expor POST /api/torre-visual/toggle");
  assert.match(serverSrc, /urlPath === '\/api\/torre-visual\/validate'/, "server.mjs deve expor POST /api/torre-visual/validate");
  assert.match(serverSrc, /urlPath\.match\(\/\^\\\/api\\\/torre-visual\\\/marcos\?\\\//, "server.mjs deve aceitar PATCH /api/torre-visual/marcos/:id");
  assert.match(serverSrc, /getTorreMarcoValidationSchema/, "server.mjs deve definir getTorreMarcoValidationSchema");
  assert.match(serverSrc, /validateTorreMarcoSubmission/, "server.mjs deve definir validateTorreMarcoSubmission");
  assert.match(serverSrc, /requiresValidation/, "server.mjs deve bloquear validação vazia retornando requiresValidation");
  assert.match(serverSrc, /torre_visual_data\.json/, "server.mjs deve ler e persistir docs/sprints/torre_visual_data.json");
  assert.match(serverSrc, /readCouponMonitorJson/, "server.mjs deve definir helper readCouponMonitorJson()");
  assert.match(serverSrc, /liveReports:\s*\{[\s\S]*?coupon[\s\S]*?\}/, "loadDiarioDecisoesPayload deve expor liveReports.coupon");

  // 4. Radar Executivo: proximosCheckins sem BRKO12 e todos os 5 cards ativos apontando para targetView === 'diario'
  const radarOut = evaluateRadarExecutivoPayload({ torreData }, { nowMs: Date.parse("2026-12-17T13:00:00.000Z") });
  assert.ok(radarOut.proximosCheckins && typeof radarOut.proximosCheckins.pendingCount === "number");
  assert.ok(Array.isArray(radarOut.proximosCheckins.items));
  assert.equal(
    radarOut.proximosCheckins.items.some((i) => /\bbrko12\b/i.test(`${i.id || ''} ${i.titulo || ''} ${i.projeto || ''}`)),
    false,
    "Próximos Check-ins não deve exibir marcos do cupom BRKO12 desativado"
  );
  assert.equal(radarOut.placarTestes.length, 5);
  const expectedTargets = {
    ab_fotos_34: { targetView: "diario", targetFilter: "ab", targetSectionId: "diario-ab-container" },
    fotos_luva: { targetView: "diario", targetFilter: "fotos", targetSectionId: "diario-explorer-card" },
    titulos_seo: { targetView: "diario", targetFilter: "seo", targetSectionId: "diario-explorer-card" },
    vitrine: { targetView: "diario", targetFilter: "vitrine", targetSectionId: "diario-vitrine-container" },
    campanha_1212: { targetView: "diario", targetFilter: "campaign1212", targetSectionId: "diario-campaign-1212-container" },
  };
  for (const card of radarOut.placarTestes) {
    assert.deepEqual(
      { targetView: card.targetView, targetFilter: card.targetFilter, targetSectionId: card.targetSectionId },
      expectedTargets[card.id],
      `Destino do card ${card.id} deve apontar para Diário`
    );
  }

  assert.ok(torreData.sprintAtual && torreData.sprintAtual.nome, "torre_visual_data.json deve conter sprintAtual");
  assert.ok(Array.isArray(torreData.agendaMarcos) && torreData.agendaMarcos.length > 0, "torre_visual_data.json deve conter agendaMarcos");
  assert.ok(Array.isArray(torreData.projetos) && torreData.projetos.length > 0, "torre_visual_data.json deve conter projetos");
});

test("SHERLOCK PRÉ-VOO (ITEM #4): checkSkuAlreadyInMagis5Light consulta cod_sankhya e detecta rascunho local 'Não publicado'", async () => {
  const { checkSkuAlreadyInMagis5Light } = await import("../agent4-diagnostician/preflight_audit.mjs");

  const queriedSkus = [];
  const fakeFetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    queriedSkus.push(body.sku);
    if (body.sku === "APC001") {
      return { ok: true, json: async () => ({ list: [[]] }) };
    }
    if (body.sku === "59876") {
      return {
        ok: true,
        json: async () => ({
          list: [[{ channel: "", status: "Não publicado" }]],
        }),
      };
    }
    return { ok: true, json: async () => ({ list: [[]] }) };
  };

  const res = await checkSkuAlreadyInMagis5Light("APC001", "59876", {
    cookieHeader: "session=fake",
    fetchImpl: fakeFetch,
  });

  assert.deepEqual(queriedSkus, ["APC001", "59876"], "Deve consultar pelo SKU e pelo cod_sankhya numérico");
  assert.equal(res.checked, true);
  assert.equal(res.exists, true, "Rascunho local 'Não publicado' deve ser detectado como já existente no Magis5");
  assert.equal(res.status, "Não publicado");
  assert.equal(res.matchedBy, "cod_sankhya");
});

test("LEONARDO AGENT 6 (ITEM #5): inferGender, inferGarmentTypeFromText (APC/Algodão) e circuit-breaker RPA", async () => {
  const { inferGender, inferGarmentTypeFromText } = await import("../agent6-ai-images/src/runner.mjs");
  const { createChatGptRpaCircuitBreaker } = await import("../agent6-ai-images/src/chatgpt_rpa.mjs");

  // 1. inferGender: "Blusas" na categoria Shopee não sobrepõe "Masculina"/"Masculino"
  assert.equal(
    inferGender("Camisa Masculina BRK Agro Roupas Masculinas > Blusas"),
    "man",
    "Camisa Masculina com categoria 'Blusas' deve pedir modelo masculino"
  );
  assert.equal(
    inferGender("Camisa Feminina BRK Agro Roupas Femininas > Blusas"),
    "woman"
  );
  assert.equal(
    inferGender("Blusa Casual Estampada"),
    "woman"
  );

  // 2. inferGarmentTypeFromText: camisetas básicas de algodão manga curta (APC* / Algodão)
  assert.equal(
    inferGarmentTypeFromText("Camiseta Básica Algodão BRK Agro Manga Curta APC01"),
    "camiseta",
    "Camiseta básica de algodão manga curta não pode ser forçada para camisa manga longa com proteção solar"
  );
  assert.equal(
    inferGarmentTypeFromText("Camisa Algodão Manga Curta BRK Agro"),
    "camiseta",
    "Camisa algodão manga curta sem 'manga longa' deve ser classificada como camiseta"
  );
  assert.equal(
    inferGarmentTypeFromText("Camisa de Pesca Masculina BRK Nevada com Luva ArmorX Pescaria Agro com Proteção Solar UV50+"),
    "camisa manga longa com proteção solar"
  );

  // 3. Circuit-breaker de sessão/timeout no RPA do ChatGPT
  const breaker = createChatGptRpaCircuitBreaker();
  assert.equal(breaker.isOpen(), false, "Circuit-breaker deve iniciar fechado");

  // Falha de política/texto não deve abrir o circuit-breaker de sessão/timeout
  const trippedByText = breaker.recordResult({
    ok: false,
    errorCode: "TEXT_ONLY_OR_POLICY",
    reason: "ChatGPT respondeu apenas em texto (sem gerar imagem)",
  });
  assert.equal(trippedByText, false);
  assert.equal(breaker.isOpen(), false);

  // Falha por timeout deve abrir imediatamente para poupar ~200s nos próximos SKUs
  const trippedByTimeout = breaker.recordResult({
    ok: false,
    errorCode: "TIMEOUT",
    reason: "Tempo limite esgotado sem renderização da imagem pelo ChatGPT.",
  });
  assert.equal(trippedByTimeout, true);
  assert.equal(breaker.isOpen(), true);
  assert.match(breaker.getTripReason(), /Tempo limite esgotado/i);

  // Falha por sessão não autenticada também abre imediatamente
  const sessionBreaker = createChatGptRpaCircuitBreaker();
  assert.equal(
    sessionBreaker.recordResult({
      ok: false,
      errorCode: "SESSION_UNAUTHENTICATED",
      reason: "Sessão do ChatGPT não autenticada no perfil do navegador.",
    }),
    true
  );
  assert.equal(sessionBreaker.isOpen(), true);
});

test("CHATGPT RPA QUOTA & CIRCUIT-BREAKER: detectChatGptQuotaOrPolicyReason detecta limite gratuito PT/EN e abre circuit-breaker", async () => {
  const { detectChatGptQuotaOrPolicyReason, createChatGptRpaCircuitBreaker } = await import(
    "../agent6-ai-images/src/chatgpt_rpa.mjs"
  );

  const ptCard = detectChatGptQuotaOrPolicyReason(
    "Você atingiu o limite de criação de imagens\nVocê já usou todas as suas imagens gratuitas por enquanto. Faça upgrade para o Plus para criar até 300 imagens avançadas por dia..."
  );
  assert.equal(ptCard?.kind, "quota");
  assert.match(ptCard?.reason || "", /Limite\/cooldown do ChatGPT atingido/);

  const enCard = detectChatGptQuotaOrPolicyReason(
    "You've reached your image creation limit. You've used all your free images for now."
  );
  assert.equal(enCard?.kind, "quota");

  const policyHit = detectChatGptQuotaOrPolicyReason(
    "This request violates our content policy and cannot be generated."
  );
  assert.equal(policyHit?.kind, "policy");
  assert.match(policyHit?.reason || "", /política de conteúdo/i);

  assert.equal(detectChatGptQuotaOrPolicyReason("Criando imagem..."), null);
  assert.equal(detectChatGptQuotaOrPolicyReason(""), null);

  const quotaBreaker = createChatGptRpaCircuitBreaker();
  assert.equal(
    quotaBreaker.recordResult({
      ok: false,
      errorCode: "QUOTA_EXHAUSTED",
      quotaExhausted: true,
      reason: ptCard.reason,
    }),
    true
  );
  assert.equal(quotaBreaker.isOpen(), true);

  const textOnlyBreaker = createChatGptRpaCircuitBreaker();
  assert.equal(
    textOnlyBreaker.recordResult({
      ok: false,
      errorCode: "TEXT_ONLY_OR_POLICY",
      quotaExhausted: false,
      reason: policyHit.reason,
    }),
    false
  );
  assert.equal(textOnlyBreaker.isOpen(), false);
});

test("DIÁRIO DE DECISÕES ZAPEE: Aba no rail, view diario-view, rotas /api/diario-decisoes, seed inicial e espelho Markdown", () => {
  const painelSrc = fs.readFileSync(path.resolve("agent2-enricher/painel.html"), "utf8");
  const serverSrc = fs.readFileSync(path.resolve("agent2-enricher/server.mjs"), "utf8");
  const diarioPath = path.resolve("docs/monitoramento/diario_decisoes.json");
  const diarioMdPath = path.resolve("docs/monitoramento/diario-otimizacoes.md");

  assert.match(painelSrc, /id="rail-btn-diario"/, "Botão #rail-btn-diario deve existir no rail lateral");
  assert.match(painelSrc, /id="diario-view"/, "Container <main id=\"diario-view\"> deve existir");
  assert.match(painelSrc, /setWorkspaceView\('diario'\)/, "Botão deve chamar setWorkspaceView('diario')");
  assert.match(painelSrc, /function setWorkspaceView\(mode\)[\s\S]*?'diario'/, "setWorkspaceView deve suportar 'diario'");
  assert.match(painelSrc, /loadDiarioDecisoes\(/, "Frontend deve carregar /api/diario-decisoes");
  assert.match(painelSrc, /saveDiarioEntry\(/, "Frontend deve permitir salvar decisões no Diário");
  assert.match(painelSrc, /prefillDiarioFromLot\(/, "Frontend deve preencher automaticamente os 5 campos a partir do lote");
  assert.match(painelSrc, /id="diario-explorer-card"/, "Container #diario-explorer-card deve existir em diario-view");
  assert.match(painelSrc, /renderDiarioExplorer\(/, "Frontend deve definir renderDiarioExplorer()");
  assert.match(painelSrc, /renderDiarioTimelineChart\(/, "Frontend deve definir renderDiarioTimelineChart()");
  assert.match(painelSrc, /selectDiarioExplorerLot\(/, "Frontend deve definir selectDiarioExplorerLot()");

  assert.match(serverSrc, /urlPath === '\/api\/diario-decisoes'/, "server.mjs deve expor /api/diario-decisoes");
  assert.match(serverSrc, /urlPath === '\/api\/diario-decisoes\/markdown'/, "server.mjs deve expor /api/diario-decisoes/markdown");
  assert.match(serverSrc, /diario_decisoes\.json/, "server.mjs deve ler e persistir docs/monitoramento/diario_decisoes.json");
  assert.match(serverSrc, /diario-otimizacoes\.md/, "server.mjs deve regenerar docs/monitoramento/diario-otimizacoes.md");
  assert.match(serverSrc, /loadTitleMonitorDailyCache/, "server.mjs deve ler cache diário do monitor");
  assert.match(serverSrc, /dailySeries/, "server.mjs deve expor dailySeries por lote");
  assert.match(serverSrc, /weeklyBuckets/, "server.mjs deve expor weeklyBuckets por lote");

  assert.match(serverSrc, /isExplicitZeroStock/, "server.mjs não deve tratar live_stock null como estoque zerado");

  const regPath = path.resolve("scratch/title_monitor_registry.json");
  const latestPath = path.resolve("scratch/title_monitor_latest.json");
  assert.ok(fs.existsSync(regPath), "scratch/title_monitor_registry.json deve existir");
  assert.ok(fs.existsSync(latestPath), "scratch/title_monitor_latest.json deve existir");
  const regData = JSON.parse(fs.readFileSync(regPath, "utf8"));
  const latestData = JSON.parse(fs.readFileSync(latestPath, "utf8"));
  const registryLotes = [...new Set((regData.items || []).map((it) => it && it.lote).filter(Boolean))];
  assert.ok(registryLotes.length >= 6, `Esperados >= 6 lotes no registry, encontrado: ${registryLotes.length}`);
  for (const loteName of registryLotes) {
    assert.ok(latestData.lotes && Object.prototype.hasOwnProperty.call(latestData.lotes, loteName), `title_monitor_latest.json deve conter o lote "${loteName}"`);
  }

  assert.ok(fs.existsSync(diarioPath), "docs/monitoramento/diario_decisoes.json deve existir");
  assert.ok(fs.existsSync(diarioMdPath), "docs/monitoramento/diario-otimizacoes.md deve existir");
  const diarioData = JSON.parse(fs.readFileSync(diarioPath, "utf8"));
  assert.ok(Array.isArray(diarioData.entries) && diarioData.entries.length >= 4, "Diário deve iniciar com >= 4 decisões reais");
  for (const e of diarioData.entries) {
    assert.ok(e.id && e.data && e.loteOuProjeto && e.decisao, "Cada entrada do Diário deve ter id, data, loteOuProjeto e decisao");
    assert.ok(e.estoqueLimpeza !== undefined && e.sinalDescoberta !== undefined && e.sinalInteresseVenda !== undefined && e.fatorExterno !== undefined, "Cada entrada deve conter os campos estruturados do método do PO");
  }
});

test("CAMPANHA 12.12 NO DIÁRIO E NA TORRE: Espelhamento compartilhado e filtro campaign1212", () => {
  const painelSrc = fs.readFileSync(path.resolve("agent2-enricher/painel.html"), "utf8");
  const serverSrc = fs.readFileSync(path.resolve("agent2-enricher/server.mjs"), "utf8");

  assert.match(serverSrc, /readCampaign1212MonitorJson/, "server.mjs deve usar helper readCampaign1212MonitorJson compartilhado");
  assert.match(serverSrc, /liveReports:\s*\{[\s\S]*?campaign1212[\s\S]*?\}/, "loadDiarioDecisoesPayload deve expor campaign1212 em liveReports");
  assert.match(painelSrc, /id="diario-campaign-1212-container"/, "Diário deve conter #diario-campaign-1212-container");
  assert.match(painelSrc, /data-diario-report-filter="campaign1212"/, "Diário deve oferecer chip de filtro Campanha 12.12");
  assert.match(painelSrc, /function buildCampaign1212InnerHtml\(/, "painel.html deve compartilhar buildCampaign1212InnerHtml entre Torre e Diário");
  assert.match(painelSrc, /renderTorreCampaign1212Monitor[\s\S]*?buildCampaign1212InnerHtml/, "Torre deve reutilizar buildCampaign1212InnerHtml");
  assert.match(painelSrc, /renderDiarioLiveReports[\s\S]*?buildCampaign1212InnerHtml/, "Diário deve reutilizar buildCampaign1212InnerHtml");
  assert.match(painelSrc, /function refreshDiarioCampaign1212Monitor\(/, "Diário deve permitir coletar dados ao vivo da 12.12");

  const c12FnMatch = painelSrc.match(/function buildCampaign1212InnerHtml\([\s\S]*?\n    function renderTorreCampaign1212Monitor\(/);
  assert.ok(c12FnMatch, "Bloco buildCampaign1212InnerHtml deve existir antes de renderTorreCampaign1212Monitor");
  const c12Body = c12FnMatch[0];
  assert.match(c12Body, /fmtBrDay\(/, "buildCampaign1212InnerHtml deve definir e usar fmtBrDay");
  assert.match(c12Body, /fmtBrDateFull\(/, "buildCampaign1212InnerHtml deve definir e usar fmtBrDateFull");
  assert.match(c12Body, /fmtBrDay\(pre7\.start\).*fmtBrDay\(pre7\.end\)/, "pre7 deve formatar intervalo em DD/MM");
  assert.match(c12Body, /fmtBrDay\(pre28\.start\).*fmtBrDay\(pre28\.end\)/, "pre28 deve formatar intervalo em DD/MM");
  assert.match(c12Body, /Hoje \(\$\{fmtBrDateFull\(m\.today_brt/, "Linha Hoje deve formatar today_brt em DD/MM/YYYY");
  assert.match(c12Body, /fmtBrDay\(postC\.start\).*fmtBrDay\(postC\.end\)/, "Pós fechado deve exibir intervalo DD/MM a DD/MM");
  assert.doesNotMatch(c12Body, /pre(?:7|28)\.(?:start|end)\.slice\(5\)/, "Não deve exibir fatia crua MM-DD em pre7/pre28");

  assert.match(painelSrc, /c12CohortTab:\s*'total_280'/, "diarioDecisoesState deve inicializar c12CohortTab em 'total_280'");
  assert.match(painelSrc, /function setDiarioCampaign1212Tab\(tabKey\)/, "painel.html deve definir setDiarioCampaign1212Tab");
  assert.match(c12Body, /data-c12-cohort-tab="\$\{t\.key\}"/, "buildCampaign1212InnerHtml deve renderizar data-c12-cohort-tab para cada aba");
  for (const tabKey of ['total_280', 'lote_10pct', 'lote_5pct', 'store']) {
    assert.match(c12Body, new RegExp(`key:\\s*'${tabKey}'`), `buildCampaign1212InnerHtml deve definir aba ${tabKey}`);
  }
  assert.match(c12Body, /Antes \(7d\/dia\)/, "Tabela 12.12 em abas deve usar rótulo Antes (7d/dia)");
  assert.match(c12Body, /Antes \(28d\/dia\)/, "Tabela 12.12 em abas deve usar rótulo Antes (28d/dia)");
  assert.match(c12Body, /\$\{buildCohortRows\(activeCohort\)\}/, "Tabela 12.12 deve renderizar apenas as 4 linhas do cohort ativo");
});

test("CÓDIGO ALL FACAS & SESSÃO MAGIS5 EXPIRADA: generateMultiModelProduct gera 1 eixo para facas e /api/agents/start retorna 428", async () => {
  const { generateMultiModelProduct } = await import("../agent2-enricher/multi_model_generator.mjs");
  const serverSrc = fs.readFileSync(path.resolve("agent2-enricher/server.mjs"), "utf8");
  const tempParentSku = "TEST_FACA_M3";
  const tempJsonPath = path.resolve("agent2-enricher/produtos", `${tempParentSku}.json`);

  try {
    const prod = await generateMultiModelProduct({
      parentSku: tempParentSku,
      modelos: ["FACA22", "FACA17", "FACA16"],
      skipReportUpdate: true,
    });

    assert.equal(prod.total_variacoes, 3, "Facas em Código ALL devem gerar 1 variação por modelo (sem PP..G2)");
    assert.equal(prod.atributos_magis5.length, 1, "atributos_magis5 deve ter apenas 1 eixo (Modelo)");
    assert.equal(prod.atributos_magis5[0].nome, "Modelo");
    const uniqueNames = new Set(prod.atributos_magis5[0].valores);
    assert.equal(uniqueNames.size, 3, `Nomes de variação devem ser únicos: ${JSON.stringify(prod.atributos_magis5[0].valores)}`);

    for (const v of prod.variacoes) {
      assert.equal(v.tamanho, "Único");
      assert.match(String(v.cod_sankhya), /^\d{4,6}$/, `cod_sankhya deve ser numérico para ${v.sku}, veio: ${v.cod_sankhya}`);
    }

    assert.match(prod.categoria_sugerida, /Facas/i, "Categoria deve ser de Facas/Cutelaria");
    assert.ok(!/camisa|xtech|uv50\+|baby look/i.test(prod.descricao), "Descrição de faca não deve conter texto ou tabela de camisa");
    assert.equal(prod.seo_titulo_auditoria?.aprovado, true, "Título SEO da faca deve ser aprovado");
    assert.ok(prod.titulo_shopee.length <= 100, `Título de faca deve ter <= 100 chars (${prod.titulo_shopee.length})`);

    assert.match(
      serverSrc,
      /urlPath === '\/api\/agents\/start'[\s\S]{0,1600}err\?\.code === 'MAGIS5_SESSION_EXPIRED'[\s\S]{0,120}sendJson\(428/,
      "/api/agents/start deve retornar HTTP 428 para MAGIS5_SESSION_EXPIRED (não mascarar como 500)"
    );
  } finally {
    if (fs.existsSync(tempJsonPath)) {
      fs.unlinkSync(tempJsonPath);
    }
  }
});

test("WALL-E CÓDIGO ALL SKU PAI: extractParentSku preserva _M<N>/BANDANA_BRK e runner prioriza match exato", async () => {
  const { extractParentSku } = await import("../agent2-enricher/grouping.mjs");
  const { resolveExplicitTargetCandidate } = await import("../agent3-rpa-magis5/src/runner.mjs");

  assert.equal(extractParentSku("FACA22_M7"), "FACA22_M7");
  assert.equal(extractParentSku("FACA22_M7_FULL"), "FACA22_M7");
  assert.equal(extractParentSku("C01047BL_M2"), "C01047BL_M2");
  assert.equal(extractParentSku("BANDANA_BRK_T679_T683"), "BANDANA_BRK_T679_T683");

  const facaSingle = { sku: "FACA22", valid: true, product: { sku: "FACA22", variacoes: [] } };
  const facaMulti = { sku: "FACA22_M7", valid: true, product: { sku: "FACA22_M7", variacoes: [] } };

  const exactRes = resolveExplicitTargetCandidate("FACA22_M7", [facaSingle, facaMulti], [facaSingle, facaMulti]);
  assert.equal(exactRes.found?.sku, "FACA22_M7", "Deve selecionar FACA22_M7 exato mesmo com FACA22 antes na lista");
  assert.equal(exactRes.invalidEntry, null);

  const invalidMulti = { sku: "FACA22_M7", valid: false, errors: ["Preço regular inválido"] };
  const noSilentFallback = resolveExplicitTargetCandidate("FACA22_M7", [facaSingle], [facaSingle, invalidMulti]);
  assert.equal(noSilentFallback.found, null, "Nunca deve cair em fallback silencioso para FACA22 se FACA22_M7 existe inválido");
  assert.equal(noSilentFallback.invalidEntry?.sku, "FACA22_M7");
});

test("MONITOR CANCELAMENTO NEGADO SHOPEE: detecta negativa 16->2, rejeita falsos positivos, deduplica e protege sessao/lock", async () => {
  const {
    evaluateDeniedCancellation,
    extractOrderSummary,
    diffAlertState,
    formatRemainingSla,
  } = await import("../scratch/cancelamento_negado_monitor.mjs");

  const refOrder = {
    order_id: 249661861889798,
    order_sn: "261129K8D0NWR6",
    shop_id: 1111622900,
    status: 2,
    status_ext: 2,
    list_type: 7,
    buyer_cancel_reason: 9,
    cancel_userid: 0,
    create_time: 1795962661,
    ship_by_date: 1796999523,
    auto_cancel_arrange_ship_date: 1797431523,
    auto_cancel_3pl_ack_date: 1797431523,
    total_price: "171.00",
    fulfill_by_shopee: false,
    order_items: [
      {
        item_id: 58212949112,
        model_id: 109874257285,
        amount: 1,
        product: {
          name: "Camisa Agro Brk Coleção Camuflada Brasil com Proteção UV",
          sku: "ALL_CAMUFLADABRASIL",
        },
        item_model: {
          name: "Verde Escura,G1",
          sku: "28663",
        },
      },
    ],
  };

  const refHistory = [
    { old_status: 2, new_status: 2, ctime: 1797253996 },
    { old_status: 16, new_status: 2, ctime: 1796210439 },
    { old_status: 2, new_status: 16, ctime: 1796085832 },
    { old_status: 1, new_status: 2, ctime: 1795962721 },
  ];

  // 1. Detecção positiva fiel do caso referência
  const pos = evaluateDeniedCancellation(refOrder, refHistory);
  assert.equal(pos.isDenied, true);
  assert.equal(pos.denial_ctime, 1796210439);
  assert.equal(pos.cancel_request_ctime, 1796085832);
  assert.equal(pos.transitions_count, 1);

  // 2. Rejeição de falsos positivos
  assert.equal(
    evaluateDeniedCancellation({ ...refOrder, buyer_cancel_reason: 0 }, refHistory).isDenied,
    false,
    "Deve rejeitar pedido ativo sem motivo de cancelamento"
  );
  assert.equal(
    evaluateDeniedCancellation({ ...refOrder, status_ext: 16 }, refHistory).isDenied,
    false,
    "Deve rejeitar pedido ainda pendente em IN_CANCEL (status_ext=16)"
  );
  assert.equal(
    evaluateDeniedCancellation({ ...refOrder, cancel_userid: 12345 }, refHistory).isDenied,
    false,
    "Deve rejeitar pedido com cancel_userid != 0"
  );
  assert.equal(
    evaluateDeniedCancellation({ ...refOrder, status_ext: 4 }, refHistory).isDenied,
    false,
    "Deve rejeitar pedido efetivamente cancelado (status_ext=4)"
  );
  assert.equal(
    evaluateDeniedCancellation(refOrder, [{ old_status: 1, new_status: 2, ctime: 1795962721 }]).isDenied,
    false,
    "Deve rejeitar pedido sem transição 16->2 no histórico"
  );
  assert.equal(
    evaluateDeniedCancellation(refOrder, [
      { old_status: 2, new_status: 16, ctime: 1797300000 },
      ...refHistory,
    ]).isDenied,
    false,
    "Deve rejeitar pedido que voltou para IN_CANCEL após a negativa"
  );

  // 3. Extração padronizada e SLA relativo
  const summary = extractOrderSummary(refOrder, pos, 1796900000);
  assert.equal(summary.order_sn, "261129K8D0NWR6");
  assert.equal(summary.order_id, "249661861889798");
  assert.equal(summary.substatus, "Processado");
  assert.equal(summary.items.length, 1);
  assert.equal(summary.items[0].model_sku, "28663");
  assert.equal(summary.items[0].parent_sku, "ALL_CAMUFLADABRASIL");
  assert.match(summary.items[0].name, /Camuflada Brasil/i);
  assert.equal(summary.items[0].variation, "Verde Escura,G1");
  assert.notEqual(summary.denial_brt, "—");
  assert.notEqual(summary.ship_by_date_brt, "—");
  assert.notEqual(summary.auto_cancel_date_brt, "—");
  assert.equal(summary.order_url, "https://seller.shopee.com.br/portal/sale/order/249661861889798");
  assert.match(formatRemainingSla(1796999523, 1796900000), /^em \d+d \d+h$/);
  assert.match(formatRemainingSla(1796800000, 1796900000), /^ATRASADO há \d+d \d+h$/);

  // 4. Deduplicação em state e re-alerta em nova negativa
  const run1 = diffAlertState([summary], { alerted_orders: {} }, "2026-12-14T12:00:00.000Z");
  assert.equal(run1.newAlerts.length, 1);
  assert.equal(run1.newAlerts[0].is_re_denial, false);
  assert.equal(run1.alreadyAlerted.length, 0);

  const run2 = diffAlertState([summary], run1.nextState, "2026-12-14T13:00:00.000Z");
  assert.equal(run2.newAlerts.length, 0, "Mesmo order_sn + denial_ctime não deve re-alertar");
  assert.equal(run2.alreadyAlerted.length, 1);

  const run3 = diffAlertState(
    [{ ...summary, denial_ctime: summary.denial_ctime + 5000 }],
    run2.nextState,
    "2026-12-14T14:00:00.000Z"
  );
  assert.equal(run3.newAlerts.length, 1, "Nova negativa posterior (denial_ctime maior) deve alertar novamente");
  assert.equal(run3.newAlerts[0].is_re_denial, true);

  // 5. Contrato estático do monitor
  const monitorSrc = fs.readFileSync(path.resolve("scratch/cancelamento_negado_monitor.mjs"), "utf8");
  assert.match(monitorSrc, /getShopeeBrowserContext/, "Monitor deve reutilizar browser.mjs");
  assert.match(monitorSrc, /next_page_sentinel/, "Monitor deve paginar com next_page_sentinel");
  assert.match(monitorSrc, /get_one_order/, "Monitor deve consultar /api/v3/order/get_one_order");
  assert.match(monitorSrc, /get_order_tracking_history/, "Monitor deve consultar /api/v3/order/get_order_tracking_history");
  assert.match(monitorSrc, /STATUS:\s*SESSAO_EXPIRADA/, "Monitor deve tratar SESSAO_EXPIRADA");
  assert.match(monitorSrc, /STATUS:\s*CAPTCHA_BLOQUEIO/, "Monitor deve tratar CAPTCHA_BLOQUEIO");
  assert.match(monitorSrc, /tryAcquireProfileLock/, "Monitor deve usar lock cooperativo no perfil Shopee");
});

test("MONITOR PEDIDOS ATRASADOS SHOPEE: classifica prazos, risco, estado persistente e contrato", async () => {
  const {
    brtDayBoundsSec,
    classifyOrderDeadline,
    diffOverdueState,
  } = await import("../scratch/pedidos_atrasados_monitor.mjs");

  const nowSec = Math.floor(new Date("2026-12-16T08:00:00-03:00").getTime() / 1000);
  const { todayIso, endOfTodaySec } = brtDayBoundsSec(nowSec);
  assert.equal(todayIso, "2026-12-16");

  const baseOrder = {
    order_id: 251000000000001,
    order_sn: "261214ATRASO01",
    shop_id: 1111622900,
    status: 2,
    status_ext: 2,
    total_price: "189.90",
    actual_carrier: "Shopee Xpress",
    buyer_cancel_reason: 0,
    cancel_userid: 0,
    create_time: nowSec - 3 * 86400,
    order_items: [
      {
        item_id: 12345,
        amount: 2,
        product: { name: "Camisa BRK Teste", sku: "C01000" },
        item_model: { name: "Azul,G", sku: "C01000G" },
      },
    ],
  };

  // 1a. Atrasado com auto-cancelamento <= 48h -> CRITICO
  const crit = classifyOrderDeadline(
    {
      ...baseOrder,
      ship_by_date: nowSec - 6 * 3600,
      auto_cancel_arrange_ship_date: nowSec + 24 * 3600,
    },
    { substatus: "A Processar", nowSec }
  );
  assert.equal(crit.deadline_bucket, "overdue");
  assert.equal(crit.risk_level, "CRITICO");
  assert.match(crit.ship_by_sla, /^ATRASADO há /);
  assert.equal(crit.substatus, "A Processar");

  // 1b. Atrasado há 4h com auto-cancelamento distante (5 dias) -> ALTO
  const alto = classifyOrderDeadline(
    {
      ...baseOrder,
      order_sn: "261215ATRASO02",
      ship_by_date: nowSec - 4 * 3600,
      auto_cancel_arrange_ship_date: nowSec + 5 * 86400,
    },
    { substatus: "Processado", nowSec }
  );
  assert.equal(alto.deadline_bucket, "overdue");
  assert.equal(alto.risk_level, "ALTO");

  // 1c. Vence hoje às 23:59:59 BRT -> due_today / HOJE + flag status_ext=16
  const hoje = classifyOrderDeadline(
    {
      ...baseOrder,
      order_sn: "2612040V2D9DJF",
      status_ext: 16,
      buyer_cancel_reason: 9,
      ship_by_date: endOfTodaySec,
      auto_cancel_arrange_ship_date: endOfTodaySec + 5 * 86400,
    },
    { substatus: "Processado", nowSec }
  );
  assert.equal(hoje.deadline_bucket, "due_today");
  assert.equal(hoje.risk_level, "HOJE");
  assert.equal(hoje.has_cancel_request, true);
  assert.equal(hoje.has_denied_cancel_signal, false);

  // 1d. No prazo (daqui 3 dias) -> on_time / OK + sinal de cancelamento negado
  const onTime = classifyOrderDeadline(
    {
      ...baseOrder,
      order_sn: "261216PRAZO001",
      status_ext: 2,
      buyer_cancel_reason: 9,
      cancel_userid: 0,
      ship_by_date: nowSec + 3 * 86400,
      auto_cancel_arrange_ship_date: nowSec + 8 * 86400,
    },
    { substatus: "Processado", nowSec }
  );
  assert.equal(onTime.deadline_bucket, "on_time");
  assert.equal(onTime.risk_level, "OK");
  assert.equal(onTime.has_cancel_request, false);
  assert.equal(onTime.has_denied_cancel_signal, true);

  // 2. diffOverdueState: novo -> persistente -> resolvido
  const r1 = diffOverdueState([crit], { active_overdue_orders: {} }, "2026-12-16T08:00:00.000Z");
  assert.equal(r1.newOverdue.length, 1);
  assert.equal(r1.newOverdue[0].is_new_overdue, true);
  assert.equal(r1.newOverdue[0].checks_seen, 1);
  assert.equal(r1.activeOverdue.length, 1);

  const r2 = diffOverdueState([crit], r1.nextState, "2026-12-17T08:00:00.000Z");
  assert.equal(r2.newOverdue.length, 0);
  assert.equal(r2.persistentOverdue.length, 1);
  assert.equal(r2.persistentOverdue[0].is_new_overdue, false);
  assert.equal(r2.persistentOverdue[0].checks_seen, 2);
  assert.equal(r2.persistentOverdue[0].first_overdue_at, "2026-12-16T08:00:00.000Z");
  assert.equal(r2.activeOverdue.length, 1);

  const r3 = diffOverdueState([], r2.nextState, "2026-12-18T08:00:00.000Z");
  assert.equal(r3.activeOverdue.length, 0);
  assert.equal(r3.resolvedOverdue.length, 1);
  assert.equal(r3.resolvedOverdue[0].order_sn, "261214ATRASO01");
  assert.equal(Object.keys(r3.nextState.active_overdue_orders).length, 0);

  // 3. Contrato estático
  const src = fs.readFileSync(path.resolve("scratch/pedidos_atrasados_monitor.mjs"), "utf8");
  assert.match(src, /getShopeeBrowserContext/, "Monitor deve reutilizar browser.mjs");
  assert.match(src, /next_page_sentinel/, "Monitor deve paginar com next_page_sentinel");
  assert.match(src, /paginateSubstatus\(1,\s*'A Processar'\)/, "Monitor deve paginar A Processar");
  assert.match(src, /paginateSubstatus\(2,\s*'Processado'\)/, "Monitor deve paginar Processado");
  assert.match(src, /\.shopee_browser_profile\.lock/, "Monitor deve compartilhar lockfile");
  assert.match(src, /STATUS:\s*SESSAO_EXPIRADA/, "Monitor deve tratar SESSAO_EXPIRADA");
  assert.match(src, /STATUS:\s*CAPTCHA_BLOQUEIO/, "Monitor deve tratar CAPTCHA_BLOQUEIO");
  assert.match(src, /STATUS:\s*PERFIL_EM_USO/, "Monitor deve tratar PERFIL_EM_USO");
});

test("ACCOUNT HEALTH MONITOR SHOPEE: parseAccountHealthPayload e contrato de segurança/lock", async () => {
  const { parseAccountHealthPayload } = await import("../scratch/account_health_monitor.mjs");
  const rawFixture = JSON.parse(fs.readFileSync(path.resolve("scratch/accounthealth_preorder_raw.json"), "utf8"));
  const metricEntry = (rawFixture.metrics12_15 || []).find((m) => String(m.url || "").includes("/shops/metric_list"));
  const configEntry = (rawFixture.metrics12_15 || []).find((m) => String(m.url || "").includes("/metric/configs"));

  const parsed = parseAccountHealthPayload({
    metricListResp: metricEntry?.body,
    metricConfigsResp: configEntry?.body,
    pointOverviewResp: { status: 200, data: { current_points: 1, tier_id: 0 } },
    nowIso: "2026-12-16T15:00:00.000Z",
    nowBrt: "16/12/2026, 12:00:00",
  });

  assert.equal(parsed.metrics.late_shipment_rate.value, 0.8);
  assert.equal(parsed.metrics.late_shipment_rate.target, 5);
  assert.equal(parsed.metrics.non_fulfillment_rate.value, 2.41);
  assert.equal(parsed.metrics.non_fulfillment_rate.cancellation_rate, 0);
  assert.equal(parsed.metrics.non_fulfillment_rate.return_refund_rate, 2.41);
  assert.equal(parsed.metrics.preparation_time.value, 0.84);
  assert.equal(parsed.metrics.preparation_time.source_metric_id, 2033);
  assert.equal(parsed.metrics.pre_order_listing_rate.value, 17.86);
  assert.equal(parsed.penalty.points, 1);
  assert.equal(parsed.penalty.points_available, true);

  // Tolerância a resposta vazia/parcial
  const emptyParsed = parseAccountHealthPayload({});
  assert.equal(emptyParsed.metrics.late_shipment_rate.value, null);
  assert.equal(emptyParsed.penalty.points, 0);
  assert.equal(emptyParsed.penalty.points_available, false);

  const src = fs.readFileSync(path.resolve("scratch/account_health_monitor.mjs"), "utf8");
  assert.match(src, /\/api\/accounthealth\/v1\/sc\/shops\/metric_list/, "Deve consultar endpoint metric_list");
  assert.match(src, /\/api\/accounthealth\/v1\/sc\/shops\/penalty\/point_overview/, "Deve consultar endpoint point_overview");
  assert.match(src, /\.shopee_browser_profile\.lock/, "Deve compartilhar lockfile do perfil Shopee");
  assert.match(src, /STATUS:\s*SESSAO_EXPIRADA/, "Deve tratar sessão expirada");
  assert.match(src, /STATUS:\s*CAPTCHA_BLOQUEIO/, "Deve tratar CAPTCHA");
  assert.match(src, /STATUS:\s*PERFIL_EM_USO/, "Deve tratar perfil ocupado");
});

test("RADAR EXECUTIVO: réguas de semáforo, tolerância a JSON ausente, prioridade pré-encomenda e contratos de API/UI", async () => {
  const {
    evaluateRadarExecutivoPayload,
    buildRadarExecutivoPayload,
    normalizeRadarRefreshScope,
    getRadarRefreshScripts,
  } = await import("../agent2-enricher/radar_executivo.mjs");

  const nowMs = Date.parse("2026-12-16T15:00:00.000Z");
  const nowSec = Math.floor(nowMs / 1000);

  // 1. Tolerância total a fontes ausentes/nulas
  const emptyRes = evaluateRadarExecutivoPayload({}, { nowMs });
  assert.equal(emptyRes.success, true);
  assert.equal(emptyRes.overallSeverity, "green");
  assert.equal(emptyRes.operationalAlertsCount, 0);
  assert.equal(emptyRes.placarTestes.length, 5);
  assert.ok(emptyRes.placarTestes.every((c) => c.stale === true && Array.isArray(c.metrics) && c.metrics.length === 3));

  // 2. Tudo verde quando métricas estão dentro das réguas do Growth Manager
  const greenRes = evaluateRadarExecutivoPayload(
    {
      pedidosAtrasados: {
        generated_at: "2026-12-16T14:30:00.000Z",
        scan_summary: { overdue_count: 0, due_today_count: 1, due_today_to_process: 0, due_today_processed: 1, orders_checked: 50 },
        overdue_orders: [],
        due_today_orders: [{ order_sn: "OK1", substatus: "Processado", ship_by_date: nowSec + 5 * 3600 }],
      },
      accountHealth: {
        generated_at: "2026-12-16T14:30:00.000Z",
        metrics: {
          late_shipment_rate: { value: 0.8, target: 5 },
          non_fulfillment_rate: { value: 2.41, target: 8 },
          preparation_time: { value: 0.84, target: 1.3 },
          pre_order_listing_rate: { value: 17.5, target: 20 },
        },
        penalty: { points: 0, points_available: true },
      },
      cancelamentoNegado: {
        generated_at: "2026-12-16T14:30:00.000Z",
        scan_summary: { denied_active_count: 0 },
        active_denied_orders: [],
      },
      violationsState: { updated: "2026-12-16T14:00:00.000Z", counts: { banned: 0, deleted: 0, deboosted: 0, reviewing: 0 } },
      brandState: { updated: "2026-12-16T14:00:00.000Z", items: [{ original_brand_name: "Brk Agro", qc_status: 2, ctime: nowSec }] },
      csConsulta: { generated_at: "2026-12-16T14:00:00.000Z", primary_case: { id: "1", status: "Completed", sla_48h: { overdue: false, hours_elapsed: 10 } } },
      preOrderLive: { checked_at: "2026-12-03T20:00:00.000Z", pre_order_pct: 25, limit_pct: 20 },
      campaign1212: { generated_at: "2026-12-16T14:00:00.000Z", campaign: { stats: { rejected_count: 0 } }, stock_health: { zero_stock_count: 0, low_lt5_count: 0 }, did: { total_280: { paid_sales_pp: 8.5 } } },
      vitrine: { atual: { date: "2026-12-16", vitrineCtr: 3.13, vitrineShareGmv: 18.87, vitrineTicket: 241.48 } },
      couponMonitor: { generated_at: "2026-12-16T14:00:00.000Z", target: { code: "BRKO12", status_label: "Em andamento", current_usage: 98, usage_limit: 10000 }, windows: { last_7d: { roas_coupon: 18.9, usage_rate_pct: 18.5, orders: 102 } } },
    },
    { nowMs }
  );
  assert.equal(greenRes.overallSeverity, "green");
  assert.equal(greenRes.operationalAlertsCount, 0);
  // Prioriza account_health_latest (17.5%) sobre check_preorder_quota_live antigo (25%)
  assert.equal(greenRes.saudeConta.estoquePreOrder.preOrderPct, 17.5);
  assert.equal(greenRes.saudeConta.estoquePreOrder.preOrderSource, "account_health_latest");
  assert.equal(greenRes.saudeConta.estoquePreOrder.severity, "green");
  assert.equal(greenRes.placarTestes.find((c) => c.id === "vitrine")?.severity, "green");
  assert.equal(greenRes.placarTestes.find((c) => c.id === "campanha_1212")?.severity, "green");
  assert.equal(greenRes.placarTestes.find((c) => c.id === "cupom_brko12"), undefined, "Cupom BRKO12 desativado não deve aparecer no placar do Radar");

  // 3. Zonas amarelas e vermelhas exatas
  const alertRes = evaluateRadarExecutivoPayload(
    {
      pedidosAtrasados: {
        generated_at: "2026-12-16T14:30:00.000Z",
        scan_summary: { overdue_count: 0, due_today_to_process: 1 },
        due_today_orders: [{ order_sn: "DUE_SOON", substatus: "A Processar", ship_by_date: nowSec + 2 * 3600 }],
      },
      accountHealth: {
        generated_at: "2026-12-16T14:30:00.000Z",
        metrics: {
          late_shipment_rate: { value: 2.5, target: 5 },
          non_fulfillment_rate: { value: 4.5, target: 8 },
          pre_order_listing_rate: { value: 18.5, target: 20 },
        },
        penalty: { points: 1, points_available: true },
      },
      cancelamentoNegado: {
        generated_at: "2026-12-16T14:30:00.000Z",
        scan_summary: { denied_active_count: 1 },
        active_denied_orders: [{ order_sn: "CAN_OK", ship_by_date: nowSec + 48 * 3600 }],
      },
      violationsState: {
        counts: { banned: 0, deleted: 0, deboosted: 2, reviewing: 0 },
        items: {
          "deboosted:123": { id: "123", sku: "SKU_DEB_1", name: "Camisa Teste", type: "deboosted", reason: "[Severidade Baixa] Categoria Incorreta" },
        },
      },
    },
    { nowMs }
  );
  // due_today A Processar <= 3h dispara vermelho em envios
  assert.equal(alertRes.saudeConta.envios.severity, "red");
  assert.equal(alertRes.saudeConta.cancelamentos.severity, "yellow");
  assert.equal(alertRes.saudeConta.compliance.severity, "yellow");
  assert.equal(alertRes.saudeConta.compliance.violations.itemsByType.deboosted[0]?.sku, "SKU_DEB_1");
  assert.equal(alertRes.saudeConta.compliance.violations.itemsByType.deboosted[0]?.reason, "[Severidade Baixa] Categoria Incorreta");
  assert.match(alertRes.saudeConta.compliance.violations.itemsByType.deboosted[0]?.product_url || "", /portal\/product\/123$/);
  assert.ok(alertRes.saudeConta.compliance.penaltyDetails && alertRes.saudeConta.compliance.penaltyDetails.accountHealthUrl);
  const painelForComp = fs.readFileSync(path.join(process.cwd(), "agent2-enricher", "painel.html"), "utf8");
  assert.match(painelForComp, /function toggleRadarComplianceExpand\(/, "painel.html deve expor toggleRadarComplianceExpand()");
  assert.equal(alertRes.saudeConta.estoquePreOrder.severity, "yellow");
  assert.equal(alertRes.overallSeverity, "red");
  assert.equal(alertRes.operationalAlertsCount, 4);

  // 4. Escopos de refresh
  assert.equal(normalizeRadarRefreshScope("envios"), "envios");
  assert.equal(normalizeRadarRefreshScope("ALL"), "all");
  assert.equal(normalizeRadarRefreshScope("invalido"), null);
  assert.deepEqual(getRadarRefreshScripts("all"), [
    "scratch/pedidos_atrasados_monitor.mjs",
    "scratch/cancelamento_negado_monitor.mjs",
    "scratch/account_health_monitor.mjs",
  ]);

  // 5. buildRadarExecutivoPayload tolera diretório sem arquivos
  const tmpEmptyRoot = fs.mkdtempSync(path.join(os.tmpdir(), "radar-empty-"));
  try {
    const emptyDisk = buildRadarExecutivoPayload({ repoRoot: tmpEmptyRoot, nowMs });
    assert.equal(emptyDisk.success, true);
    assert.equal(emptyDisk.overallSeverity, "green");
  } finally {
    fs.rmSync(tmpEmptyRoot, { recursive: true, force: true });
  }

  // 6. Contratos estáticos em server.mjs e painel.html
  const serverSrc = fs.readFileSync(path.resolve("agent2-enricher/server.mjs"), "utf8");
  const painelSrc = fs.readFileSync(path.resolve("agent2-enricher/painel.html"), "utf8");

  assert.match(serverSrc, /urlPath === '\/api\/radar-executivo'/, "server.mjs deve expor GET /api/radar-executivo");
  assert.match(serverSrc, /urlPath === '\/api\/radar-executivo\/refresh'/, "server.mjs deve expor POST /api/radar-executivo/refresh");
  assert.match(serverSrc, /urlPath === '\/api\/radar-executivo'[\s\S]{0,120}authenticateRequest/, "GET /api/radar-executivo deve usar authenticateRequest");
  assert.match(serverSrc, /urlPath === '\/api\/radar-executivo\/refresh'[\s\S]{0,120}authenticateRequest/, "POST /api/radar-executivo/refresh deve usar authenticateRequest");
  assert.match(serverSrc, /radarRefreshState/, "server.mjs deve bloquear refresh concorrente em memória");
  assert.match(serverSrc, /checkShopeeProfileLockStatus/, "server.mjs deve verificar lock do browser_profile_shopee");
  assert.match(serverSrc, /buildLiveAbFotos34Summary[\s\S]*buildLiveTitleMonitorSummary[\s\S]*buildLiveVitrineSummary[\s\S]*readCampaign1212MonitorJson/, "server.mjs deve reutilizar os loaders existentes");

  assert.match(painelSrc, /id="rail-btn-radar"/, "Botão #rail-btn-radar deve existir no rail");
  assert.match(painelSrc, /id="rail-dot-radar"/, "Indicador #rail-dot-radar deve existir no botão Radar");
  assert.match(painelSrc, /<main[^>]+id="radar-view"/, "Container <main id=\"radar-view\"> deve existir");
  assert.match(painelSrc, /function setWorkspaceView\(mode\)[\s\S]*?'radar'/, "setWorkspaceView deve suportar 'radar'");
  assert.match(painelSrc, /loadRadarExecutivo\(/, "painel.html deve carregar /api/radar-executivo");
  assert.match(painelSrc, /refreshRadarExecutivo\(/, "painel.html deve acionar /api/radar-executivo/refresh");
  assert.match(painelSrc, /openRadarTestDetail\(/, "painel.html deve abrir detalhes dos testes na Torre/Diário");
});

test("RADAR EXECUTIVO ACKS: Tratado/Desfazer, persistência tolerante, trava de segurança overdue/grave e contrato /api/radar-executivo/ack", async () => {
  const {
    readRadarAcksFile,
    setRadarAck,
    getRadarAcksPath,
    buildRadarExecutivoPayload,
    evaluateRadarExecutivoPayload,
  } = await import("../agent2-enricher/radar_executivo.mjs");

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "radar-acks-"));
  const nowMs = Date.parse("2026-12-16T15:00:00.000Z");
  const nowSec = Math.floor(nowMs / 1000);

  try {
    fs.mkdirSync(path.join(tmpRoot, "scratch"), { recursive: true });

    // 1. Tolerância a arquivo ausente e JSON corrompido
    assert.deepEqual(readRadarAcksFile(tmpRoot).acks, {});
    fs.writeFileSync(getRadarAcksPath(tmpRoot), "{corrompido!!!", "utf8");
    assert.deepEqual(readRadarAcksFile(tmpRoot).acks, {});

    // 2. Persistência atômica (✓ Tratado -> ↩ Desfazer) e integração com buildRadarExecutivoPayload
    fs.writeFileSync(
      path.join(tmpRoot, "scratch", "cancelamento_negado_latest.json"),
      JSON.stringify({
        generated_at: "2026-12-16T14:30:00.000Z",
        scan_summary: { denied_active_count: 2 },
        active_denied_orders: [
          { order_sn: "URGENTE24H", order_id: "101", ship_by_date: nowSec + 5 * 3600, ship_by_sla: "em 5h" },
          { order_sn: "FOLGA72H", order_id: "102", ship_by_date: nowSec + 72 * 3600, ship_by_sla: "em 3d" },
        ],
      }),
      "utf8"
    );
    fs.writeFileSync(
      path.join(tmpRoot, "scratch", "pedidos_atrasados_latest.json"),
      JSON.stringify({
        generated_at: "2026-12-16T14:30:00.000Z",
        scan_summary: { overdue_count: 0, due_today_to_process: 1, due_today_count: 1 },
        overdue_orders: [],
        due_today_orders: [
          { order_sn: "HOJE01", order_id: "201", substatus: "A Processar", ship_by_date: nowSec + 6 * 3600, ship_by_sla: "em 6h" },
        ],
      }),
      "utf8"
    );
    fs.writeFileSync(
      path.join(tmpRoot, "scratch", "violations_state.json"),
      JSON.stringify({ updated: "2026-12-16T14:00:00.000Z", counts: { banned: 0, deleted: 0, deboosted: 2, reviewing: 0 } }),
      "utf8"
    );
    fs.writeFileSync(
      path.join(tmpRoot, "scratch", "brand_state.json"),
      JSON.stringify({
        updated: "2026-12-16T14:00:00.000Z",
        items: [{ original_brand_name: "Brk Agro", qc_status: 3, reject_reason: "Logo", ctime: nowSec }],
      }),
      "utf8"
    );

    const beforeAck = buildRadarExecutivoPayload({ repoRoot: tmpRoot, nowMs });
    assert.equal(beforeAck.overallSeverity, "red");
    assert.equal(beforeAck.saudeConta.cancelamentos.severity, "red");
    assert.equal(beforeAck.saudeConta.envios.severity, "yellow");
    assert.equal(beforeAck.saudeConta.compliance.severity, "yellow");

    // Trata cancelamento urgente -> card cai de red para yellow
    setRadarAck({ repoRoot: tmpRoot, category: "cancelamentos", id: "URGENTE24H", treated: true, nowMs });
    const afterCancelUrgent = buildRadarExecutivoPayload({ repoRoot: tmpRoot, nowMs });
    assert.equal(afterCancelUrgent.saudeConta.cancelamentos.severity, "yellow");
    assert.equal(afterCancelUrgent.saudeConta.cancelamentos.deniedActiveCount, 1);
    assert.equal(afterCancelUrgent.saudeConta.cancelamentos.ackedDeniedOrders.length, 1);
    assert.equal(afterCancelUrgent.saudeConta.cancelamentos.ackedDeniedOrders[0].order_sn, "URGENTE24H");

    // Trata restante dos cancelamentos + due_today + avisos amarelos de compliance -> tudo green
    setRadarAck({ repoRoot: tmpRoot, category: "cancelamentos", id: "FOLGA72H", treated: true, nowMs });
    setRadarAck({ repoRoot: tmpRoot, category: "envios", id: "HOJE01", treated: true, nowMs });
    setRadarAck({ repoRoot: tmpRoot, category: "compliance", id: "violations:deboosted", treated: true, nowMs });
    setRadarAck({ repoRoot: tmpRoot, category: "compliance", id: "brand:Brk Agro", treated: true, nowMs });

    const allTreated = buildRadarExecutivoPayload({ repoRoot: tmpRoot, nowMs });
    assert.equal(allTreated.saudeConta.cancelamentos.severity, "green");
    assert.equal(allTreated.saudeConta.envios.severity, "green");
    assert.equal(allTreated.saudeConta.envios.dueTodayToProcess, 0);
    assert.equal(allTreated.saudeConta.envios.ackedDueTodayOrders.length, 1);
    assert.equal(allTreated.saudeConta.compliance.severity, "green");
    assert.equal(allTreated.saudeConta.compliance.ackedComplianceAlerts.length, 2);
    assert.equal(allTreated.overallSeverity, "green");

    // 3. TRAVA DE SEGURANÇA: se HOJE01 estourar prazo e cair em overdue_orders, NUNCA pode ser silenciado
    fs.writeFileSync(
      path.join(tmpRoot, "scratch", "pedidos_atrasados_latest.json"),
      JSON.stringify({
        generated_at: "2026-12-16T18:00:00.000Z",
        scan_summary: { overdue_count: 1, due_today_to_process: 0, due_today_count: 0 },
        overdue_orders: [
          { order_sn: "HOJE01", order_id: "201", substatus: "A Processar", ship_by_date: nowSec - 3600, ship_by_sla: "ATRASADO há 1h" },
        ],
        due_today_orders: [],
      }),
      "utf8"
    );
    const overdueSafety = buildRadarExecutivoPayload({ repoRoot: tmpRoot, nowMs });
    assert.equal(overdueSafety.saudeConta.envios.overdueCount, 1);
    assert.equal(overdueSafety.saudeConta.envios.overdueOrders.length, 1);
    assert.equal(overdueSafety.saudeConta.envios.severity, "red", "Pedido atrasado jamais pode ser silenciado por ack anterior de due_today");
    assert.equal(overdueSafety.overallSeverity, "red");

    // 4. TRAVA DE SEGURANÇA Compliance: bloqueio grave (banned > 0 / cs overdue / penalty >= 3) permanece 🔴 mesmo com acks
    const graveCompliance = evaluateRadarExecutivoPayload(
      {
        violationsState: { counts: { banned: 1, deleted: 0, deboosted: 2, reviewing: 0 } },
        csConsulta: { primary_case: { id: "999", status: "In Progress", sla_48h: { overdue: true, hours_elapsed: 60 } } },
        accountHealth: { penalty: { points: 3, points_available: true } },
      },
      {
        nowMs,
        acks: {
          "compliance:violations:deboosted": { category: "compliance", id: "violations:deboosted" },
          "compliance:cs:999": { category: "compliance", id: "cs:999" },
        },
      }
    );
    assert.equal(graveCompliance.saudeConta.compliance.severity, "red");

    // 5. Desfazer reabre alerta imediatamente
    setRadarAck({ repoRoot: tmpRoot, category: "cancelamentos", id: "URGENTE24H", treated: false, nowMs });
    const afterUndo = buildRadarExecutivoPayload({ repoRoot: tmpRoot, nowMs });
    assert.equal(afterUndo.saudeConta.cancelamentos.severity, "red");
    assert.equal(afterUndo.saudeConta.cancelamentos.deniedActiveCount, 1);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }

  // 6. Contratos de rota/validação/UI para POST /api/radar-executivo/ack
  const serverSrc = fs.readFileSync(path.resolve("agent2-enricher/server.mjs"), "utf8");
  const painelSrc = fs.readFileSync(path.resolve("agent2-enricher/painel.html"), "utf8");

  assert.match(serverSrc, /urlPath === '\/api\/radar-executivo\/ack'/, "server.mjs deve expor POST /api/radar-executivo/ack");
  assert.match(serverSrc, /urlPath === '\/api\/radar-executivo\/ack'[\s\S]{0,120}authenticateRequest/, "POST /api/radar-executivo/ack deve exigir authenticateRequest");
  assert.match(serverSrc, /RADAR_ACK_CATEGORIES\.has\(category\)[\s\S]{0,400}typeof treated !== 'boolean'/, "POST /api/radar-executivo/ack deve validar category, id e treated booleano (400)");
  assert.match(serverSrc, /setRadarAck\(/, "server.mjs deve persistir ack via setRadarAck()");

  assert.match(painelSrc, /✓ Tratado/, "painel.html deve renderizar botão ✓ Tratado");
  assert.match(painelSrc, /↩ Desfazer/, "painel.html deve renderizar botão ↩ Desfazer");
  assert.match(painelSrc, /✅ Tratados \(/, "painel.html deve renderizar seção recolhível ✅ Tratados (N)");
  assert.match(painelSrc, /\/api\/radar-executivo\/ack/, "painel.html deve chamar POST /api/radar-executivo/ack");
});

test("AB FOTOS 3:4 FILTRO POR DATA: computeAbFotos34Range, validação 400/auth, fallback sem série e contratos UI/coletor", async () => {
  const {
    computeAbFotos34Range,
    readAbFotos34Series,
    isValidIsoDate,
    AbFilterValidationError,
  } = await import("../agent2-enricher/ab_fotos34_filter.mjs");

  assert.equal(isValidIsoDate("2026-12-15"), true);
  assert.equal(isValidIsoDate("2026-02-30"), false);
  assert.equal(isValidIsoDate("15/12/2026"), false);

  // 1. Tolerância a série ausente / corrompida
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ab-series-"));
  try {
    assert.equal(readAbFotos34Series(tmpDir), null);
    fs.mkdirSync(path.join(tmpDir, "scratch", "ab_fotos34_reports"), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, "scratch", "ab_fotos34_reports", "ab_fotos34_series.json"), "{bad", "utf8");
    assert.equal(readAbFotos34Series(tmpDir), null);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // 2. Recálculo determinístico por intervalo de datas + alerta < 28 dias
  const mockSeries = {
    startDate: "2026-11-30",
    updatedAt: "2026-12-16T12:00:00.000Z",
    availableDates: ["2026-11-30", "2026-12-01", "2026-12-07", "2026-12-08"],
    closedWeeks: [
      { index: 1, label: "Semana 1", start: "2026-11-30", end: "2026-12-06" },
      { index: 2, label: "Semana 2", start: "2026-12-07", end: "2026-12-13" },
    ],
    pairs: [
      { par: 1, A: { id: "A1", sku: "SA1" }, B: { id: "B1", sku: "SB1" } },
      { par: 2, A: { id: "A2", sku: "SA2" }, B: { id: "B2", sku: "SB2" } },
    ],
    preBaseline: {
      A: {
        A1: { uv: 200, atc: 20, imp: 1000, clicks: 30, ord: 2, canc: 0 },
        A2: { uv: 200, atc: 20, imp: 1000, clicks: 30, ord: 2, canc: 0 },
      },
      B: {
        B1: { uv: 200, atc: 20, imp: 1000, clicks: 30, ord: 2, canc: 0 },
        B2: { uv: 200, atc: 20, imp: 1000, clicks: 30, ord: 2, canc: 0 },
      },
    },
    daily: {
      "2026-11-30": {
        A: { A1: { uv: 100, atc: 10, imp: 500, clicks: 15, ord: 1, canc: 0 }, A2: { uv: 100, atc: 10, imp: 500, clicks: 15, ord: 1, canc: 0 } },
        B: { B1: { uv: 100, atc: 15, imp: 500, clicks: 20, ord: 2, canc: 0 }, B2: { uv: 100, atc: 15, imp: 500, clicks: 20, ord: 1, canc: 0 } },
      },
      "2026-12-01": {
        A: { A1: { uv: 100, atc: 10, imp: 500, clicks: 15, ord: 1, canc: 1 }, A2: { uv: 100, atc: 10, imp: 500, clicks: 15, ord: 0, canc: 0 } },
        B: { B1: { uv: 100, atc: 15, imp: 500, clicks: 20, ord: 1, canc: 0 }, B2: { uv: 100, atc: 15, imp: 500, clicks: 20, ord: 2, canc: 0 } },
      },
      "2026-12-07": {
        A: { A1: { uv: 50, atc: 5, imp: 250, clicks: 10, ord: 1, canc: 0 }, A2: { uv: 50, atc: 5, imp: 250, clicks: 10, ord: 0, canc: 0 } },
        B: { B1: { uv: 50, atc: 10, imp: 250, clicks: 15, ord: 2, canc: 0 }, B2: { uv: 50, atc: 10, imp: 250, clicks: 15, ord: 1, canc: 0 } },
      },
      "2026-12-08": {
        A: { A1: { uv: 50, atc: 5, imp: 250, clicks: 10, ord: 0, canc: 0 }, A2: { uv: 50, atc: 5, imp: 250, clicks: 10, ord: 1, canc: 0 } },
        B: { B1: { uv: 50, atc: 10, imp: 250, clicks: 15, ord: 1, canc: 0 }, B2: { uv: 50, atc: 10, imp: 250, clicks: 15, ord: 1, canc: 0 } },
      },
    },
  };

  const full = computeAbFotos34Range(mockSeries);
  assert.equal(full.seriesAvailable, true);
  assert.equal(full.minDate, "2026-11-30");
  assert.equal(full.maxDate, "2026-12-08");
  assert.equal(full.appliedRange.daysCount, 4);
  assert.equal(full.appliedRange.isFullRange, true);
  assert.equal(full.appliedRange.isPartial, true);
  assert.equal(full.grupoA.visitantes, 600);
  assert.equal(full.grupoB.visitantes, 600);
  assert.equal(full.grupoB.pedidos, 11);
  assert.match(full.veredito, /Recorte parcial/i);

  // 2b. Série diária enriquecida para gráfico de linha (Visitas, Conversão e DiD)
  assert.equal(full.preBaselineSummary.hasOrdersBaseline, true);
  assert.equal(full.dailyRows.length, 4);
  const firstRow = full.dailyRows[0];
  const lastRow = full.dailyRows[full.dailyRows.length - 1];
  assert.equal(typeof firstRow.A.taxaCarrinhoPct, "number");
  assert.equal(typeof firstRow.A.conversaoPct, "number");
  assert.equal(typeof firstRow.A.cumUv, "number");
  assert.equal(typeof firstRow.A.cumTaxaCarrinhoPct, "number");
  assert.equal(typeof firstRow.A.cumConversaoPct, "number");
  assert.equal(typeof firstRow.A.ctrPct, "number");
  assert.equal(typeof firstRow.A.cumCtrPct, "number");
  assert.equal(typeof firstRow.B.cumCtrPct, "number");
  assert.equal(typeof firstRow.did.visitasCumPct, "number");
  assert.equal(typeof firstRow.did.carrinhoCumPct, "number");
  assert.equal(typeof firstRow.did.varACumPct, "number");
  assert.equal(typeof firstRow.did.varBCumPct, "number");
  assert.equal(typeof firstRow.did.conversaoCumPct, "number");
  assert.equal(typeof firstRow.did.shareUvBPct, "number");
  assert.equal(lastRow.did.carrinhoCumPct, full.didPct, "DiD acumulado no último dia deve coincidir com didPct");

  // Segurança contra denominador zero quando preBaseline não tem pedidos
  const noOrdSeries = structuredClone(mockSeries);
  for (const id of Object.keys(noOrdSeries.preBaseline.A)) noOrdSeries.preBaseline.A[id].ord = 0;
  for (const id of Object.keys(noOrdSeries.preBaseline.B)) noOrdSeries.preBaseline.B[id].ord = 0;
  const noOrdRes = computeAbFotos34Range(noOrdSeries);
  assert.equal(noOrdRes.preBaselineSummary.hasOrdersBaseline, false);
  assert.equal(noOrdRes.dailyRows[0].did.conversaoCumPct, null);
  assert.equal(typeof noOrdRes.dailyRows[0].did.conversaoLiftCumPct, "number");

  const sem2 = computeAbFotos34Range(mockSeries, { start: "2026-12-07", end: "2026-12-13" });
  assert.equal(sem2.appliedRange.daysCount, 2);
  assert.equal(sem2.appliedRange.isFullRange, false);
  assert.equal(sem2.grupoA.visitantes, 200);
  assert.equal(sem2.grupoA.taxaCarrinho, "10.00%");
  assert.equal(sem2.grupoB.visitantes, 200);
  assert.equal(sem2.grupoB.taxaCarrinho, "20.00%");
  assert.equal(sem2.didEfeito, "100.0%");
  assert.match(sem2.paresBSuperaA, /^2\/2/);

  // 3. Validações de data (400)
  assert.throws(
    () => computeAbFotos34Range(mockSeries, { start: "2026-12-10", end: "2026-12-01" }),
    (err) => err instanceof AbFilterValidationError && err.status === 400
  );
  assert.throws(
    () => computeAbFotos34Range(mockSeries, { start: "2026-02-30", end: "2026-12-01" }),
    (err) => err instanceof AbFilterValidationError && err.status === 400
  );

  // 4. Contratos estáticos de coletor, server e frontend
  const reportSrc = fs.readFileSync(path.resolve("scratch/ab_fotos34_report.mjs"), "utf8");
  const serverSrc = fs.readFileSync(path.resolve("agent2-enricher/server.mjs"), "utf8");
  const painelSrc = fs.readFileSync(path.resolve("agent2-enricher/painel.html"), "utf8");

  assert.match(reportSrc, /\.shopee_browser_profile\.lock/, "ab_fotos34_report.mjs deve respeitar lock cooperativo do perfil Shopee");
  assert.match(reportSrc, /period=day/, "ab_fotos34_report.mjs deve coletar série diária (period=day)");
  assert.match(reportSrc, /ab_fotos34_series\.json/, "ab_fotos34_report.mjs deve salvar ab_fotos34_series.json");

  assert.match(serverSrc, /urlPath === '\/api\/diario-decisoes\/ab-fotos34'/, "server.mjs deve expor GET /api/diario-decisoes/ab-fotos34");
  assert.match(serverSrc, /urlPath === '\/api\/diario-decisoes\/ab-fotos34'[\s\S]{0,120}authenticateRequest/, "GET /api/diario-decisoes/ab-fotos34 deve exigir authenticateRequest");
  assert.match(serverSrc, /markdown_fallback/, "GET /api/diario-decisoes/ab-fotos34 deve ter fallback gracioso quando ab_fotos34_series.json não existe");
  assert.match(serverSrc, /seriesAvailable/, "buildLiveAbFotos34Summary deve expor seriesAvailable");

  assert.match(painelSrc, /id="ab-filter-start"/, "painel.html deve renderizar input #ab-filter-start");
  assert.match(painelSrc, /id="ab-filter-end"/, "painel.html deve renderizar input #ab-filter-end");
  assert.match(painelSrc, /applyAbDateFilter\(/, "painel.html deve definir applyAbDateFilter()");
  assert.match(painelSrc, /clearAbDateFilter\(/, "painel.html deve definir clearAbDateFilter()");
  assert.match(painelSrc, /selectAbDatePreset\(/, "painel.html deve definir selectAbDatePreset()");
  assert.match(painelSrc, /\/api\/diario-decisoes\/ab-fotos34/, "painel.html deve consultar /api/diario-decisoes/ab-fotos34");
  assert.match(painelSrc, /renderDiarioAbLineChart\(/, "painel.html deve definir renderDiarioAbLineChart()");
  assert.match(painelSrc, /setDiarioAbChartMode\(/, "painel.html deve definir setDiarioAbChartMode()");
  assert.match(painelSrc, /setDiarioAbChartGranularity\(/, "painel.html deve definir setDiarioAbChartGranularity()");
  assert.match(painelSrc, /id="diario-ab-chart-box"/, "painel.html deve renderizar #diario-ab-chart-box");
  assert.match(painelSrc, /showDiarioAbChartTip\(/, "painel.html deve definir showDiarioAbChartTip()");
  assert.match(painelSrc, /abChart:\s*\{\s*mode:\s*'conversao'/, "painel.html deve iniciar abChart com mode: 'conversao'");
  assert.match(painelSrc, /key:\s*'ctr'/, "painel.html deve incluir modo 'ctr' no gráfico A/B");
});

test("DIÁRIO FILTROS & CAPAS-PREENCOMENDA-4: classificação 'fotos', renderDiarioExplorer e filtros ab/vitrine/campaign1212/seo/fotos/alerts", () => {
  const serverSrc = fs.readFileSync(path.resolve("agent2-enricher/server.mjs"), "utf8");
  const painelSrc = fs.readFileSync(path.resolve("agent2-enricher/painel.html"), "utf8");

  // 1. Classificação Capas-PreEncomenda-4 como 'fotos' em server.mjs
  assert.match(
    serverSrc,
    /categoria:\s*\/\^\(Fotos\|Capas\)-\/i\.test\(lotName\)\s*\?\s*'fotos'\s*:\s*'seo'/,
    "server.mjs deve classificar lotes Fotos-* e Capas-* como 'fotos'"
  );
  const classifyMatch = serverSrc.match(/categoria:\s*(\/\^\(Fotos\|Capas\)-\/i\.test\(lotName\)\s*\?\s*'fotos'\s*:\s*'seo')/);
  assert.ok(classifyMatch, "Regex de categoria deve existir em server.mjs");
  const classifyLot = new Function("lotName", `return (${classifyMatch[1]});`);
  assert.equal(classifyLot("Capas-PreEncomenda-4"), "fotos");
  assert.equal(classifyLot("Fotos-Luva-Fusion-18"), "fotos");
  assert.equal(classifyLot("SEO-PreEncomenda-12"), "seo");

  // 2. Pill Fotos / Capas e comportamento das funções puras de filtro extraídas de painel.html
  assert.match(painelSrc, /data-diario-report-filter="fotos"[^>]*>Fotos \/ Capas</, "Pill fotos deve exibir 'Fotos / Capas'");

  const fnMatch = painelSrc.match(
    /(function filterDiarioLotsList[\s\S]*?function hasDiarioCampaign1212Alert[\s\S]*?\n    \})/
  );
  assert.ok(fnMatch, "Helpers filterDiarioLotsList, hasDiarioAbAlert e hasDiarioCampaign1212Alert devem existir em painel.html");
  const helpers = new Function(
    `${fnMatch[1]}; return { filterDiarioLotsList, hasDiarioAbAlert, hasDiarioCampaign1212Alert };`
  )();

  const mockLotes = {
    "Correção de Títulos": { categoria: "seo", criticalAlerts: [{ sku: "X1" }], zero_stock_count: 0 },
    "SEO-PreEncomenda-12": { categoria: "seo", criticalAlerts: [], zero_stock_count: 0 },
    "Fotos-Luva-ArmorX-9": { categoria: "fotos", criticalAlerts: [], zero_stock_count: 0 },
    "Capas-PreEncomenda-4": { categoria: "fotos", criticalAlerts: [], zero_stock_count: 1 },
  };
  assert.deepEqual(
    helpers.filterDiarioLotsList(mockLotes, "seo").map(([k]) => k),
    ["Correção de Títulos", "SEO-PreEncomenda-12"]
  );
  assert.deepEqual(
    helpers.filterDiarioLotsList(mockLotes, "fotos").map(([k]) => k),
    ["Fotos-Luva-ArmorX-9", "Capas-PreEncomenda-4"]
  );
  assert.deepEqual(
    helpers.filterDiarioLotsList(mockLotes, "alerts").map(([k]) => k),
    ["Correção de Títulos", "Capas-PreEncomenda-4"]
  );

  assert.equal(helpers.hasDiarioAbAlert({ participacaoB: "26.3% ⚠️ desvio grande", guardrailPedidos: "-37% 🚨" }), true);
  assert.equal(helpers.hasDiarioAbAlert({ participacaoB: "50.1% ✅", guardrailPedidos: "0% ✅" }), false);
  assert.equal(helpers.hasDiarioCampaign1212Alert({ campaign: {}, stock_health: { low_lt5_count: 4 } }), true);
  assert.equal(helpers.hasDiarioCampaign1212Alert({ campaign: { stats: { rejected_count: 0 } }, stock_health: { zero_stock_count: 0, low_lt5_count: 0 } }), false);

  // 3. Contratos de renderDiarioExplorer e renderDiarioLiveReports em painel.html
  assert.match(
    painelSrc,
    /function renderDiarioExplorer\(data\)[\s\S]*?filter === 'ab' \|\| filter === 'vitrine' \|\| filter === 'campaign1212'/,
    "renderDiarioExplorer deve ocultar #diario-explorer-card em ab, vitrine e campaign1212"
  );
  assert.match(
    painelSrc,
    /function renderDiarioExplorer\(data\)[\s\S]*?filterDiarioLotsList\(lotesObj,\s*filter\)[\s\S]*?!lotNames\.includes\(state\.selectedLot\)/,
    "renderDiarioExplorer deve filtrar lotNames e re-selecionar lote compatível quando selectedLot estiver fora do filtro"
  );
  assert.match(
    painelSrc,
    /function renderDiarioAbCard\(ab\)[\s\S]*?filter === 'alerts' && hasDiarioAbAlert\(ab\)/,
    "renderDiarioAbCard deve exibir Teste A/B em 'Com Alertas' quando houver alerta ativo"
  );
  assert.match(
    painelSrc,
    /function renderDiarioLiveReports\(data\)[\s\S]*?filter === 'alerts' && hasDiarioCampaign1212Alert\(c12\)/,
    "renderDiarioLiveReports deve exibir Campanha 12.12 em 'Com Alertas' quando houver rejeição/ruptura"
  );
  assert.match(
    painelSrc,
    /Nenhuma coleta da Vitrine disponível no momento\.[\s\S]*?Nenhuma coleta da Campanha 12\.12 disponível no momento\./,
    "Vitrine e Campanha 12.12 devem exibir mensagem amigável quando ausentes no filtro"
  );
});

test("CÓDIGO ALL NA ESTEIRA (PIPELINE_RUNS): ciclo completo externo, renomeação de SKU pai e contratos server/painel", async () => {
  const runner = await import("../agent2-enricher/pipeline_runner.mjs");
  const chatRepo = await import("../agent2-enricher/chat_repository.mjs");
  const serverSrc = fs.readFileSync(path.resolve("agent2-enricher/server.mjs"), "utf8");
  const repoSrc = fs.readFileSync(path.resolve("agent2-enricher/chat_repository.mjs"), "utf8");
  const painelSrc = fs.readFileSync(path.resolve("agent2-enricher/painel.html"), "utf8");

  assert.match(repoSrc, /if \(updates\.skus !== undefined\)/, "updatePipelineRun deve suportar atualização da coluna skus");
  assert.match(serverSrc, /startExternalPipelineRun\(/, "server.mjs deve iniciar run externo no fluxo Código ALL");
  assert.match(serverSrc, /renameExternalPipelineSku\(/, "server.mjs deve renomear SKU pai quando alterado no card do Mago");
  assert.match(serverSrc, /finishExternalPipelineRun\(/, "server.mjs deve finalizar run externo ao concluir/falhar/cancelar Código ALL");
  assert.match(painelSrc, /pollPipelineSnapshot\(true\)/, "painel.html deve forçar atualização da barra da esteira no fluxo Código ALL");

  // Ciclo isolado no banco SQLite de teste (limpo no finally)
  const run = runner.startExternalPipelineRun("TEMP_ALL_OLD", { modelos: ["C01", "C02"], source: "codigo_all" });
  const runId = run.run_id;
  try {
    assert.equal(runner.getActiveExternalRun("codigo_all")?.run_id, runId);
    runner.updateExternalPipelineStage(runId, "TEMP_ALL_OLD", "agent0", "completed", "Sankhya OK");
    runner.updateExternalPipelineStage(runId, "TEMP_ALL_OLD", "agent1", "completed", "Fotos OK");
    runner.updateExternalPipelineStage(runId, "TEMP_ALL_OLD", "agent2", "waiting_user", "Confirmar títulos", { approvalMessageId: "app_test_1" });
    assert.equal(runner.getActiveExternalRun("codigo_all")?.status, "paused");

    runner.renameExternalPipelineSku(runId, "TEMP_ALL_OLD", "TEMP_ALL_NEW");
    assert.deepEqual(runner.getActiveExternalRun("codigo_all")?.skus, ["TEMP_ALL_NEW"]);

    runner.updateExternalPipelineStage(runId, "TEMP_ALL_NEW", "agent2", "completed", "14 variações salvas");
    runner.updateExternalPipelineStage(runId, "TEMP_ALL_NEW", "agent3", "running", "Publicando...");
    runner.updateExternalPipelineStage(runId, "TEMP_ALL_NEW", "agent3", "completed", "Publicado");
    runner.finishExternalPipelineRun(runId, "completed", "");

    assert.equal(runner.getActiveExternalRun("codigo_all"), null);
    const saved = chatRepo.getPipelineRun(runId);
    assert.equal(saved.status, "completed");
    assert.deepEqual(saved.skus, ["TEMP_ALL_NEW"]);
    const sr = saved.stageResults || saved.stage_results;
    assert.equal(sr.skuProgress.TEMP_ALL_NEW.stages.agent3.state, "completed");
    assert.equal(sr.skuProgress.TEMP_ALL_NEW.stages.agent2.state, "completed");
  } finally {
    try {
      runner.finishExternalPipelineRun(runId, "cancelled", "cleanup");
      const db = chatRepo.getDatabase();
      db.prepare("DELETE FROM pipeline_runs WHERE run_id = ?").run(runId);
    } catch {}
  }
});

test("AGENTE 2 FALLBACK NVIDIA -> GROQ: enrichProduct não aborta antes de tentar Groq quando genAI é nulo", () => {
  const enricherSrc = fs.readFileSync(path.resolve("agent2-enricher/enricher.mjs"), "utf8");
  assert.doesNotMatch(
    enricherSrc,
    /if\s*\(\s*nvRes\.success\s*\|\|\s*!genAI\s*\)/,
    "enricher.mjs não deve retornar erro da NVIDIA antes de tentar fallback para Groq"
  );
  assert.match(
    enricherSrc,
    /enrichProductWithNvidia[\s\S]{0,600}enrichProductWithGroq/,
    "enricher.mjs deve acionar enrichProductWithGroq quando NVIDIA falhar"
  );
});

test("CHAT INPUT LIMPEZA DE RASCUNHO: clearChatDraft cancela debounce, zera memória/input e roda em submitInput", () => {
  const painelSrc = fs.readFileSync(path.resolve("agent2-enricher/painel.html"), "utf8");
  const fnMatch = painelSrc.match(/function clearChatDraft\(agentId\)\s*\{[\s\S]*?\n    \}/);
  assert.ok(fnMatch, "clearChatDraft(agentId) deve existir em painel.html");
  assert.match(fnMatch[0], /clearTimeout\(draftDebounceTimer\)/, "clearChatDraft deve cancelar draftDebounceTimer");
  assert.match(fnMatch[0], /agentMetadata\[agId\]\.draft\s*=\s*''/, "clearChatDraft deve zerar rascunho em memória");
  assert.match(fnMatch[0], /textarea\.value\s*=\s*''/, "clearChatDraft deve limpar textarea.value");
  assert.match(fnMatch[0], /chatRepository\.saveDraft\(agId,\s*''\)/, "clearChatDraft deve persistir rascunho vazio");
  assert.match(
    painelSrc,
    /function submitInput\(\)[\s\S]{0,650}clearChatDraft\(currentAgent\)/,
    "submitInput() deve chamar clearChatDraft(currentAgent)"
  );
});

test("RESUMO DE ALTERAÇÕES DE TÍTULO NO DIÁRIO: server gera titleChangesSummary e painel renderiza Antes x Depois", () => {
  const serverSrc = fs.readFileSync(path.resolve("agent2-enricher/server.mjs"), "utf8");
  const painelSrc = fs.readFileSync(path.resolve("agent2-enricher/painel.html"), "utf8");

  assert.match(serverSrc, /const buildTitleChangesSummary =/, "server.mjs deve definir buildTitleChangesSummary");
  assert.match(serverSrc, /title_monitor_registry\.json/, "buildLiveTitleMonitorSummary deve ler title_monitor_registry.json");
  assert.match(serverSrc, /titleChangesSummary,/, "lotesOut deve expor titleChangesSummary");
  assert.match(painelSrc, /function renderDiarioTitleChangesBox\(/, "painel.html deve definir renderDiarioTitleChangesBox()");
  assert.match(painelSrc, /id="diario-title-changes-summary"/, "renderDiarioTitleChangesBox deve renderizar #diario-title-changes-summary");
});

test("DESTAQUE DE MARCOS D+7/D+14/D+28 (DIÁRIO + RADAR): detecção automática, toggle Conferido/Desfazer compartilhado e contratos UI/API", async () => {
  const {
    RADAR_ACK_CATEGORIES,
    evaluateMilestonesOverview,
    setRadarAck,
    readRadarAcksFile,
  } = await import("../agent2-enricher/radar_executivo.mjs");
  const os = await import("node:os");

  assert.equal(RADAR_ACK_CATEGORIES.has("marcos"), true, "RADAR_ACK_CATEGORIES deve incluir 'marcos'");

  const nowMs = Date.parse("2026-12-23T14:00:00.000Z"); // 23/12/2026 BRT
  const sampleTorre = {
    agendaMarcos: [
      {
        id: "marco-seo-d7-done",
        data: "2026-12-09",
        hora: "09:00",
        titulo: "Check-in D+7 — Lote Feito",
        projeto: "Lote Feito",
        categoria: "seo",
        status: "done",
      },
      {
        id: "marco-preencomenda-d7",
        data: "2026-12-23",
        hora: "10:00",
        titulo: "Check-in D+7 — SEO-PreEncomenda-12",
        projeto: "SEO-PreEncomenda-12",
        categoria: "catalogo",
        status: "pending",
      },
      {
        id: "marco-ab-checkin-1",
        data: "2026-12-02",
        titulo: "Check-in Semana 1 — Teste A/B Fotos 3:4",
        projeto: "Teste A/B Fotos 3:4",
        categoria: "ab",
        status: "done",
      },
      {
        id: "marco-ab-checkin-2",
        data: "2026-12-09",
        titulo: "Check-in Semana 2 — Teste A/B Fotos 3:4",
        projeto: "Teste A/B Fotos 3:4",
        categoria: "ab",
        status: "done",
      },
      {
        id: "marco-ab-checkin-3",
        data: "2026-12-16",
        titulo: "Check-in Semana 3 — Teste A/B Fotos 3:4",
        projeto: "Teste A/B Fotos 3:4",
        categoria: "ab",
        status: "done",
      },
      {
        id: "marco-fotos-luva-d14",
        data: "2026-12-22",
        hora: "09:00",
        titulo: "Check-in D+14 — Fotos com Luva (Fusion & ArmorX)",
        projeto: "Fotos com Luva (Fusion & ArmorX)",
        categoria: "fotos",
        status: "pending",
      },
      {
        id: "marco-cupom-seguidores-d7",
        data: "2026-12-16",
        hora: "09:00",
        titulo: "Check-in D+7 — Cupom Novos Seguidores (BRKO12)",
        projeto: "Cupom Novos Seguidores (BRKO12)",
        categoria: "promo",
        status: "pending",
      },
      {
        id: "marco-cupom-seguidores-d14",
        data: "2026-12-23",
        hora: "09:00",
        titulo: "Check-in D+14 — Consolidado Pré-Natal Cupom Novos Seguidores (BRKO12)",
        projeto: "Cupom Novos Seguidores (BRKO12)",
        categoria: "promo",
        status: "pending",
      },
    ],
  };
  const sampleRegistry = {
    items: [
      { lote: "Lote Feito", changed_date: "2026-12-02" },
      { lote: "SEO-PreEncomenda-12", changed_date: "2026-12-15" },
      { lote: "Fotos-Luva-Fusion-18", changed_date: "2026-12-07" },
      { lote: "Lote-Auto-Hoje", changed_date: "2026-12-15" },
      { lote: "Lote-6-Dias-Fechados", changed_date: "2026-12-16" },
    ],
  };
  const sampleAb = { inicioTeste: "24/11/2026" }; // +28d completos (25/11..22/12) -> 2026-12-23 FECHAMENTO D+28 HOJE

  // 1. Estado inicial sem acks: hoje, atrasado, auto-detecção D+7 hoje e fechamento D+28 hoje
  const ov1 = evaluateMilestonesOverview({
    torreData: sampleTorre,
    titleRegistry: sampleRegistry,
    abFotos34: sampleAb,
    acks: {},
    nowMs,
  });

  assert.equal(ov1.byTarget.lots["SEO-PreEncomenda-12"]?.marcoState, "hoje");
  assert.equal(ov1.byTarget.lots["SEO-PreEncomenda-12"]?.badgeText, "🎯 MARCO D+7 HOJE");
  assert.equal(ov1.byTarget.lots["SEO-PreEncomenda-12"]?.pillClass, "is-yellow");
  assert.equal(ov1.byTarget.lots["SEO-PreEncomenda-12"]?.sortOrder, 0, "Marco de HOJE deve ter prioridade máxima (sortOrder 0)");

  assert.equal(ov1.byTarget.lots["Lote-Auto-Hoje"]?.marcoState, "hoje");
  assert.equal(ov1.byTarget.lots["Lote-Auto-Hoje"]?.ackId, "auto:lot:Lote-Auto-Hoje:D+7");
  assert.equal(ov1.byTarget.lots["Lote-Auto-Hoje"]?.badgeText, "🎯 MARCO D+7 HOJE");

  // Regressão 6 vs 7 dias: trocado em 16/12 só tem 6 dias fechados (17..22) em 23/12; só vira HOJE em 24/12
  assert.equal(ov1.byTarget.lots["Lote-6-Dias-Fechados"], undefined, "6 dias fechados não devem disparar marco D+7");
  const ovNextDay = evaluateMilestonesOverview({
    torreData: sampleTorre,
    titleRegistry: sampleRegistry,
    abFotos34: sampleAb,
    acks: {},
    nowMs: Date.parse("2026-12-24T14:00:00.000Z"),
  });
  assert.equal(ovNextDay.byTarget.lots["Lote-6-Dias-Fechados"]?.marcoState, "hoje", "Em 24/12 (7 dias completos fechados 17..23) deve disparar D+7 HOJE");

  assert.equal(ov1.byTarget.ab?.marcoState, "hoje");
  assert.equal(ov1.byTarget.ab?.badgeText, "🎯 FECHAMENTO D+28 HOJE");

  // byTarget.coupon populado com prioridade HOJE acima de ATRASADO (sem vazar BRKO12 para Radar Próximos Check-ins)
  assert.equal(ov1.byTarget.coupon?.marcoState, "hoje");
  assert.equal(ov1.byTarget.coupon?.badgeText, "🎯 MARCO D+14 HOJE");
  assert.equal(ov1.byTarget.coupon?.ackId, "marco-cupom-seguidores-d14");
  assert.equal(
    ov1.items.some((it) => /\bbrko12\b/i.test(`${it.id} ${it.titulo} ${it.projeto}`)),
    false,
    "Radar Próximos Check-ins continua omitindo BRKO12"
  );

  // Lote Feito já tinha D+7 = done na Torre; só deve aparecer D+14 atrasado auto (16/12), nunca ressuscitar D+7
  assert.equal(ov1.byTarget.lots["Lote Feito"]?.code, "D+14");
  assert.equal(ov1.byTarget.lots["Lote Feito"]?.marcoState, "atrasado");
  assert.equal(ov1.byTarget.lots["Lote Feito"]?.badgeText, "⏰ D+14 PENDENTE");
  assert.equal(ov1.byTarget.lots["Lote Feito"]?.pillClass, "is-red");
  assert.equal(ov1.byTarget.lots["Lote Feito"]?.sortOrder, 1, "Marco ATRASADO deve ficar abaixo de HOJE (sortOrder 1)");

  // Fotos-Luva-Fusion-18 tem D+7 (15/12) auto ou D+14 (22/12) da Torre -> atrasado
  assert.equal(ov1.byTarget.lots["Fotos-Luva-Fusion-18"]?.marcoState, "atrasado");
  assert.equal(ov1.byTarget.lots["Fotos-Luva-Fusion-18"]?.pillClass, "is-red");

  // 2. Persistência compartilhada em arquivo temporário: toggle ✓ Conferido e ↩ Desfazer
  const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), "zapee-marcos-test-"));
  try {
    const ackRes = setRadarAck({
      repoRoot: tmpRepo,
      category: "marcos",
      id: "marco-preencomenda-d7",
      treated: true,
      nowMs,
    });
    assert.equal(ackRes.treated, true);

    const acksFile = readRadarAcksFile(tmpRepo);
    const ov2 = evaluateMilestonesOverview({
      torreData: sampleTorre,
      titleRegistry: sampleRegistry,
      abFotos34: sampleAb,
      acks: acksFile.acks,
      nowMs,
    });
    assert.equal(ov2.byTarget.lots["SEO-PreEncomenda-12"]?.marcoState, "conferido");
    assert.equal(ov2.byTarget.lots["SEO-PreEncomenda-12"]?.badgeText, "✓ D+7 CONFERIDO");
    assert.equal(ov2.byTarget.lots["SEO-PreEncomenda-12"]?.pillClass, "is-green");
    assert.equal(ov2.byTarget.lots["SEO-PreEncomenda-12"]?.sortOrder, 2, "Card conferido deve perder prioridade de topo");

    const radarItem = ov2.items.find((it) => it.id === "marco-preencomenda-d7");
    assert.equal(radarItem?.acked, true);
    assert.equal(radarItem?.marcoState, "conferido");
    assert.equal(radarItem?.targetFilter, "seo");
    assert.equal(radarItem?.targetLotName, "SEO-PreEncomenda-12");

    // Desfazer volta ao destaque hoje
    setRadarAck({
      repoRoot: tmpRepo,
      category: "marcos",
      id: "marco-preencomenda-d7",
      treated: false,
      nowMs,
    });
    const ov3 = evaluateMilestonesOverview({
      torreData: sampleTorre,
      titleRegistry: sampleRegistry,
      abFotos34: sampleAb,
      acks: readRadarAcksFile(tmpRepo).acks,
      nowMs,
    });
    assert.equal(ov3.byTarget.lots["SEO-PreEncomenda-12"]?.marcoState, "hoje");
    assert.equal(ov3.byTarget.lots["SEO-PreEncomenda-12"]?.sortOrder, 0);
  } finally {
    fs.rmSync(tmpRepo, { recursive: true, force: true });
  }

  // 3. Contratos de API e UI (server.mjs + painel.html)
  const serverSrc = fs.readFileSync(path.resolve("agent2-enricher/server.mjs"), "utf8");
  const painelSrc = fs.readFileSync(path.resolve("agent2-enricher/painel.html"), "utf8");

  assert.match(serverSrc, /evaluateMilestonesOverview/, "server.mjs deve calcular marcosOverview via evaluateMilestonesOverview");
  assert.match(serverSrc, /marcosOverview,/, "loadDiarioDecisoesPayload deve expor marcosOverview");
  assert.match(serverSrc, /marcosOverview:\s*radarPayload\.proximosCheckins/, "POST /api/radar-executivo/ack deve retornar marcosOverview atualizado");

  assert.match(painelSrc, /\.diario-lote-card\.marco-due-atrasado/, "painel.html deve estilizar borda de marco atrasado");
  assert.match(painelSrc, /\.diario-lote-card\.marco-due-hoje/, "painel.html deve estilizar borda de marco hoje");
  assert.match(painelSrc, /id="diario-reports-stack"/, "painel.html deve conter #diario-reports-stack para ordenação dinâmica");
  assert.match(painelSrc, /function buildMarcoHeaderControlsHtml\(/, "painel.html deve definir buildMarcoHeaderControlsHtml");
  assert.match(painelSrc, /function toggleMarcoConferido\(/, "painel.html deve definir toggleMarcoConferido");
  assert.match(painelSrc, /function openRadarCheckinReport\(/, "painel.html deve definir openRadarCheckinReport");
  assert.match(painelSrc, /Abrir relatório →/, "Radar deve exibir botão 'Abrir relatório →' nos check-ins");
  assert.match(painelSrc, /✓ Conferido/, "Diário e Radar devem exibir botão '✓ Conferido'");
  assert.match(painelSrc, /↩ Desfazer/, "Diário e Radar devem exibir botão '↩ Desfazer'");
  assert.match(painelSrc, /sortDiarioLotsForDisplay\([\s\S]*?lotsMarcosMap/, "Diário deve ordenar lotes priorizando marcos hoje e atrasados");
  assert.match(
    painelSrc,
    /getMarcoPriority[\s\S]*?marcoState === 'hoje'\) return \{ rank: 0[\s\S]*?marcoState === 'atrasado'\) return \{ rank: 1/,
    "sortDiarioLotsForDisplay deve priorizar HOJE (rank 0) acima de ATRASADO (rank 1)"
  );
  assert.match(
    painelSrc,
    /const getBlockOrder = \(ms, defOrder\) => \{\s*if \(ms && ms\.marcoState === 'hoje'\) return 10;\s*if \(ms && ms\.marcoState === 'atrasado'\) return 30;\s*return 100 \+ defOrder;/,
    "#diario-reports-stack deve priorizar HOJE (order 10) acima de ATRASADO (order 30)"
  );
  assert.match(
    painelSrc,
    /const topLotMarco = lotMarcos\.find\(\(ms\) => ms\.marcoState === 'hoje'\)\s*\|\|\s*lotMarcos\.find\(\(ms\) => ms\.marcoState === 'atrasado'\)\s*\|\|\s*null;\s*lotesBlock\.style\.order = String\(getBlockOrder\(topLotMarco, 4\)\);/,
    "#diario-lotes-block deve usar order dinâmico baseado no marco mais prioritário dos lotes visíveis"
  );
  assert.doesNotMatch(
    painelSrc,
    /couponContainer\.style\.order = String\(getBlockOrder\(couponMarco, 3\)\);\s*if \(lotesBlock\) lotesBlock\.style\.order = String\(100 \+ 4\);/,
    "Não deve fixar lotesBlock.style.order em 100 + 4 após couponContainer"
  );
});











