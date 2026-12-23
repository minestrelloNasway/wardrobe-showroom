import * as THREE from 'three';
import { assetUrl } from '../core/assets.js';

/**
 * A light scan drawn without Spark: every splat becomes one opaque flake, a disc lying the way the splat lies.
 *
 * Six light scans as soft splats made the frame at the shoe wall about twice as dear, nearly all of it Spark's
 * work per splat. In its niche a pair is some hundred pixels wide and a flake about one pixel, so
 * softness and sorting change nothing there. Flakes are one plain mesh: no sorting, no blending, and Spark
 * itself (2.8 MB) is not fetched before a pair is taken out.
 *
 * Reads .spz of versions 2 and 3, what prep-scan writes; throws on anything else (the caller then asks Spark).
 * The mesh answers to what shoes.js asks of a SplatMesh: numSplats, forEachSplat, opacity, recolor, dispose.
 */
const MAGIC = 0x5053474e, SPREAD = 1.9; // a flake's radius in sigmas: neighbours overlap, the outline stays
const SOLID = 0.3; // thinner splats are haze, which a flake cannot be

export async function openFlakes(address, timeout = 60) {
  const url = /^https:\/\//i.test(address) ? address : assetUrl(address.replace(/^\.?\//, ''));
  const r = await fetch(url, { signal: AbortSignal.timeout?.(timeout * 1000) });
  if (!r.ok) throw new Error(`ответ ${r.status}`);
  const bytes = new Uint8Array(await new Response(r.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
  return new Flakes(readSpz(bytes));
}
/** One flake too small to see: drawn under the loading screen, so that the shader is ready before the first pair comes. */
export function flakePrimer() {
  const s = { n: 1, pos: new Float32Array(3), alpha: new Float32Array([1]), rgb: new Uint8Array(3), scale: new Float32Array(3).fill(1e-5), rot: new Float32Array([0, 0, 0, 1]) };
  return new Flakes(s);
}
export const canFlake = (address) => /\.spz($|[?#])/i.test(address) && typeof DecompressionStream !== 'undefined';

function readSpz(b) {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength), version = dv.getUint32(4, true), n = dv.getUint32(8, true), unit = 1 / (1 << b[13]);
  if (dv.getUint32(0, true) !== MAGIC || (version !== 2 && version !== 3)) throw new Error('не SPZ версии 2 или 3');
  const at = { pos: 16, alpha: 16 + n * 9 }; at.color = at.alpha + n; at.scale = at.color + n * 3; at.rot = at.scale + n * 3;
  if (!n || b.length < at.rot + n * (version === 2 ? 3 : 4)) throw new Error('файл обрезан');
  const s = { n, pos: new Float32Array(n * 3), alpha: new Float32Array(n), rgb: b.subarray(at.color, at.scale), scale: new Float32Array(n * 3), rot: new Float32Array(n * 4) };
  for (let i = 0; i < n * 3; i++) {
    const p = at.pos + i * 3;
    s.pos[i] = ((b[p] | (b[p + 1] << 8) | (b[p + 2] << 16)) << 8 >> 8) * unit;
    s.scale[i] = Math.exp(b[at.scale + i] / 16 - 10);
  }
  for (let i = 0; i < n; i++) {
    s.alpha[i] = b[at.alpha + i] / 255;
    const q = [0, 0, 0, 0]; let sum = 0, big = 3; // the greatest part is left out of the file, x y z w
    if (version === 2) for (let k = 0; k < 3; k++) q[k] = b[at.rot + i * 3 + k] / 127.5 - 1;
    else {
      let c = dv.getUint32(at.rot + i * 4, true); big = c >>> 30;
      for (let k = 3; k >= 0; k--) if (k !== big) { q[k] = ((c >>> 9) & 1 ? -1 : 1) * Math.SQRT1_2 * (c & 511) / 511; c >>>= 10; }
    }
    for (let k = 0; k < 4; k++) if (k !== big) sum += q[k] * q[k];
    q[big] = Math.sqrt(Math.max(0, 1 - sum));
    s.rot.set(q, i * 4);
  }
  return s;
}

/** Three corners a flake: the smallest triangle round the disc; the corner's number is the fourth colour byte. */
function flakeGeometry(s) {
  const keep = []; for (let i = 0; i < s.n; i++) if (s.alpha[i] >= SOLID) keep.push(i);
  const f = new Float32Array(keep.length * 9), c = new Uint8Array(keep.length * 12);
  const q = new THREE.Quaternion(), axes = [new THREE.Vector3(), new THREE.Vector3()], corner = [[0, 2], [-Math.sqrt(3), -1], [Math.sqrt(3), -1]];
  keep.forEach((i, j) => {
    const e = [s.scale[i * 3], s.scale[i * 3 + 1], s.scale[i * 3 + 2]], thin = e.indexOf(Math.min(...e)), wide = [0, 1, 2].filter((k) => k !== thin);
    q.fromArray(s.rot, i * 4);
    wide.forEach((k, a) => axes[a].set(k === 0 ? 1 : 0, k === 1 ? 1 : 0, k === 2 ? 1 : 0).applyQuaternion(q).multiplyScalar(e[k] * SPREAD));
    corner.forEach(([u, v], k) => {
      const o = (j * 3 + k) * 3, t = (j * 3 + k) * 4;
      f[o] = s.pos[i * 3] + axes[0].x * u + axes[1].x * v;
      f[o + 1] = s.pos[i * 3 + 1] + axes[0].y * u + axes[1].y * v;
      f[o + 2] = s.pos[i * 3 + 2] + axes[0].z * u + axes[1].z * v;
      // the file's colour is the harmonic's weight, 0.15 to the unit
      for (let a = 0; a < 3; a++) c[t + a] = THREE.MathUtils.clamp(127.5 + (s.rgb[i * 3 + a] - 127.5) * (0.28209479 / 0.15), 0, 255);
      c[t + 3] = k;
    });
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(f, 3));
  g.setAttribute('aTone', new THREE.BufferAttribute(c, 4));
  g.computeBoundingSphere();
  return g;
}

const SHADER = {
  glslVersion: THREE.GLSL3,
  vertexShader: /* glsl */`precision highp float;
    uniform mat4 modelViewMatrix, projectionMatrix; uniform vec3 uTone;
    in vec3 position; in vec4 aTone;
    out vec2 vAt; out vec3 vColor; // not "flat": Metal has its own rule for whose value counts, and ANGLE pays for the difference
    void main() {
      float k = aTone.w;
      vAt = k < 0.5 ? vec2(0.0, 2.0) : vec2(k < 1.5 ? -1.7320508 : 1.7320508, -1.0);
      vec3 c = max(aTone.rgb / 255.0 * uTone, 0.0); // the tone goes onto the picture's own values, as Spark does it
      vColor = mix(pow((c + 0.055) / 1.055, vec3(2.4)), c / 12.92, vec3(lessThanEqual(c, vec3(0.04045))));
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }`,
  fragmentShader: /* glsl */`precision highp float;
    uniform float uShown;
    in vec2 vAt; in vec3 vColor;
    layout(location = 0) out vec4 color;
    void main() {
      if (dot(vAt, vAt) > 1.0) discard;
      if (uShown < 0.999 && fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) > uShown) discard;
      color = vec4(vColor, 1.0);
    }`,
};

class Flakes extends THREE.Mesh {
  constructor(s) {
    super(flakeGeometry(s), new THREE.RawShaderMaterial({ ...SHADER, name: 'flakes', side: THREE.DoubleSide, uniforms: { uTone: { value: new THREE.Color(1, 1, 1) }, uShown: { value: 1 } } }));
    this.name = 'flakes';
    this.splats = s; // until it has been measured
    this.numSplats = s.n;
  }
  get recolor() { return this.material.uniforms.uTone.value; }
  get opacity() { return this.material.uniforms.uShown.value; }
  set opacity(v) { this.material.uniforms.uShown.value = v; }
  forEachSplat(f) {
    const s = this.splats, at = new THREE.Vector3();
    for (let i = 0; i < s.n; i++) f(i, at.fromArray(s.pos, i * 3), null, null, s.alpha[i]);
  }
  settle() { this.splats = null; }
  dispose() { this.geometry.dispose(); this.material.dispose(); }
}
