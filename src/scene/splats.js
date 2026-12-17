import * as THREE from 'three';
import { assetUrl } from '../core/assets.js';
import { STYLES, resolveStyle, kelvin } from './styles.js';

/**
 * Gaussian-splat scans on the podiums (SPZ / PLY via Spark). Spark is imported lazily, only when
 * config.json actually lists a scan, so the empty showroom does not pay for it.
 */
export async function loadScans(config, podiums, scene, renderer, { onProgress } = {}) {
  const slots = (config.slots || []).filter((s) => s && s.url);
  if (!slots.length) return [];
  const { SplatMesh, SparkRenderer } = await import('@sparkjsdev/spark');
  const spark = new SparkRenderer({ renderer });
  spark.name = 'spark';
  scene.add(spark);
  const meshes = [];
  await Promise.all(slots.map((s) => new Promise((resolve) => {
    const p = podiums[(s.podium ?? 1) - 1];
    if (!p) { console.warn('config: no podium', s.podium); resolve(); return; }
    const url = /^(https?:)?\/\//.test(s.url) ? s.url : assetUrl(s.url.replace(/^\.?\//, ''));
    const fileType = (s.format || url.split('?')[0].split('.').pop() || '').toLowerCase();
    let mesh;
    try {
      mesh = new SplatMesh({
        url,
        fileType: ['spz', 'ply', 'splat', 'ksplat'].includes(fileType) ? fileType : undefined,
        onProgress: (e) => onProgress?.(s, e.total ? e.loaded / e.total : 0),
        onLoad: () => {
          if (s.hidePlaceholder !== false) p.figure.visible = false;
          resolve();
        },
      });
    } catch (e) { console.error('scan failed', s.url, e); resolve(); return; }
    mesh.initialized?.catch?.((e) => { console.error('scan failed', s.url, e); resolve(); });
    const [x = 0, y = 0, z = 0] = s.position || [];
    const [rx = 0, ry = 0, rz = 0] = s.rotation || [];
    mesh.position.set(x, y, z);
    mesh.rotation.set(THREE.MathUtils.degToRad(rx), THREE.MathUtils.degToRad(ry), THREE.MathUtils.degToRad(rz));
    mesh.scale.setScalar(s.scale ?? 1);
    // scans carry the light they were shot in; only nudge their white balance toward the style
    const style = resolveStyle(s.style);
    if (style !== 'neutral' && mesh.recolor) mesh.recolor.copy(kelvin(STYLES[style].pod.spotK, 0.1));
    p.slot.add(mesh);
    meshes.push(mesh);
  })));
  return meshes;
}
