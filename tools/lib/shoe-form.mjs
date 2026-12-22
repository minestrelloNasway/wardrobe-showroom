// A plain low shoe as a shape, no texture: the neutral pair of the shoe wall (baked into the app by
// tools/bake-shoe-form.mjs), and what tools/make-test-shoes.mjs scatters its test splats over.
//
// The upper is a distance field (outline of the sole, height along the foot, the opening) meshed with
// surface nets; the sole is lofted from the outline, so the line between them is a clean one.
// Metres; toes to +z, soles on y = 0, x across.
const L = 0.292; // heel to toe
const SOLE = 0.021, GAP = 0.064; // the sole's thickness; the pair's middle to a shoe's own axis

/** A smooth curve through [t, value] points (monotone cubic, flat past the ends). */
function curve(pts) {
  const n = pts.length, d = [], m = [];
  for (let i = 0; i < n - 1; i++) d.push((pts[i + 1][1] - pts[i][1]) / (pts[i + 1][0] - pts[i][0]));
  for (let i = 0; i < n; i++) m.push(i === 0 ? d[0] : i === n - 1 ? d[n - 2] : d[i - 1] * d[i] <= 0 ? 0 : (2 * d[i - 1] * d[i]) / (d[i - 1] + d[i]));
  return (t) => {
    if (t <= pts[0][0]) return pts[0][1];
    if (t >= pts[n - 1][0]) return pts[n - 1][1];
    let i = 0;
    while (t > pts[i + 1][0]) i++;
    const h = pts[i + 1][0] - pts[i][0], s = (t - pts[i][0]) / h, s2 = s * s, s3 = s2 * s;
    return (2 * s3 - 3 * s2 + 1) * pts[i][1] + (s3 - 2 * s2 + s) * h * m[i] + (3 * s2 - 2 * s3) * pts[i + 1][1] + (s3 - s2) * h * m[i + 1];
  };
}

// half widths of the sole from the shoe's axis: towards the other foot (the big toe's side), and away from it
const inner = curve([[0, 0.030], [0.15, 0.031], [0.3, 0.028], [0.45, 0.027], [0.6, 0.035], [0.74, 0.042], [0.88, 0.040], [1, 0.034]]);
const outer = curve([[0, 0.031], [0.15, 0.032], [0.3, 0.033], [0.45, 0.038], [0.6, 0.045], [0.74, 0.046], [0.88, 0.036], [1, 0.022]]);
// the top line of the upper: heel, the dip at the ankle, the tongue, down to the toe
const top = curve([[0, 0.080], [0.07, 0.081], [0.2, 0.070], [0.32, 0.064], [0.42, 0.075], [0.5, 0.091], [0.58, 0.085], [0.7, 0.066], [0.82, 0.055], [0.92, 0.047], [1, 0.037]]);
const round = curve([[0, 0.006], [0.4, 0.010], [0.55, 0.030], [0.75, 0.042], [1, 0.040]]); // how domed it is

const clamp01 = (v) => Math.min(1, Math.max(0, v));
const smooth = (a, b, v) => { const t = clamp01((v - a) / (b - a)); return t * t * (3 - 2 * t); };
const smin = (a, b, k) => { const h = Math.max(k - Math.abs(a - b), 0) / k; return Math.min(a, b) - h * h * k * 0.25; };
const smax = (a, b, k) => -smin(-a, -b, k);

/** The outline as a closed polygon in (x, z), and the signed distance to it on a fine grid. */
const outline = (() => {
  const pts = [], N = 60;
  for (let side = 0; side < 2; side++) {
    for (let i = 0; i < N; i++) {
      const t = side ? 1 - i / N : i / N;
      const heel = t < 0.13 ? Math.sqrt(1 - ((0.13 - t) / 0.13) ** 2) : 1;
      const toe = t > 0.76 ? (1 - ((t - 0.76) / 0.24) ** 2.3) ** (1 / 2.3) : 1;
      pts.push([(side ? -outer(t) : inner(t)) * heel * toe, (t - 0.5) * L]);
    }
  }
  return pts;
})();
const G = { x0: -0.075, z0: -0.175, d: 0.0025, nx: 61, nz: 141 };
const grid2 = new Float32Array(G.nx * G.nz);
for (let j = 0; j < G.nz; j++) {
  for (let i = 0; i < G.nx; i++) {
    const x = G.x0 + i * G.d, z = G.z0 + j * G.d;
    let best = Infinity, inside = false;
    for (let a = 0, b = outline.length - 1; a < outline.length; b = a++) {
      const [ax, az] = outline[a], [bx, bz] = outline[b], ex = bx - ax, ez = bz - az;
      const t = clamp01(((x - ax) * ex + (z - az) * ez) / (ex * ex + ez * ez || 1));
      best = Math.min(best, (ax + ex * t - x) ** 2 + (az + ez * t - z) ** 2);
      if ((az > z) !== (bz > z) && x < ((bx - ax) * (z - az)) / (bz - az) + ax) inside = !inside;
    }
    grid2[j * G.nx + i] = (inside ? -1 : 1) * Math.sqrt(best);
  }
}
function flat(x, z) { // signed distance to the sole's outline
  const u = Math.min(G.nx - 1.001, Math.max(0, (x - G.x0) / G.d)), v = Math.min(G.nz - 1.001, Math.max(0, (z - G.z0) / G.d));
  const i = Math.floor(u), j = Math.floor(v), fu = u - i, fv = v - j, o = j * G.nx + i;
  return (grid2[o] * (1 - fu) + grid2[o + 1] * fu) * (1 - fv) + (grid2[o + G.nx] * (1 - fu) + grid2[o + G.nx + 1] * fu) * fv;
}

const lift = (t) => 0.011 * smooth(0.7, 1.02, t) ** 2 + 0.002 * smooth(0.08, 0, t); // the toe turns up a little

/** Distance (roughly) to one shoe's surface: the inner side towards +x. `part`: 1 for the sole alone, 2 the upper alone. */
export function shoeField(x, y0, z, part = 0) {
  const t = z / L + 0.5, d = flat(x, z);
  const y = y0 - lift(t);
  // the sole: the outline 3 mm wider, its edges softened
  const r = 0.004, a = d - 0.003 + r, b = Math.abs(y - SOLE / 2) - SOLE / 2 + r;
  const sole = Math.hypot(Math.max(a, 0), Math.max(b, 0)) + Math.min(Math.max(a, b), 0) - r;
  if (part === 1) return sole;
  // the upper: the outline drawn in with height, cut off by the top line, and hollowed out at the ankle
  const lean = 0.11 * Math.max(0, y - 0.02) + 0.5 * Math.max(0, y - 0.055) ** 1.5 + 9 * smooth(0.72, 1, t) * Math.max(0, y - 0.018) ** 2;
  const wall = d + lean + 0.0015;
  let upper = smax(smax(wall, y - top(t), round(t)), SOLE * 0.6 - y, 0.002);
  const front = z - (L * (-0.035 + 0.9 * (y - 0.06))); // the opening ends under the tongue, which leans back
  upper = smax(upper, -smax(smax(wall + 0.0065, front, 0.03), 0.028 - y, 0.008), 0.006);
  return part === 2 ? upper : smin(upper, sole, 0.0015);
}

function gradient(f, x, y, z, out) {
  const e = 0.0012;
  out[0] = f(x + e, y, z) - f(x - e, y, z); out[1] = f(x, y + e, z) - f(x, y - e, z); out[2] = f(x, y, z + e) - f(x, y, z - e);
  const l = Math.hypot(out[0], out[1], out[2]) || 1;
  out[0] /= l; out[1] /= l; out[2] /= l;
  return l / (2 * e); // how fast the field really grows here
}

const upperField = (x, y, z) => shoeField(x, y, z, 2);

/** Surface nets over the upper: one vertex per cell the surface crosses, pulled onto the surface. */
export function meshUpper(cell) {
  const lo = [-0.06, -0.006, -0.156], hi = [0.06, 0.104, 0.156], n = lo.map((v, k) => Math.ceil((hi[k] - v) / cell) + 1);
  const at = (i, j, k) => (k * n[1] + j) * n[0] + i;
  const val = new Float32Array(n[0] * n[1] * n[2]);
  for (let k = 0; k < n[2]; k++) for (let j = 0; j < n[1]; j++) for (let i = 0; i < n[0]; i++) val[at(i, j, k)] = upperField(lo[0] + i * cell, lo[1] + j * cell, lo[2] + k * cell);
  const id = new Int32Array(val.length).fill(-1), pos = [], index = [];
  const EDGES = [];
  for (let a = 0; a < 8; a++) for (const b of [1, 2, 4]) if (!(a & b)) EDGES.push([a, a | b]);
  const c = new Float32Array(8), g = [0, 0, 0];
  for (let k = 0; k < n[2] - 1; k++) for (let j = 0; j < n[1] - 1; j++) for (let i = 0; i < n[0] - 1; i++) {
    let mask = 0;
    for (let q = 0; q < 8; q++) { c[q] = val[at(i + (q & 1), j + ((q >> 1) & 1), k + (q >> 2))]; if (c[q] < 0) mask |= 1 << q; }
    if (mask === 0 || mask === 255) continue;
    let x = 0, y = 0, z = 0, m = 0;
    for (const [a, b] of EDGES) {
      if ((c[a] < 0) === (c[b] < 0)) continue;
      const t = c[a] / (c[a] - c[b]);
      x += (a & 1) + t * ((b & 1) - (a & 1)); y += ((a >> 1) & 1) + t * (((b >> 1) & 1) - ((a >> 1) & 1)); z += (a >> 2) + t * ((b >> 2) - (a >> 2)); m++;
    }
    x = lo[0] + (i + x / m) * cell; y = lo[1] + (j + y / m) * cell; z = lo[2] + (k + z / m) * cell;
    for (let s = 0; s < 3; s++) { const l = gradient(upperField, x, y, z, g), f = Math.max(-cell, Math.min(cell, upperField(x, y, z) / Math.max(l, 0.3))) * 0.8; x -= g[0] * f; y -= g[1] * f; z -= g[2] * f; }
    id[at(i, j, k)] = pos.length / 3;
    pos.push(x, y, z);
  }
  const quad = (a, b, d, e, flip) => { if (flip) index.push(a, d, b, b, d, e); else index.push(a, b, d, b, e, d); };
  for (let k = 1; k < n[2] - 1; k++) for (let j = 1; j < n[1] - 1; j++) for (let i = 1; i < n[0] - 1; i++) {
    const v = val[at(i, j, k)] < 0;
    if (v !== val[at(i + 1, j, k)] < 0) quad(id[at(i, j - 1, k - 1)], id[at(i, j, k - 1)], id[at(i, j - 1, k)], id[at(i, j, k)], !v);
    if (v !== val[at(i, j + 1, k)] < 0) quad(id[at(i - 1, j, k - 1)], id[at(i, j, k - 1)], id[at(i - 1, j, k)], id[at(i, j, k)], v);
    if (v !== val[at(i, j, k + 1)] < 0) quad(id[at(i - 1, j - 1, k)], id[at(i, j - 1, k)], id[at(i - 1, j, k)], id[at(i, j, k)], !v);
  }
  return { pos, index };
}

/** The sole: rings of its outline, stacked and closed. */
export function meshSole(rings = [[-0.0050, 0], [0.0008, 0.0014], [0.0028, 0.0045], [0.0030, 0.0165], [0.0014, 0.0196], [-0.0035, SOLE]]) {
  const n = outline.length, pos = [], index = [], q = outline.map((p, i) => {
    const a = outline[(i - 1 + n) % n], b = outline[(i + 1) % n], tx = b[0] - a[0], tz = b[1] - a[1], l = Math.hypot(tx, tz) || 1;
    return [tz / l, -tx / l]; // outwards
  });
  const sgn = Math.sign(q[Math.floor(n * 0.25)][0] * outline[Math.floor(n * 0.25)][0]) || 1;
  for (const [d, y] of rings) outline.forEach(([x, z], i) => { const zz = z + sgn * q[i][1] * d; pos.push(x + sgn * q[i][0] * d, y + lift(zz / L + 0.5), zz); });
  for (let r = 0; r < rings.length - 1; r++) for (let i = 0; i < n; i++) { const a = r * n + i, b = r * n + ((i + 1) % n); index.push(a, a + n, b, b, a + n, b + n); }
  // the outline runs up the inner side and back down the outer: opposite points close the top and the bottom
  const top0 = (rings.length - 1) * n;
  for (let i = 0; i < n / 2 - 1; i++) {
    const a = i, b = i + 1, c = n - 1 - i, d = n - 2 - i;
    index.push(a, b, c, b, d, c); index.push(top0 + a, top0 + c, top0 + b, top0 + b, top0 + c, top0 + d);
  }
  return { pos, index };
}

/**
 * Everything a vertex of one shoe needs: normals from the field, and `open`: 0..1 how much of the light
 * around reaches it (the inside of the shoe, under the edge of the sole, the side facing the other shoe).
 */
export function finish({ pos, index }, part) {
  const n = pos.length / 3, normal = [], open = [], g = [0, 0, 0], f = part === 1 ? (x, y, z) => shoeField(x, y, z, 1) : upperField;
  for (let i = 0; i < n; i++) {
    const x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2];
    gradient(f, x, y, z, g);
    normal.push(...g);
    let shade = 0;
    for (const [h, w] of [[0.006, 2.2], [0.014, 1.9], [0.03, 1.4], [0.05, 0.8]]) shade += (w * Math.max(0, h - Math.max(0, shoeField(x + g[0] * h, y + g[1] * h, z + g[2] * h)))) / h / 6.3;
    const between = Math.max(0, g[0]) * smooth(0.01, 0.045, x) * smooth(0.09, 0.02, y) * 0.3;
    const low = 0.4 * smooth(0.02, 0, y) * (0.4 + 0.6 * Math.max(0, -g[1]));
    open.push(clamp01(1 - shade * 0.95 - between - low));
  }
  return { pos, index, normal, open };
}

/** The pair's feet for a soft shadow under it: two ellipses at x = ±gap, half as long and wide as this. */
export const PAIR = { length: L, gap: GAP, halfW: 0.043, halfL: L / 2 };
