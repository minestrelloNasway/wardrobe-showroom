import * as THREE from 'three';
import { assetUrl } from '../core/assets.js';

/**
 * Daylight through the dome (soft directional "sky key" with blurred shadows), sky backdrop,
 * warm haze, and an environment map baked from the scene itself so reflections show the room.
 */
export function setupLighting(scene) {
  const sun = new THREE.DirectionalLight(0xfff3e4, 2.6);
  sun.position.set(6.5, 22, 4.5);
  sun.target.position.set(0, 0, 0);
  sun.castShadow = true;
  const s = sun.shadow;
  s.mapSize.set(2048, 2048);
  s.camera.left = -14; s.camera.right = 14; s.camera.top = 14; s.camera.bottom = -14;
  s.camera.near = 8; s.camera.far = 40;
  s.bias = -0.0004;
  s.normalBias = 0.03;
  s.radius = 5;
  scene.add(sun, sun.target);

  // gentle cool fill from the sky dome (bounce comes from the baked env map)
  const hemi = new THREE.HemisphereLight(0xe9eef2, 0xcbb9a2, 0.35);
  scene.add(hemi);

  // warm, soft haze: crisp foreground, distance melts away
  scene.fog = new THREE.FogExp2(0xe8dfd2, 0.022);
  return { sun, hemi };
}

export function loadSky(scene) {
  const tex = new THREE.TextureLoader().load(assetUrl('assets/tex/sky.jpg'));
  tex.mapping = THREE.EquirectangularReflectionMapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  scene.background = tex;
  scene.backgroundIntensity = 1.35;
  return tex;
}

/**
 * Bake a PMREM environment from inside the room. Two bounces: first lit by the sky only,
 * then by the first capture, so shaded areas pick up warm light reflected from stone and wood.
 */
export function bakeEnvironment(renderer, scene, position = new THREE.Vector3(0, 2.6, 0), { size = 256, bounces = 2, hide = [] } = {}) {
  const pmrem = new THREE.PMREMGenerator(renderer);
  const prevEnv = scene.environment;
  if (!scene.environment && scene.background?.isTexture) {
    scene.environment = pmrem.fromEquirectangular(scene.background).texture;
    scene.environmentIntensity = 1.0;
  }
  const rt = new THREE.WebGLCubeRenderTarget(size, { type: THREE.HalfFloatType, generateMipmaps: false });
  const cubeCam = new THREE.CubeCamera(0.1, 80, rt);
  cubeCam.position.copy(position);
  const hidden = hide.filter((o) => o.visible);
  hidden.forEach((o) => (o.visible = false));
  const prevTone = renderer.toneMapping;
  renderer.toneMapping = THREE.NoToneMapping;
  let envRT = null;
  for (let b = 0; b < bounces; b++) {
    cubeCam.update(renderer, scene);
    const next = pmrem.fromCubemap(rt.texture);
    if (envRT && envRT !== prevEnv) envRT.dispose();
    envRT = next;
    scene.environment = envRT.texture;
  }
  renderer.toneMapping = prevTone;
  hidden.forEach((o) => (o.visible = true));
  rt.dispose();
  pmrem.dispose();
  return envRT.texture;
}
