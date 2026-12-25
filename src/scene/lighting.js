import * as THREE from 'three';
import { assetUrl, manager } from '../core/assets.js';
import { installStaticLightChunks } from './staticLight.js';

/**
 * The ceiling ring, drum and dome frame live on this layer only (the main camera enables it).
 * They stay out of the sun's sharp shadow map and cast into a second, soft one instead.
 */
export const UPPER_LAYER = 6;

/**
 * Daylight through the dome, sky backdrop, warm haze, and an environment map baked from the
 * scene itself so reflections show the room.
 *
 * Shadows come in two kinds, as with real daylight: the sun's penumbra grows with the distance
 * to the occluder, and the dome glass diffuses it further.
 * - Near occluders (trees, beds, figures, walls): the sun's own shadow map, crisp, so the olive
 *   still lays its dappled shade on the floor.
 * - The structure 7-10 m overhead (dome ribs and rings, drum, ceiling ring): a second shadow map,
 *   wide and smooth, so the ribs read as soft bands of light instead of a web of hard lines.
 *   It belongs to a light that carries no light of its own: the shader patch below applies its
 *   shade to the sun (directional light 0) and skips it in the light loop.
 */
export function setupLighting(scene) {
  installUpperShadowChunk();
  installStaticLightChunks();
  const sun = new THREE.DirectionalLight(0xfff3e4, 2.6);
  sun.position.set(6.5, 22, 4.5);
  sun.target.position.set(0, 0, 0);
  sun.castShadow = true;
  const s = sun.shadow;
  s.mapSize.set(2048, 2048);
  s.camera.left = -14; s.camera.right = 14; s.camera.top = 14; s.camera.bottom = -14;
  s.camera.near = 8; s.camera.far = 40;
  s.bias = -0.0004;
  s.normalBias = 0.05; // curved figures (mannequins, trunks) showed speckled self-shadow acne at 0.03
  s.radius = 1.3; // tap spacing in texels where the ground's sun is baked (staticLight.js); the live filter sets its own
  // layer 0 plus a spare bit, so the shadow pass uses these layers (not the camera's) and skips UPPER_LAYER
  s.camera.layers.set(0);
  s.camera.layers.enable(31);
  scene.add(sun, sun.target);

  // the soft shade of the structure overhead; added after the sun, so it is directional light 1
  const upper = new THREE.DirectionalLight(0x000000, 0);
  upper.name = 'upper-shade';
  upper.position.copy(sun.position);
  upper.target = sun.target;
  upper.castShadow = true;
  const u = upper.shadow;
  u.mapSize.set(1024, 1024);
  u.camera.left = -14; u.camera.right = 14; u.camera.top = 14; u.camera.bottom = -14;
  u.camera.near = 8; u.camera.far = 40;
  u.bias = -0.0015;
  u.normalBias = 0.04;
  u.radius = 3.2; // tap spacing in texels (2.7 cm): ~30 cm wide soft edge
  u.intensity = 1.0; // the ceiling must still block the sun; thin ribs fade through the blur alone
  u.camera.layers.set(UPPER_LAYER);
  u.autoUpdate = false; // the structure never moves: render this map once
  u.needsUpdate = true;
  scene.add(upper);

  // gentle cool fill from the sky dome (bounce comes from the baked env map)
  const hemi = new THREE.HemisphereLight(0xe9eef2, 0xcbb9a2, 0.35);
  scene.add(hemi);

  // warm, soft haze: crisp foreground, distance melts away
  scene.fog = new THREE.FogExp2(0xe8dfd2, 0.022);
  return { sun, hemi, upper };
}

let chunkInstalled = false;
function installUpperShadowChunk() {
  if (chunkInstalled) return;
  chunkInstalled = true;
  const C = THREE.ShaderChunk;
  // Smooth grids of hardware-filtered taps. The stock PCF kernel rotates 5 taps by per-pixel noise,
  // which shows as a speckle on smooth figures inside the leaf dapples; a grid has no noise.
  C.shadowmap_pars_fragment += /* glsl */`
#if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 0 && defined( SHADOWMAP_TYPE_PCF )
float sunShadow( sampler2DShadow map, vec2 size, float intensity, float bias, float spacing, vec4 coord ) {
	coord.xyz /= coord.w;
	coord.z += bias;
	if ( coord.x < 0.0 || coord.x > 1.0 || coord.y < 0.0 || coord.y > 1.0 || coord.z > 1.0 ) return 1.0;
	// a tent five texels wide out of 9 filtered taps, each placed by where the point falls inside its texel
	// (after I. Castano's PCF for The Witness). Taps a fixed way apart, two texels in Ultra, left gaps
	// between them, and the shadow map's own grid showed on the floor
	vec2 uv = coord.xy * size + 0.5, b = floor( uv ), f = uv - b;
	b = ( b - 0.5 ) / size;
	vec3 uw = vec3( 4.0 - 3.0 * f.x, 7.0, 1.0 + 3.0 * f.x ), vw = vec3( 4.0 - 3.0 * f.y, 7.0, 1.0 + 3.0 * f.y );
	vec3 u = vec3( ( 3.0 - 2.0 * f.x ) / uw.x - 2.0, ( 3.0 + f.x ) / 7.0, f.x / uw.z + 2.0 ) / size.x;
	vec3 v = vec3( ( 3.0 - 2.0 * f.y ) / vw.x - 2.0, ( 3.0 + f.y ) / 7.0, f.y / vw.z + 2.0 ) / size.y;
	float s = 0.0;
	for ( int y = 0; y < 3; y ++ ) {
		for ( int x = 0; x < 3; x ++ ) {
			s += uw[ x ] * vw[ y ] * texture( map, vec3( b + vec2( u[ x ], v[ y ] ), coord.z ) );
		}
	}
	return mix( 1.0, s / 144.0, intensity );
}
#endif
#if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 1 && defined( SHADOWMAP_TYPE_PCF )
float upperShadow( sampler2DShadow map, vec2 size, float intensity, float bias, float spacing, vec4 coord ) {
	coord.xyz /= coord.w;
	coord.z += bias;
	// beside the map there is only what lies under the ceiling (the top of the walls, the passages): the sun
	// never gets there, and calling it lit cut a hard triangle of light into the white wall
	if ( coord.x < 0.0 || coord.x > 1.0 || coord.y < 0.0 || coord.y > 1.0 ) return 0.0;
	if ( coord.z > 1.0 ) return 1.0;
	vec2 t = spacing / size;
	float s = 0.0;
	for ( int y = 0; y < 4; y ++ ) {
		for ( int x = 0; x < 4; x ++ ) {
			vec2 w = vec2( float( x ), float( y ) ) - 1.5;
			s += texture( map, vec3( coord.xy + w * t, coord.z ) );
		}
	}
	return mix( 1.0, s / 16.0, intensity );
}
#endif
`;
  const loopStart = '\t#pragma unroll_loop_start\n\tfor ( int i = 0; i < NUM_DIR_LIGHTS; i ++ ) {\n';
  const src = C.lights_fragment_begin;
  const a = src.indexOf('#if ( NUM_DIR_LIGHTS > 0 ) && defined( RE_Direct )');
  const b = src.indexOf(loopStart, a);
  const e = src.indexOf('\t#pragma unroll_loop_end', b);
  if (a < 0 || b < 0 || e < 0) { console.warn('upper shadow: lights chunk changed, soft dome shadow off'); return; }
  const body = src.slice(b + loopStart.length, e).replace(/\n\t}\n\s*$/, '\n')
    .replace('getShadow( directionalShadowMap[ i ]', 'DIR_SHADOW( directionalShadowMap[ i ]');
  if (!body.includes('DIR_SHADOW(')) { console.warn('upper shadow: directional shadow call changed'); return; }
  const block = `\t#ifdef SHADOWMAP_TYPE_PCF
\t#define DIR_SHADOW sunShadow
\t#else
\t#define DIR_SHADOW getShadow
\t#endif
\tfloat upperShade = 1.0;
\t#if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 1 && defined( SHADOWMAP_TYPE_PCF )
\tif ( receiveShadow ) upperShade = upperShadow( directionalShadowMap[ 1 ], directionalLightShadows[ 1 ].shadowMapSize, directionalLightShadows[ 1 ].shadowIntensity, directionalLightShadows[ 1 ].shadowBias, directionalLightShadows[ 1 ].shadowRadius, vDirectionalShadowCoord[ 1 ] );
\t#endif
${loopStart}\t\t#if ( UNROLLED_LOOP_INDEX != 1 ) || ( NUM_DIR_LIGHT_SHADOWS < 2 )
${body.replace('\t\tRE_Direct(', '\t\t#if ( UNROLLED_LOOP_INDEX == 0 )\n\t\tdirectLight.color *= upperShade;\n\t\t#endif\n\t\tRE_Direct(')}\t\t#endif
\t}
`;
  C.lights_fragment_begin = src.slice(0, b) + block + src.slice(e);
}

export function loadSky(scene, file = 'sky.jpg') {
  // counted by the loading screen: the hall's light is baked from it
  const tex = new THREE.TextureLoader(manager).load(assetUrl(`assets/tex/${file}`));
  tex.mapping = THREE.EquirectangularReflectionMapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  scene.background = tex;
  scene.backgroundIntensity = 1.35;
  return tex;
}

/**
 * Bake a PMREM environment from inside the room. Two bounces: first lit by the sky only,
 * then by the first capture, so shaded areas pick up warm light reflected from stone and wood.
 *
 * `skyOnly()` lights the hall with the bare sky at the same size as the final capture: the shaders
 * carry that size, so what is compiled for the bake is already what the hall runs with.
 */
export class EnvironmentBake {
  constructor(renderer, scene, { position = new THREE.Vector3(0, 2.6, 0), size = 256 } = {}) {
    Object.assign(this, { renderer, scene });
    this.pmrem = new THREE.PMREMGenerator(renderer);
    this.rt = new THREE.WebGLCubeRenderTarget(size, { type: THREE.HalfFloatType, generateMipmaps: false });
    this.cam = new THREE.CubeCamera(0.1, 80, this.rt);
    this.cam.children.forEach((c) => c.layers.enable(UPPER_LAYER));
    this.cam.position.copy(position);
    this.envRT = null;
  }

  capture(scene) {
    this.cam.update(this.renderer, scene);
    const next = this.pmrem.fromCubemap(this.rt.texture);
    this.envRT?.dispose();
    this.envRT = next;
    this.scene.environment = next.texture;
  }

  skyOnly() {
    const s = new THREE.Scene();
    s.background = this.scene.background;
    this.capture(s);
    this.scene.environmentIntensity = 1.0;
  }

  bounce() { this.capture(this.scene); }

  dispose() { this.rt.dispose(); this.pmrem.dispose(); }
}
