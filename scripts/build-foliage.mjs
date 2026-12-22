// Generates the foliage texture atlas used by the procedural trees and topiary:
//   rows 0-1: olive sprigs (two variants, 4:1), rows 2-3: boxwood leaf clusters (two 512x512 tiles).
// Rendered with 2x supersampling; outputs colour+alpha and a tangent-space normal map as WebP.
//   node scripts/build-foliage.mjs        1024 px: foliage_{diff,nor}.webp
//   node scripts/build-foliage.mjs 2048   the same drawing, leaf for leaf, at twice the size, for «Ultra»: foliage2k_*
import sharp from 'sharp';
import fs from 'node:fs';

const W = Number(process.argv[2]) || 1024, H = W, OUT = W === 1024 ? 'foliage' : `foliage${W / 1024}k`;
const DOWN = 2; // supersampling
const SS = DOWN * (W / 1024); // the drawing below is laid out in the pixels of the 1024 atlas
const w = W * DOWN, h = H * DOWN;
const col = new Float32Array(w * h * 3);
const alpha = new Float32Array(w * h);
const height = new Float32Array(w * h); // for the normal map
const nrm = new Float32Array(w * h * 3); // direct normal (leaf space -> texture space)
for (let i = 0; i < w * h; i++) { nrm[i * 3 + 2] = 1; }

let seed = 1234567;
const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
const lerp = (a, b, t) => a + (b - a) * t;
function hash(x, y) { const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453; return s - Math.floor(s); }
function vnoise(x, y) {
  const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
  return lerp(lerp(hash(xi, yi), hash(xi + 1, yi), u), lerp(hash(xi, yi + 1), hash(xi + 1, yi + 1), u), v);
}

/** Paint one leaf. (x0,y0) base in px, angle (rad), length/width in px, colour fn. */
function leaf(x0, y0, ang, len, wid, base, { curve = 0.12, under = false, shape = 'lance' } = {}) {
  const ca = Math.cos(ang), sa = Math.sin(ang);
  const r = len + wid;
  const minX = Math.max(0, Math.floor(x0 - r)), maxX = Math.min(w - 1, Math.ceil(x0 + r));
  const minY = Math.max(0, Math.floor(y0 - r)), maxY = Math.min(h - 1, Math.ceil(y0 + r));
  const tint = 0.9 + rnd() * 0.2;
  for (let y = minY; y <= maxY; y++) for (let x = minX; x <= maxX; x++) {
    const dx = x - x0, dy = y - y0;
    let u = (dx * ca + dy * sa) / len; // along
    let v = (-dx * sa + dy * ca);      // across (px)
    if (u < 0 || u > 1) continue;
    v -= curve * len * u * u; // gentle curve towards the tip
    let half;
    if (shape === 'lance') half = wid * 0.5 * Math.pow(Math.sin(Math.PI * Math.min(u * 1.08, 1)), 0.75) * (1 - 0.35 * u);
    else half = wid * 0.5 * Math.sqrt(Math.max(0, 1 - Math.pow(2 * u - 1, 2))); // ellipse
    const vn = v / half;
    if (!(Math.abs(vn) < 1)) continue;
    const i = y * w + x;
    // shading: midrib, edge darkening, gradient, noise
    const rib = shape === 'lance' ? Math.exp(-vn * vn * 60) * (under ? 0.12 : 0.18) : Math.exp(-vn * vn * 80) * 0.035;
    const edge = 1 - 0.25 * Math.pow(Math.abs(vn), 3);
    const grad = 0.85 + 0.25 * u;
    const n = 0.9 + 0.2 * vnoise(x * 0.1 / SS, y * 0.1 / SS);
    const k = edge * grad * n * tint;
    col[i * 3] = Math.min(1, base[0] * k + rib);
    col[i * 3 + 1] = Math.min(1, base[1] * k + rib);
    col[i * 3 + 2] = Math.min(1, base[2] * k + rib * 0.8);
    alpha[i] = 1;
    // leaf-space normal: cupped across, slight groove on the midrib
    const nx = 0.45 * vn - 0.25 * Math.sign(vn) * Math.exp(-vn * vn * 40);
    const ny = -0.15 * (1 - u);
    // rotate (along, across) into texture x,y
    const tx = ny * ca - nx * sa, ty = ny * sa + nx * ca;
    const l = Math.hypot(tx, ty, 1);
    nrm[i * 3] = tx / l; nrm[i * 3 + 1] = ty / l; nrm[i * 3 + 2] = 1 / l;
  }
}

function stem(x0, y0, x1, y1, r0, r1, c) {
  const len = Math.hypot(x1 - x0, y1 - y0);
  const steps = Math.ceil(len);
  for (let s = 0; s <= steps; s++) {
    const t = s / steps, x = lerp(x0, x1, t), y = lerp(y0, y1, t), r = lerp(r0, r1, t);
    for (let yy = Math.floor(y - r); yy <= Math.ceil(y + r); yy++) for (let xx = Math.floor(x - r); xx <= Math.ceil(x + r); xx++) {
      if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
      const d = Math.hypot(xx - x, yy - y) / r;
      if (d > 1) continue;
      const i = yy * w + xx;
      const k = 0.75 + 0.25 * Math.sqrt(1 - d * d);
      col[i * 3] = c[0] * k; col[i * 3 + 1] = c[1] * k; col[i * 3 + 2] = c[2] * k; alpha[i] = 1;
      nrm[i * 3] = 0; nrm[i * 3 + 1] = (yy - y) / r * 0.6; nrm[i * 3 + 2] = 0.8;
    }
  }
}

// ---------- olive sprigs ----------
const OLIVE_TOP = [0.30, 0.36, 0.25];
const OLIVE_UNDER = [0.62, 0.66, 0.56];
function oliveSprig(row, variant) {
  const y0 = (row * 256 + 128) * SS;
  const x0 = 14 * SS, x1 = 1000 * SS;
  const bow = (variant ? -1 : 1) * 10 * SS;
  const yAt = (x) => y0 + bow * Math.sin(((x - x0) / (x1 - x0)) * Math.PI);
  stem(x0, yAt(x0), x1, yAt(x1), 4.5 * SS, 1.5 * SS, [0.36, 0.31, 0.25]);
  const pairs = 11;
  for (let p = 0; p < pairs; p++) {
    const t = 0.06 + (p / pairs) * 0.9;
    const x = lerp(x0, x1, t) + (rnd() - 0.5) * 20 * SS;
    const y = yAt(x);
    const size = 1 - t * 0.35;
    for (const side of [-1, 1]) {
      const ang = side * (0.45 + rnd() * 0.35) + 0.05 * (rnd() - 0.5);
      const under = rnd() < 0.32;
      const c = under ? OLIVE_UNDER : OLIVE_TOP;
      leaf(x, y, ang, (150 + rnd() * 60) * size * SS, (26 + rnd() * 8) * size * SS, c, { curve: side * 0.06, under });
    }
  }
  // terminal leaves
  leaf(x1 - 10 * SS, yAt(x1), 0.12, 130 * SS, 22 * SS, OLIVE_TOP, { curve: 0.03 });
  leaf(x1 - 10 * SS, yAt(x1), -0.25, 110 * SS, 20 * SS, OLIVE_UNDER, { curve: -0.03, under: true });
}
oliveSprig(0, 0);
oliveSprig(1, 1);

// ---------- boxwood clusters ----------
function boxwood(tileX) {
  const cx = (tileX * 512 + 256) * SS, cy = (512 + 256) * SS;
  const n = 900;
  for (let k = 0; k < n; k++) {
    const a = rnd() * Math.PI * 2;
    const rr = Math.pow(rnd(), 0.6) * 215 * SS;
    const x = cx + Math.cos(a) * rr, y = cy + Math.sin(a) * rr;
    const g = 0.7 + rnd() * 0.45;
    const young = rnd() < 0.12;
    const c = young ? [0.2 * g, 0.33 * g, 0.1 * g] : [0.075 * g, 0.16 * g, 0.05 * g];
    leaf(x, y, a + (rnd() - 0.5) * 1.6, (22 + rnd() * 10) * SS, (14 + rnd() * 5) * SS, c, { curve: 0, shape: 'ellipse' });
  }
}
boxwood(0);
boxwood(1);

// ---------- write (downsample by DOWN) ----------
const rgba = Buffer.alloc(W * H * 4);
const nor = Buffer.alloc(W * H * 3);
const toS = (v) => Math.round(255 * Math.max(0, Math.min(1, v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055)));
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
  let r = 0, g = 0, b = 0, a = 0, nx = 0, ny = 0, nz = 0;
  for (let sy = 0; sy < DOWN; sy++) for (let sx = 0; sx < DOWN; sx++) {
    const i = (y * DOWN + sy) * w + (x * DOWN + sx);
    const ai = alpha[i];
    r += col[i * 3] * ai; g += col[i * 3 + 1] * ai; b += col[i * 3 + 2] * ai; a += ai;
    nx += nrm[i * 3]; ny += nrm[i * 3 + 1]; nz += nrm[i * 3 + 2];
  }
  const o = y * W + x;
  const inv = a > 0 ? 1 / a : 0;
  // colours are bled (unpremultiplied) so mip-mapped edges don't go black
  rgba[o * 4] = toS(r * inv || 0.25); rgba[o * 4 + 1] = toS(g * inv || 0.3); rgba[o * 4 + 2] = toS(b * inv || 0.2);
  rgba[o * 4 + 3] = Math.round(255 * a / (DOWN * DOWN));
  const l = Math.hypot(nx, ny, nz) || 1;
  nor[o * 3] = Math.round((nx / l * 0.5 + 0.5) * 255);
  nor[o * 3 + 1] = Math.round((-ny / l * 0.5 + 0.5) * 255); // GL convention (+Y up)
  nor[o * 3 + 2] = Math.round((nz / l * 0.5 + 0.5) * 255);
}
// dilate colour into transparent texels (avoids dark fringes with alphaTest + mipmaps)
for (let pass = 0; pass < 6; pass++) {
  const src = Buffer.from(rgba);
  for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
    const o = y * W + x;
    if (src[o * 4 + 3] > 0) continue;
    for (const d of [-1, 1, -W, W]) {
      const q = o + d;
      if (src[q * 4 + 3] > 0 || (pass > 0 && (src[q * 4] !== 64 || src[q * 4 + 1] !== 76))) { rgba[o * 4] = src[q * 4]; rgba[o * 4 + 1] = src[q * 4 + 1]; rgba[o * 4 + 2] = src[q * 4 + 2]; break; }
    }
  }
}
fs.mkdirSync('public/assets/tex', { recursive: true });
await sharp(rgba, { raw: { width: W, height: H, channels: 4 } }).webp({ quality: 88, alphaQuality: 100, effort: 6 }).toFile(`public/assets/tex/${OUT}_diff.webp`);
await sharp(nor, { raw: { width: W, height: H, channels: 3 } }).webp({ quality: 90, effort: 6 }).toFile(`public/assets/tex/${OUT}_nor.webp`);
console.log(OUT, 'atlas written');
