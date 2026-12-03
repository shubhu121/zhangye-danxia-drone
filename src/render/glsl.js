// Shared GLSL chunks.

export const PRECISION = /* glsl */`
precision highp float;
precision highp int;
precision highp sampler2D;
`;

// GLSL ES 3.0 output (three.js leaves the declaration to us when glslVersion is GLSL3).
export const FRAG_OUT = /* glsl */`
layout(location = 0) out highp vec4 pc_fragColor;
#define gl_FragColor pc_fragColor
`;

// Filtering helpers. The vertex stage uses texelFetch with manual bilinear filtering: implicit
// and explicit-LOD sampling of some texture formats is not reliable there on every driver.
// The fragment stage uses the hardware filter (mipmaps, anisotropy).
export const SAMPLING = /* glsl */`vec4 bsW(float v) { vec4 n = vec4(1.0, 2.0, 3.0, 4.0) - v; vec4 s = n * n * n; float x = s.x, y = s.y - 4.0 * s.x, z = s.z - 4.0 * s.y + 6.0 * s.x, w = 6.0 - x - y - z; return vec4(x, y, z, w) * (1.0 / 6.0); }
vec4 texBilinear(sampler2D tex, vec2 uv, vec2 size) {
  vec2 st = uv * size - 0.5;
  vec2 fl = floor(st);
  vec2 f = st - fl;
  ivec2 i0 = ivec2(fl), mx = ivec2(size) - 1;
  vec4 a = texelFetch(tex, clamp(i0, ivec2(0), mx), 0);
  vec4 b = texelFetch(tex, clamp(i0 + ivec2(1, 0), ivec2(0), mx), 0);
  vec4 c = texelFetch(tex, clamp(i0 + ivec2(0, 1), ivec2(0), mx), 0);
  vec4 d = texelFetch(tex, clamp(i0 + ivec2(1, 1), ivec2(0), mx), 0);
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

// Bilinear sampling of a chosen mip level (vertex stage: no implicit derivatives there).
vec4 texBilinearLod(sampler2D tex, vec2 uv, vec2 size, float lod) {
  vec2 ms = max(floor(size / exp2(lod)), vec2(1.0));
  vec2 st = uv * ms - 0.5;
  vec2 fl = floor(st);
  vec2 f = st - fl;
  ivec2 i0 = ivec2(fl), mx = ivec2(ms) - 1;
  int L = int(lod);
  vec4 a = texelFetch(tex, clamp(i0, ivec2(0), mx), L);
  vec4 b = texelFetch(tex, clamp(i0 + ivec2(1, 0), ivec2(0), mx), L);
  vec4 c = texelFetch(tex, clamp(i0 + ivec2(0, 1), ivec2(0), mx), L);
  vec4 d = texelFetch(tex, clamp(i0 + ivec2(1, 1), ivec2(0), mx), L);
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

// Bicubic B-spline through 16 texelFetch at a chosen mip level (vertex stage): C2-continuous
// displacement, so the mesh has no texel-scale facets.
vec4 texBicubicLod(sampler2D tex, vec2 uv, vec2 size, float lod) {
  vec2 ms = max(floor(size / exp2(lod)), vec2(1.0));
  vec2 st = uv * ms - 0.5;
  vec2 f = fract(st);
  ivec2 i0 = ivec2(floor(st)), mx = ivec2(ms) - 1;
  int L = int(lod);
  vec4 wx = bsW(f.x), wy = bsW(f.y);
  vec4 s = vec4(0.0);
  for (int j = 0; j < 4; j++) {
    vec4 r = vec4(0.0);
    for (int i = 0; i < 4; i++) r += wx[i] * texelFetch(tex, clamp(i0 + ivec2(i - 1, j - 1), ivec2(0), mx), L);
    s += wy[j] * r;
  }
  return s;
}

// Bicubic B-spline from four hardware-filtered taps (fragment stage): smooth per-pixel normals.
vec4 texBicubic(sampler2D tex, vec2 uv, vec2 size) {
  vec2 st = uv * size - 0.5;
  vec2 f = fract(st);
  vec2 i0 = floor(st);
  vec4 wx = bsW(f.x), wy = bsW(f.y);
  vec4 c = i0.xxyy + vec2(-0.5, 1.5).xyxy;
  vec4 s = vec4(wx.xz + wx.yw, wy.xz + wy.yw);
  vec4 o = (c + vec4(wx.yw, wy.yw) / s) / size.xxyy;
  vec4 a = texture(tex, o.xz), b = texture(tex, o.yz), c2 = texture(tex, o.xw), d = texture(tex, o.yw);
  float sx = s.x / (s.x + s.y), sy = s.z / (s.z + s.w);
  return mix(mix(d, c2, sx), mix(b, a, sx), sy);
}

#ifdef HAS_CATMULL
// Catmull-Rom through nine hardware-filtered taps (fragment stage; the bias form of texture() does
// not exist in the vertex stage, so the function is only compiled there). It interpolates, so unlike
// the B-spline it keeps texel-scale relief in the normals, and it is C1, so the texel grid of a
// detail map never shows as facets.
vec4 texCatmullRom(sampler2D tex, vec2 uv, vec2 size, float bias) {
  vec2 sp = uv * size;
  vec2 tp1 = floor(sp - 0.5) + 0.5;
  vec2 f = sp - tp1;
  vec2 w0 = f * (-0.5 + f * (1.0 - 0.5 * f));
  vec2 w1 = 1.0 + f * f * (-2.5 + 1.5 * f);
  vec2 w2 = f * (0.5 + f * (2.0 - 1.5 * f));
  vec2 w3 = f * f * (-0.5 + 0.5 * f);
  vec2 w12 = w1 + w2;
  vec2 o12 = w2 / w12;
  vec2 t0 = (tp1 - 1.0) / size, t3 = (tp1 + 2.0) / size, t12 = (tp1 + o12) / size;
  vec4 r = vec4(0.0);
  r += texture(tex, vec2(t0.x, t0.y), bias) * w0.x * w0.y;
  r += texture(tex, vec2(t12.x, t0.y), bias) * w12.x * w0.y;
  r += texture(tex, vec2(t3.x, t0.y), bias) * w3.x * w0.y;
  r += texture(tex, vec2(t0.x, t12.y), bias) * w0.x * w12.y;
  r += texture(tex, vec2(t12.x, t12.y), bias) * w12.x * w12.y;
  r += texture(tex, vec2(t3.x, t12.y), bias) * w3.x * w12.y;
  r += texture(tex, vec2(t0.x, t3.y), bias) * w0.x * w3.y;
  r += texture(tex, vec2(t12.x, t3.y), bias) * w12.x * w3.y;
  r += texture(tex, vec2(t3.x, t3.y), bias) * w3.x * w3.y;
  return r;
}
#endif

// 1D texture (one row): linear interpolation along x, returns the first two channels.
vec2 texLinear1D(sampler2D tex, float u, float size) {
  float st = u * size - 0.5;
  float fl = floor(st);
  int i0 = int(fl), mx = int(size) - 1;
  vec2 a = texelFetch(tex, ivec2(clamp(i0, 0, mx), 0), 0).rg;
  vec2 b = texelFetch(tex, ivec2(clamp(i0 + 1, 0, mx), 0), 0).rg;
  return mix(a, b, st - fl);
}
`;

// Height-field access. uNear/uFar = (N, size, half-extent, 1/size) for the two baked fields.
export const HEIGHT = /* glsl */`
uniform sampler2D uHeightNear;
uniform sampler2D uHeightFar;
uniform vec4 uNear;
uniform vec4 uFar;

vec4 bsWeights(float v) {
  vec4 n = vec4(1.0, 2.0, 3.0, 4.0) - v;
  vec4 s = n * n * n;
  float x = s.x, y = s.y - 4.0 * s.x, z = s.z - 4.0 * s.y + 6.0 * s.x, w = 6.0 - x - y - z;
  return vec4(x, y, z, w) * (1.0 / 6.0);
}

// The terrain surface is a cubic B-spline through the height texels: C2-continuous, so ridge
// silhouettes and shadow edges have no texel-scale kinks. Both the mesh (vertex stage, 16
// texelFetch) and the shadow bake (fragment stage, four bilinear taps) evaluate the same
// surface, otherwise concave ground would shadow itself.
float fieldBSplineTexel(sampler2D tex, vec4 info, vec2 w) {
  vec2 st = (w + info.z) * info.w * info.x - 0.5;
  vec2 f = fract(st);
  ivec2 i0 = ivec2(floor(st));
  ivec2 mx = ivec2(int(info.x) - 1);
  vec4 wx = bsWeights(f.x), wy = bsWeights(f.y);
  float s = 0.0;
  for (int j = 0; j < 4; j++) {
    float r = 0.0;
    for (int i = 0; i < 4; i++) r += wx[i] * texelFetch(tex, clamp(i0 + ivec2(i - 1, j - 1), ivec2(0), mx), 0).r;
    s += wy[j] * r;
  }
  return s;
}

float fieldBSpline(sampler2D tex, vec4 info, vec2 w) {
#ifdef HEIGHT_LINEAR
  vec2 st = (w + info.z) * info.w * info.x - 0.5;
  vec2 f = fract(st);
  ivec2 i0 = ivec2(floor(st));
  vec4 wx = bsWeights(f.x), wy = bsWeights(f.y);
  vec4 c = vec2(i0).xxyy + vec2(-0.5, 1.5).xyxy;
  vec4 s = vec4(wx.xz + wx.yw, wy.xz + wy.yw);
  vec4 o = (c + vec4(wx.yw, wy.yw) / s) * info.w;
  float a = textureLod(tex, o.xz, 0.0).r, b = textureLod(tex, o.yz, 0.0).r;
  float c2 = textureLod(tex, o.xw, 0.0).r, d = textureLod(tex, o.yw, 0.0).r;
  float sx = s.x / (s.x + s.y), sy = s.z / (s.z + s.w);
  return mix(mix(d, c2, sx), mix(b, a, sx), sy);
#else
  return fieldBSplineTexel(tex, info, w);
#endif
}

float fieldBilinear(sampler2D tex, vec4 info, vec2 w) {
  return texBilinear(tex, (w + info.z) * info.w, vec2(info.x)).r;
}

// Smooth surface at a chosen mip level of the height texture (fragment stage). Cast shadows are
// computed on this smoothed copy so that 10 m channels do not throw hard shadows; their shading
// comes from normals and occlusion instead.
float fieldSmoothLod(sampler2D tex, vec4 info, vec2 w, float lod) {
#ifdef HEIGHT_LINEAR
  float ms = info.x / exp2(lod);
  vec2 st = (w + info.z) * info.w * ms - 0.5;
  vec2 f = fract(st);
  vec2 i0 = vec2(floor(st));
  vec4 wx = bsWeights(f.x), wy = bsWeights(f.y);
  vec4 c = i0.xxyy + vec2(-0.5, 1.5).xyxy;
  vec4 s = vec4(wx.xz + wx.yw, wy.xz + wy.yw);
  vec4 o = (c + vec4(wx.yw, wy.yw) / s) / ms;
  float a = textureLod(tex, o.xz, lod).r, b = textureLod(tex, o.yz, lod).r;
  float c2 = textureLod(tex, o.xw, lod).r, d = textureLod(tex, o.yw, lod).r;
  float sx = s.x / (s.x + s.y), sy = s.z / (s.z + s.w);
  return mix(mix(d, c2, sx), mix(b, a, sx), sy);
#else
  return fieldBSplineTexel(tex, info, w);
#endif
}

float fieldLinearLod(sampler2D tex, vec4 info, vec2 w, float lod) {
#ifdef HEIGHT_LINEAR
  return textureLod(tex, (w + info.z) * info.w, lod).r;
#else
  return fieldBilinear(tex, info, w);
#endif
}

// Single hardware-filtered tap (fragment stage only).
float fieldLinearHW(sampler2D tex, vec4 info, vec2 w) {
#ifdef HEIGHT_LINEAR
  return textureLod(tex, (w + info.z) * info.w, 0.0).r;
#else
  return texBilinear(tex, (w + info.z) * info.w, vec2(info.x)).r;
#endif
}

float fieldBlend(vec2 w) {
  float d = max(abs(w.x), abs(w.y));
  return smoothstep(uNear.z - 1500.0, uNear.z - 300.0, d);
}

float terrainHeightCubic(vec2 w) {
  float t = fieldBlend(w);
  float h = 0.0;
  if (t < 1.0) h = (1.0 - t) * fieldBSplineTexel(uHeightNear, uNear, w);
  if (t > 0.0) h += t * fieldBSplineTexel(uHeightFar, uFar, w);
  return h;
}

float terrainHeightSmooth(vec2 w) {
  float t = fieldBlend(w);
  float h = 0.0;
  if (t < 1.0) h = (1.0 - t) * fieldBSpline(uHeightNear, uNear, w);
  if (t > 0.0) h += t * fieldBSpline(uHeightFar, uFar, w);
  return h;
}

float terrainHeightLinear(vec2 w) {
  float t = fieldBlend(w);
  float h = 0.0;
  if (t < 1.0) h = (1.0 - t) * fieldLinearHW(uHeightNear, uNear, w);
  if (t > 0.0) h += t * fieldLinearHW(uHeightFar, uFar, w);
  return h;
}

// smoothed copy of the terrain used for cast shadows (near field at mip level lod, far field as is)
float terrainShadowSurface(vec2 w, float lod) {
  float t = fieldBlend(w);
  float h = 0.0;
  if (t < 1.0) h = (1.0 - t) * fieldSmoothLod(uHeightNear, uNear, w, lod);
  if (t > 0.0) h += t * fieldSmoothLod(uHeightFar, uFar, w, 0.0);
  return h;
}

float terrainShadowHeight(vec2 w, float lod) {
  float t = fieldBlend(w);
  float h = 0.0;
  if (t < 1.0) h = (1.0 - t) * fieldLinearLod(uHeightNear, uNear, w, lod);
  if (t > 0.0) h += t * fieldLinearLod(uHeightFar, uFar, w, 0.0);
  return h;
}
`;

// Meso-relief: the dissection of the slopes into rills, gullies and hollows, plus strata ledges.
// The baked height field is too coarse to hold them, so they are evaluated procedurally: streaks
// aligned with the downslope direction of the smoothed terrain, by line-integral convolution (LIC)
// of a band-pass noise along that direction, at three scales (7 m, 28 m, 112 m). The same code
// runs per vertex (real displacement where the grid can carry it) and per pixel (normal
// perturbation at every distance), so geometry and shading always agree.
// The including shader must define NOISE_SAMPLE(uv), STREAK_SAMPLE(uv, inv), STREAK_VALUE(uv), STREAK_LOD(lambda, fp),
// GULLY_SAMPLE(uv), LEDGE_SAMPLE(u), MACRO_NEAR(uv), MACRO_FAR(uv).
export const MESO = /* glsl */`
uniform sampler2D uMacroNear;     // smoothed terrain: rg = d(phi)/dx,dz, b = |slope|, a = floor mask
uniform sampler2D uMacroFar;
uniform sampler2D uGully;         // baked drainage network: r = depth, gb = d(depth)/dx,dz, a = reserved
uniform vec4 uGullyInfo;          // N, size, half, 1/size
uniform float uGullyAmp;
uniform sampler2D uStreak;        // band-pass noise: r = value, gb = gradient (per texel)
uniform sampler2D uNoise;         // billow height + gradient, a = smooth fbm
uniform sampler2D uLedge;         // 1D: r = bed protrusion, g = d(protrusion)/ds
uniform sampler2D uColumn;        // 1D: rgb = bed colour, a = relative hardness
uniform sampler2D uPStruct;       // structure grid P(x,z): elevation of the reference bed
uniform vec4 uP;                  // N, size, half, 1/size of the structure grid
uniform vec2 uS;                  // S_MIN, 1/S_RANGE of the stratigraphic column
uniform vec4 uMeso;               // rill amplitude, gully amplitude (unused), ledge amplitude, unused
uniform vec2 uMesoFar;            // hollow amplitude, range amplitude (far field only)
uniform float uBench;             // height of the benches formed by thick resistant beds (m)
uniform vec2 uMacroN;             // resolution of the near / far macro maps
uniform vec3 uStreakWarp;         // warp amplitude (m), 1/wavelength (x, z)

// The streak noise tile spans 128 wavelengths; its value is v = 0.5 + 0.35 s and its gradient is
// stored as 0.5 + 1.25 dv/dtexel. KS rescales the LIC average so that |s| ~ 1 covers the incisions.
const float STREAK_TILE = 128.0;
const float STREAK_KS = 14.0;
const float STREAK_GS = 1.25;

const float DEPTH_PACK = 24.0;   // the gully map stores depth / 24 m ...
const float GRAD_PACK = 2.0;     // ... and gradient / 2 + 0.5

float structP(vec2 w) { return fieldBilinear(uPStruct, uP, w); }

// The channels of the baked network follow the grid's flow directions; a slow three-wave warp
// gives them the sinuosity of real channels (and hides the right-angle junctions).
vec2 gullyWarp(vec2 w) {
  vec2 d = vec2(0.80, 0.60) * sin(dot(w, vec2(0.80, 0.60)) * 0.021 + 1.3)
         + vec2(-0.55, 0.83) * sin(dot(w, vec2(-0.55, 0.83)) * 0.033 + 4.1) * 0.7
         + vec2(0.28, -0.96) * sin(dot(w, vec2(0.28, -0.96)) * 0.049 + 2.2) * 0.5;
  return w + d * 7.0;
}

// Gullies of the baked drainage network: depth (m, positive downwards) and the horizontal
// gradient of the displaced surface.
float gullyDepth(vec2 w, float footprint, out vec2 grad) {
  vec4 g = GULLY_SMOOTH((gullyWarp(w) + uGullyInfo.z) * uGullyInfo.w);
  grad = (1.0 - g.gb * 2.0) * (GRAD_PACK * uGullyAmp);
  return g.r * (DEPTH_PACK * uGullyAmp);
}

vec4 macroField(vec2 w) {
  float t = fieldBlend(w);
  vec4 mf = vec4(0.0);
  if (t < 1.0) mf = MACRO_NEAR((w + uNear.z) * uNear.w);
  if (t > 0.0) mf = mix(mf, MACRO_FAR((w + uFar.z) * uFar.w), t);
  return mf;
}

// One scale of the dissection: the LIC of the streak noise along dir (unit, downslope), sampled
// every half wavelength (the kernel then has a null at the noise's own wavelength along the
// flow, so only the cross-flow structure survives: streaks). Returns s (its zero crossings are
// the incision lines) and its gradient.
void streakOctave(vec2 w, vec2 dir, float lambda, int taps, out float s, out vec2 gs) {
  float inv = 1.0 / (STREAK_TILE * lambda);
  float h = 0.5 * lambda;
  vec3 acc = vec3(0.0);
  float ws = 0.0;
  for (int i = -taps; i <= taps; i++) {
    float wi = cos(1.5707963 * float(i) / float(taps + 1));
    wi *= wi;
    acc += STREAK_SAMPLE((w + dir * (h * float(i))) * inv, inv).rgb * wi;
    ws += wi;
  }
  acc /= ws;
  s = (acc.x - 0.5) * STREAK_KS;
  gs = (acc.yz - 0.5) * (8.0 * STREAK_KS / (STREAK_GS * lambda));
}

// Dissection of the slopes. Returns the depth of the incision (m, positive downwards) and the
// horizontal gradient of the displaced surface. footprint = size of the sampling element (grid
// cell or pixel) in metres: it fades out the scales that can no longer be resolved. effTan /
// cross describe the sun relative to the slope (for self-shadowing of the incisions; pass a large
// effTan to disable). gsh = light reaching the incision floors, inc = 0..1 how deep inside an
// incision the point is.
// firstOctave: the lowest octave to evaluate (the mesh stage skips the rills, which it cannot hold)
float dissect(vec2 w, vec4 mf, float footprint, float far, float effTan, float cross, float firstOctave, out vec2 grad, out float gsh, out float inc) {
  grad = vec2(0.0); gsh = 1.0; inc = 0.0;
  float sl = mf.b;
  float amt = smoothstep(0.2, 0.36, sl) * (1.0 - smoothstep(0.05, 0.5, mf.a)) * (1.0 - 0.55 * smoothstep(0.6, 1.0, sl));
  if (amt <= 0.0) return 0.0;
  vec2 dir = -mf.rg / max(sl, 1e-4);
  // some slopes are smooth, some heavily dissected
  float vr = 0.55 + 0.45 * smoothstep(0.3, 0.7, NOISE_SAMPLE(w / 9000.0).a);
  // rills come and go in patches, so they never line up into a comb
  vr *= 0.35 + 0.65 * smoothstep(0.3, 0.7, NOISE_SAMPLE(w / 190.0 + vec2(0.57, 0.29)).a);
  // low-frequency warp of the noise coordinates hides the tile repetition
  vec2 q = w + uStreakWarp.x * (vec2(NOISE_SAMPLE(w * uStreakWarp.yz + vec2(0.31, 0.67)).a,
                                      NOISE_SAMPLE(w * uStreakWarp.yz + vec2(0.73, 0.19)).a) - 0.5);
  float D = 0.0;
  for (int k = 0; k < 5; k++) {
    if (float(k) < firstOctave) continue;
    float lambda = k == 0 ? 3.2 : (k == 1 ? 7.5 : (k == 2 ? 30.0 : (k == 3 ? 120.0 : 480.0)));
    // rills everywhere; hollows and spurs only where the baked network does not reach (the far field)
    float amp = k == 0 ? uMeso.x * 0.3 : (k == 1 ? uMeso.x : (k == 2 ? uMeso.y * far : (k == 3 ? uMesoFar.x : uMesoFar.y) * far));
    float fade = 1.0 - smoothstep(lambda / 7.0, lambda / 3.5, footprint);
    if (fade <= 0.0 || amp <= 0.0) continue;
    gStreakLod = STREAK_LOD(lambda, footprint);
    float s; vec2 gs;
    streakOctave(q, dir, lambda, k == 0 ? 6 : (k < 3 ? 8 : 3), s, gs);
    // profile across an incision: sharp V at the bottom, walls that flatten into a rounded
    // interfluve (c = 1 - |s| is the V, squared)
    float c = max(1.0 - abs(s), 0.0);
    float a = amp * amt * vr * fade;
    D += a * c * c * c;
    grad -= a * (s / sqrt(s * s + 0.03)) * (3.0 * c * c) * gs;
    // a V-shaped incision is in shadow when the sun ray cannot climb its wall: the whole V,
    // floor and sun-side wall alike, goes dark when the grazing angle of the sun is below the
    // wall slope (which scales with the local depth of the incision)
    float wall = 4.0 * a / lambda * cross;
    gsh *= mix(1.0, smoothstep(wall - 0.3, wall + 0.3, effTan), 0.75 * smoothstep(0.0, 0.3, c) * fade);
    inc = max(inc, c * fade * smoothstep(0.0, 0.08, amp));      // (a hard step here drew a visible edge where the rills fade out)
  }
  return D;
}

// Rock surface: the creases and rounded bumps of the billow noise, 5 m and 1.2 m apart, as a few
// tens of centimetres of relief. Returns the displacement (m) and its horizontal gradient.
float rockDetail(vec2 w, float footprint, out vec2 grad) {
  grad = vec2(0.0);
  float f1 = 1.0 - smoothstep(0.25, 1.0, footprint);
  if (f1 <= 0.0) return 0.0;
  // (the lookup is warped so the tile never shows as a quilted pattern from the air)
  vec2 q = w + 23.0 * (vec2(NOISE_SAMPLE(w / 410.0 + vec2(0.23, 0.71)).a, NOISE_SAMPLE(w / 470.0 + vec2(0.83, 0.37)).a) - 0.5);
  vec4 n = NOISE_SAMPLE(q / 173.0);
  vec4 b = NOISE_SAMPLE(w / 520.0 + vec2(0.61, 0.37));
  float d = 0.5 * (n.r - 0.5) + 1.1 * (b.r - 0.5);
  grad = ((n.gb - 0.5) * (0.5 * 1024.0 / 4.0 / 173.0) + (b.gb - 0.5) * (1.1 * 1024.0 / 4.0 / 520.0)) * f1;
  float f2 = 1.0 - smoothstep(0.12, 0.5, footprint);
  if (f2 > 0.0) {
    vec4 m = NOISE_SAMPLE(w / 23.0 + vec2(0.37, 0.11));
    d += 0.16 * (m.r - 0.5) * f2;
    grad += (m.gb - 0.5) * (0.16 * 1024.0 / 4.0 / 23.0) * f2;
  }
  return d * f1;
}

// Differential erosion along the beds: resistant beds stand proud as ledges and small cliffs,
// weak beds recede. The ledge strength varies along strike (weathering, jointing) and grows
// with the steepness of the face, so bands coincide with real breaks of slope.
// kSteep scales the ledges on cliffs: 1 keeps them as bands in the normal, 0 removes the steps
// that the mesh and the shadow bake cannot hold. cut (0..1) is how deep inside a rill or gully the
// point is: the incisions break the ledges into blocks.
float ledgeRelief(vec2 w, float s, float steep, float kSteep, float cut, out float dLds) {
  // the bedding planes wander a little, so the ledges are never clean contour lines
  s += 5.0 * (NOISE_SAMPLE(w / 57.0 + vec2(0.33, 0.87)).a - 0.5) + 12.0 * (NOISE_SAMPLE(w / 130.0 + vec2(0.71, 0.13)).a - 0.5)
     + 40.0 * (NOISE_SAMPLE(w / 620.0 + vec2(0.21, 0.57)).a - 0.5);
  vec2 l = LEDGE_SAMPLE((s - uS.x) * uS.y);
  // ledges come and go along strike: weathered out in places, bold in others
  float k = smoothstep(0.4, 0.7, NOISE_SAMPLE(w / 140.0 + vec2(0.11, 0.53)).a) * smoothstep(0.02, 0.10, steep)
          * mix(1.0, kSteep, smoothstep(0.45, 0.7, steep)) * (1.0 - 0.5 * cut);
  // benches: the beds whose protrusion is high (thick, resistant) stand a couple of metres proud;
  // the thin beds leave only small ledges
  float t = clamp((l.x - 0.55) / 0.4, 0.0, 1.0);
  float bench = t * t * (3.0 - 2.0 * t);
  float e = (l.y - 0.5) * 2.0;
  float d = sign(e) * (abs(e) * 0.5) * (abs(e) * 0.5);       // d(protrusion)/ds
  dLds = d * k * (uMeso.w + uBench * 6.0 * t * (1.0 - t) / 0.4);
  return k * ((l.x - 0.5) * uMeso.w + bench * uBench);
}

// Valley floors: a braided network of shallow dry channels (the creases of the billow noise),
// a couple of metres deep. Returns the displacement; chan is the channel mask for colouring.
float floorRelief(vec2 w, out float chan) {
  // braided washes: the streak noise stretched along the valley axis gives elongated bands with
  // firm edges (the billow creases read as a caustic web)
  float b = STREAK_VALUE(w / vec2(2600.0, 640.0));
  chan = smoothstep(0.50, 0.60, b);
  return -2.0 * chan;
}

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

// Sparse desert scrub: dark dots on the floors and gentle footslopes, in three sizes so the
// speckle survives out to a few kilometres, each with a short shadow. wet (0..1) is the wash mask:
// the bushes crowd along the drainage. Returns (bush, shadow). A scale cue.
vec2 scrubMask(vec2 w, float dist, vec2 sunXZ, float wet) {
  vec2 r = vec2(0.0);
  // scrub grows in patches, so the dots never line up
  float dens = smoothstep(0.38, 0.62, NOISE_SAMPLE(w / 230.0 + vec2(0.43, 0.19)).a) * (0.45 + 0.9 * wet);
  if (dist < 620.0) {
    vec2 c = floor(w / 6.0), f = fract(w / 6.0);
    if (hash12(c) < 0.02 + 0.10 * dens) {
      vec2 o = vec2(hash12(c + 7.3), hash12(c + 19.1)) * 0.9 + 0.05;
      float rad = 0.10 + 0.14 * hash12(c + 3.7), fade = 1.0 - smoothstep(220.0, 620.0, dist);
      r.x = (1.0 - smoothstep(rad * 0.6, rad, length(f - o))) * fade;
      r.y = (1.0 - smoothstep(rad * 0.5, rad * 1.4, length(f - o + sunXZ * rad * 1.5))) * fade;
    }
  }
  if (dist > 300.0 && dist < 3200.0) {
    vec2 c = floor(w / 19.0), f = fract(w / 19.0);
    if (hash12(c + 91.7) < 0.015 + 0.13 * dens) {
      vec2 o = vec2(hash12(c + 27.3), hash12(c + 39.1)) * 0.9 + 0.05;
      float rad = 0.04 + 0.07 * hash12(c + 13.7), fade = 1.0 - smoothstep(1400.0, 3200.0, dist);
      r.x = max(r.x, (1.0 - smoothstep(rad * 0.6, rad, length(f - o))) * fade);
      r.y = max(r.y, (1.0 - smoothstep(rad * 0.5, rad * 1.4, length(f - o + sunXZ * rad * 1.5))) * fade);
    }
  }
  if (dist > 900.0 && dist < 9000.0) {
    // from the air the scrub is a mottled olive patchwork, thickest along the washes
    float p1 = NOISE_SAMPLE(w / 130.0 + vec2(0.37, 0.61)).a;
    float p2 = NOISE_SAMPLE(w / 23.0 + vec2(0.11, 0.83)).r;
    float veg = smoothstep(0.52, 0.66, p1) * smoothstep(0.35, 0.62, p2) * (0.45 + 0.8 * wet);
    r.x = max(r.x, veg * 0.8 * (1.0 - smoothstep(4500.0, 9000.0, dist)));
  }
  return r;
}
`;

// Aerial perspective (simple analytic height fog; replaced by the scattering model later).
export const FOG = /* glsl */`
uniform vec3 uFogColor;
uniform vec3 uFogSunColor;
uniform vec3 uSunDir;
uniform vec4 uFogParams;   // density at y=0, 1/scaleHeight, maxOpacity, unused

vec3 applyFog(vec3 col, vec3 cam, vec3 p) {
  vec3 v = p - cam;
  float d = length(v);
  vec3 dir = v / max(d, 1e-3);
  float b = uFogParams.y;
  float dy = dir.y * b;
  float od = uFogParams.x * exp(-cam.y * b) * (abs(dy) > 1e-6 ? (1.0 - exp(-d * dy)) / dy : d);
  float f = (1.0 - exp(-od)) * uFogParams.z;
  float sunAmt = pow(max(dot(dir, uSunDir), 0.0), 10.0);
  vec3 fc = mix(uFogColor, uFogSunColor, sunAmt);
  return mix(col, fc, f);
}
`;
