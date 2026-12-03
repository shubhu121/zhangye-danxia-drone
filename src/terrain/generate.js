// Terrain generation pipeline. Pure JS (main thread / Web Worker / Node).
//   far field  : 96 km at coarse resolution (distant ranges, mostly haze)
//   near field : 24 km, two stages: a coarse run that organises the drainage network, then a
//                fine run that carves the gullies, ledges and cliffs. The near-field boundary is
//                taken from the far field so the two meet seamlessly.
import { createLayout, NEAR, FAR } from './layout.js';
import { createStructure, S_MIN, S_RANGE, COL_N } from './structure.js';
import { createEroder } from './erode.js';

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

function upsample(src, N1, dst, N2) {
  const r = N1 / N2;
  const k = Math.round(1 / r);
  const w = [];
  for (let m = 0; m < k; m++) {
    let tt = (m + 0.5) * r - 0.5; // sample offset inside the coarse cell
    tt -= Math.floor(tt);
    w.push([
      ((-tt + 2) * tt - 1) * tt / 2, (3 * tt * tt - 5 * tt + 2) / 2,
      (-3 * tt * tt + 4 * tt + 1) * tt / 2, (tt * tt - 1) * tt / 2,
    ]);
  }
  for (let j = 0; j < N2; j++) {
    const fy = (j + 0.5) * r - 0.5;
    const y0 = Math.floor(fy);
    const wy = w[((j % k) + k) % k];
    const ya = Math.min(N1 - 1, Math.max(0, y0 - 1)), yb = Math.min(N1 - 1, Math.max(0, y0));
    const yc = Math.min(N1 - 1, Math.max(0, y0 + 1)), yd = Math.min(N1 - 1, Math.max(0, y0 + 2));
    for (let i = 0; i < N2; i++) {
      const fx = (i + 0.5) * r - 0.5;
      const x0 = Math.floor(fx);
      const wx = w[((i % k) + k) % k];
      const xa = Math.min(N1 - 1, Math.max(0, x0 - 1)), xb = Math.min(N1 - 1, Math.max(0, x0));
      const xc = Math.min(N1 - 1, Math.max(0, x0 + 1)), xd = Math.min(N1 - 1, Math.max(0, x0 + 2));
      const r0 = wy[0] * (wx[0] * src[ya * N1 + xa] + wx[1] * src[ya * N1 + xb] + wx[2] * src[ya * N1 + xc] + wx[3] * src[ya * N1 + xd]);
      const r1 = wy[1] * (wx[0] * src[yb * N1 + xa] + wx[1] * src[yb * N1 + xb] + wx[2] * src[yb * N1 + xc] + wx[3] * src[yb * N1 + xd]);
      const r2 = wy[2] * (wx[0] * src[yc * N1 + xa] + wx[1] * src[yc * N1 + xb] + wx[2] * src[yc * N1 + xc] + wx[3] * src[yc * N1 + xd]);
      const r3 = wy[3] * (wx[0] * src[yd * N1 + xa] + wx[1] * src[yd * N1 + xb] + wx[2] * src[yd * N1 + xc] + wx[3] * src[yd * N1 + xd]);
      dst[j * N2 + i] = r0 + r1 + r2 + r3;
    }
  }
}

function sampleField(f, x, z) {
  const N = f.N, half = f.size / 2;
  let fx = (x + half) / f.dx - 0.5, fz = (z + half) / f.dx - 0.5;
  fx = Math.min(N - 1.001, Math.max(0, fx)); fz = Math.min(N - 1.001, Math.max(0, fz));
  const ix = fx | 0, iz = fz | 0, tx = fx - ix, tz = fz - iz;
  const i = iz * N + ix, h = f.h;
  const a = h[i], b = h[i + 1], c = h[i + N], d = h[i + N + 1];
  return a + (b - a) * tx + (c - a) * tz + (a - b - c + d) * tx * tz;
}

// grayscale closing with a square window: fills narrow channels with sediment
export function closing(h, N, R) {
  const n = N * N;
  const a = new Float32Array(n), b = new Float32Array(n);
  const W = 2 * R + 1;
  const res = new Float32Array(n);
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      let m = -1e30;
      for (let k = -R; k <= R; k++) { const xx = Math.min(N - 1, Math.max(0, x + k)); const v = h[y * N + xx]; if (v > m) m = v; }
      a[y * N + x] = m;
    }
  }
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      let m = -1e30;
      for (let k = -R; k <= R; k++) { const yy = Math.min(N - 1, Math.max(0, y + k)); const v = a[yy * N + x]; if (v > m) m = v; }
      b[y * N + x] = m;
    }
  }
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      let m = 1e30;
      for (let k = -R; k <= R; k++) { const xx = Math.min(N - 1, Math.max(0, x + k)); const v = b[y * N + xx]; if (v < m) m = v; }
      a[y * N + x] = m;
    }
  }
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      let m = 1e30;
      for (let k = -R; k <= R; k++) { const yy = Math.min(N - 1, Math.max(0, y + k)); const v = a[yy * N + x]; if (v < m) m = v; }
      res[y * N + x] = m;
    }
  }
  return res;
}

// Soften the junction between fixed valley floors and hillslopes. Works on a box-blurred copy of
// the base-level mask: t = 0 at the floor edge, 1 at distance R; the hillslope profile is remapped
// by (2t - t^2), which has zero slope at the floor and joins the original slope at t = 1.
// Smooth the foot of the hillslopes. The channels the erosion model cuts reach the valley floor
// as notches, and the contact then reads as a row of teeth ("sawtooth"). Within R of a floor the
// surface is pulled towards a blurred copy of itself, which leaves a clean concave apron.
export function smoothFootslopes(h, mask, N, dx, R) {
  const n = N * N, dist = new Float32Array(n);
  for (let i = 0; i < n; i++) dist[i] = mask[i] > 0.5 ? 0 : 1e9;
  const a = dx, b = dx * Math.SQRT2;
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const q = j * N + i; let v = dist[q];
    if (i > 0) v = Math.min(v, dist[q - 1] + a);
    if (j > 0) { v = Math.min(v, dist[q - N] + a); if (i > 0) v = Math.min(v, dist[q - N - 1] + b); if (i < N - 1) v = Math.min(v, dist[q - N + 1] + b); }
    dist[q] = v;
  }
  for (let j = N - 1; j >= 0; j--) for (let i = N - 1; i >= 0; i--) {
    const q = j * N + i; let v = dist[q];
    if (i < N - 1) v = Math.min(v, dist[q + 1] + a);
    if (j < N - 1) { v = Math.min(v, dist[q + N] + a); if (i < N - 1) v = Math.min(v, dist[q + N + 1] + b); if (i > 0) v = Math.min(v, dist[q + N - 1] + b); }
    dist[q] = v;
  }
  const r = Math.max(1, Math.round(60 / dx)), s = new Float32Array(n), t = new Float32Array(n);
  s.set(h);
  for (let pass = 0; pass < 2; pass++) {
    for (let y = 0; y < N; y++) {
      const r0 = y * N;
      for (let x = 0; x < N; x++) {
        let q = 0;
        for (let k = -r; k <= r; k++) q += s[r0 + Math.min(N - 1, Math.max(0, x + k))];
        t[r0 + x] = q / (2 * r + 1);
      }
    }
    for (let y = 0; y < N; y++) {
      for (let x = 0; x < N; x++) {
        let q = 0;
        for (let k = -r; k <= r; k++) q += t[Math.min(N - 1, Math.max(0, y + k)) * N + x];
        s[y * N + x] = q / (2 * r + 1);
      }
    }
  }
  for (let i = 0; i < n; i++) {
    if (mask[i] >= 0.999) continue;
    // full strength over the inner third of the apron, fading out towards R
    let w = 1 - (dist[i] - 0.35 * R) / (0.65 * R); w = w < 0 ? 0 : w > 1 ? 1 : w;
    h[i] += (s[i] - h[i]) * w * w * (3 - 2 * w) * 0.92 * (1 - mask[i]);
  }
}

// Cap the slope inside a zone (the gorge and its walls). A height field cannot hold cliffs: on
// the 50-60 degree walls the texels stretch into vertical smears and stepped artefacts. Lowering
// anything steeper than maxSlope turns the slot into a V-shaped canyon the grid can represent.
export function limitSlope(h, N, dx, half, z) {
  const i0 = Math.max(1, Math.floor((z.x0 + half) / dx)), i1 = Math.min(N - 2, Math.ceil((z.x1 + half) / dx));
  const j0 = Math.max(1, Math.floor((z.z0 + half) / dx)), j1 = Math.min(N - 2, Math.ceil((z.z1 + half) / dx));
  const W = i1 - i0 + 1, a = new Float32Array(W * (j1 - j0 + 1));
  const lim = z.slope * dx, limD = lim * Math.SQRT2;
  for (let it = 0; it < z.iters; it++) {
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const k = j * N + i;
        a[(j - j0) * W + (i - i0)] = Math.min(h[k], h[k - 1] + lim, h[k + 1] + lim, h[k - N] + lim, h[k + N] + lim,
          h[k - N - 1] + limD, h[k - N + 1] + limD, h[k + N - 1] + limD, h[k + N + 1] + limD);
      }
    }
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) h[j * N + i] = a[(j - j0) * W + (i - i0)];
  }
}

// Remove the texel-scale bumps left by the seeding noise (they survive the erosion as a lumpy
// "orange peel" that throws contour-like shadow lines at a low sun). The fine dissection is added
// afterwards by the gully pass, so the hillslopes themselves stay smooth. Two box-blur passes
// approximate a triangle filter; the designed floors are left alone.
export function despeckle(h, mask, N, dx, R, k) {
  if (!(R > 0)) return;
  const n = N * N, r = Math.max(1, Math.round(R / dx));
  const a = new Float32Array(n), b = new Float32Array(n);
  a.set(h);
  for (let pass = 0; pass < 2; pass++) {
    for (let y = 0; y < N; y++) {
      const r0 = y * N;
      for (let x = 0; x < N; x++) {
        let s = 0;
        for (let q = -r; q <= r; q++) s += a[r0 + Math.min(N - 1, Math.max(0, x + q))];
        b[r0 + x] = s / (2 * r + 1);
      }
    }
    for (let y = 0; y < N; y++) {
      for (let x = 0; x < N; x++) {
        let s = 0;
        for (let q = -r; q <= r; q++) s += b[Math.min(N - 1, Math.max(0, y + q)) * N + x];
        a[y * N + x] = s / (2 * r + 1);
      }
    }
  }
  for (let i = 0; i < n; i++) if (mask[i] < 0.999) h[i] += (a[i] - h[i]) * k * (1 - mask[i]);
}

// Round convex crests (see buildField). Two box-blur passes approximate a triangle filter.
export function roundCrests(h, mask, pOff, kEff, N, dx, R) {
  const n = N * N, r = Math.max(1, Math.round(R / dx));
  const a = new Float32Array(n), b = new Float32Array(n);
  a.set(h);
  for (let pass = 0; pass < 2; pass++) {
    for (let y = 0; y < N; y++) {
      const r0 = y * N;
      for (let x = 0; x < N; x++) {
        let s = 0;
        for (let k = -r; k <= r; k++) s += a[r0 + Math.min(N - 1, Math.max(0, x + k))];
        b[r0 + x] = s / (2 * r + 1);
      }
    }
    for (let y = 0; y < N; y++) {
      const r0 = y * N;
      for (let x = 0; x < N; x++) {
        let s = 0;
        for (let k = -r; k <= r; k++) s += b[Math.min(N - 1, Math.max(0, y + k)) * N + x];
        a[r0 + x] = s / (2 * r + 1);
      }
    }
  }
  const invDS = COL_N / S_RANGE;
  for (let i = 0; i < n; i++) {
    if (mask[i] >= 0.999) continue;
    const d = a[i] - h[i];
    if (d >= 0) continue;                        // only convex ground
    let idx = ((h[i] - pOff[i]) * invDS) | 0;
    idx = idx < 0 ? 0 : idx >= COL_N ? COL_N - 1 : idx;
    const hard = Math.min(1, Math.max(0, (1.3 - kEff[idx]) / 0.9));
    h[i] += d * (0.8 - 0.5 * hard);
  }
}

export function pediment(h, mask, area, N, dx, R) {
  const f = Math.max(1, Math.round(24 / dx));           // coarse cells of ~24 m
  const M = Math.ceil(N / f), n = N * N;
  const am = new Float32Array(M * M), ah = new Float32Array(M * M), bm = new Float32Array(M * M), bh = new Float32Array(M * M), bm0 = new Float32Array(M * M), bmk = new Float32Array(M * M), sed0 = new Float32Array(M * M), sed2 = new Float32Array(M * M);
  for (let j = 0; j < N; j++) {
    const cj = (j / f) | 0;
    for (let i = 0; i < N; i++) {
      const m = mask[j * N + i];
      if (m <= 0) continue;
      const c = cj * M + ((i / f) | 0);
      bm0[c] += m;
      if (m >= 0.999) { am[c] += 1; ah[c] += h[j * N + i]; }     // floor level from fixed cells only
      else if (area[j * N + i] > 2e4) sed0[c] += Math.sqrt(area[j * N + i]) * (1 - m);   // sediment delivery
    }
  }
  const r = Math.max(1, Math.round(R / (dx * f)));
  const blur = (src, dst) => {
    for (let y = 0; y < M; y++) for (let x = 0; x < M; x++) {
      let s = 0, w = 0;
      for (let k = -r; k <= r; k++) { const xx = Math.min(M - 1, Math.max(0, x + k)); s += src[y * M + xx]; w++; }
      dst[y * M + x] = s / w;
    }
    for (let y = 0; y < M; y++) for (let x = 0; x < M; x++) {
      let s = 0, w = 0;
      for (let k = -r; k <= r; k++) { const yy = Math.min(M - 1, Math.max(0, y + k)); s += dst[yy * M + x]; w++; }
      src[y * M + x] = s / w;
    }
  };
  blur(am, bm); blur(ah, bh); blur(bm0, bmk); blur(sed0, sed2);
  // Alluvial fans: the floor rises where channels deliver sediment, so the contact between
  // floor and hillslope is scalloped by fans instead of a straight line.
  for (let j = 0; j < N; j++) {
    for (let i = 0; i < N; i++) {
      const k = j * N + i;
      if (mask[k] < 0.999) continue;
      const fx = Math.min(M - 1.001, Math.max(0, (i + 0.5) / f - 0.5)), fy = Math.min(M - 1.001, Math.max(0, (j + 0.5) / f - 0.5));
      const ix = fx | 0, iy = fy | 0, tx = fx - ix, ty = fy - iy, c = iy * M + ix;
      const sv = sed2[c] * (1 - tx) * (1 - ty) + sed2[c + 1] * tx * (1 - ty) + sed2[c + M] * (1 - tx) * ty + sed2[c + M + 1] * tx * ty;
      if (sv > 1) h[k] += Math.min(13, 0.011 * sv) * mask[k];
    }
  }
  for (let j = 0; j < N; j++) {
    for (let i = 0; i < N; i++) {
      const k = j * N + i;
      if (mask[k] >= 0.999) continue;
      const fx = Math.min(M - 1.001, Math.max(0, (i + 0.5) / f - 0.5)), fy = Math.min(M - 1.001, Math.max(0, (j + 0.5) / f - 0.5));
      const ix = fx | 0, iy = fy | 0, tx = fx - ix, ty = fy - iy, c = iy * M + ix;
      const w00 = (1 - tx) * (1 - ty), w10 = tx * (1 - ty), w01 = (1 - tx) * ty, w11 = tx * ty;
      const m = bmk[c] * w00 + bmk[c + 1] * w10 + bmk[c + M] * w01 + bmk[c + M + 1] * w11;
      if (m < 0.01) continue;
      const hv = bh[c] * w00 + bh[c + 1] * w10 + bh[c + M] * w01 + bh[c + M + 1] * w11;
      const mh = bm[c] * w00 + bm[c + 1] * w10 + bm[c + M] * w01 + bm[c + M + 1] * w11;
      const floor = mh > 1e-6 ? hv / mh : h[k];
      let t = 1 - 2 * m; t = t < 0 ? 0 : t > 1 ? 1 : t;
      h[k] = floor + (h[k] - floor) * (2 * t - t * t);
    }
  }
}

export function buildField(cfg, onProgress) {
  const { N, size, layout, structure, col, label } = cfg;
  const dx = size / N, half = size / 2, n = N * N;
  const mask = new Float32Array(n), pOff = new Float32Array(n), fac = new Float32Array(n), ac = new Float32Array(n);
  const out = { h: 0, mask: 0 }, gc = { t: 1, e: 0 };
  const mkOpts = (m, p, f, a, kk0, dxv) => ({ mask: m, pOff: p, fac: f, ac: a, colK: col.kEff, colT: col.tEff, kk0, facPow: 1.5, noise: structure.noise });
  // Channel steepness: equilibrium channel slope S = C / sqrt(A - Ac). C sets the relief.
  const kk0 = cfg.u / (cfg.C * dx);

  const fillFields = (M, dxm, m, p, f, a) => {
    const hm = (M * dxm) / 2;
    for (let j = 0; j < M; j++) {
      const z = -hm + (j + 0.5) * dxm;
      for (let i = 0; i < M; i++) {
        const x = -hm + (i + 0.5) * dxm, k = j * M + i;
        layout.evalBase(x, z, out);
        m[k] = out.mask;
        p[k] = structure.sampleP(x, z) + S_MIN;
        f[k] = layout.facies(x, z) * (cfg.facT ?? 1);
        a[k] = layout.ac(x, z) * cfg.acScale;
      }
    }
  };

  let h;
  const er = createEroder(N, dx, mkOpts(mask, pOff, fac, ac, kk0, dx));
  h = er.h;

  if (cfg.stage1) {
    const M = cfg.stage1.N, dx1 = size / M, m1 = M * M;
    const mask1 = new Float32Array(m1), p1 = new Float32Array(m1), f1 = new Float32Array(m1), a1 = new Float32Array(m1);
    fillFields(M, dx1, mask1, p1, f1, a1);
    const kk1 = cfg.stage1.u / (cfg.C * dx1);
    const er1 = createEroder(M, dx1, mkOpts(mask1, p1, f1, a1, kk1, dx1));
    const o1 = { h: 0, mask: 0 };
    for (let j = 0; j < M; j++) {
      const z = -half + (j + 0.5) * dx1;
      for (let i = 0; i < M; i++) { layout.evalBase(-half + (i + 0.5) * dx1, z, o1); er1.h[j * M + i] = o1.h; }
    }
    er1.run(cfg.stage1.iters, cfg.stage1.u, 3);
    er1.flood();
    upsample(er1.h, M, h, N);
    // fine noise to seed the small-scale drainage, then re-impose the designed floors exactly
    const n2 = structure.noise;
    fillFields(N, dx, mask, pOff, fac, ac);
    for (let j = 0; j < N; j++) {
      const z = -half + (j + 0.5) * dx;
      for (let i = 0; i < N; i++) {
        const x = -half + (i + 0.5) * dx, k = j * N + i;
        let v = h[k] + 3.0 * n2.n2(x / 90, z / 90) + 1.4 * n2.n2(x / 33 + 7.7, z / 33 - 2.2);
        if (mask[k] > 0) {
          layout.evalBase(x, z, out);
          v = out.h + (v - out.h) * (1 - mask[k]);
        }
        layout.gorgeCarve(x, z, gc);
        if (gc.t < 1) v = gc.e + (v - gc.e) * gc.t;
        h[k] = v;
      }
    }
  } else {
    fillFields(N, dx, mask, pOff, fac, ac);
    for (let j = 0; j < N; j++) {
      const z = -half + (j + 0.5) * dx;
      for (let i = 0; i < N; i++) { layout.evalBase(-half + (i + 0.5) * dx, z, out); h[j * N + i] = out.h; }
    }
  }

  // boundary condition: far field for the near field, otherwise the initial surface
  if (cfg.boundary) {
    const f = cfg.boundary;
    for (let i = 0; i < N; i++) {
      const x = -half + (i + 0.5) * dx;
      h[i] = sampleField(f, x, -half);
      h[(N - 1) * N + i] = sampleField(f, x, half);
      const z = -half + (i + 0.5) * dx;
      h[i * N] = sampleField(f, -half, z);
      h[i * N + N - 1] = sampleField(f, half, z);
    }
  }

  const dbg = globalThis.__terrainDebug;
  if (dbg) dbg('pre-run', h, N, dx, size);
  er.run(cfg.iters, cfg.u, 4, (it) => { if (dbg && it % 4 === 0) dbg('it' + it, h, N, dx, size); onProgress(label, (it + 1) / cfg.iters); });
  // Whaleback crests: where the ground stands above its blurred surroundings (convex), pull it
  // down towards the blurred surface. Weak rock rounds more than resistant rock.
  roundCrests(h, mask, pOff, col.kEff, N, dx, cfg.roundR ?? 90);
  despeckle(h, mask, N, dx, cfg.despeckleR ?? 26, cfg.despeckleK ?? 0.85);
  if (dbg) dbg('smooth', h, N, dx, size);
  er.flood(); er.route(); er.buildOrder(); er.accumulate();
  if (dbg) dbg('flood', h, N, dx, size);
  // Alluvial fill: close the channel notches, weighted by drainage area so that gullies stay
  // V-shaped while larger valleys get a flat floor. Designed trunk-valley floors are left alone.
  const sediment = new Float32Array(n);
  for (let i = 0; i < n; i++) sediment[i] = mask[i];
  {
    const c = closing(h, N, cfg.fillR ?? 3);
    const aLo = cfg.fillALo ?? 3e5, aHi = cfg.fillAHi ?? 3e6;
    const la = Math.log(aLo), lh = Math.log(aHi);
    for (let j = 1; j < N - 1; j++) {
      for (let i = 1; i < N - 1; i++) {
        const k = j * N + i;
        if (mask[k] >= 0.999) continue;
        const a = er.area[k];
        if (a <= aLo) continue;
        let w = a >= aHi ? 1 : (Math.log(a) - la) / (lh - la);
        w = w * w * (3 - 2 * w);
        // only valley floors: on steep walls a closing would turn the slope into a cliff
        const gx = (h[k + 1] - h[k - 1]) / (2 * dx), gz = (h[k + N] - h[k - N]) / (2 * dx);
        const sl = Math.sqrt(gx * gx + gz * gz);
        if (sl > 0.45) continue;
        if (sl > 0.15) w *= 1 - (sl - 0.15) / 0.3;
        h[k] += (c[k] - h[k]) * w;
      }
    }
  }
  if (dbg) dbg('closing', h, N, dx, size);
  // Pediment: sag the foot of the valley-side slopes into a concave apron so the flat floors do
  // not meet the hillslopes at a hard crease.
  pediment(h, mask, er.area, N, dx, cfg.pedimentR ?? 220);
  if (cfg.limit) limitSlope(h, N, dx, half, cfg.limit);
  if (cfg.footslopeR) smoothFootslopes(h, mask, N, dx, cfg.footslopeR);
  if (dbg) dbg('pediment', h, N, dx, size);
  er.flood(); er.route(); er.buildOrder(); er.accumulate();
  if (dbg) dbg('final', h, N, dx, size);
  return { N, size, dx, h, area: er.area, mask, sediment };
}

// Smoothed terrain for the meso-relief: slope vector (rg), slope magnitude (b) and floor mask (a)
// of a blurred, downsampled height field. The shader aligns the rills and gullies with this slope.
export function deriveMacro(f) {
  const { N, dx, h, mask } = f;
  const M = Math.min(N, 512), step = N / M, n = M * M;
  const a = new Float32Array(n);
  for (let j = 0; j < M; j++) {
    for (let i = 0; i < M; i++) {
      let s = 0, c = 0;
      const y0 = Math.floor(j * step), y1 = Math.min(N, Math.floor((j + 1) * step));
      const x0 = Math.floor(i * step), x1 = Math.min(N, Math.floor((i + 1) * step));
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { s += h[y * N + x]; c++; }
      a[j * M + i] = s / c;
    }
  }
  // blurred base-level mask: soft sediment/rock transition and the pediment blend
  const mk = new Float32Array(n), mk2 = new Float32Array(n);
  for (let j = 0; j < N; j++) {
    const cj = Math.min(M - 1, (j / step) | 0);
    for (let i = 0; i < N; i++) mk[cj * M + Math.min(M - 1, (i / step) | 0)] += mask[j * N + i] / (step * step);
  }
  const b = new Float32Array(n), r = Math.max(1, Math.round(110 / (dx * step)));
  const blur = (src, dst) => {
    for (let y = 0; y < M; y++) for (let x = 0; x < M; x++) {
      let s = 0, c = 0;
      for (let k = -r; k <= r; k++) { const xx = Math.min(M - 1, Math.max(0, x + k)); s += src[y * M + xx]; c++; }
      dst[y * M + x] = s / c;
    }
    for (let y = 0; y < M; y++) for (let x = 0; x < M; x++) {
      let s = 0, c = 0;
      for (let k = -r; k <= r; k++) { const yy = Math.min(M - 1, Math.max(0, y + k)); s += dst[yy * M + x]; c++; }
      src[y * M + x] = s / c;
    }
  };
  blur(mk, mk2);
  for (let pass = 0; pass < 2; pass++) {
    for (let y = 0; y < M; y++) for (let x = 0; x < M; x++) {
      let s = 0, c = 0;
      for (let k = -r; k <= r; k++) { const xx = Math.min(M - 1, Math.max(0, x + k)); s += a[y * M + xx]; c++; }
      b[y * M + x] = s / c;
    }
    for (let y = 0; y < M; y++) for (let x = 0; x < M; x++) {
      let s = 0, c = 0;
      for (let k = -r; k <= r; k++) { const yy = Math.min(M - 1, Math.max(0, y + k)); s += b[yy * M + x]; c++; }
      a[y * M + x] = s / c;
    }
  }
  const d = dx * step;
  const gx = new Float32Array(n), gz = new Float32Array(n);
  const out = new Uint16Array(n * 4);
  for (let y = 0; y < M; y++) {
    const yu = Math.max(0, y - 1) * M, yd = Math.min(M - 1, y + 1) * M;
    for (let x = 0; x < M; x++) {
      const xl = Math.max(0, x - 1), xr = Math.min(M - 1, x + 1), k = y * M + x, o = k * 4;
      gx[k] = (a[y * M + xr] - a[y * M + xl]) / ((xr - xl) * d);
      gz[k] = (a[yd + x] - a[yu + x]) / ((yd - yu) * d);
      out[o] = toHalf(gx[k]);
      out[o + 1] = toHalf(gz[k]);
      out[o + 2] = toHalf(Math.min(2, Math.hypot(gx[k], gz[k])));
      out[o + 3] = toHalf(Math.min(1, mk[k]));
    }
  }
  return { M, data: out, gx, gz, mask: mk };
}

const f32 = new Float32Array(1), u32 = new Uint32Array(f32.buffer);
function toHalf(v) {
  f32[0] = v;
  const x = u32[0], s = (x >> 16) & 0x8000;
  const e = ((x >> 23) & 0xff) - 112;
  let m = x & 0x7fffff;
  if (e <= 0) { if (e < -10) return s; m = (m | 0x800000) >> (1 - e); return s | ((m + 0x1000) >> 13); }
  if (e >= 31) return s | 0x7c00;
  return s | (e << 10) | ((m + 0x1000) >> 13);
}

// Maps for the GPU, packed as RGBA8:
//   normal: nx, nz, curvature (0.5 = flat, >0.5 convex), log10(drainage area)/8
//   aux:    sediment cover, base-level mask, slope, reserved
const b8 = (v) => (v <= 0 ? 0 : v >= 255 ? 255 : v | 0);
export function deriveMaps(f) {
  const { N, dx, h, area, mask, sediment } = f;
  const n = N * N;
  const normal = new Uint8Array(n * 4), aux = new Uint8Array(n * 4);
  const inv = 1 / (dx * dx);
  for (let j = 0; j < N; j++) {
    const ju = Math.max(0, j - 1) * N, jd = Math.min(N - 1, j + 1) * N, j2 = Math.max(0, j - 2) * N, j3 = Math.min(N - 1, j + 2) * N;
    for (let i = 0; i < N; i++) {
      const k = j * N + i;
      const il = Math.max(0, i - 1), ir = Math.min(N - 1, i + 1), i2 = Math.max(0, i - 2), i3 = Math.min(N - 1, i + 2);
      const gx = (h[j * N + ir] - h[j * N + il]) / (2 * dx), gz = (h[jd + i] - h[ju + i]) / (2 * dx);
      const l = 1 / Math.sqrt(gx * gx + 1 + gz * gz);
      const lap = (h[j * N + i2] + h[j * N + i3] + h[j2 + i] + h[j3 + i] - 4 * h[k]) * inv;
      const o = k * 4;
      normal[o] = b8(-gx * l * 127.5 + 127.5);
      normal[o + 1] = b8(-gz * l * 127.5 + 127.5);
      normal[o + 2] = b8(127.5 - lap * 10 * 127.5);
      normal[o + 3] = b8((Math.log10(area[k]) / 8) * 255);
      aux[o] = b8(sediment[k] * 255);
      aux[o + 1] = b8(mask[k] * 255);
      aux[o + 2] = b8((1 - l) * 255);
      aux[o + 3] = 255;
    }
  }
  return { normal, aux };
}

export function generateWorld(opts = {}, onProgress = () => {}) {
  const seed = opts.seed ?? 1;
  const nearN = opts.nearN ?? NEAR.N, farN = opts.farN ?? FAR.N;
  const structure = createStructure(seed);
  const layout = createLayout(seed);
  const col = structure.column;
  onProgress('far', 0);
  const far = buildField({
    N: farN, size: FAR.size, layout, structure, col, label: 'far', u: 60, iters: opts.farIters ?? 14,
    C: 150, acScale: 0.6, facT: 1.4, fillR: 2, fillALo: 1e6, fillAHi: 1e7, despeckleR: 0,
  }, onProgress);
  onProgress('near', 0);
  const near = buildField({
    N: nearN, size: NEAR.size, layout, structure, col, label: 'near', u: 40, iters: opts.nearIters ?? 8,
    C: 80, acScale: 0.25, facT: 1.5, fillR: 3, fillALo: 3e5, fillAHi: 3e6, roundR: 25, boundary: far,
    limit: { x0: -3300, x1: -1300, z0: 900, z1: 5300, slope: 0.62, iters: 60 }, footslopeR: 420,
    stage1: { N: Math.min(512, nearN), iters: 24, u: 60 },
  }, onProgress);
  return { near, far, structure, layout, seed };
}
