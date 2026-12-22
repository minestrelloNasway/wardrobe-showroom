import * as THREE from 'three';

/**
 * Procedural olive trees and boxwood topiary.
 * Wood is generated as continuous tubes with parallel-transport frames and a fluted, twisted
 * trunk; foliage uses cards from the generated sprig atlas (scripts/build-foliage.mjs).
 */

export function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const _v = new THREE.Vector3();
const UP = new THREE.Vector3(0, 1, 0);

class GeoBuilder {
  constructor() { this.pos = []; this.nor = []; this.uv = []; this.flex = []; this.idx = []; }
  get count() { return this.pos.length / 3; }
  vert(p, n, u, v, f) { this.pos.push(p.x, p.y, p.z); this.nor.push(n.x, n.y, n.z); this.uv.push(u, v); this.flex.push(f); return this.count - 1; }
  tri(a, b, c) { this.idx.push(a, b, c); }
  build() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute('aFlex', new THREE.Float32BufferAttribute(this.flex, 1));
    g.setIndex(this.idx);
    g.computeBoundingSphere();
    return g;
  }
}

const smooth = (x) => { const t = Math.min(1, Math.max(0, x)); return t * t * (3 - 2 * t); };

/** Flutes and twist of the wood round a ring: `gnarl` deep, turning along the branch. */
const flutes = (gnarl, phase, a, along) => {
  if (!gnarl) return 1;
  const tw = a + along * 1.3 + phase;
  return 1 + gnarl * (0.55 * Math.sin(tw * 3) + 0.3 * Math.sin(tw * 5 + 1.7) + 0.15 * Math.sin(along * 7 + a * 2));
};

/**
 * Tube along points with per-point radius. gnarl adds flutes/twist (trunk). `joint` grows it out of
 * another tube (see grow()). Returns what a tube growing out of this one needs to know.
 */
function tube(b, pts, radii, segs, { gnarl = 0, flex0 = 0, flex1 = 0, rng, vScale = 0.6, joint = null } = {}) {
  const phase = rng ? rng() * 10 : 0;
  const own = pts.length;
  let blend = null, first = null, T0 = null;
  if (joint) ({ pts, radii, segs, blend, first, tangent: T0 } = grow(joint, pts, radii, segs));
  const n = pts.length, extra = n - own;
  // parallel transport frames
  const T = [], N = [], B = [];
  for (let i = 0; i < n; i++) {
    const t = pts[Math.min(i + 1, n - 1)].clone().sub(pts[Math.max(i - 1, 0)]).normalize();
    T.push(T0 && i <= 1 ? T0.clone() : t);
  }
  let nrm = first ? first.clone() : Math.abs(T[0].y) < 0.9 ? new THREE.Vector3().crossVectors(T[0], UP).normalize() : new THREE.Vector3(1, 0, 0);
  for (let i = 0; i < n; i++) {
    if (i > 0) {
      const axis = new THREE.Vector3().crossVectors(T[i - 1], T[i]);
      const s = axis.length();
      if (s > 1e-6) { axis.normalize(); nrm.applyAxisAngle(axis, Math.asin(Math.min(1, s))); }
    }
    N.push(nrm.clone());
    B.push(new THREE.Vector3().crossVectors(T[i], nrm).normalize());
  }
  const start = b.count;
  const alongs = [], flexes = [];
  let along = 0;
  for (let i = 0; i < n; i++) {
    if (i > 0) along += pts[i].distanceTo(pts[i - 1]);
    alongs.push(along);
    const r0 = radii[i];
    const circ = Math.max(1, Math.round((2 * Math.PI * r0) / 0.35));
    // out of the end of another tube the bark runs on where that one stopped, and so does its sway
    const v = (blend ? blend.along + along : along) / vScale;
    const f = blend && i <= 1 ? blend.flex : flex0 + (flex1 - flex0) * (Math.max(0, i - extra) / (own - 1));
    flexes.push(f);
    for (let s = 0; s <= segs; s++) {
      const a = (s / segs) * Math.PI * 2;
      let k = flutes(gnarl, phase, a, along);
      if (blend) k += (flutes(blend.gnarl, blend.phase, a, blend.along + along) - k) * (1 - blend.weight[i]);
      const dir = N[i].clone().multiplyScalar(Math.cos(a)).addScaledVector(B[i], Math.sin(a));
      const p = pts[i].clone().addScaledVector(dir, r0 * k);
      b.vert(p, dir, (s / segs) * circ, v, f);
    }
  }
  for (let i = 0; i < n - 1; i++) for (let s = 0; s < segs; s++) {
    const a = start + i * (segs + 1) + s, c = a + segs + 1;
    b.tri(a, c, a + 1); b.tri(a + 1, c, c + 1);
  }
  const base = blend ? blend.along : 0;
  return { gnarl, phase, segs, at: (i) => { const k = i + extra; return { p: pts[k], r: radii[k], T: T[k], N: N[k], along: base + alongs[k], flex: flexes[k] }; } };
}

/**
 * The way a branch comes out of the wood it grows from. Only its first centimetres are redrawn: its own
 * points, and so the shape of the tree, stay where they were.
 * - Out of the end (`apical`): it starts a little inside, then takes over the parent's last ring as it
 *   is (radius, frame, flutes, segments), so nothing is left open, bends on in a curve and thins out.
 * - Out of the side: it starts on the parent's axis, wide, and narrows to its own girth past the bark.
 */
function grow({ from, i, apical }, pts, radii, segs) {
  const P = from.at(i), L = pts[0].distanceTo(pts[1]), step = L;
  const own = (s) => { const x = Math.min(s / step, radii.length - 1), k = Math.min(Math.floor(x), radii.length - 2); return radii[k] + (radii[k + 1] - radii[k]) * (x - k); };
  const line = [], girth = [], weight = [];
  const reach = apical ? Math.max(L, 3 * P.r) : Math.min(L, 3 * P.r);
  const wide = apical ? P.r : P.r * 0.8;
  const add = (p, s) => { const w = smooth(s / reach); line.push(p); girth.push(wide + (own(s) - wide) * w); weight.push(w); };
  if (apical) {
    line.push(P.p.clone().addScaledVector(P.T, -0.6 * P.r)); girth.push(P.r * 0.97); weight.push(0);
    add(P.p.clone(), 0);
    const bend = P.p.clone().addScaledVector(P.T, L * 0.45);
    for (const t of [0.3, 0.62]) add(P.p.clone().multiplyScalar((1 - t) * (1 - t)).addScaledVector(bend, 2 * t * (1 - t)).addScaledVector(pts[1], t * t), L * t);
  } else {
    add(P.p.clone(), 0);
    for (const s of [1.0, 1.9]) if (s * P.r < L * 0.85) add(pts[0].clone().lerp(pts[1], (s * P.r) / L), s * P.r);
  }
  for (let k = 1; k < pts.length; k++) add(pts[k], k * step);
  if (!apical) return { pts: line, radii: girth, segs, blend: null, first: null, tangent: null };
  return { pts: line, radii: girth, segs: from.segs, first: P.N, tangent: P.T, blend: { gnarl: from.gnarl, phase: from.phase, along: P.along - 0.6 * P.r, flex: P.flex, weight } };
}

function randomPerp(dir, rng) {
  const a = Math.abs(dir.y) < 0.95 ? UP : new THREE.Vector3(1, 0, 0);
  const p = new THREE.Vector3().crossVectors(dir, a).normalize();
  return p.applyAxisAngle(dir, rng() * Math.PI * 2);
}

/**
 * Olive tree. Returns { group, wood, leaves } where wood/leaves are geometries (built at origin, y up).
 */
export function generateOlive({ seed = 1, height = 4.2, trunkHeight = 1.4, spread = 1.0, stems = 2, leafDensity = 1, stemClear = 0.45, fill = 0, innerLeaves = 0 } = {}) {
  const rng = mulberry32(seed);
  // extra leaves (`fill` on the twigs, `innerLeaves` on the inner branches) draw from their own
  // sequence, so the tree keeps exactly the shape it had without them
  const rngFill = mulberry32(seed * 7919 + 13);
  const wood = new GeoBuilder();
  const leaves = new GeoBuilder();
  const maxDepth = 4;
  const crownCentre = new THREE.Vector3(0, trunkHeight + (height - trunkHeight) * 0.5, 0);

  function addSprigs(pts, depth, R = rng, share = depth >= maxDepth ? 1.0 : 0.55, inner = false) {
    // olive sprigs along the outer part of a twig (inner branches: along most of it, hanging lower,
    // so the crown stays full seen from under it, on foot)
    const total = pts.length;
    let len = 0; for (let i = 1; i < total; i++) len += pts[i].distanceTo(pts[i - 1]);
    const count = Math.round((len / 0.045) * leafDensity * share);
    for (let k = 0; k < count; k++) {
      const t = inner ? 0.35 + 0.65 * R() : 0.2 + 0.8 * Math.pow(R(), 0.7);
      const i = Math.min(total - 2, Math.floor(t * (total - 1)));
      const p = pts[i].clone().lerp(pts[i + 1], R());
      const bdir = pts[i + 1].clone().sub(pts[i]).normalize();
      const out = p.clone().sub(crownCentre).setY(0).normalize();
      // sprig direction: along the twig, splayed outwards and drooping a little
      const d = bdir.clone().multiplyScalar(0.6).addScaledVector(out, 0.55 + R() * 0.4).addScaledVector(randomPerp(bdir, R), 0.5);
      d.y -= inner ? 0.35 + R() * 0.45 : 0.15 + R() * 0.35;
      d.normalize();
      sprig(p, d, 0.3 + R() * 0.16, R() < 0.5 ? 0 : 1, R);
    }
  }

  function sprig(p, d, len, row, rng) {
    const side = randomPerp(d, rng).multiplyScalar(len * 0.135);
    const normal = new THREE.Vector3().crossVectors(d, side).normalize();
    // atlas rows: row 0 at v=[0.75,1], row 1 at v=[0.5,0.75]
    const v0 = row === 0 ? 0.75 : 0.5, v1 = v0 + 0.25;
    const droop = 0.05 + rng() * 0.06;
    const base = leaves.count;
    for (let s = 0; s <= 2; s++) {
      const t = s / 2;
      const c = p.clone().addScaledVector(d, len * t);
      c.y -= droop * t * t;
      leaves.vert(c.clone().sub(side), normal, t, v0, 0.25 + 0.75 * t);
      leaves.vert(c.clone().add(side), normal, t, v1, 0.25 + 0.75 * t);
    }
    for (let s = 0; s < 2; s++) {
      const a = base + s * 2;
      leaves.tri(a, a + 2, a + 1); leaves.tri(a + 1, a + 2, a + 3);
    }
  }

  function branch(start, dir, len, rad, depth, flexBase, joint = null) {
    const segs = depth === 0 ? 9 : Math.max(3, Math.ceil(len / 0.18));
    const pts = [start.clone()];
    const radii = [rad];
    const d = dir.clone();
    const seg = len / segs;
    for (let i = 1; i <= segs; i++) {
      // random walk + phototropism; olives bend outwards then up
      d.addScaledVector(randomPerp(d, rng), depth === 0 ? 0.18 : 0.28);
      d.y += depth === 0 ? 0.05 : 0.07;
      d.normalize();
      pts.push(pts[i - 1].clone().addScaledVector(d, seg));
      radii.push(rad * (1 - 0.45 * (i / segs)) * (depth === 0 && i === 1 ? 1.15 : 1));
    }
    if (depth === 0) radii[0] *= 1.35; // root flare
    const radialSegs = [12, 9, 7, 5, 4][depth] ?? 4;
    const flexEnd = flexBase + 0.12 * (depth + 1);
    const drawn = tube(wood, pts, radii, radialSegs, { joint, gnarl: depth === 0 ? 0.16 : depth === 1 ? 0.08 : 0, rng, flex0: flexBase, flex1: Math.min(flexEnd, 1) });

    if (depth >= maxDepth - 1) addSprigs(pts, depth);
    if (fill > 0 && depth >= maxDepth - 1) addSprigs(pts, depth, rngFill, fill * (depth >= maxDepth ? 1.0 : 0.55));
    if (innerLeaves > 0 && depth === maxDepth - 2) addSprigs(pts, depth, rngFill, innerLeaves, true);
    if (depth >= maxDepth) return;
    const children = depth === 0 ? 3 : depth >= 2 ? 3 : 2 + (rng() < 0.6 ? 1 : 0);
    for (let c = 0; c < children; c++) {
      const apical = c === 0;
      const t = apical ? 1 : depth === 0 ? stemClear + rng() * (0.95 - stemClear) : 0.45 + rng() * 0.5;
      const i = Math.min(pts.length - 1, Math.round(t * (pts.length - 1)));
      const pd = pts[Math.min(i, pts.length - 1)].clone().sub(pts[Math.max(i - 1, 0)]).normalize();
      const out = pts[i].clone().sub(new THREE.Vector3(0, pts[i].y, 0)).setY(0);
      if (out.lengthSq() < 1e-4) out.copy(randomPerp(UP, rng)); else out.normalize();
      const ang = apical ? 0.25 + rng() * 0.25 : 0.55 + rng() * 0.45;
      const cd = pd.clone().applyAxisAngle(randomPerp(pd, rng), ang).addScaledVector(out, depth === 0 ? 0.65 * spread : 0.35 * spread);
      cd.y = Math.max(cd.y, depth < 2 ? 0.35 : -0.1);
      cd.normalize();
      const clen = len * (depth === 0 ? (0.95 + rng() * 0.3) * (height - trunkHeight) / (height * 0.62) : depth === 1 ? 0.62 + rng() * 0.14 : 0.55 + rng() * 0.15);
      const crad = radii[i] * (apical ? 0.78 : 0.62);
      // the thick forks grow into each other; twigs are too thin for their open ends to show
      branch(pts[i], cd, clen, crad, depth + 1, Math.min(flexEnd, 1) * 0.9, depth <= 1 ? { from: drawn, i, apical } : null);
    }
  }

  for (let s = 0; s < stems; s++) {
    const a = (s / stems) * Math.PI * 2 + rng();
    const lean = new THREE.Vector3(Math.sin(a) * 0.22, 1, Math.cos(a) * 0.22).normalize();
    const start = new THREE.Vector3(Math.sin(a) * 0.06, -0.05, Math.cos(a) * 0.06);
    branch(start, lean, trunkHeight * (1.0 + rng() * 0.25), 0.11 + 0.02 * (stems === 1 ? 1 : 0), 0, 0);
  }
  return { wood: wood.build(), leaves: leaves.build() };
}

/** Boxwood ball: fibonacci-distributed leaf-cluster cards over a sphere plus a leaf-green core. */
export function generateTopiary({ seed = 1, radius = 0.45, density = 1.25 } = {}) {
  const rng = mulberry32(seed);
  const b = new GeoBuilder();
  const n = Math.round(4 * Math.PI * radius * radius / 0.018 * density);
  const golden = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < n; i++) {
    const y = 1 - (i / (n - 1)) * 2;
    const r = Math.sqrt(1 - y * y);
    const th = golden * i;
    const nrm = new THREE.Vector3(Math.cos(th) * r, y, Math.sin(th) * r);
    if (nrm.y < -0.55) continue; // hidden underside
    nrm.x += (rng() - 0.5) * 0.25; nrm.z += (rng() - 0.5) * 0.25; nrm.normalize();
    const c = nrm.clone().multiplyScalar(radius * (0.93 + rng() * 0.1));
    const t = randomPerp(nrm, rng);
    const bt = new THREE.Vector3().crossVectors(nrm, t);
    const s = 0.13 + rng() * 0.05;
    const tile = rng() < 0.5 ? 0 : 0.5;
    const base = b.count;
    const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
    for (const [cx, cy] of corners) {
      const p = c.clone().addScaledVector(t, cx * s).addScaledVector(bt, cy * s).addScaledVector(nrm, -0.03 * (cx * cx + cy * cy - 1));
      b.vert(p, nrm, tile + (cx * 0.5 + 0.5) * 0.5, (cy * 0.5 + 0.5) * 0.5, 0.6 + 0.4 * (nrm.y * 0.5 + 0.5));
    }
    b.tri(base, base + 1, base + 2); b.tri(base, base + 2, base + 3);
  }
  const core = new THREE.SphereGeometry(radius * 0.92, 28, 20);
  return { leaves: b.build(), core };
}
