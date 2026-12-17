import * as THREE from 'three';
import {
  EffectComposer, RenderPass, EffectPass, BloomEffect, ToneMappingEffect, ToneMappingMode,
  SMAAEffect, SMAAPreset, VignetteEffect,
} from 'postprocessing';
import { N8AOPostPass } from 'n8ao';
import { CameraMotionBlurEffect } from './motionBlur.js';
import { BackgroundBlurEffect } from './bgBlur.js';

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
      aoRadius: 1.1, distanceFalloff: 0.8, intensity: 2.4, color: new THREE.Color(0x1d1712), gammaCorrection: false,
    });
    composer.addPass(this.ao);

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
  }

  /** One final pass, built once: bloom, ACES, vignette and SMAA (always on: no stair-steps on edges). */
  buildFinal() {
    if (this.finalPass) return;
    this.finalPass = new EffectPass(this.camera, this.bloom, this.tone, this.vignette, this.smaa);
    this.composer.addPass(this.finalPass);
  }

  setAO({ half, samples, denoise }) {
    this.buildFinal();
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
    if (this.dofPass.enabled) {
      this.dof.focus = this.camera.position.distanceTo(this.focusTarget);
      this.dof.amount = this.blur;
    }
    this.composer.render(dt);
  }
}
