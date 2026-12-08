'use strict';
// QR من غير أي مكتبة: رمز واحد على فاتورة ضريبية ما يستاهلش dependency،
// والمشروع بيشتغل offline. الوضع بايت، ومستوى التصحيح M، والنسخ ١ إلى ١٠ —
// كفاية لـ٣٢٠ بايت، والـTLV بتاع الفاتورة أقصر من كذا بكتير.
//
// كل رقم هنا من مواصفة QR نفسها: جداول السعة، ومراكز أنماط المحاذاة، وBCH
// لكود التنسيق والنسخة، وReed-Solomon على GF(256) بالكثير الحدودي 0x11D.

const EC_M = {
  1: { ec: 10, blocks: [16] },
  2: { ec: 16, blocks: [28] },
  3: { ec: 26, blocks: [44] },
  4: { ec: 18, blocks: [32, 32] },
  5: { ec: 24, blocks: [43, 43] },
  6: { ec: 16, blocks: [27, 27, 27, 27] },
  7: { ec: 18, blocks: [31, 31, 31, 31] },
  8: { ec: 22, blocks: [38, 38, 39, 39] },
  9: { ec: 22, blocks: [36, 36, 36, 37, 37] },
  10: { ec: 26, blocks: [43, 43, 43, 43, 44] },
};

const ALIGN = {
  1: [], 2: [6, 18], 3: [6, 22], 4: [6, 26], 5: [6, 30],
  6: [6, 34], 7: [6, 22, 38], 8: [6, 24, 42], 9: [6, 26, 46], 10: [6, 28, 50],
};

const MASKS = [
  (r, c) => (r + c) % 2 === 0,
  (r, c) => r % 2 === 0,
  (r, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
  (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
];

function dataCapacity(version) {
  return EC_M[version].blocks.reduce((sum, n) => sum + n, 0);
}

function pickVersion(bytes) {
  for (let v = 1; v <= 10; v += 1) {
    const bits = 4 + (v <= 9 ? 8 : 16) + bytes * 8;
    if (bits <= dataCapacity(v) * 8) return v;
  }
  return 0;
}

// --- GF(256) ---------------------------------------------------------------
const EXP = new Array(512);
const LOG = new Array(256);
(function build() {
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    EXP[i] = x;
    LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i += 1) EXP[i] = EXP[i - 255];
})();

function mul(a, b) {
  if (!a || !b) return 0;
  return EXP[LOG[a] + LOG[b]];
}

function generator(degree) {
  let poly = [1];
  for (let i = 0; i < degree; i += 1) {
    const next = new Array(poly.length + 1).fill(0);
    for (let j = 0; j < poly.length; j += 1) {
      next[j] ^= poly[j];
      next[j + 1] ^= mul(poly[j], EXP[i]);
    }
    poly = next;
  }
  return poly;
}

function ecc(data, degree) {
  const gen = generator(degree);
  const out = new Array(degree).fill(0);
  for (const byte of data) {
    const factor = byte ^ out.shift();
    out.push(0);
    for (let i = 0; i < degree; i += 1) out[i] ^= mul(gen[i + 1], factor);
  }
  return out;
}

// --- bit stream ------------------------------------------------------------
function encodeData(text, version) {
  const bytes = Buffer.from(String(text), 'utf8');
  const bits = [];
  const push = (value, length) => {
    for (let i = length - 1; i >= 0; i -= 1) bits.push((value >> i) & 1);
  };
  push(0b0100, 4);
  push(bytes.length, version <= 9 ? 8 : 16);
  for (const byte of bytes) push(byte, 8);

  const capacity = dataCapacity(version) * 8;
  for (let i = 0; i < 4 && bits.length < capacity; i += 1) bits.push(0);
  while (bits.length % 8) bits.push(0);

  const words = [];
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0;
    for (let j = 0; j < 8; j += 1) byte = (byte << 1) | bits[i + j];
    words.push(byte);
  }
  const pad = [0xec, 0x11];
  for (let i = 0; words.length < dataCapacity(version); i += 1) words.push(pad[i % 2]);
  return words;
}

// Split into blocks, add the error words, then interleave both ways — the order
// the spec's decoding assumes.
function codewords(text, version) {
  const { ec, blocks } = EC_M[version];
  const data = encodeData(text, version);
  const chunks = [];
  let at = 0;
  for (const size of blocks) {
    const chunk = data.slice(at, at + size);
    at += size;
    chunks.push({ data: chunk, ec: ecc(chunk, ec) });
  }
  const out = [];
  const maxData = Math.max(...chunks.map((c) => c.data.length));
  for (let i = 0; i < maxData; i += 1) {
    for (const chunk of chunks) if (i < chunk.data.length) out.push(chunk.data[i]);
  }
  for (let i = 0; i < ec; i += 1) {
    for (const chunk of chunks) out.push(chunk.ec[i]);
  }
  return out;
}

// --- matrix ----------------------------------------------------------------
function formatBits(mask) {
  // EC level M is 00; five data bits then BCH(15,5) then the fixed XOR mask.
  const data = (0b00 << 3) | mask;
  let rem = data << 10;
  const gen = 0b10100110111;
  for (let i = 4; i >= 0; i -= 1) {
    if ((rem >> (i + 10)) & 1) rem ^= gen << i;
  }
  return ((data << 10) | rem) ^ 0b101010000010010;
}

function versionBits(version) {
  let rem = version << 12;
  const gen = 0b1111100100101;
  for (let i = 5; i >= 0; i -= 1) {
    if ((rem >> (i + 12)) & 1) rem ^= gen << i;
  }
  return (version << 12) | rem;
}

function blank(size) {
  return Array.from({ length: size }, () => new Array(size).fill(null));
}

function placeFunction(m, version) {
  const size = m.length;
  const set = (r, c, v) => { if (r >= 0 && c >= 0 && r < size && c < size) m[r][c] = v ? 1 : 0; };

  // finders + separators
  const finder = (r0, c0) => {
    for (let r = -1; r <= 7; r += 1) {
      for (let c = -1; c <= 7; c += 1) {
        const inside = r >= 0 && r <= 6 && c >= 0 && c <= 6;
        const dark = inside && (r === 0 || r === 6 || c === 0 || c === 6 || (r >= 2 && r <= 4 && c >= 2 && c <= 4));
        set(r0 + r, c0 + c, dark);
      }
    }
  };
  finder(0, 0); finder(0, size - 7); finder(size - 7, 0);

  // timing
  for (let i = 8; i < size - 8; i += 1) {
    set(6, i, i % 2 === 0);
    set(i, 6, i % 2 === 0);
  }

  // alignment
  const centers = ALIGN[version];
  for (const r of centers) {
    for (const c of centers) {
      const near = (r <= 7 && c <= 7) || (r <= 7 && c >= size - 8) || (r >= size - 8 && c <= 7);
      if (near) continue;
      for (let dr = -2; dr <= 2; dr += 1) {
        for (let dc = -2; dc <= 2; dc += 1) {
          const ring = Math.max(Math.abs(dr), Math.abs(dc));
          set(r + dr, c + dc, ring !== 1);
        }
      }
    }
  }

  // the dark module, and the reserved format strips
  set(size - 8, 8, true);
  for (let i = 0; i < 9; i += 1) {
    if (m[8][i] === null) set(8, i, 0);
    if (m[i][8] === null) set(i, 8, 0);
  }
  for (let i = 0; i < 8; i += 1) {
    if (m[8][size - 1 - i] === null) set(8, size - 1 - i, 0);
    if (m[size - 1 - i][8] === null) set(size - 1 - i, 8, 0);
  }
  // version blocks (v7+)
  if (version >= 7) {
    for (let i = 0; i < 6; i += 1) {
      for (let j = 0; j < 3; j += 1) {
        set(size - 11 + j, i, 0);
        set(i, size - 11 + j, 0);
      }
    }
  }
}

function placeData(m, bits) {
  const size = m.length;
  const positions = [];
  let index = 0;
  let upward = true;
  for (let col = size - 1; col > 0; col -= 2) {
    if (col === 6) col -= 1;
    for (let step = 0; step < size; step += 1) {
      const row = upward ? size - 1 - step : step;
      for (let k = 0; k < 2; k += 1) {
        const c = col - k;
        if (m[row][c] !== null) continue;
        const bit = index < bits.length ? bits[index] : 0;
        m[row][c] = bit;
        positions.push([row, c]);
        index += 1;
      }
    }
    upward = !upward;
  }
  return positions;
}

// Only the data modules take a mask: the finders, the timing lines, the
// alignment patterns and the format strips are already decided.
function applyMask(m, mask, positions) {
  const test = MASKS[mask];
  const out = m.map((row) => row.slice());
  for (const [r, c] of positions) {
    if (test(r, c)) out[r][c] ^= 1;
  }
  return out;
}

function penalty(m) {
  const size = m.length;
  let score = 0;
  const line = (get) => {
    for (let i = 0; i < size; i += 1) {
      let run = 1;
      for (let j = 1; j < size; j += 1) {
        if (get(i, j) === get(i, j - 1)) run += 1;
        else { if (run >= 5) score += 3 + (run - 5); run = 1; }
      }
      if (run >= 5) score += 3 + (run - 5);
    }
  };
  line((i, j) => m[i][j]);
  line((i, j) => m[j][i]);
  for (let r = 0; r < size - 1; r += 1) {
    for (let c = 0; c < size - 1; c += 1) {
      const v = m[r][c];
      if (v === m[r][c + 1] && v === m[r + 1][c] && v === m[r + 1][c + 1]) score += 3;
    }
  }
  return score;
}

// The module grid: true is a dark square. Callers draw it however they like.
function matrix(text, forcedMask) {
  const bytes = Buffer.byteLength(String(text), 'utf8');
  const version = pickVersion(bytes);
  if (!version) throw new Error('qr_too_long');
  const size = 17 + version * 4;
  const base = blank(size);
  placeFunction(base, version);

  const words = codewords(String(text), version);
  const bits = [];
  for (const word of words) {
    for (let i = 7; i >= 0; i -= 1) bits.push((word >> i) & 1);
  }
  const positions = placeData(base, bits);

  let best = null;
  let bestScore = Infinity;
  for (let mask = 0; mask < 8; mask += 1) {
    if (forcedMask != null && mask !== forcedMask) continue;
    const trial = applyMask(base, mask, positions);
    drawFormat(trial, mask);
    const score = penalty(trial);
    if (score < bestScore) { best = trial; bestScore = score; }
  }
  return best;
}

function drawFormat(m, mask) {
  const size = m.length;
  const bits = formatBits(mask);
  // The format string is written most-significant bit first, unlike the data
  // codewords: bit 14 lands next to the top-left finder and bit 0 on the far
  // side. Getting this backwards leaves a grid that looks like a QR and reads
  // as nothing.
  const bit = (i) => ((bits >> (14 - i)) & 1) === 1;
  // Around the top-left finder.
  for (let i = 0; i <= 5; i += 1) m[8][i] = bit(i) ? 1 : 0;
  m[8][7] = bit(6) ? 1 : 0;
  m[8][8] = bit(7) ? 1 : 0;
  m[7][8] = bit(8) ? 1 : 0;
  for (let i = 9; i <= 14; i += 1) m[14 - i][8] = bit(i) ? 1 : 0;
  // The copy on the other two finders: seven bits down the left of the
  // bottom-left finder, then the last eight along row 8 into the top-right one.
  for (let i = 0; i <= 6; i += 1) m[size - 1 - i][8] = bit(i) ? 1 : 0;
  for (let i = 7; i <= 14; i += 1) m[8][size - 8 + (i - 7)] = bit(i) ? 1 : 0;
  m[size - 8][8] = 1;

  const version = (size - 17) / 4;
  if (version >= 7) {
    const vbits = versionBits(version);
    for (let i = 0; i < 18; i += 1) {
      const on = ((vbits >> i) & 1) === 1 ? 1 : 0;
      m[Math.floor(i / 3)][size - 11 + (i % 3)] = on;
      m[size - 11 + (i % 3)][Math.floor(i / 3)] = on;
    }
  }
}

// SVG for a page: one path of dark squares, no images, prints at any size.
function svg(text, options) {
  const opts = options || {};
  const m = matrix(text);
  const quiet = opts.quiet == null ? 2 : opts.quiet;
  const size = m.length;
  const box = size + quiet * 2;
  const parts = [];
  for (let r = 0; r < size; r += 1) {
    for (let c = 0; c < size; c += 1) {
      if (m[r][c]) parts.push('M' + (c + quiet) + ' ' + (r + quiet) + 'h1v1h-1z');
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${box} ${box}" width="${opts.width || 132}" height="${opts.width || 132}" shape-rendering="crispEdges" role="img" aria-label="QR"><rect width="${box}" height="${box}" fill="#fff"/><path d="${parts.join('')}" fill="#000"/></svg>`;
}

module.exports = { matrix, svg, pickVersion };
