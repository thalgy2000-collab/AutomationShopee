/**
 * agent2-enricher/csv_utils.mjs
 * Leitor resiliente de CSV para toda a esteira (Peter Parker, Mago, Wall-E e Servidor).
 *
 * Suporta simultaneamente:
 * - Delimitador vírgula (,) e ponto-e-vírgula (;)
 * - Fórmulas de texto do Excel geradas pelo Sankhya (ex.: ="0609963162666" -> 0609963162666)
 * - Cabeçalhos em português do Sankhya ("Cód. Referência (SKU)", "Código (Sankhya)", "Descrição", "Classificação")
 *   e cabeçalhos internos ("sku", "cod_sankhya", "titulo_bruto", "classificacao", "status")
 */

import { parse } from "csv-parse/sync";

/**
 * Remove invólucro de fórmula de texto do Excel: ="0609963162666" -> 0609963162666
 */
export function unwrapExcelTextFormula(value) {
  if (typeof value !== "string") return value ?? "";
  let trimmed = value.trim();
  const formulaMatch = trimmed.match(/^="([^"]*)"$/);
  if (formulaMatch) {
    return formulaMatch[1].trim();
  }
  if (trimmed.startsWith('="') && trimmed.endsWith('"')) {
    return trimmed.slice(2, -1).replace(/""/g, '"').trim();
  }
  return trimmed;
}

/**
 * Pré-processa o texto bruto do CSV convertendo campos `="valor"` em `"valor"` válido RFC-4180
 * antes do parser, evitando `CsvError: Invalid Opening Quote`.
 */
export function sanitizeRawCsvFormulas(rawContent) {
  if (!rawContent || typeof rawContent !== "string") return "";
  return rawContent.replace(/(^|[;,\r\n])\s*="([^"]*)"(?=\s*(?:[;,]|$|\r|\n))/gm, '$1"$2"');
}

function normalizeHeaderLookupKey(header) {
  return String(header || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^A-Za-z0-9]+/g, " ")
    .trim()
    .toUpperCase();
}

/**
 * Normaliza uma linha do CSV garantindo os campos canônicos da esteira (`sku`, `cod_sankhya`,
 * `titulo_bruto`, `classificacao`, `status`), sem descartar colunas originais.
 */
export function normalizeBatchCsvRow(rawRow) {
  if (!rawRow || typeof rawRow !== "object") return rawRow;

  const cleaned = {};
  const byNormHeader = new Map();

  for (const [k, v] of Object.entries(rawRow)) {
    const cleanKey = unwrapExcelTextFormula(k);
    const cleanVal = typeof v === "string" ? unwrapExcelTextFormula(v) : v;
    cleaned[cleanKey] = cleanVal;
    byNormHeader.set(normalizeHeaderLookupKey(cleanKey), cleanVal);
  }

  const pickFirst = (...normNames) => {
    for (const n of normNames) {
      const val = byNormHeader.get(n);
      if (val !== undefined && val !== null && String(val).trim() !== "") {
        return String(val).trim();
      }
    }
    return "";
  };

  if (!cleaned.sku) {
    cleaned.sku = pickFirst(
      "SKU",
      "COD REFERENCIA SKU",
      "CODIGO REFERENCIA SKU",
      "COD REFERENCIA",
      "REFERENCIA",
      "CODIGO SKU"
    );
  } else {
    cleaned.sku = String(cleaned.sku).trim();
  }

  if (cleaned.cod_sankhya === undefined || cleaned.cod_sankhya === "") {
    cleaned.cod_sankhya = pickFirst(
      "COD SANKHYA",
      "CODIGO SANKHYA",
      "CODPROD",
      "CODIGO ERP"
    );
  } else {
    cleaned.cod_sankhya = String(cleaned.cod_sankhya).trim();
  }

  if (!cleaned.titulo_bruto) {
    cleaned.titulo_bruto = pickFirst(
      "TITULO BRUTO",
      "DESCRICAO",
      "DESCRPROD",
      "TITULO",
      "NOME PRODUTO",
      "PRODUTO"
    );
  } else {
    cleaned.titulo_bruto = String(cleaned.titulo_bruto).trim();
  }

  if (cleaned.classificacao === undefined || cleaned.classificacao === "") {
    cleaned.classificacao = pickFirst("CLASSIFICACAO", "CATEGORIA", "GRUPO");
  }

  if (cleaned.ean === undefined || cleaned.ean === "") {
    const eanVal = pickFirst("EAN", "GTIN", "CODIGO DE BARRAS", "REFERENCIA FORNECEDOR");
    if (eanVal) cleaned.ean = eanVal;
  }

  if (cleaned.status === undefined) {
    const stVal = pickFirst("STATUS", "SITUACAO");
    cleaned.status = stVal || "";
  }

  return cleaned;
}

/**
 * Faz o parse resiliente de qualquer CSV da esteira (lote_d1fae5.csv, planilha_sankhya_*.csv, etc.).
 */
export function parseFlexibleCsv(rawContent, { normalizeRows = true } = {}) {
  const sanitized = sanitizeRawCsvFormulas(rawContent);
  if (!sanitized.trim()) return [];

  const rows = parse(sanitized, {
    columns: true,
    delimiter: [",", ";"],
    relax_quotes: true,
    relax_column_count: true,
    skip_empty_lines: true,
    trim: true,
    bom: true,
  });

  if (!normalizeRows) return rows;
  return rows.map(normalizeBatchCsvRow);
}
