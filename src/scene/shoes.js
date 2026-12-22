import * as THREE from 'three';
import { box, normalizeAttributes } from './geo.js';
import { patchShader, addMacroVariation } from './materials.js';
import { WALL, NICHES, NICHE_LIGHT_GLSL } from './shoeWall.js';

/**
 * What stands in the shoe wall: the oak shelves (each slides out with its pair) and the pairs.
 */
export class ShoeWall {
  /** `bay`: the shoe wall's frame in the hall (see atrium.js). */
  constructor({ M, bay }) {
    this.root = new THREE.Group();
    this.root.name = 'shoes';
    this.root.matrixAutoUpdate = false;
    this.root.matrix.copy(bay);
    this.toHall = bay.clone();
    this.toBay = bay.clone().invert();
    this.slots = NICHES.map((n, index) => ({ ...n, index }));

    // the deck's oak, a tone paler: under warm light the plain veneer goes red
    const oak = withNicheLight(addMacroVariation(plain(M.oak, { color: new THREE.Color(1.02, 0.97, 0.92), roughness: 0.62 }), { scale: 0.5, amount: 0.03, desat: 0.38 }));
    this.shelves = new THREE.InstancedMesh(shelfGeometry(), oak, this.slots.length);
    this.shelves.name = 'shoe-shelves';
    this.shelves.receiveShadow = true;
    this.slots.forEach((s, i) => this.shelves.setMatrixAt(i, new THREE.Matrix4().makeTranslation(s.x, s.y, s.z)));
    this.shelves.computeBoundingSphere();
    this.root.add(this.shelves);
  }
}

/** A fresh material with another's pictures (a clone would drag that one's shader patches along). */
function plain(m, params) {
  return new THREE.MeshStandardMaterial({ map: m.map, normalMap: m.normalMap, normalScale: m.normalScale.clone(), roughnessMap: m.roughnessMap, metalness: 0, ...params });
}

/** An oak board as deep as the niche, its top at y = 0, the front edge rounded over and just proud of the stone. */
function shelfGeometry() {
  const { NICHE_W, SHELF_T: t, NOSE, D, BACK } = WALL, w = NICHE_W - 0.004, d = D - BACK, r = 0.007;
  const s = new THREE.Shape(), z1 = d / 2 + NOSE, z0 = -d / 2; // the section: x = z of the board
  s.moveTo(z0, -t); s.lineTo(z1 - r, -t); s.absarc(z1 - r, -t + r, r, -Math.PI / 2, 0, false);
  s.lineTo(z1, -r); s.absarc(z1 - r, -r, r, 0, Math.PI / 2, false); s.lineTo(z0, 0); s.closePath();
  const g = new THREE.ExtrudeGeometry(s, { depth: w, bevelEnabled: false, curveSegments: 4 });
  g.translate(0, 0, -w / 2).rotateY(-Math.PI / 2); // the section's x -> z, its depth -> -x
  // the grain runs along the board: the picture's fibres go up and down
  const p = g.attributes.position, n = g.attributes.normal, uv = g.attributes.uv;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, (Math.abs(n.getY(i)) > 0.7 ? p.getZ(i) : p.getY(i) + d / 2) / 1.2, p.getX(i) / 1.2);
  return normalizeAttributes(g);
}

/** The niche's hidden light on whatever stands or slides in it, worked out where it is (see shoeWall.js). */
function withNicheLight(material) {
  return patchShader(material, 'nichelight', (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vNiche; varying vec3 vNicheN;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        { vec4 q = vec4(transformed, 1.0); vec3 nn = objectNormal;
          #ifdef USE_INSTANCING
          q = instanceMatrix * q; nn = mat3(instanceMatrix) * nn;
          #endif
          float row = step(${((WALL.ROWS[0] + WALL.NICHE_H + WALL.ROWS[1]) / 2).toFixed(3)}, q.y);
          float col = clamp(floor(q.x / ${WALL.PITCH.toFixed(3)} + 0.5), -${((WALL.COLS - 1) / 2).toFixed(1)}, ${((WALL.COLS - 1) / 2).toFixed(1)});
          vNiche = vec3(q.x - col * ${WALL.PITCH.toFixed(3)}, q.y - mix(${(WALL.ROWS[0] + WALL.NICHE_H).toFixed(3)}, ${(WALL.ROWS[1] + WALL.NICHE_H).toFixed(3)}, row), q.z);
          vNicheN = nn; }`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vNiche; varying vec3 vNicheN;\n${NICHE_LIGHT_GLSL}`)
      .replace('#include <aomap_fragment>', `#include <aomap_fragment>
        { // in the niche the hall's light is thin, more so towards the back; the hidden strips make up for it
          float open = mix(0.6, 1.0, smoothstep(${(WALL.D - 0.25).toFixed(3)}, ${(WALL.D + 0.12).toFixed(3)}, vNiche.z));
          reflectedLight.indirectDiffuse *= open; reflectedLight.indirectSpecular *= open;
          reflectedLight.indirectDiffuse += diffuseColor.rgb * NICHE_GLOW * nicheLight(vNiche, normalize(vNicheN)); }`);
  });
}
