#!/usr/bin/env node
// Готовит скан образа (gaussian splats, 3DGS PLY) для шоурума:
//   1) разворачивает «вверх» по оси Y (--up; по умолчанию auto: низ там, где пол и ступни),
//   2) обрезает цилиндром вокруг тела (--radius, --height) и срезает пятно пола под ногами (--floor-cut),
//   3) убирает полупрозрачные сплаты (--min-opacity),
//   4) убирает одиночные «плавуны» и оторванные облачка (--voxel, --min-neighbours),
//   5) выбрасывает f_rest (сферические гармоники выше нулевой степени),
//   6) ставит центр тела в (0, 0) и ступни на y = 0,
//   7) пишет .ply и .spz и печатает число сплатов и мегабайты до и после.
//
//   node tools/prep-scan.mjs scan.ply [--out public/scans/coat] [--radius 0.55] [--height 2.05]
//        [--min-opacity 0.1] [--voxel 0.04] [--min-neighbours 6] [--up auto|y|-y|z|-z] [--scale 1]
//        [--floor-cut 0.015]
//
// Обувь (пара на полу) — другой режим, --shoes: находит плоскость пола при любом наклоне, срезает пол вокруг
// и под парой, подошвы не трогает, оставляет обе туфли, убирает чужие предметы; носки на +Z, центр пары в (0, 0),
// подошвы на y = 0, длина туфли --length (30 см). Кроме .ply и .spz пишет лёгкую версию -lite.spz для ниши.
//
//   node tools/prep-scan.mjs пара.ply --shoes [--out public/scans/loafers] [--length 0.3] [--turn 0]
//        [--lite 14000] [--min-opacity 0.12] [--up flip]
//
// Метры. Если скан снят в других единицах, задайте --scale (например 0.01 для сантиметров).
import { statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { readPly, writePly, writeSpz, select, sigmoid } from './lib/splat-io.mjs';
import { prepShoes, lighten } from './lib/prep-shoes.mjs';

const args = process.argv.slice(2);
if (!args.length || args.includes('-h') || args.includes('--help')) {
  console.log('usage: node tools/prep-scan.mjs input.ply [--out path/name] [--radius 0.55] [--height 2.05] [--min-opacity 0.1] [--voxel 0.04] [--min-neighbours 6] [--up auto|y|-y|z|-z] [--scale 1] [--floor-cut 0.015]\n       node tools/prep-scan.mjs input.ply --shoes [--out path/name] [--length 0.3] [--turn 0] [--lite 14000] [--min-opacity 0.12] [--up flip]');
  process.exit(args.length ? 0 : 1);
}
const input = args[0];
const opt = (name, def) => { const i = args.indexOf(`--${name}`); return i > 0 ? args[i + 1] : def; };
const R = Number(opt('radius', 0.55));
const H = Number(opt('height', 2.05));
const MIN_OP = Number(opt('min-opacity', 0.1));
const VOXEL = Number(opt('voxel', 0.04));
const MIN_NB = Number(opt('min-neighbours', 6));
let UP = opt('up', 'auto');
const SCALE = Number(opt('scale', 1));
const FLOOR_CUT = Number(opt('floor-cut', 0.015));
const out = opt('out', join(dirname(input), basename(input).replace(/\.ply$/i, '') + '-prep'));

const MB = (b) => (b / 1048576).toFixed(2);
const pct = (arr, p) => { const a = Float32Array.from(arr).sort(); return a.length ? a[Math.min(a.length - 1, Math.max(0, Math.floor(p * (a.length - 1))))] : 0; };

const t0 = Date.now();
let s = readPly(input);
const inBytes = statSync(input).size;
const restCount = Object.keys(s.rest).length;
const inCount = s.count;
console.log(`вход: ${input}`);
console.log(`  сплатов ${s.count.toLocaleString('ru')}, ${MB(inBytes)} МБ, коэффициентов f_rest на сплат: ${restCount}${s.extra.length ? `, прочие поля: ${s.extra.join(' ')}` : ''}`);

if (args.includes('--shoes')) {
  try { shoes(); } catch (e) { console.error(`  НЕ ВЫШЛО: ${e.message}`); process.exit(1); }
  process.exit(0);
}

function shoes() {
  const number = (name, def) => { const v = Number(opt(name, def)); if (!Number.isFinite(v)) throw new Error(`--${name}: нужно число`); return v; };
  const r = prepShoes(s, {
    length: number('length', 0.3) || null, turn: number('turn', 0), minOpacity: number('min-opacity', 0.12), up: args.includes('--up') ? opt('up') : null,
    note: (t) => console.warn(`  ВНИМАНИЕ: ${t}`),
  });
  for (const [what, text] of r.steps) console.log(`  ${what}: ${text}`);
  console.log('удалено:');
  for (const [what, n] of Object.entries(r.removed)) console.log(`  ${what}: ${n.toLocaleString('ru')}`);
  if (restCount) console.log(`  f_rest: ${restCount} чисел на сплат выброшено`);
  const lite = lighten(r.splats, number('lite', 14000));
  const ply = writePly(`${out}.ply`, r.splats), spz = writeSpz(`${out}.spz`, r.splats), light = writeSpz(`${out}-lite.spz`, lite);
  console.log('итог:');
  console.log(`  сплатов: ${inCount.toLocaleString('ru')} → ${r.splats.count.toLocaleString('ru')}, в лёгкой версии ${lite.count.toLocaleString('ru')}`);
  console.log(`  ${out}.ply: ${MB(inBytes)} МБ → ${MB(ply)} МБ`);
  console.log(`  ${out}.spz: ${MB(spz)} МБ (в config.json — "url")`);
  console.log(`  ${out}-lite.spz: ${MB(light)} МБ (в config.json — "preview")`);
  console.log(`  (${((Date.now() - t0) / 1000).toFixed(1)} с)`);
}

// ---- 1. scale and up axis ----
if (SCALE !== 1) {
  for (let i = 0; i < s.count; i++) { s.x[i] *= SCALE; s.y[i] *= SCALE; s.z[i] *= SCALE; }
  const ls = Math.log(SCALE);
  for (const c of s.scale) for (let i = 0; i < s.count; i++) c[i] += ls;
}
// --up auto: of the two ends of the body along Y, the bottom is the one with more around it —
// the floor patch the person stood on, or at least two feet apart against one head.
if (UP === 'auto') {
  const op = [];
  for (let i = 0; i < s.count; i++) if (sigmoid(s.opacity[i]) >= 0.3) op.push(i);
  const ox = pct(op.map((i) => s.x[i]), 0.5), oz = pct(op.map((i) => s.z[i]), 0.5);
  const col = op.filter((i) => Math.hypot(s.x[i] - ox, s.z[i] - oz) < R * 1.5);
  const ys = col.map((i) => s.y[i]);
  const lo = pct(ys, 0.01), hi = pct(ys, 0.99), band = (hi - lo) * 0.06;
  const weight = (a, b) => {
    let w = 0;
    for (const i of op) if (s.y[i] >= a && s.y[i] <= b) w += Math.min(Math.hypot(s.x[i] - ox, s.z[i] - oz), R * 3);
    return w;
  };
  const wLo = weight(lo, lo + band), wHi = weight(hi - band, hi);
  UP = wLo >= wHi ? 'y' : '-y';
  const sure = Math.max(wLo, wHi) / Math.max(1e-9, Math.min(wLo, wHi));
  console.log(`  верх: ${UP === 'y' ? '+Y' : '−Y (ось Y в файле смотрит вниз, переворачиваю)'}, определено по полу и ступням` +
    (sure < 1.3 ? ' — неуверенно: если фигура выйдет вверх ногами, задайте --up y или --up -y' : ''));
}
const turn = { y: null, '-y': [0, 1, 0, 0], z: [Math.SQRT1_2, -Math.SQRT1_2, 0, 0], '-z': [Math.SQRT1_2, Math.SQRT1_2, 0, 0] }[UP];
if (turn === undefined) { console.error(`--up: ожидается auto, y, -y, z или -z, а не ${UP}`); process.exit(1); }
if (turn) {
  const [rw, rx, ry, rz] = turn;
  for (let i = 0; i < s.count; i++) {
    // point: rotate about X
    const y = s.y[i], z = s.z[i];
    if (UP === '-y') { s.y[i] = -y; s.z[i] = -z; } else if (UP === 'z') { s.y[i] = z; s.z[i] = -y; } else { s.y[i] = -z; s.z[i] = y; }
    // orientation: r * q
    const w = s.rot[0][i], x = s.rot[1][i], qy = s.rot[2][i], qz = s.rot[3][i];
    s.rot[0][i] = rw * w - rx * x - ry * qy - rz * qz;
    s.rot[1][i] = rw * x + rx * w + ry * qz - rz * qy;
    s.rot[2][i] = rw * qy - rx * qz + ry * w + rz * x;
    s.rot[3][i] = rw * qz + rx * qy - ry * x + rz * w;
  }
}

// ---- 2. where the body stands: centre line and feet ----
const opaque = [];
for (let i = 0; i < s.count; i++) if (sigmoid(s.opacity[i]) >= Math.max(MIN_OP, 0.3)) opaque.push(i);
let cx = pct(opaque.map((i) => s.x[i]), 0.5), cz = pct(opaque.map((i) => s.z[i]), 0.5);
{
  // refine on what stands near that line
  const near = opaque.filter((i) => Math.hypot(s.x[i] - cx, s.z[i] - cz) < R * 1.5);
  if (near.length > 50) { cx = pct(near.map((i) => s.x[i]), 0.5); cz = pct(near.map((i) => s.z[i]), 0.5); }
}
const inCyl = (i) => Math.hypot(s.x[i] - cx, s.z[i] - cz) <= R;
const feet0 = pct(opaque.filter(inCyl).map((i) => s.y[i]), 0.005);

// ---- 3. crop to the cylinder ----
const steps = [];
const keep1 = new Uint8Array(s.count);
for (let i = 0; i < s.count; i++) keep1[i] = inCyl(i) && s.y[i] <= feet0 + H ? 1 : 0;
let n0 = s.count;
s = select(s, keep1);
steps.push([`цилиндр r = ${R} м, h = ${H} м`, n0 - s.count]);
// the patch of floor the person stood on (it would show as a grey disc on the rug)
const keepF = new Uint8Array(s.count);
for (let i = 0; i < s.count; i++) keepF[i] = s.y[i] >= feet0 + FLOOR_CUT ? 1 : 0;
n0 = s.count;
s = select(s, keepF);
steps.push([`пол под ногами (ниже ${FLOOR_CUT * 100} см)`, n0 - s.count]);

// ---- 4. semi-transparent splats ----
const keep2 = new Uint8Array(s.count);
for (let i = 0; i < s.count; i++) keep2[i] = sigmoid(s.opacity[i]) >= MIN_OP ? 1 : 0;
n0 = s.count;
s = select(s, keep2);
steps.push([`прозрачность < ${MIN_OP}`, n0 - s.count]);

// ---- 5. floaters: sparse voxels, then everything not attached to the body ----
{
  const key = (a, b, c) => `${a},${b},${c}`;
  const cell = (i) => [Math.floor(s.x[i] / VOXEL), Math.floor(s.y[i] / VOXEL), Math.floor(s.z[i] / VOXEL)];
  const grid = new Map();
  const cells = [];
  for (let i = 0; i < s.count; i++) { const c = cell(i); cells.push(c); const k = key(...c); grid.set(k, (grid.get(k) || 0) + 1); }
  const around = (c) => { let n = 0; for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let d = -1; d <= 1; d++) n += grid.get(key(c[0] + a, c[1] + b, c[2] + d)) || 0; return n; };
  const keep3 = new Uint8Array(s.count);
  for (let i = 0; i < s.count; i++) keep3[i] = around(cells[i]) >= MIN_NB ? 1 : 0;
  // connected pieces of the remaining voxels (26 neighbours); keep the body and anything sizeable
  const occ = new Map();
  for (let i = 0; i < s.count; i++) if (keep3[i]) { const k = key(...cells[i]); occ.set(k, (occ.get(k) || 0) + 1); }
  const comp = new Map();
  const sizes = [];
  for (const start of occ.keys()) {
    if (comp.has(start)) continue;
    const id = sizes.length; let size = 0;
    const stack = [start]; comp.set(start, id);
    while (stack.length) {
      const k = stack.pop(); size += occ.get(k);
      const [a, b, c] = k.split(',').map(Number);
      for (let da = -1; da <= 1; da++) for (let db = -1; db <= 1; db++) for (let dc = -1; dc <= 1; dc++) {
        const nk = key(a + da, b + db, c + dc);
        if (occ.has(nk) && !comp.has(nk)) { comp.set(nk, id); stack.push(nk); }
      }
    }
    sizes.push(size);
  }
  const biggest = sizes.reduce((m, v) => Math.max(m, v), 0);
  let lone = 0, pieces = 0;
  for (let i = 0; i < s.count; i++) {
    if (!keep3[i]) { lone++; continue; }
    if (sizes[comp.get(key(...cells[i]))] < biggest * 0.15) { keep3[i] = 0; pieces++; }
  }
  n0 = s.count;
  s = select(s, keep3);
  steps.push([`одиночные плавуны (меньше ${MIN_NB} соседей в ${VOXEL * 100} см)`, lone]);
  steps.push([`оторванные облачка (${sizes.length - 1} шт.)`, pieces]);
}

// ---- 6. centre (0, 0), feet at y = 0 ----
{
  const op = [];
  for (let i = 0; i < s.count; i++) if (sigmoid(s.opacity[i]) >= 0.3) op.push(i);
  const xs = op.map((i) => s.x[i]), zs = op.map((i) => s.z[i]);
  const mx = (pct(xs, 0.02) + pct(xs, 0.98)) / 2, mz = (pct(zs, 0.02) + pct(zs, 0.98)) / 2;
  const feet = pct(op.map((i) => s.y[i]), 0.002);
  for (let i = 0; i < s.count; i++) { s.x[i] -= mx; s.y[i] -= feet; s.z[i] -= mz; }
  const top = pct(op.map((i) => s.y[i] - 0), 0.998);
  console.log(`  тело: высота ${top.toFixed(2)} м, ширина ${(pct(xs, 0.98) - pct(xs, 0.02)).toFixed(2)} м, глубина ${(pct(zs, 0.98) - pct(zs, 0.02)).toFixed(2)} м`);
  if (top < 1.0 || top > 2.4) console.warn(`  ВНИМАНИЕ: высота ${top.toFixed(2)} м странная для человека — проверьте --up и --scale`);
}

// ---- 7. write ----
const plyBytes = writePly(`${out}.ply`, s);
const spzBytes = writeSpz(`${out}.spz`, s);
console.log('удалено:');
for (const [what, n] of steps) console.log(`  ${what}: ${n.toLocaleString('ru')}`);
if (restCount) console.log(`  f_rest: ${restCount} чисел на сплат выброшено`);
console.log('итог:');
console.log(`  сплатов: ${inCount.toLocaleString('ru')} → ${s.count.toLocaleString('ru')}`);
console.log(`  ${out}.ply: ${MB(inBytes)} МБ → ${MB(plyBytes)} МБ`);
console.log(`  ${out}.spz: ${MB(spzBytes)} МБ`);
console.log(`  (${((Date.now() - t0) / 1000).toFixed(1)} с)`);
