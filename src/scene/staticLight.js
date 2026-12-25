import * as THREE from 'three';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { patchShader } from './materials.js';

/**
 * The hall does not move and neither does its sun, so «Обычное» (and «Авто» on a phone) does not
 * work its light out again for every pixel of every frame. Three things are baked once under the
 * loading screen, from the hall as config.json lays it out, and then only looked up:
 *
 * - `uUpperMask`: the shade of the structure overhead (dome ribs, rings, ceiling ring), in light
 *   space. Everything below it sees the same shade along a sunbeam, so 16 filtered taps become 1.
 * - `uGroundMask`: the sun on the ground, already filtered, in light space: 9 taps become 1. The
 *   floor has one and the raised layer (deck, rugs) another, or the floor beside the deck would
 *   borrow the light of the deck's edge above it. When a figure turns, only its patch is redone.
 * - `uOcc`: how crowded the space is around every point (a coarse blurred volume of the hall).
 *   One tap a step off the surface stands in for the screen-space AO of the walk: corners, the
 *   inside of the crowns, the foot of the beds. Fixed in space, so it cannot crawl or flicker.
 *
 * Everything else (trunks, leaves, beds, figures) keeps the live shadow map with a 2x2 grid of
 * hardware-filtered taps, and only where the sun can reach at all. «Ultra» uses none of this:
 * the switch is a uniform, so changing the mode never recompiles a shader.
 */
export const staticUniforms = {
  uBaked: { value: 0 }, // 0: live shadows (Ultra), 1: the baked masks
  uUpperMask: { value: null },
  uOcc: { value: null },
  uOccMin: { value: new THREE.Vector3() },
  uOccInv: { value: new THREE.Vector3() },
  uOccAmount: { value: 0 }, // 0..1: eased against the screen-space AO of «Осмотреть»
};

/** Above this height (m) only the ceiling and the dome are left: they keep the live soft shadow. */
const UPPER_Y = 6.4;

const OCC = { min: [-14, -0.6, -14], size: [28, 9.0, 28], cell: 0.2, step: 0.34, base: 0.17, gain: 1.15, floor: 0.42 };

let installed = false;
/** Shader chunks shared by every lit material; they only act where STATIC_LIGHT is defined. */
export function installStaticLightChunks() {
  if (installed) return;
  installed = true;
  const C = THREE.ShaderChunk;
  C.shadowmap_pars_vertex += `
#ifdef STATIC_LIGHT
varying vec3 vStaticPos;
#endif
`;
  C.shadowmap_vertex += `
#ifdef STATIC_LIGHT
vStaticPos = worldPosition.xyz;
#endif
`;
  C.shadowmap_pars_fragment += /* glsl */`
#ifdef STATIC_LIGHT
varying vec3 vStaticPos;
uniform float uBaked, uOccAmount;
uniform sampler2D uUpperMask, uGroundMask;
uniform sampler3D uOcc;
uniform vec3 uOccMin, uOccInv;
float staticOcclusion( vec3 worldNormal ) {
	vec3 q = ( vStaticPos + worldNormal * ${OCC.step.toFixed(3)} - uOccMin ) * uOccInv;
	if ( any( lessThan( q, vec3( 0.0 ) ) ) || any( greaterThan( q, vec3( 1.0 ) ) ) ) return 1.0;
	float crowd = max( textureLod( uOcc, q, 0.0 ).r - ${OCC.base.toFixed(3)}, 0.0 );
	#ifdef STATIC_SHADE
	return mix( 1.0, STATIC_SHADE, uOccAmount ); // a recess narrower than the volume's cells
	#endif
	return mix( 1.0, max( 1.0 - crowd * ${OCC.gain.toFixed(3)}, ${OCC.floor.toFixed(3)} ), uOccAmount );
}
#if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 1 && defined( SHADOWMAP_TYPE_PCF )
float inMask( vec2 p ) { return step( 0.0, min( min( p.x, p.y ), min( 1.0 - p.x, 1.0 - p.y ) ) ); }
/** How much sun arrives here, from the baked masks. */
float bakedSun( sampler2DShadow sunMap, vec2 sunSize, float sunBias, float sunSpacing, vec3 c0, vec3 c1 ) {
	// under the structure its shade does not depend on the height: one lookup
	// (and there is no sun beside the map, see upperShadow in lighting.js)
	float shade = textureLod( uUpperMask, c1.xy, 0.0 ).r * inMask( c1.xy );
	if ( shade < 0.004 ) return 0.0;
	#ifdef STATIC_GROUND
	return shade * mix( 1.0, textureLod( uGroundMask, c0.xy, 0.0 ).r, inMask( c0.xy ) );
	#else
	if ( inMask( c0.xy ) < 0.5 || c0.z > 1.0 ) return shade;
	// the small sibling of the live filter: a tent three texels wide out of 4 taps
	vec2 uv = c0.xy * sunSize + 0.5, b = floor( uv ), f = uv - b;
	b = ( b - 0.5 ) / sunSize;
	vec2 w0 = 3.0 - 2.0 * f, w1 = 1.0 + 2.0 * f, t0 = b + ( ( 2.0 - f ) / w0 - 1.0 ) / sunSize, t1 = b + ( f / w1 + 1.0 ) / sunSize;
	float z = c0.z + sunBias;
	return shade * ( w0.x * w0.y * textureLod( sunMap, vec3( t0, z ), 0.0 ) + w1.x * w0.y * textureLod( sunMap, vec3( t1.x, t0.y, z ), 0.0 )
		+ w0.x * w1.y * textureLod( sunMap, vec3( t0.x, t1.y, z ), 0.0 ) + w1.x * w1.y * textureLod( sunMap, vec3( t1, z ), 0.0 ) ) / 16.0;
	#endif
}
#endif
#endif
`;
  C.opaque_fragment = `
#ifdef STATIC_LIGHT
if ( uOccAmount > 0.0 ) outgoingLight *= staticOcclusion( normalize( ( vec4( nonPerturbedNormal, 0.0 ) * viewMatrix ).xyz ) );
#endif
${C.opaque_fragment}`;

  // lights: lighting.js already gave the sun (light 0) its two shadows; add the baked way beside it
  const src = C.lights_fragment_begin;
  const a = src.indexOf('\t#ifdef SHADOWMAP_TYPE_PCF\n\t#define DIR_SHADOW');
  const endMark = '\t#pragma unroll_loop_end';
  const e = src.indexOf(endMark, a);
  if (a < 0 || e < 0) { console.warn('static light: lights chunk changed, baked light off'); return; }
  const live = src.slice(a, e + endMark.length);
  const mine = `\t#if defined( STATIC_LIGHT ) && defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 1 && defined( SHADOWMAP_TYPE_PCF )
	{
		getDirectionalLightInfo( directionalLights[ 0 ], directLight );
		// a surface turned away from the sun gets none of it, whatever stands in between
		if ( dot( geometryNormal, directLight.direction ) > 0.0 ) {
			float sun = 1.0;
			if ( receiveShadow ) {
				vec4 c0 = vDirectionalShadowCoord[ 0 ], c1 = vDirectionalShadowCoord[ 1 ];
				bool below = vStaticPos.y < ${UPPER_Y.toFixed(1)};
				if ( uBaked > 0.5 && below ) {
					sun = bakedSun( directionalShadowMap[ 0 ], directionalLightShadows[ 0 ].shadowMapSize, directionalLightShadows[ 0 ].shadowBias, directionalLightShadows[ 0 ].shadowRadius, c0.xyz, c1.xyz );
				} else {
					// the structure's shade never moves: its mask, one lookup for sixteen, serves the live light too
					if ( below ) sun = textureLod( uUpperMask, c1.xy, 0.0 ).r * inMask( c1.xy );
					else sun = upperShadow( directionalShadowMap[ 1 ], directionalLightShadows[ 1 ].shadowMapSize, directionalLightShadows[ 1 ].shadowIntensity, directionalLightShadows[ 1 ].shadowBias, directionalLightShadows[ 1 ].shadowRadius, c1 );
					if ( uBaked < 0.5 && sun > 0.0 ) sun *= sunShadow( directionalShadowMap[ 0 ], directionalLightShadows[ 0 ].shadowMapSize, directionalLightShadows[ 0 ].shadowIntensity, directionalLightShadows[ 0 ].shadowBias, directionalLightShadows[ 0 ].shadowRadius, c0 );
				}
			}
			if ( sun > 0.0 ) {
				directLight.color *= sun;
				RE_Direct( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );
			}
		}
	}
\t#else
${live}
\t#endif`;
  C.lights_fragment_begin = src.slice(0, a) + mine + src.slice(e + endMark.length);
}

export class StaticLight {
  constructor({ renderer, scene, sun, upper }) {
    Object.assign(this, { renderer, scene, sun, upper });
    this.uniforms = staticUniforms;
    this.layers = [];
    this.pending = null; // null | 'all' | [{x, z}]
    const mask = (size, depthBuffer) => new THREE.WebGLRenderTarget(size, size, {
      format: THREE.RedFormat, type: THREE.UnsignedByteType, depthBuffer, stencilBuffer: false,
      minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: false,
    });
    this.upperRT = mask(1024, false);
    this.groundMask = () => mask(2048, true);
    staticUniforms.uUpperMask.value = this.upperRT.texture;
    // valid 1x1x1 until the volume is built (a sampler3D must never see a missing texture)
    staticUniforms.uOcc.value = volumeTexture(new Uint8Array(1), 1, 1, 1);
  }

  /**
   * Give every lit, opaque material of the hall the lookups. `ground`: the flat ones underfoot, in
   * layers that do not overlap within themselves. `shade`: [material, 0..1] for narrow recesses.
   */
  attach({ ground, shade = [] }) {
    const g = new Map(), seen = new Set(), dark = new Map(shade);
    for (const materials of ground) {
      const rt = this.groundMask(), layer = { rt, meshes: [], uniform: { value: rt.texture }, scene: null };
      this.layers.push(layer);
      materials.forEach((m) => g.set(m, layer));
    }
    this.scene.traverse((o) => {
      if (!o.isMesh) return;
      for (const m of [].concat(o.material)) {
        const layer = g.get(m);
        if (layer && o.receiveShadow) layer.meshes.push(o);
        if (seen.has(m) || !m.isMeshStandardMaterial || m.transparent || m.userData.ambientOnly) continue;
        seen.add(m);
        m.defines = { ...m.defines, STATIC_LIGHT: '' };
        if (layer) m.defines.STATIC_GROUND = '';
        if (dark.has(m)) m.defines.STATIC_SHADE = dark.get(m).toFixed(3);
        patchShader(m, 'static', (shader) => { Object.assign(shader.uniforms, staticUniforms, { uGroundMask: layer?.uniform ?? { value: this.upperRT.texture } }); });
      }
    });
  }

  /** After the shadow maps have been drawn: bake both masks. */
  bakeAll() { this.bakeUpper(); this.bakeGround(null); }

  bakeUpper() {
    const map = this.upper.shadow.map?.depthTexture;
    if (!map) return;
    const s = this.upper.shadow;
    const quad = new FullScreenQuad(new THREE.ShaderMaterial({
      uniforms: { uMap: { value: map }, uStep: { value: s.radius / s.mapSize.x } },
      vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4( position.xy, 0.0, 1.0 ); }',
      fragmentShader: /* glsl */`
        uniform sampler2DShadow uMap; uniform float uStep; varying vec2 vUv;
        void main() {
          float s = 0.0;
          for ( int y = 0; y < 4; y ++ ) for ( int x = 0; x < 4; x ++ ) s += textureLod( uMap, vec3( vUv + ( vec2( float( x ), float( y ) ) - 1.5 ) * uStep, 0.9999 ), 0.0 );
          gl_FragColor = vec4( s / 16.0, 0.0, 0.0, 1.0 );
        }`,
      depthTest: false, depthWrite: false, toneMapped: false,
    }));
    this.into(this.upperRT, () => quad.render(this.renderer));
    quad.material.dispose(); quad.dispose();
  }

  /** The sun on the ground, seen from the sun. With `spots` ({x, z}) only the patches around them. */
  bakeGround(spots) {
    const s = this.sun.shadow, map = s.map?.depthTexture;
    if (!map) return;
    if (!this.groundMat) {
      this.groundMat = new THREE.ShaderMaterial({
        uniforms: { uMap: { value: null }, uMatrix: { value: null }, uStep: { value: 0 }, uBias: { value: 0 }, uNormalBias: { value: 0 } },
        vertexShader: /* glsl */`
          uniform mat4 uMatrix; uniform float uNormalBias; varying vec3 vC;
          void main() {
            vec4 w = modelMatrix * vec4( position, 1.0 );
            w.xyz += normalize( mat3( modelMatrix ) * normal ) * uNormalBias;
            vC = ( uMatrix * w ).xyz;
            gl_Position = vec4( vC * 2.0 - 1.0, 1.0 );
          }`,
        fragmentShader: /* glsl */`
          uniform sampler2DShadow uMap; uniform float uStep, uBias; varying vec3 vC;
          void main() {
            float s = 0.0;
            for ( int y = -1; y <= 1; y ++ ) for ( int x = -1; x <= 1; x ++ ) s += textureLod( uMap, vec3( vC.xy + vec2( float( x ), float( y ) ) * uStep, vC.z + uBias ), 0.0 );
            gl_FragColor = vec4( s / 9.0, 0.0, 0.0, 1.0 );
          }`,
        side: THREE.DoubleSide, toneMapped: false,
      });
      for (const l of this.layers) {
        l.scene = new THREE.Scene();
        l.scene.matrixWorldAutoUpdate = false;
        for (const o of l.meshes) {
          const m = new THREE.Mesh(o.geometry, this.groundMat);
          m.matrixWorld.copy(o.matrixWorld);
          m.frustumCulled = false;
          l.scene.add(m);
        }
      }
      this.groundCam = new THREE.Camera();
    }
    const u = this.groundMat.uniforms;
    u.uMap.value = map; u.uMatrix.value = s.matrix; u.uStep.value = s.radius / s.mapSize.x; u.uBias.value = s.bias; u.uNormalBias.value = s.normalBias;
    // a figure's shadow lands within ~1.7 m of its feet (the sun stands 20 degrees off the zenith)
    const v = new THREE.Vector3();
    for (const { rt, scene } of this.layers) {
      const draw = () => this.renderer.render(scene, this.groundCam), N = rt.width;
      if (!spots) { this.into(rt, draw); continue; }
      const half = Math.ceil((1.7 / (s.camera.right - s.camera.left)) * N);
      rt.scissorTest = true;
      for (const p of spots) {
        v.set(p.x, 0, p.z).applyMatrix4(s.matrix);
        const x0 = Math.max(0, Math.round(v.x * N) - half), y0 = Math.max(0, Math.round(v.y * N) - half);
        rt.scissor.set(x0, y0, Math.min(N - x0, half * 2), Math.min(N - y0, half * 2));
        this.into(rt, draw);
      }
      rt.scissorTest = false;
      rt.scissor.set(0, 0, N, N);
    }
  }

  into(rt, draw) {
    const r = this.renderer, prev = r.getRenderTarget(), auto = r.autoClear, col = r.getClearColor(new THREE.Color()), al = r.getClearAlpha();
    const needs = r.shadowMap.needsUpdate;
    r.setRenderTarget(rt);
    r.setClearColor(0xffffff, 1);
    r.autoClear = false;
    r.clear();
    draw();
    r.autoClear = auto;
    r.setClearColor(col, al);
    r.setRenderTarget(prev);
    r.shadowMap.needsUpdate = needs;
  }

  /** The shadow map is about to be redrawn: bake the ground after it (`spots` null: all of it). */
  queue(spots) {
    if (!spots || this.pending === 'all') this.pending = 'all';
    else this.pending = spots;
  }

  /** After the frame that redrew the shadow map. */
  flush() {
    if (!this.pending) return;
    const p = this.pending;
    this.pending = null;
    if (staticUniforms.uBaked.value > 0.5) this.bakeGround(p === 'all' ? null : p);
    else this.stale = true;
  }

  setBaked(on) {
    staticUniforms.uBaked.value = on ? 1 : 0;
    if (on && this.stale) { this.stale = false; this.pending = 'all'; }
  }

  /**
   * The occlusion volume: every static surface dropped into 20 cm cells, then blurred to about the
   * reach of the screen-space AO. Looks are left out: they change places and have contact shadows.
   */
  buildVolume(skip) {
    const h = OCC.cell, [nx, ny, nz] = OCC.size.map((v) => Math.round(v / h)), [mx, my, mz] = OCC.min;
    let grid = new Float32Array(nx * ny * nz);
    const A = new THREE.Vector3(), B = new THREE.Vector3(), D = new THREE.Vector3(), M = new THREE.Matrix4(), I = new THREE.Matrix4();
    const e1 = new THREE.Vector3(), e2 = new THREE.Vector3(), c = new THREE.Vector3();
    const put = (x, y, z, w) => {
      const i = Math.floor((x - mx) / h), j = Math.floor((y - my) / h), k = Math.floor((z - mz) / h);
      if (i >= 0 && j >= 0 && k >= 0 && i < nx && j < ny && k < nz) grid[i + nx * (j + ny * k)] += w;
    };
    this.scene.updateMatrixWorld(true);
    this.scene.traverse((o) => {
      if (!o.isMesh || !o.receiveShadow || skip(o)) return;
      const mat = [].concat(o.material)[0];
      if (!mat.isMeshStandardMaterial || mat.transparent) return;
      const leaf = mat.alphaTest > 0 ? 0.3 : 1; // a leaf card is mostly holes, and light gets through
      const pos = o.geometry.attributes.position, ix = o.geometry.index, n = ix ? ix.count : pos.count;
      const copies = o.isInstancedMesh ? o.userData.all ?? o.count : 1; // (the fir draws only part of its sprays from afar)
      for (let q = 0; q < copies; q++) {
        M.copy(o.matrixWorld);
        if (o.isInstancedMesh) { o.getMatrixAt(q, I); M.multiply(I); }
        for (let t = 0; t < n; t += 3) {
          A.fromBufferAttribute(pos, ix ? ix.getX(t) : t).applyMatrix4(M);
          B.fromBufferAttribute(pos, ix ? ix.getX(t + 1) : t + 1).applyMatrix4(M);
          D.fromBufferAttribute(pos, ix ? ix.getX(t + 2) : t + 2).applyMatrix4(M);
          e1.subVectors(B, A); e2.subVectors(D, A);
          const area = c.crossVectors(e1, e2).length() / 2, w = (area * leaf) / (h * h);
          const m = Math.ceil(Math.max(e1.length(), e2.length(), B.distanceTo(D)) / (h * 0.7));
          if (m <= 1) { put((A.x + B.x + D.x) / 3, (A.y + B.y + D.y) / 3, (A.z + B.z + D.z) / 3, w); continue; }
          const cells = m * m; // m*m equal small triangles
          for (let a = 0; a < m; a++) for (let b = 0; b < m - a; b++) for (let f = 0; f < (b < m - a - 1 ? 2 : 1); f++) {
            const u = (a + (f ? 2 : 1) / 3) / m, v = (b + (f ? 2 : 1) / 3) / m;
            put(A.x + e1.x * u + e2.x * v, A.y + e1.y * u + e2.y * v, A.z + e1.z * u + e2.z * v, w / cells);
          }
        }
      }
    });
    for (let i = 0; i < grid.length; i++) if (grid[i] > 1) grid[i] = 1;
    // three passes of a 3-cell box along each axis: a bell about half a metre wide
    let tmp = new Float32Array(grid.length);
    for (let pass = 0; pass < 3; pass++) for (const [d, len] of [[1, nx], [nx, ny], [nx * ny, nz]]) {
      for (let i = 0; i < grid.length; i++) {
        const at = Math.floor(i / d) % len;
        tmp[i] = (grid[at > 0 ? i - d : i] + grid[i] + grid[at < len - 1 ? i + d : i]) / 3;
      }
      [grid, tmp] = [tmp, grid];
    }
    const bytes = new Uint8Array(grid.length);
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.min(255, Math.round(grid[i] * 255));
    staticUniforms.uOcc.value.dispose();
    staticUniforms.uOcc.value = volumeTexture(bytes, nx, ny, nz);
    staticUniforms.uOccMin.value.set(mx, my, mz);
    staticUniforms.uOccInv.value.set(1 / (nx * h), 1 / (ny * h), 1 / (nz * h));
  }
}

function volumeTexture(data, x, y, z) {
  const t = new THREE.Data3DTexture(data, x, y, z);
  t.format = THREE.RedFormat;
  t.type = THREE.UnsignedByteType;
  t.minFilter = t.magFilter = THREE.LinearFilter;
  t.unpackAlignment = 1;
  t.needsUpdate = true;
  return t;
}

