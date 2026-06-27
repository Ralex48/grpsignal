#!/usr/bin/env node
// Zero-dep placeholder icon generator: dark paper square, rounded, with a
// green signal dot. Usage: node make-icon.js [size] [out.png]
"use strict";
const zlib = require("zlib");
const fs = require("fs");
const path = require("path");

const SIZE = Number(process.argv[2]) || 512;
const OUT = process.argv[3] || path.join(__dirname, "icon.png");

const BG = [0x0a, 0x0f, 0x0b]; // --paper
const CARD = [0x12, 0x1a, 0x14]; // --paper-card
const GREEN = [0x3f, 0xd1, 0x7c]; // --signal-bright
const GLOW = [0x2f, 0xbf, 0x6e]; // --signal

function crc32(buf) {
  let table = crc32.table;
  if (!table) {
    table = crc32.table = [];
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (const byte of buf) crc = table[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

const raw = Buffer.alloc(SIZE * (SIZE * 4 + 1));
const cx = SIZE / 2;
const cy = SIZE / 2;
const corner = SIZE * 0.22;
const dotR = SIZE * 0.18;
const ringR = SIZE * 0.30;

function insideRounded(x, y) {
  const margin = SIZE * 0.04;
  const lo = margin;
  const hi = SIZE - margin;
  if (x < lo || x > hi || y < lo || y > hi) return false;
  const rx = Math.max(lo + corner - x, x - (hi - corner), 0);
  const ry = Math.max(lo + corner - y, y - (hi - corner), 0);
  return rx * rx + ry * ry <= corner * corner;
}

for (let y = 0; y < SIZE; y++) {
  raw[y * (SIZE * 4 + 1)] = 0; // filter: none
  for (let x = 0; x < SIZE; x++) {
    const i = y * (SIZE * 4 + 1) + 1 + x * 4;
    let rgba = [0, 0, 0, 0];
    if (insideRounded(x, y)) {
      const d = Math.hypot(x - cx, y - cy);
      if (d <= dotR) rgba = [...GREEN, 255];
      else if (Math.abs(d - ringR) <= SIZE * 0.022) rgba = [...GLOW, 255];
      else if (d <= dotR * 1.45) rgba = [...CARD, 255];
      else rgba = [...BG, 255];
    }
    raw[i] = rgba[0];
    raw[i + 1] = rgba[1];
    raw[i + 2] = rgba[2];
    raw[i + 3] = rgba[3];
  }
}

const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(SIZE, 0);
ihdr.writeUInt32BE(SIZE, 4);
ihdr[8] = 8; // bit depth
ihdr[9] = 6; // RGBA
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk("IHDR", ihdr),
  chunk("IDAT", zlib.deflateSync(raw, { level: 9 })),
  chunk("IEND", Buffer.alloc(0)),
]);
fs.writeFileSync(OUT, png);
console.log(`wrote ${OUT} (${SIZE}x${SIZE}, ${png.length} bytes)`);
