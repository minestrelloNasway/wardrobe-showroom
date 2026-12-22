import * as THREE from 'three';
import { Effect, EffectAttribute, ShaderPass } from 'postprocessing';

/**
 * «Осмотреть»: the hall behind the look goes softly out of focus, the look itself stays sharp.
 *
 * Stock depth of field (postprocessing's DepthOfFieldEffect) blurs at half resolution and then
 * max-fills the far layer, so the light mannequin bleeds into the darker wall behind it as a bright rim.
 * Here the blur is bilateral instead: a half-resolution separable gaussian that only gathers background
 * taps (by depth), so nothing from the figure can leak outward. The full-resolution composite then mixes
 * by each pixel's own depth: the figure and the floor around it are untouched, the far hall is soft.
 * Cost: two half-res passes (13 taps each) and one full-res lookup; it only runs while blur > 0.
 */

const lin = /* glsl */ `
float bgViewDist(const in float d) {
  // perspective depth [0,1] -> positive view distance
  return (uNear * uFar) / (uFar - (uFar - uNear) * d);
}
float bgWeight(const in float dist) {
  return smoothstep(uFocus + uStart, uFocus + uStart + uRamp, dist);
}
`;

const blurFrag = /* glsl */ `
uniform sampler2D inputBuffer;
uniform sampler2D depthBuffer;
uniform vec2 uStep;      // one tap step in uv
uniform float uNear;
uniform float uFar;
uniform float uFocus;
uniform float uStart;
uniform float uRamp;
uniform float uFirst;    // 1: weights from depth (horizontal pass), 0: from alpha (vertical pass)
varying vec2 vUv;
${lin}
void main() {
  vec4 c0 = texture2D(inputBuffer, vUv);
  vec3 acc = vec3(0.0);
  float wsum = 0.0;
  float gsum = 0.0;
  for (int i = -6; i <= 6; i++) {
    float fi = float(i);
    float g = exp(-fi * fi / 18.0); // sigma = 3 taps
    vec2 uv = vUv + uStep * fi;
    vec4 c = texture2D(inputBuffer, uv);
    float b = uFirst > 0.5 ? bgWeight(bgViewDist(texture2D(depthBuffer, uv).r)) : c.a;
    float w = g * b;
    acc += c.rgb * w;
    wsum += w;
    gsum += g;
  }
  vec3 rgb = wsum > 1e-4 ? acc / wsum : c0.rgb;
  gl_FragColor = vec4(rgb, wsum / gsum);
}
`;

const blurVert = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = position.xy * 0.5 + 0.5;
  gl_Position = vec4(position.xy, 1.0, 1.0);
}
`;

const compositeFrag = /* glsl */ `
uniform sampler2D uBlurred;
uniform float uNear;
uniform float uFar;
uniform float uFocus;
uniform float uStart;
uniform float uRamp;
uniform float uAmount;
${lin}
void mainImage(const in vec4 inputColor, const in vec2 uv, const in float depth, out vec4 outputColor) {
  float k = bgWeight(bgViewDist(depth)) * uAmount;
  vec3 soft = texture2D(uBlurred, uv).rgb;
  outputColor = vec4(mix(inputColor.rgb, soft, k), inputColor.a);
}
`;

function blurMaterial(first) {
  return new THREE.ShaderMaterial({
    name: 'BgBlur',
    uniforms: {
      inputBuffer: { value: null },
      depthBuffer: { value: null },
      uStep: { value: new THREE.Vector2() },
      uNear: { value: 0.1 },
      uFar: { value: 100 },
      uFocus: { value: 4 },
      uStart: { value: 0.7 },
      uRamp: { value: 2.5 },
      uFirst: { value: first ? 1 : 0 },
    },
    vertexShader: blurVert,
    fragmentShader: blurFrag,
    depthWrite: false,
    depthTest: false,
    toneMapped: false,
  });
}

export class BackgroundBlurEffect extends Effect {
  constructor(camera, { radius = 0.009 } = {}) {
    super('BackgroundBlurEffect', compositeFrag, {
      attributes: EffectAttribute.DEPTH,
      uniforms: new Map([
        ['uBlurred', new THREE.Uniform(null)],
        ['uNear', new THREE.Uniform(0.1)],
        ['uFar', new THREE.Uniform(100)],
        ['uFocus', new THREE.Uniform(4)],
        ['uStart', new THREE.Uniform(0.7)],
        ['uRamp', new THREE.Uniform(2.5)],
        ['uAmount', new THREE.Uniform(0)],
      ]),
    });
    this.camera = camera;
    this.radius = radius; // 3 sigma, as a fraction of the screen height
    const opts = { type: THREE.HalfFloatType, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter };
    this.rtA = new THREE.WebGLRenderTarget(1, 1, opts);
    this.rtB = new THREE.WebGLRenderTarget(1, 1, opts);
    this.rtA.texture.name = 'BgBlur.A';
    this.rtB.texture.name = 'BgBlur.B';
    this.passH = new ShaderPass(blurMaterial(true));
    this.passV = new ShaderPass(blurMaterial(false));
    this.uniforms.get('uBlurred').value = this.rtB.texture;
    this.focus = 4;
    this.amount = 0;
  }

  /** Where the blur begins behind the point in focus, and over what distance it comes to its full (metres). */
  setRange(start, ramp) {
    for (const u of [this.passH.fullscreenMaterial.uniforms, this.passV.fullscreenMaterial.uniforms]) { u.uStart.value = start; u.uRamp.value = ramp; }
    this.uniforms.get('uStart').value = start;
    this.uniforms.get('uRamp').value = ramp;
  }

  setDepthTexture(depthTexture) {
    this.passH.fullscreenMaterial.uniforms.depthBuffer.value = depthTexture;
  }

  update(renderer, inputBuffer) {
    const cam = this.camera;
    const set = (u) => {
      u.uNear.value = cam.near;
      u.uFar.value = cam.far;
      u.uFocus.value = this.focus;
    };
    const uh = this.passH.fullscreenMaterial.uniforms;
    const uv = this.passV.fullscreenMaterial.uniforms;
    set(uh); set(uv);
    const u = this.uniforms;
    u.get('uNear').value = cam.near;
    u.get('uFar').value = cam.far;
    u.get('uFocus').value = this.focus;
    u.get('uAmount').value = this.amount;
    // tap step: 6 taps = radius (3 sigma); scaled by amount so the blur grows in, not just fades in
    const h = this.rtA.height || 1, w = this.rtA.width || 1;
    const stepY = (this.radius * Math.max(this.amount, 0.35)) / 6;
    uh.uStep.value.set(stepY * h / w, 0);
    uv.uStep.value.set(0, stepY);
    this.passH.render(renderer, inputBuffer, this.rtA);
    this.passV.render(renderer, this.rtA, this.rtB);
  }

  setSize(width, height) {
    const w = Math.max(1, Math.round(width / 2)), h = Math.max(1, Math.round(height / 2));
    this.rtA.setSize(w, h);
    this.rtB.setSize(w, h);
  }

  dispose() {
    this.rtA.dispose();
    this.rtB.dispose();
    this.passH.dispose();
    this.passV.dispose();
    super.dispose();
  }
}
