// Converts Poly Haven source textures to compressed WebP (<= 2K) in public/assets/tex,
// and bakes the HDR sky into an LDR JPEG used for the view through the glass dome.
import sharp from 'sharp';
import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { HDRLoader } from 'three/examples/jsm/loaders/HDRLoader.js';

const SRC = '.cache/polyhaven';
const OUT = 'public/assets/tex';
fs.mkdirSync(OUT, { recursive: true });

// id -> [outName, size]
const textures = {
  marble_01: ['travertine', 2048],
  oak_veneer_01: ['oak', 2048],
  white_plaster_02: ['plaster', 1024],
  yellow_flower_mulch: ['mulch', 1024],
  bark_willow_02: ['bark', 1024],
  sandstone_blocks_08: ['limestone', 1024],
};

// fit: 'fill' keeps the tiling seamless for sources that are not square
const only = process.argv.slice(2);
const want = (name) => !only.length || only.includes(name);
for (const [id, [name, size]] of Object.entries(textures)) {
  if (!want(name)) continue;
  for (const map of ['diff', 'nor_gl', 'arm']) {
    const src = path.join(SRC, 'tex', id, `${id}_${map}.jpg`);
    const dst = path.join(OUT, `${name}_${map === 'nor_gl' ? 'nor' : map}.webp`);
    const sz = map === 'arm' ? Math.min(size, 1024) : size; // AO/roughness carry little fine detail
    await sharp(src).resize(sz, sz, { fit: 'fill' }).webp({ quality: map === 'diff' ? 86 : 90, effort: 6 }).toFile(dst);
  }
  console.log('tex', name);
}

// 4K sets for near surfaces, loaded only at the highest quality level
const textures4k = { oak_veneer_01: 'oak4k', marble_01: 'travertine4k' };
for (const [id, name] of Object.entries(textures4k)) {
  if (!want(name)) continue;
  for (const map of ['diff', 'nor_gl']) { // the 2K/1K ARM map is reused
    const src = path.join(SRC, 'tex4k', id, `${id}_${map}.jpg`);
    const dst = path.join(OUT, `${name}_${map === 'nor_gl' ? 'nor' : map}.webp`);
    await sharp(src).resize(4096, 4096, { fit: 'fill' }).webp({ quality: map === 'diff' ? 82 : 84, effort: 5 }).toFile(dst);
  }
  console.log('tex', name);
}

// Rug: the boucle source is a coloured plaid, so keep only its loopy relief (normal map) and derive a
// plain grey-beige colour and AO from that relief. Roughness 1, no metal.
if (want('rug')) {
  const S = 1024;
  const nor = await sharp(path.join(SRC, 'tex/wool_boucle/wool_boucle_nor_gl.jpg')).resize(S, S, { fit: 'fill' }).raw().toBuffer();
  const diff = Buffer.alloc(S * S * 3), arm = Buffer.alloc(S * S * 3);
  // cavity: how far the normal tilts away from up, softly blurred by a 3x3 box
  const tilt = new Float32Array(S * S);
  for (let i = 0; i < S * S; i++) {
    const nx = nor[i * 3] / 127.5 - 1, ny = nor[i * 3 + 1] / 127.5 - 1;
    tilt[i] = Math.min(1, Math.sqrt(nx * nx + ny * ny));
  }
  const sortedT = Float32Array.from(tilt).sort();
  const tHi = sortedT[Math.floor(sortedT.length * 0.97)] || 1;
  // linear grey-beige a little darker and greyer than the travertine floor (~0.43/0.36/0.27 after its tint)
  const base = [0.35, 0.318, 0.276];
  // heather: a broad, periodic blur of the relief gives soft lighter/darker drifts in the wool
  const heather = new Float32Array(S * S);
  {
    const R = 12, tmp = new Float32Array(S * S);
    for (let y = 0; y < S; y++) { let acc = 0; for (let k = -R; k <= R; k++) acc += tilt[y * S + ((k + S) % S)]; for (let x = 0; x < S; x++) { tmp[y * S + x] = acc; acc += tilt[y * S + ((x + R + 1) % S)] - tilt[y * S + ((x - R + S) % S)]; } }
    for (let x = 0; x < S; x++) { let acc = 0; for (let k = -R; k <= R; k++) acc += tmp[((k + S) % S) * S + x]; for (let y = 0; y < S; y++) { heather[y * S + x] = acc; acc += tmp[((y + R + 1) % S) * S + x] - tmp[((y - R + S) % S) * S + x]; } }
    let m = 0; for (const v of heather) m += v; m /= heather.length;
    let sd = 0; for (const v of heather) sd += (v - m) ** 2; sd = Math.sqrt(sd / heather.length) || 1;
    for (let i = 0; i < heather.length; i++) heather[i] = (heather[i] - m) / sd;
  }
  const toS = (v) => Math.round(255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055));
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    let t = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) t += tilt[((y + dy + S) % S) * S + ((x + dx + S) % S)];
    t = Math.min(1, t / 9 / tHi);
    const i = y * S + x;
    const shade = (1.22 - 0.72 * t) * (1 + 0.05 * heather[i]); // loops catch light, hollows between them are darker
    for (let c = 0; c < 3; c++) diff[i * 3 + c] = Math.max(0, Math.min(255, toS(base[c] * shade)));
    arm[i * 3] = Math.round(255 * (1 - 0.5 * t)); arm[i * 3 + 1] = 255; arm[i * 3 + 2] = 0;
  }
  const raw = { raw: { width: S, height: S, channels: 3 } };
  await sharp(diff, raw).webp({ quality: 86, effort: 6 }).toFile(path.join(OUT, 'rug_diff.webp'));
  await sharp(arm, raw).webp({ quality: 88, effort: 6 }).toFile(path.join(OUT, 'rug_arm.webp'));
  await sharp(nor, raw).webp({ quality: 90, effort: 6 }).toFile(path.join(OUT, 'rug_nor.webp'));
  console.log('tex rug');
}

// Moss: procedural cushion moss (tileable). Height = rounded cushions (periodic Worley) + mid
// noise + fine strands; colour runs from deep olive in the hollows to a soft yellow-green on top.
if (want('moss')) {
  const S = 1024;
  const hash = (x, y, s) => { let h = (x * 374761393 + y * 668265263 + s * 2147483647) | 0; h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };
  const vnoise = (x, y, P, s) => {
    const xi = Math.floor(x), yi = Math.floor(y), fx = x - xi, fy = y - yi;
    const u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy);
    const h = (i, j) => hash(((i % P) + P) % P, ((j % P) + P) % P, s);
    return (h(xi, yi) * (1 - u) + h(xi + 1, yi) * u) * (1 - v) + (h(xi, yi + 1) * (1 - u) + h(xi + 1, yi + 1) * u) * v;
  };
  const worley = (x, y, P, s) => {
    const xi = Math.floor(x), yi = Math.floor(y);
    let d1 = 9;
    for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
      const cx = xi + i, cy = yi + j, wx = ((cx % P) + P) % P, wy = ((cy % P) + P) % P;
      const px = cx + 0.15 + 0.7 * hash(wx, wy, s), py = cy + 0.15 + 0.7 * hash(wx, wy, s + 7);
      const r = 0.75 + 0.5 * hash(wx, wy, s + 13); // cushions of different sizes
      const d = Math.hypot(x - px, y - py) / r;
      if (d < d1) d1 = d;
    }
    return d1;
  };
  const H = new Float32Array(S * S);
  const P1 = 14, P2 = 40, P3 = 160, P4 = 420;
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const u = x / S, v = y / S;
    const w = worley(u * P1, v * P1, P1, 3);
    const cushion = Math.sqrt(Math.max(0, 1 - Math.min(1, w * 0.92) ** 2)); // rounded dome per cell
    const mid = vnoise(u * P2, v * P2, P2, 5);
    const fine = vnoise(u * P3, v * P3, P3, 9) * 0.6 + vnoise(u * P4, v * P4, P4, 11) * 0.4;
    H[y * S + x] = cushion * 0.62 + mid * 0.18 + fine * 0.2;
  }
  const diff = Buffer.alloc(S * S * 3), nor = Buffer.alloc(S * S * 3), arm = Buffer.alloc(S * S * 3);
  const toS = (v) => Math.round(255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055));
  const deep = [0.028, 0.04, 0.016], top = [0.15, 0.175, 0.06];
  const k = 7.0; // normal strength
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const i = y * S + x;
    const h = H[i];
    const t = Math.min(1, Math.max(0, (h - 0.2) / 0.65));
    const fleck = hash(x, y, 17) < 0.035 ? 1.25 : 1; // a few brighter tips
    for (let c = 0; c < 3; c++) diff[i * 3 + c] = Math.min(255, toS((deep[c] + (top[c] - deep[c]) * t) * fleck));
    const hx = H[y * S + ((x + 1) % S)] - H[y * S + ((x - 1 + S) % S)];
    const hy = H[((y + 1) % S) * S + x] - H[((y - 1 + S) % S) * S + x];
    let nx = -hx * k, ny = hy * k, nz = 1; const l = Math.hypot(nx, ny, nz); nx /= l; ny /= l; nz /= l;
    nor[i * 3] = Math.round((nx * 0.5 + 0.5) * 255); nor[i * 3 + 1] = Math.round((ny * 0.5 + 0.5) * 255); nor[i * 3 + 2] = Math.round((nz * 0.5 + 0.5) * 255);
    arm[i * 3] = Math.round(255 * (0.35 + 0.65 * t)); arm[i * 3 + 1] = 240; arm[i * 3 + 2] = 0;
  }
  const raw = { raw: { width: S, height: S, channels: 3 } };
  await sharp(diff, raw).webp({ quality: 86, effort: 6 }).toFile(path.join(OUT, 'moss_diff.webp'));
  await sharp(nor, raw).webp({ quality: 90, effort: 6 }).toFile(path.join(OUT, 'moss_nor.webp'));
  await sharp(arm, raw).resize(512, 512).webp({ quality: 88, effort: 6 }).toFile(path.join(OUT, 'moss_arm.webp'));
  console.log('tex moss');
}

// Sky: HDR -> exposure-scaled, gently compressed LDR JPEG (sRGB). 2048x1024 whole, the light is baked from it;
// for «Ultra» 4096 wide with the same exposure, cut 5 degrees above the horizon: the walls hide the rest.
for (const winter of [false, true]) {
  if (!want(winter ? 'sky-winter' : 'sky')) continue;
  const src = winter ? 'sky_winter' : 'sky', name = winter ? 'sky-winter' : 'sky';
  // the overcast winter one: bluer, the clouds more drawn (or it is one flat grey), a step below the snow on the dome
  const tint = winter ? [0.58, 0.68, 0.83] : [1, 1, 1], contrast = winter ? 1.9 : 1;
  const parse = (file) => {
    const buf = fs.readFileSync(path.join(SRC, 'hdri', file));
    return loader.parse(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
  };
  const loader = new HDRLoader();
  loader.setDataType(THREE.FloatType);
  const { data, width, height } = parse(`${src}_2k.hdr`);
  // find a robust white point (99th percentile luminance)
  const lum = new Float32Array(width * height);
  for (let i = 0; i < width * height; i++) lum[i] = 0.2126 * data[i * 4] + 0.7152 * data[i * 4 + 1] + 0.0722 * data[i * 4 + 2];
  const sorted = Float32Array.from(lum).sort();
  const white = sorted[Math.floor(sorted.length * 0.995)];
  const median = sorted[Math.floor(sorted.length * 0.5)];
  console.log('sky white', white.toFixed(3), 'median', median.toFixed(3));
  const toSRGB = (v) => (v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055);
  const write = async (px, w, h, file) => {
    const out = Buffer.alloc(w * h * 3);
    for (let i = 0; i < w * h; i++) {
      for (let c = 0; c < 3; c++) {
        let v = (px[i * 4 + c] / white) * tint[c];
        if (contrast !== 1) v *= ((0.2126 * px[i * 4] + 0.7152 * px[i * 4 + 1] + 0.0722 * px[i * 4 + 2]) / median) ** (contrast - 1);
        v = v / (1 + 0.15 * v); // soft shoulder for the brightest cloud edges
        out[i * 3 + c] = Math.max(0, Math.min(255, Math.round(toSRGB(Math.min(v * 1.15, 1)) * 255)));
      }
    }
    await sharp(out, { raw: { width: w, height: h, channels: 3 } }).jpeg({ quality: 88, mozjpeg: true }).toFile(path.join(OUT, file));
    console.log(file, w, h);
  };
  await write(data, width, height, `${name}.jpg`);
  const big = parse(`${src}_4k.hdr`);
  await write(big.data, big.width, Math.ceil((big.height * 85) / 180), `${name}4k.jpg`);
}
