// Reading and writing gaussian-splat files for the tools: 3DGS PLY (binary or ascii) and SPZ v2.
// Splats are kept as plain columns: { count, x, y, z, dc: [r, g, b], opacity, scale: [s0, s1, s2],
// rot: [w, x, y, z], rest: { name: Float32Array } }. Opacity and scales stay in the file's own
// encoding (logit, log), as 3DGS PLY stores them.
import { readFileSync, writeFileSync } from 'node:fs';
import { gzipSync, gunzipSync } from 'node:zlib';

const TYPES = {
  char: ['getInt8', 1], int8: ['getInt8', 1], uchar: ['getUint8', 1], uint8: ['getUint8', 1],
  short: ['getInt16', 2], int16: ['getInt16', 2], ushort: ['getUint16', 2], uint16: ['getUint16', 2],
  int: ['getInt32', 4], int32: ['getInt32', 4], uint: ['getUint32', 4], uint32: ['getUint32', 4],
  float: ['getFloat32', 4], float32: ['getFloat32', 4], double: ['getFloat64', 8], float64: ['getFloat64', 8],
};

export function readPly(path) {
  const buf = readFileSync(path);
  const headEnd = buf.indexOf('end_header');
  if (headEnd < 0) throw new Error(`${path}: это не PLY (нет end_header)`);
  const nl = buf.indexOf(0x0a, headEnd);
  const header = buf.subarray(0, nl + 1).toString('latin1').split(/\r?\n/);
  let format = '', count = 0, inVertex = false, otherBefore = false;
  const props = [];
  for (const line of header) {
    const w = line.trim().split(/\s+/);
    if (w[0] === 'format') format = w[1];
    else if (w[0] === 'element') {
      inVertex = w[1] === 'vertex';
      if (inVertex) count = Number(w[2]);
      else if (!count) otherBefore = true;
    } else if (w[0] === 'property' && inVertex) {
      if (w[1] === 'list') throw new Error(`${path}: списки в вершинах не поддерживаются`);
      props.push({ name: w[2], type: w[1] });
    }
  }
  if (otherBefore) throw new Error(`${path}: перед вершинами есть другие элементы, такой PLY не поддерживается`);
  if (!count) throw new Error(`${path}: в PLY нет вершин`);
  const cols = Object.fromEntries(props.map((p) => [p.name, new Float32Array(count)]));
  let off = nl + 1;
  if (format === 'ascii') {
    const lines = buf.subarray(off).toString('latin1').split(/\r?\n/);
    for (let i = 0; i < count; i++) {
      const v = lines[i].trim().split(/\s+/);
      props.forEach((p, k) => { cols[p.name][i] = Number(v[k]); });
    }
  } else {
    const le = format === 'binary_little_endian';
    if (!le && format !== 'binary_big_endian') throw new Error(`${path}: неизвестный формат PLY ${format}`);
    const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    const readers = props.map((p) => { const t = TYPES[p.type]; if (!t) throw new Error(`тип ${p.type}`); return { col: cols[p.name], fn: t[0], size: t[1] }; });
    for (let i = 0; i < count; i++) {
      for (const r of readers) { r.col[i] = dv[r.fn](off, le); off += r.size; }
    }
  }
  const need = (n) => { if (!cols[n]) throw new Error(`${path}: нет свойства ${n} — это не 3DGS PLY?`); return cols[n]; };
  const rest = {};
  for (const p of props) if (p.name.startsWith('f_rest_')) rest[p.name] = cols[p.name];
  return {
    count,
    x: need('x'), y: need('y'), z: need('z'),
    dc: [need('f_dc_0'), need('f_dc_1'), need('f_dc_2')],
    opacity: need('opacity'),
    scale: [need('scale_0'), need('scale_1'), need('scale_2')],
    rot: [need('rot_0'), need('rot_1'), need('rot_2'), need('rot_3')],
    rest,
    extra: props.map((p) => p.name).filter((n) => !/^(x|y|z|f_dc_\d|opacity|scale_\d|rot_\d|f_rest_\d+)$/.test(n)),
  };
}

/** Binary little-endian 3DGS PLY. `withRest` keeps the f_rest columns (default: dropped). */
export function writePly(path, s, { withRest = false } = {}) {
  const names = ['x', 'y', 'z', 'f_dc_0', 'f_dc_1', 'f_dc_2'];
  const restNames = withRest ? Object.keys(s.rest).sort((a, b) => Number(a.slice(7)) - Number(b.slice(7))) : [];
  names.push(...restNames, 'opacity', 'scale_0', 'scale_1', 'scale_2', 'rot_0', 'rot_1', 'rot_2', 'rot_3');
  const cols = {
    x: s.x, y: s.y, z: s.z, f_dc_0: s.dc[0], f_dc_1: s.dc[1], f_dc_2: s.dc[2], opacity: s.opacity,
    scale_0: s.scale[0], scale_1: s.scale[1], scale_2: s.scale[2], rot_0: s.rot[0], rot_1: s.rot[1], rot_2: s.rot[2], rot_3: s.rot[3],
    ...Object.fromEntries(restNames.map((n) => [n, s.rest[n]])),
  };
  const header = `ply\nformat binary_little_endian 1.0\nelement vertex ${s.count}\n${names.map((n) => `property float ${n}`).join('\n')}\nend_header\n`;
  const body = Buffer.alloc(s.count * names.length * 4);
  let o = 0;
  const list = names.map((n) => cols[n]);
  for (let i = 0; i < s.count; i++) for (const c of list) { body.writeFloatLE(c[i], o); o += 4; }
  const out = Buffer.concat([Buffer.from(header, 'latin1'), body]);
  writeFileSync(path, out);
  return out.length;
}

/**
 * SPZ v2 (Niantic's compressed splats; Spark reads it): gzip of a 16-byte header and packed
 * columns. Only the base colour (spherical-harmonics degree 0) is written. Values are packed
 * as they are, in the PLY's own axes: Spark reads both files the same way.
 */
const SPZ_MAGIC = 0x5053474e; // "NGSP"
const COLOR_SCALE = 0.15;
export function writeSpz(path, s, { fractionalBits = 12 } = {}) {
  const n = s.count;
  const head = Buffer.alloc(16);
  head.writeUInt32LE(SPZ_MAGIC, 0);
  head.writeUInt32LE(2, 4);
  head.writeUInt32LE(n, 8);
  head.writeUInt8(0, 12); // sh degree
  head.writeUInt8(fractionalBits, 13);
  head.writeUInt8(0, 14); // flags
  head.writeUInt8(0, 15);
  const pos = Buffer.alloc(n * 9), alpha = Buffer.alloc(n), color = Buffer.alloc(n * 3), scale = Buffer.alloc(n * 3), rot = Buffer.alloc(n * 3);
  const k = 1 << fractionalBits, lim = (1 << 23) - 1;
  const u8 = (v) => Math.max(0, Math.min(255, Math.round(v)));
  for (let i = 0; i < n; i++) {
    [s.x[i], s.y[i], s.z[i]].forEach((v, a) => {
      const f = Math.max(-lim, Math.min(lim, Math.round(v * k)));
      const o = i * 9 + a * 3;
      pos[o] = f & 0xff; pos[o + 1] = (f >> 8) & 0xff; pos[o + 2] = (f >> 16) & 0xff;
    });
    alpha[i] = u8((1 / (1 + Math.exp(-s.opacity[i]))) * 255);
    for (let c = 0; c < 3; c++) {
      color[i * 3 + c] = u8(s.dc[c][i] * (COLOR_SCALE * 255) + 0.5 * 255);
      scale[i * 3 + c] = u8((s.scale[c][i] + 10) * 16);
    }
    // quaternion w, x, y, z -> normalised, w >= 0, store x, y, z
    let w = s.rot[0][i], x = s.rot[1][i], y = s.rot[2][i], z = s.rot[3][i];
    const l = Math.hypot(w, x, y, z) || 1;
    const sg = w < 0 ? -1 : 1;
    x = (x / l) * sg; y = (y / l) * sg; z = (z / l) * sg;
    rot[i * 3] = u8(x * 127.5 + 127.5); rot[i * 3 + 1] = u8(y * 127.5 + 127.5); rot[i * 3 + 2] = u8(z * 127.5 + 127.5);
  }
  const out = gzipSync(Buffer.concat([head, pos, alpha, color, scale, rot]), { level: 9 });
  writeFileSync(path, out);
  return out.length;
}

/** SPZ v2 reader (degree-0 colours), to check what writeSpz wrote. */
export function readSpz(path) {
  const b = gunzipSync(readFileSync(path));
  if (b.readUInt32LE(0) !== SPZ_MAGIC) throw new Error('не SPZ');
  const n = b.readUInt32LE(8), shDeg = b.readUInt8(12), fb = b.readUInt8(13);
  if (shDeg !== 0) throw new Error('reader handles sh degree 0 only');
  let o = 16;
  const x = new Float32Array(n), y = new Float32Array(n), z = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    for (const [a, col] of [[0, x], [1, y], [2, z]]) {
      const p = o + i * 9 + a * 3;
      let f = b[p] | (b[p + 1] << 8) | (b[p + 2] << 16);
      if (f & 0x800000) f |= ~0xffffff;
      col[i] = f / (1 << fb);
    }
  }
  o += n * 9;
  const alpha = new Float32Array(n); for (let i = 0; i < n; i++) alpha[i] = b[o + i] / 255; o += n;
  const dc = [0, 1, 2].map((c) => Float32Array.from({ length: n }, (_, i) => (b[o + i * 3 + c] / 255 - 0.5) / COLOR_SCALE)); o += n * 3;
  const scale = [0, 1, 2].map((c) => Float32Array.from({ length: n }, (_, i) => b[o + i * 3 + c] / 16 - 10)); o += n * 3;
  return { count: n, x, y, z, alpha, dc, scale };
}

export const SH_C0 = 0.28209479177387814;
export const sigmoid = (v) => 1 / (1 + Math.exp(-v));
export const logit = (p) => Math.log(p / (1 - p));

/** Keeps the splats where keep[i] is true. */
export function select(s, keep) {
  const idx = [];
  for (let i = 0; i < s.count; i++) if (keep[i]) idx.push(i);
  const pick = (a) => Float32Array.from(idx, (i) => a[i]);
  return {
    count: idx.length,
    x: pick(s.x), y: pick(s.y), z: pick(s.z),
    dc: s.dc.map(pick), opacity: pick(s.opacity), scale: s.scale.map(pick), rot: s.rot.map(pick),
    rest: Object.fromEntries(Object.entries(s.rest).map(([k, v]) => [k, pick(v)])),
    extra: [],
  };
}
