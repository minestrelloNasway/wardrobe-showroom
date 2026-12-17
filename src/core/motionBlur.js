import * as THREE from 'three';
import { Effect, EffectAttribute } from 'postprocessing';

/**
 * Camera motion blur: reprojects each pixel with the previous frame's view-projection matrix and
 * blurs along the resulting screen-space velocity. Only the camera moves during fly-throughs, so this is
 * exact for static geometry and cheap (one pass, 9 taps). Strength is normalised to a 60 fps shutter
 * so it looks the same at any frame rate; the pass is disabled when the camera is still.
 */
const fragment = /* glsl */ `
uniform mat4 uInvViewProj;
uniform mat4 uPrevViewProj;
uniform float uStrength;
uniform float uMaxLen;

void mainImage(const in vec4 inputColor, const in vec2 uv, const in float depth, out vec4 outputColor) {
  float d = depth;
  // treat the sky as very far but finite so rotation still blurs it
  d = min(d, 0.99995);
  vec4 ndc = vec4(uv * 2.0 - 1.0, d * 2.0 - 1.0, 1.0);
  vec4 world = uInvViewProj * ndc;
  world /= world.w;
  vec4 prev = uPrevViewProj * world;
  vec2 prevUv = prev.xy / prev.w * 0.5 + 0.5;
  vec2 vel = (uv - prevUv) * uStrength;
  float len = length(vel);
  if (len > uMaxLen) vel *= uMaxLen / len;
  if (len < 0.0006) { outputColor = inputColor; return; }

  vec3 acc = inputColor.rgb;
  float w = 1.0;
  for (int i = 1; i <= 4; i++) {
    float t = float(i) / 4.0 * 0.5;
    float wi = 1.0 - t;
    acc += texture2D(inputBuffer, uv + vel * t).rgb * wi;
    acc += texture2D(inputBuffer, uv - vel * t).rgb * wi;
    w += 2.0 * wi;
  }
  outputColor = vec4(acc / w, inputColor.a);
}
`;

export class CameraMotionBlurEffect extends Effect {
  constructor({ shutter = 0.55, maxLen = 0.035 } = {}) {
    super('CameraMotionBlurEffect', fragment, {
      attributes: EffectAttribute.DEPTH | EffectAttribute.CONVOLUTION,
      uniforms: new Map([
        ['uInvViewProj', new THREE.Uniform(new THREE.Matrix4())],
        ['uPrevViewProj', new THREE.Uniform(new THREE.Matrix4())],
        ['uStrength', new THREE.Uniform(0)],
        ['uMaxLen', new THREE.Uniform(maxLen)],
      ]),
    });
    this.shutter = shutter;
    this.prev = new THREE.Matrix4();
    this.cur = new THREE.Matrix4();
    this.hasPrev = false;
    this.amount = 1; // external scale (e.g. only while flying)
  }

  /** Call once per frame before rendering. Returns screen-space motion magnitude so the caller can skip the pass. */
  /** Forget the previous frame (after a cut): no smear across the jump. */
  reset() { this.hasPrev = false; }

  track(camera, dt) {
    camera.updateMatrixWorld();
    this.cur.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    const u = this.uniforms;
    u.get('uInvViewProj').value.copy(this.cur).invert();
    u.get('uPrevViewProj').value.copy(this.hasPrev ? this.prev : this.cur);
    // velocity per frame -> fraction of a 1/60 s shutter
    const norm = dt > 0 ? (1 / 60) / dt : 1;
    u.get('uStrength').value = this.shutter * norm * this.amount;
    let delta = 0;
    if (this.hasPrev) {
      const a = this.prev.elements, b = this.cur.elements;
      for (let i = 0; i < 16; i++) delta += Math.abs(a[i] - b[i]);
    }
    this.prev.copy(this.cur);
    this.hasPrev = true;
    return delta * this.amount;
  }
}
