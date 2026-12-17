// Print bounds, triangle counts and materials of glTF/GLB files.
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { getBounds } from '@gltf-transform/core';
import draco3d from 'draco3dgltf';
import { MeshoptDecoder } from 'meshoptimizer';

await MeshoptDecoder.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({
  'draco3d.decoder': await draco3d.createDecoderModule(),
  'meshopt.decoder': MeshoptDecoder,
});
for (const file of process.argv.slice(2)) {
  const doc = await io.read(file);
  const root = doc.getRoot();
  const scene = root.listScenes()[0];
  const b = getBounds(scene);
  let tris = 0;
  const perMat = {};
  for (const mesh of root.listMeshes()) for (const p of mesh.listPrimitives()) {
    const idx = p.getIndices();
    const n = idx ? idx.getCount() / 3 : p.getAttribute('POSITION').getCount() / 3;
    tris += n;
    const m = p.getMaterial()?.getName() ?? 'none';
    perMat[m] = (perMat[m] ?? 0) + n;
  }
  const size = b.max.map((v, i) => +(v - b.min[i]).toFixed(3));
  console.log(`${file.split('/').pop()}: tris=${tris} size=${JSON.stringify(size)} min=${JSON.stringify(b.min.map(v=>+v.toFixed(2)))} nodes=${root.listNodes().length}`);
  for (const mat of root.listMaterials()) {
    console.log(`   mat ${mat.getName()} alpha=${mat.getAlphaMode()} cutoff=${mat.getAlphaCutoff()} ds=${mat.getDoubleSided()} tris=${perMat[mat.getName()]} tex=${[mat.getBaseColorTexture(), mat.getNormalTexture(), mat.getMetallicRoughnessTexture()].map(t => t ? t.getURI() || t.getName() : '-').join(',')}`);
  }
}
