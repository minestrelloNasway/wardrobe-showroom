// Compresses the Poly Haven plant models: textures -> 1K WebP, light simplification, meshopt + quantization.
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { dedup, prune, weld, simplify, textureCompress, meshopt, quantize, resample, flatten, join, instance } from '@gltf-transform/functions';
import { MeshoptSimplifier, MeshoptEncoder } from 'meshoptimizer';
import sharp from 'sharp';
import fs from 'node:fs';

await MeshoptSimplifier.ready; await MeshoptEncoder.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.encoder': MeshoptEncoder });
const SRC = '.cache/polyhaven/models';
const OUT = 'public/assets/models';
fs.mkdirSync(OUT, { recursive: true });

// id -> { ratio, error, tex }
const plants = {
  shrub_02: { ratio: 0.7, error: 0.0015, tex: 1024 },
  fern_02: { ratio: 1, error: 0, tex: 1024 },
  calathea_orbifolia_01: { ratio: 0.75, error: 0.001, tex: 1024 },
  potted_plant_01: { ratio: 0.35, error: 0.002, tex: 1024 },
  potted_plant_02: { ratio: 0.45, error: 0.002, tex: 1024 },
  pachira_aquatica_01: { ratio: 0.6, error: 0.0015, tex: 1024 },
};

for (const [id, o] of Object.entries(plants)) {
  const doc = await io.read(`${SRC}/${id}/${id}_1k.gltf`);
  const t = [dedup(), weld({})];
  if (o.ratio < 1) t.push(simplify({ simplifier: MeshoptSimplifier, ratio: o.ratio, error: o.error }));
  t.push(
    textureCompress({ encoder: sharp, targetFormat: 'webp', resize: [o.tex, o.tex], quality: 85 }),
    prune(),
    meshopt({ encoder: MeshoptEncoder, level: 'medium' }),
  );
  await doc.transform(...t);
  const out = `${OUT}/${id}.glb`;
  await io.write(out, doc);
  console.log(id, (fs.statSync(out).size / 1024).toFixed(0) + ' KB');
}
