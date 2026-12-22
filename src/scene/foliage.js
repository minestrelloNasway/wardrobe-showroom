import * as THREE from 'three';
import { loadTexture } from '../core/assets.js';
import { globalUniforms, patchShader } from './materials.js';

/** Shared uniforms for foliage: sun direction in view space (for back-light translucency). */
export const foliageUniforms = {
  uSunView: { value: new THREE.Vector3(0, 1, 0) },
  uWind: { value: 1 },
  // leaves dissolve between these view distances (m) so a crown never blocks the view; set per mode in main.js
  uNearFade: { value: new THREE.Vector2(1.2, 3.0) },
  // the look being approached or inspected, in view space (w: 0..1 strength): leaves between the
  // eye and the figure dissolve too, so a hanging branch never hides the outfit
  uFocus: { value: new THREE.Vector4(0, 0, -3, 0) },
};

/** Dissolve near the lens and in the line of sight to the focused look (stable stipple, no sorting). */
const SIGHT_GLSL = /* glsl */ `
        {
          // near-camera dissolve: a stable stipple (interleaved gradient noise) thins the leaves out smoothly
          float nf = smoothstep(uNearFade.x, uNearFade.y, length(vViewPosition));
          if (uFocus.w > 0.0) {
            // a cone from the eye to the figure, wide as the shoulders and tall as the figure at its end
            vec3 P = -vViewPosition;
            float t = dot(P, uFocus.xyz) / dot(uFocus.xyz, uFocus.xyz);
            vec3 off = P - clamp(t, 0.0, 1.0) * uFocus.xyz;
            float tc = clamp(t, 0.0, 1.0);
            vec2 e = vec2(length(vec2(off.x, off.z)) / (0.04 + 0.55 * tc), abs(off.y) / (0.06 + 1.2 * tc));
            float inside = (1.0 - smoothstep(0.9, 1.02, length(e))) * (1.0 - smoothstep(0.82, 0.96, t));
            nf = min(nf, 1.0 - inside * uFocus.w);
          }
          float ign = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
          if (ign >= nf) discard;
        }
`;

const WIND_GLSL = /* glsl */ `
uniform float uTime;
uniform float uWind;
vec3 windOffset(vec3 wp, float flex) {
  float t = uTime;
  float gust = 0.55 + 0.45 * sin(t * 0.31 + wp.x * 0.09 + wp.z * 0.05);
  float sway = sin(t * 1.15 + wp.x * 0.55 + wp.z * 0.37) + 0.45 * sin(t * 2.3 + wp.y * 1.4 + wp.x * 0.9);
  float flutter = sin(t * 6.3 + dot(wp, vec3(7.1, 5.3, 6.7))) * 0.35;
  vec3 dir = vec3(0.86, 0.0, 0.5);
  return (dir * (sway * gust * 0.022 + flutter * 0.006) + vec3(0.0, flutter * 0.008, 0.0)) * flex * uWind;
}
`;

/**
 * Adds a gentle indoor sway (air-conditioning draught, not a storm) and leaf translucency.
 * flex comes from the `aFlex` attribute when present, otherwise from local height / heightRef.
 */
export function addFoliageShading(material, { flexAttr = false, heightRef = 1, translucency = 0.55, amp = 1 } = {}) {
  const prev = material.onBeforeCompile;
  material.onBeforeCompile = (shader, r) => {
    prev?.(shader, r);
    shader.uniforms.uTime = globalUniforms.uTime;
    shader.uniforms.uWind = foliageUniforms.uWind;
    shader.uniforms.uSunView = foliageUniforms.uSunView;
    shader.uniforms.uNearFade = foliageUniforms.uNearFade;
    shader.uniforms.uFocus = foliageUniforms.uFocus;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${WIND_GLSL}\n${flexAttr ? 'attribute float aFlex;' : ''}`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        {
          float flex = ${flexAttr ? 'aFlex' : `clamp(position.y / ${heightRef.toFixed(3)}, 0.0, 1.0)`};
          flex *= flex;
          mat4 m4 = modelMatrix;
#ifdef USE_INSTANCING
          m4 = modelMatrix * instanceMatrix;
#endif
          vec4 wp0 = m4 * vec4(transformed, 1.0);
          vec3 off = windOffset(wp0.xyz, flex * ${amp.toFixed(3)});
          // world offset -> local (rotation only; scale error is negligible for centimetre offsets)
          transformed += transpose(mat3(m4)) * off;
        }`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform vec3 uSunView;\nuniform vec2 uNearFade;\nuniform vec4 uFocus;')
      .replace('#include <alphatest_fragment>', `
        ${SIGHT_GLSL}
        #ifdef USE_MAP
        {
          // counted in the texels of the 1K atlas: «Ultra» has a 2K one, and its crowns must not come out fuller
          vec2 tuv = vMapUv * vec2(min(textureSize(map, 0), 1024));
          vec2 dx = dFdx(tuv), dy = dFdy(tuv);
          float lod = 0.5 * log2(max(dot(dx, dx), dot(dy, dy)));
          diffuseColor.a *= 1.0 + max(lod, 0.0) * 0.32;
        }
        #endif
        #include <alphatest_fragment>`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        {
          vec3 V = normalize(vViewPosition);
          float back = pow(clamp(dot(-V, uSunView), 0.0, 1.0), 3.0);
          // soft subsurface fill keeps shaded leaves alive, back-light makes them glow when looking towards the dome
          totalEmissiveRadiance += diffuseColor.rgb * vec3(1.0, 1.0, 0.75) * (0.08 + back * ${translucency.toFixed(3)});
        }`);
  };
  const key = material.customProgramCacheKey?.() ?? '';
  material.customProgramCacheKey = () => `fol${flexAttr}${heightRef}${translucency}${amp}${key}`;
  return material;
}

/** The same dissolve for the trees' wood: bare twigs must not stay hanging in front of a look. */
export function addSightFade(material) {
  const prev = material.onBeforeCompile;
  material.onBeforeCompile = (shader, r) => {
    prev?.(shader, r);
    shader.uniforms.uNearFade = foliageUniforms.uNearFade;
    shader.uniforms.uFocus = foliageUniforms.uFocus;
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform vec2 uNearFade;\nuniform vec4 uFocus;')
      .replace('#include <alphatest_fragment>', `${SIGHT_GLSL.replace('uNearFade.x, uNearFade.y', 'uNearFade.x * 0.5, uNearFade.y * 0.5')}\n#include <alphatest_fragment>`);
  };
  // (wood only fades much closer than leaves: a trunk melting a metre away would look wrong)
  const key = material.customProgramCacheKey?.() ?? '';
  material.customProgramCacheKey = () => `sight${key}`;
  return material;
}

export function createFoliageMaterials() {
  const map = loadTexture('assets/tex/foliage_diff.webp', { srgb: true, wrap: THREE.ClampToEdgeWrapping });
  const normalMap = loadTexture('assets/tex/foliage_nor.webp', { wrap: THREE.ClampToEdgeWrapping });
  const leaves = new THREE.MeshStandardMaterial({
    map, normalMap, normalScale: new THREE.Vector2(0.8, 0.8), alphaTest: 0.45, side: THREE.DoubleSide,
    roughness: 0.55, metalness: 0, envMapIntensity: 0.8,
  });
  addFoliageShading(leaves, { flexAttr: true, translucency: 0.6 });
  // boxwood: denser, glossier, barely moves
  const boxwood = leaves.clone();
  boxwood.roughness = 0.42;
  // only the near side of a ball is drawn: along its outline the backs of the far cards, lit from inside the
  // shrub and then darkened again by the AO, made a black rim. Both sides still cast the shadow
  boxwood.side = THREE.FrontSide;
  boxwood.shadowSide = THREE.DoubleSide;
  addFoliageShading(boxwood, { flexAttr: true, translucency: 0.25, amp: 0.25 });
  // inside a ball, seen through its leaves and always in their shade: leaf green too, mottled leaf by leaf
  // (a near-black core used to show through as holes)
  const boxwoodCore = patchShader(new THREE.MeshStandardMaterial({ color: 0x46602f, roughness: 0.95, envMapIntensity: 0.6 }), 'leafcore', (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vCore;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvCore = position;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vCore;')
      .replace('#include <map_fragment>', `#include <map_fragment>
        { vec3 q = vCore * 95.0; q += 1.4 * sin(q.yzx * 0.63 + 1.7);
          float leaf = sin(q.x) * sin(q.y + 0.9) * sin(q.z + 2.1);
          diffuseColor.rgb *= 0.95 + 0.75 * leaf; }`);
  });
  return { leaves, boxwood, boxwoodCore };
}
