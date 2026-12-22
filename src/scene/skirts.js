import * as THREE from 'three';
import { offsetPolygon } from './layout.js';

export const WARM = [1.0, 0.54, 0.24]; // linear; about 2700 K as an eye used to daylight sees it, a touch warmer than the lines of light in the walls

/**
 * Soft contact shading where things stand on the floor: the planter on the deck, the beds,
 * the urns, the plinths, the deck edge and the foot of the walls. Screen-space AO (N8AO) catches
 * these only at its radius and fades in and out with the view; these are fixed dark gradients
 * baked into one transparent mesh, so the corners stay calm in every mode and cost one draw call.
 *
 * Each strip starts at the contact line with `alpha` and fades out over `width` with an eased
 * curve, so there is no edge to see. Colour is a warm near-black: it darkens the stone the way
 * a real occlusion would, without greying it.
 *
 * The same mesh carries the baked glow of the hidden warm strips under the beds' oak seats and the
 * deck's edge (glow()): light added to what is there, written in the vertices. No lamp, no extra draw.
 */
export class Skirts {
  constructor() {
    this.pos = [];
    this.col = [];
    this.tint = [0.11, 0.085, 0.065];
  }

  /** Falloff from the contact line (t = 0) to the outer edge (t = 1). */
  static fade(t) { const k = 1 - t; return k * k * (0.6 + 0.4 * k); }

  quad(a, b, c, d, aa, ab, ac, ad) {
    // a-b along the contact, d-c along the outside
    this.pos.push(...a, ...b, ...c, ...a, ...c, ...d);
    for (const al of [aa, ab, ac, aa, ac, ad]) this.col.push(...this.shade(al, 0));
  }

  /** What a vertex adds to the picture (rgb) and how much of the picture it keeps (a): shade `dark`, warm light `lit`. */
  shade(dark, lit, colour = WARM) { return [...this.tint.map((t, i) => t * dark + colour[i] * lit), 1 - dark]; }

  /**
   * Baked light and shade on any flat or bent face: `at(u, v)` gives its points (Vector3, a few millimetres off
   * the face, u x v facing out), `f(u, v)` what falls there as [shade, light]; `colour` of the light, linear.
   */
  surface(at, nu, nv, f, colour = WARM) {
    const P = [], C = [];
    for (let j = 0; j <= nv; j++) for (let i = 0; i <= nu; i++) {
      P.push(at(i / nu, j / nv).toArray());
      C.push(this.shade(...f(i / nu, j / nv), colour));
    }
    for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
      const a = j * (nu + 1) + i, b = a + 1, c = b + nu + 1, d = c - 1;
      for (const k of [a, b, c, a, c, d]) { this.pos.push(...P[k]); this.col.push(...C[k]); }
    }
    return this;
  }

  /**
   * Hidden light round a closed outline: `rows` of [offset outwards, height, shade, light], joined into one
   * surface that runs down a face and out over the floor (top row first).
   */
  glow(pts, rows) {
    const rings = rows.map(([d, y, dark, lit]) => ({ p: d ? offsetPolygon(pts, d) : pts, y, c: this.shade(dark, lit) }));
    for (let s = 0; s + 1 < rings.length; s++) {
      const r0 = rings[s], r1 = rings[s + 1];
      pts.forEach((_, i) => {
        const j = (i + 1) % pts.length, at = (r, k) => [r.p[k].x, r.y, r.p[k].y];
        this.pos.push(...at(r0, i), ...at(r0, j), ...at(r1, j), ...at(r0, i), ...at(r1, j), ...at(r1, i));
        this.col.push(...r0.c, ...r0.c, ...r1.c, ...r0.c, ...r1.c, ...r1.c);
      });
    }
    return this;
  }

  /**
   * Around a closed outline (Vector2 in world x, z, counter-clockwise as offsetPolygon expects),
   * from `inset` inside it (hidden under the object) to `width` outside.
   */
  outline(pts, { y = 0.003, width = 0.35, alpha = 0.3, inset = 0.03, steps = 5 } = {}) {
    const rings = [];
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      rings.push({ p: offsetPolygon(pts, -inset + (width + inset) * t), a: alpha * Skirts.fade(t) });
    }
    const n = pts.length;
    for (let s = 0; s < steps; s++) {
      const r0 = rings[s], r1 = rings[s + 1];
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        this.quad([r0.p[i].x, y, r0.p[i].y], [r0.p[j].x, y, r0.p[j].y], [r1.p[j].x, y, r1.p[j].y], [r1.p[i].x, y, r1.p[i].y], r0.a, r0.a, r1.a, r1.a);
      }
    }
    return this;
  }

  /** Around a round foot (circle of radius `r` at x, z). */
  circle(x, z, r, opts = {}) {
    const n = Math.max(24, Math.round(r * 60));
    const pts = Array.from({ length: n }, (_, i) => { const a = (i / n) * Math.PI * 2; return new THREE.Vector2(x + Math.cos(a) * r, z + Math.sin(a) * r); });
    return this.outline(pts, opts);
  }

  /** Around a square foot (side `size`, turned by `rot` about y), corners slightly rounded. */
  square(x, z, size, rot, opts = {}) {
    const h = size / 2, rc = 0.06, pts = [];
    const corners = [[h, h], [-h, h], [-h, -h], [h, -h]];
    corners.forEach(([cx, cz], k) => {
      const a0 = (k * Math.PI) / 2;
      for (let i = 0; i <= 4; i++) {
        const a = a0 + (i / 4) * (Math.PI / 2);
        pts.push([cx - Math.sign(cx) * rc + Math.cos(a) * rc, cz - Math.sign(cz) * rc + Math.sin(a) * rc]);
      }
    });
    // the box's local x, z turned like makeRotationY(rot): x' = x cos + z sin, z' = -x sin + z cos
    const c = Math.cos(rot), s = Math.sin(rot);
    return this.outline(pts.map(([px, pz]) => new THREE.Vector2(x + px * c + pz * s, z - px * s + pz * c)), opts);
  }

  /**
   * Along a straight wall foot, in a local frame given by `matrix` (x along the wall, +z into the
   * room, floor at y = 0): from x0 to x1, darkest at z = z0, fading over `width`; the two ends
   * fade over `ends` metres so a strip never stops with a hard edge.
   */
  strip(matrix, x0, x1, z0, { y = 0.003, width = 0.45, alpha = 0.2, steps = 5, ends = 0.35 } = {}) {
    const n = Math.max(2, Math.round((x1 - x0) / 0.2));
    const v = new THREE.Vector3();
    const at = (x, z) => v.set(x, y, z).applyMatrix4(matrix).toArray();
    const endFade = (x) => Math.min(1, (x - x0) / ends, (x1 - x) / ends);
    for (let s = 0; s < steps; s++) {
      const t0 = s / steps, t1 = (s + 1) / steps;
      const za = z0 - 0.02 + (width + 0.02) * t0, zb = z0 - 0.02 + (width + 0.02) * t1;
      const f0 = alpha * Skirts.fade(t0), f1 = alpha * Skirts.fade(t1);
      for (let i = 0; i < n; i++) {
        const xa = x0 + ((x1 - x0) * i) / n, xb = x0 + ((x1 - x0) * (i + 1)) / n;
        const ea = endFade(xa), eb = endFade(xb);
        this.quad(at(xa, za), at(xb, za), at(xb, zb), at(xa, zb), f0 * ea, f0 * eb, f1 * eb, f1 * ea);
      }
    }
    return this;
  }

  build() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 4));
    g.computeBoundingSphere();
    const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({
      vertexColors: true, transparent: true, depthWrite: false, fog: false, toneMapped: false,
      // picture = rgb + picture * a: shade and light in one pass
      blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.SrcAlphaFactor,
      blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    }));
    m.name = 'contact-skirts';
    m.renderOrder = -1; // over the floor, under every other transparent thing (glass, scans)
    m.frustumCulled = false;
    return m;
  }
}

/** A model's foot, from its lowest 4 cm: { x, z, r } before it is placed (its middle need not be the model's origin). */
export function footOf(object) {
  object.updateMatrixWorld(true);
  const y0 = new THREE.Box3().setFromObject(object).min.y, v = new THREE.Vector3(), foot = new THREE.Box2(), p2 = new THREE.Vector2(), pts = [];
  object.traverse((o) => {
    if (!o.isMesh) return;
    const p = o.geometry.attributes.position;
    for (let i = 0; i < p.count; i++) {
      v.fromBufferAttribute(p, i).applyMatrix4(o.matrixWorld);
      if (v.y < y0 + 0.04) { foot.expandByPoint(p2.set(v.x, v.z)); pts.push(v.x, v.z); }
    }
  });
  const c = foot.getCenter(new THREE.Vector2());
  let r = 0;
  for (let i = 0; i < pts.length; i += 2) r = Math.max(r, Math.hypot(pts[i] - c.x, pts[i + 1] - c.y));
  return { x: c.x, z: c.y, r };
}
