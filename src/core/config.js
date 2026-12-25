import { assetUrl } from './assets.js';
import { DEFAULT_PLACES, MAX_PLACES, resolvePlace } from '../scene/layout.js';
import { resolveStyle } from '../scene/styles.js';

/**
 * config.json -> { title, season, places[], looks[], shoes[], wardrobe }.
 *
 * places: where figures stand in the hall (at most MAX_PLACES); each may name the look it shows.
 * looks:  the whole collection; any look can be put on any place from the «Коллекция» panel.
 * shoes:  the pairs of the shoe wall; each stands there only in its own seasons.
 * The visitor's own arrangement is kept in localStorage on top of the config.
 */
export const SEASONS = ['winter', 'spring', 'summer', 'autumn'];
const STORE_KEY = 'wardrobe.placements.v1';

/**
 * `?config=name.json` reads another file from the site root instead of config.json (a plain file
 * name only), e.g. config.test.json with the generated test scans.
 */
function configFile() {
  const name = new URLSearchParams(location.search).get('config');
  if (name && /^[\w-]+(\.[\w-]+)*\.json$/.test(name)) return name;
  if (name) console.warn(`?config=${name}: нужно просто имя файла .json в корне сайта, читаю config.json`);
  return 'config.json';
}

export async function loadConfig() {
  let raw = {};
  try {
    const r = await fetch(assetUrl(configFile()), { cache: 'no-cache' });
    raw = await r.json();
  } catch (e) {
    console.warn('config.json не прочитан, используется пустая коллекция', e);
  }
  return normalizeConfig(raw);
}

export function normalizeConfig(raw) {
  const looks = (Array.isArray(raw.looks) ? raw.looks : []).filter(Boolean).map((l, i) => ({
    id: String(l.id ?? i + 1),
    name: l.name || `Образ ${i + 1}`,
    style: l.style || '',
    styleKey: resolveStyle(l.style),
    url: scanUrl(l.url, l.id ?? i + 1),
    format: l.format || null,
    preview: l.preview || null,
    position: l.position || [0, 0, 0],
    rotation: l.rotation || [0, 0, 0],
    scale: num(l.scale, 1, 0.001, 1000),
    height: l.height == null ? null : num(l.height, null, 0.3, 3),
    exposure: num(l.exposure, 1, 0.1, 4),
    tint: colour(l.tint),
    hidePlaceholder: l.hidePlaceholder !== false,
  }));
  // ids must be unique
  const seen = new Set();
  for (const l of looks) { while (seen.has(l.id)) l.id += '′'; seen.add(l.id); }

  let srcPlaces = Array.isArray(raw.places) && raw.places.length ? raw.places : DEFAULT_PLACES.map((p) => ({ ...p }));
  if (srcPlaces.length > MAX_PLACES) {
    console.warn(`config.json: мест ${srcPlaces.length}, в зале помещается ${MAX_PLACES} — лишние не показаны`);
    srcPlaces = srcPlaces.slice(0, MAX_PLACES);
  }
  const places = srcPlaces.map((p, i) => ({ index: i, ...resolvePlace(p), configLook: p.look != null ? String(p.look) : undefined }));

  let season = String(raw.season || 'summer').toLowerCase();
  if (!SEASONS.includes(season)) { console.warn(`config.json: неизвестный сезон "${raw.season}"`); season = 'summer'; }

  const sc = raw.scans || {};
  const loadRadius = num(sc.loadRadius, 11, 1, 60);
  const scans = {
    maxLoaded: Math.round(num(sc.maxLoaded, 3, 0, 16)), // full scans in memory at once
    loadRadius, // a scan loads when the camera comes this close to its place (metres)...
    unloadRadius: Math.max(loadRadius + 0.5, num(sc.unloadRadius, 14, 1, 80)), // ...and unloads past this
    exposure: num(sc.exposure, 1, 0.1, 4), // all scans, on top of each look's own
    tint: colour(sc.tint),
    followLight: num(sc.followLight, 0.5, 0, 1), // how much scans follow the hall's light (0 = as shot)
  };

  const cfg = { title: raw.title || 'Гардероб', season, places, looks, shoes: normalizeShoes(raw.shoes), scans, wardrobe: normalizeWardrobe(raw.wardrobe) };
  cfg.defaultAssignment = defaultAssignment(cfg);
  return cfg;
}

const SEASON_WORDS = { зима: 'winter', весна: 'spring', лето: 'summer', осень: 'autumn', fall: 'autumn' };

/** The pairs of the shoe wall. No `seasons`: all year round. `url` is the full scan (null: the niche is empty), `preview` its light version for the niche. */
function normalizeShoes(raw) {
  const seen = new Set();
  return (Array.isArray(raw) ? raw : []).filter(Boolean).map((p, i) => {
    let id = String(p.id ?? `pair-${i + 1}`);
    while (seen.has(id)) id += '′';
    seen.add(id);
    const listed = [].concat(p.seasons ?? []).map((v) => { const w = String(v).trim().toLowerCase(); return SEASON_WORDS[w] ?? w; });
    const seasons = SEASONS.filter((v) => listed.includes(v));
    if (listed.some((v) => !SEASONS.includes(v))) console.warn(`config.json: у пары "${id}" неизвестный сезон (${p.seasons}), бывают ${SEASONS.join(', ')}`);
    const url = scanUrl(p.url, id);
    let preview = scanUrl(p.preview, id);
    if (preview && !/\.(spz|ply|splat|ksplat)([?#]|$)/i.test(preview)) {
      console.warn(`config.json: у пары "${id}" preview должен быть лёгким сканом (.spz или .ply), в нишу пойдёт полный скан: ${preview}`);
      preview = null;
    }
    const turn = Array.isArray(p.rotation) ? p.rotation : [];
    return {
      id, name: p.name || `Пара ${i + 1}`, url, preview, seasons: seasons.length ? seasons : [...SEASONS],
      rotation: [0, 1, 2].map((k) => num(turn[k], 0, -360, 360)), scale: num(p.scale, 1, 0.001, 1000),
      exposure: num(p.exposure, 1, 0.1, 4), tint: colour(p.tint),
    };
  });
}

/**
 * The wardrobe in the vitrine beside the shoe wall: { list, rail }. `list`: a wardrobe.json made by tools/prep-wardrobe.mjs
 * (null: the vitrine just stays shut); `rail`: what hangs there, left to right, by id; an entry may be a list of pieces that take turns.
 */
function normalizeWardrobe(raw) {
  const list = scanUrl(raw?.list, 'wardrobe');
  if (!list) return null;
  const rail = Array.isArray(raw.rail) && raw.rail.length ? raw.rail.map((s) => [].concat(s).map(String)) : null;
  return { list, rail };
}

/** Place index -> look id (or null). Explicit config entries first, then free looks in order. */
function defaultAssignment({ places, looks }) {
  const ids = new Set(looks.map((l) => l.id));
  const used = new Set();
  const out = places.map((p) => {
    if (p.configLook === undefined) return undefined;
    if (p.configLook === 'null' || !ids.has(p.configLook) || used.has(p.configLook)) {
      if (p.configLook !== 'null' && !ids.has(p.configLook)) console.warn(`config.json: место ${p.index + 1} ссылается на неизвестный образ "${p.configLook}"`);
      return null;
    }
    used.add(p.configLook);
    return p.configLook;
  });
  const free = looks.map((l) => l.id).filter((id) => !used.has(id));
  return out.map((v) => (v === undefined ? free.shift() ?? null : v));
}

/** The visitor's saved arrangement, if it still fits this config. */
export function loadAssignment(cfg) {
  try {
    const saved = JSON.parse(localStorage.getItem(STORE_KEY) || 'null');
    if (!Array.isArray(saved) || saved.length !== cfg.places.length) return [...cfg.defaultAssignment];
    const ids = new Set(cfg.looks.map((l) => l.id));
    const used = new Set();
    return saved.map((id) => (id && ids.has(id) && !used.has(id) ? (used.add(id), id) : null));
  } catch {
    return [...cfg.defaultAssignment];
  }
}

export function saveAssignment(assignment) {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(assignment)); } catch { /* private mode */ }
}

export function clearAssignment() {
  try { localStorage.removeItem(STORE_KEY); } catch { /* ignore */ }
}

function num(v, fallback, min, max) {
  const n = Number(v);
  return v == null || v === '' || !Number.isFinite(n) ? fallback : Math.min(max, Math.max(min, n));
}

/** '#rrggbb' or [r, g, b] (0..1) -> [r, g, b]; white otherwise. */
function colour(v) {
  if (Array.isArray(v) && v.length === 3 && v.every((c) => Number.isFinite(Number(c)))) return v.map((c) => Math.min(2, Math.max(0, Number(c))));
  const m = typeof v === 'string' && /^#?([0-9a-f]{6})$/i.exec(v.trim());
  if (m) { const n = parseInt(m[1], 16); return [(n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255]; }
  return [1, 1, 1];
}

/** A scan's address: a path on this site or a full https:// address; anything else is ignored. */
function scanUrl(v, id) {
  if (v == null || v === '') return null;
  const u = String(v).trim();
  if (/^https:\/\//i.test(u) || !/^[a-z][a-z0-9+.-]*:|^\/\//i.test(u)) return u;
  console.warn(`config.json: у "${id}" адрес скана должен быть путём на сайте или https://, пропускаю: ${u}`);
  return null;
}
