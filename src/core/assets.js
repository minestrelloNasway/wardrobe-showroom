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
 */
export function loadTexture(path, { srgb = false, repeat = [1, 1], wrap = THREE.RepeatWrapping, aniso = true } = {}) {
  const key = `${path}|${repeat.join(',')}|${srgb}`;
  if (texCache.has(key)) return texCache.get(key);
  const t = textureLoader.load(assetUrl(path));
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.wrapS = t.wrapT = wrap;
  t.repeat.set(repeat[0], repeat[1]);
  if (aniso) t.anisotropy = maxAniso;
  texCache.set(key, t);
  return t;
}

/** Drop a texture from the cache and the GPU, so a later load fetches it afresh (4K maps leaving «Ultra»). */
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

/** Simple async step tracking on top of LoadingManager so non-network work (shader compile, env bake) shows progress too. */
export class Progress {
  constructor(onChange) {
    this.onChange = onChange;
    this.net = 0; // 0..1
    this.steps = new Map();
    manager.onProgress = (_url, loaded, total) => { this.net = total ? loaded / total : 1; this.emit(); };
  }
  step(name, weight = 1) { this.steps.set(name, { w: weight, done: false }); this.emit(); return () => { this.steps.get(name).done = true; this.emit(); }; }
  value() {
    let w = 3, d = 3 * this.net; // network has weight 3
    for (const s of this.steps.values()) { w += s.w; if (s.done) d += s.w; }
    return d / w;
  }
  emit() { this.onChange?.(this.value()); }
}
