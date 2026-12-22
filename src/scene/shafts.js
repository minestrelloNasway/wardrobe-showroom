import * as THREE from 'three';
import { globalUniforms } from './materials.js';

/**
 * Faint sunbeams falling from the glass dome: a handful of soft, wide bands along the sun's
 * direction, seen as haze in the air rather than as light sources. Each band is one quad that
 * turns about its own axis to face the camera; the shader fades it across its width, at both
 * ends, where the camera looks along it and where the camera stands inside it, so it never shows
 * an edge. Additive and very low (far under the bloom threshold): no glints, no glow.
 *
 * Seen only against the hall: where the eye looks on through the beam into the sky (out of the `opening`,
 * the foot of the dome), a lighter band across the clouds would give the quad away, so there it fades out.
 *
 * Added after the environment bake, so the reflections do not pick the beams up.
 */
export function buildShafts({ sunDir, opening, domeY = 8.2, floorY = 0.0, radius = 6.4, count = 7, seed = 5, strength = 0.14 }) {
  const axis = sunDir.clone().normalize().negate(); // the way the light travels, downwards
  const len = (domeY - floorY) / -axis.y;
  // offset so the beams land around the deck, not only past it
  const shift = axis.clone().multiplyScalar(len * 0.5);
  let a = seed >>> 0;
  const rnd = () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

  const pos = [], par = [], shp = [], idx = [];
  for (let i = 0; i < count; i++) {
    // spread over the dome opening, a little denser towards the middle
    const ang = (i / count) * Math.PI * 2 + rnd() * 0.6, r = radius * Math.sqrt(0.15 + 0.85 * rnd());
    const top = new THREE.Vector3(Math.cos(ang) * r - shift.x, domeY, Math.sin(ang) * r - shift.z);
    const width = 0.9 + rnd() * 1.4;
    for (const [s, t] of [[-1, 0], [1, 0], [1, 1], [-1, 1]]) {
      pos.push(top.x, top.y, top.z);
      par.push(s, t);
      shp.push(width, len, rnd() * 10);
    }
    const b = i * 4;
    idx.push(b, b + 1, b + 2, b, b + 2, b + 3);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aParam', new THREE.Float32BufferAttribute(par, 2));
  g.setAttribute('aShape', new THREE.Float32BufferAttribute(shp, 3));
  g.setIndex(idx);

  const material = new THREE.ShaderMaterial({
    uniforms: {
      uAxis: { value: axis },
      uColor: { value: new THREE.Color(1.0, 0.9, 0.76) },
      uStrength: { value: strength },
      uTime: globalUniforms.uTime,
      uOpening: { value: new THREE.Vector2(opening.radius, opening.y) },
    },
    vertexShader: /* glsl */ `
      attribute vec2 aParam;
      attribute vec3 aShape;
      uniform vec3 uAxis;
      varying vec2 vParam;
      varying float vSeed, vFacing, vCamDist, vAlong;
      varying vec3 vPos;
      void main() {
        vec3 c = position + uAxis * (aParam.y * aShape.y);
        vec3 toCam = cameraPosition - c;
        vec3 side = normalize(cross(uAxis, toCam));
        vec3 p = c + side * aParam.x * aShape.x * 0.5;
        vParam = aParam;
        vPos = p;
        vSeed = aShape.z;
        vAlong = aParam.y * aShape.y;
        // looking along a beam it is all depth and no width: fade it out
        vFacing = 1.0 - abs(dot(uAxis, normalize(toCam)));
        vCamDist = length(cameraPosition - p);
        gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      uniform float uStrength, uTime;
      uniform vec2 uOpening;
      varying vec3 vPos;
      varying vec2 vParam;
      varying float vSeed, vFacing, vCamDist, vAlong;
      float h(float x) { return fract(sin(x * 127.1) * 43758.5453); }
      float n1(float x) { float i = floor(x), f = fract(x); return mix(h(i), h(i + 1.0), f * f * (3.0 - 2.0 * f)); }
      void main() {
        float s = vParam.x, t = vParam.y;
        float across = exp(-s * s * 3.2);
        // brightest under the glass, gone well before the floor, so no beam ends on the stone
        float along = smoothstep(0.0, 0.18, t) * (1.0 - smoothstep(0.35, 0.92, t));
        // a few soft streaks inside the band (the dome's ribs and panes), drifting very slowly
        float streak = 0.65 + 0.35 * n1(s * 3.1 + vSeed + uTime * 0.015) * n1(vAlong * 0.35 + vSeed * 3.0);
        float view = smoothstep(0.05, 0.5, vFacing) * smoothstep(1.2, 4.5, vCamDist);
        vec3 ray = vPos - cameraPosition;
        if (ray.y > 0.0) {
          // where this line of sight passes the foot of the dome: inside the opening lies the sky
          vec2 out2 = cameraPosition.xz + ray.xz * ((uOpening.y - cameraPosition.y) / ray.y);
          view *= smoothstep(uOpening.x - 0.1, uOpening.x + 2.4, length(out2));
        }
        float a = uStrength * across * along * streak * view;
        gl_FragColor = vec4(uColor * a, 0.0);
      }`,
    transparent: true,
    depthWrite: false,
    // add colour, leave alpha alone (the post passes read it)
    blending: THREE.CustomBlending,
    blendEquation: THREE.AddEquation,
    blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
    blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
    fog: false,
  });
  const mesh = new THREE.Mesh(g, material);
  mesh.name = 'sun-shafts';
  mesh.frustumCulled = false;
  mesh.renderOrder = 2;
  return mesh;
}
