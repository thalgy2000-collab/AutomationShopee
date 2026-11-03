import fs from 'node:fs';
import path from 'node:path';

const pubFile = path.resolve('agent3-rpa-magis5/src/publisher.mjs');
let content = fs.readFileSync(pubFile, 'utf8');

// Código para expandir seções colapsadas ("Informações obrigatórias" e "Informações opcionais")
const expandLogic = `
    // Expandir blocos retráteis/minimizados ("Informações obrigatórias" e "Informações opcionais")
    try {
      console.log("📂 Expandindo blocos de Informações Obrigatórias e Opcionais...");
      const collapseHeaders = page.locator('div, span, a, h4, h5, button').filter({ hasText: /Informações\\s+(obrigatórias|opcionais|adicionais)/i });
      const cCount = await collapseHeaders.count();
      for (let c = 0; c < cCount; c++) {
        const item = collapseHeaders.nth(c);
        if (await item.isVisible().catch(() => false)) {
          // Verifica se o container está colapsado ou fechado
          const isClosed = await item.evaluate((el) => {
            const card = el.closest('.card, .m-portlet, .accordion, .collapse-group, div');
            if (!card) return false;
            // Checa classes ou aria-expanded
            const collapsedEl = card.querySelector('.collapsed, [aria-expanded="false"], .collapse:not(.show)');
            return Boolean(collapsedEl) || el.classList.contains('collapsed') || el.getAttribute('aria-expanded') === 'false';
          }).catch(() => false);

          // Sempre clica se parecer colapsado ou clica no ícone de seta/expandir
          await item.click({ force: true }).catch(() => {});
          await page.waitForTimeout(300);
        }
      }

      // Garante também clique explícito em qualquer elemento com texto exato "Informações opcionais" ou "Informações obrigatórias"
      const optCard = page.locator('text="Informações opcionais"').first();
      if (await optCard.isVisible().catch(() => false)) {
        await optCard.click({ force: true }).catch(() => {});
        await page.waitForTimeout(400);
      }
      const obgCard = page.locator('text="Informações obrigatórias"').first();
      if (await obgCard.isVisible().catch(() => false)) {
        await obgCard.click({ force: true }).catch(() => {});
        await page.waitForTimeout(400);
      }
    } catch (e) {
      console.warn("  ⚠️ Falha ao expandir seções:", e.message);
    }
`;

// Inserir a lógica de expansão logo após gerar a ficha técnica
const targetAfterFicha = 'console.log("  • Ficha técnica gerada com sucesso.");';
if (content.includes(targetAfterFicha) && !content.includes('Expandindo blocos de Informações Obrigatórias')) {
  content = content.replace(targetAfterFicha, `${targetAfterFicha}\n      await page.waitForTimeout(1000);\n${expandLogic}`);
  console.log('✓ Expansão de blocos inserida após a geração da ficha técnica!');
}

// Inserir também imediatamente antes de preencher os campos da Ficha Técnica
const targetBeforeFields = 'console.log(`📋 Preenchendo campos da Ficha Técnica (${Object.keys(atributos).length} atributos)...`);';
if (content.includes(targetBeforeFields) && !content.includes('// Expansao antes do loop')) {
  content = content.replace(targetBeforeFields, `// Expansao antes do loop\n${expandLogic}\n    ${targetBeforeFields}`);
  console.log('✓ Expansão de blocos inserida antes do loop de preenchimento!');
}

fs.writeFileSync(pubFile, content, 'utf8');
console.log('Arquivo publisher.mjs atualizado com sucesso!');
