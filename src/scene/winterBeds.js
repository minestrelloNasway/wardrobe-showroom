import * as THREE from 'three';
import { FILL, firMap, instanced, sprayGeometry } from './fir.js';
import { dissolveNear } from './ambientOnly.js';
import { offsetPolygon, pointInPolygon } from './layout.js';
import { patchShader } from './materials.js';
import { mulberry32 } from './trees.js';

/**
 * A little winter in the planted beds: cut fir tucked in along the inside of the rim and here and there between
 * the plants, and a few bare branches. The planting itself, the stone and the oak seats stay as they are, and
 * nothing hangs out over a seat.
 */
export function dressBeds(M, beds) {
  const rng = mulberry32(205), root = new THREE.Group(), UP = new THREE.Vector3(0, 1, 0);
  root.name = 'winter-beds';
  const sprays = [], twigs = [], from = []; // from: where each bed's own begin

  const spray = (at, dir, len, roll) => {
    const x = dir.clone().normalize(), z = new THREE.Vector3().crossVectors(x, UP).normalize();
    const y = new THREE.Vector3().crossVectors(z, x).applyAxisAngle(x, roll);
    z.crossVectors(x, y);
    sprays.push(new THREE.Matrix4().makeBasis(x.multiplyScalar(len), y.multiplyScalar(len), z.multiplyScalar(len)).setPosition(at));
  };
  /** A bare branch as a chain of tapering pieces, with side shoots that leave it by turns. */
  const branch = (at, dir, len, r, level = 0) => {
    const steps = level ? 3 : 5, p = at.clone(), d = dir.clone().normalize();
    let side = rng() * 6.28;
    for (let s = 0; s < steps; s++) {
      const r0 = r * (1 - 0.62 * (s / steps)), l = len / steps;
      const q = new THREE.Quaternion().setFromUnitVectors(UP, d);
      twigs.push(new THREE.Matrix4().compose(p, q, new THREE.Vector3(r0, l * 1.03, r0)));
      p.addScaledVector(d, l);
      if (level < 2 && s >= (level ? 0 : 1) && s < steps - 1 && rng() < 0.85) {
        side += 2.3 + rng() * 0.6;
        const out = new THREE.Vector3(Math.sin(side), 0, Math.cos(side)).addScaledVector(d, 1.05 + rng() * 0.5);
        branch(p, out, len * (level ? 0.34 : 0.42) * (1 - 0.35 * (s / steps)) * (0.8 + rng() * 0.4), r0 * 0.62, level + 1);
      }
      d.x += (rng() - 0.5) * 0.2; d.z += (rng() - 0.5) * 0.2; d.y += 0.07; d.normalize();
    }
  };

  for (const bed of beds) {
    from.push([sprays.length, twigs.length]);
    const n = bed.inner.length, mid = new THREE.Vector2(bed.x, bed.z);
    let since = rng() * 0.3;
    for (let i = 0; i < n; i++) {
      const a = bed.inner[i], b = bed.inner[(i + 1) % n], t = new THREE.Vector2().subVectors(b, a), l = t.length();
      since += l;
      if (since < 0.34) continue;
      since = rng() * 0.12;
      if (rng() < 0.24) continue; // gaps, or it reads as a garland
      t.divideScalar(l || 1);
      const inX = (mid.x - a.x), inZ = (mid.y - a.y), il = Math.hypot(inX, inZ) || 1, foot = new THREE.Vector3(a.x + (inX / il) * 0.05, bed.top + 0.06, a.y + (inZ / il) * 0.05);
      const s = rng() < 0.5 ? -1 : 1;
      for (const [side, up] of [[s, 0.2], [-s * 0.85, 0.3], [s * 0.45, 0.5], [-s * 0.2, 0.75]]) {
        const d = new THREE.Vector3(t.x * side - (inX / il) * 0.16, up + rng() * 0.2, t.y * side - (inZ / il) * 0.16);
        spray(foot, d, 0.38 + rng() * 0.14, (rng() - 0.5) * 0.7);
      }
    }
    // standing between the plants: a few loose rosettes of fir, and bare branches in one or two bunches
    const inside = offsetPolygon(bed.inner, -0.12), along = new THREE.Vector2(Math.sin(bed.rot), Math.cos(bed.rot)), across = new THREE.Vector2(along.y, -along.x);
    const spot = (u, v) => ({ x: bed.x + along.x * u * bed.len + across.x * v * bed.depth, z: bed.z + along.y * u * bed.len + across.y * v * bed.depth });
    for (let k = 0; k < 7; k++) {
      const { x, z } = spot(rng() - 0.5, rng() - 0.5);
      if (!pointInPolygon(x, z, inside)) continue;
      const a = rng() * 6.28;
      for (let j = 0; j < 5; j++) spray(new THREE.Vector3(x, bed.top + 0.16, z), new THREE.Vector3(Math.sin(a + j * 1.26), 0.42 + (j % 2) * 0.4, Math.cos(a + j * 1.26)), 0.4 + rng() * 0.14, (rng() - 0.5) * 0.7);
    }
    for (const u of bed.tree ? [bed.len > 2.7 ? 0.27 : -0.24] : [-0.2, 0.24]) {
      const { x, z } = spot(u * (beds.indexOf(bed) % 2 ? -1 : 1), (rng() - 0.5) * 0.24), bunch = 5 + Math.floor(rng() * 3), a0 = rng() * 6.28;
      for (let j = 0; j < bunch; j++) {
        const a = a0 + j * 2.4, lean = 0.12 + rng() * 0.26;
        branch(new THREE.Vector3(x + Math.sin(a) * 0.04, bed.top - 0.02, z + Math.cos(a) * 0.04), new THREE.Vector3(Math.sin(a) * lean, 1, Math.cos(a) * lean), 0.85 + rng() * 0.35, 0.0062);
      }
    }
  }

  const fir = dissolveNear(new THREE.MeshStandardMaterial({ name: 'bed-fir', map: firMap(), color: new THREE.Color(1.55, 1.5, 1.3), alphaTest: 0.5, side: THREE.DoubleSide, roughness: 0.8, envMapIntensity: 0.9 }), FILL);
  const uniforms = { uPixel: { value: 1 / 1000 } };
  const wood = patchShader(dissolveNear(new THREE.MeshStandardMaterial({ name: 'bare-branches', map: M.bark.map, color: new THREE.Color(0.34, 0.27, 0.215), roughness: 0.9 })), 'thin', (shader) => {
    // never thinner than a pixel, or they would break into dots and sparkle as one walks
    shader.uniforms.uPixel = uniforms.uPixel;
    shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nuniform float uPixel;').replace('#include <begin_vertex>', `#include <begin_vertex>
      { float away = -(modelViewMatrix * instanceMatrix * vec4(0.0, 0.5, 0.0, 1.0)).z;
        transformed.xz *= max(1.0, 0.6 * uPixel * away / projectionMatrix[1][1] / length(instanceMatrix[0].xyz)); }`);
  });
  patchShader(fir, 'row', (shader) => {
    shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nattribute float aRow;').replace('#include <uv_vertex>', '#include <uv_vertex>\nvMapUv.y -= aRow;');
  });
  const stick = new THREE.CylinderGeometry(0.72, 1, 1, 3, 1, true).translate(0, 0.5, 0); // three sides: they are a pixel or two across
  const size = new THREE.Vector2(), measure = (renderer) => { const t = renderer.getRenderTarget(); uniforms.uPixel.value = 2 / (t ? t.height : renderer.getDrawingBufferSize(size).y); };
  // a mesh for every bed, so that the beds behind one's back are not drawn
  from.forEach(([s0, t0], k) => {
    const [s1, t1] = from[k + 1] ?? [sprays.length, twigs.length], g = sprayGeometry();
    g.setAttribute('aRow', new THREE.InstancedBufferAttribute(Float32Array.from({ length: s1 - s0 }, () => (rng() < 0.5 ? 0 : 0.5)), 1));
    const bare = instanced(stick, wood, twigs.slice(t0, t1));
    bare.onBeforeRender = measure;
    root.add(instanced(g, fir, sprays.slice(s0, s1)), bare);
  });
  return root;
}
