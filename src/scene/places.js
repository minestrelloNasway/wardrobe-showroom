import * as THREE from 'three';
import { staticUniforms } from './staticLight.js';
import { Batch, planarUVxz } from './geo.js';
import { patchShader, addMacroVariation } from './materials.js';
import { loadGLTF, pbrSet } from '../core/assets.js';
import { accentLight } from './styles.js';
import { ATRIUM } from './atrium.js';
import { MAX_PLACES, groundAt } from './layout.js';

/**
 * Places for the looks, boutique style: a low wool rug (rounded rectangle, grey-beige, a touch
 * darker than the stone floor) with the figure standing on it. Light is the hall's own soft
 * daylight plus a barely-there warm accent from a small can under the ceiling ring, computed
 * analytically in the shaders (no extra scene lights). Places and their count come from config.json.
 */
export const PLACE = {
  RUG_W: 1.4, // across the figure's shoulders
  RUG_D: 1.0, // along its gaze
  RUG_CORNER: 0.14,
  RUG_T: 0.012,
  SPOT_Y: 6.5,
  AIM_Y: 1.0,
};

const N = MAX_PLACES;
export const spotUniforms = {
  uSpotCount: { value: 0 },
  uSpotPos: { value: Array.from({ length: N }, () => new THREE.Vector3()) },
  uSpotAxis: { value: Array.from({ length: N }, () => new THREE.Vector3(0, -1, 0)) },
  uSpotCol: { value: Array.from({ length: N }, () => new THREE.Color(0, 0, 0)) },
  uSpotCone: { value: Array.from({ length: N }, () => new THREE.Vector2(0.995, 0.98)) },
};

/** Adds the places' warm accents to a lit material, through its own PBR BRDF. */
export function withPlaceAccent(material) {
  return patchShader(material, 'placeaccent', (shader) => {
    Object.assign(shader.uniforms, spotUniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vSpotWorld;')
      .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nvSpotWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        uniform int uSpotCount;
        uniform vec3 uSpotPos[${N}]; uniform vec3 uSpotAxis[${N}]; uniform vec3 uSpotCol[${N}]; uniform vec2 uSpotCone[${N}];
        varying vec3 vSpotWorld;`)
      .replace('#include <lights_fragment_begin>', `#include <lights_fragment_begin>
        for (int k = 0; k < ${N}; k++) {
          if (k >= uSpotCount) break;
          vec3 Lw = uSpotPos[k] - vSpotWorld; float dist = length(Lw); Lw /= dist;
          float cone = smoothstep(uSpotCone[k].y, uSpotCone[k].x, dot(-Lw, uSpotAxis[k]));
          if (cone > 0.0) {
            IncidentLight spotL;
            spotL.direction = normalize((viewMatrix * vec4(Lw, 0.0)).xyz);
            spotL.color = uSpotCol[k] * (cone / (dist * dist));
            spotL.visible = true;
            RE_Direct(spotL, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight);
          }
        }`);
  });
}

/**
 * Soft contact shadow: a multiply-blended decal (ellipse or rounded rectangle) that darkens what is
 * under it towards the centre. Cheap grounding where AO alone is too faint; a little stronger while
 * the screen-space AO is off (uOccAmount), since it then grounds the figure by itself.
 */
export function contactShadow(w, d, { strength = 0.5, round = 1, falloff = 1.0 } = {}) {
  const g = new THREE.PlaneGeometry(w, d);
  g.rotateX(-Math.PI / 2);
  const m = new THREE.ShaderMaterial({
    uniforms: { uStrength: { value: strength }, uRound: { value: round }, uFall: { value: falloff }, uOccAmount: staticUniforms.uOccAmount },
    vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `uniform float uOccAmount; uniform float uStrength; uniform float uRound; uniform float uFall; varying vec2 vUv;
      void main(){
        vec2 p = abs(vUv * 2.0 - 1.0);
        float e = mix(max(p.x, p.y), length(p), uRound);       // rectangle <-> ellipse
        float a = pow(clamp(1.0 - e, 0.0, 1.0), 1.6 * uFall);
        gl_FragColor = vec4(vec3(1.0 - uStrength * (1.0 + 0.4 * uOccAmount) * a), 1.0);
      }`,
    transparent: true, depthWrite: false, blending: THREE.MultiplyBlending, premultipliedAlpha: true,
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
  });
  const mesh = new THREE.Mesh(g, m);
  mesh.renderOrder = 2;
  mesh.name = 'contact-shadow';
  return mesh;
}

/**
 * Where the accent can for a place hangs: under the ceiling ring (between the dome and the wall),
 * in front of the figure if possible, so it lights the front of the look.
 */
export function spotFor(place) {
  const rMin = ATRIUM.R_DRUM + 0.35, rMax = ATRIUM.R_WALL - 0.55;
  const dirs = [0, 0.45, -0.45, 0.9, -0.9, 1.4, -1.4].map((d) => place.facing + d);
  dirs.push(Math.atan2(place.x, place.z)); // straight out towards the wall
  for (const a of dirs) {
    const dx = Math.sin(a), dz = Math.cos(a);
    for (let d = 0.8; d <= 5.5; d += 0.1) {
      const x = place.x + dx * d, z = place.z + dz * d, r = Math.hypot(x, z);
      if (r >= rMin && r <= rMax) return new THREE.Vector3(x, PLACE.SPOT_Y, z);
    }
  }
  const a = Math.atan2(place.x, place.z);
  return new THREE.Vector3(Math.sin(a) * rMin, PLACE.SPOT_Y, Math.cos(a) * rMin);
}

/**
 * Wool pile seen edge-on catches the light along its fibres, so a real rug looks lighter at a low
 * angle, just as the stone around it gets lighter from its own gloss. Without this a matte rug turns
 * into a dark smudge from eye height in the walk, while from above it reads as the grey-beige rug.
 */
function withWoolSheen(material, { amount = 0.55, power = 4.0 } = {}) {
  return patchShader(material, 'woolsheen', (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace('#include <opaque_fragment>', `{
        float woolG = pow(1.0 - clamp(dot(nonPerturbedNormal, geometryViewDir), 0.0, 1.0), ${power.toFixed(1)});
        outgoingLight *= 1.0 + ${amount.toFixed(3)} * woolG * vec3(1.0, 0.985, 0.96);
      }
      #include <opaque_fragment>`);
  });
}

/** Rounded-rectangle rug with a soft rolled edge (bevel); UVs in metres. */
function rugGeometry() {
  const { RUG_W: w, RUG_D: d, RUG_CORNER: c, RUG_T: t } = PLACE;
  const bevel = 0.009;
  const hw = w / 2 - bevel, hd = d / 2 - bevel, r = c - bevel;
  const s = new THREE.Shape();
  s.moveTo(-hw + r, -hd);
  s.lineTo(hw - r, -hd); s.absarc(hw - r, -hd + r, r, -Math.PI / 2, 0, false);
  s.lineTo(hw, hd - r); s.absarc(hw - r, hd - r, r, 0, Math.PI / 2, false);
  s.lineTo(-hw + r, hd); s.absarc(-hw + r, hd - r, r, Math.PI / 2, Math.PI, false);
  s.lineTo(-hw, -hd + r); s.absarc(-hw + r, -hd + r, r, Math.PI, Math.PI * 1.5, false);
  const g = new THREE.ExtrudeGeometry(s, {
    depth: t - 2 * bevel * 0.55, bevelEnabled: true, bevelThickness: bevel * 0.55, bevelSize: bevel, bevelSegments: 4, curveSegments: 10,
  });
  g.rotateX(-Math.PI / 2);
  g.translate(0, bevel * 0.55, 0);
  planarUVxz(g, 0.42);
  g.computeVertexNormals();
  return g;
}

export async function buildPlaces(M, placesCfg) {
  const root = new THREE.Group();
  root.name = 'places';
  const P = PLACE;

  const wool = pbrSet('rug');
  const rugMat = withWoolSheen(withPlaceAccent(addMacroVariation(new THREE.MeshStandardMaterial({
    name: 'rug', map: wool.map, normalMap: wool.normalMap, normalScale: new THREE.Vector2(1.0, 1.0),
    // the baked wool colour is a touch dark under the dome; lift it to just below the travertine, warm grey-beige
    aoMap: wool.arm, aoMapIntensity: 0.6, color: new THREE.Color(1.16, 1.12, 1.06), roughness: 1, envMapIntensity: 0.85,
  }), { scale: 1.6, amount: 0.03, desat: 0.1 })));
  // matte, warm and light: a neutral stand-in until the scans arrive
  const mannequinMat = withPlaceAccent(new THREE.MeshStandardMaterial({
    name: 'mannequin', color: new THREE.Color(0.7, 0.655, 0.6), roughness: 0.88, metalness: 0, envMapIntensity: 0.6,
  }));

  let manGeo = null; const manXform = new THREE.Matrix4();
  try {
    const gltf = await loadGLTF('assets/models/mannequin.glb');
    gltf.scene.updateMatrixWorld(true);
    // positions are quantized (KHR_mesh_quantization): keep the node's dequantization transform
    gltf.scene.traverse((o) => { if (o.isMesh && !manGeo) { manGeo = o.geometry; manXform.copy(o.matrixWorld); } });
  } catch (e) {
    console.warn('mannequin model skipped, using a turned stand-in:', e);
  }
  if (!manGeo) { manGeo = standInFigure(); manXform.identity(); }

  const rugGeo = rugGeometry();
  const fixtures = new Batch(), lenses = new Batch();
  const can = new THREE.CylinderGeometry(0.06, 0.055, 0.17, 24);
  const lens = new THREE.CircleGeometry(0.04, 24);
  const stem = new THREE.CylinderGeometry(0.01, 0.01, 0.12, 8);

  const places = placesCfg.map((cfg, i) => {
    const floor = groundAt(cfg.x, cfg.z);
    const centre = new THREE.Vector3(cfg.x, floor, cfg.z);
    const group = new THREE.Group();
    group.name = `place-${i}`;
    group.position.copy(centre);
    group.rotation.y = cfg.facing;
    root.add(group);

    const rug = new THREE.Mesh(rugGeo, rugMat);
    rug.receiveShadow = true;
    rug.rotation.y = 0;
    group.add(rug);
    const rugShadow = contactShadow(P.RUG_W + 0.18, P.RUG_D + 0.18, { strength: 0.16, round: 0.3, falloff: 0.35 });
    rugShadow.position.y = 0.0015;
    group.add(rugShadow);

    // the figure turns on its own (the rug stays): mannequin or scan
    const turntable = new THREE.Group();
    turntable.name = `figure-${i}`;
    turntable.position.set(cfg.x, floor + P.RUG_T - 0.004, cfg.z);
    turntable.rotation.y = cfg.facing;
    const figure = new THREE.Group();
    figure.name = 'figure';
    const man = new THREE.Mesh(manGeo, mannequinMat);
    man.matrixAutoUpdate = false;
    man.matrix.copy(manXform);
    man.castShadow = true; man.receiveShadow = true;
    const feetShadow = contactShadow(0.46, 0.5, { strength: 0.42, falloff: 1.0 });
    feetShadow.position.set(0, 0.0045, 0.01);
    figure.add(man, feetShadow);
    const slot = new THREE.Group(); // scans go here; their floor patch sinks just under the rug top
    slot.name = 'slot';
    slot.position.y = -0.002;
    turntable.add(figure, slot);
    root.add(turntable);

    // accent can under the ceiling ring
    const sp = spotFor(cfg);
    const aim = new THREE.Vector3(cfg.x, floor + P.AIM_Y, cfg.z);
    const axis = aim.clone().sub(sp).normalize();
    spotUniforms.uSpotPos.value[i].copy(sp);
    spotUniforms.uSpotAxis.value[i].copy(axis);
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, -1, 0), axis);
    const base = new THREE.Matrix4().compose(sp, q, new THREE.Vector3(1, 1, 1));
    fixtures.add(M.darkBronze, can, base);
    const lm = base.clone().multiply(new THREE.Matrix4().makeTranslation(0, -0.086, 0)).multiply(new THREE.Matrix4().makeRotationX(Math.PI / 2));
    lenses.add(M.downlight, lens, lm);
    fixtures.add(M.darkBronze, stem, new THREE.Matrix4().makeTranslation(sp.x, sp.y + 0.11, sp.z));

    return {
      index: i, centre, facing: cfg.facing, group, rug, turntable, figure, slot,
      spin: 0, spinVel: 0, baseRotation: cfg.facing, styleKey: 'neutral', lookId: null,
    };
  });
  spotUniforms.uSpotCount.value = places.length;
  if (places.length) {
    root.add(fixtures.build({ name: 'place-fixtures' }));
    root.add(lenses.build({ name: 'place-lenses', castShadow: false, receiveShadow: false }));
  }
  return { root, places, materials: { rugMat, mannequinMat } };
}

/** Shows a look on a place (or leaves it empty): accent light by style, placeholder figure. */
export function setPlaceLook(place, look) {
  place.lookId = look?.id ?? null;
  place.styleKey = look?.styleKey ?? 'neutral';
  const L = accentLight(place.styleKey);
  spotUniforms.uSpotCol.value[place.index].copy(look ? L.spot : new THREE.Color(0, 0, 0));
  spotUniforms.uSpotCone.value[place.index].copy(L.cone);
  place.figure.visible = !!look; // a loaded scan hides it again (splats.js)
  place.spin = 0; place.spinVel = 0;
}

/** A smooth turned figure (dress-form like), only used if the mannequin model cannot be loaded. */
function standInFigure() {
  const prof = [
    [0.0, 0.0], [0.11, 0.0], [0.1, 0.06], [0.085, 0.45], [0.12, 0.85], [0.16, 0.95], [0.135, 1.08],
    [0.15, 1.3], [0.2, 1.42], [0.16, 1.47], [0.055, 1.5], [0.05, 1.56], [0.085, 1.62], [0.095, 1.7],
    [0.07, 1.78], [0.0, 1.8],
  ].map(([r, y]) => new THREE.Vector2(r, y));
  const g = new THREE.LatheGeometry(prof, 48);
  g.computeVertexNormals();
  return g;
}
