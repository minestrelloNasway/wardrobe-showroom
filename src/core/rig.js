import * as THREE from 'three';

const TAU = Math.PI * 2;
const smoother = (t) => t * t * t * (t * (t * 6 - 15) + 10); // zero velocity & acceleration at both ends
const wrapPi = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const damp = (cur, target, lambda, dt) => cur + (target - cur) * (1 - Math.exp(-lambda * dt));

/**
 * Camera rig: orbit (around the deck or a podium), arc flights between views, cinematic drift
 * and a first-person walk. Owns the camera; main.js only calls update(dt).
 *
 * Views are expressed as orbit states { target, theta, phi, radius, fov } in three's spherical
 * convention (theta around +Y from +Z, phi from +Y).
 */
export class CameraRig extends EventTarget {
  constructor(camera, { placePosition, placeFacing, groundAt, baseFov, hallRadius = 12.15 }) {
    super();
    this.camera = camera;
    this.hallRadius = hallRadius;
    this.podiumPosition = placePosition; // (i) => Vector3 at floor level of place i
    this.podiumAngle = placeFacing; // (i) => direction the figure faces (camera stands in front)
    this.groundAt = groundAt || (() => 0);
    this.baseFov = baseFov;
    this.mode = 'orbit'; // orbit | podium | flight | walk
    this.cinematic = false;
    this.podium = -1; // focused podium in 'podium' mode
    this.view = 'overview';

    // orbit state (current + goal for damping)
    this.target = new THREE.Vector3(0, 0.9, 0);
    this.goalTarget = this.target.clone();
    this.s = { theta: 0, phi: 1.1, radius: 9.8 };
    this.goal = { ...this.s };
    this.fov = baseFov;
    this.goalFov = baseFov;

    this.flight = null;
    this.cine = { t: 0, w: 0, base: null };
    this.walk = { pos: new THREE.Vector3(), yaw: 0, pitch: 0, eye: 1.62, vel: new THREE.Vector3(), move: new THREE.Vector2(), keys: new Set() };
    this.focus = new THREE.Vector3(0, 1.2, 0);
    this._v = new THREE.Vector3();
    this._sph = new THREE.Spherical();
  }

  // ------------------------------------------------------------ views
  viewState(name) {
    const fovK = this.baseFov / 42; // wider (phone) fov -> can stand closer
    if (name === 'overview') {
      // establishing shot from the entrance side, below the crowns: the olive, the deck and the looks.
      // A narrow portrait frame cannot hold the whole hall, so there it looks past the olive at the
      // group on the right instead of straight at the tree.
      if (this.camera.aspect < 0.8) return { target: new THREE.Vector3(3.2, 1.15, -1.8), theta: -0.444, phi: 1.456, radius: 13.6, fov: this.baseFov };
      return { target: new THREE.Vector3(1.4, 1.0, -1.0), theta: -0.016, phi: 1.372, radius: 13.15, fov: this.baseFov };
    }
    if (name === 'deck') {
      // lower, closer to the deck: under the lifted olive crown
      return { target: new THREE.Vector3(0, 1.0, 0), theta: 0.0, phi: 1.39, radius: 10.4, fov: this.baseFov };
    }
    const i = Number(name.split('-')[1]);
    const c = this.podiumPosition(i);
    // a tall portrait frame loses its top to the title and its bottom to the dock: stand a step
    // further back and aim a little lower, so the whole figure and its rug sit between them
    const portrait = this.camera.aspect < 0.8;
    return {
      target: new THREE.Vector3(c.x, c.y + (portrait ? 0.93 : 1.02), c.z),
      theta: this.podiumAngle(i),
      phi: 1.49,
      radius: portrait ? 3.45 : 3.3 / fovK,
      fov: this.baseFov,
    };
  }

  limitsFor(mode, view = this.view) {
    if (mode === 'podium') return { rMin: 1.9, rMax: 4.2, phiMin: 1.2, phiMax: 1.62, maxH: 5.9 };
    // around the hall: under the ceiling ring, never through the olive's crown (the walls are kept by keepInside)
    return { rMin: 8.5, rMax: 14.0, phiMin: 0.95, phiMax: 1.48, maxH: 6.0 };
  }

  // ------------------------------------------------------------ flights
  flyTo(name, { duration } = {}) {
    const dest = this.viewState(name);
    const toMode = name.startsWith('podium') ? 'podium' : 'orbit';
    this.stopCinematic(false);
    const fromPos = this.camera.position.clone();
    const fromTarget = this.currentLookTarget();
    const toPos = this.stateToPosition(dest);

    const a0 = Math.atan2(fromPos.x, fromPos.z), a1 = Math.atan2(toPos.x, toPos.z);
    const da = wrapPi(a1 - a0);
    const r0 = Math.hypot(fromPos.x, fromPos.z), r1 = Math.hypot(toPos.x, toPos.z);
    const dist = fromPos.distanceTo(toPos);
    // crossing the hall: a crane move — rise above the crowns of the bed trees (~4.5 m), stay
    // outside the olive's crown (r < 5) and under the ceiling ring, then come down in front of the look
    const swing = Math.min(1, Math.abs(da) / 0.6);
    const outW = swing;
    const rOut = 6.3;
    const lift = swing * Math.max(0, 5.3 - Math.max(fromPos.y, toPos.y)) + Math.min(0.4, dist * 0.03);
    const dur = duration ?? THREE.MathUtils.clamp(0.95 + Math.abs(da) * 0.18 + dist * 0.015, 1.0, 1.6);

    this.flight = {
      t: 0, dur, a0, da, r0, r1, y0: fromPos.y, y1: toPos.y, outW, rOut, lift,
      fromTarget, toTarget: dest.target.clone(), fov0: this.fov, fov1: dest.fov,
      dest, toMode, name,
    };
    if (this.mode === 'walk') this.dispatchEvent(new Event('walkend'));
    this.mode = 'flight';
    this.view = name;
    this.podium = toMode === 'podium' ? Number(name.split('-')[1]) : -1;
    this.dispatchEvent(new CustomEvent('view', { detail: { name, mode: toMode } }));
  }

  updateFlight(dt) {
    const f = this.flight;
    f.t = Math.min(1, f.t + dt / f.dur);
    const e = smoother(f.t);
    // swing out past the beds, travel round, then come in along the podium's path
    const wOut = f.outW * THREE.MathUtils.smoothstep(f.t, 0, 0.42) * (1 - THREE.MathUtils.smoothstep(f.t, 0.58, 1));
    const ea = THREE.MathUtils.lerp(e, smoother(THREE.MathUtils.clamp((f.t - 0.12) / 0.76, 0, 1)), f.outW);
    const a = f.a0 + f.da * ea;
    const rBase = THREE.MathUtils.lerp(f.r0, f.r1, e);
    const r = rBase + Math.max(0, f.rOut - rBase) * wOut;
    const lift = f.outW > 0 ? wOut / f.outW : Math.sin(Math.PI * e);
    const y = THREE.MathUtils.lerp(f.y0, f.y1, e) + f.lift * lift;
    this.camera.position.set(Math.sin(a) * r, y, Math.cos(a) * r);
    // the gaze leads the body slightly: target eases a touch faster than the position
    const et = smoother(Math.min(1, f.t * 1.08));
    const look = this._v.lerpVectors(f.fromTarget, f.toTarget, et);
    this.camera.lookAt(look);
    this.focus.copy(look);
    this.fov = THREE.MathUtils.lerp(f.fov0, f.fov1, e);
    if (f.t >= 1 && f.toMode === 'walk') {
      this.flight = null;
      this.enterWalk();
      return;
    }
    if (f.t >= 1) {
      const d = f.dest;
      this.target.copy(d.target); this.goalTarget.copy(d.target);
      this.s = { theta: d.theta, phi: d.phi, radius: d.radius };
      this.goal = { ...this.s };
      this.fov = this.goalFov = d.fov;
      this.mode = f.toMode;
      this.flight = null;
      this.dispatchEvent(new CustomEvent('arrive', { detail: { name: f.name, mode: this.mode } }));
    }
  }

  // ------------------------------------------------------------ orbit
  stateToPosition(st, out = new THREE.Vector3()) {
    this._sph.set(st.radius, st.phi, st.theta);
    return out.setFromSpherical(this._sph).add(st.target);
  }

  currentLookTarget() {
    if (this.mode === 'walk' || this.mode === 'flight') {
      const dir = new THREE.Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion);
      // pick a point at a sensible distance along the gaze so flights blend the look direction
      return this.camera.position.clone().addScaledVector(dir, 4);
    }
    return this.target.clone();
  }

  orbitBy(dTheta, dPhi) {
    if (this.mode !== 'orbit' && this.mode !== 'podium') return;
    this.goal.theta += dTheta;
    this.goal.phi += dPhi;
    this.clampGoal();
  }

  zoomBy(factor) {
    if (this.mode === 'walk') return;
    if (this.mode !== 'orbit' && this.mode !== 'podium') return;
    this.goal.radius *= factor;
    this.clampGoal();
  }

  clampGoal() {
    const L = this.limitsFor(this.mode);
    if (this.mode === 'podium') {
      // keep a frontal arc so the camera never walks into the beds or the central tree
      const base = this.podiumAngle(this.podium);
      this.goal.theta = base + THREE.MathUtils.clamp(wrapPi(this.goal.theta - base), -0.55, 0.55);
    }
    this.goal.radius = THREE.MathUtils.clamp(this.goal.radius, L.rMin, L.rMax);
    // ceiling: keep the camera under the ceiling ring (or the dome, from above the deck)
    const maxH = L.maxH - this.goalTarget.y;
    const phiMinH = Math.acos(THREE.MathUtils.clamp(maxH / this.goal.radius, -1, 1));
    this.goal.phi = THREE.MathUtils.clamp(this.goal.phi, Math.max(L.phiMin, phiMinH), L.phiMax);
  }

  updateOrbit(dt) {
    const k = 9;
    this.s.theta = damp(this.s.theta, this.goal.theta, k, dt);
    this.s.phi = damp(this.s.phi, this.goal.phi, k, dt);
    this.s.radius = damp(this.s.radius, this.goal.radius, k, dt);
    this.target.lerp(this.goalTarget, 1 - Math.exp(-k * dt));
    this.fov = damp(this.fov, this.goalFov, k, dt);
    this.stateToPosition({ ...this.s, target: this.target }, this.camera.position);
    if (this.mode !== 'podium') this.keepInside(this.camera.position, this.target);
    this.camera.lookAt(this.target);
    this.focus.copy(this.target);
  }

  /** The orbit pivot need not be the hall's centre: slide the camera towards it until it is inside the walls. */
  keepInside(p, t, R = this.hallRadius) {
    if (Math.hypot(p.x, p.z) <= R) return;
    const dx = p.x - t.x, dz = p.z - t.z;
    const a = dx * dx + dz * dz, b = 2 * (t.x * dx + t.z * dz), c = t.x * t.x + t.z * t.z - R * R;
    const disc = b * b - 4 * a * c;
    if (a < 1e-6 || disc < 0) return;
    const k = THREE.MathUtils.clamp((-b + Math.sqrt(disc)) / (2 * a), 0, 1);
    p.lerpVectors(t, p, k);
  }

  // ------------------------------------------------------------ cinematic
  startCinematic() {
    if (this.mode === 'walk' || this.mode === 'flight') { this.flyTo(this.podium >= 0 ? `podium-${this.podium}` : 'overview'); this.pendingCinematic = true; return; }
    this.cinematic = true;
    this.cine = { t: 0, w: 0, base: { ...this.goal } };
    this.dispatchEvent(new Event('cinematic'));
  }

  stopCinematic(notify = true) {
    if (!this.cinematic) return;
    this.cinematic = false;
    // keep the current pose as the new orbit goal so nothing jumps
    this.goal = { ...this.s };
    this.clampGoal();
    if (notify) this.dispatchEvent(new Event('cinematicend'));
  }

  updateCinematic(dt) {
    const c = this.cine;
    c.t += dt;
    c.w = Math.min(1, c.w + dt / 2.5);
    const w = smoother(c.w);
    if (this.mode === 'podium') {
      // the turntable turns (handled by the app) while the camera drifts in a gentle arc
      const base = c.base;
      this.goal.theta = base.theta + w * 0.38 * Math.sin(c.t * 0.16);
      this.goal.phi = THREE.MathUtils.clamp(base.phi - w * (0.07 + 0.07 * Math.sin(c.t * 0.23 + 1.0)), 1.2, 1.62);
      this.goal.radius = base.radius * (1 + w * 0.08 * Math.sin(c.t * 0.11 + 0.5));
    } else {
      const L = this.limitsFor(this.mode);
      this.goal.theta += dt * 0.055 * w;
      this.goal.phi = THREE.MathUtils.clamp(c.base.phi + w * 0.1 * Math.sin(c.t * 0.13), L.phiMin, L.phiMax);
      this.goal.radius = THREE.MathUtils.clamp(c.base.radius + w * 0.5 * Math.sin(c.t * 0.09 + 2.0), L.rMin, L.rMax);
    }
  }

  // ------------------------------------------------------------ walk
  startWalk() {
    this.stopCinematic(false);
    const start = new THREE.Vector3(0, 0, 11.2);
    const fromPos = this.camera.position.clone();
    const a0 = Math.atan2(fromPos.x, fromPos.z);
    const look = new THREE.Vector3(0, 1.35, 0);
    // flight into the walk pose, then hand over
    this.flight = {
      t: 0, dur: 1.3, a0, da: wrapPi(Math.atan2(start.x, start.z) - a0), r0: Math.hypot(fromPos.x, fromPos.z), r1: 11.2,
      y0: fromPos.y, y1: this.walk.eye, outW: 0, rOut: 11.2, lift: 0.3, fromTarget: this.currentLookTarget(), toTarget: look,
      fov0: this.fov, fov1: this.baseFov + 6, dest: null, toMode: 'walk', name: 'walk',
    };
    this.mode = 'flight';
    this.view = 'walk';
    this.podium = -1;
    this.dispatchEvent(new CustomEvent('view', { detail: { name: 'walk', mode: 'walk' } }));
  }

  enterWalk() {
    const w = this.walk;
    w.pos.set(this.camera.position.x, 0, this.camera.position.z);
    const dir = new THREE.Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion);
    w.yaw = Math.atan2(-dir.x, -dir.z);
    w.pitch = Math.asin(THREE.MathUtils.clamp(dir.y, -1, 1));
    w.vel.set(0, 0, 0);
    this.mode = 'walk';
    this.dispatchEvent(new Event('walkstart'));
  }

  look(dx, dy) {
    if (this.mode !== 'walk') return;
    this.walk.yaw -= dx;
    this.walk.pitch = THREE.MathUtils.clamp(this.walk.pitch - dy, -1.1, 1.1);
  }

  updateWalk(dt, collide) {
    const w = this.walk;
    let mx = w.move.x, mz = w.move.y; // joystick: x right, y forward
    if (w.keys.has('KeyW') || w.keys.has('ArrowUp')) mz += 1;
    if (w.keys.has('KeyS') || w.keys.has('ArrowDown')) mz -= 1;
    if (w.keys.has('KeyA') || w.keys.has('ArrowLeft')) mx -= 1;
    if (w.keys.has('KeyD') || w.keys.has('ArrowRight')) mx += 1;
    const len = Math.hypot(mx, mz);
    if (len > 1) { mx /= len; mz /= len; }
    const speed = w.keys.has('ShiftLeft') || w.keys.has('ShiftRight') ? 2.4 : 1.4;
    const fwd = new THREE.Vector3(-Math.sin(w.yaw), 0, -Math.cos(w.yaw));
    const right = new THREE.Vector3(-fwd.z, 0, fwd.x);
    const want = fwd.multiplyScalar(mz * speed).addScaledVector(right, mx * speed);
    w.vel.lerp(want, 1 - Math.exp(-8 * dt));
    w.pos.addScaledVector(w.vel, dt);
    collide(w.pos);
    // step up onto the deck smoothly
    const ground = this.groundAt(w.pos.x, w.pos.z);
    w.ground = damp(w.ground ?? ground, ground, 10, dt);
    // a barely-there head bob while walking
    w.phase = (w.phase || 0) + dt * w.vel.length() * 5.2;
    const bob = Math.sin(w.phase) * 0.012 * Math.min(1, w.vel.length());
    this.camera.position.set(w.pos.x, w.eye + w.ground + bob, w.pos.z);
    const look = this._v.set(-Math.sin(w.yaw) * Math.cos(w.pitch), Math.sin(w.pitch), -Math.cos(w.yaw) * Math.cos(w.pitch));
    this.camera.lookAt(look.add(this.camera.position));
    this.focus.copy(this.camera.position).addScaledVector(look.sub(this.camera.position), 3);
  }

  // ------------------------------------------------------------ frame
  update(dt, { collide } = {}) {
    if (this.mode === 'flight') {
      this.updateFlight(dt);
      if (this.flight === null && this.pendingCinematic) { this.pendingCinematic = false; this.startCinematic(); }
    } else if (this.mode === 'walk') {
      this.updateWalk(dt, collide);
    } else {
      if (this.cinematic) this.updateCinematic(dt);
      this.updateOrbit(dt);
    }
    if (Math.abs(this.camera.fov - this.fov) > 1e-3) {
      this.camera.fov = this.fov;
      this.camera.updateProjectionMatrix();
    }
    this.camera.updateMatrixWorld();
  }

  /** Snap to a view without flying (initial pose). */
  jumpTo(name) {
    const d = this.viewState(name);
    this.view = name;
    this.mode = name.startsWith('podium') ? 'podium' : 'orbit';
    this.podium = this.mode === 'podium' ? Number(name.split('-')[1]) : -1;
    this.target.copy(d.target); this.goalTarget.copy(d.target);
    this.s = { theta: d.theta, phi: d.phi, radius: d.radius };
    this.goal = { ...this.s };
    this.fov = this.goalFov = d.fov;
    this.update(0);
  }
}

export { TAU };
