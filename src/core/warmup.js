import * as THREE from 'three';
import { breathe } from './assets.js';

/**
 * Everything the visitor may turn to is made ready under the loading screen, so nothing is
 * compiled or uploaded in the middle of a turn: shaders, textures, vertex buffers and the GPU's
 * own pipeline objects, which most drivers only build at the first real draw into a buffer of
 * the final format. That is why this draws, instead of only asking for a compile.
 */

/**
 * Waits until the GPU has really finished what was asked of it, without blocking the page: the
 * calls themselves return at once, so without this the bar would race ahead and then freeze.
 */
export async function gpuDone(renderer, patience = 20000) {
  const gl = renderer.getContext(), t0 = performance.now();
  const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
  if (!fence) return breathe();
  gl.flush();
  do await new Promise((r) => setTimeout(r, 4));
  while (gl.clientWaitSync(fence, 0, 0) === gl.TIMEOUT_EXPIRED && performance.now() - t0 < patience);
  gl.deleteSync(fence);
}

/** One mesh per distinct (material, way of drawing): enough to build every shader. */
function representatives(scene) {
  const seen = new Set(), out = [];
  scene.traverse((o) => {
    if (!o.isMesh || !o.material) return;
    for (const m of [].concat(o.material)) {
      const k = `${m.uuid}|${!!o.isInstancedMesh}|${Object.keys(o.geometry.attributes).sort().join()}`;
      if (seen.has(k)) continue;
      seen.add(k); out.push(o);
      break;
    }
  });
  return out;
}

/**
 * Builds the shaders a few at a time, so the loading bar keeps moving. `target` must be a buffer
 * like the one the hall is drawn into: a shader compiled for the canvas is a different shader.
 * Never waits for ever: a driver that does not report back in `patience` ms is left to finish
 * the rest at the first draw.
 */
export async function compileScene(renderer, scene, camera, target, onProgress, { patience = 20000 } = {}) {
  const list = representatives(scene);
  const prev = renderer.getRenderTarget();
  const waiting = new Set();
  for (let i = 0; i < list.length; i++) {
    renderer.setRenderTarget(target);
    for (const m of renderer.compile(list[i], camera, scene)) waiting.add(m);
    renderer.setRenderTarget(prev);
    onProgress((0.3 * (i + 1)) / list.length);
    await breathe();
  }
  const total = Math.max(1, waiting.size), t0 = performance.now();
  while (waiting.size && performance.now() - t0 < patience) {
    for (const m of waiting) {
      const p = renderer.properties.get(m).currentProgram;
      if (!p || p.isReady()) waiting.delete(m);
    }
    onProgress(0.3 + 0.7 * (1 - waiting.size / total));
    if (waiting.size) await new Promise((r) => setTimeout(r, 16));
  }
  onProgress(1);
}

/** Draws every mesh once, in or out of view, into `target` (a tiny corner of it: this is not about pixels). */
export async function drawEverything(renderer, scene, camera, target, onProgress, { batch = 6 } = {}) {
  const meshes = [];
  scene.traverse((o) => { if (o.isMesh) meshes.push({ o, visible: o.visible, culled: o.frustumCulled }); });
  const save = { target: renderer.getRenderTarget(), test: target.scissorTest, box: target.scissor.clone() };
  for (const m of meshes) m.o.visible = false;
  target.scissorTest = true;
  target.scissor.set(0, 0, 16, 16);
  try {
    for (let i = 0; i < meshes.length; i += batch) {
      const now = meshes.slice(i, i + batch);
      for (const m of now) { m.o.visible = m.visible; m.o.frustumCulled = false; }
      renderer.setRenderTarget(target);
      renderer.render(scene, camera);
      for (const m of now) { m.o.visible = false; m.o.frustumCulled = m.culled; }
      await gpuDone(renderer);
      onProgress(Math.min(1, (i + batch) / meshes.length));
    }
  } finally {
    for (const m of meshes) { m.o.visible = m.visible; m.o.frustumCulled = m.culled; }
    target.scissorTest = save.test;
    target.scissor.copy(save.box);
    renderer.setRenderTarget(save.target);
  }
}

/** Looks all the way round from where the visit starts, through the real picture chain. */
export async function lookAround(renderer, camera, draw, onProgress, { steps = 8 } = {}) {
  const q = camera.quaternion.clone(), turn = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0);
  for (let i = 0; i < steps; i++) {
    camera.quaternion.copy(turn.setFromAxisAngle(up, (i / steps) * Math.PI * 2)).multiply(q);
    camera.updateMatrixWorld();
    draw(i);
    await gpuDone(renderer);
    onProgress((i + 1) / steps);
  }
  camera.quaternion.copy(q);
  camera.updateMatrixWorld();
}
