import '@fontsource/cormorant-garamond/cyrillic-500.css';
import '@fontsource/cormorant-garamond/cyrillic-600.css';
import '@fontsource/cormorant-garamond/latin-500.css';
import '@fontsource/cormorant-garamond/latin-600.css';
import '@fontsource-variable/manrope/index.css';
import './styles.css';

import * as THREE from 'three';
import { createRenderer, PostFX, isMobile } from './core/renderer.js';
import { QualityManager, QUALITY } from './core/quality.js';
import { savedMode, saveMode, watchContext } from './core/contextLost.js';
import { Progress, setMaxAnisotropy } from './core/assets.js';
import { loadConfig, loadAssignment, saveAssignment, clearAssignment, SEASONS } from './core/config.js';
import { Collection, plural } from './core/collection.js';
import { CameraRig } from './core/rig.js';
import { Input, FloatingStick } from './core/input.js';
import { compileScene, drawEverything, lookAround, gpuDone } from './core/warmup.js';
import { createMaterials, globalUniforms } from './scene/materials.js';
import { ATRIUM, buildAtrium } from './scene/atrium.js';
import { setupLighting, loadSky, EnvironmentBake, UPPER_LAYER } from './scene/lighting.js';
import { Sky } from './scene/sky.js';
import { StaticLight } from './scene/staticLight.js';
import { buildShafts } from './scene/shafts.js';
import { createFoliageMaterials, foliageUniforms } from './scene/foliage.js';
import { buildPark } from './scene/park.js';
import { buildPlaces, PLACE, spotUniforms, setPlaceLook, withPlaceAccent } from './scene/places.js';
import { Atmosphere, STYLES } from './scene/styles.js';
import { ScanManager } from './scene/splats.js';
import { ShoeWall, seasonOf } from './scene/shoes.js';
import { WALL, keepOffShoeWall } from './scene/shoeWall.js';
import { Cabinet } from './scene/cabinet.js';
import { PerfHud, onTripleTap } from './core/hud.js';
import { seatInReach, seatPose } from './scene/seats.js';
import { HALL, PLANTER, SHOE_WALL, groundAt, deckOutline, pointInPolygon, closestOnPolygon } from './scene/layout.js';

const params = new URLSearchParams(location.search);
const $ = (id) => document.getElementById(id);
const container = $('app');
const isTouch = isMobile || matchMedia('(pointer: coarse)').matches;

let loadFailed = false; // once the hall cannot load, the message stays (no percentage over it)
const progress = new Progress((v) => {
  if (loadFailed) return;
  const p = Math.round(v * 100);
  $('loader-bar').style.width = `${p}%`;
  $('loader-pct').textContent = `${p}%`;
}, { build: 1, compile: 4, light: 1.5, warm: 2 }, 50);

const renderer = createRenderer(container);
setMaxAnisotropy(renderer.capabilities.getMaxAnisotropy());
const scene = new THREE.Scene();
// A tall (portrait) screen needs a wider vertical lens. A wide one (a phone on its side) keeps the
// desktop's ~70° across instead of 40° up-and-down, which would stretch the deck at the edges.
const fovFor = (w, h) => {
  if (w < h) return 52;
  const v = THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(35)) * h / w));
  return Math.round(THREE.MathUtils.clamp(v, 34, 40));
};
const baseFov = fovFor(container.clientWidth, container.clientHeight);
const camera = new THREE.PerspectiveCamera(baseFov, container.clientWidth / container.clientHeight, 0.1, 120);
camera.layers.enable(UPPER_LAYER); // the ceiling ring, drum and dome frame (kept out of the sun's sharp shadow map)
const post = new PostFX(renderer, scene, camera);

const app = {
  scene, camera, sun: null, places: [], assignment: [], rig: null, config: null, fixedDt: 0, shadowDirty: true, shadowAll: true, frame: 0,
};
/** Something that casts a shadow changed: redraw the shadow map, and all of the ground's baked sun after it. */
const relight = () => { app.shadowDirty = true; app.shadowAll = true; };
window.__app = app;

// quality: automatic by default; «Обычное» / «Ultra» are a manual priority over it (remembered)
const quality = new QualityManager({ renderer, post, resize: () => onResize() });
app.quality = quality;
quality.onChange((key) => {
  document.querySelectorAll('.quality button').forEach((b) => {
    const lite = key === 'lite' && b.dataset.q === 'normal'; // «Лёгкий» stands in for «Обычное»; a tap on it brings that back
    b.setAttribute('aria-checked', String(lite || b.dataset.q === key));
    b.textContent = QUALITY[lite ? key : b.dataset.q].label;
  });
  relight();
});
const savedQuality = savedMode();
quality.setManual(params.get('q') || (QUALITY[savedQuality] ? savedQuality : 'auto'));
watchContext(renderer.domElement, {
  isLite: () => quality.key === 'lite',
  onLost: () => { app.lost = true; renderer.setAnimationLoop(null); $('ui').hidden = true; },
});
if (params.has('noao')) post.noAO = true; // debug: compare without ambient occlusion

// on-screen counter for checking on the phone: triple tap on the title, the H key or ?hud
const hud = new PerfHud({
  renderer, scene, roots: [post],
  state: () => {
    const buf = renderer.getDrawingBufferSize(new THREE.Vector2());
    const c = post.ao.configuration;
    const auto = quality.key === 'auto' ? `, шаг ${quality.step}` : '';
    const sc = app.scans?.stats;
    return {
      quality: `${QUALITY[quality.key].label}${auto}`,
      ao: post.ao.enabled ? `${c.aoSamples}${c.halfRes ? ', ½' : ''}` : 'выкл.',
      dpr: renderer.getPixelRatio(),
      buffer: `${buf.x}×${buf.y}`,
      shoes: app.shoes && app.shoes.stats.light + app.shoes.stats.full ? `, обувь ${app.shoes.stats.light} + ${app.shoes.stats.full}` : '',
      scans: !sc?.loaded ? (sc?.failed ? `нет, ошибок ${sc.failed}` : 'нет') : `${sc.loaded}, ${Math.round(sc.splats / 1000)} тыс.${sc.failed ? `, ошибок ${sc.failed}` : ''}`,
      mode: app.rig ? `${app.rig.mode}${app.rig.cinematic ? ' · cinematic' : ''}` : '—',
    };
  },
  cinematic: {
    start: () => { if (app.rig && !app.rig.cinematic && !app.rig.pendingCinematic) app.rig.startCinematic(); },
    stop: () => app.rig?.stopCinematic(),
    isOn: () => !!(app.rig?.cinematic || app.rig?.pendingCinematic),
    save: () => app.rig?.snapshot(),
    restore: (at) => app.rig?.returnTo(at),
  },
});
app.hud = hud;
quality.onSwitch = (manual) => hud.noteSwitch(manual);
if (params.has('hud')) hud.toggle(true); else hud.restore();
onTripleTap($('brand-title'), () => hud.toggle());

async function init() {
  const configP = loadConfig();
  const M = createMaterials();
  const { sun, hemi, upper } = setupLighting(scene);
  app.sun = sun;
  app.M = M;
  const atrium = buildAtrium(M);
  app.shoes = new ShoeWall({ M, bay: atrium.shoeBay });
  scene.add(atrium.root, app.shoes.root);
  const F = createFoliageMaterials();
  const config = await configP;
  app.config = config;
  // ?season=winter: to look at another season without touching config.json
  app.season = SEASONS.includes(params.get('season')) ? params.get('season') : config.season;
  const winter = app.season === 'winter';
  const sky = new Sky(loadSky(scene, winter ? 'sky-winter.jpg' : 'sky.jpg'));
  // what only winter needs is fetched only in winter; spring and autumn look like summer for now
  const winterModule = winter ? import('./scene/winter.js') : null;
  const [park, built] = await Promise.all([buildPark(M, F), buildPlaces(M, config.places)]);
  scene.add(park.root, built.root);
  if (winterModule) {
    app.winter = (await winterModule).buildWinter({ M, park, dome: atrium.dome, sun, upper, hemi });
    scene.add(app.winter.root);
    park.obstacles.push(...app.winter.obstacles);
  }
  app.cabinet = new Cabinet({ front: atrium.cabinet, M, spec: config.wardrobe, prepare: readyToDraw });
  app.park = park;
  app.places = built.places;
  // the accent pools also fall on the floor around each rug
  withPlaceAccent(M.floor);
  withPlaceAccent(M.oakDeck);
  checkLayout();
  app.scans = new ScanManager(scene, renderer, config.scans);
  app.scans.onChange = relight;
  app.shoes.scans = app.scans; // Spark and the scans' common tone
  // the season of the shoes is today's, whatever the hall's own `season` says (?shoes=summer: to check another)
  app.shoes.setCollection(config.shoes, SEASONS.includes(params.get('shoes')) ? params.get('shoes') : seasonOf());
  app.assignment = loadAssignment(config);
  applyAssignment({ scans: false });
  app.atmosphere = new Atmosphere({ scene, sun, hemi, post, winter });
  // the light of a hall that never moves, baked once (see staticLight.js)
  const light = new StaticLight({ renderer, scene, sun, upper });
  app.light = light;
  hud.roots.push(light); // its masks count as buffers too
  light.attach({ ground: [[M.floor], [M.oakDeck, M.deckGap, built.materials.rugMat]], shade: [[M.deckReveal, 0.45]] });
  quality.attach({ sun, light, large: [
    { at: M.floor, slot: 'map', file: 'travertine4k_diff.webp', srgb: true, phone: true },
    { at: M.floor, slot: 'normalMap', file: 'travertine4k_nor.webp' },
    { at: M.oakDeck, slot: 'map', file: 'oak4k_diff.webp', srgb: true },
    { at: M.oakDeck, slot: 'normalMap', file: 'oak4k_nor.webp' },
    ...[F.leaves, F.boxwood].flatMap((at) => [
      { at, slot: 'map', file: 'foliage2k_diff.webp', srgb: true, phone: true },
      { at, slot: 'normalMap', file: 'foliage2k_nor.webp' },
    ]),
    { at: sky.map, slot: 'value', file: winter ? 'sky-winter4k.jpg' : 'sky4k.jpg', srgb: true, phone: true, mips: false, aniso: false },
  ] });
  progress.set('build', 1);
  while (!progress.filesDone()) await new Promise((r) => setTimeout(r, 50));
  setupRig();

  // From here on everything is drawn into the picture chain's own buffer: a shader compiled for the
  // canvas would be a different one, and the whole set would be built twice more on the way.
  const target = post.composer.inputBuffer;
  const env = new EnvironmentBake(renderer, scene, { position: new THREE.Vector3(0, 2.4, 0) });
  env.skyOnly();
  await compileScene(renderer, scene, camera, target, (v) => progress.set('compile', v * 0.6));
  renderer.shadowMap.needsUpdate = true; // the first draw below also draws both shadow maps, which the bakes need
  await drawEverything(renderer, scene, camera, target, (v) => progress.set('compile', 0.6 + v * 0.4));

  // the shadow maps were drawn while most of the hall was hidden: once more, whole
  renderer.shadowMap.needsUpdate = true;
  upper.shadow.needsUpdate = true;
  renderer.setRenderTarget(target);
  renderer.render(scene, camera);
  renderer.setRenderTarget(null);
  light.bakeAll();
  light.buildVolume((o) => /^(place|figure|shoes)/.test(o.parent?.name || ''));
  await gpuDone(renderer);
  progress.set('light', 0.4);
  for (let b = 0; b < 2; b++) { env.bounce(); await gpuDone(renderer); progress.set('light', 0.4 + 0.3 * (b + 1)); }
  env.dispose();
  sky.show(scene);
  // faint sunbeams from the dome (after the bake: reflections should not hold them)
  app.shafts = buildShafts({ sunDir: sun.position.clone().sub(sun.target.position), opening: { radius: ATRIUM.R_DRUM, y: ATRIUM.WALL_H + ATRIUM.DRUM_H } });
  if (!params.has('noshafts')) scene.add(app.shafts);
  app.atmosphere.attachShafts(app.shafts);

  // look all the way round once, and run every pass once, while the loading screen still covers it
  post.warm();
  await gpuDone(renderer);
  await lookAround(renderer, camera, () => post.render(0), (v) => progress.set('warm', v));
  post.motionBlur.reset();

  if (params.get('spot')) spotUniforms.uSpotCol.value.forEach((c) => c.multiplyScalar(Number(params.get('spot'))));
  start();
  applyAssignment(); // now with the scans (Spark loads only if a placed look has one)
}

/** Something made after the start: its shaders and pictures are readied a little at a time, before it is first seen. */
async function readyToDraw({ root, maps = [] }) {
  const prev = renderer.getRenderTarget();
  renderer.setRenderTarget(post.composer.inputBuffer); // as compileScene does
  const built = renderer.compileAsync(root, camera, scene);
  renderer.setRenderTarget(prev);
  await built;
  for (const t of maps) { renderer.initTexture(t); await new Promise((r) => setTimeout(r, 60)); }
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
  relight();
  document.querySelectorAll('#views button.num').forEach((b) => labelPlace(b, Number(b.dataset.view.split('-')[1])));
  app.collection?.render();
  updateCount();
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
  } else approach(placeIndex);
}

function placeLabel(i) {
  const look = lookById(app.assignment[i]);
  return look ? look.name : 'Свободное место';
}

/** A dock number shows only «5»: screen readers get «Место 5: Образ 5» (the title is not reliably read). */
function labelPlace(b, i) {
  const look = lookById(app.assignment[i]);
  b.title = placeLabel(i);
  b.setAttribute('aria-label', `Место ${i + 1}: ${look ? look.name : 'свободно'}`);
}

const TURN_HINT = isTouch ? 'проведите пальцем, чтобы повернуть' : 'потяните, чтобы повернуть';
function placeHint(i) {
  const look = lookById(app.assignment[i]);
  if (!look) { hint(`Место ${i + 1} свободно · «Коллекция» — поставить образ`, 4200); return; }
  const style = STYLES[look.styleKey]?.label;
  hint(`${look.name}${style ? ` · ${style}` : ''} · ${TURN_HINT}`, 4200);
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
    if (r > SHOE_WALL.rMin && da < SHOE_WALL.halfSpan) console.warn(`место ${n}: перед стеной с обувью, загородит её`);
    app.places.slice(0, i).forEach((q, j) => { if (q.centre.distanceTo(p.centre) < 2.2) console.warn(`места ${j + 1} и ${n} стоят тесно`); });
  });
}

// ------------------------------------------------------------------ camera rig & UI
function setupRig() {
  const rig = new CameraRig(camera, {
    placePosition: (i) => app.places[i].centre.clone(),
    placeFacing: (i) => app.places[i].facing,
    shoeView,
    shoeFront,
    groundAt,
    baseFov,
    hallRadius: HALL.WALK_R,
  });
  app.rig = rig;
  // iPhone «Уменьшение движения»: camera moves become cuts behind the veil (followed live if it changes)
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const followMotion = () => {
    const calm = rig.reduceMotion = app.shoes.calm = app.cabinet.calm = reduceMotion.matches || params.has('reducemotion');
    if (app.winter) app.winter.snowfall.visible = !calm;
  };
  reduceMotion.addEventListener?.('change', followMotion);
  followMotion();
  rig.addEventListener('cut', () => {
    const veil = $('veil');
    veil.classList.add('is-cut'); // opaque at once, then fades off the new view
    requestAnimationFrame(() => requestAnimationFrame(() => veil.classList.remove('is-cut')));
  });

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

/** «8 в зале, 10 в коллекции»: what stands in the hall now, and everything there is. */
function updateCount() {
  const placed = app.assignment.filter(Boolean).length, total = app.config.looks.length;
  $('brand-count').textContent = placed === total ? plural(total, 'образ', 'образа', 'образов') : `${placed} в зале, ${total} в коллекции`;
}

function buildUI() {
  const rig = app.rig;
  const cfg = app.config;
  $('brand-title').textContent = cfg.title;
  renderer.domElement.setAttribute('role', 'img');
  renderer.domElement.setAttribute('aria-label', `${cfg.title}: 3D-зал с образами`);
  updateCount();

  const views = $('views');
  const mk = (name, label, title, cls = '', onClick = () => rig.flyTo(name)) => {
    const b = document.createElement('button');
    b.textContent = label;
    b.dataset.view = name;
    b.title = title;
    if (cls) b.className = cls;
    b.addEventListener('click', onClick);
    views.appendChild(b);
    return b;
  };
  mk('overview', 'Общий план', 'Общий план');
  mk('deck', 'Площадка', 'Площадка');
  const sep = document.createElement('span'); sep.className = 'sep'; views.appendChild(sep);
  // a number takes the visitor (on foot) to a step in front of that look; «Осмотреть» is then one tap away
  for (let i = 0; i < app.places.length; i++) labelPlace(mk(`podium-${i}`, String(i + 1), placeLabel(i), 'num', () => approach(i)), i);
  // on a narrow phone the row may not fit: first tighten it a step or two (every place stays in view
  // at 375-390 px with 8 places); only past that scroll it, fading the edge that has more behind it
  const over = () => views.scrollWidth > views.clientWidth + 1;
  const fades = () => {
    const more = over();
    views.classList.toggle('fade-l', more && views.scrollLeft > 2);
    views.classList.toggle('fade-r', more && views.scrollLeft < views.scrollWidth - views.clientWidth - 2);
  };
  const fitViews = () => {
    views.classList.remove('is-tight', 'is-tighter');
    for (const step of ['is-tight', 'is-tighter']) { if (!over()) break; views.classList.add(step); }
    fades();
  };
  new ResizeObserver(fitViews).observe($('dock'));
  views.addEventListener('scroll', fades, { passive: true });
  document.fonts?.ready.then(fitViews);

  app.collection = new Collection({
    looks: cfg.looks,
    placeCount: app.places.length,
    getAssignment: () => app.assignment,
    onAssign: assign,
    onReset: () => { clearAssignment(); app.assignment = [...cfg.defaultAssignment]; applyAssignment(); },
    onToggle: () => syncUI(), // closed by ×, Escape or a tile: the dock's «Коллекция» lets go too
  });

  document.querySelectorAll('#modes button').forEach((b) => b.addEventListener('click', () => {
    if (b.dataset.mode === 'collection') {
      if (rig.cinematic || rig.pendingCinematic) rig.stopCinematic();
      app.collection.toggle(rig.mode === 'podium' || rig.view.startsWith('podium') ? rig.podium : undefined);
    } else if (b.dataset.mode === 'cinematic') {
      if (rig.cinematic || rig.pendingCinematic) rig.stopCinematic(); else rig.startCinematic();
    } else if (b.dataset.mode === 'walk') {
      if (rig.view !== 'walk') rig.startWalk();
      else if (rig.walk.seat) hint('Чтобы идти дальше, нажмите «Встать»', 3200);
      else hint(isTouch ? 'Слева — идти · справа — смотреть' : 'WASD — идти · мышь — смотреть', 3200);
    }
    syncUI();
  }));

  const joyzone = $('joyzone');
  const stick = new FloatingStick(joyzone, $('joy'), (x, y) => rig.walk.move.set(x, y), (x, y) => onTap(x, y));
  buildSeasons();
  $('action').addEventListener('click', doAction);

  rig.addEventListener('view', (e) => {
    syncUI();
    const { name, mode } = e.detail;
    const dur = rig.flight?.dur ?? 1.2;
    // «Осмотреть» gets the best picture, once the camera is there; on the way back the lighter one is
    // set before it moves off (quality.js never changes the resolution under a moving camera)
    const close = mode === 'podium' || mode === 'shoe';
    quality.setContext(mode === 'podium' ? 'inspect' : mode === 'shoe' ? 'shoe' : 'walk', close ? dur : 0);
    // the wall is right behind a pair of shoes: the blur begins sooner there than behind a figure in the hall
    if (close) post.dof.setRange(...(mode === 'shoe' ? [0.2, 1.1] : [0.7, 2.5]));
    app.shoes.select(mode === 'shoe' ? Number(name.split('-')[1]) : null);
    app.atmosphere.set(mode === 'podium' ? app.places[Number(name.split('-')[1])].styleKey : 'neutral', dur);
    if (mode === 'podium') placeHint(Number(name.split('-')[1]));
    else if (mode === 'shoe') { const p = app.shoes.slots[Number(name.split('-')[1])].pair; if (p) hint(`${p.name} · ${TURN_HINT}`, 4200); }
    else if (mode === 'walk' && !app.walkHinted) { app.walkHinted = true; hint(isTouch ? 'Слева — идти · справа — смотреть' : 'WASD — идти · мышь — смотреть', 4200); }
    else hint('');
  });
  rig.addEventListener('arrive', syncUI);
  rig.addEventListener('walkstart', () => { joyzone.hidden = !isTouch; syncUI(); });
  rig.addEventListener('walkend', () => { joyzone.hidden = true; stick.release(); syncUI(); });
  rig.addEventListener('seat', (e) => {
    joyzone.hidden = !isTouch || !!e.detail || rig.mode !== 'walk';
    stick.release();
    if (e.detail === 'in') { hint(''); app.focusIndex = null; }
    setQuiet(false);
  });
  rig.addEventListener('cinematic', () => { syncUI(); setIdle(false); });
  rig.addEventListener('cinematicend', () => { syncUI(); setIdle(false); });

  new Input(renderer.domElement, {
    onInteract: () => {
      if (rig.cinematic || rig.pendingCinematic) rig.stopCinematic();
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
        rig.panInspect((dy / h) * 1.6); // up and down the figure: from the shoes to the collar
      } else if (rig.mode === 'shoe') { // across: the pair turns under the finger; up and down: the view tilts over it
        app.shoes.turn((dx / h) * 5.2, app.lastDt || 1 / 60);
        rig.orbitBy(0, -(dy / h) * 1.8);
      } else if (rig.mode === 'orbit') {
        rig.orbitBy(-(dx / h) * 3.4, -(dy / h) * 2.2);
      }
    },
    onPinch: (f) => rig.zoomBy(f),
    onWheel: (dy) => rig.zoomBy(Math.exp(dy * 0.0012)),
    onTap: (x, y) => onTap(x, y),
    onKey: (e, down) => {
      if (down) {
        if ((rig.cinematic || rig.pendingCinematic) && e.code !== 'KeyC' && e.code !== 'KeyH') rig.stopCinematic();
        const digit = /^Digit([1-9])$/.exec(e.code);
        if (e.code === 'Escape' && app.collection.isOpen) app.collection.close();
        else if (e.code === 'Escape' && (rig.mode === 'podium' || rig.mode === 'shoe')) rig.back();
        else if ((e.code === 'KeyE' || e.code === 'Enter') && app.action) doAction();
        else if ((e.code === 'KeyE' || e.code === 'Enter') && app.atShoes) takeAhead();
        else if (digit && Number(digit[1]) <= app.places.length) approach(Number(digit[1]) - 1);
        else if (e.code === 'Digit0') rig.flyTo('overview');
        else if (e.code === 'KeyH') hud.toggle();
        else if (e.code === 'KeyC') { if (rig.cinematic || rig.pendingCinematic) rig.stopCinematic(); else rig.startCinematic(); }
        rig.walk.keys.add(e.code);
      } else rig.walk.keys.delete(e.code);
    },
  });

  function onTap(x, y) {
    if (rig.walk.seat) { setQuiet(false); return; } // sitting: a tap only brings the dock and the title back
    const look = pickPodium(x, y), shoe = app.shoes.pick(raycaster.ray);
    if (shoe && shoe.distance < look.distance) toShoes(shoe);
    else if (look.i >= 0 && !(rig.mode === 'podium' && rig.podium === look.i)) approach(look.i);
  }

  // let go of a turntable, or of a pair: keep its momentum
  window.addEventListener('pointerup', () => {
    app.shoes.release();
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

  // sitting: after 3 s the dock and the title all but fade away; a tap (or the keyboard reaching them) brings them back
  let quietTimer = 0;
  function setQuiet(on) {
    clearTimeout(quietTimer);
    $('ui').classList.toggle('is-quiet', on);
    if (!on && rig.walk.seat) quietTimer = setTimeout(() => setQuiet(!app.collection.isOpen), 3000);
  }
  for (const type of ['pointerdown', 'focusin']) $('ui').addEventListener(type, () => { if (rig.walk.seat) setQuiet(false); });
  syncUI();
}

/** When the dock's row of places scrolls (many places on a narrow phone), keep the current one in view. */
function revealInDock(button) {
  const row = button?.parentElement;
  if (!row || row.scrollWidth <= row.clientWidth + 1) return;
  const left = button.offsetLeft - row.offsetLeft, right = left + button.offsetWidth, pad = 28;
  if (left - pad < row.scrollLeft) row.scrollTo({ left: Math.max(0, left - pad), behavior: 'smooth' });
  else if (right + pad > row.scrollLeft + row.clientWidth) row.scrollTo({ left: right + pad - row.clientWidth, behavior: 'smooth' });
}

function syncUI() {
  const rig = app.rig;
  document.querySelectorAll('#views button').forEach((b) => {
    const on = b.dataset.view === rig.view;
    b.classList.toggle('is-active', on);
    if (on) b.setAttribute('aria-current', 'true'); else b.removeAttribute('aria-current');
  });
  revealInDock(document.querySelector('#views button.is-active'));
  const state = (mode, on, attr = 'aria-pressed') => {
    const b = document.querySelector(`[data-mode="${mode}"]`);
    b.classList.toggle('is-active', on);
    b.setAttribute(attr, String(on));
  };
  state('cinematic', rig.cinematic || !!rig.pendingCinematic);
  state('walk', rig.view === 'walk');
  state('collection', !!app.collection?.isOpen, 'aria-expanded');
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
  return { i: best, distance: bestT };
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

// ------------------------------------------------------------------ on foot: approach, hop, «Осмотреть»
const chestOf = (i) => { const c = app.places[i].centre; return new THREE.Vector3(c.x, c.y + 1.05, c.z); };

/** The pose a step in front of look i, nudged out of any bed or figure it would stand in. */
function poseFor(i) {
  const pose = app.rig.walkPoseFor(i);
  const q = pose.pos.clone();
  collide(q);
  return q.distanceTo(pose.pos) > 0.01 ? app.rig.poseLookingAt(q, chestOf(i)) : pose;
}

/** Can one walk straight from a to b without touching anything? */
function pathClear(a, b) {
  const d = Math.hypot(b.x - a.x, b.z - a.z), n = Math.max(2, Math.ceil(d / 0.2));
  const p = new THREE.Vector3(), q = new THREE.Vector3();
  for (let k = 1; k < n; k++) {
    p.set(a.x + ((b.x - a.x) * k) / n, 0, a.z + ((b.z - a.z) * k) / n);
    q.copy(p);
    collide(q);
    if (q.distanceToSquared(p) > 1e-4) return false;
  }
  return true;
}

/**
 * Buttons 1-N, taps on a figure, a new look from the collection: go and stand in front of it.
 * Nearby and in the clear: a short walk. Otherwise no long flight across the hall: a brief dip
 * through the paper colour, then the last metre on foot.
 */
function approach(i) {
  const rig = app.rig;
  if (app.collection?.isOpen) app.collection.close();
  const pose = poseFor(i);
  app.focusIndex = i; // keep its line of sight clear on the way (cleared when the visitor walks off)
  goTo(pose);
}

function goTo(pose) {
  const rig = app.rig;
  if (rig.mode === 'walk') {
    if (rig.walk.glide) return;
    if (rig.walk.seat) { hop(pose); return; } // straight from the seat: no walk to start from
    const from = rig.walk.pos, d = Math.hypot(pose.pos.x - from.x, pose.pos.z - from.z);
    if (d < 0.25) { rig.glideTo(pose, { duration: 0.6 }); return; }
    if (d < 7.5 && pathClear(from, pose.pos)) { rig.glideTo(pose, { duration: THREE.MathUtils.clamp(0.75 + d * 0.13, 0.8, 1.7) }); return; }
  } else if (rig.mode !== 'flight' && camera.position.distanceTo(pose.pos) < 6.5) {
    rig.flyToWalk(pose, { duration: 1.2 });
    return;
  }
  hop(pose);
}

let hopping = false;
function hop(pose) {
  if (hopping) return;
  hopping = true;
  const veil = $('veil');
  veil.classList.add('is-on');
  setTimeout(() => {
    // land a metre back on the same line and walk the rest as the veil lifts
    const rig = app.rig;
    const fwd = rig.poseForward(pose).setY(0).normalize();
    const back = pose.pos.clone().addScaledVector(fwd, -1.0);
    collide(back);
    const pre = pathClear(back, pose.pos) ? { pos: back, yaw: pose.yaw, pitch: pose.pitch } : pose;
    rig.jumpToWalk(pre);
    rig.glideTo(pose, { duration: 1.15 });
    post.motionBlur.reset();
    requestAnimationFrame(() => veil.classList.remove('is-on'));
    hopping = false;
  }, 260);
}

// ------------------------------------------------------------------ the shoe wall
/** Before the pair of niche i, pulled out: a little from above, close enough for the leather. */
function shoeView(i, cam) {
  const target = app.shoes.centreOf(i), theta = SHOE_WALL.angle + Math.PI;
  // the pair with room to turn, across a phone; over the dock and under the title on a wide screen
  const across = Math.tan(THREE.MathUtils.degToRad(app.rig.baseFov / 2)) * 2;
  const radius = THREE.MathUtils.clamp(Math.max(0.56 / (across * cam.aspect), 0.72 / across), 0.8, 1.6);
  return { target, theta, phi: 1.16, radius };
}

/** On foot before the wall, far enough back to see it whole. */
function shoeFront(x = 0) {
  const k = Math.tan(THREE.MathUtils.degToRad(app.rig.walkFov()) / 2);
  const back = THREE.MathUtils.clamp(Math.max((WALL.W / 2 + 0.08) / (k * camera.aspect), 1.35 / k), 2.4, 5.4);
  const at = new THREE.Vector3(x * 0.4, WALL.ROWS[1] - 0.02, WALL.D).applyMatrix4(app.shoes.toHall);
  const pos = new THREE.Vector3(x * 0.4, 0, WALL.D + back).applyMatrix4(app.shoes.toHall).setY(0);
  collide(pos);
  return app.rig.poseLookingAt(pos, at);
}

/** A tap on the wall: from near by the pair comes out; from afar one walks up to the wall first. */
function toShoes({ slot, empty, distance }) {
  if (empty) return; // nothing there
  const rig = app.rig;
  if (app.collection?.isOpen) app.collection.close();
  if (rig.mode === 'flight' || rig.walk.glide || hopping) return;
  if (rig.mode === 'shoe') { if (slot >= 0) rig.flyTo(`shoe-${slot}`, { duration: 1.1 }); return; }
  if (rig.mode === 'walk' && distance < 7) { if (slot >= 0) rig.inspect(slot, 'shoe'); return; }
  goTo(shoeFront());
}

/** The keyboard's tap: the pair nearest to the middle of the view. */
function takeAhead() {
  const ahead = camera.getWorldDirection(new THREE.Vector3()), to = new THREE.Vector3();
  let best = -1, most = 0.9;
  for (const s of app.shoes.slots) {
    if (!app.shoes.has(s)) continue;
    const c = app.shoes.centreOf(s.index, to).sub(camera.position).normalize().dot(ahead);
    if (c > most) { most = c; best = s.index; }
  }
  if (best >= 0) app.rig.inspect(best, 'shoe');
}

function buildSeasons() {
  const box = $('seasons'), more = $('seasons-more'), shoes = app.shoes;
  const buttons = [...box.querySelectorAll('[data-season]')];
  const sync = () => {
    for (const b of buttons) b.setAttribute('aria-checked', String(b.dataset.season === shoes.season));
    more.hidden = shoes.pages < 2;
    more.textContent = `${shoes.page + 1}/${shoes.pages} ›`;
  };
  for (const b of buttons) b.addEventListener('click', () => { if (b.dataset.season !== shoes.season) { shoes.setSeason(b.dataset.season); sync(); } });
  more.addEventListener('click', () => { shoes.setSeason(shoes.season, { page: shoes.page + 1 }); sync(); });
  sync();
}

/** The seasons show only to someone standing at the wall and looking at it, once there are pairs to change. */
const inBay = new THREE.Vector3(), ahead = new THREE.Vector3();
function updateSeasons() {
  const rig = app.rig;
  let on = false;
  if (rig.mode === 'walk' && !rig.walk.seat && !hopping && app.shoes.pairs.some((p) => p.url)) {
    inBay.copy(rig.walk.pos).applyMatrix4(app.shoes.toBay);
    const z = inBay.z - WALL.D, d = Math.hypot(inBay.x, z), slack = app.atShoes ? 0.4 : 0;
    ahead.set(-Math.sin(rig.walk.yaw), 0, -Math.cos(rig.walk.yaw)).transformDirection(app.shoes.toBay);
    const facing = -(ahead.x * inBay.x + ahead.z * z) / Math.max(d, 0.1);
    on = d < 5.7 + slack && Math.abs(inBay.x) < WALL.W / 2 + 0.9 + slack && facing > 0.8 - slack * 0.3;
  }
  if (on === !!app.atShoes) return;
  app.atShoes = on;
  $('seasons').classList.toggle('is-on', on);
  $('seasons').inert = !on;
  if (on && !app.shoeHinted && app.shoes.slots.some((s) => s.pair)) { app.shoeHinted = true; hint(isTouch ? 'Коснитесь пары, чтобы рассмотреть' : 'Нажмите на пару, чтобы рассмотреть', 4200); }
}

/**
 * The one button: «Осмотреть» when a look is close and in front; «Назад» while looking at one;
 * «Открыть» / «Закрыть» before the wardrobe; «Сесть» after standing still by a bed's oak rim, facing it, if it looks into the hall (a look nearby comes first); «Встать» there.
 */
let restedFor = 0;
const LABELS = { back: '<i aria-hidden="true">←</i> Назад', sit: 'Сесть', stand: 'Встать', open: 'Открыть', close: 'Закрыть' };
function updateAction(dt) {
  const rig = app.rig;
  let next = null;
  restedFor = rig.mode === 'walk' && !rig.walk.glide && !rig.walk.seat && !hopping && rig.walk.vel.lengthSq() < 0.0025 ? restedFor + dt : 0;
  if (rig.mode === 'podium' || rig.mode === 'shoe') next = { kind: 'back' };
  else if (rig.mode === 'walk' && rig.walk.seat) { if (rig.walk.seat.phase === 'sit') next = { kind: 'stand' }; }
  else if (rig.mode === 'walk' && rig.walk.glide && !hopping) {
    // on the way to a look: offer it already (never the one left behind)
    if (app.focusIndex != null && app.places[app.focusIndex]?.lookId) next = { kind: 'inspect', i: app.focusIndex };
  } else if (rig.mode === 'walk' && !hopping) {
    if (rig.walk.vel.lengthSq() > 0.04) app.focusIndex = null; // walked off on their own
    const w = rig.walk, fx = -Math.sin(w.yaw), fz = -Math.cos(w.yaw);
    let best = -1, bestD = 2.75;
    app.places.forEach((p, i) => {
      if (!p.lookId) return;
      const dx = p.centre.x - w.pos.x, dz = p.centre.z - w.pos.z, d = Math.hypot(dx, dz);
      if (d < bestD && (dx * fx + dz * fz) / d > 0.6) { best = i; bestD = d; }
    });
    if (best >= 0) next = { kind: 'inspect', i: best };
    else if (app.cabinet.reach(w.pos, w.yaw)) next = { kind: app.cabinet.isOpen ? 'close' : 'open' };
    else if (restedFor >= 0.6 && seatHere()) next = { kind: 'sit' };
  }
  const key = next ? `${next.kind}${next.i ?? ''}` : '';
  if (key === app.actionKey) return;
  app.actionKey = key;
  app.action = next;
  const el = $('action');
  if (next?.kind === 'inspect') el.innerHTML = `Осмотреть <small>${placeLabel(next.i)}</small>`;
  else if (next) el.innerHTML = LABELS[next.kind];
  if (next) el.classList.toggle('is-small', next.kind === 'sit' || next.kind === 'stand');
  el.classList.toggle('is-on', !!next);
  document.querySelectorAll('#views button.num').forEach((b, i) => b.classList.toggle('is-near', next?.kind === 'inspect' && next.i === i));
  revealInDock(document.querySelector('#views button.num.is-near'));
}

function doAction() {
  const a = app.action;
  if (!a) return;
  const rig = app.rig, w = rig.walk;
  if (a.kind === 'inspect') rig.inspect(a.i);
  else if (a.kind === 'back') rig.back();
  else if (a.kind === 'stand') rig.stand();
  else if (a.kind === 'open' || a.kind === 'close') app.cabinet.open(a.kind === 'open');
  else {
    const pose = seatHere();
    if (pose) rig.sit(pose);
  }
}

/** The pose one would sit in from here, or null: no rim ahead, or nothing but the wall to look at from it. */
let seatKnown = null; // worked out once for where one stands
function seatHere() {
  const w = app.rig.walk, { beds, obstacles, trees } = app.park;
  const seat = seatInReach(w.pos, w.yaw, beds);
  if (!seat) return null;
  if (!seatKnown || Math.hypot(seatKnown.x - seat.x, seatKnown.z - seat.z) > 0.01) {
    const looks = app.places.filter((p) => p.lookId).map((p) => p.centre);
    seatKnown = { x: seat.x, z: seat.z, pose: seatPose(seat, { beds, obstacles, trees, looks }) };
  }
  return seatKnown.pose.open ? seatKnown.pose : null;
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
  keepOffShoeWall(pos, app.shoes.toBay, app.shoes.toHall);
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
  if (app.lost) return; // the graphics went while the hall was loading: its message is up
  $('loader').classList.add('is-done');
  $('ui').hidden = false;
  const rig = app.rig;
  if (!params.get('cam') && !params.get('view')) {
    // the visit starts on foot at the entrance side; the intro cranes down into the visitor's eyes
    const pose = rig.entrancePose();
    if (params.has('nointro')) rig.jumpToWalk(pose);
    else {
      // high over the entrance, looking down over the deck; the crane only descends and steps in,
      // so it never crosses a crown on the way
      const out = pose.pos.clone().setY(0).normalize();
      const from = pose.pos.clone().addScaledVector(out, 1.1).setY(4.4);
      const fwd = rig.poseForward(pose).setY(0).normalize();
      const at = pose.pos.clone().addScaledVector(fwd, 9).setY(0.2);
      rig.introToWalk(from, at, pose, { duration: 3.2 });
    }
  }
  if (rig.mode === 'podium') { app.atmosphere.set(app.places[rig.podium].styleKey, 0.01); quality.setContext('inspect'); }
  if (rig.mode === 'shoe') { app.shoes.select(Number(rig.view.split('-')[1])); post.dof.setRange(0.2, 1.1); quality.setContext('shoe'); }
  if (params.get('fly')) rig.flyTo(params.get('fly'));
  if (params.has('fixeddt')) app.fixedDt = Number(params.get('fixeddt')) || 1 / 60;
  // test hooks (frame-accurate capture of camera moves)
  app.pause = () => renderer.setAnimationLoop(null);
  app.resume = () => renderer.setAnimationLoop(frame);
  app.step = (n = 1) => { for (let k = 0; k < n; k++) frame(performance.now()); };
  renderer.setAnimationLoop(frame);
}

const NO_FADE = new THREE.Vector2(0, 0.001);
const NEAR_FADE = {
  walk: new THREE.Vector2(0.3, 0.8), // on foot only what brushes the lens: the crown overhead stays full
  seat: new THREE.Vector2(0.7, 1.4), // a bed's own branches hang about a seated head
  podium: new THREE.Vector2(0.9, 1.8),
  shoe: new THREE.Vector2(0.3, 0.8),
  orbit: new THREE.Vector2(2.0, 3.2),
  flight: new THREE.Vector2(1.8, 3.2),
};

/** Clear the line of sight to the look being approached («Осмотреть» candidate, glide target) or inspected. */
const focusWorld = new THREE.Vector3();
function updateFocusFade(k) {
  const rig = app.rig, u = foliageUniforms.uFocus.value;
  let i = -1;
  if (rig.mode === 'podium') i = rig.podium;
  else if (rig.mode === 'flight' && rig.flight?.name?.startsWith('podium')) i = Number(rig.flight.name.split('-')[1]);
  // on foot only on the way to a look the visitor chose (a number): a passing glance should not thin the crown
  else if (rig.mode === 'walk') i = app.focusIndex ?? -1;
  if (i >= 0) {
    focusWorld.copy(chestOf(i)).applyMatrix4(camera.matrixWorldInverse);
    u.x = focusWorld.x; u.y = focusWorld.y; u.z = focusWorld.z;
  }
  if (params.has('nofade')) i = -1;
  u.w += ((i >= 0 ? 1 : 0) - u.w) * k;
}

/** Like the joystick, the title only stays while it is needed: it steps aside while the visitor
 *  moves (on foot or in flight) and comes back once they have stood still for a moment. */
let stillFor = 0, moving = false;
function updateMoving(dt) {
  const rig = app.rig;
  const now = rig.mode === 'flight' || (rig.mode === 'walk' && (!!rig.walk.glide || rig.walk.vel.lengthSq() > 0.04));
  stillFor = now ? 0 : stillFor + dt;
  const on = now || (moving && stillFor < 1.2);
  if (on !== moving) { moving = on; $('ui').classList.toggle('is-moving', on); }
}

/** True once the camera has rested for a moment (a head bob or the last of an ease-out still counts as moving). */
const lastPos = new THREE.Vector3(), lastQuat = new THREE.Quaternion();
let restFor = 0;
function cameraStill(dt) {
  const moved = camera.position.distanceTo(lastPos) + camera.quaternion.angleTo(lastQuat);
  lastPos.copy(camera.position); lastQuat.copy(camera.quaternion);
  restFor = moved > 0.02 * Math.max(dt, 1e-3) ? 0 : restFor + dt;
  return restFor > 0.12;
}

const turned = new Set(); // places whose figure turned since the last shadow map
function frame(time) {
  hud.begin(time);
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
    if (p.turntable.rotation.y !== rot) { p.turntable.rotation.y = rot; app.shadowDirty = true; turned.add(p); }
  }

  app.atmosphere.update(dt);
  {
    // scans by distance: the look being inspected (or flown to), then the one walked to, then the nearest
    const insp = rig.mode === 'podium' ? rig.podium : /^podium-\d+$/.test(rig.view || '') ? Number(rig.view.slice(7)) : null;
    const focus = app.action?.kind === 'inspect' ? app.action.i : app.focusIndex ?? null;
    app.scans.update(dt, { camera, inspect: insp, focus, atmosphere: app.atmosphere });
    app.shoes.update(dt, { camera, light: app.scans.light });
    app.cabinet.update(dt, { camera });
  }
  if (rig.mode !== 'static') rig.update(dt, { collide });
  else if (Math.abs(camera.fov - rig.fov) > 1e-3) { camera.fov = rig.fov; camera.updateProjectionMatrix(); }
  camera.updateMatrixWorld();
  post.focusTarget.copy(rig.focus);
  foliageUniforms.uSunView.value.copy(app.sun.position).sub(app.sun.target.position).normalize().transformDirection(camera.matrixWorldInverse);
  // leaves near the lens dissolve, a wider band around the hall and in flights, a narrow one on foot
  const fade = params.has('nofade') ? NO_FADE : NEAR_FADE[rig.walk.seat ? 'seat' : rig.mode] ?? NEAR_FADE.orbit; // ?nofade: debug, compare
  const kf = app.fixedDt ? 1 : 1 - Math.exp(-3 * dt);
  foliageUniforms.uNearFade.value.lerp(fade, kf);
  updateFocusFade(kf);

  // shadows are static unless a turntable turns; on "normal" they refresh at half rate
  if (app.shadowDirty && (quality.key === 'ultra' || app.frame % 2 === 0)) {
    renderer.shadowMap.needsUpdate = true;
    app.shadowDirty = false;
    app.light.queue(app.shadowAll ? null : [...turned].map((p) => p.centre));
    app.shadowAll = false;
    turned.clear();
  }
  updateAction(dt);
  updateSeasons();
  updateMoving(dt);
  // before the drawing: a new resolution empties the canvas, so it must be drawn in the same frame, or a
  // blank one flashes. The governor only judges frames where nothing is being rebuilt (not mid-flight, not
  // before the first second)
  quality.update(dt, { measuring: !app.fixedDt && app.frame > 60 && rig.mode !== 'flight', still: cameraStill(dt) });
  post.render(dt);
  app.light.flush(); // the ground's baked sun follows the shadow map just drawn
  hud.end(dt);
  if (++app.frame === 4) document.title = 'ready';
}


function onResize() {
  const w = container.clientWidth, h = container.clientHeight;
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  app.rig?.setBaseFov(fovFor(w, h));
  renderer.setSize(w, h);
  post.setSize(w, h);
}
window.addEventListener('resize', onResize);

document.querySelectorAll('.quality button').forEach((b) => b.addEventListener('click', () => {
  saveMode(b.dataset.q);
  quality.setManual(b.dataset.q);
}));

init().catch((e) => {
  console.error(e);
  loadFailed = true;
  const pct = $('loader-pct');
  pct.textContent = 'Не удалось загрузить зал. ';
  const again = document.createElement('button');
  again.className = 'loader__retry';
  again.textContent = 'Обновить';
  again.addEventListener('click', () => location.reload());
  pct.appendChild(again);
});
