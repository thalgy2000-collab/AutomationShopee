import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '../../agent3-rpa-magis5/node_modules/playwright/index.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '../..');
const AGENT6_DIR = path.resolve(__dirname, '..');
const PROFILE_DIR = path.resolve(AGENT6_DIR, '.chatgpt_profile');

/**
 * Executa o RPA no ChatGPT Web para gerar uma imagem humanizada vestindo a peça.
 *
 * @param {Object} params
 * @param {string} params.sku - SKU do produto
 * @param {number} params.variationIndex - Índice da variação (1 a 4)
 * @param {string} params.promptText - Prompt completo renderizado
 * @param {string} params.sourcePhotoAbs - Caminho absoluto da melhor foto original do produto
 * @param {string} params.baseModelAbs - Caminho absoluto da foto de modelo base
 * @param {string} params.outputAbsPath - Onde salvar o PNG gerado
 * @param {boolean} [params.headless=false] - Modo headless (padrão false para contornar proteções e permitir acompanhamento)
 * @returns {Promise<{ ok: boolean, reason?: string, attempts: number, imagePath?: string }>}
 */
export async function generateVariationWithChatGPT({
  sku,
  variationIndex,
  promptText,
  sourcePhotoAbs,
  baseModelAbs,
  outputAbsPath,
  headless = false,
}) {
  fs.mkdirSync(PROFILE_DIR, { recursive: true });
  fs.mkdirSync(path.dirname(outputAbsPath), { recursive: true });

  console.log(`\n🤖 [RPA ChatGPT Web] Iniciando sessão para SKU ${sku} (Variação ${variationIndex})...`);
  console.log(`   Foto da peça: ${path.basename(sourcePhotoAbs)}`);
  if (baseModelAbs) console.log(`   Modelo base:  ${path.basename(baseModelAbs)}`);

  const context = await chromium.launchPersistentContext(PROFILE_DIR, {
    channel: 'chrome',
    headless,
    viewport: { width: 1366, height: 850 },
    args: [
      '--disable-blink-features=AutomationControlled',
      '--start-maximized',
    ],
  });

  const page = context.pages()[0] || (await context.newPage());
  page.setDefaultTimeout(90000);

  try {
    console.log('   Navegando para https://chatgpt.com...');
    await page.goto('https://chatgpt.com', { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(3000);

    // 1. Verifica se está logado
    const isLoginScreen = await page.$('button[data-testid="login-button"], a[href*="/login"]');
    if (isLoginScreen) {
      console.warn('   ⚠️ Sessão do ChatGPT não está logada! Execute "node agent6-ai-images/scripts/login_chatgpt.mjs" para fazer login uma vez.');
      return {
        ok: false,
        reason: 'Sessão do ChatGPT não autenticada no perfil do navegador. Faça login primeiro.',
        attempts: 1,
      };
    }

    // 2. Localiza a caixa de prompt
    const promptInput = await page.waitForSelector(
      '#prompt-textarea, div[contenteditable="true"], textarea',
      { state: 'visible', timeout: 30000 }
    );

    if (!promptInput) {
      throw new Error('Campo de prompt do ChatGPT não encontrado.');
    }

    // 3. Upload das 2 imagens de referência (Peça + Modelo Base)
    console.log('   Anexando foto(s) de referência (uma por vez)...');
    for (const filePath of [sourcePhotoAbs, baseModelAbs].filter(Boolean)) {
      let inputs = await page.$$('input[type="file"]');
      if (inputs.length === 0) {
        const attachBtn = await page.$(
          'button[aria-label*="Attach"], button[aria-label*="anexar"], button[aria-label*="Upload"], button[data-testid*="attach"], button[data-testid="composer-plus-btn"]'
        );
        if (attachBtn) {
          await attachBtn.click();
          await page.waitForTimeout(1000);
          inputs = await page.$$('input[type="file"]');
        }
      }
      if (inputs.length === 0) {
        throw new Error('Campo de upload de arquivos do ChatGPT não encontrado.');
      }
      await inputs[inputs.length - 1].setInputFiles([filePath]);
      console.log(`   • Anexado: ${path.basename(filePath)}`);
      await page.waitForTimeout(4000);
    }

    // Aguarda o upload e o processamento dos anexos pelo ChatGPT
    console.log('   Aguardando upload e processamento dos anexos...');
    await page.waitForTimeout(5000);

    // 4. Preenche o prompt
    console.log('   Digitando prompt detalhado de catálogo...');
    await promptInput.click();
    await promptInput.fill(promptText);
    await page.waitForTimeout(1000);

    // 5. Clica no botão Enviar (ou aperta Enter)
    console.log('   Enviando solicitação...');
    const sendButton = await page.$(
      'button[data-testid="send-button"]:not([disabled]), button[aria-label*="Send"]:not([disabled])'
    );
    if (sendButton) {
      await sendButton.click();
    } else {
      await promptInput.press('Enter');
    }

    // 6. Aguarda a IA iniciar a geração e terminar
    console.log('   Aguardando geração da imagem pelo ChatGPT (DALL-E)...');

    let imageBuffer = null;
    let failureReason = null;
    const startWait = Date.now();
    const timeoutMs = 120000; // 2 minutos máximo

    while (Date.now() - startWait < timeoutMs) {
      // Verifica mensagens de erro ou bloqueio de segurança
      const errorElem = await page.$(
        'div[data-testid*="error"], div[class*="error"], div[role="alert"]'
      );
      if (errorElem) {
        const errText = await errorElem.innerText();
        if (/limit|limite/i.test(errText)) {
          failureReason = `Limite do ChatGPT atingido: ${errText.slice(0, 150)}`;
          break;
        }
        if (/policy|content|diretriz|política/i.test(errText)) {
          failureReason = `Bloqueado por política de conteúdo do ChatGPT: ${errText.slice(0, 150)}`;
          break;
        }
      }

      // Procura por imagem gerada no bloco do assistente
      const imgElements = await page.$$(
        'div[data-message-author-role="assistant"] img, article img[src*="oaiusercontent"], article img[alt*="image"], div[class*="image"] img'
      );

      for (const img of imgElements) {
        const src = await img.getAttribute('src');
        if (src && (src.includes('oaiusercontent') || src.startsWith('blob:') || src.startsWith('data:image') || src.includes('files/'))) {
          // Obtém os bytes da imagem via evaluate dentro da página para aproveitar os cookies/sessão
          try {
            const base64Data = await page.evaluate(async (imgSrc) => {
              const resp = await fetch(imgSrc);
              const blob = await resp.blob();
              return new Promise((resolve) => {
                const reader = new FileReader();
                reader.onloadend = () => resolve(reader.result.split(',')[1]);
                reader.readAsDataURL(blob);
              });
            }, src);

            if (base64Data && base64Data.length > 1000) {
              imageBuffer = Buffer.from(base64Data, 'base64');
              console.log('   ✔ Imagem capturada com sucesso do navegador!');
              break;
            }
          } catch {
            // Continua aguardando
          }
        }
      }

      if (imageBuffer) break;

      // Verifica se o ChatGPT parou de digitar e não gerou imagem
      const isGenerating = await page.$(
        'button[data-testid="stop-button"], button[aria-label*="Stop"]'
      );
      if (!isGenerating && Date.now() - startWait > 35000) {
        // Se já passou 35s e o botão de parar não existe mais, pode ter terminado ou respondido só em texto
        const lastMessage = await page.$(
          'div[data-message-author-role="assistant"]:last-of-type'
        );
        if (lastMessage) {
          const txt = await lastMessage.innerText();
          if (/não consigo|i cannot|sorry|desculpe|política|policy/i.test(txt)) {
            failureReason = `Resposta da IA sem imagem: ${txt.slice(0, 160)}`;
            break;
          }
        }
      }

      await page.waitForTimeout(3000);
    }

    if (!imageBuffer) {
      return {
        ok: false,
        reason: failureReason || 'Tempo limite esgotado sem renderização da imagem pelo ChatGPT.',
        attempts: 1,
      };
    }

    // 7. Salva o arquivo no destino
    fs.writeFileSync(outputAbsPath, imageBuffer);
    console.log(`   ✔ Imagem salva no disco: ${path.relative(ROOT_DIR, outputAbsPath)}`);

    return {
      ok: true,
      attempts: 1,
      imagePath: outputAbsPath,
    };
  } catch (err) {
    console.error('   ✖ Erro no RPA do ChatGPT:', err.message);
    return {
      ok: false,
      reason: `Falha na automação do ChatGPT: ${err.message}`,
      attempts: 1,
    };
  } finally {
    await context.close();
  }
}
