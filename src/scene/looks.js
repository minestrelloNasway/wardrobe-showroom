import * as THREE from 'three';
import { Batch, box, planarUVxz } from './geo.js';
import { PARK, podiumAngle } from './park.js';
import { patchShader, addMacroVariation } from './materials.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { normalizeAttributes } from './geo.js';
import { loadGLTF, pbrSet } from '../core/assets.js';
import { podiumLight } from './styles.js';

/**
 * Boutique, not exhibition: each look stands on a low round wool rug laid straight on the deck.
 * Two of the five have a quiet still life beside them (a low oak bench with a folded knit, a low
 * oak block with a pair of loafers). Light is the hall's own soft daylight plus a barely-there
 * warm accent from above, computed analytically in the shaders (no extra scene lights).
 */
export const LOOK = {
  R: 2.9, // distance of the looks from the middle of the deck
  RUG_R: 0.7,
  RUG_T: 0.012,
  get FLOOR() { return PARK.DECK_H; },
  get RUG_TOP() { return PARK.DECK_H + LOOK.RUG_T; },
  // accent lights: small cans under the inner edge of the ceiling ring, aimed at each figure
  SPOT_R: 8.6, SPOT_Y: 6.45, SPOT_OFF: 0.22, AIM_Y: 1.0,
};

export function lookCentre(i, y = 0) {
  const a = podiumAngle(i);
  return new THREE.Vector3(Math.sin(a) * LOOK.R, y, Math.cos(a) * LOOK.R);
}

export function spotPosition(i) {
  const a = podiumAngle(i) + LOOK.SPOT_OFF;
  return new THREE.Vector3(Math.sin(a) * LOOK.SPOT_R, LOOK.SPOT_Y, Math.cos(a) * LOOK.SPOT_R);
}

const N = PARK.PODIUMS;
export const spotUniforms = {
  uSpotCol: { value: Array.from({ length: N }, () => new THREE.Color()) },
  uSpotCone: { value: Array.from({ length: N }, () => new THREE.Vector2(0.995, 0.98)) },
};

/** Adds the warm accent of the nearest look to a lit material, through its own PBR BRDF. */
export function withLookAccent(material) {
  const P = LOOK;
  return patchShader(material, 'lookaccent', (shader) => {
    Object.assign(shader.uniforms, spotUniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vSpotWorld;')
      .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nvSpotWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        uniform vec3 uSpotCol[${N}]; uniform vec2 uSpotCone[${N}];
        varying vec3 vSpotWorld;`)
      .replace('#include <lights_fragment_begin>', `#include <lights_fragment_begin>
        {
          const float SEG = 6.2831853 / ${N.toFixed(1)};
          float kf = floor(atan(vSpotWorld.x, vSpotWorld.z) / SEG + 0.5);
          int k = int(mod(kf + ${N.toFixed(1)}, ${N.toFixed(1)}));
          float pa = kf * SEG;
          vec3 pc = vec3(sin(pa), 0.0, cos(pa)) * ${P.R.toFixed(3)};
          float sa = pa + ${P.SPOT_OFF.toFixed(3)};
          vec3 sp = vec3(sin(sa) * ${P.SPOT_R.toFixed(3)}, ${P.SPOT_Y.toFixed(3)}, cos(sa) * ${P.SPOT_R.toFixed(3)});
          vec3 axis = normalize(pc + vec3(0.0, ${P.AIM_Y.toFixed(3)}, 0.0) - sp);
          vec3 Lw = sp - vSpotWorld; float dist = length(Lw); Lw /= dist;
          float cone = smoothstep(uSpotCone[k].y, uSpotCone[k].x, dot(-Lw, axis));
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
 * under it towards the centre. Cheap grounding where AO alone is too faint.
 */
export function contactShadow(w, d, { strength = 0.5, round = 1, falloff = 1.0 } = {}) {
  const g = new THREE.PlaneGeometry(w, d);
  g.rotateX(-Math.PI / 2);
  const m = new THREE.ShaderMaterial({
    uniforms: { uStrength: { value: strength }, uRound: { value: round }, uFall: { value: falloff } },
    vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `uniform float uStrength; uniform float uRound; uniform float uFall; varying vec2 vUv;
      void main(){
        vec2 p = abs(vUv * 2.0 - 1.0);
        float e = mix(max(p.x, p.y), length(p), uRound);       // rectangle <-> ellipse
        float a = pow(clamp(1.0 - e, 0.0, 1.0), 1.6 * uFall);
        gl_FragColor = vec4(vec3(1.0 - uStrength * a), 1.0);
      }`,
    transparent: true, depthWrite: false, blending: THREE.MultiplyBlending, premultipliedAlpha: true,
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
  });
  const mesh = new THREE.Mesh(g, m);
  mesh.renderOrder = 2;
  mesh.name = 'contact-shadow';
  return mesh;
}

// solid oak furniture: the veneer scan spans ~1 m, which reads as plywood figure on small pieces
const OAK_TILE = 0.55;
/** Box UVs run the grain along y on the sides; a long slab wants it along its length (x). */
function grainAlongX(g) {
  const uv = g.attributes.uv;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getY(i), uv.getX(i));
  return g;
}

// which looks get a still life beside them (index -> kind); two of five, on purpose
const STILL_LIFE = { 0: 'loafers', 2: 'knit' };

export async function buildLooks(M) {
  const root = new THREE.Group();
  root.name = 'looks';
  const P = LOOK;
  const statics = new Batch();

  // ---- materials ----
  const wool = pbrSet('rug');
  const rugMat = withLookAccent(addMacroVariation(new THREE.MeshStandardMaterial({
    name: 'rug', map: wool.map, normalMap: wool.normalMap, normalScale: new THREE.Vector2(0.7, 0.7),
    aoMap: wool.arm, aoMapIntensity: 0.6,
    color: new THREE.Color(0.98, 0.94, 0.88), roughness: 1, envMapIntensity: 0.6,
  }), { scale: 1.6, amount: 0.035, desat: 0.2 }));
  // matte, warm and light: a neutral stand-in until the scans arrive
  const mannequinMat = withLookAccent(new THREE.MeshStandardMaterial({
    name: 'mannequin', color: new THREE.Color(0.7, 0.655, 0.6), roughness: 0.88, metalness: 0, envMapIntensity: 0.6,
  }));
  // same oak and tone as the deck, so the furniture reads as part of it
  const oakSet = pbrSet('oak');
  const oak = withLookAccent(addMacroVariation(new THREE.MeshStandardMaterial({
    name: 'oak-furniture', map: oakSet.map, normalMap: oakSet.normalMap, roughnessMap: oakSet.arm, normalScale: new THREE.Vector2(0.6, 0.6),
    color: new THREE.Color(0.98, 0.9, 0.82), roughness: 0.66, metalness: 0,
  }), { scale: 0.35, amount: 0.05, desat: 0.35 }));
  const leather = pbrSet('leather');
  const leatherMat = withLookAccent(new THREE.MeshStandardMaterial({
    name: 'leather', map: leather.map, normalMap: leather.normalMap, normalScale: new THREE.Vector2(0.5, 0.5), roughnessMap: leather.arm,
    color: new THREE.Color(1.0, 0.94, 0.9), roughness: 1, vertexColors: true, envMapIntensity: 0.8,
  }));
  const knit = pbrSet('knit');
  const knitMat = withLookAccent(new THREE.MeshStandardMaterial({
    name: 'knit', map: knit.map, normalMap: knit.normalMap, normalScale: new THREE.Vector2(1.1, 1.1), roughnessMap: knit.arm,
    color: new THREE.Color(0.8, 0.67, 0.5), roughness: 1, envMapIntensity: 0.55, // oatmeal / light camel
  }));
  const knitDarkMat = withLookAccent(new THREE.MeshStandardMaterial({
    name: 'knit-dark', map: knit.map, normalMap: knit.normalMap, normalScale: new THREE.Vector2(0.9, 0.9), roughnessMap: knit.arm,
    color: new THREE.Color(0.36, 0.34, 0.32), roughness: 1, envMapIntensity: 0.5, // warm charcoal, folded underneath
  }));

  const [mannequinGltf, loaferGltf, sweaterGltf] = await Promise.all([
    loadGLTF('assets/models/mannequin.glb'),
    loadGLTF('assets/models/loafer.glb'),
    loadGLTF('assets/models/sweater.glb'),
  ]);
  const firstMesh = (gltf) => {
    gltf.scene.updateMatrixWorld(true);
    let found = null;
    gltf.scene.traverse((o) => { if (o.isMesh && !found) found = o; });
    // positions are quantized (KHR_mesh_quantization): keep the node's dequantization transform
    return { geometry: found.geometry, xform: found.matrixWorld.clone() };
  };
  const mannequin = firstMesh(mannequinGltf), loafer = firstMesh(loaferGltf), sweater = firstMesh(sweaterGltf);

  // ---- shared geometry ----
  // rug: flat top with a soft rolled edge (profile runs bottom-outer -> top-inner so lathe normals face out/up)
  const rugGeo = (() => {
    const t = P.RUG_T, r = P.RUG_R, e = 0.02;
    const prof = [];
    for (let s = 0; s <= 10; s++) {
      const th = (s / 10) * Math.PI * 0.5;
      prof.push(new THREE.Vector2(r - e + e * Math.cos(th), t * Math.sin(th)));
    }
    const edge = new THREE.LatheGeometry(prof, 160);
    const top = new THREE.CircleGeometry(r - e, 160);
    top.rotateX(-Math.PI / 2); top.translate(0, t, 0);
    const g = mergeGeometries([normalizeAttributes(edge), normalizeAttributes(top)]);
    planarUVxz(g, 0.45);
    g.computeBoundingSphere();
    return g;
  })();

  const looks = [];
  for (let i = 0; i < N; i++) {
    const a = podiumAngle(i);
    const c = lookCentre(i);
    const rug = new THREE.Mesh(rugGeo, rugMat);
    rug.position.set(c.x, P.FLOOR, c.z);
    rug.rotation.y = a * 1.7; // texture orientation varies
    rug.receiveShadow = true;
    root.add(rug);
    // a faint shadow line where the rug's edge meets the deck
    const rugShadow = contactShadow(P.RUG_R * 2 + 0.16, P.RUG_R * 2 + 0.16, { strength: 0.16, falloff: 0.35 });
    rugShadow.position.set(c.x, P.FLOOR + 0.0015, c.z);
    root.add(rugShadow);

    // the figure turns as one (rug stays): mannequin or scan
    const turntable = new THREE.Group();
    turntable.name = `look-${i}`;
    turntable.position.set(c.x, P.RUG_TOP - 0.004, c.z);
    turntable.rotation.y = a;
    const figure = new THREE.Group();
    figure.name = 'figure';
    const man = new THREE.Mesh(mannequin.geometry, mannequinMat);
    man.matrixAutoUpdate = false;
    man.matrix.copy(mannequin.xform);
    man.castShadow = true; man.receiveShadow = true;
    const feetShadow = contactShadow(0.46, 0.5, { strength: 0.42, falloff: 1.0 });
    feetShadow.position.set(0, 0.0045, 0.01);
    figure.add(man, feetShadow);
    const slot = new THREE.Group(); // splat scans go here; their floor patch sinks under the rug top
    slot.name = 'slot';
    slot.position.y = -0.002;
    turntable.add(figure, slot);
    root.add(turntable);

    const look = {
      index: i, angle: a, centre: c, turntable, figure, slot, rug,
      spin: 0, spinVel: 0, baseRotation: a, style: 'neutral', obstacles: [],
    };
    looks.push(look);

    // ---- still life beside two of the looks ----
    const kind = STILL_LIFE[i];
    if (kind) {
      const side = i === 0 ? 1 : -1; // to one side of the rug, set back a little
      const tang = new THREE.Vector3(Math.cos(a), 0, -Math.sin(a)).multiplyScalar(side);
      const outw = new THREE.Vector3(Math.sin(a), 0, Math.cos(a));
      const pos = c.clone().addScaledVector(tang, 1.08).addScaledVector(outw, -0.12);
      const rotY = a + (kind === 'knit' ? Math.PI / 2 + 0.12 * side : 0.35 * side);
      const group = new THREE.Group();
      group.position.set(pos.x, P.FLOOR, pos.z);
      group.rotation.y = rotY;
      root.add(group);
      if (kind === 'knit') {
        // low oak bench, solid ends, the folded sweater on it
        const L = 0.95, W = 0.36, H = 0.4, T = 0.045;
        const parts = [
          grainAlongX(box(L, T, W, OAK_TILE)).translate(0, H - T / 2, 0),
          box(T, H - T, W - 0.02, OAK_TILE).translate(-L / 2 + 0.07, (H - T) / 2, 0),
          box(T, H - T, W - 0.02, OAK_TILE).translate(L / 2 - 0.07, (H - T) / 2, 0),
        ];
        const bench = new Batch();
        parts.forEach((g) => bench.add(oak, g));
        const b = bench.build({ name: 'bench' });
        group.add(b);
        // a small stack: a charcoal knit folded flat, the oatmeal one on top, slightly askew
        const under = new THREE.Mesh(sweater.geometry, knitDarkMat);
        under.matrixAutoUpdate = false;
        under.matrix.makeRotationY(-0.05).setPosition(0.16, H, 0.0)
          .multiply(new THREE.Matrix4().makeScale(1.05, 0.72, 1.06)).multiply(sweater.xform);
        const sw = new THREE.Mesh(sweater.geometry, knitMat);
        sw.matrixAutoUpdate = false;
        sw.matrix.makeRotationY(0.1).setPosition(0.165, H + 0.0395, 0.006).multiply(sweater.xform);
        for (const m of [under, sw]) { m.castShadow = true; m.receiveShadow = true; group.add(m); }
        const sh = contactShadow(L + 0.2, W + 0.2, { strength: 0.38, round: 0.25, falloff: 0.7 });
        sh.position.y = 0.0015;
        group.add(sh);
        const sws = contactShadow(0.38, 0.32, { strength: 0.3, round: 0.3 });
        sws.position.set(0.16, H + 0.0015, 0);
        group.add(sws);
        look.obstacles.push({ x: pos.x, z: pos.z, rot: rotY, hw: L / 2, hd: W / 2 });
      } else {
        // low oak block-table with a pair of loafers
        const S = 0.46, H = 0.32;
        const blk = new Batch().add(oak, box(S, H, S, OAK_TILE).translate(0, H / 2, 0)).build({ name: 'block' });
        group.add(blk);
        for (const [sx, dx, rz] of [[1, 0.075, 0.08], [-1, -0.075, -0.05]]) {
          const shoe = new THREE.Mesh(loafer.geometry, leatherMat);
          shoe.matrixAutoUpdate = false;
          shoe.matrix.makeRotationY(rz).setPosition(dx, H, sx > 0 ? 0.0 : 0.02)
            .multiply(new THREE.Matrix4().makeScale(sx, 1, 1)).multiply(loafer.xform);
          shoe.castShadow = true; shoe.receiveShadow = true;
          group.add(shoe);
        }
        const sh = contactShadow(S + 0.22, S + 0.22, { strength: 0.4, round: 0.2, falloff: 0.7 });
        sh.position.y = 0.0015;
        group.add(sh);
        const ss = contactShadow(0.34, 0.36, { strength: 0.32, round: 0.6 });
        ss.position.set(0, H + 0.0015, 0.01);
        group.add(ss);
        look.obstacles.push({ x: pos.x, z: pos.z, rot: rotY, hw: S / 2, hd: S / 2 });
      }
    }
  }

  // ---- accent fixtures under the ceiling ring (small, dark) ----
  const lights = new Batch();
  {
    const can = new THREE.CylinderGeometry(0.06, 0.055, 0.17, 24);
    const lens = new THREE.CircleGeometry(0.04, 24);
    const stem = new THREE.CylinderGeometry(0.01, 0.01, 0.12, 8);
    for (let i = 0; i < N; i++) {
      const sp = spotPosition(i);
      const dir = lookCentre(i, P.AIM_Y).sub(sp).normalize();
      const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, -1, 0), dir);
      const base = new THREE.Matrix4().compose(sp, q, new THREE.Vector3(1, 1, 1));
      statics.add(M.darkBronze, can, base);
      const lm = base.clone().multiply(new THREE.Matrix4().makeTranslation(0, -0.086, 0)).multiply(new THREE.Matrix4().makeRotationX(Math.PI / 2));
      lights.add(M.downlight, lens, lm);
      statics.add(M.darkBronze, stem, new THREE.Matrix4().makeTranslation(sp.x, sp.y + 0.12, sp.z));
    }
  }
  root.add(statics.build({ name: 'look-fixtures' }));
  root.add(lights.build({ name: 'look-lenses', castShadow: false, receiveShadow: false }));
  looks.forEach((l) => setLookStyle(l, 'neutral'));
  return { root, looks, materials: { rugMat, mannequinMat } };
}

/** Accent light of a look for its style: always warm and barely there. */
export function setLookStyle(look, styleKey) {
  const L = podiumLight(styleKey);
  look.style = styleKey;
  spotUniforms.uSpotCol.value[look.index].copy(L.spot);
  spotUniforms.uSpotCone.value[look.index].copy(L.cone);
}
