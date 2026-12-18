#!/usr/bin/env node
// Синтетический «скан» для проверки tools/prep-scan и загрузки в шоуруме, пока нет настоящего.
// Фигура в пальто из ~45 тыс. плоских сплатов + то, что бывает в настоящих сканах и что
// prep-scan должен убрать: пятно пола, полупрозрачная дымка, одиночные плавуны, два облачка
// рядом с телом, 45 коэффициентов f_rest на сплат. Сохраняется «как из камеры»: ось Y вниз
// (--up -y), центр смещён.
//
//   node tools/make-test-splat.mjs out.ply [--seed 1]
import { writePly, SH_C0, logit } from './lib/splat-io.mjs';

const out = process.argv[2] || 'look-test-raw.ply';
let seed = Number(process.argv[process.argv.indexOf('--seed') + 1]) || 1;
const rnd = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-9)) * Math.cos(2 * Math.PI * rnd());

const S = { x: [], y: [], z: [], c: [], op: [], sc: [], q: [] };
// quaternion (w, x, y, z) turning local +Z to the unit normal n
function quatZTo(n) {
  const [nx, ny, nz] = n, d = nz;
  if (d < -0.9999) return [0, 1, 0, 0];
  const w = 1 + d, x = -ny, y = nx, z = 0, l = Math.hypot(w, x, y, z);
  return [w / l, x / l, y / l, z / l];
}
function add(p, n, rgb, { size = 0.014, thick = 0.0035, opacity = 0.95 } = {}) {
  const j = 1 + gauss() * 0.035; // colour noise, as in a real capture
  S.x.push(p[0]); S.y.push(p[1]); S.z.push(p[2]);
  S.c.push(rgb.map((v) => Math.min(1, Math.max(0, v * j))));
  S.op.push(opacity);
  const t = size * (0.7 + rnd() * 0.6);
  S.sc.push([t, t * (0.6 + rnd() * 0.5), thick]);
  // a random spin about the normal
  const q = quatZTo(n), a = rnd() * Math.PI, sw = Math.cos(a / 2), sz = Math.sin(a / 2);
  S.q.push([q[0] * sw - q[3] * sz, q[1] * sw + q[2] * sz, q[2] * sw - q[1] * sz, q[3] * sw + q[0] * sz]);
}
// an elliptic tube from y0 to y1 with radii rx(y), rz(y) around (cx, cz)
function tube(n, y0, y1, rx, rz, cx, cz, color, opts) {
  for (let i = 0; i < n; i++) {
    const y = y0 + (y1 - y0) * rnd(), a = rnd() * Math.PI * 2;
    const ax = rx(y), az = rz(y);
    const p = [cx + Math.cos(a) * ax, y, cz + Math.sin(a) * az];
    const nn = [Math.cos(a) / ax, 0, Math.sin(a) / az], l = Math.hypot(...nn);
    add(p, nn.map((v) => v / l), typeof color === 'function' ? color(y, a) : color, opts);
  }
}
function ellipsoid(n, c, r, color, opts) {
  for (let i = 0; i < n; i++) {
    const u = rnd() * 2 - 1, a = rnd() * Math.PI * 2, s = Math.sqrt(1 - u * u);
    const d = [s * Math.cos(a), u, s * Math.sin(a)];
    const p = d.map((v, k) => c[k] + v * r[k]);
    const nn = d.map((v, k) => v / r[k]), l = Math.hypot(...nn);
    add(p, nn.map((v) => v / l), color, opts);
  }
}
// a limb between two points
function limb(n, a, b, r, color, opts) {
  const d = b.map((v, k) => v - a[k]), L = Math.hypot(...d), u = d.map((v) => v / L);
  const t1 = Math.abs(u[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  let e1 = [u[1] * t1[2] - u[2] * t1[1], u[2] * t1[0] - u[0] * t1[2], u[0] * t1[1] - u[1] * t1[0]];
  const l1 = Math.hypot(...e1); e1 = e1.map((v) => v / l1);
  const e2 = [u[1] * e1[2] - u[2] * e1[1], u[2] * e1[0] - u[0] * e1[2], u[0] * e1[1] - u[1] * e1[0]];
  for (let i = 0; i < n; i++) {
    const t = rnd(), ang = rnd() * Math.PI * 2;
    const nn = e1.map((v, k) => v * Math.cos(ang) + e2[k] * Math.sin(ang));
    add(a.map((v, k) => v + d[k] * t + nn[k] * r), nn, color, opts);
  }
}

const camel = [0.63, 0.48, 0.34], camelDark = [0.5, 0.37, 0.26], cream = [0.88, 0.85, 0.78];
const charcoal = [0.17, 0.17, 0.19], shoe = [0.9, 0.88, 0.85], skin = [0.78, 0.74, 0.69];
// trousers and shoes
for (const sx of [-0.1, 0.1]) {
  tube(5200, 0.09, 0.72, () => 0.075, () => 0.075, sx, 0, charcoal);
  ellipsoid(1400, [sx, 0.05, 0.04], [0.055, 0.05, 0.13], shoe, { size: 0.011 });
}
// coat: wider at the hem, a soft herringbone rhythm, darker seams at the front
tube(16000, 0.6, 1.42, (y) => 0.2 + (1.42 - y) * 0.06, (y) => 0.14 + (1.42 - y) * 0.04, 0, 0,
  (y, a) => (Math.abs(Math.sin(a)) > 0.97 && Math.sin(a) > 0 ? camelDark : camel.map((v) => v * (0.97 + 0.03 * Math.sin(y * 260)))));
ellipsoid(3000, [0, 1.42, 0], [0.22, 0.07, 0.15], camel);
// knit collar, neck, head
tube(1600, 1.44, 1.52, () => 0.075, () => 0.07, 0, 0.005, cream, { size: 0.01 });
tube(500, 1.52, 1.56, () => 0.05, () => 0.05, 0, 0, skin, { size: 0.01 });
ellipsoid(2600, [0, 1.66, 0.01], [0.09, 0.115, 0.1], skin, { size: 0.012 });
// sleeves and hands
for (const sx of [-1, 1]) {
  limb(3600, [sx * 0.21, 1.4, 0], [sx * 0.27, 0.92, 0.03], 0.06, camel);
  ellipsoid(500, [sx * 0.275, 0.86, 0.035], [0.035, 0.06, 0.03], skin, { size: 0.009 });
}
const body = S.x.length;

// --- what a capture drags in ---
// the floor the person stood on
for (let i = 0; i < 6000; i++) {
  const r = 1.1 * Math.sqrt(rnd()), a = rnd() * Math.PI * 2;
  add([Math.cos(a) * r, gauss() * 0.002, Math.sin(a) * r], [0, 1, 0], [0.62, 0.6, 0.57], { size: 0.03, thick: 0.002 });
}
// haze: large, nearly transparent
for (let i = 0; i < 3000; i++) add([gauss() * 0.6, 0.2 + rnd() * 1.8, gauss() * 0.6], [0, 1, 0], [0.8, 0.8, 0.8], { size: 0.12, thick: 0.08, opacity: 0.015 + rnd() * 0.06 });
// lone floaters all around
for (let i = 0; i < 500; i++) add([(rnd() - 0.5) * 3, rnd() * 2.4, (rnd() - 0.5) * 3], [0, 1, 0], [rnd(), rnd(), rnd()], { size: 0.01 + rnd() * 0.02, thick: 0.01 });
// two little clouds inside the crop cylinder but not touching the body
for (const c of [[0.42, 1.75, 0.1], [-0.38, 0.35, -0.3]]) for (let i = 0; i < 60; i++) add(c.map((v) => v + gauss() * 0.02), [0, 1, 0], [0.5, 0.5, 0.5], { size: 0.01 });

// --- as a camera-space capture: Y down, Z away, off centre ---
const n = S.x.length;
const cols = {
  x: new Float32Array(n), y: new Float32Array(n), z: new Float32Array(n),
  dc: [0, 1, 2].map(() => new Float32Array(n)), opacity: new Float32Array(n),
  scale: [0, 1, 2].map(() => new Float32Array(n)), rot: [0, 1, 2, 3].map(() => new Float32Array(n)),
  rest: Object.fromEntries(Array.from({ length: 45 }, (_, k) => [`f_rest_${k}`, Float32Array.from({ length: n }, () => gauss() * 0.02)])),
};
const off = [0.8, 0.3, -1.6];
for (let i = 0; i < n; i++) {
  cols.x[i] = S.x[i] + off[0]; cols.y[i] = -S.y[i] + off[1]; cols.z[i] = -S.z[i] + off[2];
  for (let c = 0; c < 3; c++) { cols.dc[c][i] = (S.c[i][c] - 0.5) / SH_C0; cols.scale[c][i] = Math.log(S.sc[i][c]); }
  cols.opacity[i] = logit(Math.min(0.995, Math.max(0.005, S.op[i])));
  // the same 180° turn about X for the orientation: (1,0,0,0) * q
  const [w, x, y, z] = S.q[i];
  cols.rot[0][i] = -x; cols.rot[1][i] = w; cols.rot[2][i] = -z; cols.rot[3][i] = y;
}
const bytes = writePly(out, { count: n, ...cols }, { withRest: true });
console.log(`${out}: ${n.toLocaleString('ru')} сплатов (тело ${body.toLocaleString('ru')}), ${(bytes / 1048576).toFixed(2)} МБ`);
