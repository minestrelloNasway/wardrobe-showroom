#!/usr/bin/env node
// Синтетический скан пары на полу для проверки prep-scan --shoes, пока нет настоящего: кожаные туфли,
// стоят неровно (одна чуть впереди и развёрнута), под ними пол с тенью, рядом чужая коробка и мячик,
// дымка у пола, плавуны, отражение под глянцевым полом. Всё наклонено и в «чужом» масштабе, как из телефона.
//
//   node tools/make-test-shoes.mjs out.ply [--seed 1] [--touching] [--dark] [--colour коричневый|чёрный|белый]
// testShoes() отдаёт и метки (что каждый сплат на самом деле): по ним считает tools/check-prep-shoes.mjs.
import { writePly, SH_C0, logit } from './lib/splat-io.mjs';
import { meshUpper, meshSole, finish, PAIR } from './lib/shoe-form.mjs';
import { transform } from './lib/prep-shoes.mjs';

export const KIND = { floor: 0, sole: 1, upper: 2, box: 3, haze: 4, floater: 5, mirror: 6 };
const COLOURS = { коричневый: [[0.36, 0.21, 0.12], [0.62, 0.52, 0.40]], чёрный: [[0.17, 0.16, 0.155], [0.21, 0.20, 0.19]], белый: [[0.84, 0.82, 0.78], [0.9, 0.89, 0.86]] };

export function testShoes({ seed = 1, touching = false, dark = false, colour = 'коричневый' } = {}) {
  let a = seed * 7919;
  const rnd = () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-9)) * Math.cos(2 * Math.PI * rnd());
  const S = { x: [], y: [], z: [], c: [], op: [], sc: [], q: [], kind: [] };
  const add = (kind, p, n, rgb, { size = 0.004, thick = 0.0008, opacity = 0.96, noise = 0.05 } = {}) => {
    const j = 1 + gauss() * noise, w = 1 + n[2], l = Math.hypot(w, n[1], n[0]) || 1, q = n[2] < -0.9999 ? [0, 1, 0, 0] : [w / l, -n[1] / l, n[0] / l, 0]; // +z to the normal
    S.x.push(p[0]); S.y.push(p[1]); S.z.push(p[2]); S.c.push(rgb.map((v) => Math.min(1, Math.max(0, v * j)))); S.op.push(opacity); S.kind.push(kind);
    const t = size * (0.7 + rnd() * 0.6); S.sc.push([t, t * (0.6 + rnd() * 0.5), thick]);
    const h = (rnd() * Math.PI) / 2, c = Math.cos(h), s = Math.sin(h); S.q.push([q[0] * c - q[3] * s, q[1] * c + q[2] * s, q[2] * c - q[1] * s, q[3] * c + q[0] * s]);
  };
  const scatter = (mesh, n, put) => { // evenly over the triangles
    const { pos, index, normal, open } = mesh, sum = []; let total = 0;
    const P = (i) => pos.slice(i * 3, i * 3 + 3);
    for (let t = 0; t < index.length; t += 3) { const [p, q, r] = [P(index[t]), P(index[t + 1]), P(index[t + 2])], u = q.map((v, k) => v - p[k]), w = r.map((v, k) => v - p[k]); total += Math.hypot(u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]) / 2; sum.push(total); }
    for (let i = 0; i < n; i++) {
      const r = rnd() * total; let lo = 0, hi = sum.length - 1; while (lo < hi) { const m = (lo + hi) >> 1; if (sum[m] < r) lo = m + 1; else hi = m; }
      let u = rnd(), w = rnd(); if (u + w > 1) { u = 1 - u; w = 1 - w; }
      const v = [index[lo * 3], index[lo * 3 + 1], index[lo * 3 + 2]], k = [1 - u - w, u, w], mix = (arr, d) => arr.reduce((s0, _, q) => s0, 0) || [0, 1, 2].slice(0, d).map((c) => v.reduce((s0, id, q) => s0 + arr[id * d + c] * k[q], 0));
      put(mix(pos, 3), mix(normal, 3), v.reduce((s0, id, q) => s0 + open[id] * k[q], 0));
    }
  };
  const upper = finish(meshUpper(0.005), 2), sole = finish(meshSole(), 1), [leather, rubber] = COLOURS[colour];
  // the two shoes as someone left them
  const gap = touching ? 0.047 : PAIR.gap + 0.012, feet = [{ s: -1, x: -gap, z: 0.012, a: -0.05 }, { s: 1, x: gap, z: -0.014, a: touching ? 0.0 : 0.16 }];
  const footprint = [];
  for (const f of feet) {
    const place = ([x, y, z]) => { x *= -f.s; const c = Math.cos(f.a), d = Math.sin(f.a); return [x * c + z * d + f.x, y, z * c - x * d + f.z]; };
    const turn = ([x, y, z]) => { x *= -f.s; const c = Math.cos(f.a), d = Math.sin(f.a), l = Math.hypot(x, y, z) || 1; return [(x * c + z * d) / l, y / l, (z * c - x * d) / l]; };
    scatter(upper, 34000, (p, n, o) => { if (p[1] < 0.019) return; const inside = o < 0.45 ? 0.55 : 1; add(KIND.upper, place(p), turn(n), leather.map((v) => v * (0.45 + 0.6 * o) * inside * (0.85 + 0.25 * Math.max(0, n[1])))); });
    scatter(sole, 15000, (p, n, o) => { if (n[1] < -0.6) return; /* the camera never sees the underside */ const q = place(p); footprint.push(q); add(KIND.sole, q, turn(n), rubber.map((v) => v * (0.5 + 0.55 * o)), { size: 0.003 }); });
  }
  // the floor: boards of slightly different tone, a soft shadow round the soles, nothing where the shoes stand
  const cells = new Set(footprint.map(([x, , z]) => `${Math.floor(x / 0.006)},${Math.floor(z / 0.006)}`));
  const under = (x, z) => { let k = 0; for (const s of [-1, 1]) { const f = feet[(s + 1) / 2], c = Math.cos(f.a), d = Math.sin(f.a), dx = x - f.x, dz = z - f.z, u = (dx * c - dz * d) / 0.05, w = (dx * d + dz * c) / 0.152; k = Math.max(k, 1 - Math.max(0, Math.hypot(u, w) - 0.92) * 3); } return Math.max(0, k); };
  const base = dark ? [0.17, 0.12, 0.085] : [0.55, 0.44, 0.33];
  for (let i = 0; i < 110000; i++) {
    const x = (rnd() - 0.5) * 1.7, z = (rnd() - 0.5) * 1.5, k = under(x, z);
    if (k > 0.985 && !cells.has(`${Math.floor(x / 0.006)},${Math.floor(z / 0.006)}`)) continue;
    const board = Math.floor((x + 5) / 0.12), tone = 0.88 + 0.22 * (((board * 7919) % 13) / 13), y = gauss() * 0.0012 + 0.002 * Math.sin(x * 4) * Math.cos(z * 3);
    add(KIND.floor, [x, y, z], [gauss() * 0.06, 1, gauss() * 0.06].map((v, _, q) => v / Math.hypot(...q)), base.map((v) => v * tone * (1 - 0.62 * k)), { size: 0.007, thick: 0.001 });
  }
  // a shoe box beside them and a ball
  for (let i = 0; i < 16000; i++) { const f = Math.floor(rnd() * 5), u = rnd() - 0.5, v = rnd() - 0.5, w = [0.2, 0.12, 0.33], q = f === 0 ? [u, 0.5, v] : f < 3 ? [f === 1 ? 0.5 : -0.5, u, v] : [u, v, f === 3 ? 0.5 : -0.5], n = f === 0 ? [0, 1, 0] : f < 3 ? [f === 1 ? 1 : -1, 0, 0] : [0, 0, f === 3 ? 1 : -1]; add(KIND.box, [q[0] * w[0] + 0.42, (q[1] + 0.5) * w[1], q[2] * w[2] - 0.16], n, [0.72, 0.36, 0.16], { size: 0.006 }); }
  for (let i = 0; i < 5000; i++) { const u = rnd() * 2 - 1, t = rnd() * 6.283, c = Math.sqrt(1 - u * u), n = [c * Math.cos(t), u, c * Math.sin(t)]; add(KIND.box, [n[0] * 0.034 - 0.33, n[1] * 0.034 + 0.034, n[2] * 0.034 + 0.2], n, [0.75, 0.8, 0.2]); }
  for (let i = 0; i < 9000; i++) add(KIND.haze, [gauss() * 0.4, Math.abs(gauss()) * 0.06, gauss() * 0.35], [0, 1, 0], [0.6, 0.55, 0.5], { size: 0.03, thick: 0.02, opacity: 0.02 + rnd() * 0.07 });
  for (let i = 0; i < 700; i++) add(KIND.floater, [(rnd() - 0.5) * 1.4, 0.03 + rnd() * 0.7, (rnd() - 0.5) * 1.3], [0, 0, 1], [rnd(), rnd(), rnd()], { size: 0.012, thick: 0.008, opacity: 0.3 + rnd() * 0.6 });
  const shoesN = S.kind.length; // the glossy floor's mirror image, thinner and darker
  for (let i = 0; i < shoesN; i++) if ((S.kind[i] === KIND.upper || S.kind[i] === KIND.sole) && rnd() < 0.22) { S.x.push(S.x[i] + gauss() * 0.003); S.y.push(-S.y[i] - 0.004); S.z.push(S.z[i] + gauss() * 0.003); S.c.push(S.c[i].map((v) => v * 0.6)); S.op.push(0.25 + rnd() * 0.25); S.sc.push([0.006, 0.005, 0.003]); S.q.push([1, 0, 0, 0]); S.kind.push(KIND.mirror); }

  const n = S.x.length, order = Array.from({ length: n }, (_, i) => i); for (let i = n - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; }
  const col = (f) => Float32Array.from(order, f), s = {
    count: n, x: col((i) => S.x[i]), y: col((i) => S.y[i]), z: col((i) => S.z[i]), dc: [0, 1, 2].map((c) => col((i) => (S.c[i][c] - 0.5) / SH_C0)),
    opacity: col((i) => logit(Math.min(0.995, S.op[i]))), scale: [0, 1, 2].map((c) => col((i) => Math.log(S.sc[i][c]))), rot: [0, 1, 2, 3].map((c) => col((i) => S.q[i][c])),
    rest: Object.fromEntries(Array.from({ length: 45 }, (_, k) => [`f_rest_${k}`, new Float32Array(n).map(() => gauss() * 0.02)])), extra: [],
  };
  // as a phone leaves it: turned, tilted, moved, in its own units
  const e = [2.6 + rnd() * 0.7, rnd() * 6.283, 0.3 * (rnd() - 0.3)], q = (ax, t) => [Math.cos(t / 2), ...ax.map((v) => v * Math.sin(t / 2))];
  transform(s, { q: q([0, 1, 0], e[1]) }); transform(s, { q: q([1, 0, 0], e[0]) }); transform(s, { q: q([0, 0, 1], e[2]), move: [0.7, -1.3, 2.1], scale: 0.45 + rnd() * 2.4 });
  return { splats: s, labels: Uint8Array.from(order, (i) => S.kind[i]) };
}

if (process.argv[1]?.endsWith('make-test-shoes.mjs')) {
  const args = process.argv.slice(2), opt = (n, d) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : d; }, out = args[0] && !args[0].startsWith('--') ? args[0] : 'shoes-test-raw.ply';
  const { splats } = testShoes({ seed: Number(opt('seed', 1)), touching: args.includes('--touching'), dark: args.includes('--dark'), colour: opt('colour', 'коричневый') });
  const bytes = writePly(out, splats, { withRest: true });
  console.log(`${out}: ${splats.count.toLocaleString('ru')} сплатов, ${(bytes / 1048576).toFixed(1)} МБ`);
}
