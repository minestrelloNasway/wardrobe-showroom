import * as THREE from 'three';

/**
 * On-screen performance counter, for checking on the phone itself (nothing here can be measured
 * from the desktop build machine). Off by default; on with a triple tap on the title, the H key or
 * ?hud. Shows frame rate, slow frames, resolution, draw calls and a memory estimate, and runs a
 * 20-second measurement whose result can be copied and sent back.
 */
const WINDOW = 600; // frame intervals kept for the rolling figures (about 10 s at 60 fps)
const JANK_MS = 25; // a frame this long is a visible stutter at 60 Hz (more than 1.5 frames)
const SWITCH_MS = 700; // slow frames this soon after a change of quality or resolution are put down to it
const SETTLE_MS = 3000; // after the visitor picks another mode: its 4K map and shadows arrive, then the count starts afresh
const STORE = 'hud.v1';

const fmt = (v, d = 0) => (Number.isFinite(v) ? v.toFixed(d).replace('.', ',') : '—');
const mb = (b) => (b >= 0 ? `${fmt(b / 1048576, b < 10 * 1048576 ? 1 : 0)} МБ` : '—');

/** Frame statistics over a list of intervals in ms; the ones caused by a switch of quality are stored negative. */
function stats(signed) {
  let switched = 0;
  const ms = signed.map((v) => { if (v < -JANK_MS) switched++; return Math.abs(v); });
  const n = ms.length;
  if (!n) return null;
  const sorted = Float64Array.from(ms).sort();
  const total = sorted.reduce((a, b) => a + b, 0);
  const worst = Math.max(1, Math.ceil(n * 0.01));
  let worstSum = 0;
  for (let k = n - worst; k < n; k++) worstSum += sorted[k];
  let jank = 0;
  for (const v of sorted) if (v > JANK_MS) jank++;
  return {
    frames: n,
    seconds: total / 1000,
    fps: (n * 1000) / total,
    low1: 1000 / (worstSum / worst), // «1% low»: the mean of the slowest 1% of frames, as fps
    p95: sorted[Math.min(n - 1, Math.floor(n * 0.95))],
    max: sorted[n - 1],
    jank,
    switched, // of those slow frames, how many fell on a switch of quality or resolution
  };
}

const BPP = {
  [THREE.UnsignedByteType]: 1, [THREE.ByteType]: 1, [THREE.HalfFloatType]: 2, [THREE.FloatType]: 4,
  [THREE.UnsignedShortType]: 2, [THREE.ShortType]: 2, [THREE.UnsignedIntType]: 4, [THREE.IntType]: 4,
  [THREE.UnsignedInt248Type]: 1,
};
const CHANNELS = { [THREE.RedFormat]: 1, [THREE.RedIntegerFormat]: 1, [THREE.RGFormat]: 2, [THREE.RGIntegerFormat]: 2, [THREE.DepthFormat]: 1 };
const texelBytes = (t) => (BPP[t.type] ?? 1) * (CHANNELS[t.format] ?? 4);
const hasMips = (t) => t.generateMipmaps !== false && t.minFilter !== THREE.LinearFilter && t.minFilter !== THREE.NearestFilter;

function imageSize(img) {
  if (!img) return [0, 0, 1];
  if (Array.isArray(img)) { const [w, h] = imageSize(img[0]); return [w, h, img.length]; } // cube faces
  return [img.width || img.videoWidth || 0, img.height || img.videoHeight || 0, img.depth || 1];
}

/**
 * A rough estimate of GPU memory, from what the scene holds: image textures, render targets
 * (screen-size buffers of the post chain, shadow maps) and geometry. Drivers add their own
 * overhead and the browser does not report the real figure, so this is a lower bound.
 */
function estimateMemory(renderer, scene, roots) {
  const seen = new Set();
  let textures = 0, targets = 0, geometry = 0;
  const addTexture = (t) => {
    if (!t || !t.isTexture || seen.has(t) || t.isRenderTargetTexture) return;
    seen.add(t);
    const [w, h, d] = imageSize(t.image);
    textures += w * h * d * texelBytes(t) * (hasMips(t) ? 4 / 3 : 1);
  };
  const addTarget = (rt) => {
    if (!rt || seen.has(rt)) return;
    seen.add(rt);
    const texs = rt.textures || [rt.texture];
    const n = rt.width * rt.height * (rt.depth || 1);
    for (const t of texs) targets += n * texelBytes(t) * (t.generateMipmaps ? 4 / 3 : 1);
    if (rt.depthBuffer || rt.depthTexture) targets += n * 4;
  };
  scene.traverse((o) => {
    if (o.geometry && !seen.has(o.geometry)) {
      seen.add(o.geometry);
      const g = o.geometry;
      for (const a of Object.values(g.attributes || {})) geometry += a.array?.byteLength || a.data?.array?.byteLength || 0;
      if (g.index) geometry += g.index.array.byteLength;
    }
    if (o.isInstancedMesh) geometry += o.instanceMatrix.array.byteLength + (o.instanceColor?.array.byteLength || 0);
    if (o.isLight && o.shadow?.map) addTarget(o.shadow.map);
    const mats = Array.isArray(o.material) ? o.material : o.material ? [o.material] : [];
    for (const m of mats) {
      for (const v of Object.values(m)) if (v?.isTexture) addTexture(v);
      if (m.uniforms) for (const u of Object.values(m.uniforms)) if (u?.value?.isTexture) addTexture(u.value);
    }
  });
  addTexture(scene.background);
  addTexture(scene.environment);
  // render targets of the post chain, found by walking its objects
  const visit = (obj, depth) => {
    if (!obj || typeof obj !== 'object' || seen.has(obj) || depth > 5) return;
    if (obj.isWebGLRenderTarget || obj.isRenderTarget) { addTarget(obj); return; }
    if (obj.isTexture || obj.isObject3D || obj.isMaterial || obj.isBufferGeometry || obj === renderer || ArrayBuffer.isView(obj)) return;
    seen.add(obj);
    for (const v of Array.isArray(obj) ? obj : Object.values(obj)) if (v && typeof v === 'object') visit(v, depth + 1);
  };
  for (const r of roots) visit(r, 0);
  const buf = renderer.getDrawingBufferSize(new THREE.Vector2());
  targets += buf.x * buf.y * 8; // the canvas itself: colour and depth
  return { textures, targets, geometry };
}

function deviceLine() {
  const ua = navigator.userAgent;
  const ios = /OS (\d+[_\d]*) like Mac OS X/.exec(ua);
  const dev = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Mac/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : 'другое';
  const browser = /CriOS|Chrome/.test(ua) ? 'Chrome' : /Safari/.test(ua) ? 'Safari' : 'браузер';
  return `${dev}${ios ? ` iOS ${ios[1].replace(/_/g, '.')}` : ''}, ${browser} · экран ${screen.width}×${screen.height} @${window.devicePixelRatio}x`;
}

export class PerfHud {
  /**
   * @param {object} o
   * @param {THREE.WebGLRenderer} o.renderer
   * @param {THREE.Scene} o.scene
   * @param {object[]} o.roots objects that own render targets (the post chain)
   * @param {() => object} o.state current mode, quality and scans, for the panel and the report
   * @param {{ start: () => void, stop: () => void, isOn: () => boolean, save?: () => any, restore?: (at: any) => void }} o.cinematic
   *   save/restore: where the camera was before the Cinematic measurement, to fly back there after it
   */
  constructor({ renderer, scene, roots, state, cinematic }) {
    this.renderer = renderer;
    this.scene = scene;
    this.roots = roots;
    this.state = state;
    this.cinematic = cinematic;
    this.on = false;
    this.ring = new Float32Array(WINDOW);
    this.count = 0;
    this.last = 0;
    this.calls = 0;
    this.tris = 0;
    this.tick = 0;
    this.memT = 0;
    this.mem = null;
    this.bench = null;
    this.benchLength = 20; // seconds
    this.now = 0;
    this.switchedAt = -Infinity;
    this.restartAt = 0; // the rolling figures start afresh at this time (0: not waiting)
    renderer.info.autoReset = false; // the post chain renders several passes a frame: count them all
    this.build();
    // a hidden tab stops the frames: the gap until it comes back is not a slow frame
    document.addEventListener('visibilitychange', () => { this.last = 0; });
  }

  build() {
    const el = document.createElement('aside');
    el.className = 'hud';
    el.hidden = true;
    el.setAttribute('aria-label', 'Счётчик производительности');
    el.innerHTML = `
      <div class="hud__head"><span>Счётчик</span><button class="hud__x" type="button" aria-label="Скрыть счётчик">&times;</button></div>
      <div class="hud__big"><b data-k="fps">—</b><span>fps</span></div>
      <dl class="hud__rows">
        <dt>1% low</dt><dd data-k="low">—</dd>
        <dt>кадр p95</dt><dd data-k="p95">—</dd>
        <dt>рывки</dt><dd data-k="jank">—</dd>
        <dt>из них смена качества</dt><dd data-k="sw">—</dd>
        <dt>качество</dt><dd data-k="q">—</dd>
        <dt>AO</dt><dd data-k="ao">—</dd>
        <dt>разрешение</dt><dd data-k="dpr">—</dd>
        <dt>буфер</dt><dd data-k="buf">—</dd>
        <dt>вызовы</dt><dd data-k="calls">—</dd>
        <dt>треугольники</dt><dd data-k="tris">—</dd>
        <dt>текстуры</dt><dd data-k="tex">—</dd>
        <dt>буферы</dt><dd data-k="rt">—</dd>
        <dt>геометрия</dt><dd data-k="geo">—</dd>
        <dt>JS</dt><dd data-k="heap">—</dd>
        <dt>сканы</dt><dd data-k="scans">—</dd>
      </dl>
      <div class="hud__bench">
        <button type="button" data-bench="cinematic">Замер: Cinematic, 20 с</button>
        <button type="button" data-bench="walk">Замер: прогулка, 20 с</button>
      </div>
      <div class="hud__status" data-k="status"></div>
      <div class="hud__result" hidden>
        <textarea readonly rows="7" spellcheck="false"></textarea>
        <button type="button" class="hud__copy">Копировать</button>
      </div>`;
    document.body.appendChild(el);
    this.el = el;
    this.k = Object.fromEntries([...el.querySelectorAll('[data-k]')].map((n) => [n.dataset.k, n]));
    this.result = el.querySelector('.hud__result');
    this.text = el.querySelector('textarea');
    el.querySelector('.hud__x').addEventListener('click', () => this.toggle(false));
    el.querySelectorAll('[data-bench]').forEach((b) => b.addEventListener('click', () => this.startBench(b.dataset.bench)));
    el.querySelector('.hud__copy').addEventListener('click', () => this.copy());
  }

  toggle(on = !this.on) {
    this.on = on;
    this.el.hidden = !on;
    this.count = 0;
    this.last = 0;
    if (!on && this.bench) this.endBench('скрыт счётчик');
    try { localStorage.setItem(STORE, on ? '1' : '0'); } catch { /* not remembered */ }
  }

  restore() {
    let saved = null;
    try { saved = localStorage.getItem(STORE); } catch { /* storage off */ }
    if (saved === '1') this.toggle(true);
  }

  /** The quality or the resolution is changing. `manual`: another mode was picked, so its figures start from zero. */
  noteSwitch(manual) {
    this.switchedAt = performance.now();
    if (manual) this.restartAt = this.switchedAt + SETTLE_MS;
  }

  /** Call at the start of every frame with the rAF timestamp. */
  begin(time) {
    this.renderer.info.reset();
    if (!this.on) return;
    this.now = time;
    if (this.restartAt && time >= this.restartAt) { this.restartAt = 0; this.count = 0; }
    if (this.bench && this.bench.t0 === null) this.bench.t0 = time;
    if (this.last) {
      const d = time - this.last;
      if (d > 0 && d < 10000) {
        const v = time - this.switchedAt < SWITCH_MS + d ? -d : d;
        this.ring[this.count % WINDOW] = v;
        this.count++;
        if (this.bench) this.bench.ms.push(v);
      }
    }
    this.last = time;
  }

  /** Call after the frame is drawn. */
  end(dt) {
    if (!this.on) return;
    const r = this.renderer.info.render;
    this.calls = r.calls;
    this.tris = r.triangles;
    if (this.bench) {
      this.bench.calls += r.calls;
      this.bench.tris += r.triangles;
      this.bench.n++;
      // real time, not the frame's (clamped) step: a slow phone still measures 20 s
      const left = this.bench.length - (this.now - this.bench.t0) / 1000;
      if (this.bench.kind === 'cinematic' && this.bench.started && !this.cinematic.isOn()) this.endBench('прерван касанием', { touched: true });
      else if (left <= 0) this.endBench();
      else this.k.status.textContent = `Идёт замер… ${Math.ceil(left)} с${this.bench.kind === 'cinematic' ? ' · не трогайте экран' : ' · ходите по залу'}`;
      if (this.bench && this.cinematic.isOn()) this.bench.started = true;
    }
    this.tick += dt;
    this.memT -= dt;
    if (this.memT <= 0) { this.mem = estimateMemory(this.renderer, this.scene, this.roots); this.memT = 2; }
    if (this.tick >= 0.5) { this.tick = 0; this.paint(); }
  }

  window() {
    const n = Math.min(this.count, WINDOW);
    const out = new Array(n);
    for (let k = 0; k < n; k++) out[k] = this.ring[(this.count - n + k) % WINDOW];
    return out;
  }

  paint() {
    const all = this.window();
    const s = stats(all);
    const lastSec = [];
    for (let k = all.length - 1, t = 0; k >= 0 && t < 1000; k--) { t += Math.abs(all[k]); lastSec.push(all[k]); }
    const now = stats(lastSec);
    const st = this.state();
    this.k.fps.textContent = now ? fmt(now.fps) : '—';
    this.k.low.textContent = s ? `${fmt(s.low1)} fps` : '—';
    this.k.p95.textContent = s ? `${fmt(s.p95, 1)} мс` : '—';
    this.k.jank.textContent = s ? `${s.jank} за ${fmt(s.seconds)} с` : '—';
    this.k.sw.textContent = s ? String(s.switched) : '—';
    this.k.q.textContent = st.quality;
    this.k.ao.textContent = st.ao;
    this.k.dpr.textContent = `${fmt(st.dpr, 2)}×`;
    this.k.buf.textContent = st.buffer;
    this.k.calls.textContent = String(this.calls);
    this.k.tris.textContent = `${fmt(this.tris / 1000)} тыс.`;
    this.k.tex.textContent = this.mem ? `≈ ${mb(this.mem.textures)}` : '—';
    this.k.rt.textContent = this.mem ? `≈ ${mb(this.mem.targets)}` : '—';
    this.k.geo.textContent = this.mem ? `≈ ${mb(this.mem.geometry)}` : '—';
    const heap = performance.memory?.usedJSHeapSize;
    this.k.heap.textContent = heap ? mb(heap) : 'нет данных';
    this.k.scans.textContent = st.scans + (st.shoes ?? '');
  }

  startBench(kind) {
    if (this.bench) return;
    this.result.hidden = true;
    this.bench = { kind, length: this.benchLength, t0: null, ms: [], calls: 0, tris: 0, n: 0, started: false, at: new Date(), before: this.state() };
    if (kind === 'cinematic') { this.bench.home = this.cinematic.save?.(); this.cinematic.start(); }
    this.k.status.textContent = 'Идёт замер…';
  }

  endBench(reason = '', { touched = false } = {}) {
    const b = this.bench;
    this.bench = null;
    if (b.kind === 'cinematic' && this.cinematic.isOn()) this.cinematic.stop();
    // back to where the measurement started; after a touch the visitor is steering already
    if (b.kind === 'cinematic' && b.home && !touched) this.cinematic.restore?.(b.home);
    const s = stats(b.ms);
    const st = this.state();
    const mem = estimateMemory(this.renderer, this.scene, this.roots);
    const heap = performance.memory?.usedJSHeapSize;
    const when = `${b.at.toLocaleDateString('ru-RU')} ${b.at.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}`;
    const lines = [
      `Гардероб · замер «${b.kind === 'cinematic' ? 'Cinematic' : 'прогулка'}», ${b.length} с · ${when}${reason ? ` · ${reason}` : ''}`,
      `Устройство: ${deviceLine()}`,
      `Качество: ${st.quality} · AO ${st.ao} · разрешение ${fmt(b.before.dpr, 2)}× → ${fmt(st.dpr, 2)}× · буфер ${st.buffer}`,
      s
        ? `Кадры: ${s.frames} за ${fmt(s.seconds, 1)} с · среднее ${fmt(s.fps, 1)} fps · 1% low ${fmt(s.low1)} fps · p95 ${fmt(s.p95, 1)} мс · худший ${fmt(s.max)} мс · рывков > ${JANK_MS} мс: ${s.jank}, из них при смене качества: ${s.switched}`
        : 'Кадры: нет данных',
      `Отрисовка (в среднем за кадр): ${fmt(b.calls / Math.max(1, b.n))} вызовов · ${fmt(b.tris / Math.max(1, b.n) / 1000)} тыс. треугольников`,
      `Память (оценка снизу): текстуры ${mb(mem.textures)} · буферы ${mb(mem.targets)} · геометрия ${mb(mem.geometry)} · JS ${heap ? mb(heap) : 'нет данных'}`,
      `Сканы: ${st.scans}${st.shoes ?? ''} · режим: ${st.mode}`,
    ];
    this.text.value = lines.join('\n');
    this.result.hidden = false;
    this.k.status.textContent = reason ? `Замер ${reason}.` : 'Замер готов.';
    this.paint();
  }

  async copy() {
    const txt = this.text.value;
    try {
      await navigator.clipboard.writeText(txt);
      this.k.status.textContent = 'Скопировано.';
    } catch {
      // the clipboard can be closed to a framed page: leave the text selected for the system menu
      this.text.focus();
      this.text.setSelectionRange(0, txt.length);
      this.k.status.textContent = 'Текст выделен: скопируйте через меню.';
    }
  }
}

/** Three taps on an element within 0.7 s, seen without taking the touches from the canvas below. */
export function onTripleTap(el, fn) {
  let taps = [];
  window.addEventListener('pointerdown', (e) => {
    const r = el.getBoundingClientRect();
    if (!r.width || e.clientX < r.left - 12 || e.clientX > r.right + 12 || e.clientY < r.top - 12 || e.clientY > r.bottom + 12) { taps = []; return; }
    const t = e.timeStamp || performance.now(); // when the finger came down, even if a long frame delayed the handler
    taps = taps.filter((x) => t - x < 700);
    taps.push(t);
    if (taps.length >= 3) { taps = []; fn(); }
  }, { capture: true, passive: true });
}
