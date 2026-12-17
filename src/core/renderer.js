import * as THREE from 'three';
import {
  EffectComposer, RenderPass, EffectPass, BloomEffect, ToneMappingEffect, ToneMappingMode,
  SMAAEffect, SMAAPreset, DepthOfFieldEffect, VignetteEffect,
} from 'postprocessing';
import { N8AOPostPass } from 'n8ao';
import { CameraMotionBlurEffect } from './motionBlur.js';

export const isMobile = /iPhone|iPad|iPod|Android/i.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent));

/**
 * Quality presets. "normal" targets a steady 60 fps on an iPhone 13 Pro Max; "ultra" adds
 * full-res AO, depth of field, SMAA and higher shadow/reflection resolution.
 */
export const PRESETS = {
  normal: { label: 'Обычное', maxDpr: 2, minDpr: 1.0, adaptive: true, aoHalf: true, aoSamples: 8, aoDenoise: 4, dof: false, smaa: false, shadow: 2048, shadowSpacing: 1.3, reflScale: 0.35 },
  ultra: { label: 'Ultra', maxDpr: 2, minDpr: 2, adaptive: false, aoHalf: false, aoSamples: 16, aoDenoise: 8, dof: true, smaa: true, shadow: 4096, shadowSpacing: 2.2, reflScale: 0.6 },
};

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

    this.dof = new DepthOfFieldEffect(camera, { focusDistance: 8, focusRange: 6, bokehScale: 2.2, resolutionScale: 0.5 });
    this.bloom = new BloomEffect({ intensity: 0.55, luminanceThreshold: 1.05, luminanceSmoothing: 0.35, mipmapBlur: true, radius: 0.7, levels: 6 });
    this.tone = new ToneMappingEffect({ mode: ToneMappingMode.ACES_FILMIC });
    this.vignette = new VignetteEffect({ offset: 0.32, darkness: 0.32 });
    this.smaa = new SMAAEffect({ preset: SMAAPreset.HIGH });

    this.finalPass = null;
    this.focusTarget = new THREE.Vector3(0, 1.2, 0);
    this.blurAmount = 0;
  }

  setQuality(preset) {
    this.preset = preset;
    const c = this.ao.configuration;
    c.halfRes = preset.aoHalf;
    c.aoSamples = preset.aoSamples;
    c.denoiseSamples = preset.aoDenoise;
    c.denoiseRadius = preset.aoHalf ? 6 : 12;
    if (this.finalPass) { this.composer.removePass(this.finalPass); this.finalPass.dispose?.(); }
    if (this.dofPass) { this.composer.removePass(this.dofPass); this.dofPass = null; }
    if (preset.dof) {
      this.dofPass = new EffectPass(this.camera, this.dof);
      this.composer.addPass(this.dofPass);
    }
    const effects = [this.bloom, this.tone, this.vignette];
    if (preset.smaa) effects.push(this.smaa);
    this.finalPass = new EffectPass(this.camera, ...effects);
    this.composer.addPass(this.finalPass);
  }

  setSize(w, h) { this.composer.setSize(w, h); }

  render(dt) {
    const motion = this.motionBlur.track(this.camera, dt);
    this.motionPass.enabled = motion > 1e-4;
    if (this.dofPass) {
      const d = this.camera.position.distanceTo(this.focusTarget);
      this.dof.cocMaterial.focusDistance = d;
      this.dof.cocMaterial.focusRange = Math.max(3.5, d * 0.55);
    }
    this.composer.render(dt);
  }
}
