import * as THREE from 'three';
import { loadTexture } from '../core/assets.js';
import { ambientOnly, dissolveNear } from './ambientOnly.js';
import { mulberry32 } from './trees.js';

/**
 * The winter fir, grown in code: a trunk, branches in a golden-angle spiral, and flat sprays of needles
 * (scripts/build-fir.mjs) along them, all instanced. The light in it is worked out here, once, and carried
 * by the instances: how deep in the crown a spray sits, and how much the small lamps near it warm it.
 * The lamps themselves are emissive discs; nothing in the tree is a light source, and nothing blinks.
 */
const UP = new THREE.Vector3(0, 1, 0);
const smooth = (a, b, x) => THREE.MathUtils.smoothstep(x, a, b);

/** How far the crown reaches from the trunk at height y (m over the soil). */
function reachAt(y, { height, clear, radius }) {
  const t = (y - clear) / (height - clear);
  if (t >= 1) return 0;
  return radius * (1 - Math.max(t, 0)) ** 0.9 * (t < 0 ? Math.max(0, 1 + t * 5) : 1);
}

export function generateFir({ seed = 1, height = 4.3, clear = 0.42, radius = 1.27, branches = 210, lamps = 420, balls = 30 } = {}) {
  const rng = mulberry32(seed), shape = { height, clear, radius };
  const sprays = [], sticks = [], tips = [];
  const golden = Math.PI * (3 - Math.sqrt(5));

  const spray = (at, dir, roll, len, wide = 1) => {
    // a frame along the spray: x to its tip, y its upper face
    const x = dir.clone().normalize(), z = new THREE.Vector3().crossVectors(x, UP);
    if (z.lengthSq() < 1e-4) z.set(0, 0, 1);
    z.normalize();
    const y = new THREE.Vector3().crossVectors(z, x).applyAxisAngle(x, roll);
    z.crossVectors(x, y);
    const m = new THREE.Matrix4().makeBasis(x.clone().multiplyScalar(len), y.clone().multiplyScalar(len), z.clone().multiplyScalar(len * wide)).setPosition(at);
    sprays.push({ m, at: at.clone(), x, y, len });
  };

  for (let k = 0; k < branches; k++) {
    // closer together towards the top, where the branches are short
    const t = ((k + 0.5) / branches) ** 0.86, y0 = clear + (height - 0.16 - clear) * t;
    const a = k * golden + (rng() - 0.5) * 0.35, out = new THREE.Vector3(Math.sin(a), 0, Math.cos(a)), side = new THREE.Vector3(Math.cos(a), 0, -Math.sin(a));
    const L = Math.max(0.1, reachAt(y0, shape) * (0.88 + rng() * 0.2));
    // the low branches hang under their weight, the top ones still reach for the light
    const lift = THREE.MathUtils.lerp(-0.2, 0.95, t ** 1.7) + (rng() - 0.5) * 0.12;
    const at = (s) => out.clone().multiplyScalar(0.03 + L * s).add(new THREE.Vector3(0, y0 + L * (lift * s - 0.2 * s * s + 0.13 * s ** 4), 0));
    const along = (s) => at(s + 0.02).sub(at(s - 0.02)).normalize();
    sticks.push({ a: at(0), b: at(0.6), r: 0.005 + 0.008 * (L / radius) });
    const size = (0.23 + Math.min(L, 1.3) * 0.15) * (0.9 + rng() * 0.2);
    const tip = at(1 - (size * 0.72) / Math.max(L, size));
    if (L < 0.3) { // the crown: single sprigs, shorter and steeper towards the leader
      spray(at(0), along(0.5), (rng() - 0.5) * 1.6, 0.13 + L * 0.85, 0.85);
      continue;
    }
    spray(tip, along(0.85), (rng() - 0.5) * 0.7, size);
    tips.push({ p: tip.clone().addScaledVector(along(0.9), size * 0.5), out });
    const n = Math.max(1, Math.round(L / 0.24));
    for (let i = 0; i < n; i++) for (const s of [-1, 1]) {
      const u = 0.26 + (0.62 * (i + (s > 0 ? 0.5 : 0) + rng() * 0.3)) / n;
      const d = along(u).addScaledVector(side, s * (0.95 + rng() * 0.45));
      d.y += (rng() - 0.42) * 0.6;
      spray(at(u), d, s * 0.25 + (rng() - 0.5) * 1.1, size * (1.12 - 0.3 * u));
    }
    // along the branch itself, one after another: the wood stays clothed to the inside
    for (let u = 0.16; u < 0.72; u += (size * 0.62) / L) { const d = along(u); d.y += 0.12; spray(at(u).add(new THREE.Vector3(0, 0.012, 0)), d, (rng() - 0.5) * 0.9, size * 1.08); }
    // one deep in by the trunk, filling the inside
    if (L > 0.5) for (const s of [k % 2 ? -1 : 1]) { const d = along(0.3).addScaledVector(side, s * (0.3 + rng())); d.y += (rng() - 0.5) * 1.1; spray(at(0.1 + rng() * 0.16), d, (rng() - 0.5) * 2, size * 1.2); }
    // one over the branch and one hanging under it close the gap to the next whorl
    { const d = along(0.55); d.y += 0.5 + rng() * 0.3; spray(at(0.5 + rng() * 0.15), d, (rng() - 0.5) * 1.4, size * 0.85); }
    { const d = along(0.6); d.y -= 0.55 + rng() * 0.3; spray(at(0.42 + rng() * 0.25), d.addScaledVector(side, (rng() - 0.5) * 0.9), (rng() - 0.5) * 1.6, size * 0.9); }
  }
  // the skirt: a ring of hanging sprays closes the crown over the tub
  for (let i = 0; i < 26; i++) {
    const a = (i + rng() * 0.6) * (Math.PI * 2 / 26), out = new THREE.Vector3(Math.sin(a), 0, Math.cos(a)), ring = i % 2;
    spray(out.clone().multiplyScalar(0.12 + ring * 0.2).setY(clear + 0.16 + ring * 0.05), out.clone().setY(-0.35 - rng() * 0.35), (rng() - 0.5) * 0.8, 0.4 + rng() * 0.08);
  }
  // an inner shell halfway in: what shows between the branches is more needles, not the core
  for (let i = 0; i < 190; i++) {
    const t = ((i + 0.5) / 190) ** 0.8, y = clear + 0.35 + (height - 1.3 - clear) * t, a = i * golden * 1.7, out = new THREE.Vector3(Math.sin(a), 0, Math.cos(a));
    const d = out.clone().setY((rng() - 0.35) * 1.3).addScaledVector(new THREE.Vector3(out.z, 0, -out.x), (rng() - 0.5) * 1.4);
    spray(out.clone().multiplyScalar(reachAt(y, shape) * 0.4).setY(y), d, (rng() - 0.5) * 2.4, 0.3 + rng() * 0.1);
  }
  // the leader
  for (let i = 0; i < 3; i++) spray(new THREE.Vector3(0, height - 0.3 + i * 0.02, 0), new THREE.Vector3((rng() - 0.5) * 0.08, 1, (rng() - 0.5) * 0.08), i * 1.05, 0.3 - i * 0.04, 0.42);

  const depth = (p) => (1 - Math.hypot(p.x, p.z) / Math.max(reachAt(p.y, shape), 0.12)) * smooth(0, 0.7, height - p.y); // 0 at the outline, 1 at the trunk
  // the outer ones first: what they cover need not be shaded
  const place = (s) => depth(s.at.clone().addScaledVector(s.x, s.len * 0.6)) - (s.keep ?? 0), byDepth = (a, b) => place(a) - place(b);
  sprays.sort(byDepth);

  // ---------- lamps: evenly over the crown, on the sprays themselves, a few deeper in ----------
  const lit = [];
  const free = (list, p, d) => list.every((q) => q.distanceToSquared(p) > d * d);
  for (let tries = 0, gap = 0.2; tries < 24000 && lit.length < lamps; tries++) {
    if (tries % 4000 === 3999) gap *= 0.9;
    const s = sprays[Math.floor(rng() * sprays.length)], u = 0.35 + rng() * 0.6;
    const p = s.at.clone().addScaledVector(s.x, s.len * u).addScaledVector(s.y, 0.012);
    if (depth(p) > (rng() < 0.12 ? 0.55 : 0.24) || !free(lit, p, gap)) continue;
    lit.push(p);
  }

  for (const s of sprays) { s.row = rng() < 0.5 ? 0 : 1; s.tone = 0.88 + rng() * 0.24; }

  // what fills the gaps between the branches, on a dice of its own (the lamps and the ornaments keep their places):
  // a second shell closer to the trunk, and more twigs low down, where the branches lie far apart
  const within = mulberry32(seed + 77), first = sprays.length;
  for (let i = 0; i < 260; i++) {
    const t = ((i + 0.5) / 260) ** 0.85, y = clear + 0.3 + (height - 1.2 - clear) * t, a = i * golden * 1.31, out = new THREE.Vector3(Math.sin(a), 0, Math.cos(a));
    const d = out.clone().setY(-0.5 + within() * 1.3).addScaledVector(new THREE.Vector3(out.z, 0, -out.x), (within() - 0.5) * 2.2);
    spray(out.clone().multiplyScalar(reachAt(y, shape) * 0.52).setY(y), d, (within() - 0.5) * 2.4, 0.27 + within() * 0.12);
  }
  for (let i = 0; i < 150; i++) {
    const y = clear + 0.12 + 1.15 * within() ** 1.2, a = i * golden, out = new THREE.Vector3(Math.sin(a), 0, Math.cos(a));
    const d = out.clone().setY(-0.35 + within() * 0.55).addScaledVector(new THREE.Vector3(out.z, 0, -out.x), (within() - 0.5) * 1.5);
    spray(out.clone().multiplyScalar(reachAt(y, shape) * (0.28 + within() * 0.4)).setY(y), d, (within() - 0.5) * 1.2, 0.32 + within() * 0.1);
  }
  // and a curtain hanging round the trunk down to the tub: seen from the side the flat branches there are edges only
  const low = mulberry32(seed + 78);
  for (let i = 0; i < 150; i++) {
    const ring = i % 4, a = i * golden, out = new THREE.Vector3(Math.sin(a), 0, Math.cos(a));
    const at = out.clone().multiplyScalar([0.09, 0.24, 0.42, 0.6][ring] + low() * 0.1).setY(clear + [0.1, 0.32, 0.46, 0.5][ring] + low() * [0.2, 0.3, 0.36, 0.4][ring]);
    const d = out.clone().multiplyScalar(0.55 + low() * 0.4).setY(-0.62 - low() * 0.4).addScaledVector(new THREE.Vector3(out.z, 0, -out.x), (low() - 0.5) * 0.9);
    spray(at, d, (low() - 0.5) * 0.9, 0.33 + low() * 0.1);
    sprays.at(-1).keep = 1; // never one of those left out from afar
  }
  for (const s of sprays.slice(first)) { s.row = within() < 0.5 ? 0 : 1; s.tone = 0.84 + within() * 0.24; }
  sprays.sort(byDepth);

  // ---------- what light finds each spray: shade inside the crown, warmth from the lamps by it ----------
  const warmth = (p) => { let w = 0; for (const q of lit) { const d2 = q.distanceToSquared(p); if (d2 < 0.1) w += 1 / (1 + d2 / 0.004) ** 2; } return Math.min(w, 1.3); };
  // how much of the sky over it a point still sees: the needles between, counted cell by cell on the way up and out
  const CELL = 0.11, N = 32, cells = new Float32Array(N * N * 48), cell = (x, y, z) => {
    const i = Math.floor(x / CELL + N / 2), j = Math.floor(y / CELL), k = Math.floor(z / CELL + N / 2);
    return i < 0 || k < 0 || j < 0 || i >= N || k >= N || j >= 48 ? -1 : i + N * (k + N * j);
  };
  const v = new THREE.Vector3();
  for (const s of sprays) for (const u of [0.2, 0.5, 0.8]) { const c = cell(...v.copy(s.at).addScaledVector(s.x, s.len * u).toArray()); if (c >= 0) cells[c] += s.len; }
  const sky = (p) => {
    const r = Math.max(Math.hypot(p.x, p.z), 0.05), ox = (p.x / r) * 0.5, oz = (p.z / r) * 0.5; let sum = 0;
    for (let q = 1; q <= 7; q++) { const c = cell(p.x + ox * q * CELL, p.y + 0.87 * q * CELL, p.z + oz * q * CELL); if (c >= 0) sum += cells[c]; }
    return Math.exp(-sum * 0.42);
  };
  // the tops of the branches light, what lies under them and further in dark: that is what draws the crown from afar
  const open = (p) => (1 - 0.5 * smooth(0.04, 0.75, depth(p))) * (0.36 + 1.1 * sky(p)) * (0.8 + 0.2 * smooth(0.2, 1.4, p.y));
  for (const s of sprays) {
    const p = [0.1, 0.55, 0.95].map((u) => s.at.clone().addScaledVector(s.x, s.len * u));
    s.warm = p.map(warmth); s.open = [open(p[0]), open(p[2])];
  }

  // ---------- a few ornaments, under the tips, larger below ----------
  const hung = [];
  for (let tries = 0, gap = 0.62; tries < 6000 && hung.length < balls; tries++) {
    if (tries % 800 === 799) gap *= 0.92;
    const { p, out } = tips[Math.floor(rng() * tips.length)], r = THREE.MathUtils.lerp(0.056, 0.036, p.y / height) * (0.9 + rng() * 0.2);
    const q = p.clone().addScaledVector(out, 0.015); q.y -= r + 0.028;
    if (hung.some((o) => o.p.distanceToSquared(q) < gap * gap)) continue;
    hung.push({ p: q, r, turn: rng() * 6.28 });
  }
  return { shape, sprays, sticks, lamps: lit, balls: hung };
}

/** The outline of a spray as a bent strip, cut close to the needles: an empty corner is still a pixel to shade. */
export function sprayGeometry() {
  const rows = [[0, 0.04], [0.1, 0.15], [0.3, 0.19], [0.56, 0.17], [0.965, 0.03]];
  const pos = [], uv = [], nor = [], idx = [];
  rows.forEach(([u, half], j) => {
    for (const v of [-1, 0, 1]) {
      const z = v * half;
      pos.push(u, 0.05 * Math.sin(Math.PI * u) - 0.1 * u * u - 0.22 * Math.abs(z), z);
      nor.push(0.06 * u, 1, v * 0.22); uv.push(u, 0.75 - z / 0.5 * 0.5);
    }
    if (!j) return;
    const a = (j - 1) * 3, b = j * 3;
    for (const c of [0, 1]) idx.push(a + c, a + c + 1, b + c, a + c + 1, b + c + 1, b + c);
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  return g;
}

const HAZE = 0.5; // a dark crown takes the haze's pale blue far more than the walls do, and turns teal and flat from the entrance
export const FILL = { from: 3.4, gain: 0.3 };
/** The sprays' picture. Many layers deep: one plain lookup each, no anisotropy. */
export const firMap = () => loadTexture('assets/tex/fir_diff.webp', { srgb: true, wrap: THREE.MirroredRepeatWrapping, aniso: false });

/** The needles: ambient light per vertex, the shade and the lamps' warmth from the instance, the colour from the atlas. */
function needleMaterial(map, axis) {
  const m = new THREE.MeshStandardMaterial({ name: 'fir', map, alphaTest: 0.5, side: THREE.DoubleSide });
  return ambientOnly(m, 'fir', {
    uniforms: { uAxis: { value: axis } },
    attributes: 'uniform vec2 uAxis; attribute vec3 aWarm; attribute vec4 aSpray; // warmth at foot, middle, tip; openness at foot and tip, atlas row, tone',
    pars: 'varying float vWarm, vOpen;',
    uv: `vMapUv.y -= aSpray.z * 0.5;
      vOpen = mix(aSpray.x, aSpray.y, uv.x) * aSpray.w;
      vWarm = uv.x < 0.5 ? mix(aWarm.x, aWarm.y, uv.x * 2.0) : mix(aWarm.y, aWarm.z, uv.x * 2.0 - 1.0);`,
    // lit as a whole crown, not card by card: the normals lean out from the trunk
    vertex: `vec3 o = (modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xyz; o.xz -= uAxis; o.y = 0.5 * length(o.xz) + 0.08; o = normalize(o);
      worldN = normalize(mix(dot(worldN, o) < 0.0 ? -worldN : worldN, o, 0.55));`,
    alphaFill: FILL, haze: HAZE,
    glow: `reflectedLight.indirectDiffuse *= vOpen * 1.3;
      totalEmissiveRadiance += (diffuseColor.rgb + 0.008) * vec3(1.0, 0.66, 0.42) * vWarm * 1.35; // paler than the lamps, or the green by them turns lime`,
  });
}

/** Lamps as round discs turned to the eye, never thinner than a pixel or so, or they would sparkle as one walks. */
function lampMaterial(uniforms) {
  const m = new THREE.MeshStandardMaterial({ name: 'lamps', color: 0x000000, emissive: new THREE.Color(1.0, 0.47, 0.16), emissiveIntensity: 5 });
  return ambientOnly(m, 'lamps', {
    uniforms, haze: HAZE, attributes: 'uniform float uPixel;', pars: 'varying vec2 vDisc; varying float vDim;',
    project: `
      vec4 mvPosition = modelViewMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
      float lampR = length(instanceMatrix[0].xyz), least = 1.05 * uPixel * -mvPosition.z / projectionMatrix[1][1];
      vDisc = position.xy; vDim = clamp(pow(lampR / max(least, 1e-5), 1.3), 0.4, 1.0);
      mvPosition.xy += position.xy * max(lampR, least);
      mvPosition.z += 0.018; // off the needles it sits on
      gl_Position = projectionMatrix * mvPosition;`,
    glow: '{ float r2 = dot(vDisc, vDisc); if (r2 > 1.0) discard; totalEmissiveRadiance *= vDim * (1.15 - 0.85 * r2); }',
  });
}

export const instanced = (geometry, material, matrices, shadow = true) => {
  const mesh = new THREE.InstancedMesh(geometry, material, matrices.length);
  matrices.forEach((m, i) => mesh.setMatrixAt(i, m));
  mesh.castShadow = mesh.receiveShadow = shadow;
  mesh.computeBoundingSphere();
  return mesh;
};

/** The fir as meshes, its foot at `at` (Vector3, world). */
export function buildFir(M, at, options) {
  const fir = generateFir(options), root = new THREE.Group(), { height } = fir.shape;
  root.name = 'fir';
  root.position.copy(at);

  const trunk = new THREE.CylinderGeometry(0.012, 0.075, height, 12, 6);
  trunk.translate(0, height / 2 - 0.06, 0);
  { const uv = trunk.attributes.uv; for (let i = 0; i < uv.count; i++) uv.setY(i, uv.getY(i) * height / 0.6); }
  const bark = ambientOnly(new THREE.MeshStandardMaterial({ name: 'fir-bark', map: M.bark.map, color: new THREE.Color(0.2, 0.165, 0.135) }), 'bark', { haze: HAZE });
  const wood = new THREE.Mesh(trunk, bark);
  wood.castShadow = wood.receiveShadow = true;

  const q = new THREE.Quaternion(), d = new THREE.Vector3();
  const stick = new THREE.CylinderGeometry(0.45, 1, 1, 5, 1, true).translate(0, 0.5, 0);
  const sticks = instanced(stick, bark, fir.sticks.map(({ a, b, r }) => {
    const l = d.subVectors(b, a).length();
    return new THREE.Matrix4().compose(a, q.setFromUnitVectors(UP, d.divideScalar(l)), new THREE.Vector3(r, l, r));
  }), false);

  // eight slices round the trunk, each a mesh of its own: three.js draws the nearest first, so the far side
  // of the crown is mostly hidden before it is shaded
  const leaf = sprayGeometry(), map = firMap(), needle = needleMaterial(map, new THREE.Vector2(at.x, at.z)), SLICES = 8, needles = [];
  for (let k = 0; k < SLICES; k++) {
    const mid = (k / SLICES) * Math.PI * 2, centre = new THREE.Vector3(Math.sin(mid) * 0.7, height * 0.4, Math.cos(mid) * 0.7);
    const own = fir.sprays.filter((s) => { const p = s.at.clone().addScaledVector(s.x, s.len * 0.5); return (Math.round((Math.atan2(p.x, p.z) / (Math.PI * 2)) * SLICES) + SLICES) % SLICES === k; });
    const g = new THREE.BufferGeometry().setIndex(leaf.index);
    for (const [name, a] of Object.entries(leaf.attributes)) g.setAttribute(name, a);
    const f32 = (pick, n) => new THREE.InstancedBufferAttribute(new Float32Array(own.flatMap(pick)), n);
    g.setAttribute('aWarm', f32((s) => s.warm, 3));
    g.setAttribute('aSpray', f32((s) => [...s.open, s.row, s.tone], 4));
    const off = new THREE.Matrix4().makeTranslation(-centre.x, -centre.y, -centre.z);
    const mesh = instanced(g, needle, own.map((s) => off.clone().multiply(s.m)));
    mesh.position.copy(centre);
    // the instances run from the outline inwards. On the far side of the trunk the inner ones are covered, from afar a
    // few of them everywhere: they drop out one by one as one walks away or round, from the inside, where nobody sees it
    const all = mesh.userData.all = own.length, dir = new THREE.Vector2(Math.sin(mid), Math.cos(mid)), eye = new THREE.Vector2();
    mesh.onBeforeRender = (_r, _s, camera) => {
      eye.set(camera.matrixWorld.elements[12] - at.x, camera.matrixWorld.elements[14] - at.z);
      const d = eye.length(), facing = eye.dot(dir) / Math.max(d, 0.01);
      const near = d < 1.6 ? 1 : 0.5 + 0.5 * smooth(-0.95, -0.25, facing);
      mesh.count = Math.round(all * near * (1 - 0.14 * smooth(8, 16, d)));
    };
    mesh.onBeforeShadow = () => { mesh.count = all; };
    needles.push(mesh);
  }

  // the inside of the crown, always in its own shade: seen through the gaps instead of the wall behind
  const profile = [];
  for (let i = 0; i <= 14; i++) { const y = 0.8 + ((height - 1.2) * i) / 14; profile.push(new THREE.Vector2(Math.max(0.02, reachAt(y, fir.shape) * 0.46 * (i % 2 ? 1 : 0.8)), y)); }
  profile.unshift(new THREE.Vector2(0.07, 0.16), new THREE.Vector2(0.15, 0.42), new THREE.Vector2(0.3, 0.62)); // down over the foot of the trunk
  const inside = new THREE.LatheGeometry(profile, 14);
  { const uv = inside.attributes.uv; for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getY(i) * 9, uv.getX(i) * 11); } // the sprays' own picture, pointing up and down it
  const core = new THREE.Mesh(inside, ambientOnly(new THREE.MeshStandardMaterial({ name: 'fir-inside', map, color: new THREE.Color(1.5, 1.5, 1.5) }), 'inside', {
    // between the painted twigs only deeper shade
    albedo: 'diffuseColor.rgb = mix(vec3(0.013, 0.028, 0.012), diffuseColor.rgb, smoothstep(0.1, 0.9, sampledDiffuseColor.a));', haze: HAZE,
  }));
  core.castShadow = core.receiveShadow = true;

  const uniforms = { uPixel: { value: 1 / 1000 } };
  const lamps = instanced(new THREE.PlaneGeometry(2, 2), lampMaterial(uniforms), fir.lamps.map((p) => new THREE.Matrix4().makeScale(0.0055, 0.0055, 0.0055).setPosition(p)), false);
  const size = new THREE.Vector2();
  lamps.onBeforeRender = (renderer) => { const t = renderer.getRenderTarget(); uniforms.uPixel.value = 2 / (t ? t.height : renderer.getDrawingBufferSize(size).y); };

  // matt ornaments: milk and champagne balls, turned oak drops
  const ball = new THREE.SphereGeometry(1, 18, 11), cap = new THREE.CylinderGeometry(0.17, 0.2, 0.22, 8).translate(0, 1.06, 0);
  const kinds = { milk: [], champagne: [], oak: [] };
  fir.balls.forEach((b, i) => kinds[['milk', 'champagne', 'milk', 'oak', 'champagne'][i % 5]].push(b));
  const hang = (list, k = 1) => list.map(({ p, r, turn }) => new THREE.Matrix4().compose(p, new THREE.Quaternion().setFromAxisAngle(UP, turn), new THREE.Vector3(r * k, r * k, r * k)));
  const plain = (name, color, roughness) => dissolveNear(new THREE.MeshStandardMaterial({ name, color, roughness, metalness: 0 }));
  const drop = new THREE.LatheGeometry([[0.02, -1.35], [0.2, -1.22], [0.52, -0.85], [0.82, -0.35], [0.92, 0.05], [0.84, 0.42], [0.6, 0.72], [0.56, 0.76], [0.6, 0.8], [0.4, 0.96], [0.02, 1.02]].map(([x, y]) => new THREE.Vector2(x, y)), 18);
  { const uv = drop.attributes.uv; for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * 0.22, uv.getY(i) * 0.16); }
  const oak = dissolveNear(new THREE.MeshStandardMaterial({ name: 'oak-drops', map: M.oak.map, color: new THREE.Color(1.0, 0.98, 1.0), roughness: 0.75 }));
  const ornaments = new THREE.Group();
  ornaments.add(
    instanced(ball, plain('milk', new THREE.Color(0.74, 0.69, 0.61), 0.68), hang(kinds.milk)),
    instanced(ball, plain('champagne', new THREE.Color(0.55, 0.43, 0.275), 0.55), hang(kinds.champagne)),
    instanced(drop, oak, hang(kinds.oak, 0.95)),
    instanced(cap, M.bronze, hang(fir.balls), false),
  );
  // before the rest of the hall, the inside first: what the crown covers, wall or far branches, need not be shaded
  core.renderOrder = -2;
  for (const o of [wood, sticks, ...needles]) o.renderOrder = -1;
  root.add(core, wood, sticks, ...needles, ornaments, lamps);
  return { root, fir };
}
