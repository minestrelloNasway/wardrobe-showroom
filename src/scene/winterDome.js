import * as THREE from 'three';
import { patchShader } from './materials.js';
import { mulberry32 } from './trees.js';

/** Tiling cloudy noise, two different fields in r and g. */
function snowNoise(size = 128) {
  const data = new Uint8Array(size * size * 4), rng = mulberry32(61);
  for (const c of [0, 1]) {
    const sum = new Float32Array(size * size);
    for (const [cells, amp] of [[4, 0.5], [9, 0.3], [21, 0.2]]) {
      const g = Array.from({ length: cells * cells }, rng), s = (t) => t * t * (3 - 2 * t);
      for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
        const u = (x / size) * cells, v = (y / size) * cells, i = Math.floor(u), j = Math.floor(v), fu = s(u - i), fv = s(v - j);
        const at = (a, b) => g[((j + b) % cells) * cells + ((i + a) % cells)];
        sum[y * size + x] += amp * ((at(0, 0) * (1 - fu) + at(1, 0) * fu) * (1 - fv) + (at(0, 1) * (1 - fu) + at(1, 1) * fu) * fv);
      }
    }
    sum.forEach((v, i) => { data[i * 4 + c] = Math.round(255 * THREE.MathUtils.clamp((v - 0.5) * 1.7 + 0.5, 0, 1)); });
  }
  const t = new THREE.DataTexture(data, size, size);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter; t.generateMipmaps = true;
  t.needsUpdate = true;
  return t;
}

/**
 * A little snow left on the dome: a thin line along the bars, a wider one where it has slid down against the ring
 * under each pane, its corners rounded, and hardly a dusting on the flat crown. Drawn by the panes themselves:
 * no mesh, no picture and no pass more. It is seen from below against the light, so its thick parts are the darker ones.
 */
export function snowOnDome(glass) {
  const { Rs, cy, thetaMax, oculusTheta, bars, main, panes } = glass.userData.frame, f = (v) => v.toFixed(4);
  const noise = { value: snowNoise() }, level = { value: 1 };
  patchShader(glass.material, 'snow', (shader) => {
    shader.uniforms.uSnowNoise = noise;
    shader.uniforms.uSnowLevel = level;
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform sampler2D uSnowNoise;\nuniform float uSnowLevel;')
      .replace('#include <opaque_fragment>', `
        {
          vec3 p = vGWorld - vec3(0.0, ${f(cy)}, 0.0);
          float th = acos(clamp(p.y / ${f(Rs)}, -1.0, 1.0));
          float bar = atan(p.x, p.z) * ${f(bars / (2 * Math.PI))}, k = (th - ${f(oculusTheta)}) * ${f(panes / (thetaMax - oculusTheta))}, v = fract(k);
          float pitch = ${f((2 * Math.PI) / bars)} * ${f(Rs)} * sin(th), h = ${f(((thetaMax - oculusTheta) / panes) * Rs)};
          float half_ = mod(floor(bar + 0.5), ${f(main)}) < 0.5 ? 0.0425 : 0.0175;
          float side = abs(fract(bar + 0.5) - 0.5) * pitch - half_; // m from the edge of the nearest bar
          float n = texture2D(uSnowNoise, p.xz * 0.23).r * 0.6 + texture2D(uSnowNoise, p.xz * 1.35).g * 0.4;
          float base = step(${f(panes - 1)}, k); // the lowest panes hold the most
          float a = max(1.0 - side / min(mix(0.05, 0.13, v * v) * (0.6 + 0.8 * n), pitch * 0.4), 0.0);
          float b = max(1.0 - ((1.0 - v) * h - 0.025) / (mix(0.17, 0.3, base) * (0.45 + 1.1 * n)), 0.0);
          float c = max(1.0 - (v * h - 0.025) / 0.05, 0.0);
          float thick = sqrt(a * a + b * b + c * c);
          float snow = smoothstep(0.05, 0.42, thick + (n - 0.5) * 0.3 * step(0.02, thick)) * 0.95;
          snow = max(snow, (1.0 - smoothstep(0.1, 0.42, th)) * 0.34 * smoothstep(0.35, 0.8, n)); // a dusting on the crown
          vec3 lit = vec3(0.94, 0.985, 1.04) * (1.24 - 0.34 * smoothstep(0.5, 1.3, thick) - 0.22 * n) * uSnowLevel;
          outgoingLight = mix(outgoingLight * diffuseColor.a, lit, snow) / max(mix(diffuseColor.a, 1.0, snow), 1e-3);
          diffuseColor.a = mix(diffuseColor.a, 1.0, snow);
        }
        #include <opaque_fragment>`);
  });
  // the snow glows with the sky behind it, which the styles of the looks dim
  glass.onBeforeRender = (_r, scene) => { level.value = scene.backgroundIntensity / 1.35; };
}
