// Sky dome (placeholder gradient for the geomorphology pass; replaced by the scattering model).
import * as THREE from 'three';
import { PRECISION, FRAG_OUT } from './glsl.js';

const VERT = /* glsl */`
out vec3 vDir;
void main() {
  vDir = position;
  vec4 p = projectionMatrix * viewMatrix * vec4(position * 1000.0 + cameraPosition, 1.0);
  gl_Position = p.xyww;
}
`;
const FRAG = /* glsl */`
${PRECISION}
${FRAG_OUT}
uniform vec3 uSunDir;
uniform vec3 uZenith;
uniform vec3 uHorizon;      // = fog colour away from the sun
uniform vec3 uSunGlow;      // = fog colour towards the sun
in vec3 vDir;
void main() {
  vec3 d = normalize(vDir);
  float h = clamp(d.y, 0.0, 1.0);
  // the horizon band carries the same colour as the haze that swallows the distant terrain, so
  // the land and the sky meet without a cut
  vec2 hd = normalize(d.xz + vec2(1e-5));
  vec2 sd = normalize(uSunDir.xz + vec2(1e-5));
  vec3 hz = mix(uHorizon, uSunGlow, pow(max(dot(hd, sd), 0.0), 4.0) * smoothstep(0.5, 0.0, h) * 0.75);
  vec3 col = mix(hz * 1.15, uZenith, pow(h, 0.42));
  float s = max(dot(d, uSunDir), 0.0);
  col += vec3(1.0, 0.72, 0.45) * (pow(s, 24.0) * 0.5 + pow(s, 200.0) * 1.2);
  col += vec3(60.0, 48.0, 34.0) * smoothstep(0.99996, 0.99999, s);
  col = mix(col, hz * 1.15, smoothstep(0.0, -0.02, d.y));
  col *= 1.0 + 0.10 * (fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - 0.5);
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

export class Sky {
  constructor() {
    this.material = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      uniforms: {
        uSunDir: { value: new THREE.Vector3(0, 1, 0) },
        uZenith: { value: new THREE.Color(0.17, 0.31, 0.60) },
        uHorizon: { value: new THREE.Color(0.50, 0.58, 0.72) },
        uSunGlow: { value: new THREE.Color(1.0, 0.82, 0.62) },
      },
      vertexShader: VERT, fragmentShader: FRAG,
      side: THREE.BackSide, depthWrite: false, depthTest: true,
    });
    this.mesh = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 24), this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = -10;
  }
}
