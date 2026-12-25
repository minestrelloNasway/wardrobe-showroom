import * as THREE from 'three';
import { Batch, box, planarUVxz, sweepRect, flatRing, cylinderShell, setColor, DEG } from './geo.js';
import { globalUniforms, addMacroVariation, addSlabVariation } from './materials.js';
import { HALL } from './layout.js';
import { UPPER_LAYER } from './lighting.js';
import { Skirts } from './skirts.js';
import { addShoeWall, withBakedLight } from './shoeWall.js';
import { CABINET, cabinetFront } from './cabinet.js';

/**
 * A compact rotunda atrium: travertine floor, 16 wall bays (piers with vertical light lines,
 * reeded-glass vitrines, oak slat panels, two passages), a plaster ceiling ring with downlights
 * and a glass dome over the centre.
 */
export const ATRIUM = {
  R_WALL: HALL.R_WALL,
  WALL_H: 6.6,
  R_DRUM: 9.6,
  DRUM_H: 0.9,
  DOME_H: 3.7,
  BAYS: 16,
};

// bay layout, index 0 faces +Z (the default camera looks from +Z); 'shoes' stands at SHOE_WALL.angle
const LAYOUT = ['oak', 'store', 'stone', 'store', 'passage', 'store', 'stone', 'store',
  'shoes', 'store', 'stone', 'store', 'passage', 'store', 'stone', 'store'];

export function buildAtrium(M) {
  const { R_WALL, WALL_H, R_DRUM, DRUM_H, DOME_H, BAYS } = ATRIUM;
  const root = new THREE.Group();
  root.name = 'atrium';
  const solid = new Batch();
  const skirts = new Skirts();
  const lights = new Batch();
  // everything above the walls (ceiling ring, drum, dome frame): it casts its own soft shadow, see lighting.js
  const upper = new Batch();

  const wallMat = withWallWash(addSlabVariation(addMacroVariation(M.stone.clone(), { scale: 0.2, amount: 0.06, desat: 0.45 }), { amount: 0.06 }), { R: R_WALL, bays: BAYS, ceiling: WALL_H });
  withBakedLight(M.oakSlat); withBakedLight(M.stoneBaked);
  const plasterWall = withWallWash(addMacroVariation(M.plaster.clone(), { scale: 0.35, amount: 0.035 }), { R: R_WALL, bays: BAYS, ceiling: WALL_H });
  const floorMat = withFloorPools(M.floor, { r: R_WALL - 1.1, bays: BAYS });

  // ---------- floor ----------
  {
    const g = new THREE.CircleGeometry(R_WALL + 0.4, 128);
    g.rotateX(-Math.PI / 2);
    planarUVxz(g, 2.4);
    const floor = new THREE.Mesh(g, floorMat);
    floor.receiveShadow = true;
    floor.name = 'floor';
    root.add(floor);
  }

  // ---------- walls ----------
  const half = (Math.PI / BAYS);
  const apothem = R_WALL * Math.cos(half);
  const chord = 2 * R_WALL * Math.sin(half);
  const pierW = 0.62;
  const openW = chord - pierW;
  let shoeBay = null; // the shoe wall's frame
  let cabinet = null; // the vitrine that opens: its frame and moving parts

  for (let i = 0; i < BAYS; i++) {
    const ang = (i / BAYS) * Math.PI * 2;
    // local frame: x along the wall, y up, +z towards the centre; wall plane at z = 0
    const m = new THREE.Matrix4().makeRotationY(ang).multiply(new THREE.Matrix4().makeTranslation(0, 0, apothem)).multiply(new THREE.Matrix4().makeRotationY(Math.PI));
    const L = (g, x = 0, y = 0, z = 0) => g.applyMatrix4(new THREE.Matrix4().makeTranslation(x, y, z)).applyMatrix4(m);
    const type = LAYOUT[i];
    // pier at the left edge of each bay (bay boundary), proud of the wall
    {
      const pz = 0.28;
      solid.add(wallMat, L(box(pierW, WALL_H, pz, 5.0), -chord / 2, WALL_H / 2, pz / 2 - 0.02));
      // vertical light line in the pier, with a dark reveal around it
      solid.add(M.shadowGap, L(box(0.07, WALL_H - 1.2, 0.02), -chord / 2, WALL_H / 2 + 0.15, pz - 0.015));
      lights.add(M.neon, L(box(0.03, WALL_H - 1.3, 0.02), -chord / 2, WALL_H / 2 + 0.15, pz - 0.005));
    }
    // top shadow gap + skirting reveal along the bay
    solid.add(M.shadowGap, L(box(chord, 0.05, 0.02), 0, WALL_H - 0.03, 0.0));

    if (type === 'passage') {
      const ow = 3.8, oh = 4.3, depth = 8.0;
      // contact shading only along the two wall pieces beside the opening, not across the threshold
      skirts.strip(m, -chord / 2 + pierW / 2, -ow / 2, 0, { alpha: 0.18 });
      skirts.strip(m, ow / 2, chord / 2 - pierW / 2, 0, { alpha: 0.18 });
      const side = (chord - ow) / 2;
      solid.add(plasterWall, L(box(side, WALL_H, 0.3, 3.0), -chord / 2 + side / 2, WALL_H / 2, -0.15));
      solid.add(plasterWall, L(box(side, WALL_H, 0.3, 3.0), chord / 2 - side / 2, WALL_H / 2, -0.15));
      solid.add(plasterWall, L(box(ow, WALL_H - oh, 0.3, 3.0), 0, oh + (WALL_H - oh) / 2, -0.15));
      // bronze portal frame, 8 mm proud of the opening all round: flush with the ends of the wall behind it
      // the two would lie in one plane and flicker through each other
      const proud = 0.008;
      solid.add(M.bronze, L(box(ow + 0.16, 0.08 + proud, 0.36), 0, oh + 0.04 - proud / 2, -0.13));
      for (const k of [-1, 1]) solid.add(M.bronze, L(box(0.08 + proud, oh, 0.36), k * (ow / 2 + 0.04 - proud / 2), oh / 2, -0.13));
      // corridor: a stone wall at its end, where it turns aside towards daylight (the visitor's right in both),
      // and one warm line that runs along the ceiling and down that wall
      const z0 = -0.3, z1 = z0 - depth, turn = 2.2, side2 = 1.7;
      const paving = (w, d, x, z) => { // 4 mm under the hall's floor, which runs on over the threshold
        const g = new THREE.PlaneGeometry(w, d, 4, Math.round(d)).rotateX(-Math.PI / 2);
        solid.add(floorMat, L(planarUVxz(g, 2.4), x, -0.004, z));
      };
      paving(ow, depth, 0, (z0 + z1) / 2);
      paving(side2, turn, ow / 2 + side2 / 2, z1 + turn / 2);
      solid.add(M.plaster, L(box(0.1, oh, depth, 2), -ow / 2 - 0.05, oh / 2, (z0 + z1) / 2));
      solid.add(M.plaster, L(box(0.1, oh, depth - turn, 2), ow / 2 + 0.05, oh / 2, z0 - (depth - turn) / 2));
      solid.add(M.plaster, L(box(0.1, oh, turn, 2), ow / 2 + side2 + 0.05, oh / 2, z1 + turn / 2));
      solid.add(M.plaster, L(box(ow + side2, 0.1, depth, 2), side2 / 2, oh + 0.05, (z0 + z1) / 2));
      solid.add(wallMat, L(box(ow + side2 + 0.1, oh + 0.03, 0.1, 5.0), side2 / 2, oh / 2 - 0.015, z1 - 0.05)); // its foot goes under the floor
      lights.add(M.neonSoft, L(box(0.05, 0.01, depth), 0, oh - 0.006, (z0 + z1) / 2));
      lights.add(M.neonSoft, L(box(0.05, oh, 0.01), 0, oh / 2, z1 + 0.007));
      corridorLight(skirts, m, { ow, oh, z0, z1, turn, side2 });
      continue;
    }

    // full-height lime-plaster panel behind (the cabinet's is a piece of its own: it goes while the doors are open)
    if (i === CABINET.BAY) cabinet = cabinetFront({ M, m, plasterWall, wall: [chord - pierW, WALL_H] });
    else solid.add(plasterWall, L(box(chord - pierW, WALL_H, 0.2, 3.0), 0, WALL_H / 2, -0.1));
    // soft contact shading along the foot of the bay, running out round the piers
    skirts.strip(m, -chord / 2 - 0.25, chord / 2 + 0.25, type === 'store' ? 0.14 : 0.05, { alpha: 0.2 });

    if (type === 'shoes') {
      const sw = openW - 0.4;
      addShoeWall({ M, wash: (p) => wallWash(p, { R: R_WALL, bays: BAYS, ceiling: WALL_H }), solid, skirts, m, slats: { sw, sh: WALL_H - 0.6, count: Math.floor(sw / 0.09) } });
      shoeBay = m;
    } else if (type === 'store') {
      const gw = openW - 0.7, gh = 3.6, y0 = 0.25;
      // bronze vitrine frame and reeded glass glowing from within
      const k = 0.75 + 0.25 * Math.abs(Math.sin(i * 12.9898) % 1);
      const glow = [k, (i * 0.137) % 1, 1];
      if (i === CABINET.BAY) cabinet.doors({ gw, gh, y0, glow });
      else solid.add(M.reeded, setColor(L(new THREE.PlaneGeometry(gw, gh), 0, y0 + gh / 2, 0.05), ...glow));
      solid.add(M.darkBronze, L(box(gw + 0.16, 0.08, 0.14), 0, y0 + gh + 0.04, 0.07));
      solid.add(M.darkBronze, L(box(gw + 0.16, 0.08, 0.14), 0, y0 - 0.04, 0.07));
      solid.add(M.darkBronze, L(box(0.08, gh, 0.14), -gw / 2 - 0.04, y0 + gh / 2, 0.07));
      solid.add(M.darkBronze, L(box(0.08, gh, 0.14), gw / 2 + 0.04, y0 + gh / 2, 0.07));
      // mullions
      if (i !== CABINET.BAY) for (const fx of [-gw / 6, gw / 6]) solid.add(M.darkBronze, L(box(0.035, gh, 0.08), fx, y0 + gh / 2, 0.07));
      // thin light line on the sill
      lights.add(M.neonSoft, L(box(gw, 0.015, 0.02), 0, y0 + 0.012, 0.14));
    } else if (type === 'oak') {
      // vertical oak slats on a dark backing, washed by a floor-level light line
      const sw = openW - 0.4, sh = WALL_H - 0.6;
      solid.add(M.slatGap, L(box(sw, sh, 0.02), 0, sh / 2 + 0.1, 0.01));
      const n = Math.floor(sw / 0.09);
      for (let s = 0; s < n; s++) {
        const x = -sw / 2 + (s + 0.5) * (sw / n);
        const g = box(0.05, sh, 0.06, 1.2);
        // offset uvs so neighbouring slats don't repeat the same grain
        const uv = g.attributes.uv; for (let q = 0; q < uv.count; q++) uv.setX(q, uv.getX(q) + s * 0.37);
        solid.add(M.oakSlat, L(g, x, sh / 2 + 0.1, 0.05));
      }
      lights.add(M.neonSoft, L(box(sw, 0.02, 0.02), 0, 0.1, 0.12));
    } else {
      // stone feature wall: bookmatched travertine slab set in a fine bronze frame
      const fw = openW - 0.7, fh = 4.6;
      const slab = box(fw, fh, 0.06, 6.0);
      const uv = slab.attributes.uv; for (let q = 0; q < uv.count; q++) uv.setXY(q, uv.getX(q) + 0.17 * i, uv.getY(q) + 0.1);
      solid.add(wallMat, L(slab, 0, 0.3 + fh / 2, 0.03));
      solid.add(M.bronze, L(box(fw + 0.06, 0.03, 0.07), 0, 0.3 + fh + 0.015, 0.03));
      solid.add(M.bronze, L(box(fw + 0.06, 0.03, 0.07), 0, 0.3 - 0.015, 0.03));
      solid.add(M.bronze, L(box(0.03, fh, 0.07), -fw / 2 - 0.015, 0.3 + fh / 2, 0.03));
      solid.add(M.bronze, L(box(0.03, fh, 0.07), fw / 2 + 0.015, 0.3 + fh / 2, 0.03));
    }
  }

  // ---------- ceiling ring with downlights and a light ring ----------
  {
    const g = new THREE.RingGeometry(R_DRUM, R_WALL + 0.4, 128, 1);
    g.rotateX(Math.PI / 2); // facing down
    planarUVxz(g, 2.0);
    upper.add(M.plaster, g, new THREE.Matrix4().makeTranslation(0, WALL_H, 0));
    // slab thickness (for shadows from the sun through the dome)
    const slab = flatRing(R_DRUM, R_WALL + 0.4, WALL_H + 0.004, 128, 0.4);
    upper.add(M.plaster, slab);
    // concentric light line + bronze trim at the drum edge
    const lr = R_DRUM + 1.2;
    lights.add(M.neon, flatRing(lr - 0.025, lr + 0.025, WALL_H - 0.03, 192, 0.02));
    upper.add(M.shadowGap, flatRingDown(lr - 0.065, lr + 0.065, WALL_H - 0.004));
    for (let i = 0; i < BAYS; i++) {
      const a = i / BAYS * Math.PI * 2;
      const r = R_WALL - 0.7;
      const dl = new THREE.CircleGeometry(0.07, 20); dl.rotateX(Math.PI / 2);
      lights.add(M.downlight, dl, new THREE.Matrix4().makeTranslation(Math.sin(a) * r, WALL_H - 0.003, Math.cos(a) * r));
      const rim = new THREE.RingGeometry(0.07, 0.1, 20); rim.rotateX(Math.PI / 2);
      upper.add(M.darkBronze, rim, new THREE.Matrix4().makeTranslation(Math.sin(a) * r, WALL_H - 0.002, Math.cos(a) * r));
    }
  }

  // ---------- drum: plaster band, bronze trim, cove light washing the dome ----------
  const domeBase = WALL_H + DRUM_H;
  {
    upper.add(M.plaster, cylinderShell(R_DRUM, WALL_H, domeBase, 128, true));
    upper.add(M.plaster, flatRing(R_DRUM, R_DRUM + 0.5, domeBase - 0.001, 128)); // top ledge
    upper.add(M.bronze, cylinderShell(R_DRUM - 0.012, WALL_H, WALL_H + 0.06, 128, true));
    lights.add(M.neon, cylinderShell(R_DRUM - 0.02, domeBase - 0.05, domeBase - 0.025, 128, true));
    upper.add(M.plaster, cylinderShell(R_DRUM - 0.05, domeBase - 0.12, domeBase, 128, true)); // cove lip hides the source
  }

  // ---------- glass dome ----------
  const dome = buildDome(M, R_DRUM, domeBase, DOME_H, upper);

  const solidGroup = solid.build({ name: 'atrium-solid' });
  const lightGroup = lights.build({ name: 'atrium-lights', castShadow: false, receiveShadow: false });
  const upperGroup = upper.build({ name: 'atrium-upper' });
  upperGroup.add(dome.userData.cap);
  upperGroup.traverse((o) => o.layers.set(UPPER_LAYER)); // not in the sun's sharp shadow map, only in the soft one
  root.add(solidGroup, lightGroup, upperGroup, dome, skirts.build(), cabinet.root);
  return { root, dome, domeBase, shoeBay, cabinet, materials: { wallMat, floorMat } };
}

const DAY = [1.0, 0.93, 0.83]; // linear: the daylight round the corner

/**
 * The end of a passage, baked: daylight comes in from the side, strongest on the wall it turns to and
 * dying away along the stone; the corridor is a touch darker where it is deep, and shaded in its corners.
 */
function corridorLight(skirts, m, { ow, oh, z0, z1, turn, side2 }) {
  const P = (x, y, z) => new THREE.Vector3(x, y, z).applyMatrix4(m);
  const x0 = -ow / 2, x1 = ow / 2, x2 = x1 + side2, e = 0.004;
  const edge = (d, w) => Math.exp(-d / w);
  const deep = (z) => THREE.MathUtils.smoothstep(z0 - z, 0, z0 - z1);
  // the stone: light from the right, the foot and the far corner in shade, a warm halo along the line
  skirts.surface((u, v) => P(x0 + (x2 - x0) * u, oh * v, z1 + e), 44, 10, (u, v) => {
    const x = x0 + (x2 - x0) * u, y = oh * v, day = Math.exp(-(x2 - x) / 2.1);
    return [0.42 * (1 - day) + 0.16 * edge(y, 0.25) + 0.1 * edge(x - x0, 0.3), 0.02 + 0.3 * day * (0.75 + 0.25 * v)];
  }, DAY);
  skirts.surface((u, v) => P(-0.55 + 1.1 * u, oh * v, z1 + 2 * e), 16, 4, (u) => [0, 0.16 * edge(Math.abs(u - 0.5) * 1.1, 0.13) * (1 - Math.abs(2 * u - 1))]);
  // the wall it turns to, in the light
  skirts.surface((u, v) => P(x2 - e, oh * v, z1 + turn * (1 - u)), 8, 6, (u, v) => [0.08 * edge(oh * v, 0.3), 0.3 * (0.8 + 0.2 * v)], DAY);
  // floor and ceiling: into the dusk of the corridor, then a pool of that light across the floor
  skirts.surface((u, v) => P(x0 + (x2 - x0) * u, 0.0015, z0 + (z1 - z0) * v), 20, 24, (u, v) => {
    const x = x0 + (x2 - x0) * u, z = z0 + (z1 - z0) * v, day = Math.exp(-(x2 - x) / 1.7) * edge(Math.max(0, z - z1 - turn), 0.9);
    if (x > x1 + 1e-3 && z > z1 + turn + 0.3) return [0, 0];
    return [0.34 * deep(z) * (1 - day), 0.2 * day];
  }, DAY);
  skirts.surface((u, v) => P(x0 + ow * (1 - u), oh - e, z0 + (z1 - z0) * v), 4, 10, (u, v) => [0.3 * deep(z0 + (z1 - z0) * v), 0]);
  skirts.surface((u, v) => P(x0 + e, oh * v, z1 + (z0 - z1) * u), 12, 6, (u, v) => [0.3 * deep(z1 + (z0 - z1) * u) + 0.08 * edge(oh * v, 0.3), 0.03 * edge((z0 - z1) * u, 2)], DAY);
  skirts.surface((u, v) => P(x1 - e, oh * v, z0 + (z1 + turn - z0) * u), 10, 6, (u, v) => [0.34 * deep(z0 + (z1 + turn - z0) * u) + 0.08 * edge(oh * v, 0.3), 0]);
}

function flatRingDown(rIn, rOut, y) {
  const g = new THREE.RingGeometry(rIn, rOut, 160, 1);
  g.rotateX(Math.PI / 2); g.translate(0, y, 0);
  return g;
}

function buildDome(M, R, baseY, H, solid) {
  const Rs = (R * R + H * H) / (2 * H);
  const cy = baseY + H - Rs;
  const thetaMax = Math.asin(R / Rs);
  const centre = new THREE.Vector3(0, cy, 0);
  const sph = (theta, phi, r = Rs) => new THREE.Vector3(Math.sin(theta) * Math.sin(phi) * r, cy + Math.cos(theta) * r, Math.sin(theta) * Math.cos(phi) * r);

  const glassGeo = new THREE.SphereGeometry(Rs, 96, 24, 0, Math.PI * 2, 0.02, thetaMax - 0.02);
  glassGeo.translate(0, cy, 0);
  const glass = new THREE.Mesh(glassGeo, M.glass);
  glass.name = 'dome-glass';
  glass.renderOrder = 2;
  glass.castShadow = false;
  glass.receiveShadow = false;

  const inward = (p) => centre.clone().sub(p).normalize();
  const MAIN = 16, SUB = 3;
  const oculusTheta = 0.075;
  glass.userData.frame = { Rs, cy, thetaMax, oculusTheta, bars: MAIN * SUB, main: SUB, panes: 4 }; // where the bars run (see winterDome.js)
  // meridian ribs
  for (let i = 0; i < MAIN * SUB; i++) {
    const phi = (i / (MAIN * SUB)) * Math.PI * 2;
    const main = i % SUB === 0;
    const pts = [];
    const steps = 28;
    for (let s = 0; s <= steps; s++) pts.push(sph(oculusTheta + (thetaMax - oculusTheta) * (s / steps), phi, Rs - 0.01));
    solid.add(M.steel, sweepRect(pts, inward, main ? 0.085 : 0.035, main ? 0.2 : 0.06));
  }
  // horizontal rings
  const rings = [0.25, 0.5, 0.75];
  for (const f of rings) {
    const theta = oculusTheta + (thetaMax - oculusTheta) * f;
    const pts = [];
    for (let s = 0; s < 144; s++) pts.push(sph(theta, (s / 144) * Math.PI * 2, Rs - 0.012));
    solid.add(M.steel, sweepRect(pts, inward, 0.05, 0.12, true));
  }
  // oculus ring at the top and base ring
  {
    const pts = []; for (let s = 0; s < 64; s++) pts.push(sph(oculusTheta, (s / 64) * Math.PI * 2, Rs - 0.01));
    solid.add(M.steel, sweepRect(pts, inward, 0.14, 0.3, true));
    glass.userData.cap = domeCap(M, Math.sin(oculusTheta) * Rs + 0.05, cy + Math.cos(oculusTheta) * Rs - 0.02);
    const base = []; for (let s = 0; s < 160; s++) base.push(sph(thetaMax, (s / 160) * Math.PI * 2, Rs - 0.01));
    solid.add(M.steel, sweepRect(base, inward, 0.18, 0.22, true));
  }
  return glass;
}

/**
 * The lid over the oculus, seen from below: a flat border, one thin raised ring and a panel set a little deeper.
 * The shade by the ring and under the beam round it is painted into the vertices: no light, no shadow map more.
 */
function domeCap(M, R, y) {
  // [radius, height, tone], from the middle outwards; the beam round the oculus covers what lies past 1 m
  const rows = [[0, 0.045, 1.03], [0.3, 0.045, 1.02], [0.52, 0.045, 0.97], [0.64, 0.045, 0.88], [0.7, 0.045, 0.74], [0.712, 0.04, 0.68], [0.716, -0.012, 0.8], [0.724, -0.026, 1.0], [0.74, -0.034, 1.1], [0.756, -0.026, 1.06], [0.764, -0.012, 0.9],
    [0.768, 0, 0.72], [0.79, 0, 0.8], [0.84, 0, 0.93], [0.89, 0, 0.95], [0.95, 0, 0.84], [1.0, 0, 0.68], [R, 0, 0.62]];
  const g = new THREE.LatheGeometry(rows.map(([r, h]) => new THREE.Vector2(r, h)), 96), tone = g.attributes.position, n = g.attributes.normal, colour = [];
  for (let i = 0; i < tone.count; i++) {
    const [r, , t] = rows[i % rows.length], turn = Math.cos(Math.atan2(tone.getX(i), tone.getZ(i)) - 0.6);
    const k = t * (1 + 0.05 * turn * Math.min(r / 0.6, 1)); // a touch more from the brighter side of the sky
    colour.push(k, k, k);
    // all of it looks down, or the sun would draw a hard edge on the ring's side
    const l = Math.hypot(n.getX(i) * 0.35, 1, n.getZ(i) * 0.35);
    n.setXYZ(i, (n.getX(i) * 0.35) / l, -1 / l, (n.getZ(i) * 0.35) / l);
  }
  g.setAttribute('color', new THREE.Float32BufferAttribute(colour, 3));
  g.translate(0, y - 0.05, 0); // the panel has to stay under the crown of the glass
  const m = M.steel.clone();
  m.name = 'dome-cap'; m.vertexColors = true;
  const cap = new THREE.Mesh(g, m);
  cap.name = 'dome-cap';
  cap.castShadow = cap.receiveShadow = true;
  return cap;
}

/**
 * Fake downlight wall-wash: warm scallops on the wall below each ceiling downlight,
 * added as irradiance x albedo (cheap stand-in for 16 spot lights).
 */
/** withWallWash's light at a point of the hall, for what has it baked in: the same sum, times its colour. */
function wallWash(p, { R, bays, ceiling }) {
  const k = (Math.atan2(p.x, p.z) / (2 * Math.PI)) * bays + 0.5, da = ((k - Math.floor(k) - 0.5) * 2 * Math.PI * R) / bays;
  const below = ceiling - p.y, spread = 0.35 + below * 0.3, S = THREE.MathUtils.smoothstep;
  return Math.exp((-da * da) / (2 * spread * spread)) * S(below, 0.15, 1.3) * Math.exp(-below * 0.42) * S(Math.hypot(p.x, p.z), R - 1.5, R - 0.6) * 1.6;
}

function withWallWash(material, { R, bays, ceiling }) {
  const prev = material.onBeforeCompile;
  const prevKey = material.customProgramCacheKey?.() ?? '';
  material.onBeforeCompile = (shader, r) => {
    prev?.(shader, r);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWashPos;')
      .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nvWashPos = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWashPos;')
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        {
          float r = length(vWashPos.xz);
          float a = atan(vWashPos.x, vWashPos.z) / 6.2831853 * ${bays.toFixed(1)};
          float da = (fract(a + 0.5) - 0.5) * ${(2 * Math.PI * R / bays).toFixed(3)}; // metres from bay centre
          float depthBelow = ${ceiling.toFixed(2)} - vWashPos.y;
          float spread = 0.35 + depthBelow * 0.3;
          float lateral = exp(-da * da / (2.0 * spread * spread));
          float vertical = smoothstep(0.15, 1.3, depthBelow) * exp(-depthBelow * 0.42);
          float near = smoothstep(${(R - 1.5).toFixed(2)}, ${(R - 0.6).toFixed(2)}, r);
          totalEmissiveRadiance += diffuseColor.rgb * vec3(1.0, 0.78, 0.55) * lateral * vertical * near * 1.6;
        }`);
  };
  material.customProgramCacheKey = () => `wallwash${prevKey}`;
  return material;
}

/** Soft warm pools of light on the walkway floor under the downlights. */
function withFloorPools(material, { r, bays }) {
  const prev = material.onBeforeCompile;
  material.onBeforeCompile = (shader, renderer) => {
    prev?.(shader, renderer);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        {
          float rr = length(vMacroPos.xz);
          float a = atan(vMacroPos.x, vMacroPos.z) / 6.2831853 * ${bays.toFixed(1)};
          float da = (fract(a + 0.5) - 0.5) * 6.2831853 * rr / ${bays.toFixed(1)};
          float dr = rr - ${r.toFixed(2)};
          float pool = exp(-(da * da + dr * dr) / (2.0 * 0.75 * 0.75));
          totalEmissiveRadiance += diffuseColor.rgb * vec3(1.0, 0.8, 0.6) * pool * 0.5;
        }`);
  };
  const prevKey = material.customProgramCacheKey?.() ?? '';
  material.customProgramCacheKey = () => `floorpools${prevKey}`;
  return material;
}

export { globalUniforms };
