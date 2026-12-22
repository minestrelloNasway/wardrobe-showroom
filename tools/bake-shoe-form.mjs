#!/usr/bin/env node
// Печёт нейтральную пару для стены с обувью: форма из tools/lib/shoe-form.mjs, упрощённая до ~3 тыс.
// треугольников на туфлю, с нормалями и затенением в вершинах. Пишет src/scene/shoeFormData.js.
//
//   node tools/bake-shoe-form.mjs [--triangles 3000]
import { writeFileSync } from 'node:fs';
import { MeshoptSimplifier } from 'meshoptimizer';
import { meshUpper, meshSole, finish, PAIR } from './lib/shoe-form.mjs';

const i = process.argv.indexOf('--triangles'), want = i > 0 ? Number(process.argv[i + 1]) : 3000;
await MeshoptSimplifier.ready;
const sole = finish(meshSole(), 1), raw = meshUpper(0.003);
const [simple, error] = MeshoptSimplifier.simplify(new Uint32Array(raw.index), new Float32Array(raw.pos), 3, Math.max(300, want * 3 - sole.index.length), 0.02, []);
const ids = new Map(), pos = [], index = [];
for (const v of simple) { if (!ids.has(v)) { ids.set(v, pos.length / 3); pos.push(...raw.pos.slice(v * 3, v * 3 + 3)); } index.push(ids.get(v)); }
const upper = finish({ pos, index }, 2);

// one shoe (its inner side towards +x): position as int16 of 0.01 mm, normal as int8, openness and part as uint8
const parts = [[upper, 0], [sole, 1]], n = parts.reduce((a, [p]) => a + p.pos.length / 3, 0), tris = parts.reduce((a, [p]) => a + p.index.length, 0);
const out = Buffer.alloc(4 + n * 11 + tris * 2);
out.writeUInt16LE(n, 0); out.writeUInt16LE(tris / 3, 2);
let v = 0, o = 4 + n * 11, base = 0;
for (const [p, kind] of parts) {
  for (let q = 0; q < p.pos.length / 3; q++, v++) {
    for (let k = 0; k < 3; k++) { out.writeInt16LE(Math.round(p.pos[q * 3 + k] * 1e5), 4 + v * 6 + k * 2); out.writeInt8(Math.round(p.normal[q * 3 + k] * 127), 4 + n * 6 + v * 3 + k); }
    out.writeUInt8(Math.round(p.open[q] * 255), 4 + n * 9 + v);
    out.writeUInt8(kind, 4 + n * 10 + v);
  }
  for (const a of p.index) { out.writeUInt16LE(base + a, o); o += 2; }
  base += p.pos.length / 3;
}
writeFileSync(new URL('../src/scene/shoeFormData.js', import.meta.url), `// Made by tools/bake-shoe-form.mjs, do not edit: one shoe of the neutral pair.
export const PAIR = ${JSON.stringify(PAIR)}; // metres: a shoe's length, its axis from the pair's middle, half its width and length
export const SHOE = '${out.toString('base64')}';
`);
console.log(`верх: ${raw.index.length / 3} → ${upper.index.length / 3} треугольников (ошибка ${(error * 292).toFixed(2)} мм), подошва ${sole.index.length / 3}; вершин ${n}; ${(out.length / 1024).toFixed(0)} КБ`);
