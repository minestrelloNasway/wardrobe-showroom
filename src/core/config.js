import { assetUrl } from './assets.js';
import { DEFAULT_PLACES, MAX_PLACES, resolvePlace } from '../scene/layout.js';
import { resolveStyle } from '../scene/styles.js';

/**
 * config.json -> { title, subtitle, season, places[], looks[] }.
 *
 * places: where figures stand in the hall (at most MAX_PLACES); each may name the look it shows.
 * looks:  the whole collection; any look can be put on any place from the «Коллекция» panel.
 * The visitor's own arrangement is kept in localStorage on top of the config.
 */
export const SEASONS = ['winter', 'spring', 'summer', 'autumn'];
const STORE_KEY = 'wardrobe.placements.v1';

export async function loadConfig() {
  let raw = {};
  try {
    const r = await fetch(assetUrl('config.json'), { cache: 'no-cache' });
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
    url: l.url || null,
    format: l.format || null,
    preview: l.preview || null,
    position: l.position || [0, 0, 0],
    rotation: l.rotation || [0, 0, 0],
    scale: l.scale ?? 1,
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

  const cfg = { title: raw.title || 'Гардероб', subtitle: raw.subtitle || 'Шоурум', season, places, looks };
  cfg.defaultAssignment = defaultAssignment(cfg);
  return cfg;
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
