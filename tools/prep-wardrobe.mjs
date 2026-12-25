// Gets photos of clothes (cut out, transparent background) ready for the hall's wardrobe.
//
//   node tools/prep-wardrobe.mjs <folder with items.json and the photos> <out folder>
//
// items.json: { clothes: [{ id, brand, name, type, photo, height_cm }], shoes: [{ id, brand, name, photo, width_cm, seasons }] }
// Writes the photos (their edge colours run on under the transparent part, so no dark rim shows) and wardrobe.json:
// sizes in metres, a small relief worked out from each outline (a flat photo gets a body), its soft shade, and where the hanger holds it.
// Both folders are private: see .gitignore. Nothing here goes into the repository or into a public build.
import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';

const [src, out] = process.argv.slice(2);
if (!src || !out) { console.error('node tools/prep-wardrobe.mjs <folder with items.json> <out folder>'); process.exit(1); }
const list = JSON.parse(await fs.readFile(path.join(src, 'items.json'), 'utf8'));
await fs.mkdir(out, { recursive: true });

const CELL = 0.5; // cm: the grid the outline is measured on
const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const b64 = (a) => Buffer.from(Uint8Array.from(a, (v) => Math.round(Math.min(1, Math.max(0, v)) * 255))).toString('base64');

function blur(a, w, h, r) {
  const k = Array.from({ length: 2 * Math.ceil(r * 2.5) + 1 }, (_, i, l = Math.ceil(r * 2.5)) => Math.exp(-((i - l) ** 2) / (2 * r * r)));
  const sum = k.reduce((x, y) => x + y), half = (k.length - 1) / 2;
  const pass = (from, stepX, stepY) => {
    const to = new Float32Array(from.length);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      let s = 0;
      for (let i = -half; i <= half; i++) { const X = x + i * stepX, Y = y + i * stepY; if (X >= 0 && Y >= 0 && X < w && Y < h) s += from[Y * w + X] * k[i + half]; }
      to[y * w + x] = s / sum;
    }
    return to;
  };
  return pass(pass(a, 1, 0), 0, 1);
}

/** How far inside the outline each cell lies, in cells (chamfer distance; outside the picture counts as outside). */
function depthOf(mask, w, h) {
  const W = w + 2, H = h + 2, d = new Float32Array(W * H);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) d[(y + 1) * W + x + 1] = mask[y * w + x] ? 1e6 : 0;
  const D = Math.SQRT2;
  for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) { const i = y * W + x; d[i] = Math.min(d[i], d[i - 1] + 1, d[i - W] + 1, d[i - W - 1] + D, d[i - W + 1] + D); }
  for (let y = H - 2; y > 0; y--) for (let x = W - 2; x > 0; x--) { const i = y * W + x; d[i] = Math.min(d[i], d[i + 1] + 1, d[i + W] + 1, d[i + W + 1] + D, d[i + W - 1] + D); }
  return Float32Array.from({ length: w * h }, (_, i) => d[((i / w | 0) + 1) * W + (i % w) + 1]);
}

const sample = (a, w, h, u, v) => {
  const x = Math.min(w - 1.001, Math.max(0, u * w - 0.5)), y = Math.min(h - 1.001, Math.max(0, v * h - 0.5)), i = Math.floor(x), j = Math.floor(y), f = x - i, g = y - j, k = Math.min(i + 1, w - 1), l = Math.min(j + 1, h - 1);
  return (a[j * w + i] * (1 - f) + a[j * w + k] * f) * (1 - g) + (a[l * w + i] * (1 - f) + a[l * w + k] * f) * g;
};

/** Three box blurs, over the pixels where `on` is set and from them only. */
function blurOver(v, on, w, h, r) {
  let a = Float32Array.from(v, (x, i) => x * on[i]), b = Float32Array.from(on);
  const pass = (src, n, m, step, jump) => {
    const out = new Float32Array(src.length);
    for (let j = 0; j < m; j++) {
      let s = 0; const at = (i) => j * jump + i * step;
      for (let i = 0; i < Math.min(r, n); i++) s += src[at(i)];
      for (let i = 0; i < n; i++) { if (i + r < n) s += src[at(i + r)]; if (i - r - 1 >= 0) s -= src[at(i - r - 1)]; out[at(i)] = s / (2 * r + 1); }
    }
    return out;
  };
  for (let k = 0; k < 3; k++) { a = pass(pass(a, w, h, 1, w), h, w, w, 1); b = pass(pass(b, w, h, 1, w), h, w, w, 1); }
  return a.map((x, i) => (b[i] > 1e-4 ? x / b[i] : 0));
}

/** The mean of `v` along a line (dx, dy), `r` pixels to each side, over the pixels where `on` is set. */
function averageOver(v, on, w, h, dx, dy, r) {
  const sum = new Float32Array(w * h), n = new Float32Array(w * h);
  for (let t = -r; t <= r; t++) {
    const X = Math.floor(dx * t), Y = Math.floor(dy * t), fx = dx * t - X, fy = dy * t - Y;
    for (const [a, b, k] of [[X, Y, (1 - fx) * (1 - fy)], [X + 1, Y, fx * (1 - fy)], [X, Y + 1, (1 - fx) * fy], [X + 1, Y + 1, fx * fy]]) {
      if (k < 1e-4) continue;
      for (let y = Math.max(0, -b); y < Math.min(h, h - b); y++) for (let x = Math.max(0, -a); x < Math.min(w, w - a); x++) { const j = (y + b) * w + x + a; if (on[j]) { sum[y * w + x] += v[j] * k; n[y * w + x] += k; } }
    }
  }
  return sum.map((x, i) => (n[i] > 1e-3 ? x / n[i] : 0));
}

/** Pixels within `r` of one that is set. */
function grow(mask, w, h, r) {
  const out = new Uint8Array(mask.length);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (mask[y * w + x]) for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) if (dx * dx + dy * dy <= r * r && x + dx >= 0 && x + dx < w && y + dy >= 0 && y + dy < h) out[(y + dy) * w + x + dx] = 1;
  return out;
}

/**
 * Touches up the copy, never the file it came from. `how`, from retouch.json beside items.json:
 * erase: [[x0, y0, x1, y1]] in the photo's pixels: whatever is light on dark cloth in there goes, the cloth around closes over it;
 * reveal: how many times stronger the knit of black cloth gets. Nothing is drawn in: only what the photo still holds under its compression.
 */
function retouch(data, w, h, { erase = [], reveal = 0 }) {
  const L = new Float32Array(w * h), solid = new Uint8Array(w * h), light = new Uint8Array(w * h);
  const read = () => { for (let i = 0; i < w * h; i++) { L[i] = 0.3 * data[i * 4] + 0.59 * data[i * 4 + 1] + 0.11 * data[i * 4 + 2]; solid[i] = data[i * 4 + 3] > 225 ? 1 : 0; } };
  read();
  for (const [x0, y0, x1, y1] of erase) {
    const seen = []; for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) seen.push(L[y * w + x]);
    const cloth = seen.sort((a, b) => a - b)[seen.length >> 1], spot = new Uint8Array(w * h);
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if (L[y * w + x] > cloth + 7) spot[y * w + x] = 1;
    const hole = []; grow(spot, w, h, 5).forEach((v, i) => { if (v) hole.push(i); });
    for (let k = 0; k < 3; k++) { // a soap film over the hole, from its rim inwards
      const f = new Map(hole.map((i) => [i, cloth])), at = (i) => f.get(i) ?? data[i * 4 + k];
      for (let n = 0; n < 700; n++) for (const i of hole) f.set(i, (at(i - 1) + at(i + 1) + at(i - w) + at(i + w)) / 4);
      for (const [i, v] of f) data[i * 4 + k] = Math.round(v);
    }
  }
  if (!reveal) return;
  read();
  for (let i = 0; i < w * h; i++) light[i] = !solid[i] || L[i] > 34 ? 1 : 0;
  const off = grow(light, w, h, 5), on = Float32Array.from(off, (v) => 1 - v); // clear of the outline, the label and the print
  // the stitches run in columns: averaged along them the blocks of the compression cancel out, the columns stay. The sleeves lean, so three ways
  const best = new Float32Array(w * h), most = new Float32Array(w * h);
  for (const deg of [-25, 0, 25]) {
    const c = Math.cos(deg * Math.PI / 180), k = Math.sin(deg * Math.PI / 180);
    const along = averageOver(L, on, w, h, k, c, 9), across = averageOver(along, on, w, h, c, -k, 4);
    const d = along.map((v, i) => (on[i] ? v - across[i] : 0)), e = blurOver(d.map((v) => Math.min(v * v, 1)), on, w, h, 8);
    for (let i = 0; i < w * h; i++) { const g = e[i] * (deg ? 1 : 1.3); if (g > most[i]) { most[i] = g; best[i] = d[i]; } }
  }
  for (let i = 0; i < w * h; i++) {
    if (!on[i]) continue;
    const to = L[i] + 3.4 * Math.tanh(best[i] * reveal / 3.4);
    for (let c = 0; c < 3; c++) data[i * 4 + c] = Math.max(0, Math.round(to + (data[i * 4 + c] - L[i]) * 0.2)); // black is black: the compression's brown blots go too
  }
}

/** The photo with its colours run out past the outline; alpha never quite 0, or the encoder throws those colours away. */
async function photo(file, to, touch) {
  const { data, info } = await sharp(file).ensureAlpha().raw().toBuffer({ resolveWithObject: true }), { width: w, height: h } = info;
  if (touch) retouch(data, w, h, touch);
  // shop photos sink black cloth to one flat tone: there the darks are opened up, so that the collar, seams and folds show
  const count = new Uint32Array(256); let solid = 0;
  const luma = (i) => 0.3 * data[i * 4] + 0.59 * data[i * 4 + 1] + 0.11 * data[i * 4 + 2];
  for (let i = 0; i < w * h; i++) if (data[i * 4 + 3] > 225) { count[Math.round(luma(i))]++; solid++; }
  let middle = 0; for (let n = 0; middle < 255 && (n += count[middle]) < solid / 2;) middle++;
  const lift = 1.7 * Math.max(0, Math.min(1, (60 - middle) / 30));
  if (lift) for (let i = 0; i < w * h; i++) { const g = 1 + lift * (1 - luma(i) / 255) ** 7; for (let k = 0; k < 3; k++) data[i * 4 + k] = Math.min(255, data[i * 4 + k] * g); }
  // push the known colours down a pyramid, pull them back up where there are none
  let level = { w, h, c: new Float32Array(w * h * 3), a: new Float32Array(w * h) };
  for (let i = 0; i < w * h; i++) { const a = data[i * 4 + 3] > 225 ? 1 : 0; level.a[i] = a; for (let k = 0; k < 3; k++) level.c[i * 3 + k] = data[i * 4 + k] * a; }
  const levels = [level];
  while (level.w > 1 || level.h > 1) {
    const n = { w: Math.ceil(level.w / 2), h: Math.ceil(level.h / 2) }; n.c = new Float32Array(n.w * n.h * 3); n.a = new Float32Array(n.w * n.h);
    for (let y = 0; y < level.h; y++) for (let x = 0; x < level.w; x++) { const i = y * level.w + x, j = (y >> 1) * n.w + (x >> 1); n.a[j] += level.a[i]; for (let k = 0; k < 3; k++) n.c[j * 3 + k] += level.c[i * 3 + k]; }
    for (let j = 0; j < n.a.length; j++) if (n.a[j] > 1) { for (let k = 0; k < 3; k++) n.c[j * 3 + k] /= n.a[j]; n.a[j] = 1; }
    levels.push(level = n);
  }
  for (let l = levels.length - 2; l >= 0; l--) {
    const a = levels[l], b = levels[l + 1];
    for (let y = 0; y < a.h; y++) for (let x = 0; x < a.w; x++) {
      const i = y * a.w + x; if (a.a[i] >= 1) continue;
      const j = (y >> 1) * b.w + (x >> 1), t = 1 - a.a[i];
      for (let k = 0; k < 3; k++) a.c[i * 3 + k] += b.c[j * 3 + k] * t / Math.max(b.a[j], 1e-6);
      a.a[i] = 1;
    }
  }
  const px = Buffer.alloc(w * h * 4);
  for (let i = 0; i < w * h; i++) { for (let k = 0; k < 3; k++) px[i * 4 + k] = Math.round(levels[0].c[i * 3 + k]); px[i * 4 + 3] = Math.max(1, data[i * 4 + 3]); }
  await sharp(px, { raw: { width: w, height: h, channels: 4 } }).webp({ quality: 88, alphaQuality: 95, effort: 6 }).toFile(to);
  return { data, w, h, bytes: (await fs.stat(to)).size };
}

const touches = JSON.parse(await fs.readFile(path.join(src, 'retouch.json'), 'utf8').catch(() => '{}'));
const items = [];
for (const c of list.clothes) {
  const file = `${c.id}.webp`, { data, w, h, bytes } = await photo(path.join(src, c.photo), path.join(out, file), touches[c.id]);
  const H = c.height_cm / 100, W = (H * w) / h; // the size is the whole photo's
  const gw = Math.round((W * 100) / CELL), gh = Math.round((H * 100) / CELL);
  const alpha = Float32Array.from({ length: gw * gh }, (_, i) => data[(Math.min(h - 1, Math.floor(((i / gw | 0) + 0.5) * h / gh)) * w + Math.min(w - 1, Math.floor(((i % gw) + 0.5) * w / gw))) * 4 + 3] / 255);
  const d = depthOf(alpha.map((a) => (a > 0.5 ? 1 : 0)), gw, gh);
  // a body from the outline: round at the edge, level past a hand's breadth
  const round = 8 / CELL;
  let relief = d.map((v) => Math.sqrt(1 - (1 - Math.min(1, v / round)) ** 2));
  relief = blur(relief, gw, gh, 1.3 / CELL);
  const nx = Math.round(W / 0.017), ny = Math.round(H / 0.017), rows = [];
  for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) rows.push(sample(relief, gw, gh, i / nx, j / ny));
  // the soft shade on the wall behind, with room round it
  const pad = 0.12, sw = 48, sh = Math.round(48 * (H + 2 * pad) / (W + 2 * pad)), pw = Math.round((W + 2 * pad) * 100), ph = Math.round((H + 2 * pad) * 100);
  let shade = Float32Array.from({ length: pw * ph }, (_, i) => { const u = ((i % pw) / 100 - pad) / W, v = ((i / pw | 0) / 100 - pad) / H; return u < 0 || v < 0 || u > 1 || v > 1 ? 0 : sample(alpha, gw, gh, u, v); });
  shade = blur(shade, pw, ph, 4.5);
  const soft = []; for (let j = 0; j < sh; j++) for (let i = 0; i < sw; i++) soft.push(sample(shade, pw, ph, (i + 0.5) / sw, (j + 0.5) / sh));
  // what the hanger holds: the outline's span a little under its top, and the top in the middle of it
  const spanAt = (y) => { const r = Math.min(gh - 1, Math.round(y / CELL)), xs = []; for (let x = 0; x < gw; x++) if (alpha[r * gw + x] > 0.5) xs.push(x); return xs.length ? [xs[0], xs.at(-1) + 1].map((x) => ((x / gw) - 0.5) * W) : null; };
  let top = 0; while (top < c.height_cm / 2 && !spanAt(top)) top += CELL;
  const span = spanAt(top + 3), mid = (span[0] + span[1]) / 2;
  const col = Math.round((mid / W + 0.5) * gw); let y = 0; while (y < gh && alpha[y * gw + col] < 0.5) y++;
  // where a wooden hanger lies inside the shoulders: `half` to each side, falling HANG.drop, so far under the top that it stays hidden
  const topAt = (x) => { const q = Math.round((x / W + 0.5) * gw); let r = 0; while (r < gh && !(alpha[r * gw + q] > 0.5)) r++; return (r * CELL) / 100; };
  let half = 0.205, sink = 0;
  for (; half > 0.12; half -= 0.01) {
    sink = 0;
    for (let q = 0.03; q <= half + 0.008; q += 0.005) for (const k of [-1, 1]) sink = Math.max(sink, topAt(mid + k * q) - (y * CELL) / 100 - 0.075 * (q / half) ** 1.15 + 0.014);
    if (sink < 0.1) break;
  }
  items.push({ id: c.id, brand: c.brand, name: c.name, kind: c.type === 'bottom' ? 'bottom' : 'top', photo: file, w: +W.toFixed(4), h: +H.toFixed(4),
    hold: { x: +mid.toFixed(4), y: +((y * CELL) / 100).toFixed(4), span: span.map((v) => +v.toFixed(4)), half: +half.toFixed(3), sink: +sink.toFixed(4) }, grid: [nx, ny], relief: b64(rows), shade: { size: [sw, sh], pad, data: b64(soft) } });
  console.log(`${c.id}: ${(W * 100).toFixed(0)} × ${c.height_cm} см, ${Math.round(bytes / 1024)} КБ, держится на ${(mid * 100).toFixed(1)} / ${(y * CELL).toFixed(1)} см, плечики ±${(half * 100).toFixed(0)} на ${(sink * 100).toFixed(1)} см ниже верха`);
}
const shoes = [];
for (const s of list.shoes ?? []) {
  const file = `${s.id}.webp`, { w, h, bytes } = await photo(path.join(src, s.photo), path.join(out, file));
  shoes.push({ id: s.id, brand: s.brand, name: s.name, photo: file, w: s.width_cm / 100, h: +((s.width_cm / 100) * h / w).toFixed(4), seasons: s.seasons });
  console.log(`${s.id}: ${s.width_cm} см, ${Math.round(bytes / 1024)} КБ`);
}
await fs.writeFile(path.join(out, 'wardrobe.json'), JSON.stringify({ items, shoes }));
console.log(`wardrobe.json ${Math.round((await fs.stat(path.join(out, 'wardrobe.json'))).size / 1024)} КБ`);
