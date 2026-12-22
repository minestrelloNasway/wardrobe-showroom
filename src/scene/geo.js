import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { offsetPolygon, closestOnPolygon } from './layout.js';

/** Collects geometries per material and merges them into as few draw calls as possible. */
export class Batch {
  constructor() { this.groups = new Map(); }
  add(material, geometry, matrix) {
    let g = geometry;
    if (matrix) { g = geometry.clone(); g.applyMatrix4(matrix); }
    if (!this.groups.has(material)) this.groups.set(material, []);
    this.groups.get(material).push(normalizeAttributes(g));
    return this;
  }
  build({ castShadow = true, receiveShadow = true, name = 'batch' } = {}) {
    const group = new THREE.Group();
    group.name = name;
    for (const [mat, list] of this.groups) {
      const merged = mergeGeometries(list, false);
      if (!merged) { console.warn('merge failed', name, mat); continue; }
      merged.computeBoundingSphere();
      const mesh = new THREE.Mesh(merged, mat);
      mesh.castShadow = castShadow && !mat.transparent && !mat.isMeshBasicMaterial;
      mesh.receiveShadow = receiveShadow && !mat.isMeshBasicMaterial;
      mesh.name = `${name}:${mat.name || mat.type}`;
      group.add(mesh);
    }
    return group;
  }
}

/** Make every geometry indexed-or-not consistently with position/normal/uv/color so they can merge. */
export function normalizeAttributes(g) {
  if (g.index) g = g.toNonIndexed();
  if (!g.attributes.normal) g.computeVertexNormals();
  const n = g.attributes.position.count;
  if (!g.attributes.uv) g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(n * 2), 2));
  if (!g.attributes.color) {
    const c = new Float32Array(n * 3).fill(1);
    g.setAttribute('color', new THREE.Float32BufferAttribute(c, 3));
  }
  for (const k of Object.keys(g.attributes)) if (!['position', 'normal', 'uv', 'color'].includes(k)) g.deleteAttribute(k);
  g.morphAttributes = {};
  return g;
}

export function setColor(g, r, gg = r, b = r) {
  g = normalizeAttributes(g);
  const c = g.attributes.color;
  for (let i = 0; i < c.count; i++) c.setXYZ(i, r, gg, b);
  return g;
}

/**
 * Box with UVs in metres (scaled by 1/texSize) on every face, so textures keep their real-world size.
 */
export function box(w, h, d, texSize = 1) {
  const g = new THREE.BoxGeometry(w, h, d);
  const uv = g.attributes.uv, nor = g.attributes.normal, pos = g.attributes.position;
  for (let i = 0; i < uv.count; i++) {
    const nx = Math.abs(nor.getX(i)), ny = Math.abs(nor.getY(i));
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    let u, v;
    if (nx > 0.5) { u = z; v = y; } else if (ny > 0.5) { u = x; v = z; } else { u = x; v = y; }
    uv.setXY(i, u / texSize, v / texSize);
  }
  return g;
}

/** Planar UV from world XZ (after transforms), for floors and ceilings. */
export function planarUVxz(g, texSize = 1, offset = [0, 0]) {
  const pos = g.attributes.position, uv = g.attributes.uv;
  for (let i = 0; i < pos.count; i++) uv.setXY(i, pos.getX(i) / texSize + offset[0], pos.getZ(i) / texSize + offset[1]);
  return g;
}

/**
 * Sweeps a rectangular profile along a polyline. `inward(i)` gives the direction the profile
 * extends to (depth), width is across. Used for dome ribs, rings, handrails.
 */
export function sweepRect(points, inwardFn, width, depth, closed = false) {
  const n = points.length;
  const frames = [];
  for (let i = 0; i < n; i++) {
    const p = points[i];
    const a = points[closed ? (i - 1 + n) % n : Math.max(i - 1, 0)];
    const b = points[closed ? (i + 1) % n : Math.min(i + 1, n - 1)];
    const t = b.clone().sub(a).normalize();
    const N = inwardFn(p, i).clone();
    N.sub(t.clone().multiplyScalar(N.dot(t))).normalize();
    const B = new THREE.Vector3().crossVectors(t, N).normalize();
    frames.push({ p, N, B });
  }
  const corners = (f) => [
    f.p.clone().addScaledVector(f.B, -width / 2),
    f.p.clone().addScaledVector(f.B, width / 2),
    f.p.clone().addScaledVector(f.B, width / 2).addScaledVector(f.N, depth),
    f.p.clone().addScaledVector(f.B, -width / 2).addScaledVector(f.N, depth),
  ];
  const pos = [];
  const segs = closed ? n : n - 1;
  let along = 0;
  const uvs = [];
  for (let i = 0; i < segs; i++) {
    const f0 = frames[i], f1 = frames[(i + 1) % n];
    const c0 = corners(f0), c1 = corners(f1);
    const l = f0.p.distanceTo(f1.p);
    for (let s = 0; s < 4; s++) {
      const a0 = c0[s], b0 = c0[(s + 1) % 4], a1 = c1[s], b1 = c1[(s + 1) % 4];
      pos.push(...a0.toArray(), ...a1.toArray(), ...b1.toArray(), ...a0.toArray(), ...b1.toArray(), ...b0.toArray());
      uvs.push(along, 0, along + l, 0, along + l, 1, along, 0, along + l, 1, along, 1);
    }
    along += l;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  g.computeVertexNormals();
  // make sure faces point outward from the profile centre
  fixOutwardNormals(g);
  return g;
}

function fixOutwardNormals(g) {
  // For each triangle, compare normal to vector from the profile's local centroid (approximated per quad).
  const pos = g.attributes.position;
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  const n = new THREE.Vector3(), e1 = new THREE.Vector3(), e2 = new THREE.Vector3();
  // centroid of each group of 4 quads (24 verts) = segment centre
  for (let seg = 0; seg < pos.count; seg += 24) {
    const centre = new THREE.Vector3();
    for (let i = 0; i < 24; i++) centre.add(new THREE.Vector3().fromBufferAttribute(pos, seg + i));
    centre.divideScalar(24);
    for (let t = seg; t < seg + 24; t += 3) {
      a.fromBufferAttribute(pos, t); b.fromBufferAttribute(pos, t + 1); c.fromBufferAttribute(pos, t + 2);
      n.crossVectors(e1.subVectors(b, a), e2.subVectors(c, a));
      const mid = a.clone().add(b).add(c).divideScalar(3);
      if (n.dot(mid.sub(centre)) < 0) {
        pos.setXYZ(t + 1, c.x, c.y, c.z); pos.setXYZ(t + 2, b.x, b.y, b.z);
        const uv = g.attributes.uv;
        const u1 = uv.getX(t + 1), v1 = uv.getY(t + 1);
        uv.setXY(t + 1, uv.getX(t + 2), uv.getY(t + 2)); uv.setXY(t + 2, u1, v1);
      }
    }
  }
  g.computeVertexNormals();
}

/** Thin torus-like ring with rectangular section lying in XZ at height y. */
export function flatRing(rIn, rOut, y, segs = 128, height = 0) {
  if (height <= 0) {
    const g = new THREE.RingGeometry(rIn, rOut, segs, 1);
    g.rotateX(-Math.PI / 2); g.translate(0, y, 0);
    return g;
  }
  const shape = new THREE.Shape();
  shape.absarc(0, 0, rOut, 0, Math.PI * 2, false);
  const hole = new THREE.Path(); hole.absarc(0, 0, rIn, 0, Math.PI * 2, true);
  shape.holes.push(hole);
  const g = new THREE.ExtrudeGeometry(shape, { depth: height, bevelEnabled: false, curveSegments: segs });
  g.rotateX(-Math.PI / 2); g.translate(0, y, 0);
  return g;
}

export function cylinderShell(r, y0, y1, segs = 128, inward = true, thetaStart = 0, thetaLen = Math.PI * 2) {
  const g = new THREE.CylinderGeometry(r, r, y1 - y0, segs, 1, true, thetaStart, thetaLen);
  g.translate(0, (y0 + y1) / 2, 0);
  if (inward) {
    // flip winding so the inside is the front face
    const idx = g.index.array;
    for (let i = 0; i < idx.length; i += 3) { const t = idx[i + 1]; idx[i + 1] = idx[i + 2]; idx[i + 2] = t; }
    const nor = g.attributes.normal;
    for (let i = 0; i < nor.count; i++) nor.setXYZ(i, -nor.getX(i), -nor.getY(i), -nor.getZ(i));
  }
  // uv in metres
  const uv = g.attributes.uv, pos = g.attributes.position;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * thetaLen * r, pos.getY(i));
  return g;
}

export const DEG = Math.PI / 180;

/**
 * Wood grain that follows a curved band (a deck nosing, a bed seat), the way a bent oak strip would:
 * texture v runs along `outline` (arc length), u across the band on the top faces and up the side
 * faces. Replaces planar or extrude UVs, which turn the grain across the band on the curves and
 * jump where the extrude side walls switch from x to z. `outline` is the band's outer edge in world
 * (x, z) as Vector2s; call it on a non-indexed geometry after it is placed (y up).
 */
export function edgeFollowUV(g, outline, { along = 0.32, across = 0.85, offset = 0 } = {}) {
  const n = outline.length, cum = [0];
  for (let i = 0; i < n; i++) { const a = outline[i], b = outline[(i + 1) % n]; cum.push(cum[i] + Math.hypot(b.x - a.x, b.y - a.y)); }
  const L = cum[n];
  const project = (x, z) => {
    let best = Infinity, s = 0, d = 0;
    for (let i = 0; i < n; i++) {
      const a = outline[i], b = outline[(i + 1) % n];
      const ex = b.x - a.x, ez = b.y - a.y, l2 = ex * ex + ez * ez || 1;
      const t = Math.min(1, Math.max(0, ((x - a.x) * ex + (z - a.y) * ez) / l2));
      const px = a.x + ex * t - x, pz = a.y + ez * t - z, dd = px * px + pz * pz;
      if (dd < best) { best = dd; s = cum[i] + t * Math.sqrt(l2); d = Math.sqrt(dd); }
    }
    return [s, d];
  };
  const pos = g.attributes.position, nor = g.attributes.normal, uv = g.attributes.uv;
  for (let t = 0; t < pos.count; t += 3) {
    const sd = [0, 1, 2].map((k) => project(pos.getX(t + k), pos.getZ(t + k)));
    // a triangle across the start of the outline: keep its arc lengths together
    const lo = Math.min(...sd.map((q) => q[0])), hi = Math.max(...sd.map((q) => q[0]));
    if (hi - lo > L / 2) for (const q of sd) if (q[0] < L / 2) q[0] += L;
    for (let k = 0; k < 3; k++) {
      const q = t + k, top = Math.abs(nor.getY(q)) > 0.7;
      uv.setXY(q, (top ? sd[k][1] : pos.getY(q)) * across, sd[k][0] * along + offset);
    }
  }
  uv.needsUpdate = true;
  return g;
}

/** A closed outline (Vector2s) as a smooth curve through its points, resampled at `n` equal steps. */
export function smoothOutline(pts, n) {
  const curve = new THREE.CatmullRomCurve3(pts.map((p) => new THREE.Vector3(p.x, p.y, 0)), true, 'centripetal');
  curve.arcLengthDivisions = Math.max(1000, n * 8);
  return curve.getSpacedPoints(n).slice(0, n).map((p) => new THREE.Vector2(p.x, p.y));
}

/**
 * The inner edge of a band laid inside a closed outline: at least `width` from it, its corners rounded
 * to `round`, one point for every point of the outline. A plain offset along the normals folds over
 * itself where the outline bends tighter than the band is wide; here every point is projected onto the
 * clean core of the shape instead, so the band never folds and only widens a little in the bends.
 */
export function innerEdge(outline, width, round) {
  const reach = width + round;
  const core = offsetPolygon(outline, -reach).filter((p) => closestOnPolygon(p.x, p.y, outline).dist > reach - 0.004);
  return outline.map((o) => {
    const c = closestOnPolygon(o.x, o.y, core), k = 1 - round / c.dist;
    return new THREE.Vector2(o.x + (c.x - o.x) * k, o.y + (c.z - o.y) * k);
  });
}

/**
 * A band bent along a closed outline: the cross-section `rows` swept round it. A row is { y, d } (metres
 * in from the outer edge) or { y, t } (share of the way to the inner edge, `width` in from the outer
 * one on the straight). The texture runs with the bend, u across the band and v along it, a whole number of repeats round, so there is neither a seam
 * nor a patch: every quad is a few centimetres, and the grain bends as a steamed strip's would.
 */
export function bentBand(outer, inner, rows, { width, along = 1, across = 1, offset = 0, u0 = 0, swap = false } = {}) {
  const n = outer.length, m = rows.length, cum = [0];
  for (let k = 0; k < n; k++) cum.push(cum[k] + outer[k].distanceTo(outer[(k + 1) % n]));
  const turns = Math.max(1, Math.round(cum[n] * along));
  const pos = [], uv = [], idx = [];
  for (let k = 0; k <= n; k++) {
    const o = outer[k % n], i = inner[k % n], w = o.distanceTo(i), v = (cum[k] / cum[n]) * turns + offset;
    let u = u0, px = 0, py = 0;
    rows.forEach((r, j) => {
      const d = r.d ?? r.t * w, t = d / w;
      if (j) u += Math.hypot((r.d ?? r.t * width) - px, r.y - py) * across;
      px = r.d ?? r.t * width; py = r.y;
      pos.push(o.x + (i.x - o.x) * t, r.y, o.y + (i.y - o.y) * t);
      if (swap) uv.push(v, u); else uv.push(u, v);
    });
  }
  for (let k = 0; k < n; k++) for (let j = 0; j < m - 1; j++) {
    const a = k * m + j, b = a + m;
    idx.push(a, a + 1, b, b, a + 1, b + 1);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  // the two ends meet: one normal for both
  const nor = g.attributes.normal, a = new THREE.Vector3(), b = new THREE.Vector3();
  for (let j = 0; j < m; j++) {
    a.fromBufferAttribute(nor, j).add(b.fromBufferAttribute(nor, n * m + j)).normalize();
    nor.setXYZ(j, a.x, a.y, a.z); nor.setXYZ(n * m + j, a.x, a.y, a.z);
  }
  return g;
}
