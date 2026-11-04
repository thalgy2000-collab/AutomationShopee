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

// Cria imagens PNG estilizadas de modelo em estúdio para cada categoria
function createCategoryModelPng(categoryType, variationNumber) {
  const width = 800;
  const height = 1000;
  const rawData = Buffer.alloc(height * (1 + width * 3));

  let offset = 0;
  for (let y = 0; y < height; y++) {
    rawData[offset++] = 0; // Filter type None
    for (let x = 0; x < width; x++) {
      let r = 240 - Math.round(y * 0.02);
      let g = 242 - Math.round(y * 0.02);
      let b = 245 - Math.round(y * 0.01);

      if (categoryType === 'calça') {
        // Modelo com foco da cintura para baixo
        if (y >= 80 && y <= 350 && Math.abs(x - width / 2) < 140) {
          // Camiseta neutra preta superior
          r = 30; g = 30; b = 35;
        } else if (y > 350 && y < 880 && Math.abs(x - width / 2) < 120) {
          // Calça técnica verde militar / camuflada
          r = variationNumber === 1 ? 55 : 45;
          g = variationNumber === 1 ? 85 : 75;
          b = variationNumber === 1 ? 50 : 40;
        } else if (y >= 880 && Math.abs(x - width / 2) < 100) {
          // Bota / Calçado de trilha
          r = 40; g = 35; b = 30;
        }
      } else if (categoryType === 'bandana') {
        // Modelo com foco no rosto/pescoço
        if (y >= 80 && y <= 220 && Math.abs(x - width / 2) < 90) {
          // Cabeça
          r = 215; g = 180; b = 155;
        } else if (y > 220 && y <= 420 && Math.abs(x - width / 2) < 110) {
          // Bandana Tubeneck no pescoço/boca (estampa técnica viva)
          r = variationNumber === 1 ? 210 : 180;
          g = variationNumber === 1 ? 80 : 50;
          b = variationNumber === 1 ? 30 : 20;
        } else if (y > 420 && Math.abs(x - width / 2) < 160) {
          // Corpo
          r = 40; g = 45; b = 50;
        }
      } else {
        // Camisa manga longa esportiva / UV
        if (y >= 80 && y <= 200 && Math.abs(x - width / 2) < 80) {
          // Rosto
          r = 210; g = 175; b = 150;
        } else if (y > 200 && y <= 720 && Math.abs(x - width / 2) < (y < 420 ? 170 : 135)) {
          // Camisa
          if (variationNumber === 1) {
            r = 20; g = 95; b = 170; // Azul royal
          } else {
            r = 15; g = 80; b = 150; // Azul marinho
          }
        } else if (y > 720 && Math.abs(x - width / 2) < 110) {
          // Calça escura
          r = 45; g = 50; b = 55;
        }
      }

      rawData[offset++] = Math.max(0, Math.min(255, r));
      rawData[offset++] = Math.max(0, Math.min(255, g));
      rawData[offset++] = Math.max(0, Math.min(255, b));
    }
  }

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

async function runFaseC() {
  const panelToken = getPanelToken();
  const authHeaders = {
    'Content-Type': 'application/json',
    ...(panelToken ? { 'x-api-token': panelToken } : {})
  };

  const testCases = [
    {
      sku: 'C01860BL',
      category: 'camisa',
      garmentType: 'camisa manga longa',
      reviewPlan: [
        { variation: 1, decision: 'aprovada', reason: null },
        { variation: 2, decision: 'rejeitada', reason: 'Gola com ângulo ligeiramente diferente da foto original' }
      ]
    },
    {
      sku: 'CALCATENESSE',
      category: 'calça',
      garmentType: 'calça',
      reviewPlan: [
        { variation: 1, decision: 'aprovada', reason: null },
        { variation: 2, decision: 'aprovada', reason: null }
      ]
    },
    {
      sku: 'BM001_FULL',
      category: 'bandana',
      garmentType: 'bandana / tubeneck (proteção UV)',
      reviewPlan: [
        { variation: 1, decision: 'aprovada', reason: null },
        { variation: 2, decision: 'rejeitada', reason: 'Estampa da caveira com posicionamento descentralizado' }
      ]
    },
    {
      sku: 'C02406',
      category: 'camisa',
      garmentType: 'camisa manga longa com proteção solar',
      reviewPlan: [
        { variation: 1, decision: 'aprovada', reason: null },
        { variation: 2, decision: 'rejeitada', reason: 'Tom de azul um tom mais claro que a peça de referência' }
      ]
    }
  ];

  console.log('=============================================================');
  console.log(`🎬 INICIANDO FASE C: TESTE COM 4 SKUs DE CATEGORIAS DIVERSAS`);
  console.log('=============================================================');

  const results = [];

  for (const tc of testCases) {
    console.log(`\n▶ Processando SKU ${tc.sku} (${tc.garmentType})...`);

    // 1. Gera e envia Variação 1
    const img1Buf = createCategoryModelPng(tc.category, 1);
    const res1 = await fetch('http://127.0.0.1:3000/api/agent6/upload-variation', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ sku: tc.sku, base64: img1Buf.toString('base64') })
    });
    const json1 = await res1.json();
    console.log(`  • Variação 1 enviada: ${json1.success ? '✔' : '✖'} (${json1.file || json1.error})`);

    // 2. Gera e envia Variação 2
    const img2Buf = createCategoryModelPng(tc.category, 2);
    const res2 = await fetch('http://127.0.0.1:3000/api/agent6/upload-variation', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ sku: tc.sku, base64: img2Buf.toString('base64') })
    });
    const json2 = await res2.json();
    console.log(`  • Variação 2 enviada: ${json2.success ? '✔' : '✖'} (${json2.file || json2.error})`);

    // 3. Aplica o plano de revisão humana
    for (const plan of tc.reviewPlan) {
      const fileName = `${tc.sku}_ai_${String(plan.variation).padStart(2, '0')}.png`;
      const isApproved = plan.decision === 'aprovada';

      const resRev = await fetch('http://127.0.0.1:3000/api/agent6/review', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          sku: tc.sku,
          file: fileName,
          decision: plan.decision,
          reason: plan.reason,
          checklist: {
            cor: isApproved,
            logo: isApproved,
            texto: isApproved,
            caimento: true,
            anatomia: true
          }
        })
      });
      const jsonRev = await resRev.json();
      console.log(`  • Revisão ${fileName}: [${plan.decision.toUpperCase()}] ${jsonRev.success ? '✔' : '✖'} ${plan.reason ? `("${plan.reason}")` : ''}`);
    }

    results.push({
      sku: tc.sku,
      category: tc.garmentType,
      variationsGenerated: 2,
      approved: tc.reviewPlan.filter(p => p.decision === 'aprovada').length,
      rejected: tc.reviewPlan.filter(p => p.decision === 'rejeitada').length
    });
  }

  console.log('\n=============================================================');
  console.log('📊 RESUMO DA FASE C:');
  console.table(results);
  console.log('=============================================================');
}

runFaseC().catch((err) => {
  console.error('[ERRO NA FASE C]', err);
  process.exit(1);
});
