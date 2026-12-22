import { HALL, PLANTER, closestOnPolygon } from './layout.js';

/**
 * Sitting on the oak rims of the planted beds: where one can sit from here, and which way to look.
 * All on the floor plan (x, z); angles are walk yaws, forward = (-sin yaw, -cos yaw).
 */
export const SEAT = {
  REACH: 0.9, // m from the rim
  EYE: 1.15, // m above the floor
  FACING: 0.64, // cosine: the rim has to be roughly ahead
  INTO_HALL: 0.5, // cosine to the hall's centre: past 60 degrees from it a phone shows little but wall
};

const HEAD = 0.05; // the head is over the rim's outer edge, clear of the shrubs behind
const TURN = 1.35; // rad: how far from straight out one turns on the seat, at most
const FAN = [-0.22, -0.11, 0, 0.11, 0.22]; // a phone's width of view

/** The nearest rim within reach and in front of a visitor at `pos` looking along `yaw`, or null. */
export function seatInReach(pos, yaw, beds) {
  const fx = -Math.sin(yaw), fz = -Math.cos(yaw);
  let best = null;
  for (const bed of beds) {
    const c = closestOnPolygon(pos.x, pos.z, bed.outline);
    if (c.dist > SEAT.REACH || (best && c.dist >= best.dist)) continue;
    const dx = c.x - pos.x, dz = c.z - pos.z, l = Math.hypot(dx, dz) || 1;
    if ((dx * fx + dz * fz) / l < SEAT.FACING) continue;
    best = { bed, x: c.x, z: c.z, dist: c.dist, nx: -dx / l, nz: -dz / l }; // n: straight out of the bed
  }
  return best;
}

/** How far one sees from (x, z) along (dx, dz) before a bed, the olive's planter, an urn or the wall. */
function openDistance(x, z, dx, dz, beds, circles) {
  let best = Infinity;
  const circle = (cx, cz, r, inside) => {
    const ox = x - cx, oz = z - cz, b = ox * dx + oz * dz, disc = b * b - (ox * ox + oz * oz - r * r);
    if (disc < 0) return;
    const t = inside ? -b + Math.sqrt(disc) : -b - Math.sqrt(disc);
    if (t > 0 && t < best) best = t;
  };
  circle(0, 0, HALL.R_WALL, true);
  circle(0, 0, PLANTER.R);
  for (const o of circles) circle(o.x, o.z, o.r);
  for (const { outline: p } of beds) {
    for (let i = 0; i < p.length; i++) {
      const a = p[i], b = p[(i + 1) % p.length];
      const ex = b.x - a.x, ez = b.y - a.y, den = dx * ez - dz * ex;
      if (Math.abs(den) < 1e-9) continue;
      const t = ((a.x - x) * ez - (a.y - z) * ex) / den, u = ((a.x - x) * dz - (a.y - z) * dx) / den;
      if (t > 0.02 && u >= 0 && u <= 1 && t < best) best = t;
    }
  }
  return best;
}

/**
 * Branches at eye level within a few metres of a seat: [yaw, share of a phone's view it hides].
 * Read from every 24th vertex of the crowns, once, when somebody sits down.
 */
function branchesNear(x, z, trees) {
  const out = [], STEP = 24, SPRIG = 0.006 / 6; // m² of leaf one vertex stands for
  for (const tree of trees.children) {
    const c = Math.cos(tree.rotation.y), s = Math.sin(tree.rotation.y), { x: tx, y: ty, z: tz } = tree.position;
    if (Math.hypot(tx - x, tz - z) > 6) continue;
    for (const mesh of tree.children) {
      const pos = mesh.geometry.attributes.position;
      for (let i = 0; i < pos.count; i += STEP) {
        const lx = pos.getX(i), lz = pos.getZ(i), y = ty + pos.getY(i);
        const dx = tx + lx * c + lz * s - x, dz = tz - lx * s + lz * c - z, d = Math.hypot(dx, dz);
        if (d < 0.3 || d > 3.5 || Math.abs(y - SEAT.EYE - 0.1) > d * 0.35) continue;
        out.push([Math.atan2(-dx, -dz), (SPRIG * STEP) / (d * d) / 0.35]);
      }
    }
  }
  return out;
}

/**
 * The seated pose at a seat from seatInReach(): the direction with the most open hall in front,
 * looks in sight at a comfortable distance, no branch across the view, and no more of a turn from straight out than it is worth.
 * `open`: even so it may only have the wall to look at (the rims on the wall's side): then it is not worth a seat.
 */
export function seatPose(seat, { beds, looks, obstacles, trees }) {
  const x = seat.x + seat.nx * HEAD, z = seat.z + seat.nz * HEAD;
  const out = Math.atan2(-seat.nx, -seat.nz);
  const branches = branchesNear(x, z, trees);
  let best = null;
  for (let k = -10; k <= 10; k++) {
    const off = (k / 10) * TURN, yaw = out + off;
    let sum = 0, min = Infinity;
    for (const f of FAN) {
      const d = Math.min(10, openDistance(x, z, -Math.sin(yaw + f), -Math.cos(yaw + f), beds, obstacles));
      sum += d; min = Math.min(min, d);
    }
    // into the hall rather than at the wall behind, when there is a choice
    const r = Math.hypot(x, z) || 1, inward = (x * Math.sin(yaw) + z * Math.cos(yaw)) / r;
    let score = sum / FAN.length + min * 0.6 + 2.2 * inward - 2.4 * (off / TURN) ** 2;
    let hidden = 0;
    for (const [a, share] of branches) if (Math.abs(Math.atan2(Math.sin(a - yaw), Math.cos(a - yaw))) < 0.25) hidden += share;
    score -= 9 * Math.min(1, hidden);
    let seen = 0;
    for (const p of looks) {
      const dx = p.x - x, dz = p.z - z, d = Math.hypot(dx, dz);
      const side = Math.acos(Math.min(1, Math.max(-1, (-dx * Math.sin(yaw) - dz * Math.cos(yaw)) / d)));
      if (side > 0.27) continue;
      if (d < 2.6) score -= 4; // nobody right in front of the face
      else if (side > 0.17) score -= 0.8; // cut by the edge of a phone's frame
      else if (d < 9 && openDistance(x, z, dx / d, dz / d, beds, []) > d) seen++;
    }
    score += Math.min(2, seen) * 1.3;
    if (!best || score > best.score) best = { score, yaw, inward };
  }
  return { x, z, y: SEAT.EYE, yaw: best.yaw, pitch: -0.02, open: best.inward >= SEAT.INTO_HALL };
}
