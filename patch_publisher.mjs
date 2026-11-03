import fs from 'node:fs';
import path from 'node:path';

const file = path.resolve('agent3-rpa-magis5/src/publisher.mjs');
let content = fs.readFileSync(file, 'utf8');

// Procura "const atributos = product.atributos || {};"
const needle = "const atributos = product.atributos || {};";
if (!content.includes(needle)) {
  console.error("Needle não encontrada!");
  process.exit(1);
}

const replacement = `const atributos = product.atributos || {};

  // 7.0 Preenchimento de Campos Obrigatórios de Conectividade / RF (ex: Bluetooth/Wi-Fi/RF)
  try {
    const rfLabels = page.locator('label:has-text("bluetoo"), label:has-text("Radio"), label:has-text("Frequência"), label:has-text("Frequencia")');
    const rfCount = await rfLabels.count();
    for (let r = 0; r < rfCount; r++) {
      const lbl = rfLabels.nth(r);
      if (await lbl.isVisible().catch(() => false)) {
        const parentBox = lbl.locator('xpath=..');
        const sel = parentBox.locator('select').first();
        const inp = parentBox.locator('input').first();
        if (await sel.isVisible().catch(() => false)) {
          await sel.selectOption({ label: "Não" }).catch(() => sel.selectOption("Não").catch(() => {}));
          console.log('  • Informações Obrigatórias (Bluetooth/RF): selecionado "Não"');
        } else if (await inp.isVisible().catch(() => false)) {
          await inp.fill("Não");
          console.log('  • Informações Obrigatórias (Bluetooth/RF): preenchido "Não"');
        }
      }
    }
  } catch (err) {
    console.warn("  ⚠️ Aviso ao verificar campos obrigatórios de rádio frequência:", err.message);
  }`;

content = content.replace(needle, replacement);
fs.writeFileSync(file, content, 'utf8');
console.log("SUCESSO: patch aplicado em publisher.mjs");
