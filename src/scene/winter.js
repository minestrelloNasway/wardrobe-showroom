import * as THREE from 'three';
import { Batch, cylinderShell, flatRing } from './geo.js';
import { buildFir } from './fir.js';
import { DEG } from './layout.js';
import { mossCushion } from './park.js';
import { Skirts } from './skirts.js';
import { dressBeds } from './winterBeds.js';
import { snowOnDome } from './winterDome.js';

/**
 * Everything that is in the hall only with `"season": "winter"`. main.js imports this file only then, so in
 * the other seasons neither the code nor its textures are fetched.
 *
 * FIR stands before the pier between the stone wall and the glazed bay left of the shoe wall's sector: in the
 * overview it closes the view past the olive; no look, passage, seat or path to the shoes has it in front.
 */
export const FIR = { angle: 147, distance: 10.5, tub: 0.42, H: 0.46, reach: 1.3 }; // reach: how close one can walk (m from the trunk)

export function buildWinter(M, park, dome) {
  const root = new THREE.Group();
  root.name = 'winter';
  const x = Math.sin(FIR.angle * DEG) * FIR.distance, z = Math.cos(FIR.angle * DEG) * FIR.distance;

  // the tub: the olive's planter over again, small: smooth stone, a bronze line under the rim, moss
  const solid = new Batch(), at = new THREE.Matrix4().makeTranslation(x, 0, z), R = FIR.tub, soil = FIR.H - 0.05;
  solid.add(M.stoneSmooth, cylinderShell(R, 0, FIR.H, 64, false), at);
  solid.add(M.stoneSmooth, flatRing(R - 0.06, R + 0.004, FIR.H, 64), at);
  solid.add(M.stoneSmooth, cylinderShell(R - 0.06, soil - 0.02, FIR.H, 64, true), at);
  solid.add(M.bronze, flatRing(R + 0.002, R + 0.01, FIR.H - 0.045, 64, 0.01), at);
  root.add(solid.build({ name: 'winter-solid' }));
  const moss = mossCushion(R - 0.06, soil, 23, 40, 7);
  moss.position.set(x, 0, z);
  root.add(moss);

  root.add(buildFir(M, new THREE.Vector3(x, soil, z), { seed: 12, height: 4.3 }).root);

  root.add(dressBeds(M, park.beds));
  snowOnDome(dome);

  const skirts = new Skirts();
  skirts.circle(x, z, R, { width: 1.0, alpha: 0.4 });
  root.add(skirts.build());

  return { root, obstacles: [{ x, z, r: FIR.reach }] };
}
