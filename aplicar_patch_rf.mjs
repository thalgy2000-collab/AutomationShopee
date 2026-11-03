import fs from 'node:fs';
import path from 'node:path';

const file = path.resolve('agent3-rpa-magis5/src/publisher.mjs');
let content = fs.readFileSync(file, 'utf8');

// Linha 523: const fichaFields = page.locator('input[id^="field_optional_"], select[id^="field_optional_"]');
const oldLine = 'page.locator(\'input[id^="field_optional_"], select[id^="field_optional_"]\')';
if (!content.includes(oldLine)) {
  console.error("Linha fichaFields não encontrada!");
  process.exit(1);
}

// 1. Amplia o locator para pegar tanto opcionais quanto obrigatórios (ex: field_required_ ou field_optional_)
// 2. Adiciona o bloco de preenchimento explícito do campo Obrigatório de Rádio Frequência
const newLine = `page.locator('input[id*="field_"], select[id*="field_"]')`;
content = content.replace(oldLine, newLine);

// Agora adiciona a lógica de preenchimento de campos obrigatórios (Bluetooth / RF) logo após a Ficha Técnica ser gerada
const anchor = 'console.log("⚙️ Gerando Ficha Técnica...");';
const rfLogic = `console.log("⚙️ Gerando Ficha Técnica...");

    // Garante resposta "Não" para campos de Rádio Frequência / Bluetooth / Wi-Fi obrigatórios
    await page.waitForTimeout(1500);
    try {
      const rfInputs = page.locator('input[id*="radio"], select[id*="radio"], input[name*="radio"], select[name*="radio"], input[id*="field_required_"], select[id*="field_required_"]');
      const rfLabels = page.locator('label:has-text("bluetoo"), label:has-text("Radio"), label:has-text("Frequência"), label:has-text("Frequencia"), label:has-text("RF")');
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
    } catch (e) {
      console.warn("  ⚠️ Falha ao preencher RF:", e.message);
    }
`;

content = content.replace(anchor, rfLogic);
fs.writeFileSync(file, content, 'utf8');
console.log("PATCH APLICADO COM SUCESSO!");
