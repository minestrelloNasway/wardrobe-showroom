import * as THREE from 'three';
import { Batch, cylinderShell, flatRing } from './geo.js';
import { buildFir } from './fir.js';
import { DEG } from './layout.js';
import { mossCushion } from './park.js';
import { Skirts } from './skirts.js';
import { buildSnowfall } from './snowfall.js';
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
const GLOW = 1.7; // the hidden warm lines against summer's

export function buildWinter({ M, park, dome, sun, upper, hemi }) {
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
  const snowfall = buildSnowfall(dome);
  root.add(snowfall);

  const skirts = new Skirts();
  skirts.circle(x, z, R, { width: 1.0, alpha: 0.4 });
  // what the lamps in the crown leave on the stone around the tub
  const foot = Array.from({ length: 40 }, (_, i) => { const a = (i / 40) * Math.PI * 2; return new THREE.Vector2(x + Math.cos(a) * R, z + Math.sin(a) * R); });
  skirts.glow(foot, [[0.02, 0.004, 0, 0.035], [0.35, 0.004, 0, 0.06], [0.8, 0.004, 0, 0.055], [1.25, 0.004, 0, 0.026], [1.8, 0.004, 0, 0]]);
  root.add(skirts.build());

  winterLight({ M, park, sun, upper, hemi });

  return { root, snowfall, obstacles: [{ x, z, r: FIR.reach }] };
}

/**
 * A cold day outside, the hall's own lines of light warmer against it. No lamp is added and nothing is baked here:
 * the masks, the volume and the reflections are baked afterwards from what stands in the hall (see main.js), the
 * fir included; styles.js holds the daylight itself.
 */
function winterLight({ M, park, sun, upper, hemi }) {
  hemi.color.set(0xd9e6f7);
  // light from a whole overcast sky: every shadow on the floor softer
  sun.shadow.radius *= 2;
  upper.shadow.radius *= 1.5;
  M.neon.color.setRGB(1.0, 0.56, 0.25).multiplyScalar(3.6);
  M.neonSoft.color.setRGB(1.0, 0.6, 0.31).multiplyScalar(2.5);
  // the hidden light under the beds' seats and the deck's edge is written in the skirts: their shade stays, their light grows
  const colour = park.root.getObjectByName('contact-skirts').geometry.attributes.color, tint = new Skirts().tint;
  for (let i = 0; i < colour.count; i++) {
    const dark = 1 - colour.getW(i), lit = (c, v) => tint[c] * dark + (v - tint[c] * dark) * GLOW;
    colour.setXYZ(i, lit(0, colour.getX(i)), lit(1, colour.getY(i)), lit(2, colour.getZ(i)));
  }
}
