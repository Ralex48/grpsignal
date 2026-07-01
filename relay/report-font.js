"use strict";

// Runtime TrueType loader + PDF embedding helpers for the weekly report PDF.
//
// Finds a Cyrillic-capable system font (DejaVu on Linux, Arial/Verdana on
// macOS — loaded from the machine at runtime, never redistributed), parses
// just enough of it (cmap, hmtx, head, hhea, maxp) to embed it as a
// CIDFontType2 with Identity-H encoding. No npm dependencies, matching the
// rest of the relay. When no usable font exists, callers fall back to the
// WinAnsi + transliteration path.

const fs = require("fs");

const MAX_FONT_BYTES = 3 * 1024 * 1024;
const CANDIDATES = [
  process.env.GROUPALERT_REPORT_FONT,
  "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
  "/usr/share/fonts/dejavu/DejaVuSans.ttf",
  "/usr/share/fonts/TTF/DejaVuSans.ttf",
  "/System/Library/Fonts/Supplemental/Arial.ttf",
  "/System/Library/Fonts/Supplemental/Verdana.ttf",
  "/System/Library/Fonts/Supplemental/Tahoma.ttf",
].filter(Boolean);

function parseTtf(buffer) {
  const sfnt = buffer.readUInt32BE(0);
  if (sfnt !== 0x00010000 && sfnt !== 0x74727565) throw new Error("not_truetype");

  const numTables = buffer.readUInt16BE(4);
  const tables = {};
  for (let i = 0; i < numTables; i += 1) {
    const entry = 12 + i * 16;
    tables[buffer.toString("latin1", entry, entry + 4)] = {
      offset: buffer.readUInt32BE(entry + 8),
      length: buffer.readUInt32BE(entry + 12),
    };
  }
  for (const required of ["head", "hhea", "maxp", "hmtx", "cmap"]) {
    if (!tables[required]) throw new Error(`missing_${required}`);
  }

  const head = tables.head.offset;
  const hhea = tables.hhea.offset;
  const unitsPerEm = buffer.readUInt16BE(head + 18);
  const bbox = [
    buffer.readInt16BE(head + 36), buffer.readInt16BE(head + 38),
    buffer.readInt16BE(head + 40), buffer.readInt16BE(head + 42),
  ];
  const ascent = buffer.readInt16BE(hhea + 4);
  const descent = buffer.readInt16BE(hhea + 6);
  const numberOfHMetrics = buffer.readUInt16BE(hhea + 34);
  const hmtx = tables.hmtx.offset;

  // ---- cmap: prefer a format-12 subtable, then format-4 ----
  const cmap = tables.cmap.offset;
  const subtableCount = buffer.readUInt16BE(cmap + 2);
  let best = null;
  for (let i = 0; i < subtableCount; i += 1) {
    const record = cmap + 4 + i * 8;
    const platform = buffer.readUInt16BE(record);
    const encoding = buffer.readUInt16BE(record + 2);
    const offset = cmap + buffer.readUInt32BE(record + 4);
    const format = buffer.readUInt16BE(offset);
    const unicode = (platform === 3 && (encoding === 1 || encoding === 10)) || platform === 0;
    if (!unicode) continue;
    if (format === 12 && (!best || best.format !== 12)) best = { format, offset };
    if (format === 4 && !best) best = { format, offset };
  }
  if (!best) throw new Error("no_unicode_cmap");

  const gidCache = new Map();
  function gidFor(codepoint) {
    if (gidCache.has(codepoint)) return gidCache.get(codepoint);
    let gid = 0;
    if (best.format === 12) {
      const groups = buffer.readUInt32BE(best.offset + 12);
      for (let i = 0; i < groups; i += 1) {
        const group = best.offset + 16 + i * 12;
        const start = buffer.readUInt32BE(group);
        const end = buffer.readUInt32BE(group + 4);
        if (codepoint < start) break;
        if (codepoint <= end) {
          gid = buffer.readUInt32BE(group + 8) + (codepoint - start);
          break;
        }
      }
    } else {
      const segCount = buffer.readUInt16BE(best.offset + 6) / 2;
      const endPos = best.offset + 14;
      const startPos = endPos + segCount * 2 + 2;
      const deltaPos = startPos + segCount * 2;
      const rangePos = deltaPos + segCount * 2;
      for (let i = 0; i < segCount; i += 1) {
        if (codepoint > buffer.readUInt16BE(endPos + i * 2)) continue;
        const start = buffer.readUInt16BE(startPos + i * 2);
        if (codepoint < start) break;
        const delta = buffer.readInt16BE(deltaPos + i * 2);
        const rangeOffset = buffer.readUInt16BE(rangePos + i * 2);
        if (rangeOffset === 0) {
          gid = (codepoint + delta) & 0xffff;
        } else {
          const addr = rangePos + i * 2 + rangeOffset + (codepoint - start) * 2;
          const raw = buffer.readUInt16BE(addr);
          gid = raw === 0 ? 0 : (raw + delta) & 0xffff;
        }
        break;
      }
    }
    gidCache.set(codepoint, gid);
    return gid;
  }

  function advanceFor(gid) {
    const index = Math.min(gid, numberOfHMetrics - 1);
    return buffer.readUInt16BE(hmtx + index * 4);
  }

  const scale = 1000 / unitsPerEm;
  return {
    buffer,
    unitsPerEm,
    scale,
    ascent: Math.round(ascent * scale),
    descent: Math.round(descent * scale),
    bbox: bbox.map((v) => Math.round(v * scale)),
    gidFor,
    advanceFor,
    widthOf(text, size) {
      let units = 0;
      for (const ch of String(text)) units += advanceFor(gidFor(ch.codePointAt(0)));
      return (units * scale * size) / 1000;
    },
    encode(text, usedGids = null) {
      let hex = "";
      for (const ch of String(text)) {
        const gid = gidFor(ch.codePointAt(0));
        if (usedGids) usedGids.add(gid);
        hex += gid.toString(16).padStart(4, "0");
      }
      return hex;
    },
  };
}

let cached;
function loadReportFont() {
  if (cached !== undefined) return cached;
  cached = null;
  for (const candidate of CANDIDATES) {
    try {
      const stat = fs.statSync(candidate);
      if (stat.size > MAX_FONT_BYTES) continue;
      const font = parseTtf(fs.readFileSync(candidate));
      // Must actually cover Cyrillic, or the fallback path does a better job.
      if (font.gidFor(0x044f) === 0) continue;
      font.path = candidate;
      cached = font;
      break;
    } catch {
      // Try the next candidate.
    }
  }
  return cached;
}

// PDF object bodies for the embedded font. `ref` is the object number the
// Type0 font itself will get; the three follow-up objects use ref+1..ref+3.
function fontObjects(font, usedGids, ref) {
  const widths = [...usedGids]
    .filter((gid) => gid > 0)
    .sort((a, b) => a - b)
    .map((gid) => `${gid} [${Math.round(font.advanceFor(gid) * font.scale)}]`)
    .join(" ");
  const fontData = font.buffer.toString("latin1");
  return [
    `<< /Type /Font /Subtype /Type0 /BaseFont /GroupSignalReport /Encoding /Identity-H /DescendantFonts [${ref + 1} 0 R] >>`,
    `<< /Type /Font /Subtype /CIDFontType2 /BaseFont /GroupSignalReport ` +
      `/CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> ` +
      `/FontDescriptor ${ref + 2} 0 R /CIDToGIDMap /Identity /DW 600 /W [${widths}] >>`,
    `<< /Type /FontDescriptor /FontName /GroupSignalReport /Flags 32 ` +
      `/FontBBox [${font.bbox.join(" ")}] /ItalicAngle 0 /Ascent ${font.ascent} ` +
      `/Descent ${font.descent} /CapHeight ${font.ascent} /StemV 80 /FontFile2 ${ref + 3} 0 R >>`,
    `<< /Length ${fontData.length} /Length1 ${fontData.length} >>\nstream\n${fontData}\nendstream`,
  ];
}

module.exports = { loadReportFont, fontObjects, parseTtf };
