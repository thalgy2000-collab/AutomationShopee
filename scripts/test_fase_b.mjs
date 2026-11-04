import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

function getPanelToken() {
  if (process.env.PANEL_TOKEN) return process.env.PANEL_TOKEN.trim();
  const envPath = path.join(ROOT_DIR, '.env');
  if (fs.existsSync(envPath)) {
    const lines = fs.readFileSync(envPath, 'utf-8').split(/\r?\n/);
    for (const line of lines) {
      const match = line.match(/^\s*PANEL_TOKEN\s*=\s*(.*)$/);
      if (match) return match[1].trim();
    }
  }
  return '';
}

async function runFaseB() {
  const panelToken = getPanelToken();
  const authHeaders = {
    'Content-Type': 'application/json',
    ...(panelToken ? { 'x-api-token': panelToken } : {})
  };
  const sku = 'C01047BL';
  const skuFolder = path.join(ROOT_DIR, 'agent1-scraper', 'downloads', sku);
  const aiModelDir = path.join(skuFolder, 'ai_model');
  const approvedDir = path.join(aiModelDir, 'approved');

  console.log(`[FASE B] Testando geração/revisão para SKU: ${sku}`);

  // Registra os timestamps e tamanhos das fotos originais antes do teste
  const originalPhotosBefore = {};
  const photoFiles = fs.readdirSync(path.join(skuFolder, '1x1'));
  for (const f of photoFiles) {
    const full = path.join(skuFolder, '1x1', f);
    const st = fs.statSync(full);
    originalPhotosBefore[f] = { size: st.size, mtimeMs: st.mtimeMs };
  }

  // Gera duas imagens PNG válidas de 800x1000px representando as variações com modelo
  function createModelVariationPng(variationNumber, subtitle) {
    const width = 800;
    const height = 1000;
    const rawData = Buffer.alloc(height * (1 + width * 3));
    
    // Cores: estúdio com gradiente suave e silhueta estilizada
    const bgR = variationNumber === 1 ? 238 : 230;
    const bgG = variationNumber === 1 ? 242 : 235;
    const bgB = variationNumber === 1 ? 246 : 240;

    let offset = 0;
    for (let y = 0; y < height; y++) {
      rawData[offset++] = 0; // Filter type None
      const progressY = y / height;
      for (let x = 0; x < width; x++) {
        const dx = (x - width / 2) / (width / 2);
        const dy = (y - height / 2) / (height / 2);
        const dist = Math.sqrt(dx * dx + dy * dy);

        let r = Math.round(bgR - y * 0.03);
        let g = Math.round(bgG - y * 0.03);
        let b = Math.round(bgB - y * 0.02);

        // Corpo / Peça (camisa azul BRK Agro / Pesca)
        if (y > 220 && y < 750 && Math.abs(x - width / 2) < (y < 450 ? 160 : 130)) {
          r = variationNumber === 1 ? 28 : 22;
          g = variationNumber === 1 ? 78 : 70;
          b = variationNumber === 1 ? 148 : 135;
        } else if (y >= 100 && y <= 220 && Math.abs(x - width / 2) < 70) {
          // Rosto / Pescoço do modelo
          r = 210; g = 175; b = 150;
        } else if (y >= 750 && Math.abs(x - width / 2) < 110) {
          // Calça
          r = 50; g = 55; b = 60;
        }

        rawData[offset++] = Math.max(0, Math.min(255, r));
        rawData[offset++] = Math.max(0, Math.min(255, g));
        rawData[offset++] = Math.max(0, Math.min(255, b));
      }
    }

    // Cria PNG com zlib
    const compressed = zlib.deflateSync(rawData);

    function crc32(buf) {
      let c = 0xffffffff;
      for (let i = 0; i < buf.length; i++) {
        c ^= buf[i];
        for (let j = 0; j < 8; j++) {
          c = (c >>> 1) ^ ((c & 1) ? 0xedb88320 : 0);
        }
      }
      return (c ^ 0xffffffff) >>> 0;
    }

    function chunk(type, data) {
      const len = Buffer.alloc(4);
      len.writeUInt32BE(data.length, 0);
      const typeBuf = Buffer.from(type, 'ascii');
      const crcVal = crc32(Buffer.concat([typeBuf, data]));
      const crcBuf = Buffer.alloc(4);
      crcBuf.writeUInt32BE(crcVal, 0);
      return Buffer.concat([len, typeBuf, data, crcBuf]);
    }

    const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(width, 0);
    ihdr.writeUInt32BE(height, 4);
    ihdr[8] = 8;
    ihdr[9] = 2; // RGB
    ihdr[10] = 0;
    ihdr[11] = 0;
    ihdr[12] = 0;

    return Buffer.concat([
      sig,
      chunk('IHDR', ihdr),
      chunk('IDAT', compressed),
      chunk('IEND', Buffer.alloc(0))
    ]);
  }

  // 1. Envia Variação 1 via API /api/agent6/upload-variation
  console.log('-> Enviando Variação 1 (C01047BL_ai_01.png)...');
  const img1Buf = createModelVariationPng(1, 'Variação 1');
  const res1 = await fetch('http://127.0.0.1:3000/api/agent6/upload-variation', {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({
      sku,
      base64: img1Buf.toString('base64')
    })
  });
  const text1 = await res1.text();
  console.log('   Status HTTP Variação 1:', res1.status);
  const json1 = JSON.parse(text1);

  // 2. Envia Variação 2 via API /api/agent6/upload-variation
  console.log('-> Enviando Variação 2 (C01047BL_ai_02.png)...');
  const img2Buf = createModelVariationPng(2, 'Variação 2');
  const res2 = await fetch('http://127.0.0.1:3000/api/agent6/upload-variation', {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({
      sku,
      base64: img2Buf.toString('base64')
    })
  });
  const text2 = await res2.text();
  console.log('   Status HTTP Variação 2:', res2.status);
  const json2 = JSON.parse(text2);

  // 3. Verifica manifesto pós-upload
  const manifestPath = path.join(aiModelDir, 'ai_manifest.json');
  const manifestBeforeReview = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
  console.log(`-> Manifesto gerado: ${manifestBeforeReview.images.length} imagens pendentes.`);
  console.log(`   Modelo registrado: ${manifestBeforeReview.model}`);
  console.log(`   Foto de referência: ${manifestBeforeReview.source_photo}`);

  // Verifica que nenhuma imagem está na pasta approved/ ainda
  const approvedBefore = fs.existsSync(approvedDir) ? fs.readdirSync(approvedDir) : [];
  console.log(`-> Imagens em approved/ antes da revisão: ${approvedBefore.length} (esperado: 0)`);
  if (approvedBefore.length !== 0) {
    throw new Error('Falha de isolamento: pasta approved/ não deveria conter arquivos antes da aprovação.');
  }

  // 4. Teste de Revisão Humana
  // 4a. Aprovação da Variação 1
  console.log('-> Executando aprovação da Variação 1...');
  const resApprove = await fetch('http://127.0.0.1:3000/api/agent6/review', {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({
      sku,
      file: 'C01047BL_ai_01.png',
      decision: 'aprovada',
      checklist: {
        cor: true,
        logo: true,
        texto: true,
        caimento: true,
        anatomia: true
      }
    })
  });
  const jsonApprove = await resApprove.json();
  console.log('   Resultado Aprovação:', jsonApprove.success, jsonApprove.image?.status);

  // 4b. Rejeição da Variação 2
  console.log('-> Executando rejeição da Variação 2 com motivo...');
  const resReject = await fetch('http://127.0.0.1:3000/api/agent6/review', {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({
      sku,
      file: 'C01047BL_ai_02.png',
      decision: 'rejeitada',
      reason: 'Logo no peito com leve distorção na costura frontal',
      checklist: {
        cor: true,
        logo: false,
        texto: false,
        caimento: true,
        anatomia: true
      }
    })
  });
  const jsonReject = await resReject.json();
  console.log('   Resultado Rejeição:', jsonReject.success, jsonReject.image?.status, jsonReject.image?.reason);

  // 5. Validações finais de integridade
  const approvedAfter = fs.readdirSync(approvedDir);
  console.log(`-> Imagens em approved/ pós-revisão: ${approvedAfter.join(', ')}`);
  if (!approvedAfter.includes('C01047BL_ai_01.png') || approvedAfter.includes('C01047BL_ai_02.png')) {
    throw new Error('Inconsistência em approved/: Variação 1 deve estar aprovada e Variação 2 NÃO deve estar em approved/');
  }

  // 6. Verifica integridade das fotos originais
  for (const f of photoFiles) {
    const full = path.join(skuFolder, '1x1', f);
    const st = fs.statSync(full);
    const before = originalPhotosBefore[f];
    if (st.size !== before.size || st.mtimeMs !== before.mtimeMs) {
      throw new Error(`CRÍTICO: A foto original ${f} foi modificada!`);
    }
  }
  console.log('✔ Todas as fotos originais em 1x1/ estão 100% íntegras e intocadas.');

  console.log('\n🎉 [FASE B CONCLUÍDA COM SUCESSO]');
}

runFaseB().catch((err) => {
  console.error('[ERRO NA FASE B]', err);
  process.exit(1);
});
