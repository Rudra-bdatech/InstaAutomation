/* A small QR code maker, so the sign-in key never leaves the page (no outside service, no extra
   package). Text up to 213 bytes, medium error correction, versions 1 to 10. */

const EC_PER_BLOCK = [10, 16, 26, 18, 24, 16, 18, 22, 22, 26];
const BLOCKS = [1, 1, 1, 2, 2, 4, 4, 4, 5, 5];
const TOTAL = [26, 44, 70, 100, 134, 172, 196, 242, 292, 346];

const EXP: number[] = [];
const LOG: number[] = [];
for (let i = 0, x = 1; i < 255; i++) {
  EXP[i] = x;
  LOG[x] = i;
  x = x & 128 ? (x << 1) ^ 0x11d : x << 1;
}
const mul = (a: number, b: number) => (a && b ? EXP[(LOG[a] + LOG[b]) % 255] : 0);

/** Reed-Solomon check bytes for one block. */
function checkBytes(data: number[], count: number): number[] {
  let gen = [1];
  for (let i = 0; i < count; i++) {
    const next = [...gen, 0];
    gen.forEach((g, j) => (next[j + 1] ^= mul(g, EXP[i])));
    gen = next;
  }
  const rest = [...data, ...new Array<number>(count).fill(0)];
  data.forEach((_, i) => {
    const lead = rest[i];
    gen.forEach((g, j) => (rest[i + j] ^= mul(g, lead)));
  });
  return rest.slice(data.length);
}

const MASKS: ((r: number, c: number) => boolean)[] = [
  (r, c) => (r + c) % 2 === 0,
  (r) => r % 2 === 0,
  (_, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
  (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
];

/** How hard it is to scan: long runs, solid squares, uneven dark and light. */
function penalty(m: boolean[][]): number {
  const n = m.length;
  let score = 0;
  let dark = 0;
  for (let a = 0; a < n; a++) {
    for (const at of [(b: number) => m[a][b], (b: number) => m[b][a]]) {
      let run = 1;
      for (let b = 1; b <= n; b++) {
        if (b < n && at(b) === at(b - 1)) run++;
        else {
          if (run >= 5) score += run - 2;
          run = 1;
        }
      }
    }
    for (let b = 0; b < n; b++) {
      if (m[a][b]) dark++;
      if (a && b && m[a][b] === m[a - 1][b] && m[a][b] === m[a][b - 1] && m[a][b] === m[a - 1][b - 1]) score += 3;
    }
  }
  return score + Math.floor(Math.abs((dark * 20) / (n * n) - 10)) * 10;
}

/** The squares of the code (true = dark), or null when the text is too long. */
export function qrCode(text: string, onlyMask?: number): boolean[][] | null {
  const bytes = [...new TextEncoder().encode(text)];
  const room = (v: number) => TOTAL[v - 1] - EC_PER_BLOCK[v - 1] * BLOCKS[v - 1];
  let version = 1;
  while (version <= 10 && (version > 9 ? 20 : 12) + bytes.length * 8 > room(version) * 8) version++;
  if (version > 10) return null;

  // The data: "bytes follow", how many, the bytes, then padding.
  const bits: number[] = [];
  const put = (value: number, size: number) => {
    for (let i = size - 1; i >= 0; i--) bits.push((value >> i) & 1);
  };
  put(4, 4);
  put(bytes.length, version > 9 ? 16 : 8);
  bytes.forEach((b) => put(b, 8));
  const size = room(version) * 8;
  put(0, Math.min(4, size - bits.length));
  while (bits.length % 8) bits.push(0);
  for (let pad = 0xec; bits.length < size; pad ^= 0xec ^ 0x11) put(pad, 8);
  const data: number[] = [];
  for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join(''), 2));

  // Split into blocks, each with its own check bytes, then woven together.
  const count = BLOCKS[version - 1];
  const short = Math.floor(data.length / count);
  const longOnes = data.length % count;
  const blocks: number[][] = [];
  for (let i = 0, at = 0; i < count; i++) {
    const len = short + (i >= count - longOnes ? 1 : 0);
    blocks.push(data.slice(at, at + len));
    at += len;
  }
  const checks = blocks.map((b) => checkBytes(b, EC_PER_BLOCK[version - 1]));
  const stream: number[] = [];
  for (const group of [blocks, checks]) {
    const longest = Math.max(...group.map((b) => b.length));
    for (let i = 0; i < longest; i++) group.forEach((b) => i < b.length && stream.push(b[i]));
  }

  // The fixed patterns.
  const n = 17 + version * 4;
  const grid = Array.from({ length: n }, () => new Array<boolean>(n).fill(false));
  const fixed = Array.from({ length: n }, () => new Array<boolean>(n).fill(false));
  const set = (r: number, c: number, on: boolean) => {
    if (r < 0 || c < 0 || r >= n || c >= n) return;
    grid[r][c] = on;
    fixed[r][c] = true;
  };
  for (let i = 0; i < n; i++) {
    set(6, i, i % 2 === 0);
    set(i, 6, i % 2 === 0);
  }
  for (const [r, c] of [[3, 3], [3, n - 4], [n - 4, 3]]) {
    for (let y = -4; y <= 4; y++)
      for (let x = -4; x <= 4; x++) {
        const d = Math.max(Math.abs(x), Math.abs(y));
        set(r + y, c + x, d !== 2 && d !== 4);
      }
  }
  const marks = version === 1 ? [] : version < 7 ? [6, n - 7] : [6, (n - 1) / 2, n - 7];
  // The middle mark sits on an even step (all versions here keep to that).
  for (const r of marks)
    for (const c of marks) {
      if ((r === 6 && c === 6) || (r === 6 && c === n - 7) || (r === n - 7 && c === 6)) continue;
      for (let y = -2; y <= 2; y++) for (let x = -2; x <= 2; x++) set(r + y, c + x, Math.max(Math.abs(x), Math.abs(y)) !== 1);
    }
  if (version > 6) {
    let rest = version;
    for (let i = 0; i < 12; i++) rest = (rest << 1) ^ ((rest >> 11) * 0x1f25);
    const info = (version << 12) | rest;
    for (let i = 0; i < 18; i++) {
      const on = ((info >> i) & 1) === 1;
      set(Math.floor(i / 3), n - 11 + (i % 3), on);
      set(n - 11 + (i % 3), Math.floor(i / 3), on);
    }
  }
  const drawFormat = (mask: number) => {
    // Medium correction is 00, so the five bits are just the mask.
    let rest = mask;
    for (let i = 0; i < 10; i++) rest = (rest << 1) ^ ((rest >> 9) * 0x537);
    const info = ((mask << 10) | rest) ^ 0x5412;
    const bit = (i: number) => ((info >> i) & 1) === 1;
    for (let i = 0; i < 6; i++) set(i, 8, bit(i));
    set(7, 8, bit(6));
    set(8, 8, bit(7));
    set(8, 7, bit(8));
    for (let i = 9; i < 15; i++) set(8, 14 - i, bit(i));
    for (let i = 0; i < 8; i++) set(8, n - 1 - i, bit(i));
    for (let i = 8; i < 15; i++) set(n - 15 + i, 8, bit(i));
    set(n - 8, 8, true);
  };
  drawFormat(0); // keeps the space free

  // The data, up and down in columns of two from the right.
  let at = 0;
  for (let right = n - 1; right > 0; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < n; step++)
      for (const c of [right, right - 1]) {
        const up = ((right + 1) & 2) === 0;
        const r = up ? n - 1 - step : step;
        if (fixed[r][c]) continue;
        grid[r][c] = at < stream.length * 8 && ((stream[at >> 3] >> (7 - (at & 7))) & 1) === 1;
        at++;
      }
  }

  let best: boolean[][] | null = null;
  let bestScore = Infinity;
  MASKS.forEach((flip, mask) => {
    if (onlyMask !== undefined && mask !== onlyMask) return;
    drawFormat(mask);
    const out = grid.map((row, r) => row.map((on, c) => (fixed[r][c] ? on : on !== flip(r, c))));
    const score = penalty(out);
    if (score < bestScore) {
      best = out;
      bestScore = score;
    }
  });
  return best;
}
