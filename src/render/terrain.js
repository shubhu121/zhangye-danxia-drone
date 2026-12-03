// Geometry-clipmap terrain renderer.
//   * nested regular grids centred on the camera, each level twice the cell size of the one
//     inside it; vertices morph onto the coarser grid towards the outer edge, so levels meet
//     without cracks and the coarser level is discarded where a finer one covers it
//   * vertex shader samples the baked height fields (bicubic) for an arbitrarily large landscape
//     and adds meso-relief (gullies, strata ledges) near the camera
//   * per-pixel normals, curvature, drainage and sediment masks come from baked maps
//   * sun shadows from a baked "light horizon" map: for the current sun direction it stores, per
//     texel, the height above which a point is lit, and the distance to the occluder (penumbra)
import * as THREE from 'three';
import { PRECISION, FRAG_OUT, SAMPLING, HEIGHT, MESO, FOG } from './glsl.js';
import { makeNoiseTexture, makeStreakTexture } from './noiseTex.js';

const VERT = /* glsl */`
${PRECISION}
${SAMPLING}
#define NOISE_SAMPLE(uv) texBilinear(uNoise, uv, vec2(1024.0))
#ifdef NO_VERT_STREAK
#define STREAK_SAMPLE(uv, inv) vec4(0.5)
#else
#define STREAK_SAMPLE(uv, inv) texBilinearLod(uStreak, uv, vec2(1024.0), gStreakLod)
#define STREAK_VALUE(uv) texBilinearLod(uStreak, uv, vec2(1024.0), 0.0).r
#endif
#define STREAK_LOD(lambda, fp) clamp(floor(log2(8.0 * (fp) / (lambda)) + 0.5), 0.0, 2.0)
#define GULLY_SAMPLE(uv) texBicubicLod(uGully, uv, vec2(uGullyInfo.x), gGullyLod)
#define GULLY_SMOOTH(uv) GULLY_SAMPLE(uv)
#define LEDGE_SAMPLE(u) texLinear1D(uLedge, u, 8192.0)
#define MACRO_NEAR(uv) texBilinear(uMacroNear, uv, vec2(uMacroN.x))
#define MACRO_FAR(uv) texBilinear(uMacroFar, uv, vec2(uMacroN.y))
${HEIGHT}
float gStreakLod = 0.0;   // mip level of the streak noise for the current grid level
float gGullyLod = 0.0;    // mip level of the gully map for the current grid level
${MESO}
uniform vec4 uLevel;     // origin.x, origin.z, cell size, half extent
uniform vec2 uCamXZ;
uniform float uClipN;    // cells per clipmap level side
uniform float uVDisp;    // 1 = displace the mesh by the meso-relief (debug: 0 turns it off)
uniform sampler2D uNormalNear;
uniform sampler2D uNormalFar;
out vec3 vWorld;
out float vBase;
out vec4 vDbg;

void main() {
  vec2 g = position.xz;
  vec2 w = uLevel.xy + g * uLevel.z;
  vec2 dn = abs(w - uCamXZ) / uLevel.w;
  float m = clamp((max(dn.x, dn.y) - 0.55) / 0.35, 0.0, 1.0);
  w -= fract(g * 0.5) * 2.0 * m * uLevel.z;       // odd vertices collapse onto even ones
  float h = terrainHeightCubic(w);
  vBase = h;

  // The grid resolution at this distance from the camera, independent of which clipmap level
  // draws the vertex: neighbouring levels must displace shared vertices identically or a crack
  // opens along the seam.
  float cell = max(abs(w.x - uCamXZ.x), abs(w.y - uCamXZ.y)) / (uClipN * 0.5);
  float t = fieldBlend(w);
  vec2 nxz = vec2(0.0);
  if (t < 1.0) nxz = texBilinear(uNormalNear, (w + uNear.z) * uNear.w, vec2(uNear.x)).xy * 2.0 - 1.0;
  if (t > 0.0) nxz = mix(nxz, texBilinear(uNormalFar, (w + uFar.z) * uFar.w, vec2(uFar.x)).xy * 2.0 - 1.0, t);
  float steep = 1.0 - sqrt(max(1.0 - dot(nxz, nxz), 0.0));
  float sf = smoothstep(0.02, 0.09, steep);
  // Dissection: the baked gully network (20-200 m), rills from the LIC (7.5 m) and the rock
  // surface. Real displacement where the grid can carry it, shaded per pixel further out.
  vec4 mf = macroField(w);
  vec2 dg; float gsh, inc;
  // the mesh cannot hold the 3-8 m rills (they alias into facets): they are shaded, not displaced
  float D = dissect(w, mf, cell * 1.4, t, 1e3, 0.0, 2.0, dg, gsh, inc);
  vec2 gg;
  // Real gully geometry only where the mesh can hold it (the map's rills are 10-20 m wide): beyond
  // that the mesh aliases them into facets and flat patches, and the normals carry them instead.
  gGullyLod = 1.0;
  float gd = gullyDepth(w, 1e3, gg) * (1.0 - smoothstep(2.5, 5.5, cell)) * (1.0 - t);
  vec2 rg;
  h -= (D + gd + rockDetail(w, cell, rg) * smoothstep(0.004, 0.03, steep)) * uVDisp;
  float dl;
  // (the bedding level is taken from the base surface: the ledges must not ride on the gullies)
  float L = ledgeRelief(w, vBase - structP(w), steep, 0.0, max(inc, smoothstep(0.5, 6.0, gd)), dl) * (1.0 - smoothstep(1.5, 4.0, cell));
  h += L * sf * uVDisp;
  float fl = smoothstep(0.5, 0.85, mf.a), chan;
  if (fl > 0.0 && cell < 12.0) h += floorRelief(w, chan) * fl * (1.0 - smoothstep(6.0, 12.0, cell)) * uVDisp;
  vDbg = vec4(nxz, sf, gd + D);

  vWorld = vec3(w.x, h, w.y);
  gl_Position = projectionMatrix * viewMatrix * vec4(vWorld, 1.0);
}
`;

const FRAG = /* glsl */`
${PRECISION}
#define HAS_CATMULL
${FRAG_OUT}
${SAMPLING}
#define NOISE_SAMPLE(uv) texture(uNoise, uv)
#define STREAK_SAMPLE(uv, inv) textureGrad(uStreak, uv, gDx * (inv), gDy * (inv))
#define STREAK_VALUE(uv) texture(uStreak, uv).r
#define STREAK_LOD(lambda, fp) 0.0
#define GULLY_SAMPLE(uv) texture(uGully, uv)
#define GULLY_SMOOTH(uv) texCatmullRom(uGully, uv, vec2(uGullyInfo.x), 0.3)
#define LEDGE_SAMPLE(u) textureLod(uLedge, vec2(u, 0.5), gLedgeLod).rg
#define MACRO_NEAR(uv) texture(uMacroNear, uv)
#define MACRO_FAR(uv) texture(uMacroFar, uv)
${HEIGHT}
float gStreakLod = 0.0;
float gLedgeLod = 0.0;                   // mip level of the bedding profile for this pixel
vec2 gDx = vec2(0.0), gDy = vec2(0.0);   // screen-space derivatives of the world position
${MESO}
${FOG}
uniform float uPixel;       // pixel footprint per metre of distance
uniform vec4 uFiner;      // finer level centre.x, centre.z, half extent (0 = none)
uniform sampler2D uNormalNear;
uniform sampler2D uNormalFar;
uniform sampler2D uAuxNear;
uniform sampler2D uAuxFar;
uniform sampler2D uShadowNear;
uniform sampler2D uShadowFar;
uniform vec3 uSunColor;
uniform vec3 uSkyColor;
uniform vec3 uGroundColor;
uniform vec3 uCamPos;
uniform float uShadowLod;
uniform vec2 uShadowRes;     // resolution of the near / far light-horizon maps
uniform float uDebug;
in vec3 vWorld;
in float vBase;
in vec4 vDbg;

// Self-shadowing of the gullies: the ray towards the sun, rising effTan per metre relative to the
// slope, is blocked where the dissected surface at w + s t stands higher than the ray.
float gullyShadow(vec2 w, float d0, vec2 sxz, float effTan) {
  float sh = 1.0;
  float reach = clamp(d0 * 8.0, 12.0, 130.0);
  for (int i = 0; i < 10; i++) {
    float t = 5.0 * exp2(float(i) * 0.52);
    if (t > reach) break;
    float d2 = texture(uGully, (gullyWarp(w + sxz * t) + uGullyInfo.z) * uGullyInfo.w).r * (DEPTH_PACK * uGullyAmp);
    // blocked when the surface towards the sun stands higher than the ray: it is shallower by
    // more than the ray has climbed
    sh = min(sh, smoothstep(-2.5, 2.0, (d2 - d0) + t * effTan));
  }
  return mix(1.0, sh, 0.8);
}

float terrainShadow(vec3 p) {
  float t = smoothstep(uNear.z - 1500.0, uNear.z - 300.0, max(abs(p.x), abs(p.z)));
  vec2 s = vec2(-1e5, 0.0);
  if (t < 1.0) {
    vec2 uvN = (p.xz + uNear.z) * uNear.w;
    s = texBicubic(uShadowNear, uvN, uShadowRes).rg;
    float H = s.r;
    for (int i = 0; i < 8; i++) {
      float a = float(i) * 0.7853982;
      H = max(H, texture(uShadowNear, uvN + vec2(cos(a), sin(a)) * (26.0 * uNear.w)).r);
    }
    s.r = H;
  }
  if (t > 0.0) s = mix(s, texBicubic(uShadowFar, (p.xz + uFar.z) * uFar.w, uShadowRes.yy).rg, t);
  float w = max(s.g * 0.004, 3.5);
  // Occluders within a few texels are the surface's own relief: there the per-pixel normal gives a
  // clean terminator, while the baked map (23 m texels) would show its texels as blocks.
  // (the bake already ignores occluders closer than 55 m, so no near-occluder suppression is
  // needed here: it used to let light through in stripes on shadowed slopes)
  return smoothstep(-w, w, p.y - s.r + 0.8);
}

void main() {
  vec2 w = vWorld.xz;
  gDx = dFdx(w); gDy = dFdy(w);
  if (uFiner.z > 0.0 && max(abs(w.x - uFiner.x), abs(w.y - uFiner.y)) < uFiner.z) discard;

  float t = smoothstep(uNear.z - 1500.0, uNear.z - 300.0, max(abs(w.x), abs(w.y)));
  vec4 nm = vec4(0.0), ax = vec4(0.0);
  // bicubic: the terrain surface is a B-spline, so its normal must be smooth too (bilinear
  // filtering of the normal map shows texel-sized facets on steep faces)
  if (t < 1.0) { nm = texBicubic(uNormalNear, (w + uNear.z) * uNear.w, vec2(uNear.x)); ax = texture(uAuxNear, (w + uNear.z) * uNear.w); }
  if (t > 0.0) { nm = mix(nm, texBicubic(uNormalFar, (w + uFar.z) * uFar.w, vec2(uFar.x)), t); ax = mix(ax, texture(uAuxFar, (w + uFar.z) * uFar.w), t); }

  vec3 N;
  N.xz = nm.xy * 2.0 - 1.0;
  N.y = sqrt(max(1.0 - dot(N.xz, N.xz), 0.0));
  N = normalize(N);

  // meso-relief normal: the dissection (horizontal gradient) and the ledges (gradient along the strata)
  float sf = smoothstep(0.02, 0.09, 1.0 - N.y);
  vec3 Nb = N;
  float steep = 1.0 - Nb.y;
  float camDist = length(vWorld - uCamPos);
  vec4 mf = macroField(w);
  // the sun relative to the slope: a V-shaped incision is in shadow when the ray cannot climb
  // its wall, which depends on the sun's grazing angle and on how the incision runs across it
  vec2 sxz = normalize(uSunDir.xz + vec2(1e-5));
  float tanEl = uSunDir.y / max(length(uSunDir.xz), 1e-4);
  float effTan = tanEl + dot(Nb.xz, sxz) / max(Nb.y, 0.05);
  vec2 fdir = -mf.rg / max(mf.b, 1e-4);
  float cross = sqrt(max(1.0 - pow(dot(fdir, sxz), 2.0), 0.0));
  vec2 dg; float gsh, inc;
  float D = dissect(w, mf, camDist * uPixel, t, effTan, cross, 0.0, dg, gsh, inc);
  // the baked gully network (near field only)
  vec2 gg;
  float gd = gullyDepth(w, camDist * uPixel, gg) * (1.0 - t);
  if (gd > 0.01) gsh *= mix(1.0, gullyShadow(w, gd, sxz, effTan), smoothstep(0.01, 1.5, gd));
  vec2 rg;
  float R = rockDetail(w, camDist * uPixel, rg) * smoothstep(0.004, 0.03, steep);
  vec3 g = vec3(dg.x + gg.x + rg.x, 0.0, dg.y + gg.y + rg.y);
  inc = max(inc, smoothstep(0.5, 9.0, gd));
  float dl;
  float sStrat = terrainHeightSmooth(w) - structP(w);
  gLedgeLod = clamp(log2(max(fwidth(sStrat) * 8192.0 / 7000.0, 4.0)), 2.0, 5.0);
  ledgeRelief(w, sStrat, steep, 1.0, inc, dl);
  g += vec3(0.0, 1.0, 0.0) * dl * sf;
  // braided channels on the floors
  float chan;
  floorRelief(w, chan);
  float fl = smoothstep(0.5, 0.85, mf.a);
  N = normalize(N - (g - dot(g, N) * N));

  float curv = nm.z - 0.5;          // > 0 ridges, < 0 gullies
  // sediment cover: the designed floors, fading out through the soft mask edge
  float sed = smoothstep(0.0, 0.9, max(ax.r, mf.a * 0.8));

  // neutral sandstone for the geomorphology pass: broad mottling, darker desert varnish on the
  // steep faces, darker fines in the incision floors, soft bedding tones
  vec3 rock = vec3(0.42, 0.29, 0.21) * (1.0 + 0.25 * curv) * (1.0 - 0.2 * inc);
  rock *= 0.86 + 0.28 * NOISE_SAMPLE(w / 2600.0 + vec2(0.61, 0.27)).a;
  rock *= 0.93 + 0.14 * NOISE_SAMPLE(w / 340.0 + vec2(0.17, 0.83)).a;
  rock *= 0.90 + 0.20 * NOISE_SAMPLE(w / 61.0 + vec2(0.47, 0.83)).a;      // metre-scale mottling
  rock = mix(rock, rock * vec3(0.80, 0.77, 0.76), 0.6 * smoothstep(0.22, 0.6, steep));
  // (a coarse mip: fine beds would draw contour lines; broad soft bands read as bedding)
  float prot = textureLod(uLedge, vec2((sStrat - uS.x) * uS.y, 0.5), 3.0).r;
  rock *= 1.0 + (prot - 0.4) * 0.24 * (1.0 - smoothstep(2500.0, 6000.0, camDist));
  // the distant ranges are darker, greyer rock
  rock *= mix(1.0, 0.5, t);

  // valley fill: a dry wash. Pale sand in the braided channels, darker gravel pavement on the
  // bars, a broad wash belt along the valley axis, gravel grain at the metre scale
  float lowf = NOISE_SAMPLE(w / 1800.0 + vec2(0.4, 0.2)).a;
  float midf = NOISE_SAMPLE(w / 420.0 + vec2(0.83, 0.31)).a;
  float grain = NOISE_SAMPLE(w / 47.0 + vec2(0.29, 0.53)).r;
  float grain2 = NOISE_SAMPLE(w / 13.0 + vec2(0.71, 0.13)).r;
  float chan2 = smoothstep(0.50, 0.60, STREAK_VALUE(w / vec2(900.0, 260.0) + vec2(0.37, 0.11)));
  float wash = smoothstep(0.52, 0.85, NOISE_SAMPLE(w / 5200.0 + vec2(0.4, 0.2)).r);
  vec3 gravel = vec3(0.33, 0.295, 0.25) * (0.70 + 0.50 * lowf) * (0.88 + 0.24 * midf) * (0.80 + 0.28 * grain) * (0.90 + 0.20 * grain2);
  vec3 sand = vec3(0.50, 0.45, 0.37) * (0.92 + 0.16 * lowf);
  gravel = mix(gravel, sand, clamp(chan * 0.6 + chan2 * 0.3, 0.0, 1.0));
  gravel = mix(gravel, sand, wash * 0.35);
  vec3 albedo = mix(rock, gravel, sed);
  // scrub only on the alluvial floors and the gentle footslopes, never on the dissected faces
  vec2 scrub = scrubMask(w, camDist, sxz, wash) * smoothstep(0.3, 0.1, steep) * smoothstep(0.25, 0.6, max(sed, mf.a));
  albedo = mix(albedo, vec3(0.07, 0.13, 0.06), scrub.x * 0.92);
  albedo *= 1.0 - 0.5 * scrub.y;

  float ndl = max(dot(N, uSunDir), 0.0);
  // The light-horizon map is baked from the height field without the meso-relief, so the shadow
  // test uses the undisplaced surface; inside gullies the sky is occluded instead.
  float sh = terrainShadow(vec3(w.x, terrainShadowSurface(w, uShadowLod) + 2.0, w.y)) * gsh;
  sh *= smoothstep(-0.08, 0.06, dot(Nb, uSunDir));
  float ao = clamp(0.95 + 0.5 * curv, 0.8, 1.0) * (1.0 - 0.25 * inc);
  vec3 amb = mix(uGroundColor, uSkyColor, N.y * 0.5 + 0.5) * ao;
  vec3 col = albedo * (uSunColor * ndl * sh + amb);
  col = applyFog(col, uCamPos, vWorld);
  if (uDebug > 0.5 && uDebug < 1.5) col = vec3(inc);                                       // 1: incision (0 interfluve, 1 floor)
  else if (uDebug > 1.5 && uDebug < 2.5) col = mf.rgb * vec3(1.0, 1.0, 2.0);                // 2: smoothed slope
  else if (uDebug > 2.5 && uDebug < 3.5) col = vec3(vBase - vWorld.y) * 0.05 + 0.5;        // 3: vertex displacement
  else if (uDebug > 3.5 && uDebug < 4.5) col = vec3(sh, ndl, sf);                          // 4: shadow, n.l, slope factor
  else if (uDebug > 4.5 && uDebug < 5.5) col = vec4(vDbg.x * 0.5 + 0.5, vDbg.y * 0.5 + 0.5, vDbg.z, vDbg.w * 0.1).rgb;   // 5: vertex-stage values
  else if (uDebug > 6.5 && uDebug < 7.5) col = vec3(gsh);                                  // 7: incision self-shadow
  else if (uDebug > 7.5 && uDebug < 8.5) col = vec3(D * 0.08 + gd * 0.06);               // 8: dissection depth
  else if (uDebug > 12.5 && uDebug < 13.5) col = abs(gg).xyy * 2.0;                        // 13: gully gradient
  else if (uDebug > 13.5 && uDebug < 14.5) col = texture(uGully, (w + uGullyInfo.z) * uGullyInfo.w).rgb;   // 14: raw gully map
  else if (uDebug > 8.5 && uDebug < 9.5) col = vec3(fdir * 0.5 + 0.5, mf.b);               // 9: downslope direction
  else if (uDebug > 9.5 && uDebug < 10.5) col = abs(g) * 2.0;                              // 10: normal perturbation
  else if (uDebug > 10.5 && uDebug < 11.5) col = texture(uStreak, w / 896.0).rgb;          // 11: streak noise in world space
  else if (uDebug > 11.5 && uDebug < 12.5) col = vec3(mf.a);                               // 12: floor mask
  // sensor grain (the frames were measurably too clean: a real drone frame has a noise floor)
  col *= 1.0 + 0.10 * (hash12(gl_FragCoord.xy + fract(uCamPos.xz) * 61.0) - 0.5);
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

// Light-horizon bake: H(x,z) = max over the ray towards the sun of (terrain(q) - tan(elev) * t).
const HORIZON_FRAG = /* glsl */`
${PRECISION}
${FRAG_OUT}
${SAMPLING}
${HEIGHT}
uniform vec2 uSunXZ;      // unit horizontal direction towards the sun
uniform float uTanEl;     // tan(sun elevation)
uniform vec2 uHalf;       // world half extent of the target
uniform vec2 uMarch;      // first step (m), growth factor
uniform float uStart;      // distance of the first sample (m)
uniform float uShadowLod; // mip level of the near height field used for the shadow surface
in vec2 vUv;
void main() {
  vec2 w = (vUv * 2.0 - 1.0) * uHalf;
  // three phases: fine steps for the nearby occluders (sharp contact shadows), then growing
  // steps to the horizon
  // the march starts 55 m out: the surface's own relief is shaded by its normals, not by the map
  float H = -1e5, D = 0.0, t = uStart, S = 0.0, Sb = 0.0;
  for (int i = 0; i < HORIZON_STEPS; i++) {
    float v = terrainShadowSurface(w + uSunXZ * t, uShadowLod) - uTanEl * t;
    if (v > H) { H = v; D = t; Sb = S; }
    // fine steps for the nearby occluders, then growing steps out to the horizon
    if (i < 60) { S = uMarch.x * 0.16; t += S; }
    else if (i < 170) { S = t * 0.021; t += S; }
    else { S = t * 0.08; t += S; }
  }
  // refine around the occluder that set the horizon: a coarse step that just misses a crest lets
  // light through in evenly spaced stripes ("barcode" shadows)
  for (int j = -2; j <= 2; j++) {
    float tt = D + float(j) * 0.3 * Sb;
    float v = terrainShadowSurface(w + uSunXZ * tt, uShadowLod) - uTanEl * tt;
    if (v > H) { H = v; D = tt; }
  }
  gl_FragColor = vec4(H, D, 0.0, 1.0);
}
`;

const FS_VERT = /* glsl */`
out vec2 vUv;
void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
`;

// 3x3 binomial blur of a light-horizon map: without it the shadow outline follows the texel grid
// and stair-steps along its edge.
const BLUR_FRAG = /* glsl */`
${PRECISION}
${FRAG_OUT}
uniform sampler2D uTex;
uniform vec2 uTexel;
in vec2 vUv;
void main() {
  vec2 s = texture(uTex, vUv).rg * 4.0;
  s += (texture(uTex, vUv + vec2(uTexel.x, 0.0)).rg + texture(uTex, vUv - vec2(uTexel.x, 0.0)).rg
      + texture(uTex, vUv + vec2(0.0, uTexel.y)).rg + texture(uTex, vUv - vec2(0.0, uTexel.y)).rg) * 2.0;
  s += texture(uTex, vUv + uTexel).rg + texture(uTex, vUv - uTexel).rg
     + texture(uTex, vUv + vec2(uTexel.x, -uTexel.y)).rg + texture(uTex, vUv + vec2(-uTexel.x, uTexel.y)).rg;
  gl_FragColor = vec4(s / 16.0, 0.0, 1.0);
}
`;

function makeGrid(N) {
  const verts = new Float32Array((N + 1) * (N + 1) * 3);
  let p = 0;
  for (let j = 0; j <= N; j++) for (let i = 0; i <= N; i++) { verts[p++] = i; verts[p++] = 0; verts[p++] = j; }
  const idx = new Uint16Array(N * N * 6);
  let q = 0;
  for (let j = 0; j < N; j++) {
    for (let i = 0; i < N; i++) {
      const a = j * (N + 1) + i, b = a + 1, c = a + (N + 1), d = c + 1;
      idx[q++] = a; idx[q++] = c; idx[q++] = b;
      idx[q++] = b; idx[q++] = c; idx[q++] = d;
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(verts, 3));
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  return g;
}

function dataTex(data, w, h, format, type, { linear = true, mips = false, aniso = 1, repeat = false } = {}) {
  const t = new THREE.DataTexture(data, w, h, format, type);
  t.wrapS = t.wrapT = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  t.magFilter = linear ? THREE.LinearFilter : THREE.NearestFilter;
  t.minFilter = mips ? THREE.LinearMipmapLinearFilter : (linear ? THREE.LinearFilter : THREE.NearestFilter);
  t.generateMipmaps = mips;
  t.anisotropy = aniso;
  t.colorSpace = THREE.NoColorSpace;
  t.needsUpdate = true;
  return t;
}

export class Terrain {
  constructor(renderer, data, quality) {
    this.renderer = renderer;
    this.quality = quality;
    const gl = renderer.getContext();
    this.floatLinear = !!gl.getExtension('OES_texture_float_linear');
    this.colorFloat = !!gl.getExtension('EXT_color_buffer_float');
    const aniso = Math.min(quality.aniso ?? 8, renderer.capabilities.getMaxAnisotropy());

    const { near, far, pgrid, column, ledge, gully } = data;
    this.near = near; this.far = far;
    this.nearInfo = new THREE.Vector4(near.N, near.size, near.size / 2, 1 / near.size);
    this.farInfo = new THREE.Vector4(far.N, far.size, far.size / 2, 1 / far.size);
    const pn = Math.round(Math.sqrt(pgrid.length));
    this.noiseRT = makeNoiseTexture(renderer, 1024, quality.aniso ?? 8);
    this.streakRT = makeStreakTexture(renderer, 1024, quality.aniso ?? 8);

    const fl = this.floatLinear;
    // mip chain of the height fields: needed for the smoothed shadow surface
    const mips = fl && this.colorFloat;
    this.shadowLod = mips ? 2 : 0;
    this.tex = {
      heightNear: dataTex(near.h, near.N, near.N, THREE.RedFormat, THREE.FloatType, { linear: fl, mips }),
      heightFar: dataTex(far.h, far.N, far.N, THREE.RedFormat, THREE.FloatType, { linear: fl, mips }),
      normalNear: dataTex(near.normal, near.N, near.N, THREE.RGBAFormat, THREE.UnsignedByteType, { mips: true, aniso }),
      normalFar: dataTex(far.normal, far.N, far.N, THREE.RGBAFormat, THREE.UnsignedByteType, { mips: true, aniso }),
      auxNear: dataTex(near.aux, near.N, near.N, THREE.RGBAFormat, THREE.UnsignedByteType, { mips: true, aniso }),
      auxFar: dataTex(far.aux, far.N, far.N, THREE.RGBAFormat, THREE.UnsignedByteType, { mips: true, aniso }),
      macroNear: dataTex(near.macro, near.macroN, near.macroN, THREE.RGBAFormat, THREE.HalfFloatType, {}),
      macroFar: dataTex(far.macro, far.macroN, far.macroN, THREE.RGBAFormat, THREE.HalfFloatType, {}),
      gully: dataTex(gully.data, gully.N, gully.N, THREE.RGBAFormat, THREE.UnsignedByteType, { mips: true, aniso }),
      pgrid: dataTex(pgrid, pn, pn, THREE.RedFormat, THREE.FloatType, { linear: fl }),
      column: dataTex(column, column.length / 4, 1, THREE.RGBAFormat, THREE.UnsignedByteType, { repeat: true, mips: true }),
      ledge: dataTex(ledge, ledge.length / 4, 1, THREE.RGBAFormat, THREE.UnsignedByteType, { repeat: true, mips: true }),
    };

    // shared uniforms (the same objects are referenced by every level material)
    this.shared = {
      uHeightNear: { value: this.tex.heightNear }, uHeightFar: { value: this.tex.heightFar },
      uNear: { value: this.nearInfo }, uFar: { value: this.farInfo },
      uNormalNear: { value: this.tex.normalNear }, uNormalFar: { value: this.tex.normalFar },
      uAuxNear: { value: this.tex.auxNear }, uAuxFar: { value: this.tex.auxFar },
      uMacroNear: { value: this.tex.macroNear }, uMacroFar: { value: this.tex.macroFar },
      uMacroN: { value: new THREE.Vector2(near.macroN, far.macroN) },
      uGully: { value: this.tex.gully },
      uGullyInfo: { value: new THREE.Vector4(gully.N, gully.size, gully.size / 2, 1 / gully.size) },
      uGullyAmp: { value: quality.gullyAmp ?? 1 },
      uStreak: { value: this.streakRT.texture },
      uStreakWarp: { value: new THREE.Vector3(107, 1 / 2600, 1 / 3100) },
      uNoise: { value: this.noiseRT.texture },
      uLedge: { value: this.tex.ledge }, uColumn: { value: this.tex.column }, uPStruct: { value: this.tex.pgrid },
      uP: { value: new THREE.Vector4(pn, 96000, 48000, 1 / 96000) },
      uS: { value: new THREE.Vector2(-2500, 1 / 7000) },
      uMeso: { value: new THREE.Vector4(quality.rill ?? 0.8, quality.gully ?? 0, 0, quality.ledge ?? 0.0) },
      uMesoFar: { value: new THREE.Vector2(quality.hollow ?? 50, quality.range ?? 120) },
      uBench: { value: quality.bench ?? 2.6 },
      uClipN: { value: quality.clipN },
      uVDisp: { value: quality.vdisp ?? 1 },
      uPixel: { value: 0.0012 },
      uShadowNear: { value: null }, uShadowFar: { value: null }, uShadowLod: { value: 1 },
      uShadowRes: { value: new THREE.Vector2(quality.shadowRes, far.N) },
      uSunDir: { value: new THREE.Vector3(0, 1, 0) },
      uSunColor: { value: new THREE.Color(3.8, 2.35, 1.15) },
      uSkyColor: { value: new THREE.Color(0.21, 0.27, 0.40) },
      uGroundColor: { value: new THREE.Color(0.32, 0.25, 0.19) },
      uFogColor: { value: new THREE.Color(0.55, 0.62, 0.76) },
      uFogSunColor: { value: new THREE.Color(1.0, 0.82, 0.62) },
      uFogParams: { value: new THREE.Vector4(9e-5, 1 / 2200, 0.9, 0) },
      uCamXZ: { value: new THREE.Vector2() },
      uCamPos: { value: new THREE.Vector3() },
      uDebug: { value: quality.debugView ?? 0 },
    };

    const defines = { HEIGHT_LINEAR: fl ? 1 : 0 };
    if (quality.noVertStreak) defines.NO_VERT_STREAK = 1;
    if (quality.noBspline) defines.NO_BSPLINE = 1;
    this.geometry = makeGrid(quality.clipN);
    this.group = new THREE.Group();
    this.levels = [];
    for (let L = 0; L < quality.levels; L++) {
      const material = new THREE.ShaderMaterial({
        glslVersion: THREE.GLSL3, defines,
        uniforms: { ...this.shared, uLevel: { value: new THREE.Vector4() }, uFiner: { value: new THREE.Vector4() } },
        vertexShader: VERT, fragmentShader: FRAG,
      });
      const mesh = new THREE.Mesh(this.geometry, material);
      mesh.frustumCulled = false;
      mesh.renderOrder = L;
      this.group.add(mesh);
      this.levels.push({ mesh, material, cell: quality.baseCell * 2 ** L, ext: (quality.clipN / 2) * quality.baseCell * 2 ** L, cx: 0, cz: 0 });
    }

    // light-horizon targets and bake pass
    const rtType = this.colorFloat ? THREE.FloatType : THREE.HalfFloatType;
    const rtFilter = (this.colorFloat && !fl) ? THREE.NearestFilter : THREE.LinearFilter;
    const mkRT = (w, h) => new THREE.WebGLRenderTarget(w, h, {
      type: rtType, format: THREE.RGFormat, minFilter: rtFilter, magFilter: rtFilter, depthBuffer: false,
      wrapS: THREE.ClampToEdgeWrapping, wrapT: THREE.ClampToEdgeWrapping,
    });
    this.shadowNear = mkRT(quality.shadowRes, quality.shadowRes);
    this.shadowNearB = mkRT(quality.shadowRes, quality.shadowRes);
    this.shadowFar = mkRT(far.N, far.N);
    this.shared.uShadowNear.value = this.shadowNearB.texture;
    this.shared.uShadowFar.value = this.shadowFar.texture;
    const hdef = { ...defines, HORIZON_STEPS: quality.shadowSteps };
    this.horizonMat = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3, defines: hdef,
      uniforms: {
        uHeightNear: this.shared.uHeightNear, uHeightFar: this.shared.uHeightFar,
        uNear: this.shared.uNear, uFar: this.shared.uFar,
        uSunXZ: { value: new THREE.Vector2() }, uTanEl: { value: 0.1 }, uStart: { value: 55 },
        uHalf: { value: new THREE.Vector2() }, uMarch: { value: new THREE.Vector2(2.2 * (near.size / near.N), 1.05) },
        uShadowLod: { value: 0 },
      },
      vertexShader: FS_VERT, fragmentShader: HORIZON_FRAG, depthTest: false, depthWrite: false,
    });
    this.fsScene = new THREE.Scene();
    this.fsCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.blurMat = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      uniforms: { uTex: { value: null }, uTexel: { value: new THREE.Vector2() } },
      vertexShader: FS_VERT, fragmentShader: BLUR_FRAG, depthTest: false, depthWrite: false,
    });
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.horizonMat);
    this.quad.frustumCulled = false;
    this.fsScene.add(this.quad);
  }

  // Recompute the light-horizon maps for a sun direction (unit vector pointing at the sun).
  setSun(dir) {
    this.shared.uSunDir.value.copy(dir);
    const h = Math.hypot(dir.x, dir.z);
    const u = this.horizonMat.uniforms;
    u.uSunXZ.value.set(dir.x / h, dir.z / h);
    u.uTanEl.value = dir.y / h;
    const r = this.renderer, prev = r.getRenderTarget();
    u.uShadowLod.value = this.shadowLod;
    u.uHalf.value.set(this.near.size / 2, this.near.size / 2);
    r.setRenderTarget(this.shadowNear); r.render(this.fsScene, this.fsCam);
    // two binomial passes (about a 20 m Gaussian): the shadow outlines stop stair-stepping along
    // the texel grid, and the light that slipped between the teeth of a serrated ridge is closed up
    // without the hard max a ring dilation needed
    this.quad.material = this.blurMat;
    this.blurMat.uniforms.uTexel.value.set(1 / this.shadowNear.width, 1 / this.shadowNear.height);
    this.blurMat.uniforms.uTex.value = this.shadowNear.texture;
    r.setRenderTarget(this.shadowNearB); r.render(this.fsScene, this.fsCam);
    this.quad.material = this.horizonMat;
    u.uShadowLod.value = 0;
    u.uHalf.value.set(this.far.size / 2, this.far.size / 2);
    r.setRenderTarget(this.shadowFar); r.render(this.fsScene, this.fsCam);
    r.setRenderTarget(prev);
  }

  // viewportHeight: drawing-buffer height in pixels (the pixel footprint drives the detail fades)
  update(camera, viewportHeight = 1080) {
    const s = this.shared;
    s.uCamXZ.value.set(camera.position.x, camera.position.z);
    s.uCamPos.value.copy(camera.position);
    s.uPixel.value = 2 / (camera.projectionMatrix.elements[5] * Math.max(1, viewportHeight));
    let fx = 0, fz = 0, fe = 0;
    for (let L = 0; L < this.levels.length; L++) {
      const lv = this.levels[L], snap = 2 * lv.cell;
      lv.cx = Math.floor(camera.position.x / snap) * snap;
      lv.cz = Math.floor(camera.position.z / snap) * snap;
      lv.material.uniforms.uLevel.value.set(lv.cx - lv.ext, lv.cz - lv.ext, lv.cell, lv.ext);
      lv.material.uniforms.uFiner.value.set(fx, fz, fe * 0.97, 0);
      fx = lv.cx; fz = lv.cz; fe = lv.ext;
    }
  }

  // CPU height query (bilinear on the baked fields), used for collision and camera placement.
  heightAt(x, z) {
    const f = Math.max(Math.abs(x), Math.abs(z)) < this.near.size / 2 ? this.near : this.far;
    const N = f.N, half = f.size / 2;
    let fx = (x + half) * f.N / f.size - 0.5, fz = (z + half) * f.N / f.size - 0.5;
    fx = Math.min(N - 1.001, Math.max(0, fx)); fz = Math.min(N - 1.001, Math.max(0, fz));
    const ix = fx | 0, iz = fz | 0, tx = fx - ix, tz = fz - iz, i = iz * N + ix, h = f.h;
    const a = h[i], b = h[i + 1], c = h[i + N], d = h[i + N + 1];
    return a + (b - a) * tx + (c - a) * tz + (a - b - c + d) * tx * tz;
  }

  // Magnitude of the smoothed-slope gradient at a point (the flute pattern's local scale).
  macroGradAt(x, z) {
    const f = this.near, M = f.macroN, d = f.macro;
    const fx = Math.min(M - 1.001, Math.max(0, ((x + f.size / 2) / f.size) * M - 0.5)), fz = Math.min(M - 1.001, Math.max(0, ((z + f.size / 2) / f.size) * M - 0.5));
    const ix = fx | 0, iz = fz | 0, tx = fx - ix, tz = fz - iz, i = (iz * M + ix) * 4 + 2;
    const a = THREE.DataUtils.fromHalfFloat(d[i]), b = THREE.DataUtils.fromHalfFloat(d[i + 4]), c = THREE.DataUtils.fromHalfFloat(d[i + M * 4]), e = THREE.DataUtils.fromHalfFloat(d[i + M * 4 + 4]);
    return a + (b - a) * tx + (c - a) * tz + (a - b - c + e) * tx * tz;
  }

  dispose() {
    this.geometry.dispose();
    for (const lv of this.levels) lv.material.dispose();
    this.horizonMat.dispose();
    this.shadowNear.dispose(); this.shadowNearB.dispose(); this.shadowFar.dispose(); this.noiseRT.dispose(); this.streakRT.dispose();
    for (const k in this.tex) this.tex[k].dispose();
  }
}
