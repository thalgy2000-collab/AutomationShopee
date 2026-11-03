import fs from 'node:fs';
import path from 'node:path';

const pubFile = path.resolve('agent3-rpa-magis5/src/publisher.mjs');
let content = fs.readFileSync(pubFile, 'utf8');

// Adiciona uma verificação final de Bluetooth / RF logo antes do salvamento da tela (seção 11 de salvar)
const saveAnchor = 'console.log("💾 Salvando anúncio no Magis5...");';
const extraRfCheck = `// Garantia Final: Verificar se o campo de RF/Bluetooth ainda está pendente antes de clicar em salvar
    try {
      const rfLabelsFinal = page.locator('label:has-text("bluetoo"), label:has-text("Radio"), label:has-text("Frequência"), label:has-text("Frequencia"), label:has-text("RF")');
      const rfFinalCount = await rfLabelsFinal.count();
      for (let r = 0; r < rfFinalCount; r++) {
        const lbl = rfLabelsFinal.nth(r);
        if (await lbl.isVisible().catch(() => false)) {
          const parentBox = lbl.locator('xpath=..');
          const sel = parentBox.locator('select').first();
          const inp = parentBox.locator('input').first();
          if (await sel.isVisible().catch(() => false)) {
            await sel.selectOption({ label: "Não" }).catch(() => sel.selectOption("Não").catch(() => {}));
            console.log('  • [Antes de Salvar] Informações Obrigatórias (Bluetooth/RF): selecionado "Não"');
          } else if (await inp.isVisible().catch(() => false)) {
            await inp.fill("Não");
            console.log('  • [Antes de Salvar] Informações Obrigatórias (Bluetooth/RF): preenchido "Não"');
          }
        }
      }
    } catch (_) {}

    console.log("💾 Salvando anúncio no Magis5...");`;

if (!content.includes('[Antes de Salvar] Informações Obrigatórias (Bluetooth/RF)')) {
  content = content.replace(saveAnchor, extraRfCheck);
  fs.writeFileSync(pubFile, content, 'utf8');
  console.log('✓ publisher.mjs atualizado com dupla checagem de Bluetooth/RF antes de salvar.');
} else {
  console.log('Já atualizado.');
}
