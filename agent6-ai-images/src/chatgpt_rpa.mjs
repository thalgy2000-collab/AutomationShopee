import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '../../agent3-rpa-magis5/node_modules/playwright/index.mjs';
import { sharp } from '../../agent1-scraper/image3x4.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '../..');
const AGENT6_DIR = path.resolve(__dirname, '..');
const PROFILE_DIR = path.resolve(AGENT6_DIR, '.chatgpt_profile');
const CHATGPT_SCREENSHOTS_DIR = path.resolve(AGENT6_DIR, 'screenshots');

const RATE_LIMIT_COOLDOWN_RE =
  /rate limit|usage limit|limite de uso|you've hit|atingiu o limite|limite de cria[çc][ãa]o de imagens|todas as suas imagens gratuitas|imagens gratuitas por enquanto|used all (?:of )?your free images|image creation limit|image generation limit|free image limit|reached (?:your|the) (?:daily |free )?image[^.]{0,40}limit|too quickly|too many requests|muitas solicita|aguarde.*min|wait.*min|limite de gera[çc][ãa]o|try again later|tente novamente/i;

const CONTENT_POLICY_RE = /content policy|violates our|diretrizes|pol[íi]tica de conte[úu]do/i;

export function detectChatGptQuotaOrPolicyReason(rawText) {
  const clean = String(rawText || '').replace(/\s+/g, ' ').trim();
  if (!clean) return null;
  if (RATE_LIMIT_COOLDOWN_RE.test(clean)) {
    return {
      kind: 'quota',
      reason: `Limite/cooldown do ChatGPT atingido: ${clean.slice(0, 180)}`,
    };
  }
  if (CONTENT_POLICY_RE.test(clean)) {
    return {
      kind: 'policy',
      reason: `Bloqueado por política de conteúdo do ChatGPT: ${clean.slice(0, 180)}`,
    };
  }
  return null;
}

function isPngBuffer(buf) {
  return (
    Buffer.isBuffer(buf) &&
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47
  );
}

function hasValidImageMagicBytes(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return false;
  if (isPngBuffer(buf)) return true;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return true;
  if (
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return true;
  }
  return false;
}

/**
 * Circuit-breaker para o lote do RPA do ChatGPT:
 * após falha de sessão/autenticação, cota esgotada, desafio humano ou timeout, abre o circuito
 * para evitar desperdiçar ~200s por cada SKU/variação restante no lote.
 */
export function createChatGptRpaCircuitBreaker({ maxConsecutiveFailures = 1 } = {}) {
  let open = false;
  let tripReason = null;
  let consecutiveFailures = 0;

  const isSessionOrTimeoutFailure = (result) => {
    if (!result || result.ok) return false;
    if (result.quotaExhausted) return true;
    const code = String(result.errorCode || '').toUpperCase();
    if (
      ['SESSION_UNAUTHENTICATED', 'CHALLENGE_REQUIRED', 'TIMEOUT', 'RPA_FATAL', 'QUOTA_EXHAUSTED'].includes(code)
    ) {
      return true;
    }
    const reason = String(result.reason || '');
    return (
      RATE_LIMIT_COOLDOWN_RE.test(reason) ||
      /tempo limite esgotado|timeout|timed out|sess[aã]o.*n[aã]o autenticada|verifica[cç][aã]o humana|target closed|browser has been closed/i.test(
        reason
      )
    );
  };

  return {
    isOpen: () => open,
    getTripReason: () => tripReason,
    getConsecutiveFailures: () => consecutiveFailures,
    recordResult: (result) => {
      if (result?.ok) {
        consecutiveFailures = 0;
        return false;
      }
      if (isSessionOrTimeoutFailure(result)) {
        consecutiveFailures += 1;
        if (consecutiveFailures >= maxConsecutiveFailures) {
          open = true;
          tripReason = result?.reason || result?.errorCode || 'Falha de sessão ou timeout no ChatGPT RPA';
          return true;
        }
      }
      return open;
    },
  };
}

/**
 * Executa o RPA no ChatGPT Web para gerar uma imagem humanizada (vestuário ou item de pesca/outdoor).
 *
 * @param {Object} params
 * @param {string} params.sku - SKU do produto
 * @param {number} params.variationIndex - Índice da variação (1 a 4)
 * @param {string} params.promptText - Prompt completo renderizado
 * @param {string} params.sourcePhotoAbs - Caminho absoluto da melhor foto original do produto
 * @param {string} [params.baseModelAbs] - Caminho absoluto opcional de foto de modelo base
 * @param {string} params.outputAbsPath - Onde salvar o PNG gerado
 * @param {boolean} [params.headless=false] - Modo headless (padrão false para permitir acompanhamento)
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
  console.log(`   Foto de referência: ${path.basename(sourcePhotoAbs)}`);
  if (baseModelAbs) console.log(`   Modelo base:        ${path.basename(baseModelAbs)}`);

  const context = await chromium.launchPersistentContext(PROFILE_DIR, {
    channel: 'chrome',
    headless,
    acceptDownloads: true,
    viewport: { width: 1366, height: 850 },
    args: [
      '--disable-blink-features=AutomationControlled',
      '--start-maximized',
    ],
  });

  const page = context.pages()[0] || (await context.newPage());
  page.setDefaultTimeout(90000);
  let onResponse = null;

  try {
    console.log('   Navegando para https://chatgpt.com...');
    await page.goto('https://chatgpt.com', { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(3000);

    // 0. Verifica se há desafio anti-bot/verificação humana (nunca tenta contornar automaticamente)
    const pageTitle = await page.title().catch(() => '');
    const hasChallenge =
      /just a moment|attention required|verify you are human/i.test(pageTitle) ||
      Boolean(await page.$('#challenge-running, iframe[src*="challenges.cloudflare.com"]'));
    if (hasChallenge) {
      console.warn('   ⚠️ Verificação humana detectada no navegador do ChatGPT. Conclua manualmente via conectar_chatgpt.bat.');
      return {
        ok: false,
        errorCode: 'CHALLENGE_REQUIRED',
        reason: 'Verificação humana exigida pelo ChatGPT no navegador. Abra conectar_chatgpt.bat e conclua manualmente.',
        attempts: 1,
      };
    }

    // 1. Verifica se está logado
    const isLoginScreen = await page.$(
      'button[data-testid="login-button"], a[data-testid="login-button"], a[href*="/auth/login"]'
    );
    if (isLoginScreen) {
      console.warn('   ⚠️ Sessão do ChatGPT não está logada! Execute "conectar_chatgpt.bat" ou "node agent6-ai-images/scripts/login_chatgpt.mjs" para fazer login.');
      return {
        ok: false,
        errorCode: 'SESSION_UNAUTHENTICATED',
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

    // 3. Upload da(s) imagem(ns) de referência
    console.log('   Anexando foto(s) de referência...');
    for (const filePath of [sourcePhotoAbs, baseModelAbs].filter(Boolean)) {
      let inputs = await page.$$('input[type="file"]:not([webkitdirectory])');
      if (inputs.length === 0) {
        const attachBtn = await page.$(
          'button[aria-label*="Attach"], button[aria-label*="anexar"], button[aria-label*="Adicionar"], button[aria-label*="Upload"], button[data-testid*="attach"], button[data-testid="composer-plus-btn"]'
        );
        if (attachBtn) {
          await attachBtn.click();
          await page.waitForTimeout(1000);
          inputs = await page.$$('input[type="file"]:not([webkitdirectory])');
        }
      }
      if (inputs.length === 0) {
        throw new Error('Campo de upload de arquivos do ChatGPT não encontrado.');
      }
      await inputs[inputs.length - 1].setInputFiles([filePath]);
      console.log(`   • Anexado: ${path.basename(filePath)}`);
      await page.waitForTimeout(2500);
    }

    // 4. Preenche o prompt antes de aguardar liberação do botão Enviar
    console.log('   Preenchendo prompt humanizado...');
    await promptInput.click();
    await promptInput.fill(promptText);
    await page.waitForTimeout(500);

    const typedLength = await promptInput
      .evaluate((el) => (el.innerText || el.value || '').trim().length)
      .catch(() => 0);
    if (typedLength < 20) {
      await promptInput.click();
      await page.keyboard.insertText(promptText);
      await page.waitForTimeout(500);
    }

    // Contabiliza turnos já existentes e registra imagens pré-existentes antes do envio
    const prevTurnCount = await page
      .$$eval('article[data-testid^="conversation-turn-"], div[data-message-author-role]', (els) => els.length)
      .catch(() => 0);

    // 5. Aguarda o término real do upload do anexo (botão Enviar habilitado e sem spinner no composer)
    console.log('   Aguardando conclusão do upload e liberação do botão Enviar...');
    const sendSelector =
      'button[data-testid="send-button"]:not([disabled]), button[aria-label*="Send"]:not([disabled]), button[aria-label*="Enviar"]:not([disabled])';

    let readySendBtn = null;
    const uploadWaitStart = Date.now();
    while (Date.now() - uploadWaitStart < 40000) {
      const uploadingInComposer = await page
        .$eval('form', (form) => {
          const spinners = form.querySelectorAll('[role="progressbar"], [data-state="loading"], svg.animate-spin');
          return spinners.length > 0;
        })
        .catch(() => false);

      const btn = await page.$(sendSelector);
      if (btn && !uploadingInComposer) {
        readySendBtn = btn;
        break;
      }
      await page.waitForTimeout(800);
    }

    const preExistingImgSrcs = new Set(
      await page
        .$$eval('img', (imgs) =>
          imgs
            .flatMap((img) => [img.currentSrc || '', img.getAttribute('src') || ''])
            .filter(Boolean)
        )
        .catch(() => [])
    );

    const networkCapturedImages = [];
    onResponse = async (response) => {
      try {
        if (response.status() !== 200) return;
        const url = response.url();
        if (!url || preExistingImgSrcs.has(url)) return;
        const headers = response.headers();
        const ct = String(headers['content-type'] || '').toLowerCase();
        const isImgCt = ct.startsWith('image/');
        const isBinaryAiUrl =
          ct === 'application/octet-stream' &&
          /(?:oaiusercontent|estuary\/content|files\/download|backend-api\/files)/i.test(url);
        if (!isImgCt && !isBinaryAiUrl) return;
        if (/avatar|favicon|profile|\.svg(?:\?|$)/i.test(url)) return;

        const buf = await response.body().catch(() => null);
        if (!buf || buf.length < 40000 || !hasValidImageMagicBytes(buf)) return;

        networkCapturedImages.push({
          url,
          buffer: buf,
          size: buf.length,
          capturedAt: Date.now(),
        });
      } catch {
        // Ignora falhas transitórias ao ler response.body
      }
    };
    page.on('response', onResponse);

    console.log('   Enviando solicitação ao ChatGPT...');
    if (readySendBtn) {
      await readySendBtn.click();
    } else {
      const fallbackBtn = await page.$(sendSelector);
      if (fallbackBtn) {
        await fallbackBtn.click();
      } else {
        await promptInput.press('Enter');
      }
    }

    // Confirma que a mensagem entrou na conversa (evita falha silenciosa se o Enter apenas quebrou linha)
    const confirmStart = Date.now();
    let sendConfirmed = false;
    while (Date.now() - confirmStart < 12000) {
      const currentTurns = await page
        .$$eval('article[data-testid^="conversation-turn-"], div[data-message-author-role]', (els) => els.length)
        .catch(() => 0);
      const stopVisible = Boolean(
        await page.$('button[data-testid="stop-button"], button[aria-label*="Stop"], button[aria-label*="Parar"]')
      );
      if (currentTurns > prevTurnCount || stopVisible || page.url().includes('/c/')) {
        sendConfirmed = true;
        break;
      }
      await page.waitForTimeout(600);
    }

    if (!sendConfirmed) {
      const retryBtn = await page.$(sendSelector);
      if (retryBtn) {
        console.log('   Reenviando clique no botão Enviar...');
        await retryBtn.click();
        await page.waitForTimeout(2000);
      }
    }
    console.log(`   [SendCheck] sendConfirmed=${sendConfirmed} | url=${page.url()}`);

    // 6. Aguarda a IA iniciar e concluir a renderização da imagem (gpt-image-1 / DALL-E)
    console.log('   Aguardando renderização completa da imagem pelo ChatGPT...');

    let imageBuffer = null;
    let failureReason = null;
    let failureKind = null;
    let consecutiveIdleTextChecks = 0;
    const startWait = Date.now();
    const timeoutMs = 240000; // 4 minutos máximo (gpt-image-1 leva ~60-140s)
    let lastDiagnosticLogAt = startWait;
    let stableCandidateSrc = null;
    let stableCandidateSince = 0;
    const preExistingSrcArray = Array.from(preExistingImgSrcs);

    while (Date.now() - startWait < timeoutMs) {
      // Verifica alertas explícitos ou cards de cota esgotada / política dentro de <main>
      const alertText = await page
        .evaluate(
          ({ cooldownSrc, policySrc }) => {
            const cooldownRe = new RegExp(cooldownSrc, 'i');
            const policyRe = new RegExp(policySrc, 'i');
            const matches = [];

            const priorityEls = Array.from(
              document.querySelectorAll('div[data-testid*="error"], div[role="alert"], div[class*="toast"]')
            );
            for (const el of priorityEls) {
              const t = (el.innerText || '').trim();
              if (t && (cooldownRe.test(t) || policyRe.test(t))) {
                matches.push(t);
              }
            }

            if (matches.length === 0) {
              const scope = document.querySelector('main') || document.body;
              if (scope) {
                const blocks = Array.from(scope.querySelectorAll('div, section, article, p'));
                for (const el of blocks) {
                  if (el.closest('[data-message-author-role="user"], [data-turn="user"], form, nav, aside')) {
                    continue;
                  }
                  const rect = el.getBoundingClientRect();
                  if (rect.width === 0 || rect.height === 0) continue;
                  const t = (el.innerText || '').trim();
                  if (t.length < 15 || t.length > 900) continue;
                  if (cooldownRe.test(t) || policyRe.test(t)) {
                    matches.push(t);
                  }
                }
              }
            }

            if (matches.length === 0) return null;
            matches.sort((a, b) => a.length - b.length);
            return matches[0];
          },
          { cooldownSrc: RATE_LIMIT_COOLDOWN_RE.source, policySrc: CONTENT_POLICY_RE.source }
        )
        .catch(() => null);

      const detectedAlert = detectChatGptQuotaOrPolicyReason(alertText);
      if (detectedAlert) {
        failureReason = detectedAlert.reason;
        failureKind = detectedAlert.kind;
        break;
      }

      // Inspeciona o estado da geração e imagens candidatas nos blocos de resposta e seletores fallback
      const genState = await page
        .evaluate((preSrcList) => {
          const preSet = new Set(preSrcList || []);
          const stopBtn = document.querySelector(
            'button[data-testid="stop-button"], button[aria-label*="Stop"], button[aria-label*="Parar"]'
          );

          // Coleta containers de resposta (exclui estritamente turnos do usuário e formulário do composer)
          const articles = Array.from(document.querySelectorAll('article[data-testid^="conversation-turn-"]'));
          let responseContainers = [];
          if (articles.length > 0) {
            responseContainers = articles.filter((art) => {
              const turnAttr = art.getAttribute('data-turn');
              if (turnAttr === 'user') return false;
              if (art.querySelector('[data-message-author-role="user"]') && !art.querySelector('[data-message-author-role="assistant"], [data-message-author-role="tool"]')) {
                return false;
              }
              return true;
            });
          } else {
            responseContainers = Array.from(
              document.querySelectorAll('div[data-message-author-role="assistant"], div[data-message-author-role="tool"]')
            );
          }

          const latestContainer = responseContainers[responseContainers.length - 1] || null;
          const latestText = latestContainer ? (latestContainer.innerText || '').trim() : '';

          const isCreatingImage =
            Boolean(latestContainer) &&
            /creating image|criando imagem|gerando imagem|getting started|iniciando/i.test(latestText) &&
            Boolean(stopBtn);

          const candidateImgs = [];
          const seenSrcs = new Set();
          const tryCollectImg = (img) => {
            if (!img) return;
            if (img.closest('[data-message-author-role="user"], [data-turn="user"], form')) return;
            if (img.getAttribute('aria-hidden') === 'true') return;

            const src = img.currentSrc || img.getAttribute('src') || '';
            const rawAttrSrc = img.getAttribute('src') || '';
            if (!src || preSet.has(src) || (rawAttrSrc && preSet.has(rawAttrSrc))) return;
            if (seenSrcs.has(src)) return;

            const style = window.getComputedStyle(img);
            const isBlurred =
              (style.filter && style.filter.includes('blur')) ||
              /blur/i.test(img.className || '') ||
              style.opacity === '0';

            const w = img.naturalWidth || 0;
            const h = img.naturalHeight || 0;
            if (img.complete && w >= 384 && h >= 384 && !isBlurred) {
              seenSrcs.add(src);
              candidateImgs.push({
                src,
                width: w,
                height: h,
                area: w * h,
              });
            }
          };

          for (const container of responseContainers) {
            for (const img of Array.from(container.querySelectorAll('img'))) {
              tryCollectImg(img);
            }
          }

          // Fallback de seletores caso o DOM dos turnos mude no ChatGPT
          for (const img of Array.from(
            document.querySelectorAll(
              'img[alt*="Generated"], img[alt*="gerada"], img[src*="oaiusercontent"], img[src*="estuary/content"]'
            )
          )) {
            tryCollectImg(img);
          }

          return {
            isGenerating: Boolean(stopBtn) || isCreatingImage,
            latestText,
            hasResponseContainer: Boolean(latestContainer),
            candidateCount: candidateImgs.length,
            bestCandidate:
              candidateImgs.sort((a, b) => b.area - a.area)[0] || null,
          };
        }, preExistingSrcArray)
        .catch(() => ({
          isGenerating: false,
          latestText: '',
          hasResponseContainer: false,
          candidateCount: 0,
          bestCandidate: null,
        }));

      if (Date.now() - lastDiagnosticLogAt >= 30000) {
        lastDiagnosticLogAt = Date.now();
        const elapsedSec = Math.round((lastDiagnosticLogAt - startWait) / 1000);
        const latestSnippet = (genState.latestText || '').replace(/\s+/g, ' ').slice(0, 80);
        console.log(
          `   ⏳ [${elapsedSec}s] isGenerating=${genState.isGenerating} | candidateCount=${genState.candidateCount} | networkCapturedCount=${networkCapturedImages.length} | url=${page.url()} | text="${latestSnippet}"`
        );
      }

      const bestSrc = genState.bestCandidate?.src || '';
      const bestWidth = genState.bestCandidate?.width || 0;
      if (bestSrc && bestWidth >= 512) {
        if (bestSrc !== stableCandidateSrc) {
          stableCandidateSrc = bestSrc;
          stableCandidateSince = Date.now();
        }
      } else {
        stableCandidateSrc = null;
        stableCandidateSince = 0;
      }

      const isCandidateStable =
        Boolean(stableCandidateSrc) && Date.now() - stableCandidateSince >= 8000;
      const isReadyByCompletion =
        !genState.isGenerating &&
        (Boolean(genState.bestCandidate) || networkCapturedImages.length > 0);

      // Captura quando a geração terminar ou o candidato >=512px estabilizar por 8s
      if (isReadyByCompletion || isCandidateStable) {
        await page.waitForTimeout(1800);

        const targetImgSrc = genState.bestCandidate?.src || '';

        // Camada 1: context.request.get autenticado (sem restrições de CORS)
        if (!imageBuffer && targetImgSrc && /^https?:/i.test(targetImgSrc)) {
          try {
            const resp = await context.request.get(targetImgSrc, { timeout: 25000 });
            if (resp.ok()) {
              const bodyBuf = await resp.body();
              if (bodyBuf && bodyBuf.length >= 15000 && hasValidImageMagicBytes(bodyBuf)) {
                imageBuffer = bodyBuf;
                console.log(
                  `   ✔ Imagem capturada com sucesso (${bodyBuf.length} bytes via context.request)!`
                );
              }
            }
          } catch {
            // Prossegue para Camada 2
          }
        }

        // Camada 2: Botão nativo de Download no turno do assistente
        if (!imageBuffer) {
          try {
            const imgToHover = page
              .locator(
                'article[data-testid^="conversation-turn-"]:not([data-turn="user"]) img, div[data-message-author-role="assistant"] img, div[data-message-author-role="tool"] img, img[alt*="Generated"], img[alt*="gerada"], img[src*="oaiusercontent"], img[src*="estuary/content"]'
              )
              .last();
            await imgToHover.hover({ timeout: 2000 }).catch(() => {});

            const dlBtn = page
              .locator(
                'article[data-testid^="conversation-turn-"]:not([data-turn="user"]) button[aria-label*="Download"], article[data-testid^="conversation-turn-"]:not([data-turn="user"]) button[aria-label*="Baixar"], div[data-message-author-role="assistant"] button[aria-label*="Download"], div[data-message-author-role="assistant"] button[aria-label*="Baixar"], div[data-message-author-role="tool"] button[aria-label*="Download"], div[data-message-author-role="tool"] button[aria-label*="Baixar"]'
              )
              .last();
            if ((await dlBtn.count().catch(() => 0)) > 0) {
              const [download] = await Promise.all([
                page.waitForEvent('download', { timeout: 15000 }),
                dlBtn.click({ timeout: 5000 }),
              ]);
              const dlPath = await download.path().catch(() => null);
              if (dlPath && fs.existsSync(dlPath)) {
                const dlBuf = fs.readFileSync(dlPath);
                if (dlBuf.length >= 15000 && hasValidImageMagicBytes(dlBuf)) {
                  imageBuffer = dlBuf;
                  console.log(
                    `   ✔ Imagem capturada com sucesso (${dlBuf.length} bytes via download-button)!`
                  );
                }
              }
            }
          } catch {
            // Prossegue para Camada 3
          }
        }

        // Camada 3: Interceptação de rede (page.on('response'))
        if (!imageBuffer && networkCapturedImages.length > 0) {
          const picked = [...networkCapturedImages].sort(
            (a, b) => b.size - a.size || b.capturedAt - a.capturedAt
          )[0];
          if (picked?.buffer && picked.buffer.length >= 15000 && hasValidImageMagicBytes(picked.buffer)) {
            imageBuffer = picked.buffer;
            console.log(
              `   ✔ Imagem capturada com sucesso (${picked.buffer.length} bytes via network-intercept)!`
            );
          }
        }

        // Camada 4: Fallback DOM via fetch autenticado na página ou canvas.toDataURL
        if (!imageBuffer) {
          const extracted = await page
            .evaluate(async (preSrcList) => {
              const preSet = new Set(preSrcList || []);
              const articles = Array.from(document.querySelectorAll('article[data-testid^="conversation-turn-"]'));
              const containers =
                articles.length > 0
                  ? articles.filter(
                      (art) =>
                        art.getAttribute('data-turn') !== 'user' &&
                        !(
                          art.querySelector('[data-message-author-role="user"]') &&
                          !art.querySelector('[data-message-author-role="assistant"], [data-message-author-role="tool"]')
                        )
                    )
                  : Array.from(
                      document.querySelectorAll(
                        'div[data-message-author-role="assistant"], div[data-message-author-role="tool"]'
                      )
                    );

              let bestImg = null;
              let bestArea = 0;
              const checkCandidate = (img) => {
                if (!img) return;
                if (img.closest('[data-message-author-role="user"], [data-turn="user"], form')) return;
                if (img.getAttribute('aria-hidden') === 'true') return;
                const src = img.currentSrc || img.getAttribute('src') || '';
                const rawSrc = img.getAttribute('src') || '';
                if (!src || preSet.has(src) || (rawSrc && preSet.has(rawSrc))) return;
                const style = window.getComputedStyle(img);
                if ((style.filter && style.filter.includes('blur')) || /blur/i.test(img.className || '') || style.opacity === '0') return;
                const w = img.naturalWidth || 0;
                const h = img.naturalHeight || 0;
                if (img.complete && w >= 384 && h >= 384 && w * h >= bestArea) {
                  bestArea = w * h;
                  bestImg = img;
                }
              };

              for (const c of containers) {
                for (const img of Array.from(c.querySelectorAll('img'))) {
                  checkCandidate(img);
                }
              }
              for (const img of Array.from(
                document.querySelectorAll(
                  'img[alt*="Generated"], img[alt*="gerada"], img[src*="oaiusercontent"], img[src*="estuary/content"]'
                )
              )) {
                checkCandidate(img);
              }

              if (!bestImg) return null;
              const imgSrc = bestImg.currentSrc || bestImg.getAttribute('src') || '';

              // Tentativa DOM 4a: fetch autenticado na própria sessão da página
              try {
                const resp = await fetch(imgSrc, { credentials: 'include' });
                if (resp.ok) {
                  const blob = await resp.blob();
                  if (!blob.type || blob.type.startsWith('image/') || blob.type === 'application/octet-stream') {
                    const b64 = await new Promise((resolve) => {
                      const reader = new FileReader();
                      reader.onloadend = () => {
                        const res = String(reader.result || '');
                        resolve(res.includes(',') ? res.split(',')[1] : null);
                      };
                      reader.onerror = () => resolve(null);
                      reader.readAsDataURL(blob);
                    });
                    if (b64 && b64.length > 8000) {
                      return { base64: b64, width: bestImg.naturalWidth, height: bestImg.naturalHeight, via: 'fetch' };
                    }
                  }
                }
              } catch {
                // Prossegue para fallback via canvas
              }

              // Tentativa DOM 4b: Canvas a partir do elemento <img> já decodificado
              try {
                const canvas = document.createElement('canvas');
                canvas.width = bestImg.naturalWidth;
                canvas.height = bestImg.naturalHeight;
                const ctx = canvas.getContext('2d');
                ctx.drawImage(bestImg, 0, 0);
                const dataUrl = canvas.toDataURL('image/png');
                const b64 = dataUrl.includes(',') ? dataUrl.split(',')[1] : null;
                if (b64 && b64.length > 8000) {
                  return { base64: b64, width: bestImg.naturalWidth, height: bestImg.naturalHeight, via: 'canvas' };
                }
              } catch {
                // CORS taint ou falha de canvas
              }

              return null;
            }, preExistingSrcArray)
            .catch(() => null);

          if (extracted?.base64) {
            const domBuf = Buffer.from(extracted.base64, 'base64');
            if (domBuf.length >= 15000 && hasValidImageMagicBytes(domBuf)) {
              imageBuffer = domBuf;
              console.log(
                `   ✔ Imagem capturada com sucesso (${extracted.width}x${extracted.height}px via ${extracted.via})!`
              );
            }
          }
        }

        if (imageBuffer) {
          break;
        }
      }

      // Se o ChatGPT terminou de responder apenas em texto (sem imagem e sem geração em andamento), encerra rápido
      if (
        !genState.isGenerating &&
        genState.candidateCount === 0 &&
        networkCapturedImages.length === 0 &&
        genState.hasResponseContainer &&
        genState.latestText.length > 15 &&
        Date.now() - startWait > 25000
      ) {
        consecutiveIdleTextChecks++;
        const idleDetected = detectChatGptQuotaOrPolicyReason(genState.latestText);
        if (idleDetected) {
          failureReason = idleDetected.reason;
          failureKind = idleDetected.kind;
          break;
        }
        if (
          consecutiveIdleTextChecks >= 2 ||
          /não consigo|não posso|i cannot|i can't|sorry|desculpe|política|policy/i.test(genState.latestText)
        ) {
          const cleanReply = genState.latestText.replace(/\s+/g, ' ').slice(0, 180);
          failureReason = `ChatGPT respondeu apenas em texto (sem gerar imagem): ${cleanReply}`;
          break;
        }
      } else {
        consecutiveIdleTextChecks = 0;
      }

      await page.waitForTimeout(3000);
    }

    if (!imageBuffer) {
      let diagRelPath = null;
      try {
        fs.mkdirSync(CHATGPT_SCREENSHOTS_DIR, { recursive: true });
        const safeSkuFile = String(sku || 'SKU').replace(/[^A-Za-z0-9_-]+/g, '_');
        const diagAbs = path.join(CHATGPT_SCREENSHOTS_DIR, `timeout_${safeSkuFile}_${Date.now()}.png`);
        await page.screenshot({ path: diagAbs, fullPage: false });
        diagRelPath = path.relative(ROOT_DIR, diagAbs);
        console.warn(`   📸 Screenshot diagnóstico do ChatGPT salvo em: ${diagRelPath}`);
      } catch (scErr) {
        console.warn(`   ⚠️ Não foi possível capturar screenshot diagnóstico: ${scErr.message}`);
      }

      const baseReason = failureReason || 'Tempo limite esgotado sem renderização da imagem pelo ChatGPT.';
      return {
        ok: false,
        errorCode:
          failureKind === 'quota'
            ? 'QUOTA_EXHAUSTED'
            : failureReason
              ? 'TEXT_ONLY_OR_POLICY'
              : 'TIMEOUT',
        quotaExhausted: failureKind === 'quota',
        reason: diagRelPath ? `${baseReason} | Screenshot: ${diagRelPath}` : baseReason,
        attempts: 1,
      };
    }

    // 7. Normaliza para PNG válido via sharp (se necessário) e salva no destino
    let finalBuffer = imageBuffer;
    try {
      finalBuffer = await sharp(imageBuffer).png().toBuffer();
    } catch (convErr) {
      if (!isPngBuffer(imageBuffer)) {
        throw new Error(`Imagem capturada em formato inválido: ${convErr.message}`);
      }
    }

    fs.writeFileSync(outputAbsPath, finalBuffer);
    console.log(`   ✔ Imagem salva no disco: ${path.relative(ROOT_DIR, outputAbsPath)}`);

    return {
      ok: true,
      attempts: 1,
      imagePath: outputAbsPath,
    };
  } catch (err) {
    console.error('   ✖ Erro no RPA do ChatGPT:', err.message);
    const isTimeoutOrClosed = /timeout|timed out|target closed|browser has been closed/i.test(String(err?.message || ''));
    return {
      ok: false,
      errorCode: isTimeoutOrClosed ? 'TIMEOUT' : 'RPA_ERROR',
      reason: `Falha na automação do ChatGPT: ${err.message}`,
      attempts: 1,
    };
  } finally {
    if (onResponse) {
      page.off('response', onResponse);
    }
    await context.close();
  }
}
