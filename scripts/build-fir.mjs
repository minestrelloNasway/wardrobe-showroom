// Generates the fir spray atlas of the winter tree: two flat sprays, 1024x512 each, base at the left,
// tip at the right. Colour + alpha only: the shading between the needles is painted in, so the tree
// needs no normal map (needles are 2-5 px wide here, a normal map of them would be noise on a phone).
//   node scripts/build-fir.mjs   -> public/assets/tex/fir_diff.webp (loaded in winter only)
import sharp from 'sharp';

const W = 1024, H = 1024, SS = 2;
const w = W * SS, h = H * SS;
const col = new Float32Array(w * h * 3), alpha = new Float32Array(w * h);

let seed = 90210;
const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
const lerp = (a, b, t) => a + (b - a) * t;
const clamp = (x) => Math.min(1, Math.max(0, x));

/** One needle: a narrow blade with a groove, darker at its foot, one side turned to the light. */
function needle(x0, y0, ang, len, wid, c, curve) {
  const ca = Math.cos(ang), sa = Math.sin(ang), r = len + wid;
  const X0 = Math.max(0, Math.floor(x0 - r)), X1 = Math.min(w - 1, Math.ceil(x0 + r)), Y0 = Math.max(0, Math.floor(y0 - r)), Y1 = Math.min(h - 1, Math.ceil(y0 + r));
  for (let y = Y0; y <= Y1; y++) for (let x = X0; x <= X1; x++) {
    const dx = x - x0, dy = y - y0, u = (dx * ca + dy * sa) / len;
    if (u < 0 || u > 1) continue;
    const v = (-dx * sa + dy * ca - curve * len * u * u) / (wid * 0.5 * Math.min(1, 0.55 + u * 3) * Math.min(1, (1 - u) * 5 + 0.25));
    if (Math.abs(v) >= 1) continue;
    const groove = Math.exp(-v * v * 30) * -0.18, side = v * Math.sign(ca || 1) * -0.16;
    const k = (0.52 + 0.55 * u) * (1 + groove + side), i = y * w + x;
    col[i * 3] = c[0] * k; col[i * 3 + 1] = c[1] * k; col[i * 3 + 2] = c[2] * k; alpha[i] = 1;
  }
}

function wood(pts, r0, r1, c) {
  for (let s = 0; s + 1 < pts.length; s++) {
    const [ax, ay] = pts[s], [bx, by] = pts[s + 1], n = Math.ceil(Math.hypot(bx - ax, by - ay));
    for (let q = 0; q <= n; q++) {
      const x = lerp(ax, bx, q / n), y = lerp(ay, by, q / n), r = lerp(r0, r1, (s + q / n) / (pts.length - 1));
      for (let yy = Math.floor(y - r); yy <= y + r; yy++) for (let xx = Math.floor(x - r); xx <= x + r; xx++) {
        if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
        const d = Math.hypot(xx - x, yy - y) / r;
        if (d > 1) continue;
        const i = yy * w + xx, k = 0.6 + 0.4 * Math.sqrt(1 - d * d);
        col[i * 3] = c[0] * k; col[i * 3 + 1] = c[1] * k; col[i * 3 + 2] = c[2] * k; alpha[i] = 1;
      }
    }
  }
}

// linear colours: a deep natural green, a shade lighter on this year's tips (never lime), the pale underside seldom.
// Less blue than on a photograph: the winter light in the hall and the haze put it back
const DEEP = [0.0140, 0.032, 0.0150], GREEN = [0.041, 0.077, 0.030], YOUNG = [0.058, 0.101, 0.039], UNDER = [0.076, 0.118, 0.088];
const mix = (a, b, t) => a.map((v, i) => lerp(v, b[i], t));

/** Needles along a twig: `layer` 0 lies below it (dark, long, spread wide), 1 on top (lighter, combed forward). */
function clothe(pts, layer, young, size) {
  let total = 0; const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(total += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  const step = (layer ? 5.6 : 4.6) * SS;
  for (let s = 0; s <= total; s += step) {
    let i = 1; while (i < pts.length - 1 && cum[i] < s) i++;
    const t = clamp((s - cum[i - 1]) / (cum[i] - cum[i - 1])), a = pts[i - 1], b = pts[i];
    const x = lerp(a[0], b[0], t), y = lerp(a[1], b[1], t), dir = Math.atan2(b[1] - a[1], b[0] - a[0]), at = s / total;
    for (const side of [-1, 1]) {
      const open = (layer ? 0.3 + rnd() * 0.45 : 0.72 + rnd() * 0.4) * lerp(1, 0.6, at ** 4);
      const len = (layer ? 17 + rnd() * 8 : 22 + rnd() * 9) * SS * size * (0.74 + 0.26 * Math.sin(Math.PI * Math.min(1, at * 0.95 + 0.15)));
      const tone = rnd() * 0.45 + young * at * 0.75;
      let c = layer ? mix(GREEN, YOUNG, clamp(tone)) : mix(DEEP, GREEN, clamp(tone * 1.15));
      if (rnd() < 0.05) c = mix(c, UNDER, 0.6);
      const k = 0.78 + rnd() * 0.44;
      needle(x + (rnd() - 0.5) * 3 * SS, y + (rnd() - 0.5) * 3 * SS, dir + side * open, len, (layer ? 3.7 : 4) * SS, c.map((v) => v * k), side * -0.1);
    }
  }
  // the bud end: a small pointed tuft closing the twig
  const [ex, ey] = pts.at(-1), [px, py] = pts.at(-2), dir = Math.atan2(ey - py, ex - px);
  if (layer) for (const k of [-3, 3, -2, 2, -1, 1, 0]) needle(ex, ey, dir + k * 0.12, (24 - Math.abs(k) * 3.5 + rnd() * 4) * SS * size, 3.6 * SS, mix(GREEN, YOUNG, 0.25 + young * 0.7), 0);
}

/** The shade a twig throws on those below it. */
function shade(pts, reach, amount) {
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  const X0 = Math.max(0, Math.floor(Math.min(...xs) - reach)), X1 = Math.min(w - 1, Math.ceil(Math.max(...xs) + reach)), Y0 = Math.max(0, Math.floor(Math.min(...ys) - reach)), Y1 = Math.min(h - 1, Math.ceil(Math.max(...ys) + reach));
  for (let y = Y0; y <= Y1; y++) for (let x = X0; x <= X1; x++) {
    const i = y * w + x;
    if (!alpha[i]) continue;
    let d = Infinity;
    for (let s = 0; s + 1 < pts.length; s++) {
      const [ax, ay] = pts[s], ex = pts[s + 1][0] - ax, ey = pts[s + 1][1] - ay, t = clamp(((x - ax) * ex + (y - ay) * ey) / (ex * ex + ey * ey));
      d = Math.min(d, Math.hypot(ax + ex * t - x, ay + ey * t - y));
    }
    if (d >= reach) continue;
    const k = 1 - amount * (1 - (d / reach) ** 2);
    col[i * 3] *= k; col[i * 3 + 1] *= k; col[i * 3 + 2] *= k;
  }
}

function spray(row, variant) {
  const y0 = (row * 512 + 256) * SS, x0 = 6 * SS, x1 = 944 * SS, bow = (variant ? -1 : 1) * 16 * SS;
  const yAt = (x) => y0 + bow * Math.sin(((x - x0) / (x1 - x0)) * Math.PI * 1.1);
  const main = Array.from({ length: 24 }, (_, i) => { const x = lerp(x0, x1, i / 23); return [x, yAt(x)]; });
  const twigs = [], n = 12;
  for (let k = 0; k < n; k++) for (const side of [-1, 1]) {
    const t = 0.04 + ((k + (side > 0 ? 0.5 : 0) + (rnd() - 0.5) * 0.3) / n) * 0.88;
    // the outline: full from the start, narrowing to the tip; no two twigs alike, so it does not read as a leaf's edge
    const reach = Math.min(1, 0.62 + t * 2.0) * (1 - t) ** 0.68 * (0.5 + rnd() * 0.55) * 196 * SS;
    if (reach < 18 * SS) continue;
    const x = lerp(x0, x1, t), a0 = side * (0.62 + rnd() * 0.34), len = reach / Math.sin(0.72), pts = [[x, yAt(x)]];
    let a = a0;
    for (let s = 0; s < 8; s++) { a -= side * 0.04; const p = pts.at(-1); pts.push([p[0] + Math.cos(a) * len / 8, p[1] + Math.sin(a) * len / 8]); }
    twigs.push(pts);
    // the long ones fork once more
    if (len > 120 * SS) {
      const s2 = rnd() < 0.5 ? -1 : 1, j = 3 + Math.floor(rnd() * 2), p = pts[j], b = a0 + s2 * (0.5 + rnd() * 0.25), l2 = len * (0.34 + rnd() * 0.12);
      twigs.push([0, 1, 2, 3].map((q) => [p[0] + Math.cos(b) * l2 * q / 3, p[1] + Math.sin(b) * l2 * q / 3]));
    }
  }
  const TWIG = [0.085, 0.052, 0.028];
  // from the tip down to the foot, each twig over the next: whole, with its shade under it
  twigs.reverse();
  for (const pts of twigs) { shade(pts, 34 * SS, 0.34); clothe(pts, 0, 0.6, 0.95); wood(pts, 2.6 * SS, 1.4 * SS, TWIG); clothe(pts, 1, 1, 0.95); }
  shade(main, 40 * SS, 0.45);
  clothe(main, 0, 0.35, 1); wood(main, 4 * SS, 1.8 * SS, TWIG); clothe(main, 1, 0.7, 1);
}
spray(0, 0);
spray(1, 1);

// ---------- write ----------
const toS = (v) => Math.round(255 * clamp(v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055));
const rgb = new Float32Array(W * H * 3), a8 = new Uint8Array(W * H);
let known = new Uint8Array(W * H), covered = 0;
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
  let a = 0; const c = [0, 0, 0], o = y * W + x;
  for (let sy = 0; sy < SS; sy++) for (let sx = 0; sx < SS; sx++) {
    const i = (y * SS + sy) * w + x * SS + sx, ai = alpha[i];
    a += ai; for (let k = 0; k < 3; k++) c[k] += col[i * 3 + k] * ai;
  }
  if (a) { known[o] = 1; covered++; for (let k = 0; k < 3; k++) rgb[o * 3 + k] = c[k] / a; }
  a8[o] = Math.round((255 * a) / (SS * SS));
}
// colour bled into the empty texels, so the smaller mips do not pick up a fringe
for (let pass = 0; pass < 24; pass++) {
  const next = known.slice();
  for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
    const o = y * W + x;
    if (known[o]) continue;
    let n = 0; const c = [0, 0, 0];
    for (const d of [-1, 1, -W, W, -W - 1, -W + 1, W - 1, W + 1]) if (known[o + d]) { n++; for (let k = 0; k < 3; k++) c[k] += rgb[(o + d) * 3 + k]; }
    if (n) { next[o] = 1; for (let k = 0; k < 3; k++) rgb[o * 3 + k] = c[k] / n; }
  }
  known = next;
}
const out = Buffer.alloc(W * H * 4);
for (let o = 0; o < W * H; o++) { for (let k = 0; k < 3; k++) out[o * 4 + k] = toS(known[o] ? rgb[o * 3 + k] : GREEN[k] * 0.8); out[o * 4 + 3] = a8[o]; }
const info = await sharp(out, { raw: { width: W, height: H, channels: 4 } }).webp({ quality: 80, alphaQuality: 80, effort: 6, exact: true }).toFile('public/assets/tex/fir_diff.webp');
console.log(`fir_diff.webp ${Math.round(info.size / 1024)} KB, covered ${(100 * covered / (W * H)).toFixed(0)} %`);
