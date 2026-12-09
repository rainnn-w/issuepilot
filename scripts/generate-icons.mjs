import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const projectRoot = path.resolve(import.meta.dirname, '..');
const iconsDir = path.join(projectRoot, 'public', 'icons');
fs.mkdirSync(iconsDir, { recursive: true });

// Precompute CRC32 table for PNG chunks
const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  crcTable[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function createPng(size) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const raw = Buffer.alloc(size * (1 + size * 4));
  const cx = (size - 1) / 2;
  const cy = (size - 1) / 2;
  const radius = size * 0.44;
  const innerRadius = size * 0.24;

  for (let y = 0; y < size; y++) {
    const rowStart = y * (1 + size * 4);
    raw[rowStart] = 0; // filter type 0
    for (let x = 0; x < size; x++) {
      const px = rowStart + 1 + x * 4;
      const dx = x - cx;
      const dy = y - cy;
      const dist = Math.hypot(dx, dy);

      // Rounded badge background (indigo -> teal gradient)
      const corner = size * 0.22;
      const inBox =
        Math.abs(dx) <= size * 0.46 &&
        Math.abs(dy) <= size * 0.46 &&
        (Math.abs(dx) <= size * 0.46 - corner ||
          Math.abs(dy) <= size * 0.46 - corner ||
          Math.hypot(Math.abs(dx) - (size * 0.46 - corner), Math.abs(dy) - (size * 0.46 - corner)) <= corner);

      if (!inBox) {
        raw[px] = 0;
        raw[px + 1] = 0;
        raw[px + 2] = 0;
        raw[px + 3] = 0;
        continue;
      }

      const t = (x + y) / (2 * size);
      let r = Math.round(37 * (1 - t) + 16 * t);
      let g = Math.round(99 * (1 - t) + 185 * t);
      let b = Math.round(235 * (1 - t) + 129 * t);

      // White ring + center dot (issue-pilot mark)
      const onRing = Math.abs(dist - radius * 0.62) <= Math.max(1.2, size * 0.08);
      const onDot = dist <= innerRadius * 0.36;
      // Small spark diamond top-right
      const sx = x - size * 0.72;
      const sy = y - size * 0.28;
      const onSpark = Math.abs(sx) + Math.abs(sy) <= size * 0.13;

      if (onRing || onDot || onSpark) {
        r = 255;
        g = 255;
        b = 255;
      }

      raw[px] = r;
      raw[px + 1] = g;
      raw[px + 2] = b;
      raw[px + 3] = 255;
    }
  }

  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const idat = zlib.deflateSync(raw);
  return Buffer.concat([signature, chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))]);
}

for (const size of [16, 48, 128]) {
  fs.writeFileSync(path.join(iconsDir, `icon${size}.png`), createPng(size));
}

console.log('Generated extension icons (16, 48, 128) in public/icons/');
