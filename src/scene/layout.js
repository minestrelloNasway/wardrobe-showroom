import * as THREE from 'three';

/**
 * Where everything stands. Kept in one place so the scene, collisions and camera agree.
 *
 * The hall is a rotunda (walls at R_WALL), entered visually from +Z. Passages open at +X and -X.
 * Angles follow three's spherical convention: a = atan2(x, z), so a = 0 points to +Z.
 *
 * The arrangement is deliberately free, like a boutique: looks in loose groups by the planted beds,
 * at different distances, uneven gaps; planted beds of different shapes and sizes; the oak deck
 * around the olive is off-centre. One wall sector is kept empty for a future shoe wall.
 */
export const DEG = Math.PI / 180;
const polar = (a, r) => ({ x: Math.sin(a * DEG) * r, z: Math.cos(a * DEG) * r });

export const HALL = {
  R_WALL: 13.0,
  WALK_R: 12.15, // how far from the centre a visitor can go (piers and furniture along the wall)
  PASSAGES: [90 * DEG, 270 * DEG],
};

/** Reserved for a future shoe wall: the wall opposite the entrance and the floor in front of it stay empty. */
export const SHOE_WALL = { angle: 180 * DEG, halfSpan: 26 * DEG, rMin: 8.6 };

/**
 * The oak deck around the olive: an elongated soft rounded rectangle, turned and off-centre, so the
 * centre of the hall does not read as a ring under the round dome. R is its rough reach (for checks).
 */
export const DECK = { x: 0.55, z: -0.45, rot: 28 * DEG, len: 9.4, depth: 7.0, H: 0.16, R: 4.2, seed: 0, shape: 0.5, wobble: 0 };
export const PLANTER = { R: 0.95, H: 0.46 };

/** At most this many places stand in the hall at once (the light arrays in the shaders are sized to it). */
export const MAX_PLACES = 8;

/**
 * Default places, used when config.json lists none: angle around the hall (0 = the entrance view,
 * clockwise seen from above), distance from the centre, and the direction the figure faces.
 * Not a ring: three loose groups with uneven gaps, at different distances, each by a planted bed
 * (1-2 by the bed near the +X passage at the front, 3-5 by the small bed at the back right,
 * 6-8 by the olive bed at the front left); the back left and the entrance stay open.
 * Checked on a plan: >= 2.9 m between neighbours, and the «Осмотреть» camera in front of each
 * look stays clear of the other figures and of the beds.
 */
export const DEFAULT_PLACES = [
  { angle: 50, distance: 10.8, facing: 296 },
  { angle: 62, distance: 7.8, facing: 290 },
  { angle: 109, distance: 9.3, facing: 300 },
  { angle: 124, distance: 6.0, facing: 300 },
  { angle: 128, distance: 9.2, facing: 350 },
  { angle: 288, distance: 9.6, facing: 100 },
  { angle: 305, distance: 7.5, facing: 118 },
  { angle: 327, distance: 9.2, facing: 150 },
];

/** A place from config ({angle, distance, facing} in degrees/metres, or {x, z, facing}) -> world {x, z, facing(rad)}. */
export function resolvePlace(p) {
  const f = (Number(p.facing) || 0) * DEG;
  if (Number.isFinite(p.x) && Number.isFinite(p.z)) return { x: p.x, z: p.z, facing: f };
  const { x, z } = polar(Number(p.angle) || 0, Number(p.distance) || 6);
  return { x, z, facing: f };
}

/**
 * Planted beds: soft irregular outlines. len runs along `rot` (an angle like `facing`, measured
 * from +Z), depth across it. Each has its own tree (or none) so no two read the same.
 */
export const BEDS = [
  { ...polar(338, 7.4), rot: 338 * DEG + Math.PI / 2 + 0.25, len: 2.9, depth: 1.8, seed: 3, tree: { seed: 101, height: 3.7, trunkHeight: 1.2, stems: 2, spread: 1.0, leafDensity: 1.1 } },
  { ...polar(205, 6.3), rot: 205 * DEG + Math.PI / 2 - 0.3, len: 2.6, depth: 1.7, seed: 8, tree: { seed: 134, height: 3.3, trunkHeight: 1.05, stems: 1, spread: 0.95, leafDensity: 1.1 } },
  { ...polar(44, 8.6), rot: 44 * DEG + Math.PI / 2 + 0.15, len: 2.8, depth: 1.6, seed: 13, tree: { seed: 168, height: 3.0, trunkHeight: 1.0, stems: 2, spread: 0.9, leafDensity: 1.05 } },
  { ...polar(150, 6.0), rot: 150 * DEG + Math.PI / 2 + 0.5, len: 1.9, depth: 1.4, seed: 21, tree: null },
];
export const BED_H = 0.45; // stone rim height (oak seat on top)
export const BED_RIM = 0.36; // rim width: wide enough to sit on

/** Soft blob outline of a bed in world XZ (counter-clockwise when seen from above), `inset` metres inside. */
export function bedOutline(bed, inset = 0, n = 72) {
  const rng = mulberry(bed.seed);
  const ph = [rng() * 6.28, rng() * 6.28, rng() * 6.28];
  const k = bed.wobble ?? 1;
  const amp = [(0.07 + rng() * 0.05) * k, (0.04 + rng() * 0.03) * k, 0.025 * k];
  const hx = bed.len / 2, hz = bed.depth / 2;
  const c = Math.cos(bed.rot), s = Math.sin(bed.rot);
  const pts = [];
  for (let k = 0; k < n; k++) {
    const t = (k / n) * Math.PI * 2;
    // superellipse (rounded rectangle-ish), gently wobbled
    const ct = Math.cos(t), st = Math.sin(t);
    const e = bed.shape ?? 0.62;
    let lx = Math.sign(ct) * Math.pow(Math.abs(ct), e) * hx;
    let lz = Math.sign(st) * Math.pow(Math.abs(st), e) * hz;
    const w = 1 + amp[0] * Math.sin(2 * t + ph[0]) + amp[1] * Math.sin(3 * t + ph[1]) + amp[2] * Math.sin(5 * t + ph[2]);
    lx *= w; lz *= w;
    // local x runs along rot (front = (sin rot, cos rot)), local z across it
    pts.push(new THREE.Vector2(bed.x + s * lx + c * lz, bed.z + c * lx - s * lz));
  }
  if (signedArea(pts) < 0) pts.reverse();
  return inset ? offsetPolygon(pts, -inset) : pts;
}

export function signedArea(pts) {
  let a = 0;
  for (let i = 0; i < pts.length; i++) { const p = pts[i], q = pts[(i + 1) % pts.length]; a += p.x * q.y - q.x * p.y; }
  return a / 2;
}

/** Offsets a smooth counter-clockwise polygon along its vertex normals (d > 0 grows it). */
export function offsetPolygon(pts, d) {
  const n = pts.length;
  return pts.map((p, i) => {
    const a = pts[(i - 1 + n) % n], b = pts[(i + 1) % n];
    const tx = b.x - a.x, ty = b.y - a.y, l = Math.hypot(tx, ty) || 1;
    // outward normal of a CCW polygon in (x, z) is (ty, -tx)
    return new THREE.Vector2(p.x + (ty / l) * d, p.y + (-tx / l) * d);
  });
}

export function pointInPolygon(x, z, pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const a = pts[i], b = pts[j];
    if ((a.y > z) !== (b.y > z) && x < ((b.x - a.x) * (z - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

/** Closest point on the polygon outline to (x, z). */
export function closestOnPolygon(x, z, pts) {
  let best = null, bd = Infinity;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    const ex = b.x - a.x, ez = b.y - a.y;
    const t = Math.max(0, Math.min(1, ((x - a.x) * ex + (z - a.y) * ez) / (ex * ex + ez * ez || 1)));
    const px = a.x + ex * t, pz = a.y + ez * t;
    const d = (px - x) ** 2 + (pz - z) ** 2;
    if (d < bd) { bd = d; best = { x: px, z: pz }; }
  }
  return { ...best, dist: Math.sqrt(bd) };
}

let deckPts = null;
export function deckOutline() { return (deckPts ||= bedOutline(DECK, 0, 160)); }

/** Floor height under a point: the deck is raised. */
export function groundAt(x, z) {
  return pointInPolygon(x, z, deckOutline()) ? DECK.H : 0;
}

export function mulberry(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
