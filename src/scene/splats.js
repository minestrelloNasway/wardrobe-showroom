import * as THREE from 'three';
import { assetUrl } from '../core/assets.js';
import { STYLES, kelvin } from './styles.js';

/**
 * Gaussian-splat scans of the looks (SPZ / PLY via Spark). Spark is imported lazily, only when a
 * look on a place actually has a scan, so the empty showroom does not pay for it. A scan belongs to
 * a look, not to a place: moving a look to another place moves its mesh; a look taken out of the
 * hall frees its scan.
 */
export class ScanManager {
  constructor(scene, renderer) {
    this.scene = scene;
    this.renderer = renderer;
    this.meshes = new Map(); // look id -> { mesh, loaded }
    this.sparkP = null;
  }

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

  /** Put the scan of `look` (if any) on `place`; call after setPlaceLook. */
  async show(place, look) {
    // anything else sitting in this slot goes
    for (const child of [...place.slot.children]) place.slot.remove(child);
    if (!look?.url) return;
    let entry = this.meshes.get(look.id);
    if (!entry) {
      const { SplatMesh } = await this.spark();
      if (place.lookId !== look.id) return; // reassigned while Spark was loading
      const url = /^(https?:)?\/\//.test(look.url) ? look.url : assetUrl(look.url.replace(/^\.?\//, ''));
      const fileType = (look.format || url.split('?')[0].split('.').pop() || '').toLowerCase();
      entry = { mesh: null, loaded: false };
      try {
        entry.mesh = new SplatMesh({
          url,
          fileType: ['spz', 'ply', 'splat', 'ksplat'].includes(fileType) ? fileType : undefined,
          onLoad: () => {
            entry.loaded = true;
            const host = entry.mesh.parent?.userData.place;
            if (host && look.hidePlaceholder) host.figure.visible = false;
          },
        });
      } catch (e) { console.error('скан не загрузился', look.url, e); return; }
      entry.mesh.initialized?.catch?.((e) => console.error('скан не загрузился', look.url, e));
      const [x = 0, y = 0, z = 0] = look.position;
      const [rx = 0, ry = 0, rz = 0] = look.rotation;
      entry.mesh.position.set(x, y, z);
      entry.mesh.rotation.set(THREE.MathUtils.degToRad(rx), THREE.MathUtils.degToRad(ry), THREE.MathUtils.degToRad(rz));
      entry.mesh.scale.setScalar(look.scale);
      // scans carry the light they were shot in; only nudge their white balance toward the style
      if (look.styleKey !== 'neutral' && entry.mesh.recolor) entry.mesh.recolor.copy(kelvin(STYLES[look.styleKey].pod.spotK, 0.1));
      this.meshes.set(look.id, entry);
    }
    if (place.lookId !== look.id) return;
    place.slot.userData.place = place;
    place.slot.add(entry.mesh);
    if (entry.loaded && look.hidePlaceholder) place.figure.visible = false;
  }

  /** Free scans of looks that are no longer on any place. */
  prune(placedIds) {
    for (const [id, entry] of this.meshes) {
      if (placedIds.has(id)) continue;
      entry.mesh.parent?.remove(entry.mesh);
      entry.mesh.dispose?.();
      this.meshes.delete(id);
    }
  }
}
