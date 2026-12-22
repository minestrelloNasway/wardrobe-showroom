import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';

/**
 * Central asset loading with a single progress stream for the loading screen.
 * Everything resolves relative to the page so the build works under any GitHub Pages sub-path.
 */
export const BASE = import.meta.env.BASE_URL;
export const assetUrl = (p) => `${BASE}${p.replace(/^\//, '')}`;

export const manager = new THREE.LoadingManager();
const textureLoader = new THREE.TextureLoader(manager);
// All models are meshopt-compressed (scripts/build-*.mjs); no Draco decoder is bundled.
const gltfLoader = new GLTFLoader(manager).setMeshoptDecoder(MeshoptDecoder);

let maxAniso = 4;
export function setMaxAnisotropy(v) { maxAniso = Math.min(v, 8); }

const texCache = new Map();

/**
 * Load a texture once. `srgb` for colour maps, linear for data maps.
 * Repeat can be set per use via clone-free `texture.repeat` because we key the cache on repeat too.
 * `texture.userData.loaded` resolves when the picture is there (never, if it cannot be had).
 */
export function loadTexture(path, { srgb = false, repeat = [1, 1], wrap = THREE.RepeatWrapping, aniso = true, mips = true } = {}) {
  const key = `${path}|${repeat.join(',')}|${srgb}`;
  if (texCache.has(key)) return texCache.get(key);
  let ready;
  const loaded = new Promise((r) => { ready = r; });
  const t = textureLoader.load(assetUrl(path), ready);
  t.userData.loaded = loaded;
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.wrapS = t.wrapT = wrap;
  t.repeat.set(repeat[0], repeat[1]);
  if (aniso) t.anisotropy = maxAniso;
  if (!mips) { t.generateMipmaps = false; t.minFilter = THREE.LinearFilter; }
  texCache.set(key, t);
  return t;
}

/** Drop a texture from the cache and the GPU, so a later load fetches it afresh (the large maps leaving «Ultra»). */
export function releaseTexture(t) {
  for (const [k, v] of texCache) if (v === t) texCache.delete(k);
  t.dispose();
}

/** A PBR texture set exported by scripts/build-textures.mjs: <name>_diff / _nor / _arm (AO, rough, metal). */
export function pbrSet(name, repeat = [1, 1]) {
  return {
    map: loadTexture(`assets/tex/${name}_diff.webp`, { srgb: true, repeat }),
    normalMap: loadTexture(`assets/tex/${name}_nor.webp`, { repeat }),
    arm: loadTexture(`assets/tex/${name}_arm.webp`, { repeat }),
  };
}

// A hosted copy may serve the models from elsewhere: models.json beside the page maps
// 'assets/models/x.glb' to a url. Without it (GitHub Pages, dev) the models load from the build.
let modelMap = null;
const modelMapReady = fetch(assetUrl('models.json'), { cache: 'no-cache' })
  .then((r) => (r.ok ? r.json() : null))
  .catch(() => null)
  .then((m) => { modelMap = m && typeof m === 'object' ? m : null; });

export async function loadGLTF(path) {
  await modelMapReady;
  const mapped = modelMap?.[path];
  return gltfLoader.loadAsync(typeof mapped === 'string' ? mapped : assetUrl(path));
}

/**
 * One number for the loading screen: files plus the work after them (building, compiling shaders,
 * baking light, warming the views). Every step and its weight is known from the start, so the bar
 * never falls back or sits still while a later step is only being announced.
 */
export class Progress {
  constructor(onChange, steps, expectedFiles) {
    this.onChange = onChange;
    this.net = 0; // 0..1
    this.shown = 0;
    this.steps = new Map(Object.entries(steps).map(([k, w]) => [k, { w, v: 0 }]));
    // called when files are asked for after a quiet moment (the 4K textures of «Ultra»): not done again
    manager.onStart = () => { this.idle = false; };
    // files announce themselves in waves: until all of them have, measure against the usual number
    manager.onProgress = (_url, loaded, total) => { this.net = Math.min(1, loaded / Math.max(total, expectedFiles)); this.idle = loaded >= total; this.emit(); };
  }

  set(name, v) { this.steps.get(name).v = Math.min(1, v); this.emit(); }

  /** Every announced file has arrived (or failed). Only ask once all of them have been asked for. */
  filesDone() { if (this.idle) this.net = 1; return !!this.idle; }

  emit() {
    let w = 3, d = 3 * this.net; // files have weight 3
    for (const s of this.steps.values()) { w += s.w; d += s.w * s.v; }
    this.shown = Math.max(this.shown, d / w);
    this.onChange?.(this.shown);
  }
}

/** Let the page draw (the loading bar) between two heavy steps. */
export const breathe = () => new Promise((r) => setTimeout(r, 0));
