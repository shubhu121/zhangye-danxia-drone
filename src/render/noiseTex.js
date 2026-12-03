// Tileable detail-noise textures, generated on the GPU at start-up (no external assets).
//   makeNoiseTexture : r: "billow" pattern - sharp creases (gully lines) between rounded
//                      interfluves; g, b: its gradient (per texel * 4, 0.5 = zero), for normal
//                      perturbation without finite differences; a: smooth fbm
//   makeStreakTexture: band-pass noise for the line-integral convolution that draws the rills and
//                      gullies; r: value (0.5 + 0.35 s), g, b: gradient per texel (0.5 + 1.25 d)
import * as THREE from 'three';
import { PRECISION, FRAG_OUT } from './glsl.js';

const VERT = /* glsl */`
out vec2 vUv;
void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
`;

const NOISE_LIB = /* glsl */`
uint pcg(uint v) {
  uint s = v * 747796405u + 2891336453u;
  uint w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u;
  return (w >> 22u) ^ w;
}
vec2 grad2(ivec2 c, ivec2 period) {
  uint h = pcg(uint(c.x % period.x) + pcg(uint(c.y % period.y)));
  float a = float(h) * (6.2831853 / 4294967296.0);
  return vec2(cos(a), sin(a));
}
// periodic gradient noise, roughly [-1, 1]
float pnoise(vec2 p, ivec2 period) {
  vec2 i = floor(p), f = p - i;
  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  ivec2 c = ivec2(i);
  float a = dot(grad2(c, period), f);
  float b = dot(grad2(c + ivec2(1, 0), period), f - vec2(1.0, 0.0));
  float c2 = dot(grad2(c + ivec2(0, 1), period), f - vec2(0.0, 1.0));
  float d = dot(grad2(c + ivec2(1, 1), period), f - vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c2, d, u.x), u.y) * 1.6;
}
`;

const FRAG = /* glsl */`
${PRECISION}
${FRAG_OUT}
in vec2 vUv;
uniform float uSize;
${NOISE_LIB}
float billow(vec2 uv) {
  float s = 0.0;
  s += 0.62 * abs(pnoise(uv * 16.0, ivec2(16)));
  s += 0.26 * abs(pnoise(uv * 32.0 + 7.3, ivec2(32)));
  s += 0.12 * abs(pnoise(uv * 64.0 + 3.1, ivec2(64)));
  return clamp(1.0 - s / 0.62, 0.0, 1.0);
}
float fbm(vec2 uv) {
  float s = 0.0, a = 0.5;
  for (int o = 0; o < 5; o++) { s += a * pnoise(uv * 8.0 * float(1 << o), ivec2(8 * (1 << o))); a *= 0.5; }
  return clamp(0.5 + 0.5 * s * 1.4, 0.0, 1.0);
}
void main() {
  float e = 1.0 / uSize;
  float c = billow(vUv);
  float gx = (billow(vUv + vec2(e, 0.0)) - billow(vUv - vec2(e, 0.0))) * 0.5;
  float gy = (billow(vUv + vec2(e, 0.0)) - billow(vUv - vec2(e, 0.0))) * 0.5;
  gl_FragColor = vec4(c, clamp(gx * 4.0 + 0.5, 0.0, 1.0), clamp(gy * 4.0 + 0.5, 0.0, 1.0), fbm(vUv));
}
`;

const STREAK_FRAG = /* glsl */`
${PRECISION}
${FRAG_OUT}
in vec2 vUv;
uniform float uSize;
${NOISE_LIB}
// Band-pass noise: three octaves of gradient noise with features of 6-11 texels, so that a kernel
// sampling every half wavelength along a direction has a null at the noise's own wavelength.
float band(vec2 uv) {
  return 0.5 * pnoise(uv * 96.0, ivec2(96)) + 0.7 * pnoise(uv * 128.0 + vec2(7.3, 3.1), ivec2(128))
       + 0.5 * pnoise(uv * 160.0 + vec2(1.7, 9.2), ivec2(160));
}
float val(vec2 uv) { return 0.5 + 0.35 * band(uv); }
void main() {
  float e = 1.0 / uSize;
  float c = val(vUv);
  float gx = (val(vUv + vec2(e, 0.0)) - val(vUv - vec2(e, 0.0))) * 0.5;
  float gy = (val(vUv + vec2(0.0, e)) - val(vUv - vec2(0.0, e))) * 0.5;
  gl_FragColor = vec4(c, 0.5 + 1.25 * gx, 0.5 + 1.25 * gy, 1.0);
}
`;

function bake(renderer, size, aniso, frag, type) {
  const rt = new THREE.WebGLRenderTarget(size, size, {
    type, format: THREE.RGBAFormat, depthBuffer: false,
    wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping,
    minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: true,
  });
  rt.texture.anisotropy = Math.min(aniso, renderer.capabilities.getMaxAnisotropy());
  const mat = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3, uniforms: { uSize: { value: size } },
    vertexShader: VERT, fragmentShader: frag, depthTest: false, depthWrite: false,
  });
  const scene = new THREE.Scene();
  const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat);
  quad.frustumCulled = false;
  scene.add(quad);
  const prev = renderer.getRenderTarget();
  renderer.setRenderTarget(rt);
  renderer.render(scene, cam);
  renderer.setRenderTarget(prev);
  mat.dispose();
  quad.geometry.dispose();
  return rt;
}

export function makeNoiseTexture(renderer, size = 1024, aniso = 8) {
  return bake(renderer, size, aniso, FRAG, THREE.UnsignedByteType);
}

export function makeStreakTexture(renderer, size = 1024, aniso = 8) {
  return bake(renderer, size, aniso, STREAK_FRAG, THREE.UnsignedByteType);
}
