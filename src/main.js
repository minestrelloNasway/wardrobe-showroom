import '@fontsource/cormorant-garamond/cyrillic-500.css';
import '@fontsource/cormorant-garamond/cyrillic-600.css';
import '@fontsource/cormorant-garamond/latin-500.css';
import '@fontsource/cormorant-garamond/latin-600.css';
import '@fontsource-variable/manrope/index.css';
import './styles.css';

import * as THREE from 'three';
import { createRenderer, PostFX, PRESETS, isMobile } from './core/renderer.js';
import { Progress, setMaxAnisotropy, assetUrl } from './core/assets.js';
import { CameraRig } from './core/rig.js';
import { Input, Joystick } from './core/input.js';
import { createMaterials, globalUniforms } from './scene/materials.js';
import { buildAtrium } from './scene/atrium.js';
import { setupLighting, loadSky, bakeEnvironment } from './scene/lighting.js';
import { createFoliageMaterials, foliageUniforms } from './scene/foliage.js';
import { buildPark, PARK, podiumAngle } from './scene/park.js';
import { buildLooks, LOOK, lookCentre, spotUniforms, setLookStyle } from './scene/looks.js';
import { Atmosphere, resolveStyle, STYLES } from './scene/styles.js';
import { loadScans } from './scene/splats.js';

const params = new URLSearchParams(location.search);
const $ = (id) => document.getElementById(id);
const container = $('app');
const isTouch = isMobile || matchMedia('(pointer: coarse)').matches;

const progress = new Progress((v) => {
  const p = Math.round(v * 100);
  $('loader-bar').style.width = `${p}%`;
  $('loader-pct').textContent = `${p}%`;
});

const renderer = createRenderer(container);
setMaxAnisotropy(renderer.capabilities.getMaxAnisotropy());
const scene = new THREE.Scene();
const baseFov = isMobile || container.clientWidth < container.clientHeight ? 52 : 40;
const camera = new THREE.PerspectiveCamera(baseFov, container.clientWidth / container.clientHeight, 0.1, 120);
const post = new PostFX(renderer, scene, camera);

const app = {
  sun: null, looks: [], rig: null, config: null, fixedDt: 0, shadowDirty: true, frame: 0,
  dpr: 1, perf: { acc: 0, n: 0, t: 0 },
};
window.__app = app;

const qualityKey = params.get('q') || localStorage.getItem('quality') || (isMobile ? 'normal' : 'ultra');
applyQuality(qualityKey);

function applyQuality(key) {
  const preset = PRESETS[key] || PRESETS.normal;
  app.preset = preset;
  app.dpr = Math.min(window.devicePixelRatio, preset.maxDpr);
  renderer.setPixelRatio(app.dpr);
  post.setQuality(preset);
  if (app.sun) {
    app.sun.shadow.mapSize.set(preset.shadow, preset.shadow);
    app.sun.shadow.map?.dispose();
    app.sun.shadow.map = null;
    app.shadowDirty = true;
  }
  onResize();
  document.querySelectorAll('.quality button').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.q === key)));
}

async function loadConfig() {
  try {
    const r = await fetch(assetUrl('config.json'), { cache: 'no-cache' });
    return await r.json();
  } catch (e) {
    console.warn('config.json missing', e);
    return { slots: [] };
  }
}

async function init() {
  const configP = loadConfig();
  const doneBuild = progress.step('build', 2);
  const M = createMaterials();
  loadSky(scene);
  const { sun, hemi } = setupLighting(scene);
  app.sun = sun;
  sun.shadow.mapSize.set(app.preset.shadow, app.preset.shadow);
  scene.add(buildAtrium(M).root);
  const F = createFoliageMaterials();
  const [park, looks, config] = await Promise.all([buildPark(M, F), buildLooks(M), configP]);
  scene.add(park.root, looks.root);
  app.park = park;
  app.looks = looks.looks;
  app.config = config;
  // look styles: each look's accent light, and the hall's atmosphere when it is in focus
  for (const slot of config.slots || []) {
    const p = app.looks[(slot?.podium ?? 0) - 1];
    if (p) setLookStyle(p, resolveStyle(slot.style));
  }
  app.atmosphere = new Atmosphere({ scene, sun, hemi, post });
  doneBuild();

  await new Promise((res) => {
    const check = () => (progress.net >= 1 ? res() : setTimeout(check, 50));
    check();
  });

  const doneCompile = progress.step('compile', 2);
  setupRig();
  await renderer.compileAsync(scene, camera);
  doneCompile();

  const doneEnv = progress.step('env', 1);
  renderer.shadowMap.needsUpdate = true;
  renderer.render(scene, camera); // shadows first so the capture sees them
  bakeEnvironment(renderer, scene, new THREE.Vector3(0, 2.4, 0), { size: 256, bounces: 2 });
  doneEnv();

  if (params.get('spot')) spotUniforms.uSpotCol.value.forEach((c) => c.multiplyScalar(Number(params.get('spot'))));
  start();
  loadScans(config, app.looks, scene, renderer).catch((e) => console.error(e));
}

// ------------------------------------------------------------------ camera rig & UI
function setupRig() {
  const rig = new CameraRig(camera, {
    podiumCount: PARK.PODIUMS,
    podiumPosition: (i) => lookCentre(i),
    podiumAngle,
    baseFov,
  });
  app.rig = rig;

  const cam = params.get('cam');
  if (cam) {
    const v = cam.split(',').map(Number);
    camera.position.set(v[0], v[1], v[2]);
    camera.lookAt(v[3], v[4], v[5]);
    rig.focus.set(v[3], v[4], v[5]);
    rig.mode = 'static';
    if (params.get('fov')) rig.fov = Number(params.get('fov'));
  } else {
    rig.jumpTo(params.get('view') || 'overview');
  }
  camera.updateMatrixWorld();
  buildUI();
}

function slotName(i) {
  const s = app.config?.slots?.find((x) => (x.podium ?? 0) - 1 === i);
  return s?.name || `Образ ${i + 1}`;
}

function buildUI() {
  const rig = app.rig;
  const cfg = app.config || {};
  if (cfg.title) $('brand-title').textContent = cfg.title;
  if (cfg.subtitle) $('brand-sub').textContent = cfg.subtitle;
  const n = cfg.slots?.length || PARK.PODIUMS;
  const plural = n % 10 === 1 && n % 100 !== 11 ? 'образ' : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? 'образа' : 'образов';
  $('brand-count').textContent = `${n} ${plural}`;

  const views = $('views');
  const mk = (name, label, title, cls = '') => {
    const b = document.createElement('button');
    b.textContent = label;
    b.dataset.view = name;
    b.title = title;
    if (cls) b.className = cls;
    b.addEventListener('click', () => rig.flyTo(name));
    views.appendChild(b);
    return b;
  };
  mk('overview', 'Общий план', 'Общий план');
  mk('deck', 'Площадка', 'Площадка');
  const sep = document.createElement('span'); sep.className = 'sep'; views.appendChild(sep);
  for (let i = 0; i < PARK.PODIUMS; i++) mk(`podium-${i}`, String(i + 1), slotName(i), 'num');

  document.querySelectorAll('#modes button').forEach((b) => b.addEventListener('click', () => {
    if (b.dataset.mode === 'cinematic') {
      if (rig.cinematic) rig.stopCinematic(); else rig.startCinematic();
    } else if (b.dataset.mode === 'walk') {
      if (rig.view === 'walk') rig.flyTo('overview'); else rig.startWalk();
    }
    syncUI();
  }));

  const joy = $('joy');
  new Joystick(joy, (x, y) => rig.walk.move.set(x, y));

  rig.addEventListener('view', (e) => {
    syncUI();
    const { name, mode } = e.detail;
    const dur = rig.flight?.dur ?? 1.2;
    app.atmosphere.set(mode === 'podium' ? app.looks[Number(name.split('-')[1])].style : 'neutral', dur);
    if (mode === 'podium') {
      const p = app.looks[Number(name.split('-')[1])];
      const style = STYLES[p.style]?.label;
      hint(`${slotName(p.index)}${style ? ` · ${style}` : ''} · ${isTouch ? 'проведите пальцем, чтобы повернуть' : 'потяните, чтобы повернуть'}`, 4200);
    }
    else if (mode === 'walk') hint(isTouch ? 'Джойстик — идти · справа — осмотреться' : 'WASD — идти · мышь — осмотреться', 4200);
    else hint('');
  });
  rig.addEventListener('arrive', syncUI);
  rig.addEventListener('walkstart', () => { if (isTouch) joy.hidden = false; syncUI(); });
  rig.addEventListener('walkend', () => { joy.hidden = true; rig.walk.move.set(0, 0); syncUI(); });
  rig.addEventListener('cinematic', () => { syncUI(); setIdle(false); });
  rig.addEventListener('cinematicend', () => { syncUI(); setIdle(false); });

  new Input(renderer.domElement, {
    onInteract: () => {
      if (rig.cinematic) rig.stopCinematic();
      setIdle(false);
    },
    onDrag: (dx, dy, type) => {
      const h = container.clientHeight;
      if (rig.mode === 'walk') {
        const k = type === 'touch' ? 3.2 : 2.6;
        rig.look((dx / h) * k, (dy / h) * k);
      } else if (rig.mode === 'podium') {
        const p = app.looks[rig.podium];
        const turn = (dx / h) * 5.2;
        p.spin += turn;
        p.dragVel = turn / Math.max(app.lastDt || 1 / 60, 1 / 120);
        p.dragging = true;
        rig.orbitBy(0, -(dy / h) * 1.2);
      } else if (rig.mode === 'orbit') {
        rig.orbitBy(-(dx / h) * 3.4, -(dy / h) * 2.2);
      }
    },
    onPinch: (f) => rig.zoomBy(f),
    onWheel: (dy) => rig.zoomBy(Math.exp(dy * 0.0012)),
    onTap: (x, y) => {
      const i = pickPodium(x, y);
      if (i >= 0 && !(rig.mode === 'podium' && rig.podium === i)) rig.flyTo(`podium-${i}`);
    },
    onKey: (e, down) => {
      if (down) {
        if (rig.cinematic && e.code !== 'KeyC') rig.stopCinematic();
        if (/^Digit[1-5]$/.test(e.code)) rig.flyTo(`podium-${Number(e.code.slice(5)) - 1}`);
        else if (e.code === 'Digit0' || (e.code === 'Escape' && rig.mode !== 'orbit')) rig.flyTo('overview');
        else if (e.code === 'KeyC') { if (rig.cinematic) rig.stopCinematic(); else rig.startCinematic(); }
        rig.walk.keys.add(e.code);
      } else rig.walk.keys.delete(e.code);
    },
  });

  // let go of a turntable: keep its momentum
  window.addEventListener('pointerup', () => {
    for (const p of app.looks) if (p.dragging) { p.spinVel = THREE.MathUtils.clamp(p.dragVel || 0, -6, 6); p.dragging = false; p.dragVel = 0; }
  });

  // the UI fades away while the cinematic plays untouched
  let idleTimer = 0;
  function setIdle(on) {
    clearTimeout(idleTimer);
    $('ui').classList.toggle('is-idle', on);
    if (!on && rig.cinematic) idleTimer = setTimeout(() => setIdle(true), 3500);
  }
  window.addEventListener('pointermove', (e) => { if (e.pointerType === 'mouse' && $('ui').classList.contains('is-idle')) setIdle(false); });
  syncUI();
}

function syncUI() {
  const rig = app.rig;
  document.querySelectorAll('#views button').forEach((b) => b.classList.toggle('is-active', b.dataset.view === rig.view));
  document.querySelector('[data-mode="cinematic"]').classList.toggle('is-active', rig.cinematic || !!rig.pendingCinematic);
  document.querySelector('[data-mode="walk"]').classList.toggle('is-active', rig.view === 'walk');
}

let hintTimer = 0;
function hint(text, ms = 3000) {
  const el = $('hint');
  clearTimeout(hintTimer);
  if (!text) { el.classList.remove('is-on'); return; }
  el.textContent = text;
  el.classList.add('is-on');
  hintTimer = setTimeout(() => el.classList.remove('is-on'), ms);
}

// analytic pick: ray against the figures
const raycaster = new THREE.Raycaster();
function pickPodium(x, y) {
  const r = renderer.domElement.getBoundingClientRect();
  raycaster.setFromCamera(new THREE.Vector2(((x - r.left) / r.width) * 2 - 1, -((y - r.top) / r.height) * 2 + 1), camera);
  let best = -1, bestT = Infinity;
  app.looks.forEach((p, i) => {
    const t = rayCylinder(raycaster.ray, p.centre, 0.42, 0, LOOK.RUG_TOP + 1.9);
    if (t < bestT) { bestT = t; best = i; }
  });
  return best;
}
function rayCylinder(ray, c, rad, y0, y1) {
  const ox = ray.origin.x - c.x, oz = ray.origin.z - c.z, dx = ray.direction.x, dz = ray.direction.z;
  const a = dx * dx + dz * dz, b = 2 * (ox * dx + oz * dz), cc = ox * ox + oz * oz - rad * rad;
  const disc = b * b - 4 * a * cc;
  if (a > 1e-8 && disc >= 0) {
    const s = Math.sqrt(disc);
    for (const t of [(-b - s) / (2 * a), (-b + s) / (2 * a)]) {
      if (t <= 0) continue;
      const yy = ray.origin.y + ray.direction.y * t;
      if (yy >= y0 && yy <= y1) return t;
    }
  }
  if (Math.abs(ray.direction.y) > 1e-5) { // top cap, when looking down onto a figure
    const t = (y1 - ray.origin.y) / ray.direction.y;
    if (t > 0) { const px = ox + dx * t, pz = oz + dz * t; if (px * px + pz * pz <= rad * rad) return t; }
  }
  return Infinity;
}

// walking: keep out of the beds, the figures, the still-life furniture, the planter and the walls
// (the rugs are walkable)
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const setPolar = (p, r, a) => p.set(Math.sin(a) * r, 0, Math.cos(a) * r);
function collide(pos) {
  const pr = 0.3;
  let r = Math.hypot(pos.x, pos.z);
  if (r > 10.1) { pos.multiplyScalar(10.1 / r); r = 10.1; }
  if (r < 0.95 + pr) { const k = (0.95 + pr) / Math.max(r, 1e-4); pos.x *= k; pos.z *= k; }
  for (const p of app.looks) {
    const dx = pos.x - p.centre.x, dz = pos.z - p.centre.z, d = Math.hypot(dx, dz), min = 0.3 + pr;
    if (d < min && d > 1e-5) { pos.x = p.centre.x + (dx / d) * min; pos.z = p.centre.z + (dz / d) * min; }
    for (const o of p.obstacles) pushOutOfBox(pos, o, pr);
  }
  for (const b of app.park.beds) {
    r = Math.hypot(pos.x, pos.z);
    const a = Math.atan2(pos.x, pos.z);
    const rIn = PARK.BED_R0 - pr, rOut = PARK.BED_R1 + pr;
    const marginA = pr / Math.max(r, 1);
    const da0 = wrap(a - b.a0), da1 = wrap(b.a1 - a);
    if (r > rIn && r < rOut && da0 > -marginA && da1 > -marginA) {
      const opts = [
        [r - rIn, () => setPolar(pos, rIn, a)],
        [rOut - r, () => setPolar(pos, rOut, a)],
        [(da0 + marginA) * r, () => setPolar(pos, r, b.a0 - marginA)],
        [(da1 + marginA) * r, () => setPolar(pos, r, b.a1 + marginA)],
      ].sort((u, v) => u[0] - v[0]);
      opts[0][1]();
    }
  }
}

/** Push a point out of an oriented box (x, z, rot about Y, half sizes hw along local x, hd along local z) grown by pr. */
function pushOutOfBox(pos, o, pr) {
  const c = Math.cos(o.rot), s = Math.sin(o.rot);
  const dx = pos.x - o.x, dz = pos.z - o.z;
  // world -> local (inverse of rotation about Y)
  let lx = c * dx - s * dz, lz = s * dx + c * dz;
  const ex = o.hw + pr, ez = o.hd + pr;
  if (Math.abs(lx) >= ex || Math.abs(lz) >= ez) return;
  if (ex - Math.abs(lx) < ez - Math.abs(lz)) lx = Math.sign(lx || 1) * ex; else lz = Math.sign(lz || 1) * ez;
  pos.x = o.x + c * lx + s * lz;
  pos.z = o.z - s * lx + c * lz;
}

// ------------------------------------------------------------------ frame loop
const timer = new THREE.Timer();
timer.connect?.(document);

function start() {
  $('loader').classList.add('is-done');
  $('ui').hidden = false;
  const rig = app.rig;
  if (!params.get('cam') && !params.get('view') && !params.has('nointro')) {
    // short establishing move into the overview
    rig.s.theta -= 0.55; rig.s.radius += 0.3; rig.goal = { ...rig.s };
    rig.update(0);
    rig.flyTo('overview', { duration: 2.8 });
  }
  if (rig.mode === 'podium') app.atmosphere.set(app.looks[rig.podium].style, 0.01);
  if (params.get('fly')) rig.flyTo(params.get('fly'));
  if (params.has('fixeddt')) app.fixedDt = 1 / 60;
  // test hooks (frame-accurate capture of camera moves)
  app.pause = () => renderer.setAnimationLoop(null);
  app.step = (n = 1) => { for (let k = 0; k < n; k++) frame(performance.now()); };
  renderer.setAnimationLoop(frame);
}

function frame(time) {
  timer.update(time);
  const dt = app.fixedDt || Math.min(timer.getDelta(), 0.1);
  app.lastDt = dt;
  globalUniforms.uTime.value += dt;
  const rig = app.rig;

  // turntables: drag momentum, slow turn during the cinematic
  for (const p of app.looks) {
    if (!p.dragging) {
      const cine = rig.cinematic && rig.mode === 'podium' && rig.podium === p.index;
      if (cine) p.spinVel = THREE.MathUtils.lerp(p.spinVel, 0.16, 1 - Math.exp(-1.2 * dt));
      else { p.spinVel *= Math.exp(-2.6 * dt); if (Math.abs(p.spinVel) < 1e-3) p.spinVel = 0; }
      p.spin += p.spinVel * dt;
    }
    const rot = p.baseRotation + p.spin;
    if (p.turntable.rotation.y !== rot) { p.turntable.rotation.y = rot; app.shadowDirty = true; }
  }

  app.atmosphere.update(dt);
  if (rig.mode !== 'static') rig.update(dt, { collide });
  else if (Math.abs(camera.fov - rig.fov) > 1e-3) { camera.fov = rig.fov; camera.updateProjectionMatrix(); }
  camera.updateMatrixWorld();
  post.focusTarget.copy(rig.focus);
  foliageUniforms.uSunView.value.copy(app.sun.position).sub(app.sun.target.position).normalize().transformDirection(camera.matrixWorldInverse);

  // shadows are static unless a turntable turns; on "normal" they refresh at half rate
  if (app.shadowDirty && (!app.preset.adaptive || app.frame % 2 === 0)) {
    renderer.shadowMap.needsUpdate = true;
    app.shadowDirty = false;
  }
  post.render(dt);
  adaptResolution(dt);
  if (++app.frame === 4) document.title = 'ready';
}

/** "normal" preset: trade pixel ratio for a steady frame rate. */
function adaptResolution(dt) {
  const P = app.preset;
  if (!P.adaptive || app.fixedDt) return;
  const f = app.perf;
  f.acc += dt; f.n++; f.t += dt;
  if (f.t < 1.5) return;
  const avg = f.acc / f.n;
  f.acc = 0; f.n = 0; f.t = 0;
  const max = Math.min(window.devicePixelRatio, P.maxDpr);
  let next = app.dpr;
  if (avg > 1 / 50) next = Math.max(P.minDpr, app.dpr - 0.25);
  else if (avg < 1 / 58 && app.dpr < max) next = Math.min(max, app.dpr + 0.125);
  if (next !== app.dpr) {
    app.dpr = next;
    renderer.setPixelRatio(next);
    onResize();
  }
}

function onResize() {
  const w = container.clientWidth, h = container.clientHeight;
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  renderer.setSize(w, h);
  post.setSize(w, h);
}
window.addEventListener('resize', onResize);

document.querySelectorAll('.quality button').forEach((b) => b.addEventListener('click', () => {
  localStorage.setItem('quality', b.dataset.q);
  applyQuality(b.dataset.q);
}));

init().catch((e) => { console.error(e); $('loader-pct').textContent = 'Ошибка загрузки'; });
