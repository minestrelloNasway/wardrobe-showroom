import * as THREE from 'three';
import { normalizeAttributes } from './geo.js';
import { patchShader, addMacroVariation } from './materials.js';
import { WALL, NICHES, NICHE_LIGHT_GLSL } from './shoeWall.js';
import { SHOE, SHOE_FAR, PAIR } from './shoeFormData.js';
import { openSplats, voxelHull, splatBox } from './splats.js';
import { openFlakes, canFlake, flakePrimer } from './flakes.js';

/**
 * What stands in the shoe wall: six oak shelves, each sliding out like a drawer, and the season's pairs.
 *
 * - Pairs come from config.json, block `shoes`; a niche without a pair is simply empty.
 * - Only the chosen season's pairs are there at all, and only their files are ever fetched, one at a
 *   time, once the visitor is near the wall. Going away frees them.
 * - In the niches stand the light versions (`preview`, a small splat file), drawn as flakes, see flakes.js.
 *   The full scan (`url`), soft and through Spark, is fetched for the pair pulled out, and freed when it goes back.
 * - Until a file has arrived, or where there is none, a plain neutral pair stands in, as the mannequins do.
 *
 * Everything is in the bay's frame (see shoeWall.js). Six shelves are one draw, the stand-in pairs in the
 * niches another; the one pulled out is drawn from a finer form.
 */
const SLIDE = 0.35; // how far a pair comes out
const REST = 0.5; // how a pair stands in its niche: turned a little, so one sees its side
const OUT_S = 1.05, BACK_S = 0.85, SEASON_S = 0.42;
const SPIN = 0.34; // rad/s: the slow turn of the pair pulled out
const NEAR = 9, FAR = 13; // files are fetched within the first distance to the wall, freed past the second
const TONES = [[0.68, 0.61, 0.53], [0.40, 0.32, 0.25], [0.76, 0.71, 0.64], [0.29, 0.25, 0.215], [0.56, 0.46, 0.36]]; // the mannequins' plaster, and deeper neighbours
/** Where few pairs stand, by their number: never a lopsided wall. */
const PLACED = [[], [1], [0, 2], [0, 1, 2], [0, 1, 2, 4], [0, 1, 2, 3, 5], [0, 1, 2, 3, 4, 5]];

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
      ...n, index, pair: null, next: undefined, shown: 0, wait: 0, slide: 0, slideT: 0, yaw: REST, yaw0: REST, vel: 0, dragging: false, dragVel: 0, light: null, full: null,
    }));

    const n = this.slots.length;
    // the deck's oak, a tone paler: under warm light the plain veneer goes red
    // (the pair's shade goes on first, so that it comes after the light in the shader and dims that too)
    const oak = withNicheLight(withPairShade(addMacroVariation(plain(M.oak, { color: new THREE.Color(1.02, 0.97, 0.92), roughness: 0.62 }), { scale: 0.5, amount: 0.03, desat: 0.38 })));
    const board = shelfGeometry();
    this.shade = new THREE.InstancedBufferAttribute(new Float32Array(n * 3), 3);
    board.setAttribute('aPair', this.shade);
    this.shelves = new THREE.InstancedMesh(board, oak, n);
    this.shelves.name = 'shoe-shelves';
    this.shelves.receiveShadow = true;

    const plaster = withFade(withNicheLight(new THREE.MeshStandardMaterial({ name: 'shoe-form', vertexColors: true, roughness: 0.86, metalness: 0, envMapIntensity: 0.6 })));
    this.forms = [SHOE_FAR, SHOE].map((data, near) => { // [in the niches, pulled out]
      const form = pairGeometry(data);
      form.setAttribute('aFade', new THREE.InstancedBufferAttribute(new Float32Array(n), 1));
      const mesh = new THREE.InstancedMesh(form, plaster, n);
      mesh.name = near ? 'shoe-form-near' : 'shoe-forms';
      mesh.receiveShadow = true;
      for (let i = 0; i < n; i++) mesh.setColorAt(i, new THREE.Color(...TONES[0]));
      return mesh;
    });
    this.pose();
    // where they can ever be, drawn out or not; not measured, since at first no pair is there
    const all = new THREE.Sphere(new THREE.Vector3(0, (WALL.ROWS[0] + WALL.ROWS[1] + WALL.NICHE_H) / 2, WALL.D), WALL.W / 2 + SLIDE);
    for (const mesh of [this.shelves, ...this.forms]) { mesh.boundingSphere = all; this.root.add(mesh); }
  }

  // ------------------------------------------------------------ seasons
  /** The collection (config.json) and the season to begin with. */
  setCollection(pairs, season) {
    this.pairs = pairs;
    if (!this.primer && pairs.some((p) => p.preview && canFlake(p.preview))) {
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
    const want = this.slots.map(() => null);
    PLACED[list.length].forEach((slot, i) => { want[slot] = list[i]; });
    for (const s of this.slots) {
      if (now) { this.free(s); s.pair = want[s.index]; s.next = undefined; s.shown = s.pair ? 1 : 0; this.tint(s); continue; }
      s.next = want[s.index] === s.pair ? undefined : want[s.index];
      s.wait = s.next === undefined ? 0 : s.col * 0.07 + (1 - s.row) * 0.05;
    }
    this.pose();
  }

  tint(s) {
    if (!s.pair) return;
    s.tone = new THREE.Color(...TONES[this.pairs.indexOf(s.pair) % TONES.length]);
  }

  // ------------------------------------------------------------ taking a pair out
  /** The niche under a ray (in the hall): { slot, distance, wall: true } or null. The whole cell counts, not just the shoes. */
  pick(ray) {
    const r = ray.clone().applyMatrix4(this.toBay);
    if (r.direction.z > -1e-3 || r.origin.z < WALL.D) return null;
    const t = (WALL.D - r.origin.z) / r.direction.z, x = r.origin.x + r.direction.x * t, y = r.origin.y + r.direction.y * t;
    if (Math.abs(x) > WALL.W / 2 || y < 0 || y > WALL.H) return null;
    const row = y < (WALL.ROWS[0] + WALL.NICHE_H + WALL.ROWS[1]) / 2 ? 0 : 1;
    const col = THREE.MathUtils.clamp(Math.round(x / WALL.PITCH + (WALL.COLS - 1) / 2), 0, WALL.COLS - 1);
    const inRow = y > WALL.ROWS[row] - 0.1 && y < WALL.ROWS[row] + WALL.NICHE_H + 0.1;
    const slot = this.slots.find((s) => s.row === row && s.col === col);
    return { slot: inRow && this.has(slot) ? slot.index : -1, distance: t };
  }

  has(slot) { return !!slot && !!slot.pair && slot.next === undefined; }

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
        if (s.shown === 0) { this.free(s); s.pair = s.next; s.next = undefined; s.yaw = REST; this.tint(s); this.clock = 0; }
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
    const m = new THREE.Matrix4(), at = new THREE.Vector3(), q = new THREE.Quaternion(), one = new THREE.Vector3(1, 1, 1), up = new THREE.Vector3(0, 1, 0);
    for (const f of this.forms) f.count = 0;
    for (const s of this.slots) {
      at.set(s.x, s.y, s.z + s.slide * SLIDE);
      this.shelves.setMatrixAt(s.index, m.makeTranslation(at.x, at.y, at.z));
      const there = s.pair ? s.shown : 0;
      this.shade.setXYZ(s.index, Math.cos(s.yaw), Math.sin(s.yaw), there * there * (3 - 2 * there));
      // the stand-in gives way to a scan that has come
      const scan = Math.max(s.light?.mesh ? s.light.on : 0, s.full?.mesh ? s.full.on : 0);
      if (there * (1 - scan) > 0) { // only what is there gets drawn
        const f = this.forms[s.slide > 0 || this.selected === s.index ? 1 : 0], k = f.count++;
        f.geometry.attributes.aFade.setX(k, there * (1 - scan));
        f.setMatrixAt(k, m.compose(at, q.setFromAxisAngle(up, s.yaw), one));
        f.setColorAt(k, s.tone);
      }
      for (const v of [s.light, s.full]) if (v?.holder) { v.holder.position.copy(at); v.holder.rotation.y = s.yaw; }
    }
    for (const a of [this.shelves.instanceMatrix, this.shade]) a.needsUpdate = true;
    for (const f of this.forms) {
      f.visible = f.count > 0;
      if (f.visible) for (const a of [f.instanceMatrix, f.instanceColor, f.geometry.attributes.aFade]) a.needsUpdate = true;
    }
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
    const s = this.slots.find((x) => x.next === undefined && x.pair?.preview && !x.light);
    if (s) this.load(s, 'light');
  }

  async load(s, kind) {
    const pair = s.pair, url = kind === 'full' ? pair.url : pair.preview;
    const scan = s[kind] = { url, on: 0, mesh: null, holder: null, failed: false };
    this.busy = scan;
    let mesh = null;
    try {
      if (kind === 'light' && canFlake(url)) { mesh = await openFlakes(url); this.primer.visible = false; }
      else mesh = await openSplats(await this.scans.spark(), url);
      if (s[kind] !== scan) { mesh.dispose(); return; } // the season changed, or the visitor left
      this.mount(scan, mesh, pair, kind === 'full');
      this.stats[kind]++;
      this.pose();
    } catch (err) {
      mesh?.dispose?.();
      if (s[kind] === scan) scan.failed = true;
      console.warn(`Скан пары «${pair.name}» не загрузился, остаётся ${kind === 'full' ? 'лёгкая версия' : 'нейтральная пара'} (${url}):`, err?.message || err);
    } finally {
      if (this.busy === scan) this.busy = null;
    }
  }

  /** The pair's middle over the shelf's, its soles on the wood; a pair of an unlikely size is brought to a real one. */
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

/** The neutral pair, from the one baked shoe: the right one, its mirror beside it, toes a little apart. Shade in the vertex colours. */
function pairGeometry(data) {
  const b = Uint8Array.from(atob(data), (c) => c.charCodeAt(0)), dv = new DataView(b.buffer), n = dv.getUint16(0, true), t = dv.getUint16(2, true) * 3;
  const pos = new Float32Array(n * 6), nor = new Float32Array(n * 6), col = new Float32Array(n * 6), index = [];
  for (let side = 0; side < 2; side++) {
    const s = side ? 1 : -1, c = Math.cos(0.07 * s), d = Math.sin(0.07 * s);
    for (let i = 0; i < n; i++) {
      const o = (side * n + i) * 3, p = [0, 1, 2].map((k) => dv.getInt16(4 + i * 6 + k * 2, true) / 1e5), q = [0, 1, 2].map((k) => dv.getInt8(4 + n * 6 + i * 3 + k) / 127);
      const [x, nx] = [-s * p[0], -s * q[0]];
      pos.set([x * c + p[2] * d + s * PAIR.gap, p[1], p[2] * c - x * d], o);
      nor.set([nx * c + q[2] * d, q[1], q[2] * c - nx * d], o);
      const sole = b[4 + n * 10 + i], k = (b[4 + n * 9 + i] / 255) * (sole ? 1.14 : 1);
      col.set([k, k * (sole ? 1.01 : 1), k * (sole ? 1.03 : 1)], o);
    }
    for (let i = 0; i < t; i += 3) {
      const [e, f, g] = [0, 1, 2].map((k) => side * n + dv.getUint16(4 + n * 11 + (i + k) * 2, true));
      if (s < 0) index.push(e, f, g); else index.push(e, g, f);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.setIndex(index);
  return g;
}

// ------------------------------------------------------------------ materials
/** The niche's hidden light on whatever stands or slides in it, worked out where it is (see shoeWall.js). */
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
      .replace('#include <common>', '#include <common>\nattribute vec3 aPair;\nvarying vec3 vFoot;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vFoot = vec3(aPair.x * position.x - aPair.y * position.z, aPair.y * position.x + aPair.x * position.z, aPair.z * step(0.5, normal.y));`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vFoot;')
      .replace('#include <aomap_fragment>', `#include <aomap_fragment>
        if (vFoot.z > 0.0) {
          vec2 q = vec2((abs(vFoot.x) - ${PAIR.gap.toFixed(3)}) / ${PAIR.halfW.toFixed(3)}, vFoot.y / ${PAIR.halfL.toFixed(3)});
          float e = (length(q) - 1.0) * ${PAIR.halfW.toFixed(3)}; // metres past the foot's edge, roughly
          float shade = 1.0 - vFoot.z * (0.62 * exp(-max(e, 0.0) / 0.018) + 0.16 * exp(-max(e, 0.0) / 0.07));
          reflectedLight.indirectDiffuse *= shade; reflectedLight.directDiffuse *= shade; reflectedLight.indirectSpecular *= shade; reflectedLight.directSpecular *= shade;
        }`);
  });
}

/** Comes and goes as fine grain, still opaque: nothing to sort, no second pass. */
function withFade(material) {
  return patchShader(material, 'pairfade', (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aFade;\nvarying float vFade;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvFade = aFade;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vFade;')
      .replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>
        if (vFade < 0.999 && fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) > vFade) discard;`);
  });
}
