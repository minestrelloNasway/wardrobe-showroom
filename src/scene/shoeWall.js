import * as THREE from 'three';
import { box, normalizeAttributes } from './geo.js';
import { patchShader } from './materials.js';

/**
 * The shoe wall: a travertine block with six niches (two rows of three) standing before the oak slats of
 * the bay opposite the entrance. Each niche has an oak shelf and hidden warm light, so it is a finished
 * thing with nothing in it. The pairs themselves, and the shelves (they slide out), are in shoes.js.
 *
 * All in the bay's own frame: x along the wall (to the visitor's right), y up, z out into the hall, 0 at the wall.
 */
export const WALL = {
  COLS: 3, ROWS: [0.6, 1.3], // the foot of each row of niches: the upper pairs a little under the eye
  PITCH: 0.88, NICHE_W: 0.8, NICHE_H: 0.54,
  END: 0.08, // the ends are that much wider than half a pier between two niches
  H: 2.2, D: 0.46, BACK: 0.06, // the block, and where the back of a niche stands
  FOOT: 0.1, SETBACK: 0.08, // the recessed plinth it floats on
  SHELF_T: 0.03, NOSE: 0.012,
};
WALL.W = WALL.PITCH * WALL.COLS + WALL.END * 2;

/** The niches, left to right, upper row first: the middle of each shelf's top, in the bay's frame. */
export const NICHES = [1, 0].flatMap((row) => Array.from({ length: WALL.COLS }, (_, c) => ({
  row, col: c, x: (c - (WALL.COLS - 1) / 2) * WALL.PITCH, y: WALL.ROWS[row] + WALL.SHELF_T, z: (WALL.BACK + WALL.D) / 2,
})));

/**
 * The hidden light of a niche, two strips up under its lintel: one behind the lintel's edge, falling on what
 * stands on the shelf, one along the back, grazing the stone. For a point `h` below the strips, `z` in the
 * bay's frame, `x` from the niche's middle, with its normal. Baked into the stone here; shoes.js works out
 * the same for the shelves and the pairs in their shader (NICHE_LIGHT_GLSL).
 */
const FRONT = { z: WALL.D - 0.05, k: 0.38 }, REAR = { z: WALL.BACK + 0.035, k: 0.11 };
const GLOW = [1.0, 0.79, 0.57]; // linear; on stone and oak, which are warm themselves, WARM turns orange
function nicheLight(x, h, z, n) {
  let sum = 0;
  for (const s of [FRONT, REAR]) {
    const dz = s.z - z, d = Math.hypot(h, dz), facing = Math.max(0, (n.y * h + n.z * dz) / Math.max(d, 1e-4));
    const half = WALL.NICHE_W / 2, a = (half - x) / Math.hypot(half - x, d), b = (half + x) / Math.hypot(half + x, d);
    // the sides see the strip along its length instead of across it
    const along = Math.abs(n.x) * 0.5 * (1 - d / Math.hypot(d, WALL.NICHE_W * 0.7));
    sum += s.k * (facing * (a + b) * 0.5 + along) / Math.max(d, 0.045);
  }
  return sum;
}
export const NICHE_LIGHT_GLSL = /* glsl */`
const vec3 NICHE_GLOW = vec3(${GLOW.map((c) => c.toFixed(3)).join(', ')});
float nicheLight(vec3 p, vec3 n) { // p: x from the niche's middle, y below its lintel (negative), z in the bay's frame
  float h = max(-p.y, 0.01), sum = 0.0;
  vec4 s = vec4(${FRONT.z.toFixed(3)}, ${FRONT.k.toFixed(3)}, ${REAR.z.toFixed(3)}, ${REAR.k.toFixed(3)});
  for (int i = 0; i < 2; i++) {
    vec2 q = i == 0 ? s.xy : s.zw;
    float dz = q.x - p.z, d = max(length(vec2(h, dz)), 0.045);
    sum += q.y * max(0.0, (n.y * h + n.z * dz) / d) / d;
  }
  // the lintel cuts it off in front of the block
  return sum * smoothstep(${(WALL.D + 0.1).toFixed(3)}, ${(WALL.D - 0.02).toFixed(3)}, p.z) * smoothstep(${(WALL.NICHE_W / 2 + 0.05).toFixed(3)}, ${(WALL.NICHE_W / 2 - 0.12).toFixed(3)}, abs(p.x));
}`;

/**
 * Light baked into the vertices of a lit material: colour r - 1 is warm light falling there, g how open
 * the place is, b the piece's own tone. Geometry that knows nothing of it carries (1, 1, 1) and stays as it was.
 */
export function withBakedLight(material) {
  return patchShader(material, 'bakedlight', (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec3 color;\nvarying vec3 vBaked;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvBaked = vec3(color.r - 1.0, color.gb);');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vBaked;')
      .replace('#include <map_fragment>', '#include <map_fragment>\ndiffuseColor.rgb *= vBaked.z;')
      .replace('#include <aomap_fragment>', `#include <aomap_fragment>
        reflectedLight.indirectDiffuse *= vBaked.y; reflectedLight.directDiffuse *= vBaked.y; reflectedLight.indirectSpecular *= vBaked.y;
        reflectedLight.indirectDiffuse += diffuseColor.rgb * vec3(${GLOW.map((c) => c.toFixed(3)).join(', ')}) * vBaked.x;`);
  });
}

/** Whole slabs of the travertine picture, in its 2048 pixels (y down), 2.4 m across: every piece is cut from one. */
const PX = 2.4 / 2048;
const SLABS = { calm: [123, 424, 827, 487], warm: [1210, 911, 662, 486], plain: [39, 0, 661, 424], soft: [700, 0, 625, 424], even: [627, 911, 583, 486] };
const TONE = { calm: 1.0, warm: 0.972, plain: 1.026, soft: 0.986, even: 1.012 }; // slab from slab, as on the walls

/** A flat piece of stone w x h (front +z), cut from one slab, `at` 0..1 where in it; `light(x, y)` -> [light, open]. */
function piece(w, h, slab, { nx = 1, ny = 1, flip = false, turn = false, at = [0.5, 0.5], light = null } = {}) {
  const g = new THREE.PlaneGeometry(w, h, nx, ny), uv = g.attributes.uv, pos = g.attributes.position;
  const [sx, sy, sw, sh] = SLABS[slab], m = 10;
  const pw = turn ? h : w, ph = turn ? w : h; // along the picture's x and y
  const k = Math.min(1, ((sw - 2 * m) * PX) / pw, ((sh - 2 * m) * PX) / ph) / PX;
  const x0 = sx + m + (sw - 2 * m - pw * k) * at[0], y0 = sy + m + (sh - 2 * m - ph * k) * at[1];
  for (let i = 0; i < uv.count; i++) {
    let a = uv.getX(i), b = 1 - uv.getY(i);
    if (turn) [a, b] = [b, a];
    if (flip) a = 1 - a;
    uv.setXY(i, (x0 + a * pw * k) / 2048, 1 - (y0 + b * ph * k) / 2048);
  }
  const c = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) { const [l, o] = light?.(pos.getX(i), pos.getY(i)) ?? [0, 1]; c.set([1 + l, o, TONE[slab]], i * 3); }
  g.setAttribute('color', new THREE.Float32BufferAttribute(c, 3));
  return g;
}

/** Adds the block, its niches and the slats round it to the hall's batches. `m`: the bay's frame; `wash(p)`: the ceiling's light on a wall there. */
export function addShoeWall({ M, wash, solid, skirts, m, slats }) {
  const { W, H, D, BACK, FOOT, SETBACK, PITCH, NICHE_W: w, NICHE_H: h, ROWS, COLS, END } = WALL, stone = M.stoneBaked;
  const put = (mat, g, x, y, z, turn = null) => {
    if (turn) g.applyMatrix4(turn);
    g = normalizeAttributes(g.applyMatrix4(new THREE.Matrix4().makeTranslation(x, y, z))).applyMatrix4(m);
    if (mat === stone) { // every piece of it lies in the ceiling's light on the walls, too
      const p = g.attributes.position, c = g.attributes.color, at = new THREE.Vector3();
      for (let i = 0; i < p.count; i++) c.setX(i, c.getX(i) + wash(at.fromBufferAttribute(p, i)));
    }
    solid.add(mat, g);
  };
  const RX = (a) => new THREE.Matrix4().makeRotationX(a), RY = (a) => new THREE.Matrix4().makeRotationY(a);
  const edge = (d, s) => Math.exp(-Math.max(0, d) / s);
  const n = new THREE.Vector3();

  // ---------- the slats behind, from the floor at the sides, from the block's top above it ----------
  const { sw, sh, count } = slats;
  put(M.slatGap, new THREE.BoxGeometry(sw, sh + 0.1, 0.02), 0, sh / 2 + 0.05, 0.01);
  for (let s = 0; s < count; s++) {
    const x = -sw / 2 + (s + 0.5) * (sw / count), behind = Math.abs(x) < W / 2 - 0.03;
    const y0 = behind ? H - 0.03 : 0.015, y1 = 0.1 + sh, cut = 10;
    // short pieces near the block's top, where the light behind it fades quickly
    let y = y0;
    for (let k = 0; k < cut; k++) {
      const next = k === cut - 1 ? y1 : Math.max(y + 0.01, H - 0.03 + (y1 - H + 0.03) * ((k + 1) / cut) ** 2.6);
      if (next <= y) continue;
      const b = box(0.05, next - y, 0.06, 1.2);
      b.setIndex([...b.index.array].filter((_, q) => q < 12 || (q >= 24 && q < 30))); // the sides and the front
      const g = normalizeAttributes(b);
      const uv = g.attributes.uv, p = g.attributes.position, c = g.attributes.color;
      for (let q = 0; q < uv.count; q++) {
        uv.setXY(q, uv.getX(q) + s * 0.37, uv.getY(q) + (y + next) / 2.4);
        const yy = p.getY(q) + (y + next) / 2 - H, out = Math.max(0, Math.abs(x) - W / 2);
        const up = yy >= -0.04 ? 0.6 * edge(yy, 0.14) + 0.3 * edge(yy, 0.8) : 0;
        c.setX(q, 1 + up * edge(out, 0.2));
        if (!behind && yy < 0) c.setY(q, 1 - 0.45 * edge(out, 0.14)); // in the block's shade
      }
      put(M.oakSlat, g, x, (y + next) / 2, 0.05);
      y = next;
    }
    const back = box(0.05, y1 - y0, 0.06, 1.2); // in one piece, for the shadow it casts
    back.setIndex([...back.index.array].slice(30));
    put(M.oakSlat, back, x, (y0 + y1) / 2, 0.05);
  }

  // ---------- the block: front, ends, top ----------
  const col = (c) => (c - (COLS - 1) / 2) * PITCH;
  const pier = PITCH - w;
  const bands = [[FOOT, ROWS[0]], [ROWS[0] + h, ROWS[1]], [ROWS[1] + h, H]];
  const faces = ['calm', 'plain', 'warm', 'soft', 'even'];
  // the hall's own light is thin this far under the ceiling ring: the front is a little lit from above, evenly
  const lit = (y) => 0.3 + 0.12 * THREE.MathUtils.smoothstep(y, 0.2, H);
  bands.forEach(([y0, y1], b) => {
    for (let c = 0; c < COLS; c++) {
      const x0 = col(c) - PITCH / 2 - (c === 0 ? END : 0), x1 = col(c) + PITCH / 2 + (c === COLS - 1 ? END : 0);
      const at = [(b * 0.37 + c * 0.21) % 1, [0.9, 0.15, 0.5][b]];
      put(stone, piece(x1 - x0, y1 - y0, faces[(c * 2 + b * 3) % 5], { flip: (b + c) % 2 === 1, at, nx: 2, ny: 6, light: (x, y) => [lit((y0 + y1) / 2 + y), b === 0 ? 1 - 0.2 * edge(y + (y1 - y0) / 2, 0.08) : 1] }), (x0 + x1) / 2, (y0 + y1) / 2, D);
    }
  });
  ROWS.forEach((y0, r) => {
    for (let c = 0; c <= COLS; c++) {
      const end = c === 0 || c === COLS, pw = end ? pier / 2 + END : pier;
      const x = c === 0 ? -W / 2 + pw / 2 : c === COLS ? W / 2 - pw / 2 : col(c) - PITCH / 2;
      put(stone, piece(pw, h, faces[(r * 2 + c + 1) % 5], { turn: true, at: [0.2 + 0.2 * c, 0.3 + 0.4 * r], ny: 4, light: (px, py) => [lit(y0 + h / 2 + py), 1] }), x, y0 + h / 2, D);
    }
  });
  for (const k of [-1, 1]) {
    const ys = [FOOT, ROWS[0] + h + 0.07, H];
    for (let i = 0; i < 2; i++) {
      put(stone, piece(D, ys[i + 1] - ys[i], 'calm', { turn: true, flip: k > 0, at: [i * 0.3, 0.4 + 0.2 * k], nx: 4, light: (x) => [0.16, 1 - 0.4 * edge(D / 2 + k * x, 0.1)] }), k * W / 2, (ys[i] + ys[i + 1]) / 2, D / 2, RY(k * Math.PI / 2));
    }
  }
  for (let c = 0; c < COLS; c++) put(stone, piece(W / COLS, D, 'calm', { at: [c / 2, 0.5] }), (c - 1) * W / COLS, H, D / 2, RX(-Math.PI / 2));

  // ---------- the niches: lit back, sides, ceiling, and the stone under the shelf ----------
  const depth = D - BACK, half = w / 2;
  for (const { row, col: cc, x } of NICHES) {
    const y0 = ROWS[row], top = y0 + h, shelf = y0 + WALL.SHELF_T, i = row * COLS + cc;
    const corner = (dx, dy) => (1 - 0.32 * edge(dx, 0.09)) * (1 - 0.3 * edge(dy, 0.07));
    put(stone, piece(w, h, faces[[0, 2, 4, 3, 1, 0][i]], { flip: row === 1, at: [0.15 + 0.35 * cc, 0.3 + 0.4 * row], nx: 12, ny: 16, light: (px, py) => {
      const y = y0 + h / 2 + py;
      return [nicheLight(px, top - y, BACK, n.set(0, 0, 1)), 0.62 * corner(half - Math.abs(px), y - shelf)];
    } }), x, y0 + h / 2, BACK);
    for (const k of [-1, 1]) {
      put(stone, piece(depth, h, 'plain', { flip: k > 0, at: [0.2 * i % 1, 0.2 + 0.1 * i], nx: 8, ny: 12, light: (px, py) => {
        const z = BACK + depth / 2 + k * px, y = y0 + h / 2 + py; // the left side is turned the other way round
        return [nicheLight(k * half, top - y, z, n.set(-k, 0, 0)), (0.6 + 0.4 * THREE.MathUtils.smoothstep(z, D - 0.2, D)) * corner(z - BACK, y - shelf)];
      } }), x + k * half, y0 + h / 2, BACK + depth / 2, RY(-k * Math.PI / 2));
    }
    put(stone, piece(w, depth, 'calm', { nx: 4, ny: 8, light: (px, py) => { const z = BACK + depth / 2 - py; return [0.75 * edge(Math.abs(z - FRONT.z), 0.05) + 0.6 * edge(Math.abs(z - REAR.z), 0.05), 0.6]; } }), x, top, BACK + depth / 2, RX(Math.PI / 2));
    // seen only while the shelf is out: lit by the same strips, darker towards the walls
    put(stone, piece(w, depth, 'calm', { nx: 6, ny: 3, light: (px, py) => {
      const z = BACK + depth / 2 - py;
      return [nicheLight(px, h, z, n.set(0, 1, 0)), 0.62 * corner(half - Math.abs(px), z - BACK)];
    } }), x, y0, BACK + depth / 2, RX(-Math.PI / 2));
  }

  // ---------- the recessed plinth and the light under the block ----------
  put(M.deckReveal, new THREE.BoxGeometry(W - SETBACK * 2, FOOT + 0.02, D - SETBACK), 0, FOOT / 2, (D - SETBACK) / 2);
  const P = (x, y, z) => new THREE.Vector3(x, y, z).applyMatrix4(m);
  const zf = D - SETBACK, xf = W / 2 - SETBACK;
  // down the plinth, then out over the floor: round the three open sides (left, front, right) as one strip
  const line = [[-xf, 0.02], [-xf, zf], [xf, zf], [xf, 0.02]], out = [[-1, 0], [0, 1], [1, 0]];
  const down = [[0.003, FOOT, 0, 0.72], [0.003, FOOT * 0.6, 0, 0.5], [0.003, 0.004, 0, 0.3]];
  const over = [[0.0, 0.0035, 0.1, 0.3], [0.06, 0.0035, 0.14, 0.24], [0.12, 0.0035, 0.12, 0.17], [0.22, 0.0035, 0.07, 0.1], [0.38, 0.0035, 0.03, 0.045], [0.62, 0.0035, 0.01, 0.014], [0.95, 0.0035, 0, 0]];
  for (const rows of [down, over]) {
    for (let e = 0; e < 3; e++) {
      const [a, b] = [line[e], line[e + 1]], [ox, oz] = out[e], N = e === 1 ? 24 : 4;
      const at = (t, r) => {
        // corners are mitred: past its end a side leans out with its neighbour
        const lean = r[0] * (2 * t - 1), l = e === 1 ? 1 : 0;
        return P(a[0] + (b[0] - a[0]) * t + ox * r[0] + l * lean, r[1], a[1] + (b[1] - a[1]) * t + oz * r[0] + (l ? 0 : (e === 0 ? Math.max(0, lean) : Math.max(0, -lean))));
      };
      for (let j = 0; j < rows.length - 1; j++) skirts.surface((u, v) => at(1 - u, rows[j + v]), N, 1, (u, v) => { const r = rows[j + v]; return [r[2], r[3]]; });
    }
  }
}

/** Keeps a walker off the block: pushes (x, z) of the hall out to `gap` before it. `toBay`: hall -> the bay's frame. */
const v = new THREE.Vector3();
export function keepOffShoeWall(pos, toBay, toHall, gap = 0.34) {
  v.set(pos.x, 0, pos.z).applyMatrix4(toBay);
  if (v.z >= WALL.D + gap || Math.abs(v.x) >= WALL.W / 2 + gap) return;
  // out by the nearer way: forwards, or sideways past its end
  if (WALL.D + gap - v.z <= WALL.W / 2 + gap - Math.abs(v.x)) v.z = WALL.D + gap;
  else v.x = Math.sign(v.x) * (WALL.W / 2 + gap);
  v.applyMatrix4(toHall);
  pos.x = v.x; pos.z = v.z;
}
