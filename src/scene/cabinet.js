import * as THREE from 'three';
import { box, setColor, normalizeAttributes } from './geo.js';

/**
 * The wardrobe: one of the glowing reeded vitrines, beside the shoe wall. Shut, it is the vitrine it has
 * always been: the same glass, mullions, frame and wall behind. This file holds what the hall needs from
 * the start, the two sliding leaves and who opens them. What is inside (wardrobe.js, the photos) is asked
 * for only when a visitor comes near, and only if config.json names a list; without one the glass stays shut.
 *
 * Everything is in the bay's frame: x along the wall (to the visitor's right), y up, z out into the hall, 0 at the wall.
 */
export const CABINET = {
  BAY: 9, // beside the shoe wall, to the visitor's left of it (LAYOUT in atrium.js); no bed or fir close before it
  W: 3.752, Y0: 0.25, H: 3.6, // the opening
  SLOT: -0.125, // the leaves step back this far, then run sideways behind the wall's skin
  FRONT: -0.13, BACK: -0.76, // the recess: from just behind the leaves to its back
};
const LOAD = 7.5; // metres from the glass: the list, the photos and the inside are fetched
const REACH = 5.3, LEAVE = 6.1; // the button shows within the first; past the second the doors shut by themselves
const MOVE_S = 1.15;

const smoother = (t) => t * t * t * (t * (t * 6 - 15) + 10);
const span = (t, a, b) => THREE.MathUtils.clamp((t - a) / (b - a), 0, 1);

/** The parts that were one with the hall's walls in the other vitrines. `m`: the bay's frame, `wall`: [width, height] of the bay's plaster. */
export function cabinetFront({ M, m, plasterWall, wall }) {
  const root = new THREE.Group();
  root.name = 'cabinet';
  root.matrixAutoUpdate = false;
  root.matrix.copy(m);
  const mesh = (g, mat, name, parent = root) => {
    const o = new THREE.Mesh(normalizeAttributes(g), mat);
    o.name = name; o.castShadow = o.receiveShadow = true;
    parent.add(o);
    return o;
  };
  const front = { root, bay: m, leaves: [], wall, plasterWall };
  front.panel = mesh(box(wall[0], wall[1], 0.2, 3.0).translate(0, wall[1] / 2, -0.1), plasterWall, 'cabinet-wall');
  front.doors = ({ gw, gh, y0, glow }) => {
    for (const k of [-1, 1]) {
      const leaf = new THREE.Group();
      leaf.name = `cabinet-leaf-${k < 0 ? 'left' : 'right'}`;
      // half of the one pane: the flutes and the glow run on across the joint
      const pane = new THREE.PlaneGeometry(gw / 2, gh), uv = pane.attributes.uv;
      for (let i = 0; i < uv.count; i++) uv.setX(i, uv.getX(i) / 2 + (k < 0 ? 0 : 0.5));
      mesh(setColor(pane.translate(k * gw / 4, y0 + gh / 2, 0.05), ...glow), M.reeded, 'cabinet-glass', leaf);
      const mullion = box(0.035, gh, 0.08).translate(k * gw / 6, y0 + gh / 2, 0.07);
      // the leaf's own edge, behind the glass: seen only once the leaves part
      const edge = box(0.02, gh, 0.028).translate(k * 0.0105, y0 + gh / 2, 0.034);
      const bronze = mergeTwo(mullion, edge);
      mesh(bronze, M.darkBronze, 'cabinet-stile', leaf);
      leaf.userData.side = k;
      root.add(leaf);
      front.leaves.push(leaf);
    }
  };
  return front;
}

function mergeTwo(a, b) {
  a = normalizeAttributes(a); b = normalizeAttributes(b);
  const g = new THREE.BufferGeometry();
  for (const k of ['position', 'normal', 'uv', 'color']) {
    const x = a.attributes[k], y = b.attributes[k], out = new Float32Array(x.array.length + y.array.length);
    out.set(x.array); out.set(y.array, x.array.length);
    g.setAttribute(k, new THREE.BufferAttribute(out, x.itemSize));
  }
  return g;
}

export class Cabinet {
  /** `front`: from cabinetFront(). `spec`: config.json's `wardrobe` or null. `prepare(root)`: builds the shaders of what has just been made. */
  constructor({ front, M, spec, prepare }) {
    Object.assign(this, { front, M, spec, prepare });
    this.toHall = front.bay.clone();
    this.toBay = front.bay.clone().invert();
    this.t = 0; // 0 shut, 1 open
    this.want = 0;
    this.calm = false; // reduced motion: open or shut at once
    this.inside = null;
    this.asked = false;
    this.at = new THREE.Vector3();
  }

  get ready() { return !!this.inside; }
  get isOpen() { return this.want === 1; }

  /** Where somebody stands, in the bay's frame, and whether they face the glass. */
  reach(pos, yaw) {
    const p = this.at.copy(pos).applyMatrix4(this.toBay);
    const x = THREE.MathUtils.clamp(p.x, -CABINET.W / 3, CABINET.W / 3), d = Math.hypot(p.x - x, p.z);
    const ahead = new THREE.Vector3(-Math.sin(yaw), 0, -Math.cos(yaw)).transformDirection(this.toBay);
    return this.ready && d < REACH + (this.isOpen ? 0.4 : 0) && p.z > 0 && Math.abs(p.x) < CABINET.W / 2 + 1.2 && -(ahead.x * (p.x - x) + ahead.z * p.z) / Math.max(d, 0.1) > (this.isOpen ? 0.5 : 0.7);
  }

  open(on = !this.isOpen) { if (this.ready) this.want = on ? 1 : 0; }

  async load() {
    this.asked = true;
    try {
      const { buildWardrobe } = await import('./wardrobe.js');
      const inside = await buildWardrobe({ M: this.M, spec: this.spec, front: this.front });
      inside.root.visible = false;
      this.front.root.add(inside.root);
      await this.prepare?.(inside);
      this.inside = inside;
    } catch (err) {
      console.warn('Шкаф остаётся закрытым, вещи не загрузились:', err?.message || err);
    }
  }

  update(dt, { camera }) {
    if (!this.spec) return;
    const p = this.at.setFromMatrixPosition(camera.matrixWorld).applyMatrix4(this.toBay);
    const d = Math.hypot(Math.max(0, Math.abs(p.x) - CABINET.W / 2), p.z);
    if (!this.asked && d < LOAD && p.z > 0) this.load();
    if (this.want && d > LEAVE) this.want = 0;
    if (this.t !== this.want) {
      this.t = this.calm ? this.want : THREE.MathUtils.clamp(this.t + Math.sign(this.want - this.t) * dt / MOVE_S, 0, 1);
      this.pose();
    }
    if (this.t > 0) this.inside.update(dt);
  }

  pose() {
    const back = smoother(span(this.t, 0, 0.3)), aside = smoother(span(this.t, 0.2, 1));
    for (const leaf of this.front.leaves) {
      leaf.position.set(leaf.userData.side * aside * (CABINET.W / 2 + 0.02), 0, back * CABINET.SLOT);
      leaf.visible = this.t < 1; // right behind the wall by then
    }
    const open = this.t > 0;
    this.front.panel.visible = !open;
    this.inside.root.visible = open;
  }
}
