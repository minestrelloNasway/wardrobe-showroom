import * as THREE from 'three';
import {
  EffectComposer, RenderPass, EffectPass, BloomEffect, ToneMappingEffect, ToneMappingMode,
  SMAAEffect, SMAAPreset, VignetteEffect,
} from 'postprocessing';
import { N8AOPostPass } from 'n8ao';
import { CameraMotionBlurEffect } from './motionBlur.js';
import { BackgroundBlurEffect } from './bgBlur.js';
import { staticUniforms } from '../scene/staticLight.js';

export const isMobile = /iPhone|iPad|iPod|Android/i.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent));

export function createRenderer(container) {
  const renderer = new THREE.WebGLRenderer({
    antialias: false, // AA via SMAA (ultra) / high DPR; MSAA would multiply postprocessing cost
    powerPreference: 'high-performance',
    stencil: false,
    depth: true,
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setSize(container.clientWidth, container.clientHeight);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.NoToneMapping; // done in post
  renderer.toneMappingExposure = 1.0;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.shadowMap.autoUpdate = false; // static scene: re-render shadows only when something moves
  container.appendChild(renderer.domElement);
  return renderer;
}

const AO_INTENSITY = 2.4;

export class PostFX {
  constructor(renderer, scene, camera) {
    this.renderer = renderer;
    this.scene = scene;
    this.camera = camera;
    const composer = new EffectComposer(renderer, { frameBufferType: THREE.HalfFloatType, multisampling: 0 });
    this.composer = composer;

    this.renderPass = new RenderPass(scene, camera);
    composer.addPass(this.renderPass);

    const size = renderer.getDrawingBufferSize(new THREE.Vector2());
    this.ao = new N8AOPostPass(scene, camera, size.x, size.y);
    Object.assign(this.ao.configuration, {
      aoRadius: 1.1, distanceFalloff: 0.8, intensity: AO_INTENSITY, color: new THREE.Color(0x1d1712), gammaCorrection: false,
    });
    composer.addPass(this.ao);
    this.baked = false; // the hall's own light is baked: its occlusion volume fills in where this AO is off
    this.aoTarget = 1; // 0: off (the walk on a phone), 1: on; eased in render()
    this.aoLevel = 1;
    this.noAO = false; // debug: compare without any ambient occlusion

    this.motionBlur = new CameraMotionBlurEffect({ shutter: 0.45, maxLen: 0.025 });
    this.motionPass = new EffectPass(camera, this.motionBlur);
    composer.addPass(this.motionPass);

    // «Осмотреть»: the hall behind the figure goes softly out of focus (faded in and out, see setBlur)
    this.dof = new BackgroundBlurEffect(camera);
    this.dofPass = new EffectPass(camera, this.dof);
    this.dofPass.enabled = false;
    composer.addPass(this.dofPass);
    this.blur = 0;
    this.blurTarget = 0;
    this.bloom = new BloomEffect({ intensity: 0.55, luminanceThreshold: 1.05, luminanceSmoothing: 0.35, mipmapBlur: true, radius: 0.7, levels: 6 });
    this.tone = new ToneMappingEffect({ mode: ToneMappingMode.ACES_FILMIC });
    this.vignette = new VignetteEffect({ offset: 0.32, darkness: 0.32 });
    this.smaa = new SMAAEffect({ preset: SMAAPreset.HIGH });

    this.finalPass = null;
    this.focusTarget = new THREE.Vector3(0, 1.2, 0);
    this.blurAmount = 0;
    this.aoGain = this.aoGainNow = 1; // less of the screen-space AO where it has little to add (eased in render())
  }

  /** One final pass, built once: bloom, ACES, vignette and SMAA (always on: no stair-steps on edges). */
  buildFinal() {
    if (this.finalPass) return;
    this.finalPass = new EffectPass(this.camera, this.bloom, this.tone, this.vignette, this.smaa);
    this.composer.addPass(this.finalPass);
  }

  /** Screen-space AO: its settings, and whether it is on. The pass fades in and out against the baked occlusion. */
  setAO({ half, samples, denoise }, { on = true, now = false } = {}) {
    this.buildFinal();
    this.aoTarget = on ? 1 : 0;
    if (now) this.aoLevel = this.aoTarget;
    const c = this.ao.configuration;
    c.halfRes = half;
    c.aoSamples = samples;
    c.denoiseSamples = denoise;
    c.denoiseRadius = half ? 6 : 12;
  }

  /** 0..1: how much the background is blurred (eased in render()). */
  setBlur(v) { this.blurTarget = v; }

  setSize(w, h) { this.composer.setSize(w, h); }

  render(dt) {
    const motion = this.motionBlur.track(this.camera, dt);
    this.motionPass.enabled = motion > 1e-4;
    this.blur += (this.blurTarget - this.blur) * (1 - Math.exp(-4 * Math.max(dt, 0)));
    if (Math.abs(this.blur - this.blurTarget) < 0.003) this.blur = this.blurTarget;
    this.dofPass.enabled = this.blur > 0.01;
    this.aoLevel += (this.aoTarget - this.aoLevel) * (1 - Math.exp(-4 * Math.max(dt, 0)));
    if (!this.baked || Math.abs(this.aoLevel - this.aoTarget) < 0.01) this.aoLevel = this.aoTarget;
    this.ao.enabled = this.aoLevel > 0.01 && !this.noAO;
    this.aoGainNow += (this.aoGain - this.aoGainNow) * (1 - Math.exp(-3 * Math.max(dt, 0)));
    this.ao.configuration.intensity = AO_INTENSITY * this.aoLevel * this.aoGainNow;
    staticUniforms.uOccAmount.value = this.baked && !this.noAO ? 1 - this.aoLevel : 0;
    if (this.dofPass.enabled) {
      this.dof.focus = this.camera.position.distanceTo(this.focusTarget);
      this.dof.amount = this.blur;
    }
    this.composer.render(dt);
  }

  /**
   * One frame with every pass switched on, so none of them compiles later: the walk's blur in
   * motion, the depth blur and the AO of «Осмотреть».
   */
  warm() {
    this.buildFinal();
    const passes = [this.ao, this.motionPass, this.dofPass], was = passes.map((p) => p.enabled);
    this.dof.focus = 3; this.dof.amount = 1;
    for (const p of passes) p.enabled = !(p === this.ao && this.noAO);
    this.composer.render(1 / 60);
    passes.forEach((p, i) => { p.enabled = was[i]; });
  }
}
