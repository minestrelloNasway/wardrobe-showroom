import * as THREE from 'three';

const TAU = Math.PI * 2;
const WALK_SPEED = 2.2; // m/s with the stick at its rim (or a key held); Shift hurries
const smoother = (t) => t * t * t * (t * (t * 6 - 15) + 10); // zero velocity & acceleration at both ends
const wrapPi = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const damp = (cur, target, lambda, dt) => cur + (target - cur) * (1 - Math.exp(-lambda * dt));

const modeOf = (name) => (name.startsWith('podium') ? 'podium' : name.startsWith('shoe') ? 'shoe' : 'orbit');

/**
 * Camera rig: orbit (around the deck or a podium), arc flights between views, cinematic drift
 * and a first-person walk. Owns the camera; main.js only calls update(dt).
 *
 * Views are expressed as orbit states { target, theta, phi, radius, fov } in three's spherical
 * convention (theta around +Y from +Z, phi from +Y).
 */
export class CameraRig extends EventTarget {
  constructor(camera, { placePosition, placeFacing, shoeView, shoeFront, groundAt, baseFov, hallRadius = 12.15 }) {
    super();
    this.camera = camera;
    this.hallRadius = hallRadius;
    this.podiumPosition = placePosition; // (i) => Vector3 at floor level of place i
    this.podiumAngle = placeFacing; // (i) => direction the figure faces (camera stands in front)
    this.shoeView = shoeView; // (i, camera) => { target, theta, phi, radius } before pair i of the shoe wall, pulled out
    this.shoeFront = shoeFront; // () => a walking pose before the shoe wall
    this.groundAt = groundAt || (() => 0);
    this.baseFov = baseFov;
    this.mode = 'orbit'; // orbit | podium | shoe | flight | walk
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
    // «Уменьшение движения» on the device: flights and glides become cuts; a 'cut' event lets the page
    // hide each one behind the paper veil. The Cinematic drift stays (the visitor starts it on purpose).
    this.reduceMotion = false;
    this.cine = { t: 0, w: 0, base: null };
    this.walk = { pos: new THREE.Vector3(), yaw: 0, pitch: 0, eye: 1.68, vel: new THREE.Vector3(), move: new THREE.Vector2(), keys: new Set(), glide: null, ground: 0, seat: null };
    this.walkReturn = null; // where «Назад» returns to after «Осмотреть»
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
    if (name.startsWith('shoe')) return { ...this.shoeView(i, this.camera), fov: this.baseFov };
    const c = this.podiumPosition(i);
    // a tall portrait frame loses its top to the title and its bottom to the dock: stand a step
    // further back and aim a little lower, so the whole figure and its rug sit between them
    // a phone on its side is short: step back a little more so the shoes clear the dock
    const portrait = this.camera.aspect < 0.8, short = this.camera.aspect > 1.9;
    return {
      target: new THREE.Vector3(c.x, c.y + (portrait ? 0.93 : short ? 0.88 : 1.02), c.z),
      theta: this.podiumAngle(i),
      phi: 1.49,
      radius: portrait ? 3.45 : (short ? 3.75 : 3.3) / fovK,
      fov: this.baseFov,
    };
  }

  limitsFor(mode, view = this.view) {
    // close enough for the fabric and the shoes; a narrower (landscape phone) lens may step back further
    if (mode === 'podium') return { rMin: 1.15, rMax: Math.max(4.2, 4.0 * 42 / this.baseFov), phiMin: 1.2, phiMax: 1.62, maxH: 5.9 };
    if (mode === 'shoe') return { rMin: 0.62, rMax: 1.8, phiMin: 0.7, phiMax: 1.5, maxH: 5.9 };
    // around the hall: under the ceiling ring, never through the olive's crown (the walls are kept by keepInside)
    return { rMin: 8.5, rMax: 14.0, phiMin: 0.95, phiMax: 1.48, maxH: 6.0 };
  }

  // ------------------------------------------------------------ flights
  flyTo(name, { duration, dest: given } = {}) {
    const dest = given ?? this.viewState(name);
    const toMode = modeOf(name);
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
    const dur = this.cutOr(duration ?? THREE.MathUtils.clamp(0.95 + Math.abs(da) * 0.18 + dist * 0.015, 1.0, 1.6));

    this.flight = {
      t: 0, dur, a0, da, r0, r1, y0: fromPos.y, y1: toPos.y, outW, rOut, lift,
      fromTarget, toTarget: dest.target.clone(), fov0: this.fov, fov1: dest.fov,
      dest, toMode, name,
    };
    this.clearSeat();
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
      this.enterWalk(f.pose);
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
      if (f.refit) this.refit();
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

  /** Any view held by the orbit: round the hall, before a look, before a pair of shoes. */
  get orbiting() { return this.mode === 'orbit' || this.mode === 'podium' || this.mode === 'shoe'; }

  orbitBy(dTheta, dPhi) {
    if (!this.orbiting) return;
    this.goal.theta += dTheta;
    this.goal.phi += dPhi;
    this.clampGoal();
  }

  zoomBy(factor) {
    if (!this.orbiting) return;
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
    if (this.mode === 'orbit') this.keepInside(this.camera.position, this.target);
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
    if (this.mode === 'walk' || this.mode === 'flight' || this.mode === 'shoe') { this.flyTo(this.podium >= 0 ? `podium-${this.podium}` : 'overview'); this.pendingCinematic = true; return; }
    this.cinematic = true;
    this.cine = { t: 0, w: 0, base: { ...this.goal } };
    this.dispatchEvent(new Event('cinematic'));
  }

  stopCinematic(notify = true) {
    // a cinematic still on its way (flying to the overview first) is called off too: otherwise
    // it would start by itself after whatever the visitor chose instead
    const pending = this.pendingCinematic;
    this.pendingCinematic = false;
    if (!this.cinematic) { if (pending && notify) this.dispatchEvent(new Event('cinematicend')); return; }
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

  /** Where the camera stands now (or is heading), to come back to later: the Cinematic measurement. */
  snapshot() {
    const pose = (p) => ({ walk: { pos: p.pos.clone(), yaw: p.yaw, pitch: p.pitch } });
    const f = this.flight;
    if (f) return f.toMode === 'walk' ? pose(f.pose) : { name: f.name, dest: f.dest };
    if (this.mode === 'walk') return pose(this.walk.glide ? this.walk.glide.to : this.currentWalkPose());
    return { name: this.view, dest: { target: this.goalTarget.clone(), ...this.goal, fov: this.goalFov } };
  }

  /** Fly back to a snapshot(). */
  returnTo(at) {
    if (!at) return;
    if (at.walk) this.flyToWalk(at.walk);
    else this.flyTo(at.name, { dest: at.dest });
  }

  // ------------------------------------------------------------ walk
  /** Where a visit starts: on foot at the entrance side, looking past the olive at the looks. */
  entrancePose() {
    const portrait = this.camera.aspect < 0.8;
    const pos = portrait ? new THREE.Vector3(-1.4, 0, 10.5) : new THREE.Vector3(0.6, 0, 10.9);
    const at = portrait ? new THREE.Vector3(3.0, 1.25, -1.5) : new THREE.Vector3(1.2, 1.25, -0.6);
    return this.poseLookingAt(pos, at);
  }

  /** Eye-level pose a step in front of look i, facing it (chest at the centre of the frame). */
  walkPoseFor(i, dist = 2.35) {
    const c = this.podiumPosition(i), f = this.podiumAngle(i);
    const pos = new THREE.Vector3(c.x + Math.sin(f) * dist, 0, c.z + Math.cos(f) * dist);
    return this.poseLookingAt(pos, new THREE.Vector3(c.x, c.y + 1.05, c.z));
  }

  poseLookingAt(pos, at) {
    const eyeY = this.walk.eye + this.groundAt(pos.x, pos.z);
    const dx = at.x - pos.x, dz = at.z - pos.z;
    return { pos: pos.clone(), yaw: Math.atan2(-dx, -dz), pitch: Math.atan2(at.y - eyeY, Math.hypot(dx, dz)) };
  }

  poseForward(pose, out = new THREE.Vector3()) {
    return out.set(-Math.sin(pose.yaw) * Math.cos(pose.pitch), Math.sin(pose.pitch), -Math.cos(pose.yaw) * Math.cos(pose.pitch));
  }

  currentWalkPose() {
    const w = this.walk;
    if (w.seat) return { pos: w.seat.back.clone(), yaw: w.yaw, pitch: w.pitch }; // sitting: where one would stand up
    return { pos: w.pos.clone(), yaw: w.yaw, pitch: w.pitch };
  }

  /** «Прогулка»: back on foot where the visitor left off (or at the entrance). */
  startWalk() {
    this.flyToWalk(this.walkReturn ?? this.entrancePose());
  }

  /** Fly (crane move round the hall) into a walking pose, then hand over to walking. */
  flyToWalk(pose, { duration } = {}) {
    this.stopCinematic(false);
    const fromPos = this.camera.position.clone();
    const a0 = Math.atan2(fromPos.x, fromPos.z), a1 = Math.atan2(pose.pos.x, pose.pos.z);
    const da = wrapPi(a1 - a0);
    const y1 = this.walk.eye + this.groundAt(pose.pos.x, pose.pos.z);
    const toPos = new THREE.Vector3(pose.pos.x, y1, pose.pos.z);
    const dist = fromPos.distanceTo(toPos);
    const swing = Math.min(1, Math.abs(da) / 0.6) * (Math.hypot(fromPos.x, fromPos.z) > 3 ? 1 : 0);
    const dur = this.cutOr(duration ?? THREE.MathUtils.clamp(0.95 + Math.abs(da) * 0.18 + dist * 0.015, 1.0, 1.6));
    this.flight = {
      t: 0, dur, a0, da, r0: Math.hypot(fromPos.x, fromPos.z), r1: Math.hypot(pose.pos.x, pose.pos.z),
      y0: fromPos.y, y1, outW: swing, rOut: 6.3,
      lift: swing * Math.max(0, 5.3 - Math.max(fromPos.y, y1)) + Math.min(0.3, dist * 0.02),
      fromTarget: this.currentLookTarget(), toTarget: toPos.clone().addScaledVector(this.poseForward(pose), 4),
      fov0: this.fov, fov1: this.walkFov(), dest: null, toMode: 'walk', name: 'walk', pose,
    };
    this.clearSeat();
    if (this.mode === 'walk') this.dispatchEvent(new Event('walkend'));
    this.mode = 'flight';
    this.view = 'walk';
    this.podium = -1;
    this.dispatchEvent(new CustomEvent('view', { detail: { name: 'walk', mode: 'walk' } }));
  }

  walkFov() { return this.baseFov + 6; }

  /** The screen turned (portrait <-> landscape): new lens, and the current view recomposed for it. */
  setBaseFov(f) {
    if (f === this.baseFov) return;
    this.baseFov = f;
    if (this.mode === 'walk') this.fov = this.goalFov = this.walkFov();
    else if (this.orbiting) this.refit();
    else if (this.flight) { // mid-flight: land on the new framing
      this.flight.fov1 = this.flight.toMode === 'walk' ? this.walkFov() : f;
      this.flight.refit = this.flight.toMode !== 'walk';
    }
  }

  /** Ease the current view (overview, deck, «Осмотреть») into its framing for the new screen shape. */
  refit() {
    if (this.cinematic) { this.goalFov = this.baseFov; return; }
    const d = this.viewState(this.view);
    this.goalTarget.copy(d.target);
    this.goal = { theta: d.theta, phi: d.phi, radius: d.radius };
    this.goalFov = d.fov;
  }

  /** The opening shot: from a free pose (high over the entrance) straight down into the visitor's eyes. */
  introToWalk(fromPos, lookAt, pose, { duration = 3.0 } = {}) {
    this.stopCinematic(false);
    this.camera.position.copy(fromPos);
    this.camera.lookAt(lookAt);
    this.mode = 'flight'; // so the flight starts from this gaze, not from the orbit target
    this.flyToWalk(pose, { duration });
  }

  /** Snap into walking (initial pose, or behind the veil of a short hop). */
  jumpToWalk(pose) {
    this.stopCinematic(false);
    this.flight = null;
    this.clearSeat();
    const w = this.walk;
    w.pos.copy(pose.pos); w.pos.y = 0;
    w.yaw = pose.yaw; w.pitch = pose.pitch;
    w.vel.set(0, 0, 0); w.glide = null;
    w.ground = this.groundAt(w.pos.x, w.pos.z);
    this.fov = this.goalFov = this.walkFov();
    const wasWalking = this.mode === 'walk';
    this.mode = 'walk'; this.view = 'walk'; this.podium = -1;
    if (!wasWalking) {
      this.dispatchEvent(new CustomEvent('view', { detail: { name: 'walk', mode: 'walk' } }));
      this.dispatchEvent(new Event('walkstart'));
    }
    this.updateWalk(0, null);
  }

  /** A short walk along a clear path to a pose: eased, at eye level, no input until it settles. */
  glideTo(pose, { duration = 1.0 } = {}) {
    const w = this.walk;
    if (this.mode !== 'walk') return;
    w.vel.set(0, 0, 0);
    w.glide = { t: 0, dur: this.cutOr(duration), from: this.currentWalkPose(), to: pose };
  }

  /** The duration of a camera move, or (with reduced motion) a cut the page covers with its veil. */
  cutOr(duration) {
    if (!this.reduceMotion) return duration;
    this.dispatchEvent(new Event('cut'));
    return 1e-3;
  }

  enterWalk(pose = null) {
    const w = this.walk;
    w.pos.set(this.camera.position.x, 0, this.camera.position.z);
    if (pose) { w.yaw = pose.yaw; w.pitch = pose.pitch; } else {
      const dir = new THREE.Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion);
      w.yaw = Math.atan2(-dir.x, -dir.z);
      w.pitch = Math.asin(THREE.MathUtils.clamp(dir.y, -1, 1));
    }
    w.vel.set(0, 0, 0); w.glide = null;
    w.ground = this.groundAt(w.pos.x, w.pos.z);
    this.mode = 'walk';
    this.dispatchEvent(new Event('walkstart'));
    this.dispatchEvent(new CustomEvent('arrive', { detail: { name: 'walk', mode: 'walk' } }));
  }

  /** «Осмотреть» a look, or a pair taken off the shoe wall: remember where the visitor stood, then come up to it. */
  inspect(i, kind = 'podium') {
    if (this.mode === 'walk') {
      const g = this.walk.glide; // tapped on the way: «Назад» lands where the walk was heading
      this.walkReturn = g ? { pos: g.to.pos.clone(), yaw: g.to.yaw, pitch: g.to.pitch } : this.currentWalkPose();
      this.walk.glide = null;
    }
    this.flyTo(`${kind}-${i}`);
  }

  /** «Назад» from «Осмотреть» or a pair: on foot again, where the visitor stood (or a step in front of it). */
  back() {
    const i = this.podium;
    const pose = this.walkReturn ?? (this.mode === 'shoe' ? this.shoeFront() : i >= 0 ? this.walkPoseFor(i) : this.entrancePose());
    this.flyToWalk(pose, { duration: 1.1 });
  }

  /** Vertical drag in «Осмотреть»: slide along the figure, from the shoes to the collar. */
  panInspect(dy) {
    if (this.mode !== 'podium') return;
    const c = this.podiumPosition(this.podium);
    this.goalTarget.y = THREE.MathUtils.clamp(this.goalTarget.y + dy, c.y + 0.25, c.y + 1.62);
  }

  // ------------------------------------------------------------ sitting (still the walk: only the feet rest)
  /** Sit down at a pose { x, z, y (eyes), yaw, pitch }, from where the visitor stands. */
  sit(pose, { duration = 0.8 } = {}) {
    const w = this.walk;
    if (this.mode !== 'walk' || w.seat || w.glide) return;
    w.vel.set(0, 0, 0); w.move.set(0, 0);
    w.seat = {
      phase: 'in', t: 0, dur: this.cutOr(duration), back: w.pos.clone(),
      from: { x: w.pos.x, y: this.camera.position.y, z: w.pos.z, yaw: w.yaw, pitch: w.pitch }, to: pose,
    };
    this.dispatchEvent(new CustomEvent('seat', { detail: 'in' }));
  }

  /** Up again, on the very spot one sat down from, still looking the same way. */
  stand({ duration = 0.8 } = {}) {
    const w = this.walk, s = w.seat;
    if (s?.phase !== 'sit') return;
    const y = w.eye + this.groundAt(s.back.x, s.back.z);
    Object.assign(s, { phase: 'out', t: 0, dur: this.cutOr(duration), from: { ...s.to }, to: { x: s.back.x, y, z: s.back.z } });
    this.dispatchEvent(new CustomEvent('seat', { detail: 'out' }));
  }

  clearSeat() {
    if (!this.walk.seat) return;
    this.walk.seat = null;
    this.dispatchEvent(new CustomEvent('seat', { detail: null }));
  }

  updateSeat(dt) {
    const w = this.walk, s = w.seat;
    let y = s.to.y;
    if (s.phase !== 'sit') {
      s.t = Math.min(1, s.t + dt / s.dur);
      const e = smoother(s.t);
      w.pos.set(THREE.MathUtils.lerp(s.from.x, s.to.x, e), 0, THREE.MathUtils.lerp(s.from.z, s.to.z, e));
      y = THREE.MathUtils.lerp(s.from.y, s.to.y, e);
      if (s.phase === 'in') { // turning round on the way down; getting up keeps the gaze free
        w.yaw = s.from.yaw + wrapPi(s.to.yaw - s.from.yaw) * e;
        w.pitch = THREE.MathUtils.lerp(s.from.pitch, s.to.pitch, e);
      }
    }
    this.camera.position.set(w.pos.x, y, w.pos.z);
    this.lookAlong();
    if (s.t < 1 || s.phase === 'sit') return;
    if (s.phase === 'in') { s.phase = 'sit'; this.dispatchEvent(new CustomEvent('seat', { detail: 'sit' })); } else {
      w.ground = this.groundAt(w.pos.x, w.pos.z); w.phase = 0;
      this.clearSeat();
    }
  }

  look(dx, dy) {
    if (this.mode !== 'walk') return;
    this.walk.yaw -= dx;
    this.walk.pitch = THREE.MathUtils.clamp(this.walk.pitch - dy, -1.1, 1.1);
  }

  updateWalk(dt, collide) {
    const w = this.walk;
    if (w.seat) return this.updateSeat(dt);
    if (w.glide) {
      const g = w.glide;
      g.t = Math.min(1, g.t + dt / g.dur);
      const e = smoother(g.t);
      w.pos.lerpVectors(g.from.pos, g.to.pos, e); w.pos.y = 0;
      w.yaw = g.from.yaw + wrapPi(g.to.yaw - g.from.yaw) * e;
      w.pitch = THREE.MathUtils.lerp(g.from.pitch, g.to.pitch, e);
      if (g.t >= 1) { w.glide = null; this.dispatchEvent(new CustomEvent('arrive', { detail: { name: 'walk', mode: 'walk' } })); }
      return this.placeWalkCamera(dt, 0);
    }
    let mx = w.move.x, mz = w.move.y; // joystick: x right, y forward
    if (w.keys.has('KeyW') || w.keys.has('ArrowUp')) mz += 1;
    if (w.keys.has('KeyS') || w.keys.has('ArrowDown')) mz -= 1;
    if (w.keys.has('KeyA') || w.keys.has('ArrowLeft')) mx -= 1;
    if (w.keys.has('KeyD') || w.keys.has('ArrowRight')) mx += 1;
    const len = Math.hypot(mx, mz);
    if (len > 1) { mx /= len; mz /= len; }
    const speed = w.keys.has('ShiftLeft') || w.keys.has('ShiftRight') ? WALK_SPEED * 1.45 : WALK_SPEED;
    const fwd = new THREE.Vector3(-Math.sin(w.yaw), 0, -Math.cos(w.yaw));
    const right = new THREE.Vector3(-fwd.z, 0, fwd.x);
    const want = fwd.multiplyScalar(mz * speed).addScaledVector(right, mx * speed);
    w.vel.lerp(want, 1 - Math.exp(-8 * dt));
    w.pos.addScaledVector(w.vel, dt);
    collide?.(w.pos);
    return this.placeWalkCamera(dt, w.vel.length());
  }

  placeWalkCamera(dt, speed) {
    const w = this.walk;
    // step up onto the deck smoothly
    const ground = this.groundAt(w.pos.x, w.pos.z);
    w.ground = dt > 0 ? damp(w.ground, ground, 10, dt) : ground;
    // a barely-there head bob while walking
    w.phase = (w.phase || 0) + dt * speed * 5.2;
    const bob = Math.sin(w.phase) * 0.012 * Math.min(1, speed);
    this.camera.position.set(w.pos.x, w.eye + w.ground + bob, w.pos.z);
    this.lookAlong();
  }

  /** Turn the camera along the walk's yaw and pitch. */
  lookAlong() {
    const w = this.walk;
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
    this.mode = modeOf(name);
    this.podium = this.mode === 'podium' ? Number(name.split('-')[1]) : -1;
    this.target.copy(d.target); this.goalTarget.copy(d.target);
    this.s = { theta: d.theta, phi: d.phi, radius: d.radius };
    this.goal = { ...this.s };
    this.fov = this.goalFov = d.fov;
    this.update(0);
  }
}

export { TAU };
