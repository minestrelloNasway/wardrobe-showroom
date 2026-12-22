import { loadTexture, releaseTexture } from './assets.js';
import { isMobile } from './renderer.js';

/**
 * Quality, automatic by default, with «Обычное» / «Ultra» as a manual priority on top.
 *
 * Contexts:
 * - 'walk' (walking, the overview, flights): light.
 * - 'inspect' («Осмотреть» a look): the best the mode allows, and the rest of the hall softly
 *   blurred behind the figure. 'shoe', a pair off the shoe wall, is the same with little
 *   screen-space AO, or none where the hall's light is baked: the niches carry their shade already, and on
 *   the flat stone right behind the pair it only showed as clouds.
 *
 * A phone is limited by pixels, not by geometry, so there the walk is drawn at 1.5x with the
 * hall's light baked (see scene/staticLight.js) and no screen-space AO; «Осмотреть» keeps its full
 * resolution and AO. `baked: false` is the live light: «Ultra» everywhere, and «Авто» on a computer.
 *
 * A change of resolution reallocates the render targets and shows as a jolt, so it only ever
 * happens while the camera stands still: on arrival at a look, before the flight back starts, and
 * for the governor (it watches the frame time in «Авто» and steps down a ladder if the device
 * cannot hold ~50 fps, never below the last rung) once the visitor has stopped.
 *
 * Nothing here was measured on an iPhone: these are targets, see REPORT.md.
 */
const dev = () => window.devicePixelRatio || 1;

const AO_LIGHT = { half: true, samples: 8, denoise: 4 };
const AO_FINE = { half: true, samples: 12, denoise: 6 };
const AO_FULL = { half: false, samples: 16, denoise: 8 };
const AO_LEAST = { half: true, samples: 4, denoise: 2 };
const AO_ULTRA_PHONE = { ...AO_FULL, half: true };

const DESKTOP = {
  auto: {
    label: 'Авто', baked: false,
    walk: { dpr: 2, ao: AO_LIGHT, blur: 0 },
    inspect: { dpr: 3, ao: AO_FINE, blur: 1 },
    shadow: 2048, large: false,
    // cheapest loss first: AO samples, then resolution, down to 1.75x on foot and 2x at a look
    ladder: [
      {},
      { ao: { samples: 6, denoise: 3 } },
      { ao: { samples: 4, denoise: 2 } },
      { ao: { samples: 4, denoise: 2 }, walk: 1.75, inspect: 2.625 },
      { ao: { samples: 4, denoise: 2 }, walk: 1.75, inspect: 2.25 },
    ],
  },
  normal: {
    label: 'Обычное', baked: true,
    walk: { dpr: 2, ao: null, blur: 0 },
    inspect: { dpr: 2, ao: AO_LIGHT, blur: 1 },
    shadow: 2048, large: false,
  },
  ultra: {
    label: 'Ultra', baked: false,
    walk: { dpr: 3, ao: AO_FULL, blur: 0 },
    inspect: { dpr: 3, ao: AO_FULL, blur: 1 },
    shadow: 4096, large: true,
  },
};

const PHONE = {
  auto: {
    ...DESKTOP.auto, baked: true,
    walk: { dpr: 1.5, ao: null, blur: 0 },
    ladder: [
      {},
      { ao: { samples: 6, denoise: 3 }, walk: 1.375, inspect: 2.5 },
      { ao: { samples: 4, denoise: 2 }, walk: 1.25, inspect: 2 },
    ],
  },
  normal: { ...DESKTOP.normal, walk: { dpr: 1.5, ao: null, blur: 0 } },
  // the same AO in both: switching it between half and full size would rebuild its shaders each time
  ultra: {
    ...DESKTOP.ultra,
    walk: { dpr: 2, ao: AO_ULTRA_PHONE, blur: 0 },
    inspect: { dpr: 3, ao: AO_ULTRA_PHONE, blur: 1 },
  },
};

/**
 * «Лёгкий»: not in the switch, offered only after the browser has dropped the hall's graphics
 * (see contextLost.js). The light of «Обычное» in a much smaller picture.
 */
const LITE = {
  ...DESKTOP.normal, label: 'Лёгкий',
  walk: { dpr: 1.25, ao: null, blur: 0 },
  inspect: { dpr: 1.5, ao: AO_LEAST, blur: 0 },
};

/** The modes for this kind of device; the keys and labels are the same on both. */
export const QUALITY = { ...(isMobile ? PHONE : DESKTOP), lite: LITE };

export class QualityManager {
  constructor({ renderer, post, resize }) {
    this.renderer = renderer;
    this.post = post;
    this.resize = resize;
    this.key = 'auto';
    this.ctx = 'walk';
    this.pending = null;
    this.step = 0; // rung of the ladder («Авто» only)
    this.wantDpr = false; // a new resolution is waiting for the camera to stand still
    this.perf = { acc: 0, n: 0, t: 0, good: 0 };
    this.dpr = 0;
    this.aoKey = '';
    this.sun = null;
    this.light = null;
    this.hiTex = null; // [{ at, slot, lo, hi }] while the large pictures are on
    this.large = [];
    this.listeners = new Set();
    this.onSwitch = null; // (manual) => void: the picture's buffers are being rebuilt (the counter marks those frames)
  }

  get profile() { return QUALITY[this.key]; }

  /** What the current context asks for. */
  get wanted() {
    const P = this.profile;
    return this.ctx === 'shoe' ? { ...P.inspect, ao: P.baked ? null : P.inspect.ao } : P[this.ctx];
  }

  /** Lights and materials arrive after the renderer: hand them over once built. */
  attach({ sun, light, large = [] }) {
    this.sun = sun;
    this.light = light;
    this.large = large;
    this.applyStatic();
    this.applyContext(true);
  }

  setManual(key) {
    this.key = QUALITY[key] ? key : 'auto';
    this.step = 0;
    this.onSwitch?.(true);
    this.applyStatic();
    this.applyContext(true);
    this.listeners.forEach((f) => f(this.key));
  }

  onChange(f) { this.listeners.add(f); }

  /** 'walk', 'inspect' or 'shoe'; with a delay (s) for the length of the flight there. */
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
    // leaving «Осмотреть»: the lighter picture is set at the press itself, before the camera moves off.
    // Waiting for a still camera here (as everywhere else) could miss it on slow frames or while a finger
    // was still turning the view, and the whole walk then went on at the resolution of «Осмотреть»
    if (this.targetDpr() < this.dpr && this.ctx === 'walk') this.updateDpr(false);
  }

  /** Baked or live light, shadow map size, large pictures: only on a manual change. */
  applyStatic() {
    const P = this.profile;
    this.light?.setBaked(P.baked);
    this.post.baked = P.baked;
    if (this.sun) {
      const s = this.sun.shadow;
      if (s.mapSize.x !== P.shadow) {
        s.mapSize.set(P.shadow, P.shadow);
        s.map?.dispose();
        s.map = null;
        this.renderer.shadowMap.needsUpdate = true;
      }
    }
    this.setHiTex(P.large);
  }

  applyContext(force) {
    const c = this.wanted;
    // where the walk has no AO of its own, it holds the settings of «Осмотреть» ready (and warmed up)
    const cut = this.rung.ao, base = c.ao ?? this.profile.inspect.ao;
    const ao = cut ? { ...base, samples: Math.min(base.samples, cut.samples), denoise: Math.min(base.denoise, cut.denoise) } : base;
    const aoKey = `${!!c.ao}${ao.half}${ao.samples}${ao.denoise}`;
    if (force || aoKey !== this.aoKey) { this.post.setAO(ao, { on: !!c.ao, now: force }); this.aoKey = aoKey; }
    this.post.aoGain = this.ctx === 'shoe' ? 0.35 : 1;
    this.post.setBlur(c.blur);
    if (force) this.updateDpr(true);
    else this.wantDpr = true;
  }

  /** The governor's current rung ({} outside «Авто» and at the top). */
  get rung() { return this.profile.ladder?.[this.step] ?? {}; }

  targetDpr() {
    return Math.min(dev(), this.wanted.dpr, this.rung[this.ctx === 'shoe' ? 'inspect' : this.ctx] ?? Infinity);
  }

  updateDpr(force) {
    this.wantDpr = false;
    const d = this.targetDpr();
    if (!force && Math.abs(d - this.dpr) < 1e-3) return;
    this.dpr = d;
    if (!force) this.onSwitch?.(false);
    this.renderer.setPixelRatio(d);
    this.resize();
  }

  /**
   * Per frame: pending context switches, and the frame-time governor in «Авто».
   * `still`: the camera has come to rest, so a new resolution will not show as a jolt.
   */
  update(dt, { measuring = true, still = true } = {}) {
    if (this.pending) {
      this.pending.t -= dt;
      if (this.pending.t <= 0) this.flushPending();
    }
    if (this.wantDpr && still) this.updateDpr(false);
    if (!this.profile.ladder || !measuring) { this.perf.acc = 0; this.perf.n = 0; this.perf.t = 0; return; }
    const f = this.perf;
    f.acc += dt; f.n++; f.t += dt;
    if (f.t < 2) return;
    const avg = f.acc / f.n;
    f.acc = 0; f.n = 0; f.t = 0;
    if (avg > 1 / 48 && this.step < this.profile.ladder.length - 1) {
      this.step++;
      f.good = 0;
      this.applyContext(false);
    } else if (avg < 1 / 57 && this.step > 0) {
      // only try higher again after a while of comfortable frames
      if (++f.good >= 3) { this.step--; f.good = 0; this.applyContext(false); }
    } else f.good = 0;
  }

  /**
   * Large pictures, in «Ultra» only: 4K for the floor and the deck seen close up, 2K for the leaves, 4K for
   * the sky (the list is made in main.js). On a phone just those marked `phone`, to stay well inside the
   * browser's memory budget. Each takes its place once it has arrived, never before: until then the usual one
   * stays. Leaving «Ultra» puts the usual ones back and frees the large ones, arrived or not.
   */
  setHiTex(on) {
    if (on && !this.hiTex && this.large.length) {
      const list = this.hiTex = [];
      for (const { at, slot, file, phone, ...how } of this.large) {
        const lo = at[slot];
        if (!lo || (isMobile && !phone)) continue;
        const hi = loadTexture(`assets/tex/${file}`, { ...how, repeat: [lo.repeat.x, lo.repeat.y], wrap: lo.wrapS });
        hi.offset.copy(lo.offset); hi.channel = lo.channel;
        list.push({ at, slot, lo, hi });
        hi.userData.loaded.then(() => { if (this.hiTex === list) at[slot] = hi; });
      }
    } else if (!on && this.hiTex) {
      for (const { at, slot, lo, hi } of this.hiTex) { at[slot] = lo; releaseTexture(hi); }
      this.hiTex = null;
    }
  }
}
