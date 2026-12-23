import * as THREE from 'three';
import { assetUrl } from '../core/assets.js';
import { contactShadow } from './places.js';

/**
 * Gaussian-splat scans of the looks (.spz / .ply via Spark), loaded by distance.
 *
 * - A look without `url` (the default) keeps its mannequin; nothing else happens.
 * - Spark itself is imported only when the first scan is due to load.
 * - The mannequin stays until a scan has actually loaded; a failed scan leaves it in place
 *   (one warning in the console, no retries until the look is moved).
 * - Normalised on the fly: the config's rotation and scale, then (or to `height`, if given) the
 *   body is centred on the rug and its feet put on the rug top; the place's turntable gives the facing.
 * - Grounded like the mannequins: a soft contact shadow, and an invisible hull that writes depth
 *   (so the background blur in «Осмотреть», AO and motion blur see the figure) and casts the sun's shadow.
 * - Tone: the look's `exposure`/`tint` on top of the global ones, and a share (`followLight`) of the
 *   hall's current light relative to neutral, as the styles shift it.
 * - Distance: at most `maxLoaded` full scans at once; the look being inspected or walked to first,
 *   then the nearest within `loadRadius`; a scan unloads past `unloadRadius` or when outranked,
 *   and its mannequin comes back. One download at a time.
 */
const DEFAULTS = { maxLoaded: 3, loadRadius: 11, unloadRadius: 14, exposure: 1, tint: [1, 1, 1], followLight: 0.5 };
const FADE_S = 0.6;
const SCHEDULE_S = 0.25;
const LOAD_TIMEOUT_S = 90;

/** Fetches a splat file (a path on this site, or https://) and gives its mesh once it is ready; throws if it never is. */
export async function openSplats({ SplatMesh }, address, format = null) {
  const url = /^https:\/\//i.test(address) ? address : assetUrl(address.replace(/^\.?\//, ''));
  const ext = (format || url.split(/[?#]/)[0].split('.').pop() || '').toLowerCase();
  const mesh = new SplatMesh({ url, fileType: ['spz', 'ply', 'splat', 'ksplat'].includes(ext) ? ext : undefined });
  let timer = 0;
  try {
    await Promise.race([
      mesh.initialized,
      new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(`нет ответа за ${LOAD_TIMEOUT_S} с`)), LOAD_TIMEOUT_S * 1000); }),
    ]);
    if (!(mesh.numSplats > 0)) throw new Error('в файле нет сплатов');
  } catch (err) { mesh.dispose(); throw err; } finally { clearTimeout(timer); }
  return mesh;
}

export class ScanManager {
  constructor(scene, renderer, options = {}) {
    this.scene = scene;
    this.renderer = renderer;
    this.opts = { ...DEFAULTS, ...options };
    this.entries = new Map(); // look id -> entry
    this.sparkP = null;
    this.loading = null; // the entry being downloaded
    this.clock = 0;
    this.light = { level: 1, color: new THREE.Color(1, 1, 1) };
    this.stats = { loaded: 0, splats: 0, failed: 0 };
    this.onChange = null; // a scan came or went (its hull casts the sun's shadow)
  }

  setOptions(o = {}) { this.opts = { ...DEFAULTS, ...o }; }

  spark() {
    if (!this.sparkP) {
      this.sparkP = import('@sparkjsdev/spark').then((mod) => {
        const spark = new mod.SparkRenderer({ renderer: this.renderer });
        spark.name = 'spark';
        this.scene.add(spark);
        return mod;
      });
    }
    return this.sparkP;
  }

  /** The look now on `place` (after setPlaceLook). Loading itself happens in update(), by distance. */
  async show(place, look) {
    for (const e of this.entries.values()) if (e.place === place && e.look.id !== look?.id) this.unload(e);
    if (!look?.url) return;
    let e = this.entries.get(look.id);
    if (e && e.place !== place) { this.unload(e); e.place = place; e.failed = false; }
    if (!e) this.entries.set(look.id, { look, place, state: 'idle', token: 0, failed: false });
    // setPlaceLook shows the mannequin again on every reassignment: keep it hidden under a scan
    else if (e.state === 'ready' && e.fade >= 1 && look.hidePlaceholder) place.figure.visible = false;
  }

  /** Drop the looks that are no longer on any place. */
  prune(placedIds) {
    for (const [id, e] of this.entries) {
      if (placedIds.has(id)) continue;
      this.unload(e);
      this.entries.delete(id);
    }
  }

  /**
   * Per frame. `camera` for distances; `inspect` / `focus`: place indices (or null) that go first;
   * `atmosphere` for the light the scans follow.
   */
  update(dt, { camera, inspect = null, focus = null, atmosphere = null }) {
    if (atmosphere) atmosphere.lightRatio(this.light);
    for (const e of this.entries.values()) if (e.state === 'ready') this.tone(e, dt);
    this.clock -= dt;
    if (this.clock > 0 || !this.entries.size) return;
    this.clock = SCHEDULE_S;
    this.schedule(camera, inspect, focus);
  }

  schedule(camera, inspect, focus) {
    const O = this.opts;
    const list = [];
    for (const e of this.entries.values()) {
      if (e.failed) continue;
      const d = camera.position.distanceTo(e.place.centre);
      const held = e.state === 'ready' || e.state === 'loading';
      const first = e.place.index === inspect ? 2 : e.place.index === focus ? 1 : 0;
      if (!first && d > (held ? O.unloadRadius : O.loadRadius)) continue;
      list.push({ e, rank: -first * 1000 + d });
    }
    list.sort((a, b) => a.rank - b.rank);
    const want = new Set(list.slice(0, O.maxLoaded).map((x) => x.e));
    for (const e of this.entries.values()) if (!want.has(e) && e.state !== 'idle') this.unload(e);
    if (this.loading) return;
    const next = list.find((x) => want.has(x.e) && x.e.state === 'idle');
    if (next) this.load(next.e);
  }

  async load(e) {
    const { look } = e;
    const token = ++e.token;
    e.state = 'loading';
    this.loading = e;
    let mesh = null;
    try {
      const mod = await this.spark();
      if (token !== e.token) return;
      mesh = await openSplats(mod, look.url, look.format);
      if (token !== e.token) { mesh.dispose(); return; } // unloaded or moved meanwhile
      this.mount(e, mesh);
    } catch (err) {
      mesh?.dispose?.();
      if (token !== e.token) return;
      e.state = 'idle';
      e.failed = true;
      this.stats.failed++;
      console.warn(`Скан образа «${look.name}» не загрузился, остаётся манекен (${look.url}):`, err?.message || err);
    } finally {
      if (this.loading === e) this.loading = null;
    }
  }

  /** Normalise a loaded scan, build its grounding, put it on its place and start the fade-in. */
  mount(e, mesh) {
    const { look, place } = e;
    const r = look.rotation.map((v) => THREE.MathUtils.degToRad(Number(v) || 0));
    mesh.rotation.set(r[0], r[1], r[2]);
    const fit = measure(mesh, look);
    mesh.scale.setScalar(fit.scale);
    const holder = new THREE.Group();
    holder.name = `scan-${look.id}`;
    const [px = 0, py = 0, pz = 0] = look.position;
    holder.position.set(-fit.cx + px, -fit.floor + py, -fit.cz + pz);
    holder.add(mesh);

    // depth-only hull, drawn after the splats so it never hides them; casts the sun's shadow
    const hull = fit.hull;
    hull.position.set(fit.cx, fit.floor, fit.cz); // the hull is built in the normalised frame
    hull.renderOrder = 20;
    hull.castShadow = true;
    hull.frustumCulled = false;
    holder.add(hull);

    const shadow = contactShadow(fit.footW, fit.footD, { strength: 0.4, falloff: 1.0 });
    shadow.position.set(0, 0.0065, 0); // just over the rug top (the slot sits 2 mm under it)

    place.slot.add(holder, shadow);
    mesh.opacity = 0;
    Object.assign(e, { state: 'ready', mesh, holder, hull, shadow, fade: 0, splats: mesh.numSplats, height: fit.height });
    this.stats.loaded++;
    this.stats.splats += e.splats;
    if (fit.note) console.info(`Скан «${look.name}»: ${fit.note}`);
    this.tone(e, 0);
    this.onChange?.();
  }

  /** Fade-in, then the mannequin goes; colour follows exposure, tint and the hall's light. */
  tone(e, dt) {
    const O = this.opts, L = this.light, t = e.look.tint, g = O.tint, k = O.followLight;
    if (e.fade < 1) {
      e.fade = Math.min(1, e.fade + dt / FADE_S);
      e.mesh.opacity = e.fade * e.fade * (3 - 2 * e.fade);
      if (e.fade >= 1 && e.look.hidePlaceholder) e.place.figure.visible = false;
    }
    const level = e.look.exposure * O.exposure * (1 + (L.level - 1) * k);
    e.mesh.recolor.setRGB(
      level * t[0] * g[0] * (1 + (L.color.r - 1) * k),
      level * t[1] * g[1] * (1 + (L.color.g - 1) * k),
      level * t[2] * g[2] * (1 + (L.color.b - 1) * k),
    );
  }

  unload(e) {
    e.token++;
    if (e.state === 'ready') {
      e.holder.removeFromParent();
      e.shadow.removeFromParent();
      e.mesh.dispose();
      e.hull.dispose(); // the instanced cubes (their box geometry is shared)
      e.shadow.geometry.dispose();
      e.shadow.material.dispose();
      this.stats.loaded--;
      this.stats.splats -= e.splats;
      if (e.place.lookId === e.look.id) e.place.figure.visible = true;
      this.onChange?.();
    }
    if (this.loading === e) this.loading = null;
    e.state = 'idle';
    e.mesh = e.holder = e.hull = e.shadow = null;
  }
}

const HULL_MAT = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: true, transparent: true, side: THREE.DoubleSide });
HULL_MAT.name = 'scan-hull';

const sorted = (a) => Float32Array.from(a).sort();
const pct = (s, f) => s[Math.min(s.length - 1, Math.max(0, Math.round(f * (s.length - 1))))];

/** The centres of the opaque splats, turned by q: [xs, ys, zs]. */
function centres(mesh, q, step) {
  const xs = [], ys = [], zs = [], p = new THREE.Vector3();
  const take = (center) => { p.copy(center).applyQuaternion(q); xs.push(p.x); ys.push(p.y); zs.push(p.z); };
  mesh.forEachSplat((i, center, scales, quat, opacity) => { if (i % step === 0 && opacity >= 0.25) take(center); });
  if (xs.length < 50) mesh.forEachSplat((i, center) => { if (i % step === 0) take(center); }); // nearly everything translucent: take all
  return [xs, ys, zs];
}

/** The box a scan of a thing fills, as its mesh is turned: middle, size and floor, a few stray splats aside. */
export function splatBox(mesh) {
  const [xs, ys, zs] = centres(mesh, new THREE.Quaternion().setFromEuler(mesh.rotation), Math.max(1, Math.floor(mesh.numSplats / 60000)));
  const [x, y, z] = [xs, ys, zs].map(sorted), lo = (s) => pct(s, 0.004), hi = (s) => pct(s, 0.996);
  return {
    centre: new THREE.Vector3((lo(x) + hi(x)) / 2, (lo(y) + hi(y)) / 2, (lo(z) + hi(z)) / 2),
    size: new THREE.Vector3(hi(x) - lo(x), hi(y) - lo(y), hi(z) - lo(z)), floor: lo(y), xs, ys, zs,
  };
}

/**
 * Where the body is, from the splat centres as rotated and scaled by the config: robust floor
 * (0.5th percentile of opaque splats), centre (medians), height (to the 99.5th), auto-fit if the
 * height is implausible, a footprint for the contact shadow and a stacked-ellipse hull.
 */
function measure(mesh, look) {
  const q = new THREE.Quaternion().setFromEuler(mesh.rotation);
  const n = mesh.numSplats, step = Math.max(1, Math.floor(n / 80000));
  const [xs, ys, zs] = centres(mesh, q, step);
  const sy = sorted(ys);
  const y0 = pct(sy, 0.005), y1 = pct(sy, 0.995);
  const raw = Math.max(1e-6, y1 - y0);
  let scale = look.scale, note = '';
  if (look.height) { scale = look.height / raw; note = `высота подогнана к ${look.height} м`; }
  else if (raw * scale < 0.5 || raw * scale > 2.6) {
    note = `рост в файле ${(raw * scale).toFixed(2)} м не похож на человека, подогнан к 1,75 м (задайте "height" или "scale")`;
    scale = 1.75 / raw;
  }
  const cx = pct(sorted(xs), 0.5) * scale, cz = pct(sorted(zs), 0.5) * scale, floor = y0 * scale, height = raw * scale;

  const hull = voxelHull(xs, ys, zs, scale, cx, floor, cz);

  // contact shadow: the spread of the lowest 12 cm, with a margin
  const lowX = [], lowZ = [];
  for (let i = 0; i < ys.length; i++) if (ys[i] * scale - floor < 0.12) { lowX.push(Math.abs(xs[i] * scale - cx)); lowZ.push(Math.abs(zs[i] * scale - cz)); }
  const footW = THREE.MathUtils.clamp(2 * (lowX.length ? pct(sorted(lowX), 0.9) : 0.15) + 0.22, 0.36, 1.1);
  const footD = THREE.MathUtils.clamp(2 * (lowZ.length ? pct(sorted(lowZ), 0.9) : 0.15) + 0.22, 0.36, 0.9);
  return { scale, cx, cz, floor, height, hull, footW, footD, note };
}

/**
 * The depth hull: 3 cm voxels where opaque splat centres are (two or more per voxel, so lone
 * floaters do not count), only the ones on the surface, as one instanced mesh of slightly
 * oversized cubes. It follows the silhouette to a few millimetres beyond the splat centres and
 * leaves the gap between the legs open, so the background blur in «Осмотреть» stops right at the
 * clothes, with no sharp halo of background around them.
 */
const VOX_BOX = new THREE.BoxGeometry(1.25, 1.25, 1.25);
export function voxelHull(xs, ys, zs, scale, cx, floor, cz, VOX = 0.03, size = 1) {
  const key = (i, j, k) => (i + 512) * 1048576 + (j + 512) * 1024 + (k + 512);
  const count = new Map();
  for (let n = 0; n < xs.length; n++) {
    const i = Math.floor((xs[n] * scale - cx) / VOX), j = Math.floor((ys[n] * scale - floor) / VOX), k = Math.floor((zs[n] * scale - cz) / VOX);
    if (Math.abs(i) > 500 || j < -2 || j > 500 || Math.abs(k) > 500) continue;
    const kk = key(i, j, k);
    count.set(kk, (count.get(kk) || 0) + 1);
  }
  const min = xs.length > 4000 ? 2 : 1;
  const solid = new Set();
  for (const [kk, c] of count) if (c >= min) solid.add(kk);
  const cells = [];
  for (const kk of solid) {
    const i = Math.floor(kk / 1048576) - 512, j = (Math.floor(kk / 1024) % 1024) - 512, k = (kk % 1024) - 512;
    const inner = solid.has(key(i + 1, j, k)) && solid.has(key(i - 1, j, k)) && solid.has(key(i, j + 1, k))
      && solid.has(key(i, j - 1, k)) && solid.has(key(i, j, k + 1)) && solid.has(key(i, j, k - 1));
    if (!inner) cells.push(i, j, k);
  }
  const n = cells.length / 3;
  const mesh = new THREE.InstancedMesh(VOX_BOX, HULL_MAT, Math.max(1, n));
  const m = new THREE.Matrix4();
  for (let c = 0; c < n; c++) {
    m.makeScale(VOX * size, VOX * size, VOX * size).setPosition((cells[c * 3] + 0.5) * VOX, Math.max(0, (cells[c * 3 + 1] + 0.5) * VOX), (cells[c * 3 + 2] + 0.5) * VOX);
    mesh.setMatrixAt(c, m);
  }
  mesh.count = n;
  mesh.instanceMatrix.needsUpdate = true;
  mesh.computeBoundingSphere();
  return mesh;
}
