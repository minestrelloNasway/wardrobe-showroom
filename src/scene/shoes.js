import * as THREE from 'three';
import { normalizeAttributes } from './geo.js';
import { patchShader, addMacroVariation } from './materials.js';
import { WALL, NICHES, NICHE_LIGHT_GLSL } from './shoeWall.js';
import { openSplats, voxelHull, splatBox } from './splats.js';
import { openFlakes, canFlake, flakePrimer } from './flakes.js';

/**
 * What stands in the shoe wall: six oak shelves, each sliding out like a drawer, and the season's pairs.
 *
 * - Pairs come from config.json, block `shoes`: the season's first six, in that order, from the upper left.
 *   A pair without a `url` leaves its niche empty, lit all the same; a tap there does nothing.
 * - Only the chosen season's pairs are there at all, and only their files are ever fetched, one at a
 *   time, once the visitor is near the wall. Going away frees them.
 * - In the niches stand the light versions (`preview`, a small splat file), drawn as flakes, see flakes.js.
 *   The full scan (`url`), soft and through Spark, is fetched for the pair pulled out, and freed when it goes back.
 * - Until a pair's file has arrived, or if it cannot be had, the niche is empty too.
 *
 * Everything is in the bay's frame (see shoeWall.js). The six shelves are one draw.
 */
const SLIDE = 0.35; // how far a pair comes out
const REST = THREE.MathUtils.degToRad(35); // how a pair stands in its niche: one sees its side and its toes
const OUT_S = 1.05, BACK_S = 0.85, SEASON_S = 0.42;
const SPIN = 0.34; // rad/s: the slow turn of the pair pulled out
const NEAR = 9, FAR = 13; // files are fetched within the first distance to the wall, freed past the second
const FEET = [0.066, 0.046, 0.146]; // a usual pair on its shelf: a shoe's axis from the middle, half its width, half its length

const smoother = (t) => t * t * t * (t * (t * 6 - 15) + 10);
const wrapPi = (a) => Math.atan2(Math.sin(a), Math.cos(a));

/** The season today (northern half): December to February is winter, and so on. */
export function seasonOf(date = new Date()) {
  return ['winter', 'spring', 'summer', 'autumn'][Math.floor(((date.getMonth() + 1) % 12) / 3)];
}

export class ShoeWall {
  /** `bay`: the shoe wall's frame in the hall (see atrium.js). */
  constructor({ M, bay }) {
    this.root = new THREE.Group();
    this.root.name = 'shoes';
    this.root.matrixAutoUpdate = false;
    this.root.matrix.copy(bay);
    this.toHall = bay.clone();
    this.toBay = bay.clone().invert();
    this.pairs = [];
    this.season = null;
    this.page = 0;
    this.selected = null; // the slot whose pair is out (or on its way)
    this.calm = false; // reduced motion: no slides, no turning by itself
    this.busy = null; // the file being fetched
    this.clock = 0;
    this.scans = null; // the ScanManager, for Spark and the scans' common tone
    this.stats = { light: 0, full: 0 };
    this.slots = NICHES.map((n, index) => ({
      ...n, index, pair: null, next: undefined, shown: 0, wait: 0, slide: 0, slideT: 0, yaw: REST, yaw0: REST, vel: 0, dragging: false, dragVel: 0, light: null, full: null, feet: FEET,
    }));

    const n = this.slots.length;
    // the deck's oak, a tone paler: under warm light the plain veneer goes red
    // (the pair's shade goes on first, so that it comes after the light in the shader and dims that too)
    const oak = withNicheLight(withPairShade(addMacroVariation(plain(M.oak, { color: new THREE.Color(1.02, 0.97, 0.92), roughness: 0.62 }), { scale: 0.5, amount: 0.03, desat: 0.38 })));
    const board = shelfGeometry();
    this.shade = new THREE.InstancedBufferAttribute(new Float32Array(n * 3), 3);
    board.setAttribute('aPair', this.shade);
    this.feet = new THREE.InstancedBufferAttribute(new Float32Array(n * 3), 3);
    board.setAttribute('aFeet', this.feet);
    this.shelves = new THREE.InstancedMesh(board, oak, n);
    this.shelves.name = 'shoe-shelves';
    this.shelves.receiveShadow = true;

    this.pose();
    // where they can ever be, drawn out or not
    this.shelves.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, (WALL.ROWS[0] + WALL.ROWS[1] + WALL.NICHE_H) / 2, WALL.D), WALL.W / 2 + SLIDE);
    this.root.add(this.shelves);
  }

  // ------------------------------------------------------------ seasons
  /** The collection (config.json) and the season to begin with. */
  setCollection(pairs, season) {
    this.pairs = pairs;
    if (!this.primer && pairs.some((p) => p.url && canFlake(p.preview || p.url))) {
      this.primer = flakePrimer(); // keeps the flakes' shader alive between visits to the wall
      this.primer.position.set(0, 0.3, WALL.BACK / 2); // inside the stone
      this.root.add(this.primer);
    }
    this.setSeason(season, { now: true });
  }

  /** Every pair of a season; more than six turn over like pages. */
  ofSeason(season) { return this.pairs.filter((p) => p.seasons.includes(season)); }
  get pages() { return Math.max(1, Math.ceil(this.ofSeason(this.season).length / this.slots.length)); }

  setSeason(season, { page = 0, now = false } = {}) {
    this.season = season;
    const all = this.ofSeason(season);
    this.page = page % Math.max(1, Math.ceil(all.length / this.slots.length));
    const list = all.slice(this.page * this.slots.length, (this.page + 1) * this.slots.length);
    const want = this.slots.map((_, i) => (list[i]?.url ? list[i] : null));
    for (const s of this.slots) {
      if (now) { this.free(s); s.pair = want[s.index]; s.next = undefined; s.shown = s.pair ? 1 : 0; continue; }
      s.next = want[s.index] === s.pair ? undefined : want[s.index];
      s.wait = s.next === undefined ? 0 : s.col * 0.07 + (1 - s.row) * 0.05;
    }
    this.pose();
  }

  // ------------------------------------------------------------ taking a pair out
  /**
   * The wall under a ray (in the hall): { slot, empty, distance } or null. The whole cell counts, not just the shoes.
   * `slot`: its pair, if one is there to be taken out, else -1; `empty`: a niche that holds nothing.
   */
  pick(ray) {
    const r = ray.clone().applyMatrix4(this.toBay);
    if (r.direction.z > -1e-3 || r.origin.z < WALL.D) return null;
    const t = (WALL.D - r.origin.z) / r.direction.z, x = r.origin.x + r.direction.x * t, y = r.origin.y + r.direction.y * t;
    if (Math.abs(x) > WALL.W / 2 || y < 0 || y > WALL.H) return null;
    const row = y < (WALL.ROWS[0] + WALL.NICHE_H + WALL.ROWS[1]) / 2 ? 0 : 1;
    const col = THREE.MathUtils.clamp(Math.round(x / WALL.PITCH + (WALL.COLS - 1) / 2), 0, WALL.COLS - 1);
    const inRow = y > WALL.ROWS[row] - 0.1 && y < WALL.ROWS[row] + WALL.NICHE_H + 0.1;
    const slot = this.slots.find((s) => s.row === row && s.col === col);
    return { slot: inRow && this.has(slot) ? slot.index : -1, empty: inRow && !slot.pair, distance: t };
  }

  /** Whether a pair can be seen there. */
  has(slot) { return !!slot?.pair && slot.next === undefined && !!(slot.light?.mesh || slot.full?.mesh); }

  /** The pair out in front, in the hall: what the camera looks at. */
  centreOf(i, out = new THREE.Vector3()) {
    const s = this.slots[i];
    return out.set(s.x, s.y + 0.045, s.z + SLIDE).applyMatrix4(this.toHall);
  }

  /** Takes the pair of slot i out (and puts the one that was out back); null puts it back. */
  select(i) {
    if (i === this.selected) return;
    const was = this.slots[this.selected];
    if (was) { was.yaw0 = was.yaw; was.vel = 0; was.dragging = false; was.slideT = 0; was.slide0 = was.slide; }
    this.selected = i;
    const s = this.slots[i];
    if (s) { s.slideT = -0.12; s.slide0 = s.slide; s.vel = 0; }
    this.clock = 0;
  }

  turn(angle, dt) {
    const s = this.slots[this.selected];
    if (!s) return;
    s.yaw += angle;
    s.dragVel = angle / Math.max(dt, 1 / 120);
    s.dragging = true;
  }

  release() {
    const s = this.slots[this.selected];
    if (!s?.dragging) return;
    s.vel = THREE.MathUtils.clamp(s.dragVel, -7, 7); s.dragVel = 0; s.dragging = false;
  }

  // ------------------------------------------------------------ frame
  update(dt, { camera, light = null }) {
    let moved = false;
    for (const s of this.slots) moved = this.step(s, dt) || moved;
    if (moved) this.pose();
    for (const s of this.slots) for (const scan of [s.light, s.full]) if (scan?.mesh) this.tone(s, scan, dt, light);
    this.clock -= dt;
    if (this.clock > 0 || !this.pairs.length) return;
    this.clock = 0.25;
    this.fetch(this.root.worldToLocal(camera.getWorldPosition(new THREE.Vector3())).length());
  }

  step(s, dt) {
    const out = this.selected === s.index;
    let moved = false;
    // one pair for another: the old one goes, then the new one comes
    if (s.next !== undefined) {
      s.wait -= dt;
      if (s.wait <= 0) {
        s.shown = s.pair && !this.calm ? Math.max(0, s.shown - dt / SEASON_S) : 0;
        if (s.shown === 0) { this.free(s); s.pair = s.next; s.next = undefined; s.yaw = REST; this.clock = 0; }
        moved = true;
      }
    } else if (s.pair && s.shown < 1) { s.shown = this.calm ? 1 : Math.min(1, s.shown + dt / SEASON_S); moved = true; }
    // the drawer
    const goal = out ? 1 : 0;
    if (s.slide !== goal) {
      s.slideT = this.calm ? 1 : Math.min(1, s.slideT + dt / (out ? OUT_S : BACK_S));
      const e = smoother(Math.max(0, s.slideT));
      s.slide = s.slideT >= 1 ? goal : THREE.MathUtils.lerp(s.slide0 ?? 1 - goal, goal, e);
      if (!out) s.yaw = s.slide === 0 ? REST : s.yaw0 + wrapPi(REST - s.yaw0) * e; // turned back on the way in
      moved = true;
    }
    if (out && !s.dragging) {
      const want = this.calm ? 0 : SPIN * smoother(THREE.MathUtils.clamp(s.slide * 1.5 - 0.5, 0, 1));
      s.vel += (want - s.vel) * (1 - Math.exp(-(Math.abs(s.vel) > SPIN * 1.5 ? 2.2 : 1.6) * dt));
      s.yaw += s.vel * dt;
      moved = true;
    } else if (s.dragging) moved = true;
    return moved;
  }

  /** Puts every shelf and pair where its slot says. */
  pose() {
    const m = new THREE.Matrix4(), at = new THREE.Vector3();
    for (const s of this.slots) {
      at.set(s.x, s.y, s.z + s.slide * SLIDE);
      this.shelves.setMatrixAt(s.index, m.makeTranslation(at.x, at.y, at.z));
      const there = s.pair ? s.shown * Math.max(s.light?.mesh ? s.light.on : 0, s.full?.mesh ? s.full.on : 0) : 0;
      this.shade.setXYZ(s.index, Math.cos(s.yaw), Math.sin(s.yaw), there * there * (3 - 2 * there));
      this.feet.setXYZ(s.index, ...s.feet);
      for (const v of [s.light, s.full]) if (v?.holder) { v.holder.position.copy(at); v.holder.rotation.y = s.yaw; }
    }
    for (const a of [this.shelves.instanceMatrix, this.shade, this.feet]) a.needsUpdate = true;
  }

  // ------------------------------------------------------------ scans
  /** One file at a time: the pair that is out goes first, then the light versions of the season. */
  fetch(distance) {
    if (!this.scans) return;
    if (distance > FAR) { for (const s of this.slots) this.free(s); return; }
    for (const s of this.slots) if (s.full && this.selected !== s.index && s.slide === 0 && (s.full.on === 0 || !s.full.mesh)) this.drop(s, 'full');
    if (this.busy || distance > NEAR) return;
    const out = this.slots[this.selected];
    if (out?.pair?.url && !out.full && out.next === undefined) { this.load(out, 'full'); return; }
    const s = this.slots.find((x) => x.next === undefined && x.pair && !x.light);
    if (s) this.load(s, 'light');
  }

  async load(s, kind) {
    const pair = s.pair, url = kind === 'full' ? pair.url : pair.preview || pair.url;
    const scan = s[kind] = { url, on: 0, mesh: null, holder: null, failed: false };
    this.busy = scan;
    let mesh = null;
    try {
      if (kind === 'light' && canFlake(url)) { mesh = await openFlakes(url); this.primer.visible = false; }
      else mesh = await openSplats(await this.scans.spark(), url);
      if (s[kind] !== scan) { mesh.dispose(); return; } // the season changed, or the visitor left
      s.feet = this.mount(scan, mesh, pair, kind === 'full');
      this.stats[kind]++;
      this.pose();
    } catch (err) {
      mesh?.dispose?.();
      if (s[kind] === scan) scan.failed = true;
      console.warn(`Скан пары «${pair.name}» не загрузился, ${kind === 'full' ? 'остаётся лёгкая версия' : 'ниша пустая'} (${url}):`, err?.message || err);
    } finally {
      if (this.busy === scan) this.busy = null;
    }
  }

  /** The pair's middle over the shelf's, its soles on the wood; a pair of an unlikely size is brought to a real one. Returns where its feet are. */
  mount(scan, mesh, pair, full) {
    mesh.rotation.set(...pair.rotation.map((v) => THREE.MathUtils.degToRad(v)));
    const box = splatBox(mesh);
    const length = Math.max(box.size.x, box.size.z);
    let k = pair.scale;
    if (length * k < 0.18 || length * k > 0.5) {
      k = 0.31 / Math.max(length, 1e-6);
      if (full) console.info(`Скан «${pair.name}»: размер в файле ${(length * pair.scale).toFixed(2)} м не похож на обувь, подогнан к 31 см`);
    }
    mesh.scale.setScalar(k);
    mesh.position.set(-box.centre.x * k, -box.floor * k, -box.centre.z * k);
    mesh.settle?.();
    mesh.opacity = 0;
    scan.holder = new THREE.Group();
    scan.holder.name = `shoe-scan-${pair.id}`;
    scan.holder.add(mesh);
    if (full) { // writes depth only: the soft background behind the pair stops at its edge
      scan.hull = voxelHull(box.xs, box.ys, box.zs, k, box.centre.x * k, box.floor * k, box.centre.z * k, 0.01, 0.76); // small cubes: the rim they leave round a shoe is millimetres
      scan.hull.renderOrder = 20;
      scan.hull.frustumCulled = false;
      scan.holder.add(scan.hull);
    }
    scan.mesh = mesh;
    this.root.add(scan.holder);
    return feetOf(box, k);
  }

  /** Comes in and goes out softly; the common tone of the scans, the pair's own, and the warm light of the niche. */
  tone(s, scan, dt, light) {
    const full = scan === s.full;
    const on = full ? (this.selected === s.index ? 1 : 0) : (s.full?.mesh && s.full.on >= 1 ? 0 : 1);
    if (scan.on !== on) { scan.on = this.calm ? on : THREE.MathUtils.clamp(scan.on + Math.sign(on - scan.on) * dt / 0.45, 0, 1); this.pose(); }
    const o = scan.on * scan.on * (3 - 2 * scan.on) * (s.next !== undefined || s.shown < 1 ? s.shown : 1);
    scan.mesh.opacity = o;
    scan.holder.visible = o > 0.002;
    const O = this.scans.opts, p = s.pair ?? { exposure: 1, tint: [1, 1, 1] }, k = O.followLight, L = light ?? { level: 1, color: { r: 1, g: 1, b: 1 } };
    const level = p.exposure * O.exposure * (1 + (L.level - 1) * k), inside = 1 - s.slide;
    const warm = [1, 1 - 0.05 * inside, 1 - 0.13 * inside];
    const c = [L.color.r, L.color.g, L.color.b].map((v, i) => level * p.tint[i] * O.tint[i] * warm[i] * (1 + (v - 1) * k));
    scan.mesh.recolor.setRGB(c[0], c[1], c[2]);
  }

  drop(s, kind) {
    const scan = s[kind];
    if (!scan) return;
    s[kind] = null; // a load still on its way sees this and gives its file up
    if (this.busy === scan) this.busy = null;
    if (!scan.mesh) return;
    scan.holder.removeFromParent();
    scan.mesh.dispose();
    scan.hull?.dispose();
    this.stats[kind]--;
  }

  free(s) { this.drop(s, 'light'); this.drop(s, 'full'); }
}

// ------------------------------------------------------------------ shapes
/** A fresh material with another's pictures (a clone would drag that one's shader patches along). */
function plain(m, params) {
  return new THREE.MeshStandardMaterial({ map: m.map, normalMap: m.normalMap, normalScale: m.normalScale.clone(), roughnessMap: m.roughnessMap, metalness: 0, ...params });
}

/** An oak board as deep as the niche, its top at y = 0, the front edge rounded over and just proud of the stone. */
function shelfGeometry() {
  const { NICHE_W, SHELF_T: t, NOSE, D, BACK } = WALL, w = NICHE_W - 0.004, d = D - BACK, r = 0.007;
  const s = new THREE.Shape(), z1 = d / 2 + NOSE, z0 = -d / 2; // the section: x = z of the board
  s.moveTo(z0, -t); s.lineTo(z1 - r, -t); s.absarc(z1 - r, -t + r, r, -Math.PI / 2, 0, false);
  s.lineTo(z1, -r); s.absarc(z1 - r, -r, r, 0, Math.PI / 2, false); s.lineTo(z0, 0); s.closePath();
  const g = new THREE.ExtrudeGeometry(s, { depth: w, bevelEnabled: false, curveSegments: 4 });
  g.translate(0, 0, -w / 2).rotateY(-Math.PI / 2); // the section's x -> z, its depth -> -x
  // the grain runs along the board: the picture's fibres go up and down
  const p = g.attributes.position, n = g.attributes.normal, uv = g.attributes.uv;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, (Math.abs(n.getY(i)) > 0.7 ? p.getZ(i) : p.getY(i) + d / 2) / 1.2, p.getX(i) / 1.2);
  return normalizeAttributes(g);
}

/** Where a pair stands, from the lowest 15 mm of its scan: [a shoe's axis from the middle, half its width, half its length], in metres. */
function feetOf({ centre, floor, xs, ys, zs }, k) {
  const sides = [[], []], along = [];
  for (let i = 0; i < xs.length; i++) {
    if ((ys[i] - floor) * k > 0.015) continue;
    const x = (xs[i] - centre.x) * k;
    sides[x < 0 ? 0 : 1].push(Math.abs(x)); along.push(Math.abs(zs[i] - centre.z) * k);
  }
  if (Math.min(sides[0].length, sides[1].length) < 20) return FEET;
  const at = (list, p) => list.sort((a, b) => a - b)[Math.floor((list.length - 1) * p)];
  const inner = (at(sides[0], 0.03) + at(sides[1], 0.03)) / 2, outer = (at(sides[0], 0.97) + at(sides[1], 0.97)) / 2;
  return [(inner + outer) / 2, THREE.MathUtils.clamp((outer - inner) / 2, 0.03, 0.08), THREE.MathUtils.clamp(at(along, 0.97), 0.08, 0.2)];
}

// ------------------------------------------------------------------ materials
/** The niche's hidden light on the shelf that slides in it, worked out where it is (see shoeWall.js). */
function withNicheLight(material) {
  return patchShader(material, 'nichelight', (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vNiche; varying vec3 vNicheN;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        { vec4 q = vec4(transformed, 1.0); vec3 nn = objectNormal;
          #ifdef USE_INSTANCING
          q = instanceMatrix * q; nn = mat3(instanceMatrix) * nn;
          #endif
          float row = step(${((WALL.ROWS[0] + WALL.NICHE_H + WALL.ROWS[1]) / 2).toFixed(3)}, q.y);
          float col = clamp(floor(q.x / ${WALL.PITCH.toFixed(3)} + 0.5), -${((WALL.COLS - 1) / 2).toFixed(1)}, ${((WALL.COLS - 1) / 2).toFixed(1)});
          vNiche = vec3(q.x - col * ${WALL.PITCH.toFixed(3)}, q.y - mix(${(WALL.ROWS[0] + WALL.NICHE_H).toFixed(3)}, ${(WALL.ROWS[1] + WALL.NICHE_H).toFixed(3)}, row), q.z);
          vNicheN = nn; }`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vNiche; varying vec3 vNicheN;\n${NICHE_LIGHT_GLSL}`)
      .replace('#include <aomap_fragment>', `#include <aomap_fragment>
        { // in the niche the hall's light is thin, more so towards the back; the hidden strips make up for it
          float open = mix(0.6, 1.0, smoothstep(${(WALL.D - 0.25).toFixed(3)}, ${(WALL.D + 0.12).toFixed(3)}, vNiche.z));
          reflectedLight.indirectDiffuse *= open; reflectedLight.indirectSpecular *= open;
          vec3 n = normalize(vNicheN);
          // drawn out of its niche, a pair stands in the warm light that spills over the wall's front
          float spill = smoothstep(${(WALL.D - 0.04).toFixed(3)}, ${(WALL.D + 0.1).toFixed(3)}, vNiche.z) * (0.24 + 0.6 * max(n.y, 0.0) + 0.42 * max(n.z, 0.0));
          reflectedLight.indirectDiffuse += diffuseColor.rgb * NICHE_GLOW * (nicheLight(vNiche, n) + spill); }`);
  });
}

/** The soft shade a pair lays on its shelf: two feet, turned as the pair is (aPair: cos, sin, how much). */
function withPairShade(material) {
  return patchShader(material, 'pairshade', (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec3 aPair, aFeet;\nvarying vec3 vFoot, vFeet;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vFoot = vec3(aPair.x * position.x - aPair.y * position.z, aPair.y * position.x + aPair.x * position.z, aPair.z * step(0.5, normal.y));
        vFeet = aFeet;`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vFoot, vFeet;')
      .replace('#include <aomap_fragment>', `#include <aomap_fragment>
        if (vFoot.z > 0.0) {
          vec2 q = vec2((abs(vFoot.x) - vFeet.x) / vFeet.y, vFoot.y / vFeet.z);
          float e = (length(q) - 1.0) * vFeet.y; // metres past the foot's edge, roughly
          float shade = 1.0 - vFoot.z * (0.62 * exp(-max(e, 0.0) / 0.018) + 0.16 * exp(-max(e, 0.0) / 0.07));
          reflectedLight.indirectDiffuse *= shade; reflectedLight.directDiffuse *= shade; reflectedLight.indirectSpecular *= shade; reflectedLight.directSpecular *= shade;
        }`);
  });
}
