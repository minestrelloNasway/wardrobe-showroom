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
    window.addEventListener('keydown', (e) => { if (e.target.closest?.('button')) return; onKey?.(e, true); });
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

/** Fixed thumbstick (bottom-left). Calls onMove(x, y) with x right, y forward in [-1, 1]. */
export class Joystick {
  constructor(el, onMove) {
    this.el = el;
    this.knob = el.querySelector('.joy__knob');
    this.onMove = onMove;
    this.id = null;
    el.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      this.id = e.pointerId;
      el.setPointerCapture(e.pointerId);
      this.set(e);
    });
    el.addEventListener('pointermove', (e) => { if (e.pointerId === this.id) this.set(e); });
    const end = (e) => { if (e.pointerId !== this.id) return; this.id = null; this.knob.style.transform = ''; onMove(0, 0); };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
  }

  set(e) {
    const r = this.el.getBoundingClientRect();
    const R = r.width / 2;
    let x = (e.clientX - (r.left + R)) / R, y = (e.clientY - (r.top + R)) / R;
    const l = Math.hypot(x, y);
    if (l > 1) { x /= l; y /= l; }
    this.knob.style.transform = `translate(${x * R * 0.62}px, ${y * R * 0.62}px)`;
    // small dead zone, then a soft response curve for fine control
    const m = Math.max(0, Math.min(1, (Math.min(l, 1) - 0.08) / 0.92));
    const k = l > 0 ? (m * m * 0.4 + m * 0.6) / Math.min(l, 1) : 0;
    this.onMove(x * k, -y * k);
  }
}
