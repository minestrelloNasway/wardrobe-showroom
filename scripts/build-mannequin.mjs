// Builds a smooth, faceless, gender-neutral display mannequin from a signed distance field,
// polygonises it with marching cubes, welds + simplifies, and writes a meshopt-compressed GLB.
import isosurface from 'isosurface';
import { MeshoptSimplifier, MeshoptEncoder } from 'meshoptimizer';
import { Document, NodeIO } from '@gltf-transform/core';
import { EXTMeshoptCompression, KHRMeshQuantization } from '@gltf-transform/extensions';
import { meshopt as meshoptTransform, reorder } from '@gltf-transform/functions';
import fs from 'node:fs';

// ---------- SDF primitives ----------
const len3 = (x, y, z) => Math.sqrt(x * x + y * y + z * z);
function smin(a, b, k) { const h = Math.max(k - Math.abs(a - b), 0) / k; return Math.min(a, b) - h * h * k * 0.25; }
function ellipsoid(px, py, pz, cx, cy, cz, rx, ry, rz) {
  const x = px - cx, y = py - cy, z = pz - cz;
  const k0 = len3(x / rx, y / ry, z / rz), k1 = len3(x / (rx * rx), y / (ry * ry), z / (rz * rz));
  return k1 === 0 ? -Math.min(rx, ry, rz) : (k0 * (k0 - 1)) / k1;
}
// iq's round cone between a and b with radii r1, r2
function roundCone(px, py, pz, a, b, r1, r2) {
  const bax = b[0] - a[0], bay = b[1] - a[1], baz = b[2] - a[2];
  const l2 = bax * bax + bay * bay + baz * baz, rr = r1 - r2, a2 = l2 - rr * rr, il2 = 1 / l2;
  const pax = px - a[0], pay = py - a[1], paz = pz - a[2];
  const y = pax * bax + pay * bay + paz * baz, z = y - l2;
  const xx = pax * l2 - bax * y, xy = pay * l2 - bay * y, xz = paz * l2 - baz * y;
  const x2 = xx * xx + xy * xy + xz * xz, y2 = y * y * l2, z2 = z * z * l2;
  const k = Math.sign(rr) * rr * rr * x2;
  if (Math.sign(z) * a2 * z2 > k) return Math.sqrt(x2 + z2) * il2 - r2;
  if (Math.sign(y) * a2 * y2 < k) return Math.sqrt(x2 + y2) * il2 - r1;
  return (Math.sqrt(x2 * a2 * il2) + y * rr) * il2 - r1;
}

// ---------- body (y up, +z forward, metres, feet at y=0) ----------
function body(px, py, pz) {
  const x = Math.abs(px); // bilateral symmetry
  // head: slightly forward-tilted egg + soft jaw
  let head = ellipsoid(px, py, pz, 0, 1.697, 0.012, 0.085, 0.116, 0.101);
  head = smin(head, ellipsoid(px, py, pz, 0, 1.618, 0.042, 0.055, 0.05, 0.058), 0.05);
  const neck = roundCone(px, py, pz, [0, 1.46, -0.012], [0, 1.62, 0.01], 0.05, 0.043);
  // torso
  const chest = ellipsoid(px, py, pz, 0, 1.315, -0.005, 0.145, 0.16, 0.1);
  const pecs = ellipsoid(x, py, pz, 0.062, 1.325, 0.038, 0.075, 0.06, 0.058);
  const blades = ellipsoid(x, py, pz, 0.068, 1.335, -0.048, 0.07, 0.085, 0.05);
  const ribs = ellipsoid(px, py, pz, 0, 1.19, 0.0, 0.125, 0.13, 0.09);
  const waist = ellipsoid(px, py, pz, 0, 1.065, -0.005, 0.108, 0.11, 0.083);
  const hips = ellipsoid(px, py, pz, 0, 0.935, -0.01, 0.158, 0.115, 0.108);
  const seat = ellipsoid(x, py, pz, 0.066, 0.895, -0.048, 0.082, 0.095, 0.08);
  const trap = roundCone(x, py, pz, [0.0, 1.5, -0.02], [0.17, 1.435, -0.015], 0.048, 0.04);
  const delt = ellipsoid(x, py, pz, 0.182, 1.395, -0.012, 0.052, 0.07, 0.056);
  let torso = smin(chest, ribs, 0.08);
  torso = smin(torso, pecs, 0.05);
  torso = smin(torso, blades, 0.05);
  torso = smin(torso, waist, 0.09);
  torso = smin(torso, hips, 0.09);
  torso = smin(torso, seat, 0.05);
  torso = smin(torso, trap, 0.06);
  torso = smin(torso, delt, 0.045);
  // arms (relaxed, slight forward bend at the elbow)
  const sh = [0.192, 1.39, -0.014], el = [0.228, 1.115, -0.04], wr = [0.248, 0.87, 0.018];
  const upper = roundCone(x, py, pz, sh, el, 0.04, 0.031);
  const bicep = ellipsoid(x, py, pz, 0.212, 1.24, -0.02, 0.034, 0.085, 0.036);
  const fore = roundCone(x, py, pz, el, wr, 0.031, 0.021);
  const foreMuscle = ellipsoid(x, py, pz, 0.234, 1.04, -0.022, 0.032, 0.075, 0.033);
  let hand = ellipsoid(x, py, pz, 0.252, 0.8, 0.028, 0.019, 0.066, 0.04);
  hand = smin(hand, roundCone(x, py, pz, [0.245, 0.845, 0.045], [0.238, 0.79, 0.066], 0.013, 0.009), 0.02);
  let arm = smin(upper, fore, 0.02);
  arm = smin(arm, bicep, 0.03);
  arm = smin(arm, foreMuscle, 0.03);
  arm = smin(arm, smin(hand, ellipsoid(x, py, pz, 0.25, 0.855, 0.024, 0.018, 0.026, 0.03), 0.03), 0.022);
  // legs (slight inner gap, defined knees and calves)
  const hip = [0.086, 0.86, -0.005], knee = [0.09, 0.485, 0.012], ankle = [0.096, 0.085, -0.014];
  const thigh = roundCone(x, py, pz, hip, knee, 0.078, 0.048);
  const quad = ellipsoid(x, py, pz, 0.095, 0.7, 0.018, 0.062, 0.16, 0.06);
  const kneeCap = ellipsoid(x, py, pz, 0.09, 0.49, 0.042, 0.03, 0.035, 0.022);
  const shin = roundCone(x, py, pz, knee, ankle, 0.046, 0.027);
  const calf = ellipsoid(x, py, pz, 0.094, 0.335, -0.024, 0.044, 0.11, 0.047);
  let foot = roundCone(x, py, pz, [0.096, 0.042, -0.035], [0.104, 0.028, 0.14], 0.036, 0.024);
  foot = smin(foot, ellipsoid(x, py, pz, 0.098, 0.058, 0.0, 0.032, 0.042, 0.048), 0.03);
  let leg = smin(thigh, quad, 0.05);
  leg = smin(leg, shin, 0.03);
  leg = smin(leg, kneeCap, 0.02);
  leg = smin(leg, calf, 0.04);
  leg = smin(leg, foot, 0.035);

  let d = smin(torso, neck, 0.045);
  d = smin(d, head, 0.035);
  d = smin(d, arm, 0.028);
  d = smin(d, leg, 0.045);
  // flat soles
  d = Math.max(d, -py + 0.002);
  return d;
}

// ---------- polygonise ----------
const lo = [-0.34, -0.005, -0.16], hi = [0.34, 1.83, 0.22];
const step = 0.0045;
const dims = lo.map((v, i) => Math.ceil((hi[i] - v) / step));
console.time('mc');
const mc = isosurface.marchingCubes(dims, body, [lo, hi]);
console.timeEnd('mc');

// weld
const map = new Map(); const pos = []; const remap = new Int32Array(mc.positions.length);
mc.positions.forEach((p, i) => {
  const key = `${Math.round(p[0] * 1e5)},${Math.round(p[1] * 1e5)},${Math.round(p[2] * 1e5)}`;
  let id = map.get(key);
  if (id === undefined) { id = pos.length / 3; map.set(key, id); pos.push(p[0], p[1], p[2]); }
  remap[i] = id;
});
let idx = [];
for (const c of mc.cells) { const a = remap[c[0]], b = remap[c[1]], d = remap[c[2]]; if (a !== b && b !== d && a !== d) idx.push(a, b, d); }
console.log('raw tris', idx.length / 3, 'verts', pos.length / 3);

await MeshoptSimplifier.ready;
const positions = new Float32Array(pos);
let indices = new Uint32Array(idx);
// check winding against SDF gradient; marching cubes here may emit inverted faces
{
  let agree = 0;
  for (let t = 0; t < Math.min(indices.length, 30000); t += 3) {
    const [a, b, c] = [indices[t], indices[t + 1], indices[t + 2]];
    const ax = positions[a * 3], ay = positions[a * 3 + 1], az = positions[a * 3 + 2];
    const e1 = [positions[b * 3] - ax, positions[b * 3 + 1] - ay, positions[b * 3 + 2] - az];
    const e2 = [positions[c * 3] - ax, positions[c * 3 + 1] - ay, positions[c * 3 + 2] - az];
    const n = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
    const g = grad(ax, ay, az);
    agree += Math.sign(n[0] * g[0] + n[1] * g[1] + n[2] * g[2]);
  }
  if (agree < 0) { for (let t = 0; t < indices.length; t += 3) { const s = indices[t + 1]; indices[t + 1] = indices[t + 2]; indices[t + 2] = s; } console.log('flipped winding'); }
}
const target = 3 * 26000;
const [simp, err] = MeshoptSimplifier.simplify(indices, positions, 3, target, 0.0004, ['LockBorder']);
indices = simp;
console.log('simplified tris', indices.length / 3, 'err', err);

// compact vertices
const used = new Int32Array(positions.length / 3).fill(-1); const outPos = []; const outIdx = new Uint32Array(indices.length);
for (let i = 0; i < indices.length; i++) { const v = indices[i]; if (used[v] < 0) { used[v] = outPos.length / 3; outPos.push(positions[v * 3], positions[v * 3 + 1], positions[v * 3 + 2]); } outIdx[i] = used[v]; }
function grad(x, y, z) {
  const e = 0.0008;
  const gx = body(x + e, y, z) - body(x - e, y, z), gy = body(x, y + e, z) - body(x, y - e, z), gz = body(x, y, z + e) - body(x, y, z - e);
  const l = Math.hypot(gx, gy, gz) || 1; return [gx / l, gy / l, gz / l];
}
const normals = new Float32Array(outPos.length);
for (let i = 0; i < outPos.length; i += 3) { const g = grad(outPos[i], outPos[i + 1], outPos[i + 2]); normals.set(g, i); }

// ---------- write GLB ----------
const doc = new Document();
const buffer = doc.createBuffer();
const prim = doc.createPrimitive()
  .setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(new Float32Array(outPos)).setBuffer(buffer))
  .setAttribute('NORMAL', doc.createAccessor().setType('VEC3').setArray(normals).setBuffer(buffer))
  .setIndices(doc.createAccessor().setType('SCALAR').setArray(outIdx).setBuffer(buffer))
  .setMaterial(doc.createMaterial('mannequin').setBaseColorFactor([0.86, 0.84, 0.8, 1]).setRoughnessFactor(0.5).setMetallicFactor(0));
const mesh = doc.createMesh('mannequin').addPrimitive(prim);
doc.createScene('scene').addChild(doc.createNode('mannequin').setMesh(mesh));
await MeshoptEncoder.ready;
await doc.transform(reorder({ encoder: MeshoptEncoder }), meshoptTransform({ encoder: MeshoptEncoder, level: 'high' }));
fs.mkdirSync('public/assets/models', { recursive: true });
const io = new NodeIO().registerExtensions([EXTMeshoptCompression, KHRMeshQuantization]).registerDependencies({ 'meshopt.encoder': MeshoptEncoder });
await io.write('public/assets/models/mannequin.glb', doc);
console.log('wrote mannequin.glb', fs.statSync('public/assets/models/mannequin.glb').size, 'bytes, tris', outIdx.length / 3);
