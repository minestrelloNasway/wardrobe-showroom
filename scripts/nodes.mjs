// List nodes with mesh, their world bounds and tri counts.
import { NodeIO, getBounds } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
for (const file of process.argv.slice(2)) {
  const doc = await io.read(file);
  console.log('==', file.split('/').pop());
  for (const n of doc.getRoot().listNodes()) {
    const m = n.getMesh(); if (!m) continue;
    let t = 0; for (const p of m.listPrimitives()) t += (p.getIndices()?.getCount() ?? 0) / 3;
    const b = getBounds(n);
    console.log(`  ${n.getName()} tris=${t} min=${b.min.map(v=>v.toFixed(2))} max=${b.max.map(v=>v.toFixed(2))} prims=${m.listPrimitives().map(p=>p.getMaterial()?.getName()).join('|')}`);
  }
}
