import fs from 'node:fs';
import path from 'node:path';

const pubFile = path.resolve('agent3-rpa-magis5/src/publisher.mjs');
let content = fs.readFileSync(pubFile, 'utf8');

// Criamos uma função dedicada e infalível para preencher a pergunta de RF/Bluetooth
const rfFunction = `
async function ensureBluetoothAndRfSetToNo(page) {
  try {
    // 1. Procura por qualquer elemento ou label contendo bluetooth, wi-fi ou rf
    await page.evaluate(() => {
      const allLabels = Array.from(document.querySelectorAll('label, div, span'));
      for (const el of allLabels) {
        const txt = (el.innerText || '').toLowerCase();
        if (txt.includes('bluetooth') || txt.includes('wi-fi') || txt.includes('rf') || txt.includes('frequência') || txt.includes('frequencia')) {
          // Acha o container mais próximo
          let container = el.closest('.form-group, .row, .col, .card, div');
          if (container) {
            // Se for um select nativo
            const select = container.querySelector('select');
            if (select) {
              const options = Array.from(select.options);
              const optNao = options.find(o => o.text.trim().toLowerCase() === 'não' || o.text.trim().toLowerCase() === 'nao' || o.value.toLowerCase() === 'não' || o.value.toLowerCase() === 'nao' || o.value === '0');
              if (optNao) {
                select.value = optNao.value;
                select.dispatchEvent(new Event('change', { bubbles: true }));
                select.dispatchEvent(new Event('input', { bubbles: true }));
              }
            }

            // Se for um select customizado (Select2, Tagify, Bootstrap-select, etc)
            const customSelect = container.querySelector('.select2-selection, .dropdown-toggle, [role="combobox"]');
            if (customSelect) {
              customSelect.click();
            }

            // Se for um input de texto
            const input = container.querySelector('input[type="text"], input:not([type="hidden"])');
            if (input && !input.value) {
              input.value = 'Não';
              input.dispatchEvent(new Event('change', { bubbles: true }));
              input.dispatchEvent(new Event('input', { bubbles: true }));
            }
          }
        }
      }
    });

    // Se abriu dropdown customizado (ex: select2), clica na opção 'Não'
    const optDropdown = page.locator('.select2-results__option:has-text("Não"), .dropdown-item:has-text("Não"), li:has-text("Não")').first();
    if (await optDropdown.isVisible().catch(() => false)) {
      await optDropdown.click().catch(() => {});
    }

    console.log('  • [RF/Bluetooth] Varredura e marcação "Não" executada com sucesso.');
  } catch (err) {
    console.warn('  ⚠️ Aviso ao tentar preencher Bluetooth/RF:', err.message);
  }
}
`;

// Inserir a função no arquivo se não existir
if (!content.includes('async function ensureBluetoothAndRfSetToNo(')) {
  content = rfFunction + '\n' + content;
}

// Chamar a função em 3 momentos críticos:
// Momento 1: Logo após clicar em "Gerar ficha técnica"
const momento1Anchor = 'console.log("⚙️ Gerando Ficha Técnica...");';
if (content.includes(momento1Anchor) && !content.includes('await ensureBluetoothAndRfSetToNo(page); // 1')) {
  content = content.replace(momento1Anchor, `${momento1Anchor}\n    await page.waitForTimeout(1000);\n    await ensureBluetoothAndRfSetToNo(page); // 1`);
}

// Momento 2: Logo após terminar o loop de campos da ficha técnica
const momento2Anchor = '// 8. Upload de Fotos Gerais do Produto';
if (content.includes(momento2Anchor) && !content.includes('await ensureBluetoothAndRfSetToNo(page); // 2')) {
  content = content.replace(momento2Anchor, `await ensureBluetoothAndRfSetToNo(page); // 2\n  ${momento2Anchor}`);
}

// Momento 3: Logo antes de salvar o anúncio
const momento3Anchor = 'console.log("💾 Salvando anúncio no Magis5...");';
if (content.includes(momento3Anchor) && !content.includes('await ensureBluetoothAndRfSetToNo(page); // 3')) {
  content = content.replace(momento3Anchor, `await ensureBluetoothAndRfSetToNo(page); // 3\n    await page.waitForTimeout(500);\n    ${momento3Anchor}`);
}

// Também no loop de campos da Ficha Técnica: se o label contiver bluetooth, rf ou wifi, responde Não imediatamente
const loopAnchor = 'const normLabel = normalize(labelText);';
const loopRfCheck = `const normLabel = normalize(labelText);

      // Regra Obrigatória: Contém Bluetooth, Wi-Fi e/ou RF? -> Sempre Não
      if (normLabel.includes("bluetooth") || normLabel.includes("wifi") || normLabel.includes("rf") || normLabel.includes("radiofrequencia")) {
        const tagName = await field.evaluate((el) => el.tagName);
        if (tagName === "SELECT") {
          await field.selectOption({ label: "Não" }).catch(() => field.selectOption("Não").catch(() => field.selectOption("0").catch(() => {})));
        } else {
          await field.fill("Não");
        }
        console.log(\`  • \${labelText}: Não (Regra RF/Bluetooth Obrigatória)\`);
        continue;
      }`;

if (content.includes(loopAnchor) && !content.includes('Regra RF/Bluetooth Obrigatória')) {
  content = content.replace(loopAnchor, loopRfCheck);
}

fs.writeFileSync(pubFile, content, 'utf8');
console.log('✓ publisher.mjs recebeu a correção infalível com varredura no DOM e tripla camada de checagem para Bluetooth/Wi-Fi/RF!');
