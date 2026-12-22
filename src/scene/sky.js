import * as THREE from 'three';

/**
 * The sky behind the dome, read straight from its panorama.
 *
 * As `scene.background` the panorama is first turned into a cube six times the size of one of its halves
 * (33 MB for the 2K one, 134 MB for a 4K one). That is still how the hall's light is baked from it; once
 * the bake is over, show() drops the cube and draws this dome instead.
 *
 * It is drawn after everything solid, only where nothing stands in front of it. The panorama may be cut
 * off below: how far down it reaches follows from its proportions (a whole one is 2:1), so the 4K sky of
 * «Ultra» holds only what can be seen through the dome.
 */
export class Sky {
  constructor(tex) {
    this.tex = tex;
    this.map = { value: tex }; // the uniform itself: «Ultra» puts the 4K panorama here (see quality.js)
    const uniforms = { map: this.map, intensity: { value: 1 } };
    const mat = new THREE.ShaderMaterial({
      name: 'sky', uniforms, side: THREE.BackSide, depthWrite: false, fog: false, toneMapped: false,
      vertexShader: /* glsl */ `
        varying vec3 vDir;
        void main() {
          vDir = position;
          gl_Position = (projectionMatrix * vec4(mat3(viewMatrix) * position, 1.0)).xyww; // at the far plane
        }`,
      fragmentShader: /* glsl */ `
        #include <common>
        uniform sampler2D map;
        uniform float intensity;
        varying vec3 vDir;
        void main() {
          vec3 d = normalize(vDir);
          vec2 size = vec2(textureSize(map, 0));
          float u = atan(d.z, d.x) * RECIPROCAL_PI2 + 0.5;
          float down = acos(clamp(d.y, -1.0, 1.0)) * RECIPROCAL_PI2 * size.x / size.y; // 0 at the zenith, 1 at the lower edge
          float edge = 0.5 / size.y;
          gl_FragColor = vec4(texture2D(map, vec2(u, clamp(1.0 - down, edge, 1.0 - edge))).rgb * intensity, 1.0);
          #include <colorspace_fragment>
        }`,
    });
    this.mesh = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 1000;
    this.mesh.raycast = () => {};
    // the styles of the looks dim the sky a little (styles.js)
    this.mesh.onBeforeRender = (_r, scene) => { uniforms.intensity.value = scene.backgroundIntensity; };
  }

  /** Take over from `scene.background`, after the light has been baked from it. */
  show(scene) {
    scene.background = null;
    this.tex.dispose(); // and with it the cube made from it
    this.tex.generateMipmaps = false; // never seen smaller than it is, and mipmaps would leave a seam where it closes
    this.tex.minFilter = THREE.LinearFilter;
    this.tex.needsUpdate = true;
    scene.add(this.mesh);
  }
}
