import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

function createPng(width, height) {
  // PNG Signature
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

  // IHDR Chunk
  const ihdrData = Buffer.alloc(13);
  ihdrData.writeUInt32BE(width, 0);
  ihdrData.writeUInt32BE(height, 4);
  ihdrData[8] = 8; // bit depth: 8
  ihdrData[9] = 2; // color type: 2 (Truecolor RGB)
  ihdrData[10] = 0; // compression
  ihdrData[11] = 0; // filter
  ihdrData[12] = 0; // interlace
  const ihdrChunk = makeChunk('IHDR', ihdrData);

  // Raw Scanlines: cada linha começa com filter byte 0 (None), seguido de R, G, B para cada pixel
  const scanlineWidth = 1 + width * 3;
  const rawData = Buffer.alloc(height * scanlineWidth);

  for (let y = 0; y < height; y++) {
    const rowOffset = y * scanlineWidth;
    rawData[rowOffset] = 0; // Filter 0 (None)

    // Gradiente suave de estúdio fotográfico (fundo neutro claro)
    const factor = y / height;
    const r = Math.round(235 - factor * 30);
    const g = Math.round(238 - factor * 30);
    const b = Math.round(242 - factor * 25);

    for (let x = 0; x < width; x++) {
      const pxOffset = rowOffset + 1 + x * 3;
      // Desenha silhueta simples de modelo/manequim no centro
      const cx = width / 2;
      const cy = height * 0.45;
      const dx = (x - cx) / (width * 0.28);
      const dy = (y - cy) / (height * 0.38);
      const dist = dx * dx + dy * dy;

      if (dist < 1.0) {
        // Silhueta cinza suave
        rawData[pxOffset] = Math.round(r * 0.75);
        rawData[pxOffset + 1] = Math.round(g * 0.75);
        rawData[pxOffset + 2] = Math.round(b * 0.8);
      } else {
        rawData[pxOffset] = r;
        rawData[pxOffset + 1] = g;
        rawData[pxOffset + 2] = b;
      }
    }
  }

  const deflated = zlib.deflateSync(rawData);
  const idatChunk = makeChunk('IDAT', deflated);

  // IEND Chunk
  const iendChunk = makeChunk('IEND', Buffer.alloc(0));

  return Buffer.concat([signature, ihdrChunk, idatChunk, iendChunk]);
}

function makeChunk(type, data) {
  const len = data.length;
  const buf = Buffer.alloc(12 + len);
  buf.writeUInt32BE(len, 0);
  buf.write(type, 4, 4, 'ascii');
  data.copy(buf, 8);
  const crc = crc32(buf.subarray(4, 8 + len));
  buf.writeUInt32BE(crc, 8 + len);
  return buf;
}

// Tabela CRC32 padrão
const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    if (c & 1) c = 0xedb88320 ^ (c >>> 1);
    else c = c >>> 1;
  }
  crcTable[n] = c;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

const targetPath = path.resolve('assets', 'modelo_base', 'modelo_base_01.png');
fs.mkdirSync(path.dirname(targetPath), { recursive: true });
const pngBuffer = createPng(800, 1000);
fs.writeFileSync(targetPath, pngBuffer);
console.log(`Foto de modelo base gerada em: ${targetPath} (${pngBuffer.length} bytes, 800x1000px)`);
