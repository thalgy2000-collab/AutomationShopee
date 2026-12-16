#!/usr/bin/env node
/**
 * enquadrar_3x4.mjs — Utilitário CLI para enquadramento dual (1:1 & 3:4) Shopee
 *
 * Cria automaticamente as subpastas:
 *   - [SKU]/1x1/  (Fotos quadradas 1200x1200 px)
 *   - [SKU]/3x4/  (Fotos verticais 900x1200 px)
 *
 * Uso:
 *   node agent1-scraper/enquadrar_3x4.mjs --sku C02883BLPP
 *   node agent1-scraper/enquadrar_3x4.mjs --dir agent1-scraper/downloads/C02883BLPP
 *   node agent1-scraper/enquadrar_3x4.mjs --all
 *   node agent1-scraper/enquadrar_3x4.mjs --file downloads/C02883BLPP/01.jpg
 *
 * Opções adicionais:
 *   --mode auto|pad_white|smart_blur|crop_sides  (padrão: auto)
 *   --quality 92                                 (padrão: 92)
 */

import { resolve, join, basename } from "node:path";
import { existsSync, realpathSync } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname } from "node:path";
import {
  enquadrarArquivo3x4,
  organizarPastaSkuDual,
  SHOPEE_3X4_WIDTH,
  SHOPEE_3X4_HEIGHT,
  SHOPEE_1X1_WIDTH,
  SHOPEE_1X1_HEIGHT,
  ORIGINALS_DIRNAME,
} from "./image3x4.mjs";
import { findExistingModelDir } from "./scraper.mjs";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const DOWNLOADS_DIR = resolve(SCRIPT_DIR, "downloads");

function parseArgs() {
  const args = process.argv.slice(2);
  const options = {
    sku: null,
    dir: null,
    file: null,
    all: false,
    force: false,
    mode: "auto",
    quality: 94,
  };

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if ((arg === "--sku" || arg === "-s") && args[i + 1]) {
      options.sku = args[++i].trim().toUpperCase();
    } else if ((arg === "--dir" || arg === "-d") && args[i + 1]) {
      options.dir = resolve(args[++i]);
    } else if ((arg === "--file" || arg === "-f") && args[i + 1]) {
      options.file = resolve(args[++i]);
    } else if (arg === "--all" || arg === "-a") {
      options.all = true;
    } else if (arg === "--force") {
      options.force = true;
    } else if (arg === "--mode" && args[i + 1]) {
      options.mode = args[++i].toLowerCase();
    } else if (arg === "--quality" && args[i + 1]) {
      options.quality = parseInt(args[++i], 10);
    }
  }

  return options;
}

async function main() {
  const opts = parseArgs();

  console.log("═══════════════════════════════════════════════════════════════");
  console.log("  📸 ENQUADRADOR INTELIGENTE DUAL (1:1 & 3:4) SHOPEE");
  console.log(`  Formatos: 1x1 (${SHOPEE_1X1_WIDTH}x${SHOPEE_1X1_HEIGHT}) e 3x4 (${SHOPEE_3X4_WIDTH}x${SHOPEE_3X4_HEIGHT}) | Modo: ${opts.mode} | Qualidade: ${opts.quality}%`);
  console.log("═══════════════════════════════════════════════════════════════\n");

  if (opts.file) {
    if (!existsSync(opts.file)) {
      console.error(`❌ Arquivo não encontrado: ${opts.file}`);
      process.exit(1);
    }
    console.log(`Processando arquivo único: ${opts.file}`);
    const res = await enquadrarArquivo3x4(opts.file, null, opts);
    console.log(`✅ Concluído! Modo aplicado: ${res.modeUsed} (${res.width}x${res.height})`);
    return;
  }

  let targetDirs = [];

  if (opts.sku) {
    const rawSkus = opts.sku.split(/[,;\s]+/).map(s => s.trim().toUpperCase()).filter(Boolean);
    for (const singleSku of rawSkus) {
      const foundDir = await findExistingModelDir(DOWNLOADS_DIR, singleSku);
      if (foundDir) {
        targetDirs.push(foundDir);
      } else {
        const directCandidate = join(DOWNLOADS_DIR, singleSku);
        if (existsSync(directCandidate)) {
          targetDirs.push(directCandidate);
        } else {
          console.warn(`⚠️ Pasta de downloads não encontrada para o SKU: ${singleSku}`);
        }
      }
    }
  } else if (opts.dir) {
    if (!existsSync(opts.dir)) {
      console.error(`❌ Pasta não encontrada: ${opts.dir}`);
      process.exit(1);
    }
    targetDirs.push(opts.dir);
  } else if (opts.all) {
    if (!existsSync(DOWNLOADS_DIR)) {
      console.error(`❌ Pasta de downloads não encontrada: ${DOWNLOADS_DIR}`);
      process.exit(1);
    }
    // Coleta todas as pastas de SKUs dentro de DOWNLOADS_DIR
    const entries = await readdir(DOWNLOADS_DIR, { withFileTypes: true });
    for (const ent of entries) {
      if (ent.isDirectory()) {
        const full = join(DOWNLOADS_DIR, ent.name);
        targetDirs.push(full);
      }
    }
  } else {
    console.log("ℹ️ Nenhum alvo especificado. Uso:");
    console.log("  node agent1-scraper/enquadrar_3x4.mjs --sku <SKU>");
    console.log("  node agent1-scraper/enquadrar_3x4.mjs --dir <caminho_da_pasta>");
    console.log("  node agent1-scraper/enquadrar_3x4.mjs --file <caminho_do_arquivo>");
    console.log("  node agent1-scraper/enquadrar_3x4.mjs --all");
    process.exit(0);
  }

  if (targetDirs.length === 0) {
    console.error("❌ Nenhuma pasta válida encontrada para processamento.");
    process.exit(1);
  }

  let grandTotalProcessed = 0;
  let grandReframed = 0;
  let grandAlreadyStandard = 0;
  const manualReviewSkus = [];
  const seenPhysical = new Set();

  const processSingleSkuDir = async (skuDir, label) => {
    let realPath = skuDir;
    try {
      realPath = realpathSync(skuDir);
    } catch {}
    if (seenPhysical.has(realPath)) {
      return;
    }
    seenPhysical.add(realPath);

    console.log(`📁 Processando pasta SKU: ${label}`);
    const res = await organizarPastaSkuDual(realPath, opts);
    console.log(
      `  ✅ ${res.totalFiles} fotos (${res.reframedCount || 0} reenquadradas, ${res.alreadyStandardCount || 0} já no padrão)` +
      (res.needsManualReview ? ` | ⚠️ Revisar manualmente: ${res.manualReviewFiles.map(m => m.file).join(", ")}` : "")
    );
    grandTotalProcessed += res.totalFiles;
    grandReframed += res.reframedCount || 0;
    grandAlreadyStandard += res.alreadyStandardCount || 0;
    if (res.needsManualReview) {
      manualReviewSkus.push({ sku: label, files: res.manualReviewFiles });
    }
  };

  for (const dir of targetDirs) {
    try {
      const dirEntries = await readdir(dir, { withFileTypes: true });
      const hasImages = dirEntries.some(e => e.isFile() && /\.(jpe?g|png|webp)$/i.test(e.name));

      if (hasImages) {
        await processSingleSkuDir(dir, basename(dir));
      } else {
        // Se for uma pasta que contém subpastas de SKUs (como C0, ADV, etc.)
        for (const sub of dirEntries) {
          if (sub.isDirectory() && sub.name !== "1x1" && sub.name !== "3x4" && sub.name !== ORIGINALS_DIRNAME) {
            const subDir = join(dir, sub.name);
            const subFiles = await readdir(subDir, { withFileTypes: true });
            if (subFiles.some(e => e.isFile() && /\.(jpe?g|png|webp)$/i.test(e.name))) {
              await processSingleSkuDir(subDir, `${sub.name} (em ${basename(dir)})`);
            }
          }
        }
      }
    } catch (err) {
      console.warn(`  ⚠️ Erro ao processar ${dir}: ${err.message}`);
    }
  }

  console.log("\n═══════════════════════════════════════════════════════════════");
  console.log(`🏁 Concluído! Total de fotos: ${grandTotalProcessed} (${grandReframed} reenquadradas, ${grandAlreadyStandard} já no padrão)`);
  if (manualReviewSkus.length > 0) {
    console.log(`⚠️ SKUs marcados para revisão manual (${manualReviewSkus.length}): ${manualReviewSkus.map(s => s.sku).join(", ")}`);
  }
  console.log("═══════════════════════════════════════════════════════════════\n");
}

main().catch((err) => {
  console.error("❌ Erro fatal:", err);
  process.exit(1);
});
