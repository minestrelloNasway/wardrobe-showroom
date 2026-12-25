import * as THREE from 'three';

/**
 * Look styles. Each podium gets its own restrained key / contour light, ring and under-glow
 * from its look's style; when the camera flies to a podium the whole hall eases into that
 * style's atmosphere (daylight, haze, background, vignette) over the length of the flight.
 * Quiet luxury: only white-balance and level shifts, never coloured light.
 */

/** Colour of a black body at `k` kelvin, linear, luminance 1, pulled toward white by `restraint`. */
export function kelvin(k, restraint = 0.5) {
  const t = k / 100;
  let r, g, b;
  if (t <= 66) {
    r = 255;
    g = 99.4708025861 * Math.log(t) - 161.1195681661;
    b = t <= 19 ? 0 : 138.5177312231 * Math.log(t - 10) - 305.0447927307;
  } else {
    r = 329.698727446 * Math.pow(t - 60, -0.1332047592);
    g = 288.1221695283 * Math.pow(t - 60, -0.0755148492);
    b = 255;
  }
  const c = new THREE.Color().setRGB(
    THREE.MathUtils.clamp(r, 0, 255) / 255,
    THREE.MathUtils.clamp(g, 0, 255) / 255,
    THREE.MathUtils.clamp(b, 0, 255) / 255,
    THREE.SRGBColorSpace,
  );
  const lum = c.r * 0.2126 + c.g * 0.7152 + c.b * 0.0722;
  c.multiplyScalar(1 / lum);
  return new THREE.Color(1, 1, 1).lerp(c, restraint);
}

// atmosphere of the hall while a look is in focus
const NEUTRAL_ATM = {
  sun: 2.6, sunColor: new THREE.Color(0xfff3e4), hemi: 0.35, env: 1.0, bg: 1.35,
  fog: 0.022, fogColor: new THREE.Color(0xe8dfd2), vignette: 0.32, bloom: 0.55,
};
const NEUTRAL_SUN_INV = new THREE.Color(1 / NEUTRAL_ATM.sunColor.r, 1 / NEUTRAL_ATM.sunColor.g, 1 / NEUTRAL_ATM.sunColor.b);
// accent over each look, like in a shop: always warm and barely there (kelvin, level, inner/outer cone°)
const NEUTRAL_POD = { spotK: 3200, spot: 1.0, cone: [7, 17] };

export const STYLES = {
  neutral: { label: '', atm: NEUTRAL_ATM, pod: NEUTRAL_POD },
  'old-money': {
    label: 'Олд мани',
    aliases: ['олд мани', 'old money'],
    // warm evening, soft haze, the ring barely there
    atm: { sun: 2.0, sunColor: kelvin(4300, 0.55), hemi: 0.27, env: 0.85, bg: 1.1, fog: 0.03, fogColor: new THREE.Color(0xe8d9c6), vignette: 0.4, bloom: 0.5 },
    pod: { spotK: 2900, spot: 1.1, cone: [7, 17] },
  },
  'smart-casual': {
    label: 'Смарт-кэжуал',
    aliases: ['смарт-кэжуал', 'смарт кэжуал', 'smart casual'],
    // neutral and even
    atm: { sun: 2.4, sunColor: kelvin(5200, 0.5), hemi: 0.32, env: 0.95, bg: 1.3, fog: 0.02, fogColor: new THREE.Color(0xe5e1db), vignette: 0.35, bloom: 0.48 },
    pod: { spotK: 3400, spot: 1.0, cone: [7, 16] },
  },
  casual: {
    label: 'Кэжуал',
    aliases: ['кэжуал', 'casual'],
    // daylight from the dome, almost no haze
    atm: { sun: 3.0, sunColor: kelvin(5600, 0.5), hemi: 0.45, env: 1.1, bg: 1.55, fog: 0.008, fogColor: new THREE.Color(0xede8e0), vignette: 0.26, bloom: 0.45 },
    pod: { spotK: 3600, spot: 0.75, cone: [8, 18] },
  },
  streetwear: {
    label: 'Стритвир',
    aliases: ['стритвир', 'стрит', 'streetwear', 'street'],
    // cooler and more contrast (less fill), no colour
    atm: { sun: 2.8, sunColor: kelvin(6200, 0.5), hemi: 0.2, env: 0.72, bg: 1.25, fog: 0.015, fogColor: new THREE.Color(0xdedcd8), vignette: 0.42, bloom: 0.45 },
    pod: { spotK: 3600, spot: 1.05, cone: [6, 15] },
  },
  formal: {
    label: 'Строгое',
    aliases: ['строгое', 'строгий', 'подрясник', 'formal'],
    // neutral and hushed, the hall a step quieter, nothing extra (stage 4: softened, it was the one jump)
    atm: { sun: 1.85, sunColor: kelvin(5000, 0.5), hemi: 0.2, env: 0.68, bg: 0.9, fog: 0.03, fogColor: new THREE.Color(0xc6bfb6), vignette: 0.48, bloom: 0.38 },
    pod: { spotK: 3500, spot: 0.8, cone: [6, 15] },
  },
};

const norm = (s) => String(s).toLowerCase().replace(/ё/g, 'е').replace(/[\s_\-–—]+/g, '');
const LOOKUP = new Map();
for (const [key, def] of Object.entries(STYLES)) {
  LOOKUP.set(norm(key), key);
  if (def.label) LOOKUP.set(norm(def.label), key);
  for (const a of def.aliases || []) LOOKUP.set(norm(a), key);
}

/** "Олд мани" / "old-money" / "OLD MONEY" -> 'old-money'; unknown or empty -> 'neutral'. */
export function resolveStyle(value) {
  if (!value) return 'neutral';
  const key = LOOKUP.get(norm(value));
  if (!key) console.warn(`config.json: неизвестный стиль "${value}" — используется нейтральный`);
  return key || 'neutral';
}

export const ACCENT_LEVEL = { value: 26 }; // radiant intensity of the accent cans (cd-like, before style factor)

/** Accent light of a look for the shader arrays. */
export function accentLight(styleKey) {
  const p = STYLES[styleKey]?.pod || NEUTRAL_POD;
  return {
    spot: kelvin(p.spotK, 0.45).multiplyScalar(ACCENT_LEVEL.value * p.spot),
    cone: new THREE.Vector2(Math.cos(THREE.MathUtils.degToRad(p.cone[0])), Math.cos(THREE.MathUtils.degToRad(p.cone[1]))),
  };
}

/**
 * The same atmosphere on a winter day: an overcast sky gives less sun and more light from everywhere, all of it
 * colder, and the haze loses its warmth. The hall stays as light as in summer; what is warm in it are its own lines.
 */
const WINTER_SUN = new THREE.Color(0.84, 0.97, 1.16), WINTER_HAZE = new THREE.Color(0xdbe3ea);
const winterAtm = (a) => ({
  ...a, sun: a.sun * 0.6, sunColor: a.sunColor.clone().multiply(WINTER_SUN), hemi: a.hemi * 1.3, env: a.env * 1.04,
  fog: a.fog * 0.8, fogColor: a.fogColor.clone().lerp(WINTER_HAZE, 0.75),
});

/** Eases the hall's lighting between style atmospheres. */
export class Atmosphere {
  constructor({ scene, sun, hemi, post, winter = false }) {
    Object.assign(this, { scene, sun, hemi, post });
    this.season = winter ? winterAtm : (a) => a;
    this.neutral = this.season(NEUTRAL_ATM);
    this.cur = cloneAtm(this.neutral);
    this.from = cloneAtm(this.neutral);
    this.to = cloneAtm(this.neutral);
    this.t = 1;
    this.dur = 1;
    this.key = 'neutral';
    this.apply();
  }

  set(styleKey, duration = 1.2) {
    const def = STYLES[styleKey] || STYLES.neutral;
    if (styleKey === this.key && this.t >= 1) return;
    this.key = styleKey;
    this.from = cloneAtm(this.cur);
    this.to = cloneAtm(this.season(def.atm));
    this.t = 0;
    this.dur = Math.max(0.05, duration);
  }

  update(dt) {
    if (this.t >= 1) return;
    this.t = Math.min(1, this.t + dt / this.dur);
    const e = this.t * this.t * (3 - 2 * this.t);
    const a = this.from, b = this.to, c = this.cur;
    for (const k of Object.keys(c)) {
      if (c[k].isColor) c[k].copy(a[k]).lerp(b[k], e);
      else c[k] = a[k] + (b[k] - a[k]) * e;
    }
    this.apply();
  }

  apply() {
    const c = this.cur, s = this.scene;
    this.sun.intensity = c.sun;
    this.sun.color.copy(c.sunColor);
    this.hemi.intensity = c.hemi;
    s.environmentIntensity = c.env;
    s.backgroundIntensity = c.bg;
    if (s.fog) { s.fog.density = c.fog; s.fog.color.copy(c.fogColor); }
    this.post.vignette.darkness = c.vignette;
    this.post.bloom.intensity = c.bloom;
    // the dome's sunbeams follow the sun: dimmer and cooler or warmer with it
    if (this.shafts) {
      const u = this.shafts.material.uniforms;
      this.shaftBase ??= { strength: u.uStrength.value, color: u.uColor.value.clone() };
      u.uStrength.value = this.shaftBase.strength * (c.sun / NEUTRAL_ATM.sun);
      u.uColor.value.copy(this.shaftBase.color).multiply(c.sunColor).multiply(NEUTRAL_SUN_INV);
    }
  }

  /** The sunbeams mesh (see shafts.js), added once the environment is baked. */
  attachShafts(mesh) { this.shafts = mesh; this.apply(); }

  /**
   * The current light relative to the neutral hall, for scans (their own light is baked in):
   * `level` is the sun's intensity ratio, `color` its colour ratio per channel. Writes into `out`.
   */
  lightRatio(out = { level: 1, color: new THREE.Color() }) {
    const n = this.neutral.sunColor, c = this.cur.sunColor;
    out.level = this.cur.sun / this.neutral.sun;
    out.color.setRGB(c.r / n.r, c.g / n.g, c.b / n.b);
    return out;
  }
}

function cloneAtm(a) {
  const o = {};
  for (const [k, v] of Object.entries(a)) o[k] = v?.isColor ? v.clone() : v;
  return o;
}
