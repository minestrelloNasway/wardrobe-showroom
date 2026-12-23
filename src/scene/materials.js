import * as THREE from 'three';
import { pbrSet } from '../core/assets.js';

/**
 * Shared PBR materials. Colour maps are Poly Haven CC0 scans (see scripts/fetch-polyhaven.sh);
 * ARM textures pack AO (R), roughness (G), metalness (B).
 */

// Shared uniforms (time for wind / glass glints)
export const globalUniforms = {
  uTime: { value: 0 },
};

const NOISE_GLSL = /* glsl */ `
float hash12(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * .1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float vnoise(vec2 p){ vec2 i = floor(p), f = fract(p); vec2 u = f*f*(3.0-2.0*f);
  return mix(mix(hash12(i), hash12(i+vec2(1,0)), u.x), mix(hash12(i+vec2(0,1)), hash12(i+vec2(1,1)), u.x), u.y); }
float fbm2(vec2 p){ return vnoise(p)*0.65 + vnoise(p*2.13+7.1)*0.35; }
`;

/**
 * The travertine map holds 13 slabs in four running-bond rows (pixel rectangles of the 2048 map,
 * y down, found from its joints; the first row wraps over the top edge). Each slab instance gets
 * its own random value, the same over the whole slab and different in every repeat of the map,
 * so neighbouring slabs differ a little in tone like real stone, and the 2.4 m repeat stops showing.
 */
const TRAVERTINE_SLABS_GLSL = /* glsl */ `
const vec4 TRAV_SLABS[13] = vec4[13](
  vec4(39.0, 700.0, -6.0, 424.0), vec4(700.0, 1325.0, -6.0, 424.0), vec4(1325.0, 2087.0, -6.0, 424.0),
  vec4(123.0, 950.0, 424.0, 911.0), vec4(950.0, 1420.0, 424.0, 911.0), vec4(1420.0, 2171.0, 424.0, 911.0),
  vec4(627.0, 1210.0, 911.0, 1397.0), vec4(1210.0, 1872.0, 911.0, 1397.0), vec4(1872.0, 2675.0, 911.0, 1397.0),
  vec4(133.0, 642.0, 1397.0, 2042.0), vec4(642.0, 1159.0, 1397.0, 2042.0), vec4(1159.0, 1672.0, 1397.0, 2042.0),
  vec4(1672.0, 2181.0, 1397.0, 2042.0));
float travSlab(vec2 uv) {
  vec2 n = floor(uv), f = uv - n;
  vec2 p = vec2(f.x, 1.0 - f.y) * 2048.0;
  for (int i = 0; i < 13; i++) {
    vec4 t = TRAV_SLABS[i];
    vec2 sz = t.yw - t.xz;
    vec2 d = mod(p - t.xz, 2048.0);
    if (d.x < sz.x && d.y < sz.y) {
      // the slab's centre, counted from this pixel's own repeat: identical for all of its pixels
      vec2 c = p - d + sz * 0.5;
      vec2 cell = n + vec2(floor(c.x / 2048.0), -floor(c.y / 2048.0));
      return hash12(cell * 1.731 + vec2(float(i) * 7.13, float(i) * 3.37) + 11.0);
    }
  }
  return 0.5;
}
`;

/** Slab-to-slab tone of the travertine (see TRAVERTINE_SLABS_GLSL); `amount` is the lightness spread. */
export function addSlabVariation(material, { amount = 0.09 } = {}) {
  return patchShader(material, `slabs${amount}`, (shader) => {
    shader.fragmentShader = shader.fragmentShader
      // after every other patch's helpers, since it calls hash12
      .replace('void main() {', `${shader.fragmentShader.includes('float hash12(') ? '' : NOISE_GLSL}\n${TRAVERTINE_SLABS_GLSL}\nvoid main() {`)
      .replace('#include <map_fragment>', `#include <map_fragment>
        float slabR = travSlab(vMapUv);
        { float r2 = fract(slabR * 7.31 + 0.27);
          diffuseColor.rgb *= 1.0 + (slabR - 0.5) * ${amount.toFixed(3)};
          diffuseColor.rgb *= vec3(1.0 + (r2 - 0.5) * 0.035, 1.0, 1.0 - (r2 - 0.5) * 0.045); }`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
        roughnessFactor *= 1.0 + (slabR - 0.5) * 0.16;`);
  });
}

/**
 * Breaks up visible texture tiling on large surfaces with a low-frequency world-space tint.
 */
export function addMacroVariation(material, { scale = 0.12, amount = 0.1, desat = 0.0 } = {}) {
  const prev = material.onBeforeCompile;
  material.onBeforeCompile = (shader, r) => {
    prev?.(shader, r);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vMacroPos;')
      .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nvMacroPos = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vMacroPos;\n${NOISE_GLSL}`)
      .replace('#include <map_fragment>', `#include <map_fragment>
        { float n = fbm2(vMacroPos.xz * ${scale.toFixed(4)} + vMacroPos.y * 0.07);
          diffuseColor.rgb *= 1.0 + (n - 0.5) * ${(amount * 2).toFixed(4)};
          float l = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(l), ${desat.toFixed(3)}); }`);
  };
  material.customProgramCacheKey = () => `macro${scale}${amount}${desat}`;
  return material;
}

/** The picture's colour drawn towards grey, as addMacroVariation does, without its noise. */
function desaturated(material, amount) {
  return patchShader(material, `desat${amount}`, (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace('#include <map_fragment>', `#include <map_fragment>
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114))), ${amount.toFixed(3)});`);
  });
}

function standardFromSet(set, params = {}) {
  const m = new THREE.MeshStandardMaterial({
    map: set.map,
    normalMap: set.normalMap,
    roughnessMap: set.arm,
    aoMap: set.arm,
    aoMapIntensity: 0.6,
    metalness: 0,
    ...params,
  });
  return m;
}

export function createMaterials() {
  const travertine = pbrSet('travertine');
  const limestone = pbrSet('limestone');
  const plaster = pbrSet('plaster');
  const oak = pbrSet('oak');
  const bark = pbrSet('bark');
  const mulch = pbrSet('mulch');

  const M = {};

  // Honed travertine floor: soft sheen, macro variation to hide tiling.
  M.floor = addMacroVariation(standardFromSet(travertine, {
    roughness: 0.6, normalScale: new THREE.Vector2(0.5, 0.5), color: new THREE.Color(1.06, 1.05, 1.03), envMapIntensity: 1.0,
  }), { scale: 0.09, amount: 0.07, desat: 0.38 });
  addSlabVariation(M.floor, { amount: 0.09 });

  // Same stone for cladding blocks (walls, planter rims, benches)
  M.stone = addMacroVariation(standardFromSet(travertine, {
    roughness: 0.85, normalScale: new THREE.Vector2(0.8, 0.8), color: new THREE.Color(1.08, 1.07, 1.05),
  }), { scale: 0.2, amount: 0.06, desat: 0.35 });
  addSlabVariation(M.stone, { amount: 0.07 });

  // ... and for the shoe wall, close to the eye and large in the picture: its pieces carry slab tone, wall wash
  // and hidden light in their vertices (see shoeWall.js), so nothing of that is worked out per pixel
  M.stoneBaked = desaturated(standardFromSet(travertine, {
    roughness: 0.8, roughnessMap: null, aoMap: null, normalScale: new THREE.Vector2(0.8, 0.8), color: new THREE.Color(1.055, 1.045, 1.025),
  }), 0.45);

  // smooth honed limestone, no joints: turned/cast pieces (planters, podium drums)
  M.stoneSmooth = addMacroVariation(new THREE.MeshStandardMaterial({
    color: new THREE.Color(0.8, 0.745, 0.67), roughness: 0.7, normalMap: plaster.normalMap, normalScale: new THREE.Vector2(0.35, 0.35),
  }), { scale: 2.4, amount: 0.07, desat: 0.15 });

  M.limestone = standardFromSet(limestone, { roughness: 0.95, color: new THREE.Color(1.03, 1.01, 0.98) });

  M.plaster = addMacroVariation(new THREE.MeshStandardMaterial({
    color: new THREE.Color(0.93, 0.9, 0.86), roughness: 0.92, normalMap: plaster.normalMap, normalScale: new THREE.Vector2(0.25, 0.25),
  }), { scale: 0.35, amount: 0.035 });

  M.oak = addMacroVariation(standardFromSet(oak, { roughness: 0.7, color: new THREE.Color(0.97, 0.89, 0.8), normalScale: new THREE.Vector2(0.6, 0.6) }), { scale: 0.5, amount: 0.03, desat: 0.3 });
  M.oakDeck = addMacroVariation(standardFromSet(oak, {
    roughness: 0.68, color: new THREE.Color(0.98, 0.9, 0.82), normalScale: new THREE.Vector2(0.7, 0.7),
  }), { scale: 0.35, amount: 0.05, desat: 0.35 });
  M.oakDeck.aoMap = null; // veneer pores read as dots at deck scale

  M.bark = standardFromSet(bark, { roughness: 0.95, color: new THREE.Color(0.92, 0.9, 0.86) });
  M.mulch = standardFromSet(mulch, { roughness: 1, color: new THREE.Color(0.72, 0.64, 0.56), aoMapIntensity: 0.9 });

  // Champagne bronze, matte-satin
  M.bronze = new THREE.MeshStandardMaterial({ color: 0xb59a77, metalness: 1, roughness: 0.38 });
  M.darkBronze = new THREE.MeshStandardMaterial({ color: 0x5e5246, metalness: 1, roughness: 0.42 });
  // Powder-coated warm white steel (dome ribs, mullions)
  M.steel = new THREE.MeshStandardMaterial({ color: 0xf1eee9, metalness: 0.1, roughness: 0.45 });
  M.shadowGap = new THREE.MeshStandardMaterial({ color: 0x2a2622, roughness: 0.9 });
  // the oak slat wall: its own slats and backing, which ease towards their mixed tone where the
  // 9 cm pitch shrinks to a few pixels (far away, or seen along the wall) instead of beating into moire
  M.oakSlat = withSlatFade(addMacroVariation(standardFromSet(oak, { roughness: 0.7, color: new THREE.Color(0.97, 0.89, 0.8), normalScale: new THREE.Vector2(0.6, 0.6) }), { scale: 0.5, amount: 0.03, desat: 0.3 }),
    { pitch: 0.09, toward: [0.0232, 0.0194, 0.016], share: 0.7 }); // towards the dark gap
  M.slatGap = withSlatFade(new THREE.MeshStandardMaterial({ color: 0x2a2622, roughness: 0.9 }),
    { pitch: 0.09, toward: [0.348, 0.1877, 0.0776], share: 0.3 }); // towards the oak's mean colour
  M.deckReveal = new THREE.MeshStandardMaterial({ color: 0x5b5046, roughness: 0.95 });
  // the floor of the gaps between deck boards, just under their tops: dark where a gap is wider than
  // a couple of pixels, the boards' own tone where it is thinner (then a dark gap only breaks into dots)
  M.deckGap = withSlatFade(new THREE.MeshStandardMaterial({ name: 'deckGap', color: 0x3a2f26, roughness: 0.92 }),
    { pitch: 0.033, toward: [0.29, 0.165, 0.072], share: 0 });
  // take the sun's shadow as the board tops do: the shadow map cannot resolve an 8 mm gap and would
  // put every gap in shade, dark dots again
  patchShader(M.deckGap, 'gapShadowLift', (shader) => {
    shader.vertexShader = shader.vertexShader.replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nworldPosition.y += 0.008;');
  });

  // Neon / LED light lines: unlit warm white, picked up by bloom.
  M.neon = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.0, 0.66, 0.36).multiplyScalar(3.4), fog: false, side: THREE.DoubleSide });
  M.neonSoft = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.0, 0.7, 0.42).multiplyScalar(2.2), side: THREE.DoubleSide });
  M.downlight = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.0, 0.9, 0.78).multiplyScalar(6.0) });

  M.glass = createGlassMaterial();
  M.balustradeGlass = createGlassMaterial({ base: 0.07, tint: 0xdfe9e6 });
  M.reeded = createReededGlassMaterial();
  return M;
}

/**
 * Thin architectural glass: outputs the environment reflection with alpha = Fresnel,
 * so what shows through (sky, room) is blended physically. Adds a slow, faint glint sweep.
 */
export function createGlassMaterial({ base = 0.045, tint = 0xe8f0f2, glint = 1 } = {}) {
  const m = new THREE.MeshStandardMaterial({
    color: tint, metalness: 1, roughness: 0.04, transparent: true, depthWrite: false, side: THREE.DoubleSide, envMapIntensity: 1.0,
  });
  m.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = globalUniforms.uTime;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vGWorld;')
      .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nvGWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uTime;\nvarying vec3 vGWorld;')
      .replace('#include <opaque_fragment>', `
        float NdV = abs(dot(normalize(normal), normalize(vViewPosition)));
        float F = ${base.toFixed(3)} + (1.0 - ${base.toFixed(3)}) * pow(1.0 - NdV, 5.0);
        // slow diagonal glint band drifting across the panes
        float band = sin(dot(vGWorld, vec3(0.21, 0.13, 0.17)) * 1.7 - uTime * 0.18);
        float glint = smoothstep(0.985, 1.0, band) * ${(0.35 * glint).toFixed(3)};
        outgoingLight += vec3(1.0, 0.97, 0.92) * glint;
        diffuseColor.a = clamp(F + glint * 0.5, 0.0, 1.0);
        #include <opaque_fragment>`);
  };
  m.customProgramCacheKey = () => `glass${base}${glint}`;
  return m;
}

/** Reeded (fluted) glass storefront glowing warmly from behind. Flutes are a procedural normal. */
function createReededGlassMaterial() {
  const m = new THREE.MeshStandardMaterial({
    color: 0x6f675e, metalness: 0, roughness: 0.16, emissive: new THREE.Color(1.0, 0.74, 0.48), emissiveIntensity: 1.25,
  });
  m.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <color_fragment>', '// vertex colour drives emission only')
      // The flutes are ~3 cm apart: from a few metres away one is narrower than a pixel and an
      // unfiltered stripe pattern beats against the pixel grid (moire that crawls as the camera
      // moves). fwidth tells how many flutes fall in one pixel; the ribs fade to their average
      // before that happens, so near glass shows the flutes and far glass is calm.
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
        float fluteX = vUv.x * 110.0;
        float fluteAmp = 1.0 - smoothstep(0.1, 0.4, fwidth(fluteX));
        { float s = cos(fluteX * 6.2831853) * fluteAmp;
          vec3 t = normalize(cross(vec3(0.0,1.0,0.0), normal) + 1e-4);
          normal = normalize(normal + t * s * 0.35); }`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        { float rib = 0.89 - 0.15 * cos(fluteX * 6.2831853) * fluteAmp;
          // light falls off towards the floor and the frame, brightest under the (hidden) ceiling spots
          float v = smoothstep(0.0, 0.5, vUv.y) * (0.55 + 0.45 * smoothstep(1.0, 0.55, vUv.y));
          float pool = 0.35 + 0.65 * exp(-pow((vUv.x - 0.5) * 2.2, 2.0));
          // soft silhouettes of garments and shelves seen through the flutes
          float seed = vColor.g * 17.0;
          float sil = 0.0;
          for (int k = 0; k < 4; k++) {
            float cx = fract(seed * 0.37 + float(k) * 0.29) * 0.8 + 0.1;
            float w = 0.05 + 0.05 * fract(seed + float(k) * 0.61);
            float top = 0.55 + 0.25 * fract(seed * 1.7 + float(k) * 0.43);
            float xs = smoothstep(w, w * 0.25, abs(vUv.x - cx));
            float ys = smoothstep(top, top - 0.08, vUv.y) * smoothstep(0.12, 0.22, vUv.y);
            sil = max(sil, xs * ys);
          }
          float shelf = smoothstep(0.012, 0.0, abs(vUv.y - 0.78)) * 0.6;
          float k = rib * v * pool * (1.0 - 0.55 * sil) * (1.0 - shelf) * vColor.r;
          totalEmissiveRadiance *= k;
          totalEmissiveRadiance = mix(totalEmissiveRadiance, totalEmissiveRadiance * vec3(1.0, 0.86, 0.7), 1.0 - v); }`);
  };
  m.vertexColors = true;
  m.defines = { USE_UV: '' };
  m.customProgramCacheKey = () => 'reeded';
  return m;
}

/**
 * Slats over a gap, faded by screen density: `fwidth` of the world position gives metres per pixel,
 * so `perPx` is how many slat pitches one pixel spans. Up close nothing changes; from ~8 px per
 * pitch down to ~2.5 the colour slides to mix(toward, own, share), the tone slats and gaps blend to.
 */
function withSlatFade(material, { pitch, toward, share }) {
  const v = `vec3(${toward.map((c) => c.toFixed(4)).join(', ')})`;
  return patchShader(material, `slat${pitch}${share}`, (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vSlatPos;')
      .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nvSlatPos = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vSlatPos;')
      .replace('#include <map_fragment>', `#include <map_fragment>
        { float perPx = length(fwidth(vSlatPos)) / ${pitch.toFixed(3)};
          float k = smoothstep(0.12, 0.4, perPx);
          diffuseColor.rgb = mix(diffuseColor.rgb, mix(${v}, diffuseColor.rgb, ${share.toFixed(2)}), k); }`);
  });
}

/**
 * Chains an onBeforeCompile patch onto a material, keeping earlier patches and building a
 * program cache key from every patch applied (patched closures all stringify the same).
 */
export function patchShader(material, key, fn) {
  const prev = material.onBeforeCompile;
  const ud = material.userData;
  if (!ud.shaderKeys) {
    ud.shaderKeys = [];
    ud.baseKeyFn = Object.prototype.hasOwnProperty.call(material, 'customProgramCacheKey') ? material.customProgramCacheKey : null;
  }
  ud.shaderKeys.push(key);
  material.onBeforeCompile = (shader, renderer) => { prev?.call(material, shader, renderer); fn(shader, renderer); };
  material.customProgramCacheKey = () => (ud.baseKeyFn ? ud.baseKeyFn.call(material) : '') + ud.shaderKeys.join('|');
  return material;
}
