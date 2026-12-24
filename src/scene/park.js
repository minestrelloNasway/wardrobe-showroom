import * as THREE from 'three';
import { Batch, box, planarUVxz, flatRing, cylinderShell, edgeFollowUV, smoothOutline, innerEdge, bentBand } from './geo.js';
import { Skirts, footOf } from './skirts.js';
import { generateOlive, generateTopiary, mulberry32 } from './trees.js';
import { addFoliageShading, addSightFade } from './foliage.js';
import { addMacroVariation, patchShader } from './materials.js';
import { loadGLTF, pbrSet } from '../core/assets.js';
import { ATRIUM } from './atrium.js';
import { DECK, PLANTER, BEDS, BED_H, BED_RIM, bedOutline, deckOutline, offsetPolygon, pointInPolygon } from './layout.js';

const RIM_SETBACK = 0.035; // how far the beds' stone stands back under the oak seat

/**
 * The little park: an off-centre oak deck around a big olive in a stone planter (moss and low
 * greenery at its foot), and a few planted beds of different shapes and sizes with oak seat rims,
 * each with its own tree, boxwood, ferns and calatheas. Stone urns by the passages, bowls on plinths.
 */
export async function buildPark(M, F) {
  const root = new THREE.Group();
  root.name = 'park';
  const solid = new Batch();
  const skirts = new Skirts();
  const obstacles = []; // circles {x, z, r} for walking

  // ---------- floating deck: elongated, turned and off-centre, so the room does not read as a ring ----------
  {
    const { H } = DECK;
    const outline = deckOutline();
    const toShape = (pts, S = THREE.Shape) => { const sh = new S(); pts.forEach((p, i) => (i ? sh.lineTo(p.x, -p.y) : sh.moveTo(p.x, -p.y))); sh.closePath(); return sh; };
    // dark recessed plinth under the overhang
    // (a slim warm reveal: at eye level a tall black one reads as a heavy stripe)
    const plinth = new THREE.ExtrudeGeometry(toShape(offsetPolygon(outline, -0.1)), { depth: 0.08, bevelEnabled: false, curveSegments: 1 });
    plinth.rotateX(-Math.PI / 2);
    solid.add(M.deckReveal, plinth);
    // boards in the deck's own frame (u along its length), clipped to the outline shrunk by the nosing
    const c = Math.cos(DECK.rot), sn = Math.sin(DECK.rot);
    const toLocal = (p) => { const dx = p.x - DECK.x, dz = p.y - DECK.z; return { u: sn * dx + c * dz, v: c * dx - sn * dz }; };
    const inner = offsetPolygon(outline, -0.13).map(toLocal);
    const edge = offsetPolygon(outline, -0.02).map(toLocal);
    // where a row line crosses a (convex) outline: [u0, u1] or null
    const span = (poly, v) => {
      const xs = [];
      for (let i = 0; i < poly.length; i++) {
        const a = poly[i], b2 = poly[(i + 1) % poly.length];
        if ((a.v - v) * (b2.v - v) <= 0 && a.v !== b2.v) xs.push(a.u + ((v - a.v) / (b2.v - a.v)) * (b2.u - a.u));
      }
      return xs.length < 2 ? null : [Math.min(...xs), Math.max(...xs)];
    };
    const toWorld = new THREE.Matrix4().makeRotationY(DECK.rot + Math.PI / 2).setPosition(DECK.x, 0, DECK.z);
    const rng = mulberry32(7);
    const bw = 0.145, gap = 0.008;
    const vMin = Math.min(...inner.map((p) => p.v)), vMax = Math.max(...inner.map((p) => p.v));
    for (let v = vMin + bw / 2; v < vMax; v += bw + gap) {
      // board ends tuck under the nosing: reach the inset outline along both long edges of the board
      // (so no wedge-shaped gaps on the curves), but never past the deck's own edge
      const sa = span(inner, v - bw / 2), sb = span(inner, v + bw / 2), ea = span(edge, v - bw / 2), eb = span(edge, v + bw / 2);
      if (!sa && !sb) continue;
      const lo = [sa, sb].filter(Boolean), hi = [ea, eb].filter(Boolean);
      if (!hi.length) continue;
      const u0 = Math.max(Math.min(...lo.map((q) => q[0])), ...hi.map((q) => q[0]));
      const u1 = Math.min(Math.max(...lo.map((q) => q[1])), ...hi.map((q) => q[1]));
      if (u1 - u0 < 0.1) continue;
      let u = u0;
      while (u < u1 - 0.02) {
        // shorter than one repeat of the oak map along the grain (3.1 m), so no board shows the same figure twice
        const len = Math.min(u1 - u, 1.3 + rng() * 1.6);
        const g = box(len - 0.004, 0.04, bw, 1.0);
        // every board its own cut of the veneer: offset, mirrored either way, grain a touch finer or coarser
        const uv = g.attributes.uv; const ou = rng() * 8, ov = rng() * 8;
        const fu = (rng() < 0.5 ? -1 : 1) * (0.78 + rng() * 0.14), fv = (rng() < 0.5 ? -1 : 1) * (0.29 + rng() * 0.05);
        for (let q = 0; q < uv.count; q++) { const uu = uv.getX(q), vv = uv.getY(q); uv.setXY(q, vv * fu + ou, uu * fv + ov); }
        // the board sides show only in the gaps: shade them nearly as the tops, so a gap narrower than a
        // pixel does not break into dark dots at a distance (the dark gap floor still draws the line near by)
        const nr = g.attributes.normal;
        for (let q = 0; q < nr.count; q++) {
          if (Math.abs(nr.getY(q)) > 0.5) continue;
          const x = nr.getX(q) * 0.3, z = nr.getZ(q) * 0.3, l = Math.hypot(x, 1, z);
          nr.setXYZ(q, x / l, 1 / l, z / l);
        }
        // local frame of the box: x along the board; the deck frame maps x -> its length
        g.translate(u + len / 2, H - 0.024, -v); // top 4 mm under the nosing, which covers the ends
        g.applyMatrix4(toWorld);
        const t = rng();
        const tone = 0.86 + t * 0.22, warm = 1 + (rng() - 0.5) * 0.06;
        const col = new Float32Array(g.attributes.position.count * 3);
        // the sides take the tops' tone here; M.oakDeck darkens them only where a gap is wide on screen
        for (let q = 0; q < col.length; q += 3) { col[q] = tone * warm; col[q + 1] = tone; col[q + 2] = tone / warm; }
        g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
        solid.add(M.oakDeck, g);
        u += len;
      }
    }
    // a shallow floor in the gaps, 3 mm under the board tops (see M.deckGap): the 8 mm gaps no longer
    // open onto dark board sides and the plinth, which at a distance broke into dotted lines
    const gapFloor = new THREE.ShapeGeometry(toShape(offsetPolygon(outline, -0.1)));
    gapFloor.rotateX(-Math.PI / 2); gapFloor.translate(0, H - 0.007, 0);
    solid.add(M.deckGap, gapFloor);
    // oak nosing around the edge
    const ring = toShape(outline);
    ring.holes.push(toShape(offsetPolygon(outline, -0.14), THREE.Path));
    const nosing = new THREE.ExtrudeGeometry(ring, { depth: 0.084, bevelEnabled: true, bevelThickness: 0.003, bevelSize: 0.003, bevelSegments: 1, curveSegments: 1 });
    nosing.rotateX(-Math.PI / 2); nosing.translate(0, H - 0.087, 0);
    // a bent oak strip: grain along the edge on the top and on the fascia, as on the boards
    edgeFollowUV(nosing, outline);
    solid.add(M.oak, nosing);
  }
  M.oakDeck.vertexColors = true;
  boardSides(M.oakDeck);

  // ---------- central planter: the big olive over moss and low greenery ----------
  const planterR = PLANTER.R, planterH = PLANTER.H;
  const mossY = DECK.H + planterH - 0.055;
  {
    const y0 = DECK.H;
    solid.add(M.stoneSmooth, cylinderShell(planterR, y0, y0 + planterH, 96, false));
    solid.add(M.stoneSmooth, flatRing(planterR - 0.1, planterR + 0.005, y0 + planterH, 96));
    solid.add(M.bronze, flatRing(planterR + 0.002, planterR + 0.012, y0 + planterH - 0.05, 64, 0.012));
    // inner wall above the moss, so the moss sits in the planter rather than on a lid
    solid.add(M.stoneSmooth, cylinderShell(planterR - 0.1, mossY - 0.02, y0 + planterH, 96, true));
    root.add(mossCushion(planterR - 0.1, mossY, 11));
  }

  // ---------- planted beds: soft outlines, stone rim with an oak seat ----------
  const beds = [];
  {
    const toShape = (pts, S = THREE.Shape) => { const s = new S(); pts.forEach((p, i) => (i ? s.lineTo(p.x, -p.y) : s.moveTo(p.x, -p.y))); s.closePath(); return s; };
    const TOP = BED_H + 0.002, LIP = BED_H - 0.048, SOIL = BED_H - 0.07;
    const round = (r, x, y, from, to) => [0, 1, 2, 3].map((k) => { const a = from + ((to - from) * k) / 3; return { d: x + Math.cos(a) * r, y: y + Math.sin(a) * r }; });
    for (const bed of BEDS) {
      const outer = bedOutline(bed);
      const edge = smoothOutline(outer, 128), inner = innerEdge(edge, BED_RIM, 0.08);
      // oak seat: one bent strip, its edge eased, down behind the soil on the inside
      const seat = [
        { t: 0.97, y: LIP }, { d: 0.004, y: LIP }, // the whole underside: seen by nobody, but it is what casts the seat's shadow
        { d: 0, y: LIP + 0.004 },
        ...round(0.01, 0.01, TOP - 0.01, Math.PI, Math.PI / 2),
        { t: 0.27, y: TOP }, { t: 0.5, y: TOP }, { t: 0.73, y: TOP }, { t: 0.975, y: TOP }, { t: 1, y: TOP - 0.009 }, { t: 1, y: SOIL - 0.01 },
      ];
      solid.add(M.oak, bentBand(edge, inner, seat, { width: BED_RIM, along: 0.32, across: 0.85, offset: bed.x * 3.7 }));
      // stone below it, set back under the seat; one course of slabs (the map's tallest, 1397-2042 px) going round
      solid.add(M.stone, bentBand(edge, inner, [{ d: RIM_SETBACK, y: 0 }, { d: RIM_SETBACK, y: LIP + 0.002 }], { width: BED_RIM, along: 1 / 1.6, across: 1 / 1.6, u0: 0.013, swap: true }));
      // soil, on under the seat all round, so no floor shows between the two
      const soil = new THREE.ShapeGeometry(toShape(inner.map((p, k) => p.clone().lerp(edge[k], 0.25))));
      soil.rotateX(-Math.PI / 2); soil.translate(0, SOIL, 0);
      scaleUV(soil, 1 / 1.4);
      solid.add(M.mulch, soil);
      // and its unseen sides, for the shadow at the foot (the map draws only faces turned from the sun, and the
      // stone's own are too close to the floor there for the shadow bias)
      solid.add(M.mulch, bentBand(edge, inner, [{ t: 0.75, y: 0 }, { t: 0.75, y: SOIL }], { width: BED_RIM }));
      // (the planting keeps to the plain inset it was laid out on)
      beds.push({ ...bed, outline: outer, foot: edge, inner: offsetPolygon(offsetPolygon(outer, -BED_RIM), -0.06), top: SOIL });
    }
  }

  // ---------- trees ----------
  const trees = new THREE.Group();
  trees.name = 'trees';
  addSightFade(M.bark);
  const addTree = (opts, x, y, z, rotY) => {
    const t = generateOlive(opts);
    const wood = new THREE.Mesh(t.wood, M.bark);
    const leaves = new THREE.Mesh(t.leaves, F.leaves);
    wood.castShadow = leaves.castShadow = true;
    wood.receiveShadow = leaves.receiveShadow = true;
    const g = new THREE.Group();
    g.add(wood, leaves);
    g.position.set(x, y, z);
    g.rotation.y = rotY;
    trees.add(g);
    return g;
  };
  // standard-form olive: clean stems, crown lifted above the figures so the deck stays readable
  // the one tree the visitor walks under: denser, with leaves on the inner branches too
  addTree({ seed: 11, height: 5.5, trunkHeight: 2.05, stems: 3, spread: 1.2, leafDensity: 1.3, stemClear: 0.82, fill: 0.3, innerLeaves: 0.5 }, 0, mossY, 0, 0.4);
  beds.forEach((b, i) => {
    if (!b.tree) return;
    // off the middle of the bed, towards one end
    const off = (i % 2 ? 0.22 : -0.18) * b.len;
    addTree(b.tree, b.x + Math.sin(b.rot) * off, b.top, b.z + Math.cos(b.rot) * off, i * 1.3);
  });
  root.add(trees);

  // ---------- topiary ----------
  const topiary = new THREE.Group();
  const ball = (variants, x, y, z, k, rng) => {
    const v = variants[k % variants.length];
    const g = new THREE.Group();
    const leaves = new THREE.Mesh(v.leaves, F.boxwood);
    const core = new THREE.Mesh(v.core, F.boxwoodCore);
    leaves.castShadow = true; leaves.receiveShadow = true; core.receiveShadow = true;
    g.add(leaves, core);
    g.position.set(x, y + v.radius * 0.85, z);
    g.rotation.y = rng() * 6;
    topiary.add(g);
  };
  {
    const variants = [0.32, 0.42, 0.52].map((radius, k) => ({ ...generateTopiary({ seed: 5 + k, radius }), radius }));
    const rng = mulberry32(99);
    beds.forEach((b, i) => {
      const n = b.tree ? 2 : 3;
      for (let k = 0; k < n; k++) {
        // along the long axis, away from the tree
        const along = (k / Math.max(1, n - 1) - 0.5) * b.len * 0.62 * (b.tree ? -1 : 1) + (b.tree ? (i % 2 ? -0.25 : 0.25) * b.len : 0);
        const across = (rng() - 0.5) * b.depth * 0.3;
        const x = b.x + Math.sin(b.rot) * along + Math.cos(b.rot) * across;
        const z = b.z + Math.cos(b.rot) * along - Math.sin(b.rot) * across;
        if (!pointInPolygon(x, z, b.inner)) continue;
        ball(variants, x, b.top, z, i + k, rng);
      }
    });
    // three small balls at the olive's foot, in the moss
    const small = [0.14, 0.17, 0.2].map((radius, k) => ({ ...generateTopiary({ seed: 41 + k, radius }), radius }));
    [[1.9, 0.56], [3.6, 0.6], [5.2, 0.5]].forEach(([a, r], k) => ball(small, Math.sin(a) * r, mossY, Math.cos(a) * r, k, rng));
  }
  root.add(topiary);

  // ---------- Poly Haven plants ----------
  // optional: a model that fails to load leaves its plants out, the hall still opens
  const optional = (path) => loadGLTF(path).catch((e) => { console.warn('model skipped:', path, e); return null; });
  const [calathea, fern, urn, bowl] = await Promise.all([
    optional('assets/models/calathea_orbifolia_01.glb'),
    optional('assets/models/fern_02.glb'),
    optional('assets/models/potted_plant_01.glb'),
    optional('assets/models/potted_plant_02.glb'),
  ]);
  const calVariants = calathea ? extractVariants(calathea.scene, 0.45) : [];
  const fernVariants = fern ? extractVariants(fern.scene, 0.45) : [];

  const ground = new THREE.Group();
  {
    const rng = mulberry32(31);
    const placements = new Map();
    const place = (variants, key, x, y, z, s) => {
      if (!variants.length) return;
      const vi = Math.floor(rng() * variants.length);
      const k = `${key}${vi}`;
      if (!placements.has(k)) placements.set(k, { v: variants[vi], list: [] });
      placements.get(k).list.push(new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), rng() * Math.PI * 2), new THREE.Vector3(s, s, s)));
    };
    // beds: jittered grid inside each outline so the soil is covered evenly
    beds.forEach((b) => {
      const step = 0.42;
      const c = Math.cos(b.rot), s = Math.sin(b.rot);
      for (let u = -b.len / 2; u <= b.len / 2; u += step) for (let v = -b.depth / 2; v <= b.depth / 2; v += step) {
        const lu = u + (rng() - 0.5) * step * 0.8, lv = v + (rng() - 0.5) * step * 0.8;
        const x = b.x + s * lu + c * lv, z = b.z + c * lu - s * lv;
        if (!pointInPolygon(x, z, b.inner)) continue;
        if (rng() < 0.6) place(calVariants, 'cal', x, b.top - 0.01, z, 1.2 + rng() * 0.6);
        else place(fernVariants, 'fern', x, b.top - 0.01, z, 1.0 + rng() * 0.5);
      }
    });
    // low ferns around the olive's stems, between the moss cushions
    const fernH = fernVariants.length ? fernVariants.reduce((m, v) => m + v.height, 0) / fernVariants.length : 1;
    for (let k = 0; k < 9; k++) {
      const a = (k / 9) * Math.PI * 2 + 0.4 + (rng() - 0.5) * 0.4, r = 0.38 + rng() * 0.34;
      if ([1.9, 3.6, 5.2].some((t) => Math.abs(Math.atan2(Math.sin(a - t), Math.cos(a - t))) < 0.35)) continue; // leave the boxwood balls clear
      place(fernVariants, 'fern', Math.sin(a) * r, mossY - 0.01, Math.cos(a) * r, (0.22 + rng() * 0.1) / fernH);
    }
    for (const { v, list } of placements.values()) {
      for (const part of v.parts) {
        const im = new THREE.InstancedMesh(part.geometry, part.material, list.length);
        list.forEach((m, j) => im.setMatrixAt(j, m));
        im.castShadow = true; im.receiveShadow = true;
        im.computeBoundingSphere();
        ground.add(im);
      }
    }
  }
  root.add(ground);

  // ---------- stone urns by the passages, bowls on plinths along the wall (not in the shoe-wall sector) ----------
  const urnGroup = urn && recolourPot(urn.scene);
  const bowlGroup = bowl && recolourPot(bowl.scene);
  const R = ATRIUM.R_WALL;
  const BAYS = ATRIUM.BAYS;
  const urnFoot = urnGroup ? footOf(urnGroup) : null;
  const placeOnFloor = (src, a, r, s, rot) => {
    const g = src.clone(); g.position.set(Math.sin(a) * r, 0, Math.cos(a) * r); g.scale.setScalar(s); g.rotation.y = rot; root.add(g);
    obstacles.push({ x: g.position.x, z: g.position.z, r: 0.42 });
    const f = urnFoot, c = Math.cos(rot) * s, n = Math.sin(rot) * s; // the foot's middle, turned and scaled with it
    skirts.circle(g.position.x + f.x * c + f.z * n, g.position.z - f.x * n + f.z * c, f.r * s, { width: 0.42, alpha: 0.34 });
  };
  for (const bay of urnGroup ? [4, 12] : []) {
    const a = (bay / BAYS) * Math.PI * 2;
    placeOnFloor(urnGroup, a - 0.17, R - 1.05, 1.55, bay);
    placeOnFloor(urnGroup, a + 0.17, R - 1.05, 1.55, bay + 1);
    // one more at the far end of the passage, before the stone (nobody gets that far: no obstacle needed)
    placeOnFloor(urnGroup, a + 0.045, R + 6.6, 1.5, bay + 2.4);
  }
  for (const bay of bowlGroup ? [2, 11, 14] : []) {
    const a = (bay / BAYS) * Math.PI * 2, r = R - 0.95;
    const plinth = box(0.9, 0.42, 0.9, 1.6);
    const m = new THREE.Matrix4().makeRotationY(a).setPosition(Math.sin(a) * r, 0.21, Math.cos(a) * r);
    solid.add(M.stone, plinth, m);
    skirts.square(Math.sin(a) * r, Math.cos(a) * r, 0.9, a, { width: 0.4, alpha: 0.3 });
    const g = bowlGroup.clone(); g.position.set(Math.sin(a) * r, 0.42, Math.cos(a) * r); g.scale.setScalar(1.25); g.rotation.y = bay; root.add(g);
    obstacles.push({ x: g.position.x, z: g.position.z, r: 0.66 });
  }

  // soft contact shading at every foot: planter on the deck, beds and the deck itself on the stone
  skirts.circle(0, 0, planterR, { y: DECK.H + 0.002, width: 0.45, alpha: 0.32 });
  // hidden warm light, baked: a thin line on the stone right under the oak seat, washing down it and out over
  // the floor; under the deck's nosing the same on the recessed plinth and the floor at its foot
  const LIP = BED_H - 0.048;
  for (const bed of beds) {
    skirts.glow(offsetPolygon(bed.foot, -RIM_SETBACK), [
      [0.003, LIP, 0, 0.8], [0.003, LIP - 0.014, 0, 0.66], [0.003, LIP - 0.032, 0, 0.3], [0.003, LIP - 0.09, 0, 0.13], [0.003, LIP - 0.2, 0, 0.07], [0.003, 0.004, 0, 0.045],
    ]);
    skirts.glow(offsetPolygon(bed.foot, -RIM_SETBACK), [
      [-0.02, 0.003, 0.24, 0.1], [0.05, 0.003, 0.15, 0.11], [0.12, 0.003, 0.09, 0.1], [0.22, 0.003, 0.04, 0.075], [0.35, 0.003, 0.01, 0.045], [0.52, 0.003, 0, 0.018], [0.75, 0.003, 0, 0],
    ]);
  }
  skirts.glow(deckOutline(), [
    [-0.097, 0.074, 0, 0.72], [-0.097, 0.05, 0, 0.6], [-0.097, 0.003, 0, 0.36], [-0.04, 0.003, 0.05, 0.26], [0.01, 0.003, 0.08, 0.16], [0.07, 0.003, 0.07, 0.11], [0.16, 0.003, 0.04, 0.065], [0.3, 0.003, 0.01, 0.028], [0.55, 0.003, 0, 0],
  ]);
  root.add(skirts.build());

  root.add(solid.build({ name: 'park-solid' }));
  return { root, trees, beds, obstacles, planterTop: DECK.H + planterH };
}

/**
 * Cushion moss filling the planter: a disc pushed up into soft mounds (higher in the middle,
 * tucked down at the stone edge), with a procedural moss texture.
 */
export function mossCushion(r, y, seed, around = 96, rings = 18) {
  const set = pbrSet('moss');
  const mat = addMacroVariation(new THREE.MeshStandardMaterial({
    name: 'moss', map: set.map, normalMap: set.normalMap, normalScale: new THREE.Vector2(1.2, 1.2),
    aoMap: set.arm, aoMapIntensity: 0.8, roughness: 0.95, color: new THREE.Color(1, 1, 1), envMapIntensity: 0.5,
  }), { scale: 2.5, amount: 0.12, desat: 0.05 });
  // a disc with many rings so the mounds have something to bend
  const geo = new THREE.RingGeometry(0.001, r, around, rings);
  geo.rotateX(-Math.PI / 2);
  const rng = mulberry32(seed);
  const bumps = Array.from({ length: 16 }, () => {
    const a = rng() * Math.PI * 2, d = Math.sqrt(rng()) * r * 0.85;
    return { x: Math.sin(a) * d, z: Math.cos(a) * d, s: 0.09 + rng() * 0.12, h: 0.012 + rng() * 0.028 };
  });
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), z = pos.getZ(i), d = Math.hypot(x, z);
    let h = 0.02 * (1 - (d / r) ** 2); // gently domed
    for (const b of bumps) h += b.h * Math.exp(-((x - b.x) ** 2 + (z - b.z) ** 2) / (2 * b.s * b.s));
    h *= THREE.MathUtils.smoothstep(r - d, 0, 0.07); // tucked in at the wall
    pos.setY(i, h);
  }
  geo.translate(0, y, 0);
  geo.computeVertexNormals();
  planarUVxz(geo, 0.5);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.receiveShadow = true;
  mesh.name = 'moss';
  return mesh;
}

// ---------- helpers ----------
function scaleUV(g, s) { const uv = g.attributes.uv; for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * s, uv.getY(i) * s); }

/**
 * Splits a multi-variant Poly Haven file into variants recentred at the origin (feet at y=0),
 * and adds wind to their materials. groupKey groups nodes (e.g. bark_a + leaves_a).
 */
function extractVariants(scene, heightRef, groupKey = (name) => name) {
  scene.updateMatrixWorld(true);
  const groups = new Map();
  scene.traverse((o) => {
    if (!o.isMesh) return;
    const key = groupKey(o.name);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(o);
  });
  const out = [];
  for (const meshes of groups.values()) {
    const bb = new THREE.Box3();
    meshes.forEach((m) => bb.expandByObject(m));
    const c = bb.getCenter(new THREE.Vector3());
    const group = new THREE.Group();
    const parts = [];
    for (const m of meshes) {
      const geo = m.geometry.clone().applyMatrix4(m.matrixWorld).translate(-c.x, -bb.min.y, -c.z);
      const mat = m.material;
      if (!mat.userData.wind) {
        mat.userData.wind = true;
        if (mat.alphaTest > 0 || /leaves|calathea|fern/.test(mat.name)) addFoliageShading(mat, { heightRef, translucency: 0.35 });
        mat.envMapIntensity = 0.7;
      }
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = mesh.receiveShadow = true;
      group.add(mesh);
      parts.push({ geometry: geo, material: mat });
    }
    out.push({ group, parts, height: bb.max.y - bb.min.y });
  }
  return out;
}

/** Terracotta -> pale limestone: desaturate and lighten the pot materials, keep the plants. */
function recolourPot(scene) {
  scene.traverse((o) => {
    if (!o.isMesh) return;
    o.castShadow = o.receiveShadow = true;
    const m = o.material;
    if (m.userData.done) return;
    m.userData.done = true;
    if (/_pot$/.test(m.name)) { // the materials are potted_plant_NN_pot and potted_plant_NN_leaves
      m.color.setRGB(1.5, 1.42, 1.32);
      addMacroVariation(m, { scale: 2.0, amount: 0.03, desat: 0.92 });
      m.roughness = 0.9;
    } else {
      addFoliageShading(m, { heightRef: 1.3, translucency: 0.35 });
    }
  });
  return scene;
}

/**
 * Deck board sides (normals tilted up above, tops straight up). Where an 8 mm gap is a few pixels
 * wide on screen the far side of the gap goes a shade darker and draws it; narrower than that a side
 * face covers only every other pixel and breaks into dotted lines, so it takes the tops' normal and
 * tone. The gap's width on screen is the pixel footprint on the deck plane, across the boards.
 */
function boardSides(material) {
  const a = DECK.rot + Math.PI / 2; // boards run along x of the deck frame, mapped by toWorld
  const across = `vec3(${Math.sin(a).toFixed(5)}, 0.0, ${Math.cos(a).toFixed(5)})`;
  return patchShader(material, 'boardSides', (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vBoardPos;')
      .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nvBoardPos = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vBoardPos;')
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
        { float sideFace = 1.0 - smoothstep(0.975, 0.995, abs(inverseTransformDirection(nonPerturbedNormal, viewMatrix).y));
          vec3 ray = vBoardPos - cameraPosition;
          float ry = ray.y < 0.0 ? min(ray.y, -1e-3) : max(ray.y, 1e-3);
          vec3 dx = dFdx(vBoardPos), dy = dFdy(vBoardPos);
          dx -= ray * (dx.y / ry); dy -= ray * (dy.y / ry); // the same footprint slid onto the deck plane
          float perPx = max(abs(dot(dx, ${across})), abs(dot(dy, ${across})));
          float wide = smoothstep(1.2, 2.8, 0.008 / max(perPx, 1e-6));
          normal = normalize(mix(normal, normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz), sideFace * (1.0 - wide)));
          diffuseColor.rgb *= 1.0 - 0.28 * sideFace * wide; }`);
  });
}
