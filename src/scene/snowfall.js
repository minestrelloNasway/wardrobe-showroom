import * as THREE from 'three';
import { globalUniforms } from './materials.js';
import { mulberry32 } from './trees.js';

const HEIGHT = 4.5; // m of falling above the glass

/**
 * A sparse, slow snowfall over the dome: one draw of a few hundred points moved in the vertex shader. Each falls
 * to the glass under it and fades there, so none can ever be inside the hall; the frame and the snow on the panes
 * are drawn over it. Not in the scene at all while the visitor asks for less motion (see main.js).
 */
export function buildSnowfall(glass, count = 420) {
  const { Rs, cy, thetaMax } = glass.userData.frame, R = Rs * Math.sin(thetaMax);
  const rng = mulberry32(77), at = new Float32Array(count * 3), dice = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) {
    const r = Math.sqrt(rng()) * (R - 0.5), a = rng() * Math.PI * 2;
    at.set([Math.cos(a) * r, rng(), Math.sin(a) * r], i * 3); // y: where in its fall it starts
    dice.set([0.3 + rng() * 0.22, rng() * 6.283, 0.1 + rng() * 0.22, 0.04 + rng() * 0.04], i * 4); // speed m/s, phase, sway m, width m
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(at, 3));
  g.setAttribute('aDice', new THREE.BufferAttribute(dice, 4));
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, cy + Rs, 0), R + HEIGHT);
  const uniforms = { uTime: globalUniforms.uTime, uHalf: { value: 500 }, uLevel: { value: 1 } };
  const snow = new THREE.Points(g, new THREE.ShaderMaterial({
    name: 'snowfall', uniforms, transparent: true, depthWrite: false, toneMapped: false,
    vertexShader: /* glsl */`
      uniform float uTime, uHalf;
      attribute vec4 aDice;
      varying float vAlpha;
      void main() {
        float h = fract( position.y - uTime * aDice.x / ${HEIGHT.toFixed(2)} ) * ${HEIGHT.toFixed(2)};
        vec2 p = position.xz + aDice.z * vec2( sin( uTime * 0.5 + aDice.y ), cos( uTime * 0.37 + aDice.y * 1.7 ) );
        float glassY = ${cy.toFixed(4)} + sqrt( max( ${(Rs * Rs).toFixed(4)} - dot( p, p ), 0.0 ) );
        vec4 mv = viewMatrix * vec4( p.x, glassY + 0.1 + h, p.y, 1.0 );
        gl_Position = projectionMatrix * mv;
        float px = aDice.w * projectionMatrix[1][1] * uHalf / -mv.z, drawn = max( px, 2.0 );
        gl_PointSize = drawn;
        // a flake thinner than a pixel is drawn fainter, not smaller, or it would twinkle
        vAlpha = 0.95 * clamp( px / drawn, 0.35, 1.0 ) * smoothstep( 0.0, 0.3, h ) * ( 1.0 - smoothstep( ${(HEIGHT * 0.75).toFixed(2)}, ${HEIGHT.toFixed(2)}, h ) );
      }`,
    fragmentShader: /* glsl */`
      uniform float uLevel;
      varying float vAlpha;
      void main() {
        float d = length( gl_PointCoord - 0.5 ) * 2.0;
        gl_FragColor = vec4( vec3( 0.97, 1.0, 1.04 ) * 1.55 * uLevel, vAlpha * ( 1.0 - smoothstep( 0.35, 1.0, d ) ) );
      }`,
  }));
  snow.name = 'snowfall';
  snow.renderOrder = 1; // under the glass (2)
  const size = new THREE.Vector2();
  snow.onBeforeRender = (renderer, scene) => {
    const t = renderer.getRenderTarget();
    uniforms.uHalf.value = (t ? t.height : renderer.getDrawingBufferSize(size).y) / 2;
    uniforms.uLevel.value = scene.backgroundIntensity / 1.35;
  };
  return snow;
}
