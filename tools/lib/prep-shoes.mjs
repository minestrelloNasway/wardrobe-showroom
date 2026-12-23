// Пара обуви, снятая на полу: находит плоскость пола и пару на ней, убирает всё остальное.
// Подошвы не режутся по высоте: пол узнаётся по трём признакам сразу (лежит у самой плоскости,
// плоский сплат смотрит вверх, цвет пола или тени на нём), остальное у подошвы остаётся.
import { select, sigmoid, logit } from './splat-io.mjs';

const pct = (arr, p) => { const a = Float32Array.from(arr).sort(); return a.length ? a[Math.min(a.length - 1, Math.max(0, Math.round(p * (a.length - 1))))] : 0; };
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a) => { const l = Math.hypot(...a) || 1; return a.map((v) => v / l); };
function random(seed) { return () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

/** Eigenvectors of a symmetric 3x3 [xx, xy, xz, yy, yz, zz] (Jacobi): [[value, vector], ...], largest first. */
export function eigen3([xx, xy, xz, yy, yz, zz]) {
  const a = [[xx, xy, xz], [xy, yy, yz], [xz, yz, zz]], v = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (let sweep = 0; sweep < 12; sweep++) {
    for (const [p, q] of [[0, 1], [0, 2], [1, 2]]) {
      if (Math.abs(a[p][q]) < 1e-18) continue;
      const th = (a[q][q] - a[p][p]) / (2 * a[p][q]), t = Math.sign(th || 1) / (Math.abs(th) + Math.sqrt(th * th + 1)), c = 1 / Math.sqrt(t * t + 1), s = t * c;
      for (let k = 0; k < 3; k++) { const x = a[k][p], y = a[k][q]; a[k][p] = c * x - s * y; a[k][q] = s * x + c * y; }
      for (let k = 0; k < 3; k++) { const x = a[p][k], y = a[q][k]; a[p][k] = c * x - s * y; a[q][k] = s * x + c * y; }
      for (let k = 0; k < 3; k++) { const x = v[k][p], y = v[k][q]; v[k][p] = c * x - s * y; v[k][q] = s * x + c * y; }
    }
  }
  return [0, 1, 2].map((k) => [a[k][k], [v[0][k], v[1][k], v[2][k]]]).sort((p, q) => q[0] - p[0]);
}

/** Rotation taking unit vector a to b, as a quaternion [w, x, y, z]. */
function between(a, b) {
  const d = dot(a, b);
  if (d < -0.99999) { const p = unit(cross(a, Math.abs(a[0]) < 0.9 ? [1, 0, 0] : [0, 0, 1])); return [0, ...p]; }
  const c = cross(a, b), w = 1 + d, l = Math.hypot(w, ...c);
  return [w / l, c[0] / l, c[1] / l, c[2] / l];
}
const mul = ([aw, ax, ay, az], [bw, bx, by, bz]) => [aw * bw - ax * bx - ay * by - az * bz, aw * bx + ax * bw + ay * bz - az * by, aw * by - ax * bz + ay * bw + az * bx, aw * bz + ax * by - ay * bx + az * bw];
const turnBy = ([w, x, y, z], p) => { const t = cross([x, y, z], p).map((v) => 2 * v), u = cross([x, y, z], t); return p.map((v, k) => v + w * t[k] + u[k]); };

/** Turns, then moves, then scales the whole cloud in place. */
export function transform(s, { q = [1, 0, 0, 0], move = [0, 0, 0], scale = 1 }) {
  for (let i = 0; i < s.count; i++) {
    const p = turnBy(q, [s.x[i], s.y[i], s.z[i]]);
    s.x[i] = (p[0] + move[0]) * scale; s.y[i] = (p[1] + move[1]) * scale; s.z[i] = (p[2] + move[2]) * scale;
    const r = mul(q, [s.rot[0][i], s.rot[1][i], s.rot[2][i], s.rot[3][i]]);
    for (let k = 0; k < 4; k++) s.rot[k][i] = r[k];
  }
  if (scale !== 1) for (const c of s.scale) for (let i = 0; i < s.count; i++) c[i] += Math.log(scale);
}

/** The direction a flat splat faces (its thinnest axis), and how flat it is (0 a ball .. 1 a sheet). */
function facing(s, i) {
  const e = [s.scale[0][i], s.scale[1][i], s.scale[2][i]], k = e.indexOf(Math.min(...e)), rest = e.filter((_, j) => j !== k);
  const l = Math.hypot(s.rot[0][i], s.rot[1][i], s.rot[2][i], s.rot[3][i]) || 1;
  const n = turnBy([s.rot[0][i] / l, s.rot[1][i] / l, s.rot[2][i] / l, s.rot[3][i] / l], [0, 1, 2].map((j) => (j === k ? 1 : 0)));
  return [n, 1 - Math.exp(e[k] - Math.min(...rest))];
}

/** The largest plane among the opaque splats: { n, d } with n·p = d, n towards the side that stands on it. */
function findFloor(s, solid, size, rnd) {
  const pick = solid.length > 24000 ? Array.from({ length: 24000 }, () => solid[Math.floor(rnd() * solid.length)]) : solid;
  const P = (i) => [s.x[i], s.y[i], s.z[i]];
  let best = null, tol = size * 0.008;
  for (let t = 0; t < 400; t++) {
    const [a, b, c] = [0, 0, 0].map(() => P(pick[Math.floor(rnd() * pick.length)]));
    const n = cross(b.map((v, k) => v - a[k]), c.map((v, k) => v - a[k])), l = Math.hypot(...n);
    if (l < size * size * 0.005) continue; // too close together, or in a line
    const u = n.map((v) => v / l), d = dot(u, a);
    let hits = 0;
    for (let k = t % 3; k < pick.length; k += 3) if (Math.abs(dot(u, P(pick[k])) - d) < tol) hits++;
    if (!best || hits > best.hits) best = { n: u, d, hits };
  }
  // settle it: a least-squares plane through what lies near, three times, closer each time
  for (const k of [1, 0.6, 0.4]) {
    const near = pick.filter((i) => Math.abs(dot(best.n, P(i)) - best.d) < tol * k);
    const m = [0, 0, 0]; for (const i of near) P(i).forEach((v, q) => { m[q] += v / near.length; });
    const c = [0, 0, 0, 0, 0, 0];
    for (const i of near) { const [x, y, z] = P(i).map((v, q) => v - m[q]); c[0] += x * x; c[1] += x * y; c[2] += x * z; c[3] += y * y; c[4] += y * z; c[5] += z * z; }
    let n = eigen3(c)[2][1];
    if (dot(n, best.n) < 0) n = n.map((v) => -v);
    best = { n, d: dot(n, m), hits: near.length };
  }
  // up is where things stand: a glossy floor also shows them mirrored below it, but thinner
  let up = 0, down = 0;
  for (const i of pick) { const h = dot(best.n, P(i)) - best.d, w = sigmoid(s.opacity[i]) ** 2; if (h > tol * 2) up += w; else if (h < -tol * 2) down += w; }
  if (down > up) best = { ...best, n: best.n.map((v) => -v), d: -best.d };
  return { ...best, share: best.hits / pick.length, sure: Math.max(up, down) / Math.max(1e-9, Math.min(up, down)) };
}

/** Connected pieces of the splats `ids` in cubes of `cell` (26 neighbours): arrays of ids, largest first. */
function pieces(s, ids, cell) {
  const grid = new Map(), key = (a, b, c) => (a + 2048) * 16777216 + (b + 2048) * 4096 + (c + 2048);
  for (const i of ids) { const k = key(Math.floor(s.x[i] / cell), Math.floor(s.y[i] / cell), Math.floor(s.z[i] / cell)); if (grid.has(k)) grid.get(k).push(i); else grid.set(k, [i]); }
  for (const [k, v] of grid) if (v.length < 2) grid.delete(k); // a lone splat joins nothing
  const out = [], seen = new Set();
  for (const start of grid.keys()) {
    if (seen.has(start)) continue;
    const list = [], stack = [start]; seen.add(start);
    while (stack.length) {
      const k = stack.pop(); for (const i of grid.get(k)) list.push(i);
      for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let c = -1; c <= 1; c++) { const m = k + a * 16777216 + b * 4096 + c; if (!seen.has(m) && grid.has(m)) { seen.add(m); stack.push(m); } }
    }
    out.push(list);
  }
  return out.sort((a, b) => b.length - a.length);
}

/** Size of a piece on the floor: middle, long axis, length, width, height. */
function shape(s, ids) {
  const mx = pct(ids.map((i) => s.x[i]), 0.5), mz = pct(ids.map((i) => s.z[i]), 0.5);
  let xx = 0, xz = 0, zz = 0;
  for (const i of ids) { const x = s.x[i] - mx, z = s.z[i] - mz; xx += x * x; xz += x * z; zz += z * z; }
  const a = 0.5 * Math.atan2(2 * xz, zz - xx), ax = [Math.sin(a), Math.cos(a)]; // the long axis on the floor
  const along = ids.map((i) => s.x[i] * ax[0] + s.z[i] * ax[1]), across = ids.map((i) => s.x[i] * ax[1] - s.z[i] * ax[0]);
  const range = (v) => [pct(v, 0.005), pct(v, 0.995)], l = range(along), w = range(across);
  return { ids, ax, l, w, length: l[1] - l[0], width: w[1] - w[0], height: pct(ids.map((i) => s.y[i]), 0.995), x: mx, z: mz, along, across };
}

/** Which pieces are the shoes: the two most alike standing close together, else the one likeliest piece. */
function findPair(s, list, note) {
  const big = list.filter((p) => p.length > list[0].length * 0.05).slice(0, 12).map((p) => shape(s, p)).filter((p) => p.width > 0 && p.height > 0);
  const like = (a, b) => Math.min(a, b) / Math.max(a, b);
  let best = null;
  big.forEach((a, i) => big.slice(i + 1).forEach((b) => {
    const len = Math.max(a.length, b.length), gap = Math.hypot(a.x - b.x, a.z - b.z) / len;
    const slim = Math.min(a.length / a.width, b.length / b.width); // a shoe is two or three times as long as wide
    if (gap > 1.7 || slim < 1.9) return;
    const score = like(a.ids.length, b.ids.length) * like(a.length, b.length) ** 2 * like(a.width, b.width) * like(a.height, b.height) ** 2 / (0.6 + gap) * Math.min(a.ids.length, b.ids.length) ** 0.3;
    const alike = like(a.length, b.length) * like(a.height, b.height) * like(a.width, b.width);
    if (alike > 0.45 && (!best || score > best.score)) best = { score, shoes: [a, b] };
  }));
  if (best) return best.shoes;
  // touching shoes make one piece; or there is a single shoe
  note('две отдельные туфли не нашлись: беру один предмет (пара стоит вплотную или туфля одна)');
  // the big one in the middle of the scan; not a box, which fills its rectangle on the floor to the corners
  const mx = pct(big.flatMap((p) => p.ids).map((i) => s.x[i]), 0.5), mz = pct(big.flatMap((p) => p.ids).map((i) => s.z[i]), 0.5);
  const worth = (p) => {
    const N = 14, cells = new Set();
    p.ids.forEach((i, k) => { const u = (p.along[k] - p.l[0]) / p.length, v = (p.across[k] - p.w[0]) / p.width; if (u >= 0 && u < 1 && v >= 0 && v < 1) cells.add(Math.floor(u * N) * N + Math.floor(v * N)); });
    let corners = 0; for (const u of [0, 1, N - 2, N - 1]) for (const v of [0, 1, N - 2, N - 1]) corners += cells.has(u * N + v) / 16;
    return p.ids.length * Math.exp(-Math.hypot(p.x - mx, p.z - mz) / p.length) * (corners > 0.8 ? 0.1 : 1);
  };
  return [big.reduce((a, b) => (worth(b) > worth(a) ? b : a))];
}

/**
 * The whole preparation. `s` is changed; returns { splats, kept, report }.
 * length: how long a shoe should be, metres (null keeps the file's size). turn: extra degrees about the vertical.
 */
export function prepShoes(s, { length = 0.3, minOpacity = 0.12, turn = 0, up = null, note = () => {} } = {}) {
  const rnd = random(7), steps = [], ids0 = Array.from({ length: s.count }, (_, i) => i);
  const op = Float32Array.from(s.opacity, sigmoid);
  let solid = ids0.filter((i) => op[i] >= 0.35);
  if (solid.length < 500) solid = ids0.filter((i) => op[i] >= minOpacity);
  const span = [s.x, s.y, s.z].map((c) => { const v = solid.map((i) => c[i]); return pct(v, 0.97) - pct(v, 0.03); });
  const floor = findFloor(s, solid, Math.hypot(...span), rnd);
  if (up === 'flip') { floor.n = floor.n.map((v) => -v); floor.d = -floor.d; }
  const tilt = (Math.acos(Math.min(1, Math.abs(floor.n[1]))) * 180) / Math.PI;
  steps.push(['пол', `наклон к оси Y файла ${tilt.toFixed(1)}°, на нём ${Math.round(floor.share * 100)} % сплатов`]);
  if (floor.sure < 1.5) note('верх и низ пола похожи: если пара вышла вверх подошвами, добавьте --up flip');
  if (floor.share < 0.12) note('пол почти не виден: проверьте результат глазами');
  transform(s, { q: between(floor.n, [0, 1, 0]) });
  transform(s, { move: [0, -floor.d, 0] });

  // the shoes in the file's own units first, to learn those units; then once more in metres
  let shoes = null, unitSize = 1;
  for (let pass = 0; pass < 2; pass++) {
    const m = pass === 0 ? Math.hypot(...span) / 1.6 : unitSize; // one metre in the file's units (first a guess)
    const above = solid.filter((i) => s.y[i] > 0.014 * m && s.y[i] < 0.6 * m);
    if (above.length < 200) throw new Error('над полом почти ничего нет: это точно пара на полу? Попробуйте --up flip');
    shoes = findPair(s, pieces(s, above, 0.011 * m), pass ? note : () => {});
    const long = shoes.length === 2 ? (shoes[0].length + shoes[1].length) / 2 : shoes[0].length;
    unitSize = long / 0.29; // measured 1.4 cm over the floor, where a shoe is a little shorter
  }
  const m = unitSize;

  // the colour of the floor round the pair
  const flatLow = (i) => Math.abs(s.y[i]) < 0.006 * m;
  const cx = shoes.reduce((a, p) => a + p.x, 0) / shoes.length, cz = shoes.reduce((a, p) => a + p.z, 0) / shoes.length;
  const ring = solid.filter((i) => flatLow(i) && Math.hypot(s.x[i] - cx, s.z[i] - cz) < 0.6 * m);
  const level = ring.length > 50 ? pct(ring.map((i) => s.y[i]), 0.5) : 0;
  const rgb = (i) => [0, 1, 2].map((c) => Math.max(0.004, 0.5 + 0.28209479 * s.dc[c][i]));
  const floorRgb = [0, 1, 2].map((c) => pct(ring.map((i) => rgb(i)[c]), 0.5));
  const spread = Math.max(0.05, pct(ring.map((i) => { const v = rgb(i), k = dot(v, floorRgb) / dot(floorRgb, floorRgb); return Math.hypot(...v.map((a, c) => a - k * floorRgb[c])); }), 0.9) * 1.6);
  const likeFloor = (i) => { const v = rgb(i), k = dot(v, floorRgb) / dot(floorRgb, floorRgb); return k > 0.12 && k < 1.35 && Math.hypot(...v.map((a, c) => a - k * floorRgb[c])) < spread; };

  // the shoes' own ground: a map of 4 mm cells of what stands over the floor, grown by a sole's flare
  const C = 0.004 * m, at = (x, z) => (Math.floor(x / C) + 32768) * 65536 + Math.floor(z / C) + 32768, own = new Set();
  for (const p of shoes) for (const i of p.ids) { const k = at(s.x[i], s.z[i]); for (let a = -3; a <= 3; a++) for (let b = -3; b <= 3; b++) if (a * a + b * b <= 9.5) own.add(k + a * 65536 + b); }
  const inShoes = new Set(shoes.flatMap((p) => p.ids));
  const keep = new Uint8Array(s.count), count = { пол: 0, 'полупрозрачные': 0, 'чужие предметы и плавуны': 0, 'слишком крупные': 0 };
  const maxSigma = Math.log(0.03 * m);
  for (let i = 0; i < s.count; i++) {
    const y = s.y[i] - level;
    if (op[i] < minOpacity) { count['полупрозрачные']++; continue; }
    if (Math.max(s.scale[0][i], s.scale[1][i], s.scale[2][i]) > maxSigma) { count[y < 0.01 * m ? 'пол' : 'слишком крупные']++; continue; }
    if (!own.has(at(s.x[i], s.z[i]))) { count[Math.abs(y) < 0.012 * m ? 'пол' : 'чужие предметы и плавуны']++; continue; }
    if (y < -0.008 * m) { count['пол']++; continue; } // a mirror image in a glossy floor
    if (y < 0.007 * m) {
      const [n, flat] = facing(s, i);
      if ((Math.abs(n[1]) > 0.75 || flat < 0.35) && likeFloor(i)) { count['пол']++; continue; }
    }
    keep[i] = 1;
  }
  // floaters: whatever is not joined to a shoe
  const kept = ids0.filter((i) => keep[i]), joined = new Uint8Array(s.count);
  for (const p of pieces(s, kept, 0.008 * m)) if (p.some((i) => inShoes.has(i)) && p.length > kept.length * 0.01) for (const i of p) joined[i] = 1;
  for (const i of kept) if (!joined[i]) { keep[i] = 0; count['чужие предметы и плавуны']++; }
  // a floater stuck to a shoe: much bigger than the splats round it and of a colour none of them has
  // (a buckle or a print is many small splats alike, so it stays)
  const near = new Map(), R = 0.012 * m, spot = (a, b, c) => ((a + 2048) * 4096 + b + 2048) * 4096 + c + 2048;
  const size = (i) => Math.exp((s.scale[0][i] + s.scale[1][i] + s.scale[2][i] - Math.min(s.scale[0][i], s.scale[1][i], s.scale[2][i])) / 2);
  const left = kept.filter((i) => keep[i]), usual = pct(left.map(size), 0.5), stuck = [];
  for (const i of left) { const k = spot(Math.floor(s.x[i] / R), Math.floor(s.y[i] / R), Math.floor(s.z[i] / R)); if (near.has(k)) near.get(k).push(i); else near.set(k, [i]); }
  for (const i of left) {
    if (size(i) < 1.5 * usual) continue; // most splats, at once
    const [x, y, z] = [s.x[i], s.y[i], s.z[i]].map((v) => Math.floor(v / R)), list = [];
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let c = -1; c <= 1; c++) for (const j of near.get(spot(x + a, y + b, z + c)) ?? []) if (j !== i) list.push(j);
    if (list.length < 12) continue;
    const v = rgb(i), alike = list.filter((j) => Math.hypot(...rgb(j).map((w, c) => w - v[c])) < 0.14).length;
    if (alike < Math.max(2, list.length * 0.04) && size(i) > 1.8 * pct(list.map(size), 0.5)) stuck.push(i);
  }
  for (const i of stuck) { keep[i] = 0; count['чужие предметы и плавуны']++; }

  // toes to +z: along the shoes, towards the lower end (the heel, or the shaft of a boot, stands higher)
  let ax = shoes[0].ax;
  if (shoes[1]) { const b = shoes[1].ax, k = Math.sign(ax[0] * b[0] + ax[1] * b[1]) || 1; ax = [ax[0] + k * b[0], ax[1] + k * b[1]]; } else if (shoes[0].width > shoes[0].length * 0.55 && shoes[0].length < 0.35 * m) note('направление носков у слитной пары определено приблизительно: при нужде задайте --turn');
  const la = Math.hypot(...ax); ax = ax.map((v) => v / la);
  let ends = 0;
  for (const p of shoes) {
    const t = p.ids.map((i) => s.x[i] * ax[0] + s.z[i] * ax[1]), lo = pct(t, 0.01), hi = pct(t, 0.99);
    const topOf = (a, b) => pct(p.ids.filter((_, k) => t[k] >= a && t[k] <= b).map((i) => s.y[i]), 0.95);
    ends += topOf(lo, lo + (hi - lo) * 0.3) - topOf(hi - (hi - lo) * 0.3, hi);
  }
  if (ends < 0) ax = ax.map((v) => -v);
  if (Math.abs(ends) < 0.012 * m) note('носок и пятка почти одной высоты: если пара стоит спиной, добавьте --turn 180');
  const yaw = -Math.atan2(ax[0], ax[1]) + (turn * Math.PI) / 180;
  const out = select(s, keep);
  transform(out, { q: [Math.cos(yaw / 2), 0, Math.sin(yaw / 2), 0] });

  // the pair's own middle at (0, 0), its soles on 0, a shoe as long as it should be
  const sure = Array.from({ length: out.count }, (_, i) => i).filter((i) => sigmoid(out.opacity[i]) >= 0.3);
  const X = sure.map((i) => out.x[i]), Y = sure.map((i) => out.y[i]), Z = sure.map((i) => out.z[i]);
  const long = shoes.reduce((a, p) => { // along each shoe's own axis, soles included
    const c = Math.cos(yaw), d = Math.sin(yaw), px = p.x * c + p.z * d, pz = p.z * c - p.x * d;
    let u = [p.ax[0] * c + p.ax[1] * d, p.ax[1] * c - p.ax[0] * d]; if (u[1] < 0) u = u.map((v) => -v);
    const v = sure.filter((i) => shoes.length < 2 || shoes.every((o) => o === p || (out.x[i] - px) ** 2 <= (out.x[i] - (o.x * c + o.z * d)) ** 2)).map((i) => (out.x[i] - px) * u[0] + (out.z[i] - pz) * u[1]);
    return a + (pct(v, 0.998) - pct(v, 0.002)) / shoes.length;
  }, 0);
  const scale = length ? length / long : 1;
  let sole = pct(Y, 0.004);
  if (Math.abs(sole - level) > 0.012 * m) sole = level;
  transform(out, { move: [-(pct(X, 0.003) + pct(X, 0.997)) / 2, -sole, -(pct(Z, 0.003) + pct(Z, 0.997)) / 2], scale });
  steps.push(['пара', shoes.length === 2 ? 'две отдельные туфли' : 'один предмет']);
  steps.push(['длина туфли', `в файле ${long.toFixed(3)}, ${length ? `масштаб ×${scale.toFixed(3)}, стало ${(length * 100).toFixed(1)} см` : 'масштаб не менялся'}`]);
  const box = [out.x, out.y, out.z].map((c) => { const v = Array.from(c); return pct(v, 0.997) - pct(v, 0.003); });
  steps.push(['пара целиком', `ширина ${(box[0] * 100).toFixed(1)} см, высота ${(box[1] * 100).toFixed(1)} см, глубина ${(box[2] * 100).toFixed(1)} см`]);
  return { splats: out, kept: ids0.filter((i) => keep[i]), steps, removed: count, shoes: shoes.length };
}

/** A light version: neighbouring splats merged into one of the same middle, spread and colour, about `target` in all. */
export function lighten(all, target = 6000) {
  // under the soles there is only what is left of a reflection: few splats, but each would become a flake and lift the pair
  const seen = shown(all), s = select(all, seen.map((v, i) => +(v && all.y[i] > -0.002)));
  if (s.count <= target) return s;
  const group = (cell) => {
    const g = new Map();
    for (let i = 0; i < s.count; i++) {
      // the inside and the outside of a thin upper stay apart: they differ in tone
      const l = 0.5 + 0.28209479 * (s.dc[0][i] + s.dc[1][i] + s.dc[2][i]) / 3, k = ((Math.floor(s.x[i] / cell) + 512) * 1024 + Math.floor(s.y[i] / cell) + 512) * 4096 + (Math.floor(s.z[i] / cell) + 512) * 4 + (l < 0.18 ? 0 : l < 0.45 ? 1 : 2);
      if (g.has(k)) g.get(k).push(i); else g.set(k, [i]);
    }
    return g;
  };
  let lo = 0.0008, hi = 0.03, g = null;
  for (let t = 0; t < 14; t++) { const c = Math.sqrt(lo * hi); g = group(c); if (g.size > target) lo = c; else hi = c; }
  g = group(hi);
  const n = g.size, F = () => new Float32Array(n);
  const o = { count: n, x: F(), y: F(), z: F(), dc: [F(), F(), F()], opacity: F(), scale: [F(), F(), F()], rot: [F(), F(), F(), F()], rest: {}, extra: [] };
  let j = 0;
  for (const ids of g.values()) {
    let W = 0, mass = 0; const mean = [0, 0, 0], c = [0, 0, 0, 0, 0, 0], col = [0, 0, 0];
    const w = ids.map((i) => { const e = [s.scale[0][i], s.scale[1][i], s.scale[2][i]].map(Math.exp).sort((a, b) => b - a); const v = sigmoid(s.opacity[i]) * e[0] * e[1]; mass += v; return v + 1e-12; });
    ids.forEach((i, k) => { W += w[k]; mean[0] += w[k] * s.x[i]; mean[1] += w[k] * s.y[i]; mean[2] += w[k] * s.z[i]; for (let q = 0; q < 3; q++) col[q] += w[k] * s.dc[q][i]; });
    for (let q = 0; q < 3; q++) { mean[q] /= W; col[q] /= W; }
    ids.forEach((i, k) => {
      const l = Math.hypot(s.rot[0][i], s.rot[1][i], s.rot[2][i], s.rot[3][i]) || 1, r = [0, 1, 2, 3].map((q) => s.rot[q][i] / l), d = [s.x[i] - mean[0], s.y[i] - mean[1], s.z[i] - mean[2]];
      const A = [0, 1, 2].map((q) => turnBy(r, [0, 1, 2].map((v) => (v === q ? Math.exp(s.scale[q][i]) : 0))));
      let q = 0;
      for (let a = 0; a < 3; a++) for (let b = a; b < 3; b++) c[q++] += (w[k] / W) * (d[a] * d[b] + A[0][a] * A[0][b] + A[1][a] * A[1][b] + A[2][a] * A[2][b]);
    });
    const e = eigen3(c), sd = e.map(([v]) => Math.sqrt(Math.max(v, 1e-9)));
    const q = rotationOf(unit(e[0][1]), unit(e[1][1]));
    o.x[j] = mean[0]; o.y[j] = mean[1]; o.z[j] = mean[2];
    for (let k = 0; k < 3; k++) { o.dc[k][j] = col[k]; o.scale[k][j] = Math.log(sd[k]); }
    for (let k = 0; k < 4; k++) o.rot[k][j] = q[k];
    o.opacity[j] = logit(Math.min(0.985, Math.max(0.05, mass / (sd[0] * sd[1]))));
    j++;
  }
  evenOut(o);
  return o;
}

/**
 * What of a prepared pair can be seen at all, from round about and above: a depth picture from each of 120
 * directions. The inside of an upper seen by nobody, and all under the soles, would only show between the flakes.
 */
function shown(s) {
  const CELL = 0.002, N = 260, SLACK = 0.002, seen = new Uint8Array(s.count), depth = new Float32Array(N * N), cell = new Int32Array(s.count), far = new Float32Array(s.count);
  const solid = Uint8Array.from(s.opacity, (v) => +(sigmoid(v) >= 0.5));
  for (const up of [0.02, 0.3, 0.6, 0.9, 1.25]) for (let t = 0; t < 24; t++) {
    const side = (t / 24) * Math.PI * 2, d = [Math.sin(side) * Math.cos(up), Math.sin(up), Math.cos(side) * Math.cos(up)], r = [Math.cos(side), 0, -Math.sin(side)], u = [-Math.sin(side) * Math.sin(up), Math.cos(up), -Math.cos(side) * Math.sin(up)];
    depth.fill(-9);
    for (let i = 0; i < s.count; i++) {
      const y = s.y[i] - 0.06, a = Math.floor((s.x[i] * r[0] + s.z[i] * r[2]) / CELL + N / 2), b = Math.floor((s.x[i] * u[0] + y * u[1] + s.z[i] * u[2]) / CELL + N / 2);
      far[i] = s.x[i] * d[0] + y * d[1] + s.z[i] * d[2];
      cell[i] = a < 1 || b < 1 || a >= N - 1 || b >= N - 1 ? -1 : b * N + a;
      if (cell[i] < 0) seen[i] = 1;
      else if (solid[i]) for (let e = -N; e <= N; e += N) for (let c = -1; c <= 1; c++) if (far[i] > depth[cell[i] + e + c]) depth[cell[i] + e + c] = far[i];
    }
    for (let i = 0; i < s.count; i++) if (!seen[i] && far[i] > depth[cell[i]] - SLACK) seen[i] = 1;
  }
  return seen;
}

/** The rotation (w, x, y, z) that lays the first two axes along u and v. */
function rotationOf(u, v) {
  const t = cross(u, v), R = [[u[0], v[0], t[0]], [u[1], v[1], t[1]], [u[2], v[2], t[2]]], tr = R[0][0] + R[1][1] + R[2][2];
  if (tr > 0) { const h = Math.sqrt(tr + 1) * 2; return [h / 4, (R[2][1] - R[1][2]) / h, (R[0][2] - R[2][0]) / h, (R[1][0] - R[0][1]) / h]; }
  const k = R[0][0] > R[1][1] && R[0][0] > R[2][2] ? 0 : R[1][1] > R[2][2] ? 1 : 2, a = (k + 1) % 3, b = (k + 2) % 3, h = Math.sqrt(Math.max(1e-12, 1 + R[k][k] - R[a][a] - R[b][b])) * 2;
  const q = [(R[b][a] - R[a][b]) / h, 0, 0, 0]; q[1 + k] = h / 4; q[1 + a] = (R[a][k] + R[k][a]) / h; q[1 + b] = (R[b][k] + R[k][b]) / h;
  return q;
}

/**
 * Each splat takes the mean colour of its neighbours within `r`, those of a like tone (a sole's edge and the dark
 * inside of a shoe stay what they are). In its niche a light pair is drawn as hard flakes a pixel in size
 * (src/scene/flakes.js): their scatter, which soft splats blend away, would crawl as one walks.
 */
function evenOut(s, r = 0.007, passes = 2) {
  const cells = new Map(), key = (x, y, z) => ((x + 512) * 1024 + y + 512) * 1024 + z + 512, at = [s.x, s.y, s.z].map((a) => Array.from(a, (v) => Math.floor(v / r)));
  for (let i = 0; i < s.count; i++) { const k = key(at[0][i], at[1][i], at[2][i]); if (cells.has(k)) cells.get(k).push(i); else cells.set(k, [i]); }
  for (let t = 0; t < passes; t++) {
    const was = s.dc.map((c) => Float32Array.from(c));
    for (let i = 0; i < s.count; i++) {
      let W = 0; const sum = [0, 0, 0];
      for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let c = -1; c <= 1; c++) {
        for (const j of cells.get(key(at[0][i] + a, at[1][i] + b, at[2][i] + c)) ?? []) {
          const d2 = ((s.x[i] - s.x[j]) ** 2 + (s.y[i] - s.y[j]) ** 2 + (s.z[i] - s.z[j]) ** 2) / (r * r);
          if (d2 > 1) continue;
          const tone = [0, 1, 2].reduce((v, q) => v + (was[q][i] - was[q][j]) ** 2, 0) * 0.0796; // in units of the picture's own values, squared
          const w = (1 - d2) * Math.exp(-tone / 0.03) * sigmoid(s.opacity[j]);
          W += w; for (let q = 0; q < 3; q++) sum[q] += w * was[q][j];
        }
      }
      if (W > 0) for (let q = 0; q < 3; q++) s.dc[q][i] = sum[q] / W;
    }
  }
}
