import * as THREE from 'three';
import { foliageUniforms } from './foliage.js';
import { patchShader } from './materials.js';

/** Near the lens the hall's leaves dissolve in a stable stipple (see foliage.js); this is that, but later while one is on foot. */
const DISSOLVE = /* glsl */`
        { vec2 band = uNearFade * (uNearFade.x > 0.6 ? 1.0 : 0.5);
          float d2 = dot(vViewPosition, vViewPosition);
          if (d2 < band.y * band.y && fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) >= smoothstep(band.x, band.y, sqrt(d2))) discard; }`;

/** The smaller mips thin a card's outline out: past level `from` it is filled up again. */
const fillOutline = ({ from, gain }) => /* glsl */`
        { vec2 tuv = vMapUv * vec2(textureSize(map, 0)), dx = dFdx(tuv), dy = dFdy(tuv);
          diffuseColor.a *= 1.0 + max(0.5 * log2(max(dot(dx, dx), dot(dy, dy))) - ${from.toFixed(1)}, 0.0) * ${gain.toFixed(2)}; }`;

/** Only the dissolve (and the outline's filling), for a material that keeps its full lighting. */
export const dissolveNear = (material, alphaFill = null) => patchShader(material, `dissolve${alphaFill ? 'fill' : ''}`, (shader) => {
  shader.uniforms.uNearFade = foliageUniforms.uNearFade;
  shader.fragmentShader = shader.fragmentShader.replace('#include <common>', '#include <common>\nuniform vec2 uNearFade;').replace('#include <alphatest_fragment>', `${alphaFill ? fillOutline(alphaFill) : ''}\n#include <alphatest_fragment>${DISSOLVE}`);
});

/**
 * For things that stand where the sun never comes (under the ceiling ring) and are many layers deep: the hall's
 * ambient light, the same environment and sky-and-floor light everything else gets, taken once per vertex instead
 * of the whole lighting per pixel. No highlights, no shadow lookups; the shade they stand in is the caller's.
 *
 * GLSL hooks, all optional: `pars` (both shaders), `vertex` (may change `worldN`, sets own varyings),
 * `albedo` (changes `diffuseColor`), `glow` (adds to `totalEmissiveRadiance`). `haze`: the share of the hall's haze it takes.
 */
export function ambientOnly(material, name, { attributes = '', pars = '', uv = '', vertex = '', project = '', albedo = '', glow = '', haze = 1, alphaFill = null, uniforms = {} } = {}) {
  material.userData.ambientOnly = true; // see StaticLight.attach()
  return patchShader(material, `ambient-${name}`, (shader) => {
    Object.assign(shader.uniforms, uniforms, { uNearFade: foliageUniforms.uNearFade });
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
        #if NUM_HEMI_LIGHTS > 0
        struct HemisphereLight { vec3 direction; vec3 skyColor; vec3 groundColor; };
        uniform HemisphereLight hemisphereLights[ NUM_HEMI_LIGHTS ];
        #endif
        #ifdef USE_ENVMAP
        uniform float envMapIntensity; uniform mat3 envMapRotation; uniform samplerCube envMap;
        #endif
        varying vec3 vAmbient;
        ${attributes}
        ${pars}`)
      .replace('#include <uv_vertex>', `#include <uv_vertex>\n${uv}`)
      .replace('#include <project_vertex>', project || '#include <project_vertex>')
      // no shadow is looked up, so no shadow coordinates either
      .replace('#include <shadowmap_pars_vertex>', '')
      .replace('#include <shadowmap_vertex>', `{
          vec3 worldN = inverseTransformDirection(transformedNormal, viewMatrix);
          ${vertex}
          vAmbient = vec3(0.0);
          #ifdef USE_ENVMAP
          vAmbient += textureLod(envMap, envMapRotation * worldN, 16.0).rgb * envMapIntensity; // the last, fully rough level
          #endif
          #if NUM_HEMI_LIGHTS > 0
          vAmbient += RECIPROCAL_PI * mix(hemisphereLights[0].groundColor, hemisphereLights[0].skyColor, 0.5 + 0.5 * dot((viewMatrix * vec4(worldN, 0.0)).xyz, hemisphereLights[0].direction));
          #endif
        }`);
    let f = shader.fragmentShader;
    for (const chunk of ['roughnessmap_fragment', 'metalnessmap_fragment', 'normal_fragment_begin', 'normal_fragment_maps', 'clearcoat_normal_fragment_begin', 'clearcoat_normal_fragment_maps', 'lights_physical_fragment', 'lights_fragment_begin', 'lights_fragment_maps', 'lights_fragment_end', 'aomap_fragment']) f = f.replace(`#include <${chunk}>`, '');
    if (haze !== 1) f = f.replace('#include <fog_fragment>', THREE.ShaderChunk.fog_fragment.replace('fogColor, fogFactor', `fogColor, fogFactor * ${haze.toFixed(2)}`));
    shader.fragmentShader = f
      .replace('#include <common>', `#include <common>\nuniform vec2 uNearFade; varying vec3 vAmbient;\n${pars}`)
      .replace('#include <alphatest_fragment>', `
        ${alphaFill ? fillOutline(alphaFill) : ''}
        #include <alphatest_fragment>${DISSOLVE}`)
      .replace('#include <emissivemap_fragment>', `${albedo}\n#include <emissivemap_fragment>\nreflectedLight.indirectDiffuse = diffuseColor.rgb * vAmbient;\n${glow}`);
  });
}
