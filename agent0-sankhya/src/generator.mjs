import XLSX from "xlsx";
import { resolve, dirname, basename, extname, join } from "node:path";
import { mkdirSync, existsSync, writeFileSync, statSync } from "node:fs";

export const SPREADSHEET_HEADERS = [
  "Cód. Referência (SKU)",
  "Código (Sankhya)",
  "Descrição",
  "Classificação",
];

/**
 * Formata uma célula para CSV compatível com Excel em Português do Brasil (separador ";", CRLF, UTF-8 com BOM).
 * Se isCodeColumn=true e o valor tiver zero à esquerda (ex: "00123"), 12+ dígitos numéricos ou padrão de notação
 * científica (ex: "12E04"), aplica o literal de texto do Excel (="valor") para impedir perda de zeros ou conversão científica.
 */
export function formatCsvCellForExcelBr(rawValue, isCodeColumn = false) {
  const val = String(rawValue ?? "")
    .replace(/\r?\n/g, " ")
    .trim();
  if (!val) return "";

  if (isCodeColumn && (/^0\d+$/.test(val) || /^\d{12,}$/.test(val) || /^\d+[eE][+-]?\d+$/.test(val))) {
    const safeInner = val.replace(/"/g, '""');
    return `="${safeInner}"`;
  }

  if (val.includes(";") || val.includes('"') || val.includes("\n") || val.includes("\r")) {
    return `"${val.replace(/"/g, '""')}"`;
  }
  return val;
}

/**
 * Formata uma célula para TXT separado por tabulação (TSV) para colar diretamente no Excel.
 */
export function formatTxtTabCell(rawValue) {
  return String(rawValue ?? "")
    .replace(/[\t\r\n]+/g, " ")
    .trim();
}

/**
 * Gera uma planilha Excel (.xlsx) formatada pronta para o pipeline dos Agentes 1, 2 e 3.
 *
 * @param {Array<{ sku: string, cod_sankhya: string, descricao: string, classificacao?: string }>} items
 * @param {string} [outputPath]
 * @returns {string} Caminho do arquivo gerado
 */
export function generateSpreadsheet(items, outputPath = null) {
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error("Nenhum item fornecido para gerar a planilha.");
  }

  const timestamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);
  const targetPath = outputPath || resolve(`./downloads/Lote_Sankhya_${timestamp}.xlsx`);

  const dir = dirname(targetPath);
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
  }

  // Monta linhas com o cabeçalho padrão reconhecido por todos os robôs
  const rows = [SPREADSHEET_HEADERS];

  for (const item of items) {
    rows.push([
      item.sku || "",
      item.cod_sankhya || "",
      item.descricao || "",
      item.classificacao || "",
    ]);
  }

  const ws = XLSX.utils.aoa_to_sheet(rows);

  // Ajusta larguras de coluna
  ws["!cols"] = [
    { wch: 22 }, // SKU
    { wch: 18 }, // Código Sankhya
    { wch: 65 }, // Descrição
    { wch: 25 }, // Classificação
  ];

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "Produtos Sankhya");
  XLSX.writeFile(wb, targetPath);

  return targetPath;
}

/**
 * Gera os arquivos complementares (.csv e .txt) com o mesmo nome-base e na mesma pasta do .xlsx.
 * - CSV: UTF-8 com BOM (\uFEFF), separador ";", fim de linha CRLF (\r\n), proteção de códigos para Excel BR.
 * - TXT: UTF-8 com BOM (\uFEFF), separador TAB (\t), fim de linha CRLF (\r\n).
 * Não lança exceção fatal caso a escrita do CSV ou TXT falhe, retornando warnings para o chamador.
 *
 * @param {Array<{ sku: string, cod_sankhya: string, descricao: string, classificacao?: string }>} items
 * @param {string} xlsxPath Caminho completo do arquivo .xlsx gerado
 */
export function generateCompanionFiles(items, xlsxPath) {
  const dir = dirname(xlsxPath);
  const ext = extname(xlsxPath);
  const baseName = basename(xlsxPath, ext);
  const csvPath = join(dir, `${baseName}.csv`);
  const txtPath = join(dir, `${baseName}.txt`);

  const result = {
    baseName,
    xlsxPath,
    csvPath: null,
    txtPath: null,
    xlsxSize: existsSync(xlsxPath) ? statSync(xlsxPath).size : 0,
    csvSize: 0,
    txtSize: 0,
    warnings: [],
  };

  // 1. Geração do CSV (UTF-8 com BOM, separador ";", CRLF)
  try {
    const csvLines = [
      SPREADSHEET_HEADERS.map((h) => formatCsvCellForExcelBr(h, false)).join(";"),
    ];
    for (const item of items) {
      csvLines.push(
        [
          formatCsvCellForExcelBr(item.sku || "", true),
          formatCsvCellForExcelBr(item.cod_sankhya || "", true),
          formatCsvCellForExcelBr(item.descricao || "", false),
          formatCsvCellForExcelBr(item.classificacao || "", false),
        ].join(";")
      );
    }
    const csvContent = "\uFEFF" + csvLines.join("\r\n") + "\r\n";
    writeFileSync(csvPath, csvContent, "utf8");
    result.csvPath = csvPath;
    result.csvSize = statSync(csvPath).size;
  } catch (csvErr) {
    result.warnings.push(`Falha ao gerar CSV: ${csvErr.message}`);
  }

  // 2. Geração do TXT (UTF-8 com BOM, separador TAB, CRLF)
  try {
    const txtLines = [
      SPREADSHEET_HEADERS.map((h) => formatTxtTabCell(h)).join("\t"),
    ];
    for (const item of items) {
      txtLines.push(
        [
          formatTxtTabCell(item.sku || ""),
          formatTxtTabCell(item.cod_sankhya || ""),
          formatTxtTabCell(item.descricao || ""),
          formatTxtTabCell(item.classificacao || ""),
        ].join("\t")
      );
    }
    const txtContent = "\uFEFF" + txtLines.join("\r\n") + "\r\n";
    writeFileSync(txtPath, txtContent, "utf8");
    result.txtPath = txtPath;
    result.txtSize = statSync(txtPath).size;
  } catch (txtErr) {
    result.warnings.push(`Falha ao gerar TXT: ${txtErr.message}`);
  }

  return result;
}

/**
 * Garante que os arquivos .csv e .txt existam para um .xlsx já existente no disco.
 * Caso já existam, apenas retorna seus caminhos e tamanhos; caso contrário, lê o .xlsx e os gera.
 */
export function ensureCompanionFilesFromXlsx(xlsxPath) {
  if (!xlsxPath || !existsSync(xlsxPath)) {
    return null;
  }
  const dir = dirname(xlsxPath);
  const ext = extname(xlsxPath);
  const baseName = basename(xlsxPath, ext);
  const csvPath = join(dir, `${baseName}.csv`);
  const txtPath = join(dir, `${baseName}.txt`);

  if (existsSync(csvPath) && existsSync(txtPath)) {
    return {
      baseName,
      xlsxPath,
      csvPath,
      txtPath,
      xlsxSize: statSync(xlsxPath).size,
      csvSize: statSync(csvPath).size,
      txtSize: statSync(txtPath).size,
      warnings: [],
    };
  }

  try {
    const wb = XLSX.readFile(xlsxPath);
    const ws = wb.Sheets[wb.SheetNames[0]];
    const rows = XLSX.utils.sheet_to_json(ws, { header: 1 });
    const items = [];
    for (let i = 1; i < rows.length; i++) {
      const r = rows[i] || [];
      if (!r[0] && !r[1]) continue;
      items.push({
        sku: String(r[0] ?? "").trim(),
        cod_sankhya: String(r[1] ?? "").trim(),
        descricao: String(r[2] ?? "").trim(),
        classificacao: String(r[3] ?? "").trim(),
      });
    }
    return generateCompanionFiles(items, xlsxPath);
  } catch (err) {
    return {
      baseName,
      xlsxPath,
      csvPath: existsSync(csvPath) ? csvPath : null,
      txtPath: existsSync(txtPath) ? txtPath : null,
      xlsxSize: statSync(xlsxPath).size,
      csvSize: existsSync(csvPath) ? statSync(csvPath).size : 0,
      txtSize: existsSync(txtPath) ? statSync(txtPath).size : 0,
      warnings: [`Falha ao gerar CSV/TXT a partir do XLSX: ${err.message}`],
    };
  }
}

function escapeHtmlAttr(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function formatFileSizePt(bytes) {
  const b = Number(bytes) || 0;
  if (b <= 0) return "—";
  if (b < 1024) return `${b} B`;
  const kb = b / 1024;
  if (kb < 1024) return `${kb < 10 ? kb.toFixed(1).replace(".", ",") : Math.round(kb)} KB`;
  const mb = kb / 1024;
  return `${mb.toFixed(1).replace(".", ",")} MB`;
}

/**
 * Monta o texto curto (sem emoji de abertura nem "reportando:") e o cartão de arquivo (.wa-file-card)
 * com botões de download (Baixar CSV, Baixar TXT, Baixar XLSX) para o Indiana Jones (Agente 0).
 */
export function buildAgent0ChatDelivery(resData = {}, runOptions = {}) {
  const total = Number(resData.comCodigo ?? resData.total ?? 0);
  const semCodigo = Number(resData.semCodigo ?? 0);
  const naoEncontrados = Array.isArray(resData.naoEncontrados) ? resData.naoEncontrados : [];
  const rawFile = resData.file || resData.path || "";

  let collection = (resData.collection || runOptions.collection || "").trim();
  let filterFull = (resData.filterFull || runOptions.filterFull || "").trim();
  const skus = Array.isArray(resData.skus) && resData.skus.length > 0
    ? resData.skus
    : (Array.isArray(runOptions.skus) ? runOptions.skus : []);

  let companion = null;
  if (rawFile && existsSync(rawFile)) {
    companion = ensureCompanionFilesFromXlsx(rawFile);
  }

  const xlsxFileName = rawFile ? basename(rawFile) : (resData.name || "");
  const baseName = companion?.baseName || (xlsxFileName ? xlsxFileName.replace(/\.xlsx$/i, "") : "");

  // Infere coleção e filtro FULL pelo nome-base caso não tenham vindo explicitamente
  if (!collection && baseName && !/^planilha_sankhya/i.test(baseName)) {
    const withoutTs = baseName.replace(/_\d{10,}$/, "");
    if (/_FULL$/i.test(withoutTs)) {
      collection = withoutTs.replace(/_FULL$/i, "").replace(/_/g, " ").trim();
      if (!filterFull || filterFull.toLowerCase() === "all") filterFull = "FULL";
    } else if (/_STANDARD$/i.test(withoutTs)) {
      collection = withoutTs.replace(/_STANDARD$/i, "").replace(/_/g, " ").trim();
      if (!filterFull || filterFull.toLowerCase() === "all") filterFull = "STANDARD";
    } else {
      collection = withoutTs.replace(/_/g, " ").trim();
    }
  }

  const isSuccess = Boolean(
    resData.success !== false &&
    total > 0 &&
    semCodigo === 0 &&
    naoEncontrados.length === 0 &&
    (rawFile || xlsxFileName)
  );

  // Caso de borda 1: Terminou sem itens ou com erro -> NÃO envia arquivo nem botões de download
  if (!isSuccess) {
    let reasonText = "";
    const filterLabel = filterFull && filterFull.toLowerCase() !== "all" ? ` com filtro ${filterFull.toUpperCase()}` : "";
    if (total === 0 && naoEncontrados.length === 0 && !resData.error) {
      if (collection) {
        reasonText = `Nenhum produto encontrado para ${collection.toUpperCase()}${filterLabel}.`;
      } else if (skus.length > 0) {
        reasonText = `Nenhum produto encontrado para ${skus.join(", ")}${filterLabel}.`;
      } else {
        reasonText = `Nenhum produto encontrado na consulta ao Sankhya${filterLabel}.`;
      }
    } else if (resData.error) {
      reasonText = String(resData.error)
        .replace(/^[❌⚠️🛑\s]+/u, "")
        .trim();
    } else if (naoEncontrados.length > 0) {
      reasonText = `Não foi possível gerar a planilha: SKU(s) não encontrado(s) no Sankhya (${naoEncontrados.join(", ")}).`;
    } else if (semCodigo > 0) {
      reasonText = `Não foi possível liberar o lote: ${semCodigo} item(ns) retornaram sem Código Sankhya válido.`;
    } else {
      reasonText = "A consulta ao Sankhya terminou sem gerar planilha.";
    }

    const errKey = baseName || `${collection || skus.join("_") || "err"}_${total}_${semCodigo}`;
    return {
      isSuccess: false,
      msgKey: `agent0_err_${errKey}`,
      text: reasonText,
      extraHtml: "",
      files: [],
    };
  }

  // Caso de sucesso: monta texto curto sem emoji de abertura e sem "reportando:"
  const textParts = [`Planilha pronta: ${total} ${total === 1 ? "produto" : "produtos"}`];
  if (collection) {
    textParts.push(`coleção ${collection.toUpperCase()}`);
  }
  if (filterFull && filterFull.toLowerCase() !== "all") {
    textParts.push(`filtro ${filterFull.toUpperCase()}`);
  }
  let text = textParts.join(" · ") + ".";

  const warnings = [
    ...(Array.isArray(resData.warnings) ? resData.warnings : []),
    ...(Array.isArray(companion?.warnings) ? companion.warnings : []),
  ];

  const csvName = `${baseName}.csv`;
  const txtName = `${baseName}.txt`;
  const xlsxName = `${baseName}.xlsx`;

  const hasCsv = companion ? Boolean(companion.csvPath && existsSync(companion.csvPath)) : true;
  const hasTxt = companion ? Boolean(companion.txtPath && existsSync(companion.txtPath)) : true;
  const hasXlsx = companion ? Boolean(companion.xlsxPath && existsSync(companion.xlsxPath)) : true;

  if ((!hasCsv || !hasTxt) && warnings.length > 0) {
    text += ` (Aviso: não foi possível gerar ${[!hasCsv ? "CSV" : null, !hasTxt ? "TXT" : null].filter(Boolean).join("/")}; o arquivo XLSX está disponível abaixo.)`;
  }

  const csvSize = companion?.csvSize || resData.sizes?.csv || 0;
  const txtSize = companion?.txtSize || resData.sizes?.txt || 0;
  const xlsxSize = companion?.xlsxSize || resData.sizes?.xlsx || 0;

  const primaryName = hasCsv ? csvName : xlsxName;
  const primarySize = hasCsv ? (csvSize || xlsxSize) : xlsxSize;
  const sizeLabel = formatFileSizePt(primarySize);

  const formatsList = [
    hasCsv ? "CSV" : null,
    hasTxt ? "TXT" : null,
    hasXlsx ? "XLSX" : null,
  ].filter(Boolean);

  const csvUrl = `/uploads/${encodeURIComponent(csvName)}`;
  const txtUrl = `/uploads/${encodeURIComponent(txtName)}`;
  const xlsxUrl = `/uploads/${encodeURIComponent(xlsxName)}`;

  const extraHtml = `
    <div class="wa-file-card wa-data-block" data-base-name="${escapeHtmlAttr(baseName)}">
      <div class="wa-file-card-body">
        <div class="wa-file-card-icon" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path>
            <polyline points="14 2 14 8 20 8"></polyline>
            <line x1="8" y1="13" x2="16" y2="13"></line>
            <line x1="8" y1="17" x2="16" y2="17"></line>
            <line x1="10" y1="9" x2="9" y2="9"></line>
          </svg>
        </div>
        <div class="wa-file-card-info">
          <div class="wa-file-card-name" title="${escapeHtmlAttr(primaryName)}">${escapeHtmlAttr(primaryName)}</div>
          <div class="wa-file-card-meta">${total} ${total === 1 ? "item" : "itens"}${sizeLabel !== "—" ? ` · ${escapeHtmlAttr(sizeLabel)}` : ""} · ${escapeHtmlAttr(formatsList.join(" · "))}</div>
        </div>
      </div>
      <div class="wa-bubble-actions wa-file-card-actions">
        ${hasCsv ? `<button type="button" class="wa-bubble-action-btn wa-file-btn-primary" onclick="downloadFileWithAuth('${csvUrl}', '${escapeHtmlAttr(csvName)}', this)">Baixar CSV</button>` : ""}
        ${hasTxt ? `<button type="button" class="wa-bubble-action-btn" onclick="downloadFileWithAuth('${txtUrl}', '${escapeHtmlAttr(txtName)}', this)">Baixar TXT</button>` : ""}
        ${hasXlsx ? `<button type="button" class="wa-bubble-action-btn" onclick="downloadFileWithAuth('${xlsxUrl}', '${escapeHtmlAttr(xlsxName)}', this)">Baixar XLSX</button>` : ""}
      </div>
    </div>
  `.trim();

  const files = [];
  if (hasCsv) {
    files.push({
      name: csvName,
      path: companion?.csvPath || csvName,
      size: csvSize,
      type: "csv",
      downloadUrl: csvUrl,
    });
  }
  if (hasTxt) {
    files.push({
      name: txtName,
      path: companion?.txtPath || txtName,
      size: txtSize,
      type: "txt",
      downloadUrl: txtUrl,
    });
  }
  if (hasXlsx) {
    files.push({
      name: xlsxName,
      path: companion?.xlsxPath || rawFile || xlsxName,
      size: xlsxSize,
      type: "xlsx",
      downloadUrl: xlsxUrl,
    });
  }

  return {
    isSuccess: true,
    msgKey: `agent0_file_${baseName}`,
    baseName,
    text,
    extraHtml,
    files,
    metrics: {
      total,
      comCodigo: total,
      semCodigo,
      naoEncontrados,
    },
    collection: collection ? collection.toUpperCase() : null,
    filterFull: filterFull ? filterFull.toUpperCase() : null,
  };
}


