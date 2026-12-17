import '@fontsource/cormorant-garamond/cyrillic-500.css';
import '@fontsource/cormorant-garamond/cyrillic-600.css';
import '@fontsource/cormorant-garamond/latin-500.css';
import '@fontsource/cormorant-garamond/latin-600.css';
import '@fontsource-variable/manrope/index.css';
import './styles.css';

import * as THREE from 'three';
import { createRenderer, PostFX, PRESETS, isMobile } from './core/renderer.js';
import { Progress, setMaxAnisotropy } from './core/assets.js';
import { loadConfig, loadAssignment, saveAssignment, clearAssignment } from './core/config.js';
import { Collection, plural } from './core/collection.js';
import { CameraRig } from './core/rig.js';
import { Input, Joystick } from './core/input.js';
import { createMaterials, globalUniforms } from './scene/materials.js';
import { buildAtrium } from './scene/atrium.js';
import { setupLighting, loadSky, bakeEnvironment, UPPER_LAYER } from './scene/lighting.js';
import { createFoliageMaterials, foliageUniforms } from './scene/foliage.js';
import { buildPark } from './scene/park.js';
import { buildPlaces, PLACE, spotUniforms, setPlaceLook, withPlaceAccent } from './scene/places.js';
import { Atmosphere, STYLES } from './scene/styles.js';
import { ScanManager } from './scene/splats.js';
import { HALL, PLANTER, SHOE_WALL, groundAt, deckOutline, pointInPolygon, closestOnPolygon } from './scene/layout.js';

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
camera.layers.enable(UPPER_LAYER); // the ceiling ring, drum and dome frame (kept out of the sun's sharp shadow map)
const post = new PostFX(renderer, scene, camera);

const app = {
  sun: null, places: [], assignment: [], rig: null, config: null, fixedDt: 0, shadowDirty: true, frame: 0,
  dpr: 1, perf: { acc: 0, n: 0, t: 0 },
};
window.__app = app;

const qualityKey = params.get('q') || localStorage.getItem('quality') || (isMobile ? 'normal' : 'ultra');
applyQuality(qualityKey);
if (params.has('noao')) post.ao.enabled = false; // debug: compare without ambient occlusion

function applyQuality(key) {
  const preset = PRESETS[key] || PRESETS.normal;
  app.preset = preset;
  app.dpr = Math.min(window.devicePixelRatio, preset.maxDpr);
  renderer.setPixelRatio(app.dpr);
  post.setQuality(preset);
  if (app.sun) {
    app.sun.shadow.mapSize.set(preset.shadow, preset.shadow);
    app.sun.shadow.radius = preset.shadowSpacing;
    app.sun.shadow.map?.dispose();
    app.sun.shadow.map = null;
    app.shadowDirty = true;
  }
  onResize();
  document.querySelectorAll('.quality button').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.q === key)));
}

async function init() {
  const configP = loadConfig();
  const doneBuild = progress.step('build', 2);
  const M = createMaterials();
  loadSky(scene);
  const { sun, hemi } = setupLighting(scene);
  app.sun = sun;
  sun.shadow.mapSize.set(app.preset.shadow, app.preset.shadow);
  sun.shadow.radius = app.preset.shadowSpacing;
  scene.add(buildAtrium(M).root);
  const F = createFoliageMaterials();
  const config = await configP;
  app.config = config;
  app.season = config.season; // only the current (summer) variant exists for now
  const [park, built] = await Promise.all([buildPark(M, F), buildPlaces(M, config.places)]);
  scene.add(park.root, built.root);
  app.park = park;
  app.places = built.places;
  // the accent pools also fall on the floor around each rug
  withPlaceAccent(M.floor);
  withPlaceAccent(M.oakDeck);
  checkLayout();
  app.scans = new ScanManager(scene, renderer);
  app.assignment = loadAssignment(config);
  applyAssignment({ scans: false });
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
  applyAssignment(); // now with the scans (Spark loads only if a placed look has one)
}

// ------------------------------------------------------------------ looks on places
const lookById = (id) => app.config.looks.find((l) => l.id === id) || null;

function applyAssignment({ scans = true } = {}) {
  app.places.forEach((p, i) => {
    const look = lookById(app.assignment[i]);
    setPlaceLook(p, look);
    if (scans) app.scans.show(p, look).catch((e) => console.error(e));
  });
  if (scans) app.scans.prune(new Set(app.assignment.filter(Boolean)));
  app.shadowDirty = true;
  document.querySelectorAll('#views button.num').forEach((b) => { b.title = placeLabel(Number(b.dataset.view.split('-')[1])); });
  app.collection?.render();
}

/** Put a look on a place; if it stood on another place, the two swap. */
function assign(placeIndex, lookId) {
  const a = app.assignment;
  const from = a.indexOf(lookId);
  if (from !== placeIndex) {
    const prev = a[placeIndex];
    a[placeIndex] = lookId;
    if (from >= 0) a[from] = prev;
    saveAssignment(a);
    applyAssignment();
  }
  app.collection.close();
  const rig = app.rig;
  if (rig.mode === 'podium' && rig.podium === placeIndex) {
    app.atmosphere.set(app.places[placeIndex].styleKey, 1.0);
    placeHint(placeIndex);
  } else rig.flyTo(`podium-${placeIndex}`);
}

function placeLabel(i) {
  const look = lookById(app.assignment[i]);
  return look ? look.name : 'Свободное место';
}

function placeHint(i) {
  const look = lookById(app.assignment[i]);
  if (!look) { hint(`Место ${i + 1} свободно · «Коллекция» — поставить образ`, 4200); return; }
  const style = STYLES[look.styleKey]?.label;
  hint(`${look.name}${style ? ` · ${style}` : ''} · ${isTouch ? 'проведите пальцем, чтобы повернуть' : 'потяните, чтобы повернуть'}`, 4200);
}

/** Places come from config.json: say so in the console if one lands somewhere awkward. */
function checkLayout() {
  app.places.forEach((p, i) => {
    const n = i + 1, { x, z } = p.centre, r = Math.hypot(x, z);
    if (r > HALL.WALK_R - 0.6) console.warn(`место ${n}: слишком близко к стене`);
    if (r < PLANTER.R + 1.2) console.warn(`место ${n}: вплотную к кадке с деревом`);
    if (closestOnPolygon(x, z, deckOutline()).dist < 0.8) console.warn(`место ${n}: ковёр ляжет на край деревянной площадки`);
    for (const b of app.park.beds) {
      if (pointInPolygon(x, z, b.outline) || closestOnPolygon(x, z, b.outline).dist < 0.9) console.warn(`место ${n}: задевает клумбу`);
    }
    const a = Math.atan2(x, z), da = Math.abs(Math.atan2(Math.sin(a - SHOE_WALL.angle), Math.cos(a - SHOE_WALL.angle)));
    if (r > SHOE_WALL.rMin && da < SHOE_WALL.halfSpan) console.warn(`место ${n}: в секторе, оставленном под стену с обувью`);
    app.places.slice(0, i).forEach((q, j) => { if (q.centre.distanceTo(p.centre) < 2.2) console.warn(`места ${j + 1} и ${n} стоят тесно`); });
  });
}

// ------------------------------------------------------------------ camera rig & UI
function setupRig() {
  const rig = new CameraRig(camera, {
    placePosition: (i) => app.places[i].centre.clone(),
    placeFacing: (i) => app.places[i].facing,
    groundAt,
    baseFov,
    hallRadius: HALL.WALK_R,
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

function buildUI() {
  const rig = app.rig;
  const cfg = app.config;
  $('brand-title').textContent = cfg.title;
  $('brand-sub').textContent = cfg.subtitle;
  $('brand-count').textContent = plural(cfg.looks.length, 'образ', 'образа', 'образов');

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
  for (let i = 0; i < app.places.length; i++) mk(`podium-${i}`, String(i + 1), placeLabel(i), 'num');
  // on a narrow phone the row may not fit: only then scroll it and fade its right edge
  const fitViews = () => views.classList.toggle('is-overflow', views.scrollWidth > views.clientWidth + 1);
  new ResizeObserver(fitViews).observe(views);
  document.fonts?.ready.then(fitViews);

  app.collection = new Collection({
    looks: cfg.looks,
    placeCount: app.places.length,
    getAssignment: () => app.assignment,
    onAssign: assign,
    onReset: () => { clearAssignment(); app.assignment = [...cfg.defaultAssignment]; applyAssignment(); },
  });

  document.querySelectorAll('#modes button').forEach((b) => b.addEventListener('click', () => {
    if (b.dataset.mode === 'collection') {
      if (rig.cinematic) rig.stopCinematic();
      app.collection.toggle(rig.mode === 'podium' || rig.view.startsWith('podium') ? rig.podium : undefined);
    } else if (b.dataset.mode === 'cinematic') {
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
    app.atmosphere.set(mode === 'podium' ? app.places[Number(name.split('-')[1])].styleKey : 'neutral', dur);
    if (mode === 'podium') placeHint(Number(name.split('-')[1]));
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
        const p = app.places[rig.podium];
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
        const digit = /^Digit([1-9])$/.exec(e.code);
        if (e.code === 'Escape' && app.collection.isOpen) app.collection.close();
        else if (digit && Number(digit[1]) <= app.places.length) rig.flyTo(`podium-${Number(digit[1]) - 1}`);
        else if (e.code === 'Digit0' || (e.code === 'Escape' && rig.mode !== 'orbit')) rig.flyTo('overview');
        else if (e.code === 'KeyC') { if (rig.cinematic) rig.stopCinematic(); else rig.startCinematic(); }
        rig.walk.keys.add(e.code);
      } else rig.walk.keys.delete(e.code);
    },
  });

  // let go of a turntable: keep its momentum
  window.addEventListener('pointerup', () => {
    for (const p of app.places) if (p.dragging) { p.spinVel = THREE.MathUtils.clamp(p.dragVel || 0, -6, 6); p.dragging = false; p.dragVel = 0; }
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
  document.querySelector('[data-mode="collection"]').classList.toggle('is-active', !!app.collection?.isOpen);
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
  app.places.forEach((p, i) => {
    if (!p.lookId) return;
    const t = rayCylinder(raycaster.ray, p.centre, 0.42, p.centre.y, p.centre.y + PLACE.RUG_T + 1.9);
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

// walking: keep out of the beds, the figures, the planter, urns, bowls and the walls (rugs are walkable)
function collide(pos) {
  const pr = 0.3;
  const pushCircle = (cx, cz, rad) => {
    const dx = pos.x - cx, dz = pos.z - cz, d = Math.hypot(dx, dz), min = rad + pr;
    if (d < min && d > 1e-5) { pos.x = cx + (dx / d) * min; pos.z = cz + (dz / d) * min; }
  };
  const r = Math.hypot(pos.x, pos.z);
  if (r > HALL.WALK_R) { pos.x *= HALL.WALK_R / r; pos.z *= HALL.WALK_R / r; }
  pushCircle(0, 0, PLANTER.R);
  for (const p of app.places) if (p.lookId) pushCircle(p.centre.x, p.centre.z, 0.3);
  for (const o of app.park.obstacles) pushCircle(o.x, o.z, o.r);
  for (const b of app.park.beds) {
    const c = closestOnPolygon(pos.x, pos.z, b.outline);
    const inside = pointInPolygon(pos.x, pos.z, b.outline);
    if (!inside && c.dist >= pr) continue;
    let nx = pos.x - c.x, nz = pos.z - c.z;
    const l = Math.hypot(nx, nz) || 1;
    nx /= l; nz /= l;
    if (inside) { nx = -nx; nz = -nz; }
    pos.x = c.x + nx * pr; pos.z = c.z + nz * pr;
  }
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
  if (rig.mode === 'podium') app.atmosphere.set(app.places[rig.podium].styleKey, 0.01);
  if (params.get('fly')) rig.flyTo(params.get('fly'));
  if (params.has('fixeddt')) app.fixedDt = 1 / 60;
  // test hooks (frame-accurate capture of camera moves)
  app.pause = () => renderer.setAnimationLoop(null);
  app.step = (n = 1) => { for (let k = 0; k < n; k++) frame(performance.now()); };
  renderer.setAnimationLoop(frame);
}

const NEAR_FADE = {
  walk: new THREE.Vector2(0.5, 1.3),
  podium: new THREE.Vector2(0.9, 1.8),
  orbit: new THREE.Vector2(2.0, 3.2),
  flight: new THREE.Vector2(1.8, 3.2),
};

function frame(time) {
  timer.update(time);
  const dt = app.fixedDt || Math.min(timer.getDelta(), 0.1);
  app.lastDt = dt;
  globalUniforms.uTime.value += dt;
  const rig = app.rig;

  // turntables: drag momentum, slow turn during the cinematic
  for (const p of app.places) {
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
  // leaves near the lens dissolve, a wider band around the hall and in flights, a narrow one on foot
  const fade = NEAR_FADE[rig.mode] ?? NEAR_FADE.orbit;
  foliageUniforms.uNearFade.value.lerp(fade, app.fixedDt ? 1 : 1 - Math.exp(-3 * dt));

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
