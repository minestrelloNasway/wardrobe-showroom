/**
 * Pointer / touch / wheel / keyboard input for the canvas. Translates gestures into rig calls:
 * one-finger drag (orbit, podium turn, or look in walk mode), pinch & wheel (zoom), taps
 * (pick a podium) and a fixed virtual joystick for walking on touch screens.
 */
export class Input {
  constructor(dom, { onDrag, onPinch, onWheel, onTap, onInteract, onKey }) {
    this.dom = dom;
    this.pointers = new Map();
    this.cb = { onDrag, onPinch, onWheel, onTap, onInteract, onKey };
    this.pinchDist = 0;
    dom.addEventListener('pointerdown', (e) => this.down(e));
    window.addEventListener('pointermove', (e) => this.move(e));
    window.addEventListener('pointerup', (e) => this.up(e));
    window.addEventListener('pointercancel', (e) => this.up(e, true));
    dom.addEventListener('wheel', (e) => { e.preventDefault(); onInteract?.('wheel'); onWheel?.(e.deltaY); }, { passive: false });
    dom.addEventListener('contextmenu', (e) => e.preventDefault());
    // with focus on a button, its own keys (Enter, Space) stay with the button; Escape still closes or goes back
    window.addEventListener('keydown', (e) => { if (e.target.closest?.('button') && e.code !== 'Escape') return; onKey?.(e, true); });
    window.addEventListener('keyup', (e) => onKey?.(e, false));
  }

  down(e) {
    this.dom.setPointerCapture?.(e.pointerId);
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, x0: e.clientX, y0: e.clientY, t0: performance.now(), type: e.pointerType, moved: 0 });
    this.cb.onInteract?.('pointer');
    if (this.pointers.size === 2) this.pinchDist = this.distance();
  }

  move(e) {
    const p = this.pointers.get(e.pointerId);
    if (!p) return;
    const dx = e.clientX - p.x, dy = e.clientY - p.y;
    p.x = e.clientX; p.y = e.clientY;
    p.moved += Math.abs(dx) + Math.abs(dy);
    if (this.pointers.size === 1) {
      this.cb.onDrag?.(dx, dy, p.type);
    } else if (this.pointers.size === 2) {
      const d = this.distance();
      if (this.pinchDist > 0 && d > 0) this.cb.onPinch?.(this.pinchDist / d);
      this.pinchDist = d;
    }
  }

  up(e, cancel = false) {
    const p = this.pointers.get(e.pointerId);
    if (!p) return;
    this.pointers.delete(e.pointerId);
    if (!cancel && this.pointers.size === 0 && p.moved < 10 && performance.now() - p.t0 < 350) {
      this.cb.onTap?.(e.clientX, e.clientY);
    }
    if (this.pointers.size < 2) this.pinchDist = 0;
  }

  distance() {
    const [a, b] = [...this.pointers.values()];
    return Math.hypot(a.x - b.x, a.y - b.y);
  }
}

/**
 * Floating thumbstick for walking on touch screens. A touch anywhere in its zone (the left part
 * of the screen) brings the stick under the thumb; it follows the thumb if it slides past the rim
 * and returns to a faint resting place when released. onMove(x, y): x right, y forward, [-1, 1].
 */
export class FloatingStick {
  constructor(zone, el, onMove) {
    this.zone = zone;
    this.el = el;
    this.knob = el.querySelector('.joy__knob');
    this.onMove = onMove;
    this.id = null;
    this.R = 62;
    zone.addEventListener('pointerdown', (e) => {
      if (this.id !== null) return;
      e.preventDefault();
      this.id = e.pointerId;
      zone.setPointerCapture?.(e.pointerId);
      this.cx = e.clientX; this.cy = e.clientY;
      this.place(this.cx, this.cy);
      el.classList.add('is-on');
      this.set(e);
    });
    zone.addEventListener('pointermove', (e) => { if (e.pointerId === this.id) this.set(e); });
    const end = (e) => {
      if (e.pointerId !== this.id) return;
      this.id = null;
      this.knob.style.transform = '';
      el.classList.remove('is-on');
      this.rest();
      onMove(0, 0);
    };
    zone.addEventListener('pointerup', end);
    zone.addEventListener('pointercancel', end);
    window.addEventListener('resize', () => { if (this.id === null) this.rest(); });
    this.rest();
  }

  place(x, y) {
    const r = this.zone.getBoundingClientRect();
    this.el.style.left = `${x - r.left}px`;
    this.el.style.top = `${y - r.top}px`;
  }

  /** Resting place: above the dock, a thumb's reach from the left edge. */
  rest() {
    const r = this.zone.getBoundingClientRect();
    const dock = document.getElementById('dock')?.getBoundingClientRect();
    const bottom = dock ? dock.top : r.bottom - 90;
    this.place(r.left + 30 + this.R, Math.min(bottom - 26 - this.R, r.bottom - 120));
  }

  set(e) {
    const R = this.R;
    let x = (e.clientX - this.cx) / R, y = (e.clientY - this.cy) / R;
    const l = Math.hypot(x, y);
    if (l > 1.15) {
      // the thumb slid past the rim: drag the stick along instead of saturating
      const k = (l - 1.15) / l;
      this.cx += (e.clientX - this.cx) * k; this.cy += (e.clientY - this.cy) * k;
      this.place(this.cx, this.cy);
      x = (e.clientX - this.cx) / R; y = (e.clientY - this.cy) / R;
    }
    const L = Math.hypot(x, y);
    if (L > 1) { x /= L; y /= L; }
    this.knob.style.transform = `translate(${x * R * 0.62}px, ${y * R * 0.62}px)`;
    // small dead zone, then a soft response curve for fine control
    const m = Math.max(0, Math.min(1, (Math.min(L, 1) - 0.08) / 0.92));
    const k = L > 0 ? (m * m * 0.4 + m * 0.6) / Math.min(L, 1) : 0;
    this.onMove(x * k, -y * k);
  }
}
