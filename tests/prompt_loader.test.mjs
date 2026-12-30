import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

import {
  PROMPT_FAMILIES,
  resolvePromptFamily,
  loadPromptBundle,
  getPromptBundleForContext,
} from "../agent2-enricher/prompt_loader.mjs";
import {
  getSystemPrompt,
  getUserPrompt,
  getKitSystemPrompt,
  getKitUserPrompt,
  getCompactGroqPrompts,
} from "../agent2-enricher/prompt.mjs";
import {
  getAnalistaSeoSystemBlock,
  getAnalistaSeoUserBlock,
  getAnalistaSeoCompactBlock,
} from "../agent2-enricher/seo_title_rules.mjs";
import { sanitizeDescription } from "../agent2-enricher/schemas.mjs";

test("resolvePromptFamily roteia todas as 7 famílias + fallback geral corretamente", () => {
  const cases = [
    {
      name: "camisas_uv (C0 + Agro)",
      ctx: { sku: "C02820", titulo_bruto: "Camisa Agro Masculina BRK Bandeira do Brasil" },
      expected: "camisas_uv",
    },
    {
      name: "camisas_uv (FUSION)",
      ctx: { sku: "FUSION127", titulo_bruto: "Camisa de Pesca Fusion Capuz Camuflada" },
      expected: "camisas_uv",
    },
    {
      name: "camisetas_algodao (APC*)",
      ctx: { sku: "APC0535-PREMIUM-BRANCO", titulo_bruto: "Camiseta Algodao Trigo Branca" },
      expected: "camisetas_algodao",
    },
    {
      name: "pesca (isca)",
      ctx: { sku: "IS-F009", titulo_bruto: "Isca Artificial Deyu Minnow Floating 9cm 8g" },
      expected: "pesca",
    },
    {
      name: "pesca (vara)",
      ctx: { sku: "VP123", titulo_bruto: "Vara de Pesca Carretilha Carbono 1,83m" },
      expected: "pesca",
    },
    {
      name: "pesca (linha multifilamento)",
      ctx: { sku: "LIN100", titulo_bruto: "Linha de Pesca Multifilamento 8 Fios 30lb" },
      expected: "pesca",
    },
    {
      name: "cutelaria_facas (faca)",
      ctx: { sku: "FACA19", titulo_bruto: "Faca Artesanal Brasil Cabo Madeira Bainha Couro" },
      expected: "cutelaria_facas",
    },
    {
      name: "acessorios_vestuario (bandana)",
      ctx: { sku: "T190", titulo_bruto: "Bandana Tubeneck BRK Camuflada UV50+" },
      expected: "acessorios_vestuario",
    },
    {
      name: "acessorios_vestuario (oculos)",
      ctx: { sku: "OC10", titulo_bruto: "Óculos de Sol Polarizado UV400 Pesca" },
      expected: "acessorios_vestuario",
    },
    {
      name: "casa_viagem_outdoor (almofada)",
      ctx: { sku: "ALM01", titulo_bruto: "Capa de Almofada Decorativa 45x45 Folhas" },
      expected: "casa_viagem_outdoor",
    },
    {
      name: "casa_viagem_outdoor (copo térmico)",
      ctx: { sku: "CPT10", titulo_bruto: "Copo Térmico Inox 473ml BRK com Tampa" },
      expected: "casa_viagem_outdoor",
    },
    {
      name: "geral (fallback seguro)",
      ctx: { sku: "XYZ999", titulo_bruto: "Adesivo Vinil Decorativo Exclusivo" },
      expected: "geral",
    },
  ];

  for (const tc of cases) {
    assert.equal(resolvePromptFamily(tc.ctx), tc.expected, `Falha no caso: ${tc.name}`);
  }
});

test("loadPromptBundle carrega todas as famílias, compõe kit e gera promptHash SHA-256 estável", () => {
  for (const family of PROMPT_FAMILIES) {
    const bundle = loadPromptBundle(family);
    assert.equal(bundle.family, family);
    assert.equal(bundle.promptId, `catalog_${family}_v1`);
    assert.equal(bundle.promptVersion, "v1");
    assert.match(bundle.promptHash, /^[0-9a-f]{16}$/);
    const expectedHash = crypto.createHash("sha256").update(bundle.system, "utf8").digest("hex").slice(0, 16);
    assert.equal(bundle.promptHash, expectedHash);
    assert.ok(!/@Analista/i.test(bundle.system), `Módulo ${family} não deve conter @Analista`);
    assert.ok(!/Roupas Masculinas > Tops > Camisetas/i.test(bundle.system), `Módulo ${family} não deve usar Tops > Camisetas`);
  }

  const kitBundle = loadPromptBundle("cutelaria_facas", { isKit: true });
  assert.equal(kitBundle.promptId, "catalog_kits_cutelaria_facas_v1");
  assert.match(kitBundle.system, /MÓDULO ADICIONAL: KITS E COMBOS/i);
  assert.match(kitBundle.system, /CUTELARIA/i);

  // Cache hit retorna exatamente o mesmo objeto enquanto mtimeMs não muda
  const cached1 = loadPromptBundle("camisas_uv");
  const cached2 = loadPromptBundle("camisas_uv");
  assert.equal(cached1, cached2);

  // Verifica invalidação por mtimeMs sem alterar o conteúdo do arquivo
  const targetFile = path.resolve("prompts", "catalog", "geral", "v1.md");
  const origStat = fs.statSync(targetFile);
  try {
    const before = loadPromptBundle("geral");
    const bumped = new Date(origStat.mtimeMs + 2000);
    fs.utimesSync(targetFile, bumped, bumped);
    const after = loadPromptBundle("geral");
    assert.notEqual(before, after, "Cache deve ser invalidado quando mtimeMs muda");
    assert.equal(before.promptHash, after.promptHash, "Mesmo conteúdo deve manter o mesmo promptHash");
  } finally {
    fs.utimesSync(targetFile, origStat.atime, origStat.mtime);
  }
});

test("getKitUserPrompt detecta perfil real e adapta instrução para hasImages: false", () => {
  const knifeKitPrompt = getKitUserPrompt(
    ["FACA19", "CHAIRA01"],
    [
      { sku: "FACA19", titulo: "Faca Artesanal Brasil BRK", modelo: "Faca Brasil", marca: "BRK", preco: { preco_atual: 199.9 } },
      { sku: "CHAIRA01", titulo: "Chaira Estriada Cabo Madeira", modelo: "Chaira", marca: "BRK", preco: { preco_atual: 89.9 } },
    ],
    "Kit churrasco",
    { hasImages: false }
  );
  assert.match(knifeKitPrompt, /Facas de Acampamento e Kits de Sobrevivência/);
  assert.match(knifeKitPrompt, /Aço Inox e Madeira/);
  assert.ok(!/XTech-Pro/i.test(knifeKitPrompt), "Kit de faca não deve assumir XTech-Pro");
  assert.match(knifeKitPrompt, /exclusivamente nas informações textuais/i);
  assert.ok(!/Analise as imagens anexadas/i.test(knifeKitPrompt));

  const cottonKitPrompt = getKitUserPrompt(
    ["APC0535", "APC0536"],
    [
      { sku: "APC0535", titulo: "Camiseta Algodao Trigo", modelo: "Trigo", marca: "BRK", preco: { preco_atual: 79.9 } },
      { sku: "APC0536", titulo: "Camiseta Algodao Soja", modelo: "Soja", marca: "BRK", preco: { preco_atual: 79.9 } },
    ],
    "",
    { hasImages: true }
  );
  assert.match(cottonKitPrompt, /Roupas Masculinas > Blusas > Camisetas/);
  assert.match(cottonKitPrompt, /"material": "Algodão"/);
  assert.ok(!/"material": "XTech-Pro"/i.test(cottonKitPrompt));
  assert.match(cottonKitPrompt, /Analise as imagens anexadas/i);
});

test("Zero @Analista nas strings enviadas ao LLM", () => {
  const samples = [
    getSystemPrompt({ sku: "C02820", titulo_bruto: "Camisa Agro Masculina BRK" }),
    getUserPrompt("C02820", "Camisa Agro Masculina BRK", 2),
    getKitSystemPrompt({ sku: "C02820", titulo_bruto: "Kit 2 Camisas Agro" }),
    getKitUserPrompt(
      ["C02820", "C02821"],
      [
        { sku: "C02820", titulo: "Camisa Agro Masculina BRK", modelo: "Brasil" },
        { sku: "C02821", titulo: "Camisa Agro Feminina BRK", modelo: "Brasil BL" },
      ]
    ),
    getCompactGroqPrompts("C02820", "Camisa Agro Masculina BRK").system,
    getCompactGroqPrompts("C02820", "Camisa Agro Masculina BRK").user,
    getAnalistaSeoSystemBlock(),
    getAnalistaSeoUserBlock({ sku: "C02820", titulo_bruto: "Camisa Agro Masculina BRK" }),
    getAnalistaSeoCompactBlock({ sku: "C02820", titulo_bruto: "Camisa Agro Masculina BRK" }),
  ];

  for (const text of samples) {
    assert.ok(!/@Analista/i.test(text), `Encontrado @Analista em: ${text.slice(0, 120)}`);
  }
});

test("schemas.mjs continua injetando Cuidados, Diferenciais e Tabela de Medidas Total em camisas", () => {
  const llmRawDesc = `Camisa Agro Masculina BRK Bandeira do Brasil com Proteção Solar UV50+

Ideal para o dia a dia na fazenda e pescarias, oferecendo conforto térmico e excelente mobilidade.

- Tecido leve e respirável XTech-Pro
- Secagem rápida e costura reforçada`;

  const uvDesc = sanitizeDescription(llmRawDesc, {
    sku: "C02820",
    title: "Camisa Agro Masculina BRK Bandeira do Brasil com Proteção Solar UV50+",
    modelo: "Brasil",
  });
  assert.match(uvDesc, /Cuidados para Conservação:/i);
  assert.match(uvDesc, /Diferenciais da Camisa Brk:/i);
  assert.match(uvDesc, /Tabela de Medidas Total:/i);
  assert.match(uvDesc, /Infantil Tamanho PP:/i);
  assert.match(uvDesc, /Lei de Direitos Autorais/i);

  const cottonDesc = sanitizeDescription(
    "Camiseta Masculina 100% Algodão BRK Agro Trigo Branca Manga Curta\n\nConforto diário na fazenda.",
    {
      sku: "APC0535",
      title: "Camiseta Masculina 100% Algodão BRK Agro Trigo Branca Manga Curta",
      modelo: "Trigo",
    }
  );
  assert.match(cottonDesc, /Cuidados para Conservação:/i);
  assert.match(cottonDesc, /Diferenciais da Camisa Brk:/i);
  assert.match(cottonDesc, /Tabela de Medidas Total:/i);
  assert.ok(!/XTech\s*Pro/i.test(cottonDesc), "Algodão não pode receber XTech Pro");
  assert.ok(!/UV50\+/i.test(cottonDesc), "Algodão não pode receber UV50+");
});
