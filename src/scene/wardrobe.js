import * as THREE from 'three';
import { box, normalizeAttributes } from './geo.js';
import { ambientOnly } from './ambientOnly.js';
import { assetUrl } from '../core/assets.js';
import { CABINET } from './cabinet.js';

/**
 * Inside the wardrobe: an oak recess with a bronze rail, a shelf over it, and the clothes, facing the visitor.
 * Fetched when somebody comes near (see cabinet.js); drawn only while the doors are open.
 *
 * - No lamp is added: warm strips hidden under the shelf, behind the lintel and beside the opening are worked out
 *   per vertex, baked into the oak here and computed for the clothes in their vertex shader, so they stay right
 *   as a piece moves out. The hall's own light is thin in there.
 * - A garment is a flat photo given a body: a grid raised by a relief made from its outline (tools/prep-wardrobe.mjs),
 *   bent back at the sides, with soft folds towards the hem. It hangs from a hook on a short pin across the rail.
 *
 * All in the bay's frame, metres (see cabinet.js).
 */
const X = CABINET.W / 2, { Y0, FRONT, BACK } = CABINET, TOP = CABINET.Y0 + CABINET.H;
const PLINTH = 0.62, SHELF = 2.27, SHELF_T = 0.032, LINTEL = 2.74, SHELF_Z = -0.2; // heights; the shelf's front edge
const RAIL = { y: 2.13, z: -0.5, r: 0.0125 };
const PLANE = -0.41; // where the clothes hang: well behind the edge of the recess, which hides them from the side
const HOOK = 0.017;
const GLOW = [1.0, 0.8, 0.6]; // linear, as in the shoe wall's niches

/** Hidden strips: along x [y, z, strength], and upright ones at both sides [x, z, strength]. `soft`: how wide a strip works, m. */
const SOFT = 0.32;
const UNDER = [[SHELF - SHELF_T - 0.01, SHELF_Z - 0.03, 1.25], [SHELF - SHELF_T - 0.01, BACK + 0.03, 0.34]]; // for all that is under the shelf
const OVER = [[LINTEL - 0.02, FRONT - 0.03, 0.5], [LINTEL - 0.02, BACK + 0.03, 0.2]]; // for the shelf's own compartment
const SIDES = [X - 0.015, FRONT - 0.035, 0.42];

function glowAt(p, n) {
  let sum = 0;
  for (const [y, z, k] of p.y > SHELF - SHELF_T / 2 ? OVER : UNDER) {
    const dy = y - p.y, dz = z - p.z, d = Math.hypot(dy, dz, 1e-3);
    sum += (k * Math.max(0, (n.y * dy + n.z * dz) / d)) / (d + SOFT);
  }
  for (const s of [-1, 1]) {
    const dx = s * SIDES[0] - p.x, dz = SIDES[1] - p.z, d = Math.hypot(dx, dz, 1e-3);
    sum += (SIDES[2] * Math.max(0, (n.x * dx + n.z * dz) / d)) / (d + SOFT);
  }
  return sum;
}
const f3 = (v) => v.toFixed(3);
const GLOW_GLSL = /* glsl */`
float cabinetGlow(vec3 p, vec3 n) {
  vec2 a = vec2(${f3(UNDER[0][0])} - p.y, ${f3(UNDER[0][1])} - p.z), b = vec2(${f3(UNDER[1][0])} - p.y, ${f3(UNDER[1][1])} - p.z);
  float da = length(a) + 1e-3, db = length(b) + 1e-3;
  float sum = ${f3(UNDER[0][2])} * max(0.0, dot(n.yz, a) / da) / (da + ${f3(SOFT)}) + ${f3(UNDER[1][2])} * max(0.0, dot(n.yz, b) / db) / (db + ${f3(SOFT)});
  for (int i = 0; i < 2; i++) {
    vec2 c = vec2((i == 0 ? -1.0 : 1.0) * ${f3(SIDES[0])} - p.x, ${f3(SIDES[1])} - p.z); float d = length(c) + 1e-3;
    sum += ${f3(SIDES[2])} * max(0.0, dot(n.xz, c) / d) / (d + ${f3(SOFT)});
  }
  return sum;
}`;
/** How much of the hall's own light finds its way in at depth z. */
const openAt = (z) => THREE.MathUtils.lerp(0.52, 1, THREE.MathUtils.smoothstep(z, -0.6, 0.05));
const smooth = (a, b, x) => THREE.MathUtils.smoothstep(x, a, b);
const edge = (d, s) => Math.exp(-Math.max(0, d) / s);

// ------------------------------------------------------------------ materials
/** Oak and painted bronze with their light in the vertices: colour r - 1 warm light, g how open, b the tone (negative: bronze). */
function insideMaterial(M) {
  const m = new THREE.MeshStandardMaterial({ map: M.oak.map, roughness: 1, metalness: 0 });
  m.name = 'cabinet-oak';
  return ambientOnly(m, 'cabinet', {
    attributes: 'attribute vec3 color;', pars: 'varying vec3 vBaked;', vertex: 'vBaked = vec3(color.r - 1.0, color.gb);',
    // the hall's oak, a quieter grain: half of the picture, half of its mean colour
    albedo: `diffuseColor.rgb = vBaked.z < 0.0 ? vec3(0.125, 0.094, 0.068) * -vBaked.z : mix(vec3(0.355, 0.262, 0.178), diffuseColor.rgb, vec3(0.42, 0.42, 0.40)) * vBaked.z;`,
    glow: `reflectedLight.indirectDiffuse *= vBaked.y; reflectedLight.indirectDiffuse += diffuseColor.rgb * vec3(${GLOW.map(f3).join(', ')}) * vBaked.x;`,
  });
}

function clothMaterial(map, out) {
  const m = new THREE.MeshStandardMaterial({ map, roughness: 1, metalness: 0, transparent: true, alphaTest: 0.3, color: new THREE.Color(0.86, 0.855, 0.845) });
  m.name = 'cabinet-cloth';
  return ambientOnly(m, 'cloth', {
    uniforms: { uOut: out }, attributes: `uniform float uOut;\nattribute float aShade;\n${GLOW_GLSL}`, pars: 'varying vec2 vLit;',
    // the vertices are in the bay's frame already, at rest; uOut: how far the piece has come forward
    vertex: `{ vec3 p = position + vec3(0.0, 0.0, uOut); vLit = vec2(cabinetGlow(p, normal), mix(0.52, 1.0, smoothstep(-0.6, 0.05, p.z)) * aShade); }`,
    albedo: 'diffuseColor.rgb = diffuseColor.rgb * 0.98 + 0.014;', // no cloth is as black as a cut-out photo: its folds have to show
    glow: `reflectedLight.indirectDiffuse *= vLit.y; reflectedLight.indirectDiffuse += diffuseColor.rgb * vec3(${GLOW.map(f3).join(', ')}) * vLit.x;`,
  });
}

// ------------------------------------------------------------------ the recess
class Shell {
  constructor() { this.parts = []; }
  /** Adds a geometry already in place, lit by `f(p, n)` -> [light, open]; `tone` as in insideMaterial. */
  add(g, tone, f = null) {
    g = normalizeAttributes(g);
    const p = g.attributes.position, n = g.attributes.normal, c = g.attributes.color, P = new THREE.Vector3(), N = new THREE.Vector3();
    for (let i = 0; i < p.count; i++) {
      P.fromBufferAttribute(p, i); N.fromBufferAttribute(n, i);
      const [l, o] = f ? f(P, N) : [glowAt(P, N), openAt(P.z)];
      c.setXYZ(i, 1 + l, o, tone);
    }
    this.parts.push(g);
    return this;
  }
  /** A flat board: `w` x `h` cut into cells, turned and moved; the grain runs along its height (or its width: `across`). */
  board(w, h, turn, at, tone, { nx = 1, ny = 1, across = false, shift = 0, f = null } = {}) {
    const g = new THREE.PlaneGeometry(w, h, nx, ny), uv = g.attributes.uv, p = g.attributes.position;
    for (let i = 0; i < uv.count; i++) { const a = p.getX(i) / 1.2 + shift, b = p.getY(i) / 1.2 + shift * 1.7; uv.setXY(i, across ? b : a, across ? a : b); }
    if (turn) g.applyMatrix4(turn);
    return this.add(g.translate(...at), tone, f);
  }
  build() {
    const g = new THREE.BufferGeometry();
    for (const k of ['position', 'normal', 'uv', 'color']) {
      const list = this.parts.map((x) => x.attributes[k]), out = new Float32Array(list.reduce((s, a) => s + a.array.length, 0));
      let o = 0; for (const a of list) { out.set(a.array, o); o += a.array.length; }
      g.setAttribute(k, new THREE.BufferAttribute(out, list[0].itemSize));
    }
    return g;
  }
}

function recess() {
  const S = new Shell(), RX = (a) => new THREE.Matrix4().makeRotationX(a), RY = (a) => new THREE.Matrix4().makeRotationY(a);
  const D = FRONT - BACK, zc = (FRONT + BACK) / 2, third = CABINET.W / 3, gap = 0.007, BR = -1;
  const lit = (corner) => (p, n) => [glowAt(p, n), openAt(p.z) * corner(p)];
  const nook = (d, s = 0.12, k = 0.34) => 1 - k * edge(d, s);

  // the back, in three boards, from the plinth to the shelf and over it
  for (let i = 0; i < 3; i++) {
    const x = (i - 1) * third;
    S.board(third - gap, SHELF - PLINTH, null, [x, (SHELF + PLINTH) / 2, BACK], [1, 0.96, 1.03][i], { nx: 10, ny: 26, shift: 0.31 * i, f: lit((p) => nook(p.y - PLINTH) * nook(SHELF - SHELF_T - p.y, 0.06, 0.2) * nook(X - Math.abs(p.x))) });
    S.board(third - gap, LINTEL - SHELF, null, [x, (LINTEL + SHELF) / 2, BACK], [0.97, 1.02, 0.98][i], { nx: 10, ny: 8, shift: 0.31 * i + 0.5, f: lit((p) => nook(p.y - SHELF, 0.07) * nook(X - Math.abs(p.x))) });
  }
  S.board(CABINET.W, LINTEL - PLINTH, null, [0, (LINTEL + PLINTH) / 2, BACK - 0.004], 0.4, { f: () => [0, 0.3] }); // the joints between them
  for (const k of [-1, 1]) {
    const turn = RY(-k * Math.PI / 2);
    S.board(D, SHELF - PLINTH, turn, [k * (X - 0.003), (SHELF + PLINTH) / 2, zc], 1, { nx: 8, ny: 22, shift: 0.2 + 0.1 * k, f: lit((p) => nook(p.z - BACK) * nook(p.y - PLINTH) * nook(SHELF - SHELF_T - p.y, 0.05, 0.2)) });
    S.board(D, LINTEL - SHELF, turn, [k * (X - 0.003), (LINTEL + SHELF) / 2, zc], 0.98, { nx: 8, ny: 6, shift: 0.6, f: lit((p) => nook(p.z - BACK) * nook(p.y - SHELF, 0.07)) });
  }
  // the lintel's underside with the glow of the strips in it; the shelf: top, edge, underside
  const strip = (z, zs) => zs.reduce((s, [q, k]) => s + k * edge(Math.abs(z - q), 0.045), 0);
  S.board(CABINET.W, D, RX(Math.PI / 2), [0, LINTEL, zc], 1, { across: true, nx: 2, ny: 12, f: (p) => [0.1 + strip(p.z, [[OVER[0][1], 0.85], [OVER[1][1], 0.5]]), 0.6] });
  const depth = SHELF_Z - BACK;
  S.board(CABINET.W, depth, RX(-Math.PI / 2), [0, SHELF, BACK + depth / 2], 1.02, { across: true, nx: 20, ny: 8, shift: 0.44, f: lit((p) => nook(p.z - BACK) * nook(X - Math.abs(p.x), 0.08)) });
  S.board(CABINET.W, SHELF_T, null, [0, SHELF - SHELF_T / 2, SHELF_Z], 1.02, { across: true, shift: 0.7, f: () => [0.2, 0.86] });
  S.board(CABINET.W, depth, RX(Math.PI / 2), [0, SHELF - SHELF_T, BACK + depth / 2], 0.98, { across: true, nx: 2, ny: 14, shift: 0.7, f: (p) => [strip(p.z, [[UNDER[0][1], 1.0], [UNDER[1][1], 0.55]]) + 0.12, 0.55] });
  // the plinth: its top, and three fronts
  S.board(CABINET.W, D, RX(-Math.PI / 2), [0, PLINTH, zc], 1.02, { across: true, nx: 24, ny: 8, shift: 0.15, f: lit((p) => nook(p.z - BACK) * nook(X - Math.abs(p.x))) });
  S.board(CABINET.W, 0.026, null, [0, PLINTH - 0.013, FRONT + 0.006], 1.02, { across: true, shift: 0.15, f: () => [0.05, 0.86] });
  const face = (y0, y1, a, b) => (p) => { const t = smooth(y0, y1, p.y); return [a + (b - a) * t, 0.84 + 0.1 * t]; }; // as the front of the shoe wall: a little lit from above
  for (let i = 0; i < 3; i++) {
    const x = (i - 1) * third;
    S.board(third - 0.007, PLINTH - Y0 - 0.034, null, [x, (PLINTH + Y0) / 2 - 0.016, FRONT], [0.97, 1.02, 0.99][i], { nx: 1, ny: 4, across: true, shift: 0.23 * i + 0.1, f: face(Y0, PLINTH, 0.12, 0.17) });
    // over the lintel: quiet oak doors, shut
    S.board(third - 0.007, TOP - LINTEL - 0.006, null, [x, (TOP + LINTEL) / 2, FRONT], [1.01, 0.97, 1.0][i], { nx: 1, ny: 8, shift: 0.29 * i + 0.05, f: face(LINTEL, TOP, 0.2, 0.28) });
  }
  S.board(CABINET.W, PLINTH - Y0, null, [0, (PLINTH + Y0) / 2, FRONT - 0.012], 0.4, { f: () => [0, 0.3] });
  S.board(CABINET.W, TOP - LINTEL, null, [0, (TOP + LINTEL) / 2, FRONT - 0.012], 0.4, { f: () => [0, 0.3] });
  // the way the leaves go: dark, between the frame and the oak
  const deep = 0.016 - FRONT, zs = -deep / 2;
  for (const k of [-1, 1]) S.board(deep, CABINET.H, RY(-k * Math.PI / 2), [k * (X + 0.004), Y0 + CABINET.H / 2, zs], BR * 0.5, { f: () => [0, 0.5] });
  S.board(CABINET.W + 0.02, deep, RX(-Math.PI / 2), [0, Y0, zs], BR * 0.6, { f: () => [0.05, 0.7] });
  S.board(CABINET.W + 0.02, deep, RX(Math.PI / 2), [0, TOP, zs], BR * 0.5, { f: () => [0, 0.5] });
  return S.build();
}

// ------------------------------------------------------------------ bronze: rail, brackets, pins, hooks, clips
const rod = (len, r, axis, at, seg = 14) => {
  const g = new THREE.CylinderGeometry(r, r, len, seg, 1);
  if (axis === 'x') g.rotateZ(Math.PI / 2); else if (axis === 'z') g.rotateX(Math.PI / 2);
  return g.translate(...at);
};
const merge = (list) => { const S = new Shell(); for (const g of list) S.parts.push(normalizeAttributes(g)); return S.build(); };

function railGeometry() {
  const parts = [rod(CABINET.W, RAIL.r, 'x', [0, RAIL.y, RAIL.z], 18)];
  // held by the shelf, at the joints of the back
  const h = SHELF - SHELF_T - RAIL.y;
  for (const x of [-CABINET.W / 6, CABINET.W / 6]) parts.push(rod(h, 0.006, 'y', [x, RAIL.y + h / 2, RAIL.z]), rod(0.004, 0.018, 'y', [x, SHELF - SHELF_T - 0.002, RAIL.z]));
  for (const k of [-1, 1]) parts.push(rod(0.008, 0.026, 'x', [k * (X - 0.004), RAIL.y, RAIL.z], 20));
  // a fine bronze line round the recess and round the three fields
  const line = 0.012;
  for (const y of [LINTEL, PLINTH]) parts.push(box(CABINET.W, line * 0.7, 0.02).translate(0, y + (y === PLINTH ? -0.031 : 0.003), FRONT + 0.002));
  for (const k of [-1, 1]) parts.push(box(line, CABINET.H, 0.016).translate(k * (X - line / 2), Y0 + CABINET.H / 2, FRONT + 0.004));
  return merge(parts);
}

/** A pin across the rail with a hook on it; the hook's stem goes down `stem` below the pin. In the piece's own place: x = 0, the rail's height, z = PLANE. */
function hookGeometry(stem) {
  const pts = [], R = HOOK, cy = -0.01;
  for (let i = 0; i <= 18; i++) { const a = THREE.MathUtils.lerp(-0.5, Math.PI * 1.22, i / 18); pts.push(new THREE.Vector3(Math.cos(a) * R, cy + Math.sin(a) * R, 0)); } // from the open tip over the pin
  pts.push(new THREE.Vector3(-0.006, cy - R * 1.25, 0), new THREE.Vector3(0, cy - R * 1.7, 0), new THREE.Vector3(0, -stem, 0));
  const back = PLANE - RAIL.z + RAIL.r + 0.006, front = 0.018; // it ends just behind the rail
  return merge([
    new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts, false, 'centripetal'), 40, 0.0023, 7),
    rod(back + front, 0.0048, 'z', [0, 0, (front - back) / 2]), rod(0.004, 0.0085, 'z', [0, 0, front], 16),
  ]);
}

/** A wooden hanger's shoulders: `half` to each side, sloping, its crest at y = 0. */
function shouldersGeometry(half = 0.205) {
  const s = new THREE.Shape(), drop = 0.075;
  s.moveTo(-0.02, 0); s.quadraticCurveTo(0, 0.008, 0.02, 0);
  s.bezierCurveTo(0.07, -0.012, half * 0.7, -drop * 0.55, half, -drop); s.quadraticCurveTo(half + 0.008, -drop - 0.018, half - 0.01, -drop - 0.02);
  s.bezierCurveTo(half * 0.7, -drop * 0.55 - 0.036, 0.08, -0.052, 0, -0.044);
  s.bezierCurveTo(-0.08, -0.052, -half * 0.7, -drop * 0.55 - 0.036, -half + 0.01, -drop - 0.02); s.quadraticCurveTo(-half - 0.008, -drop - 0.018, -half, -drop);
  s.bezierCurveTo(-half * 0.7, -drop * 0.55, -0.07, -0.012, -0.02, 0);
  const g = new THREE.ExtrudeGeometry(s, { depth: 0.012, bevelEnabled: true, bevelSize: 0.003, bevelThickness: 0.003, bevelSegments: 2, curveSegments: 8 });
  return g.translate(0, 0, -0.03);
}

// ------------------------------------------------------------------ clothes
const bytes = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/** The garment's grid in the bay's frame: its picture's middle at x, its hold at height `y`. */
function clothGeometry(item, x, y, seed) {
  const [nx, ny] = item.grid, R = bytes(item.relief), g = new THREE.PlaneGeometry(item.w, item.h, nx, ny);
  const p = g.attributes.position, uv = g.attributes.uv, shade = new Float32Array(p.count), low = item.kind === 'bottom';
  const thick = low ? 0.04 : 0.05, cx = item.hold.x, fold = 0.105 + 0.02 * ((seed * 0.37) % 1);
  for (let i = 0; i < p.count; i++) {
    const px = p.getX(i), v = 1 - uv.getY(i), h = R[i] / 255, down = smooth(0.18, 1, v), q = px - cx;
    const folds = Math.sin((px / fold) * Math.PI * 2 + seed * 2.1 + v * 1.3) + 0.6 * Math.sin((px / fold) * Math.PI * 3.3 + seed + v * 2.2);
    p.setXYZ(i, px - cx + x, y + item.hold.y - v * item.h, PLANE + thick * h + 0.0055 * folds * down * h - 0.32 * q * q - (low ? 0 : 0.012 * down));
    shade[i] = 0.72 + 0.28 * h; // the turned-away rim is a little darker
  }
  g.computeVertexNormals();
  g.setAttribute('aShade', new THREE.BufferAttribute(shade, 1));
  g.computeBoundingSphere();
  g.boundingSphere.radius += 0.3; // it comes forward
  return g;
}

/** Every piece's soft shade on the back, in one texture and one draw. */
function shadesMesh(slots) {
  const CW = 48, CH = 80, n = slots.length, data = new Uint8Array(CW * CH * n * 4), pos = [], uv = [];
  slots.forEach(({ item, x, y }, s) => {
    const { size: [w, h], pad, data: raw } = item.shade, a = bytes(raw), W = item.w + 2 * pad, H = item.h + 2 * pad;
    for (let j = 0; j < CH; j++) for (let i = 0; i < CW; i++) {
      const v = a[Math.min(h - 1, Math.floor(((j + 0.5) / CH) * h)) * w + Math.min(w - 1, Math.floor(((i + 0.5) / CW) * w))];
      data[(j * CW * n + s * CW + i) * 4 + 3] = i === 0 || j === 0 || i === CW - 1 || j === CH - 1 ? 0 : v;
    }
    const x0 = x - item.hold.x - W / 2, top = y + item.hold.y + pad - 0.05, z = BACK + 0.004, u0 = s / n, u1 = (s + 1) / n, X0 = Math.max(x0, -X), X1 = Math.min(x0 + W, X);
    const U = (q) => THREE.MathUtils.lerp(u0, u1, (q - x0) / W), low = Math.max(top - H, PLINTH), V = (top - low) / H;
    for (const [a1, b1, c, d] of [[X0, top, U(X0), 0], [X0, low, U(X0), V], [X1, low, U(X1), V], [X0, top, U(X0), 0], [X1, low, U(X1), V], [X1, top, U(X1), 0]]) { pos.push(a1, b1, z); uv.push(c, d); }
  });
  const map = new THREE.DataTexture(data, CW * n, CH);
  map.minFilter = map.magFilter = THREE.LinearFilter; map.needsUpdate = true;
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  const mesh = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ map, color: 0x1a120b, transparent: true, opacity: 0.62, depthWrite: false, fog: false, toneMapped: false }));
  mesh.name = 'cabinet-shades'; mesh.renderOrder = 0;
  return mesh;
}

const loader = new THREE.TextureLoader(new THREE.LoadingManager()); // not the hall's own: its loading screen is long gone
async function picture(url) {
  const t = await loader.loadAsync(url);
  t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
  return t;
}

/**
 * `spec`: { list, rail } from config.json: where wardrobe.json lies, and which pieces hang on the rail, left to right.
 * Resolves once every file is here.
 */
export async function buildWardrobe({ M, spec, front }) {
  const r = await fetch(assetUrl(spec.list));
  if (!r.ok) throw new Error(`${spec.list}: ${r.status}`);
  const { items } = await r.json(), base = spec.list.replace(/[^/]*$/, '');
  const byId = new Map(items.map((i) => [i.id, i])), rail = (spec.rail ?? items.map((i) => [i.id])).map((s) => byId.get([].concat(s)[0])).filter(Boolean);
  if (!rail.length) throw new Error('в списке нет вещей для штанги');
  const maps = await Promise.all(rail.map((i) => picture(assetUrl(base + i.photo))));

  // as much air between one and the next as at the two ends
  const wide = rail.reduce((s, i) => s + i.w, 0), air = (CABINET.W - wide) / (rail.length + 1);
  let at = -X;
  const slots = rail.map((item, k) => {
    at += air; const x = at + item.w / 2 + item.hold.x; at += item.w;
    const low = item.kind === 'bottom';
    return { item, x, y: RAIL.y - (low ? 0.112 : 0.071), low, out: { value: 0 }, map: maps[k] };
  });

  const root = new THREE.Group();
  root.name = 'wardrobe';
  const put = (g, mat, name, parent = root) => { const o = new THREE.Mesh(g, mat); o.name = name; parent.add(o); return o; };
  // the wall round the opening, in place of the whole one: its picture runs on over the joints
  const [ww, wh] = front.wall, wallPiece = (x0, x1, y0, y1, d) => {
    const g = box(x1 - x0, y1 - y0, d, 3.0), uv = g.attributes.uv, cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) + cx / 3, uv.getY(i) + (cy - wh / 2) / 3);
    return g.translate(cx, cy, -d / 2);
  }, in_ = 0.03; // its cut edge lies behind the bronze frame
  const wall = put(merge([wallPiece(-ww / 2, -X - in_, Y0 - in_, TOP + in_, 0.012), wallPiece(X + in_, ww / 2, Y0 - in_, TOP + in_, 0.012), wallPiece(-ww / 2, ww / 2, TOP + in_, wh, 0.12), wallPiece(-ww / 2, ww / 2, 0, Y0 - in_, 0.12)]), front.plasterWall, 'cabinet-wall-open');
  wall.receiveShadow = true;

  const oak = insideMaterial(M);
  const light = (p, n) => [glowAt(p, n) * 1.15 + 0.02, openAt(p.z)];
  const inside = new Shell();
  inside.parts.push(recess());
  inside.add(railGeometry(), -0.5, light);
  put(inside.build(), oak, 'cabinet-oak');
  root.add(shadesMesh(slots));

  for (const s of slots) {
    s.group = new THREE.Group();
    s.group.name = `piece-${s.item.id}`;
    root.add(s.group);
    const hanger = new Shell().add(hookGeometry(s.low ? 0.085 : RAIL.y - s.y + s.item.hold.sink).translate(s.x, RAIL.y, PLANE), -0.6, light);
    if (s.low) { // a straight bar with two clips that bite the waistband
      const [a, b] = s.item.hold.span.map((v) => v - s.item.hold.x + s.x), half = (b - a) / 2 + 0.012, y = RAIL.y - 0.09;
      hanger.add(box(half * 2, 0.02, 0.013, 1.2).translate(s.x, y, PLANE), 0.6, light);
      for (const c of [a + 0.045, b - 0.045]) {
        for (const g of [box(0.026, 0.046, 0.004).translate(c, y - 0.028, PLANE + 0.036), box(0.026, 0.006, 0.044).translate(c, y - 0.003, PLANE + 0.016), box(0.018, 0.008, 0.008).translate(c, y - 0.046, PLANE + 0.04)]) hanger.add(g, -0.62, light);
      }
    } else hanger.add(shouldersGeometry(s.item.hold.half).translate(s.x, s.y - s.item.hold.sink, PLANE), 0.6, light);
    put(hanger.build(), oak, 'hanger', s.group);
    const cloth = put(clothGeometry(s.item, s.x, s.y, s.x * 7 + 3), clothMaterial(s.map, s.out), 'cloth', s.group);
    cloth.renderOrder = 1;
  }
  return { root, slots, maps, update() {} };
}
