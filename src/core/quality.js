import { loadTexture, releaseTexture } from './assets.js';

/**
 * Quality, automatic by default, with «Обычное» / «Ultra» as a manual priority on top.
 *
 * Two contexts:
 * - 'walk' (walking, the overview, flights): light. About 2x resolution, half-res AO, no depth blur.
 * - 'inspect' («Осмотреть» a look): the best the device allows. Full device resolution, and the
 *   rest of the hall softly blurred behind the figure.
 *
 * Changes of resolution reallocate the render targets, so they never happen while the picture
 * is still: on the way into «Осмотреть» the switch lands in the middle of the flight (motion blur
 * hides it), and the depth blur fades in over half a second. In «Авто» a governor also watches the
 * frame time and, if the device cannot hold ~50 fps, steps down a ladder: the AO's samples first,
 * then the resolution, never below a floor (1.75x on foot, so near leaves keep clean edges); it
 * climbs back after a while of comfortable frames.
 *
 * Nothing here was measured on an iPhone: these are targets, see REPORT.md.
 */
const dev = () => window.devicePixelRatio || 1;

/** The governor's ladder in «Авто», cheapest loss first: AO samples, then resolution (to the floor). */
const LADDER = [
  { ao: null, scale: 1 },
  { ao: { samples: 6, denoise: 3 }, scale: 1 },
  { ao: { samples: 4, denoise: 2 }, scale: 1 },
  { ao: { samples: 4, denoise: 2 }, scale: 0.875 },
  { ao: { samples: 4, denoise: 2 }, scale: 0.75 },
];
/** Lowest resolution the governor may reach: walking 1.75x (alpha-cut leaves step below that), a look 2x. */
const FLOOR = { walk: 1.75, inspect: 2 };

export const QUALITY = {
  auto: {
    label: 'Авто',
    walk: { dpr: 2, ao: { half: true, samples: 8, denoise: 4 }, blur: 0 },
    inspect: { dpr: 3, ao: { half: true, samples: 12, denoise: 6 }, blur: 1 },
    shadow: 2048, shadowSpacing: 1.3, tex4k: false, governor: true,
  },
  normal: {
    label: 'Обычное',
    walk: { dpr: 2, ao: { half: true, samples: 8, denoise: 4 }, blur: 0 },
    inspect: { dpr: 2, ao: { half: true, samples: 8, denoise: 4 }, blur: 1 },
    shadow: 2048, shadowSpacing: 1.3, tex4k: false, governor: false,
  },
  ultra: {
    label: 'Ultra',
    walk: { dpr: 3, ao: { half: false, samples: 16, denoise: 8 }, blur: 0 },
    inspect: { dpr: 3, ao: { half: false, samples: 16, denoise: 8 }, blur: 1 },
    shadow: 4096, shadowSpacing: 2.2, tex4k: true, governor: false,
  },
};

export class QualityManager {
  constructor({ renderer, post, resize, isMobile }) {
    this.renderer = renderer;
    this.post = post;
    this.resize = resize;
    this.isMobile = isMobile;
    this.key = 'auto';
    this.ctx = 'walk';
    this.pending = null;
    this.step = 0; // governor step on LADDER (auto only)
    this.perf = { acc: 0, n: 0, t: 0, good: 0 };
    this.dpr = 0;
    this.aoKey = '';
    this.sun = null;
    this.hiTex = null; // { list: [{ mat, slot, lo, hi }] } when 4K textures are on
    this.nearMaterials = [];
    this.listeners = new Set();
  }

  get profile() { return QUALITY[this.key]; }

  /** Lights and materials arrive after the renderer: hand them over once built. */
  attach({ sun, nearMaterials = [] }) {
    this.sun = sun;
    this.nearMaterials = nearMaterials;
    this.applyStatic();
    this.applyContext(true);
  }

  setManual(key) {
    this.key = QUALITY[key] ? key : 'auto';
    this.step = 0;
    this.applyStatic();
    this.applyContext(true);
    this.listeners.forEach((f) => f(this.key));
  }

  onChange(f) { this.listeners.add(f); }

  /** 'walk' or 'inspect'; with a delay (s) the switch lands mid-flight. */
  setContext(ctx, delay = 0) {
    if (ctx === this.ctx && !this.pending) return;
    this.pending = { ctx, t: delay };
    if (delay <= 0) this.flushPending();
  }

  flushPending() {
    if (!this.pending) return;
    this.ctx = this.pending.ctx;
    this.pending = null;
    this.applyContext(false);
  }

  /** Shadow map size, shadow filter spacing, 4K textures: only on a manual change. */
  applyStatic() {
    const P = this.profile;
    if (this.sun) {
      const s = this.sun.shadow;
      if (s.mapSize.x !== P.shadow) {
        s.mapSize.set(P.shadow, P.shadow);
        s.map?.dispose();
        s.map = null;
        this.renderer.shadowMap.needsUpdate = true;
      }
      s.radius = P.shadowSpacing;
    }
    this.setHiTex(P.tex4k);
  }

  applyContext(force) {
    const c = this.profile[this.ctx];
    const cut = this.profile.governor ? LADDER[this.step].ao : null;
    const ao = cut ? { ...c.ao, samples: Math.min(c.ao.samples, cut.samples), denoise: Math.min(c.ao.denoise, cut.denoise) } : c.ao;
    const aoKey = `${ao.half}${ao.samples}${ao.denoise}`;
    if (force || aoKey !== this.aoKey) { this.post.setAO(ao); this.aoKey = aoKey; }
    this.post.setBlur(c.blur);
    this.updateDpr(force);
  }

  targetDpr() {
    const c = this.profile[this.ctx];
    const cap = Math.min(dev(), c.dpr);
    if (!this.profile.governor) return cap;
    // never below the context's floor (pixelated leaves were the complaint), nor above the cap
    return Math.max(Math.min(cap, FLOOR[this.ctx]), Math.round(cap * LADDER[this.step].scale * 8) / 8);
  }

  updateDpr(force) {
    const d = this.targetDpr();
    if (!force && Math.abs(d - this.dpr) < 1e-3) return;
    this.dpr = d;
    this.renderer.setPixelRatio(d);
    this.resize();
  }

  /** Per frame: pending context switches, and the frame-time governor in «Авто». */
  update(dt, { measuring = true } = {}) {
    if (this.pending) {
      this.pending.t -= dt;
      if (this.pending.t <= 0) this.flushPending();
    }
    if (!this.profile.governor || !measuring) { this.perf.acc = 0; this.perf.n = 0; this.perf.t = 0; return; }
    const f = this.perf;
    f.acc += dt; f.n++; f.t += dt;
    if (f.t < 2) return;
    const avg = f.acc / f.n;
    f.acc = 0; f.n = 0; f.t = 0;
    if (avg > 1 / 48 && this.step < LADDER.length - 1) {
      this.step++;
      f.good = 0;
      this.applyContext(false);
    } else if (avg < 1 / 57 && this.step > 0) {
      // only try higher again after a while of comfortable frames
      if (++f.good >= 3) { this.step--; f.good = 0; this.applyContext(false); }
    } else f.good = 0;
  }

  /**
   * 4K maps for the surfaces seen close up (travertine floor, oak deck) in «Ultra».
   * On a phone only the floor's colour map, to stay well inside the browser's memory budget.
   */
  setHiTex(on) {
    if (on && !this.hiTex && this.nearMaterials.length) {
      const list = [];
      for (const { mat, name } of this.nearMaterials) {
        for (const [slot, suffix, srgb] of [['map', 'diff', true], ['normalMap', 'nor', false]]) {
          if (this.isMobile && (slot !== 'map' || name !== 'travertine4k')) continue;
          const lo = mat[slot];
          if (!lo) continue;
          const hi = loadTexture(`assets/tex/${name}_${suffix}.webp`, { srgb, repeat: [lo.repeat.x, lo.repeat.y], wrap: lo.wrapS });
          hi.offset.copy(lo.offset); hi.channel = lo.channel;
          mat[slot] = hi;
          list.push({ mat, slot, lo, hi });
        }
      }
      this.hiTex = { list };
    } else if (!on && this.hiTex) {
      for (const { mat, slot, lo, hi } of this.hiTex.list) { mat[slot] = lo; releaseTexture(hi); }
      this.hiTex = null;
    }
  }
}

