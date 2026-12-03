// Fine-scale dissection of the near field: hollows, gullies and rills as a real drainage network.
//
// The baked height field (11.7 m cells) carries ridges, valleys and cliffs. The channels that
// dissect their slopes are 20-200 m apart, so they need a finer grid: the base surface is
// resampled to N2 (5.9 m cells), seeded with small-scale relief so that overland flow converges,
// then routed and accumulated. Routing is multiple-flow-direction (every downslope neighbour
// receives a share proportional to the square of its slope): unlike steepest-descent routing it
// does not quantise flow to eight directions, so the network is not aligned with the grid.
// Channels are cut where the drainage area exceeds a threshold and widened into V-shaped valleys
// whose walls sit at the talus angle, so a gully is as wide as it is deep. The pass is iterated:
// incised channels capture the flow of their neighbours and the network organises into a
// dendritic pattern instead of following the seed relief.
//
// Output (RGBA8, N2 x N2): r = depth / DEPTH_PACK (m), g,b = d(depth)/dx,dz / GRAD_PACK + 0.5,
// a = log drainage area of the channel (0 = hillslope, 1 = trunk gully).
import { createNoise } from '../core/noise.js';

export const DEPTH_PACK = 24, GRAD_PACK = 2;

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

function bsW(v) {
  const a = 1 - v, b = 2 - v, c = 3 - v, d = 4 - v;
  const sa = a * a * a, sb = b * b * b, sc = c * c * c, sd = d * d * d;
  const x = sa, y = sb - 4 * sa, z = sc - 4 * sb + 6 * sa, w = 6 - x - y - z;
  return [x / 6, y / 6, z / 6, w / 6];
}

function boxBlur(src, dst, N, r) {
  const inv = 1 / (2 * r + 1);
  for (let y = 0; y < N; y++) {
    const r0 = y * N;
    let s = 0;
    for (let k = -r; k <= r; k++) s += src[r0 + Math.min(N - 1, Math.max(0, k))];
    for (let x = 0; x < N; x++) {
      dst[r0 + x] = s * inv;
      s += src[r0 + Math.min(N - 1, x + r + 1)] - src[r0 + Math.max(0, x - r)];
    }
  }
  for (let y = 0; y < N; y++) {
    let s = 0;
    for (let k = -r; k <= r; k++) s += dst[Math.min(N - 1, Math.max(0, k)) * N + y];
    for (let x = 0; x < N; x++) {
      src[x * N + y] = s * inv;
      s += dst[Math.min(N - 1, x + r + 1) * N + y] - dst[Math.max(0, x - r) * N + y];
    }
  }
}

export function deriveGullies(f, o = {}) {
  const N = f.N, size = f.size, base = f.h;
  const N2 = o.N2 ?? N * 2, n = N2 * N2, dx = size / N2, half = size / 2, k = N2 / N;
  const P = {
    ac: 2500,        // drainage area (m2) at which a gully starts
    ar: 400,         // ... at which a rill starts
    dMax: 16,        // deepest incision (m)
    kG: 0.06, kR: 0.09,
    wall: 0.85,      // side slope of a gully (tan of the wall angle); rills are cut with 0.7 of it
    seedAmp: 2.4, seedLen: 58, seed2Amp: 1.2, seed2Len: 22,
    iters: 2,
    stamp: true,     // widen every channel cell into a cone with walls at the talus angle
    mfdP: 2,         // exponent of the multiple-flow-direction weights (1 = diffuse, 2 = concentrated)
    ...o,
  };
  const noise = o.noise ?? createNoise(11);
  const t0 = now();
  const log = [];

  // bilinear sample of a coarse (N x N) field at fine cell (x, y)
  const coarse = (f, x, y) => {
    const fx = Math.min(N - 1.001, Math.max(0, (x + 0.5) / k - 0.5)), fy = Math.min(N - 1.001, Math.max(0, (y + 0.5) / k - 0.5));
    const ix = fx | 0, iy = fy | 0, tx = fx - ix, ty = fy - iy, c = iy * N + ix;
    return f[c] * (1 - tx) * (1 - ty) + f[c + 1] * tx * (1 - ty) + f[c + N] * (1 - tx) * ty + f[c + N + 1] * tx * ty;
  };

  // ---- coarse helpers: smoothed slope and distance to the alluvial floors -------------------
  const m = N * N, dxc = size / N;
  let sm = new Float32Array(m), tmp = new Float32Array(m);
  sm.set(base);
  boxBlur(sm, tmp, N, Math.max(1, Math.round(60 / dxc)));
  tmp = null;
  const cslope = new Float32Array(m);
  for (let j = 0; j < N; j++) {
    const ju = Math.max(0, j - 1) * N, jd = Math.min(N - 1, j + 1) * N;
    for (let i = 0; i < N; i++) {
      const il = Math.max(0, i - 1), ir = Math.min(N - 1, i + 1);
      cslope[j * N + i] = Math.hypot((sm[j * N + ir] - sm[j * N + il]) / ((ir - il) * dxc), (sm[jd + i] - sm[ju + i]) / ((jd - ju) * dxc));
    }
  }
  sm = null;
  // raw (unblurred) slope of the base surface: the walls of the gorge are too narrow for the
  // 60 m average to see how steep they are
  const craw = new Float32Array(m);
  for (let j = 0; j < N; j++) {
    const ju = Math.max(0, j - 1) * N, jd = Math.min(N - 1, j + 1) * N;
    for (let i = 0; i < N; i++) {
      const il = Math.max(0, i - 1), ir = Math.min(N - 1, i + 1);
      craw[j * N + i] = Math.hypot((base[j * N + ir] - base[j * N + il]) / ((ir - il) * dxc), (base[jd + i] - base[ju + i]) / ((jd - ju) * dxc));
    }
  }
  const dist = new Float32Array(m);
  const sed = f.sediment, mask = f.mask;
  for (let i = 0; i < m; i++) dist[i] = (mask[i] > 0.5 || (sed && sed[i] > 0.5)) ? 0 : 1e9;
  {
    const a = dxc, b = dxc * Math.SQRT2;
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
  }

  // ---- base surface on the fine grid: the cubic B-spline the renderer draws -----------------
  const hf = new Float32Array(n);
  {
    const ph = [];
    for (let p = 0; p < k; p++) { const st = (p + 0.5) / k - 0.5; ph.push([Math.floor(st), bsW(st - Math.floor(st))]); }
    const row = new Float32Array(N * N2);
    for (let j = 0; j < N; j++) {
      for (let i = 0; i < N2; i++) {
        const [o0, w] = ph[i % k], c = ((i / k) | 0) + o0;
        const a = Math.min(N - 1, Math.max(0, c - 1)), b = Math.min(N - 1, Math.max(0, c)), c2 = Math.min(N - 1, Math.max(0, c + 1)), d = Math.min(N - 1, Math.max(0, c + 2));
        row[j * N2 + i] = w[0] * base[j * N + a] + w[1] * base[j * N + b] + w[2] * base[j * N + c2] + w[3] * base[j * N + d];
      }
    }
    for (let j = 0; j < N2; j++) {
      const [o0, w] = ph[j % k], c = ((j / k) | 0) + o0;
      const ra = Math.min(N - 1, Math.max(0, c - 1)) * N2, rb = Math.min(N - 1, Math.max(0, c)) * N2, rc = Math.min(N - 1, Math.max(0, c + 1)) * N2, rd = Math.min(N - 1, Math.max(0, c + 2)) * N2;
      const r0 = j * N2;
      for (let i = 0; i < N2; i++) hf[r0 + i] = w[0] * row[ra + i] + w[1] * row[rb + i] + w[2] * row[rc + i] + w[3] * row[rd + i];
    }
  }
  log.push(['upsample', now() - t0]);

  // ---- seed relief: enough to make overland flow converge on smooth slopes -------------------
  {
    const a1 = P.seedAmp, l1 = 1 / P.seedLen, a2 = P.seed2Amp, l2 = 1 / P.seed2Len;
    for (let j = 0; j < N2; j++) {
      const z = -half + (j + 0.5) * dx, cj = ((j / k) | 0) * N;
      for (let i = 0; i < N2; i++) {
        const x = -half + (i + 0.5) * dx;
        const cs = coarse(cslope, i, j);
        let t = (cs - 0.02) / 0.08;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        // the seed relief grows with the slope, so that flow converges into branching channels
        // on the steep faces as well as on the gentle ones
        const amp = a1 * t * t * (3 - 2 * t) * (0.35 + 1.6 * Math.min(0.9, cs));
        if (amp > 0) hf[j * N2 + i] += amp * (noise.n2(x * l1, z * l1) + (a2 / a1) * noise.n2(x * l2 + 7.7, z * l2 - 2.2));
      }
    }
  }
  log.push(['seed', now() - t0]);

  // ---- depression filling (priority flood with a bucket queue) ------------------------------
  let hMin = 1e9, hMax = -1e9;
  for (let i = 0; i < n; i++) { const v = hf[i]; if (v < hMin) hMin = v; if (v > hMax) hMax = v; }
  const NB = 1 << 16, E0 = hMin - 10, invW = NB / (hMax - hMin + 20);
  const order = new Int32Array(n), next = new Int32Array(n), visited = new Uint8Array(n);
  const EPS = 1e-4 * dx, D = Math.SQRT2;
  const head = new Int32Array(NB);
  function flood() {
    head.fill(-1); visited.fill(0);
    let cur = 0, kk = 0;
    const push = (i, e) => {
      let b = ((e - E0) * invW) | 0;
      if (b < cur) b = cur; else if (b >= NB) b = NB - 1;
      next[i] = head[b]; head[b] = i;
    };
    for (let i = 0; i < n; i++) {
      const x = i % N2;
      if (i < N2 || i >= n - N2 || x === 0 || x === N2 - 1) { visited[i] = 1; push(i, hf[i]); }
    }
    while (kk < n) {
      while (head[cur] === -1) cur++;
      const i = head[cur]; head[cur] = next[i];
      order[kk++] = i;
      const x = i % N2, y = (i - x) / N2, fi = hf[i];
      if (x > 0) { const j = i - 1; if (!visited[j]) { visited[j] = 1; const f = fi + EPS; if (hf[j] < f) hf[j] = f; push(j, hf[j]); } }
      if (x < N2 - 1) { const j = i + 1; if (!visited[j]) { visited[j] = 1; const f = fi + EPS; if (hf[j] < f) hf[j] = f; push(j, hf[j]); } }
      if (y > 0) { const j = i - N2; if (!visited[j]) { visited[j] = 1; const f = fi + EPS; if (hf[j] < f) hf[j] = f; push(j, hf[j]); } }
      if (y < N2 - 1) { const j = i + N2; if (!visited[j]) { visited[j] = 1; const f = fi + EPS; if (hf[j] < f) hf[j] = f; push(j, hf[j]); } }
      if (x > 0 && y > 0) { const j = i - N2 - 1; if (!visited[j]) { visited[j] = 1; const f = fi + EPS * D; if (hf[j] < f) hf[j] = f; push(j, hf[j]); } }
      if (x < N2 - 1 && y > 0) { const j = i - N2 + 1; if (!visited[j]) { visited[j] = 1; const f = fi + EPS * D; if (hf[j] < f) hf[j] = f; push(j, hf[j]); } }
      if (x > 0 && y < N2 - 1) { const j = i + N2 - 1; if (!visited[j]) { visited[j] = 1; const f = fi + EPS * D; if (hf[j] < f) hf[j] = f; push(j, hf[j]); } }
      if (x < N2 - 1 && y < N2 - 1) { const j = i + N2 + 1; if (!visited[j]) { visited[j] = 1; const f = fi + EPS * D; if (hf[j] < f) hf[j] = f; push(j, hf[j]); } }
    }
  }

  // ---- multiple-flow-direction accumulation, cells in reverse flood order (high to low) -----
  const area = new Float32Array(n);
  const w8 = new Float64Array(8);
  function accumulate() {
    const a0 = dx * dx, s2 = 1 / (2 * dx * dx), inv = 1 / dx;
    area.fill(0);
    for (let q = n - 1; q >= 0; q--) {
      const i = order[q], x = i % N2, y = (i - x) / N2;
      const a = area[i] + a0;
      area[i] = a;
      if (x === 0 || y === 0 || x === N2 - 1 || y === N2 - 1) continue;
      const hi = hf[i];
      // slope^2 * contour length (0.5 for the four sides, 0.354 for the diagonals)
      let d, ws = 0;
      const pw = P.mfdP === 1 ? (v) => v : (v) => v * v;
      d = (hi - hf[i - 1]) * inv; w8[0] = d > 0 ? pw(d) * 0.5 : 0; ws += w8[0];
      d = (hi - hf[i + 1]) * inv; w8[1] = d > 0 ? pw(d) * 0.5 : 0; ws += w8[1];
      d = (hi - hf[i - N2]) * inv; w8[2] = d > 0 ? pw(d) * 0.5 : 0; ws += w8[2];
      d = (hi - hf[i + N2]) * inv; w8[3] = d > 0 ? pw(d) * 0.5 : 0; ws += w8[3];
      d = (hi - hf[i - N2 - 1]) * inv; w8[4] = d > 0 ? pw(d) * 0.354 : 0; ws += w8[4];
      d = (hi - hf[i - N2 + 1]) * inv; w8[5] = d > 0 ? pw(d) * 0.354 : 0; ws += w8[5];
      d = (hi - hf[i + N2 - 1]) * inv; w8[6] = d > 0 ? pw(d) * 0.354 : 0; ws += w8[6];
      d = (hi - hf[i + N2 + 1]) * inv; w8[7] = d > 0 ? pw(d) * 0.354 : 0; ws += w8[7];
      if (ws <= 0) continue;
      const f = a / ws;
      area[i - 1] += w8[0] * f; area[i + 1] += w8[1] * f; area[i - N2] += w8[2] * f; area[i + N2] += w8[3] * f;
      area[i - N2 - 1] += w8[4] * f; area[i - N2 + 1] += w8[5] * f; area[i + N2 - 1] += w8[6] * f; area[i + N2 + 1] += w8[7] * f;
    }
    void s2;
  }

  // ---- incision: every channel cell stamps a cone with walls at the talus angle --------------
  const depth = new Float32Array(n);
  const la = Math.log10(P.ar);
  function incise() {
    depth.fill(0);
    const wl = 1 / 170;
    for (let q = 0; q < n; q++) {
      const i = order[q], A = area[i];
      const x = i % N2, y = (i - x) / N2;
      const wx = -half + (x + 0.5) * dx, wz = -half + (y + 0.5) * dx;
      // channel heads start at different drainage areas from place to place, so the channels do
      // not all begin at the same height
      const hv = noise.n2(wx / 140 + 2.9, wz / 140 - 6.1);
      const ar = P.ar * Math.pow(2, 1.5 * hv), ac = P.ac * Math.pow(2, 1.2 * hv);
      if (A <= ar) continue;
      const wv = noise.n2(wx * wl + 3.3, wz * wl - 8.1);
      // the channels shallow gradually across the footslope apron and reach the valley floor as
      // broad, shallow washes; cliffs (the gorge walls) carry only a few shallow chutes
      let tp = coarse(dist, x, y) / (500 + 500 * (0.5 + 0.5 * wv)); tp = tp > 1 ? 1 : tp;
      let sl = (coarse(cslope, x, y) - 0.02) / 0.06; sl = sl > 1 ? 1 : sl;
      let sh = (Math.max(coarse(craw, x, y), coarse(cslope, x, y)) - 0.6) / 0.6; sh = sh < 0 ? 0 : sh > 1 ? 1 : sh;
      const tp2 = (0.16 + 0.84 * tp * tp * (3 - 2 * tp)) * sl * sl * (3 - 2 * sl) * (1 - 0.6 * sh * sh * (3 - 2 * sh));
      if (tp2 <= 0) continue;
      const dR = P.kR * Math.sqrt(A - ar), dG = A > ac ? P.kG * Math.sqrt(A - ac) : 0;
      // neighbouring channels differ in depth by half, so they never read as a corrugation
      const wv2 = noise.n2(wx / 61 - 5.7, wz / 61 + 1.9);
      // ... and their walls are ragged at the scale of a few cells
      const wv3 = noise.n2(wx / 23 + 9.1, wz / 23 - 4.4);
      let d = (dR + dG) * tp2 * (1 + 0.3 * wv) * (1 + 0.45 * wv2) * (1 + 0.25 * wv3);
      if (d > P.dMax) d = P.dMax;
      if (d < 0.12) continue;
      if (!P.stamp) { if (d > depth[i]) depth[i] = d; continue; }
      // (the washes on the apron are wider and flatter than the gullies on the slopes)
      const wall = P.wall * (0.7 + 0.3 * dG / (dR + dG + 1e-6)) * (1 + 0.22 * wv) * (0.45 + 0.55 * tp), R = Math.ceil(d / (wall * dx));
      const y0 = Math.max(0, y - R), y1 = Math.min(N2 - 1, y + R), x0 = Math.max(0, x - R), x1 = Math.min(N2 - 1, x + R);
      for (let yy = y0; yy <= y1; yy++) {
        const dy = yy - y, r0 = yy * N2;
        for (let xx = x0; xx <= x1; xx++) {
          const dxx = xx - x, v = d - wall * Math.sqrt(dxx * dxx + dy * dy) * dx;
          if (v > depth[r0 + xx]) depth[r0 + xx] = v;
        }
      }
    }
  }

  for (let it = 0; it < P.iters; it++) {
    flood(); accumulate(); incise();
    if (it < P.iters - 1) for (let i = 0; i < n; i++) hf[i] -= depth[i] * 0.85;
    log.push(['iter' + it, now() - t0]);
  }

  // ---- soften the creases a little, then pack ------------------------------------------------
  const out = new Uint8Array(n * 4);
  for (let i = 0; i < n; i++) { const A = area[i]; out[i * 4 + 3] = A > P.ar ? Math.min(255, Math.max(0, ((Math.log10(A) - la) / 2.6 * 255) | 0)) : 0; }
  void la;
  for (let pass = 0; pass < 3; pass++) {
    const t2 = area;   // free after the last accumulate
    for (let j = 0; j < N2; j++) {
      const r0 = j * N2;
      for (let i = 0; i < N2; i++) {
        const l = depth[r0 + (i > 0 ? i - 1 : 0)], r = depth[r0 + (i < N2 - 1 ? i + 1 : N2 - 1)];
        t2[r0 + i] = 0.25 * l + 0.5 * depth[r0 + i] + 0.25 * r;
      }
    }
    for (let j = 0; j < N2; j++) {
      const ru = Math.max(0, j - 1) * N2, rd = Math.min(N2 - 1, j + 1) * N2, r0 = j * N2;
      for (let i = 0; i < N2; i++) depth[r0 + i] = 0.25 * t2[ru + i] + 0.5 * t2[r0 + i] + 0.25 * t2[rd + i];
    }
  }
  const b8 = (v) => (v <= 0 ? 0 : v >= 255 ? 255 : v | 0);
  const sd = 255 / DEPTH_PACK, sg = 127.5 / GRAD_PACK;
  for (let j = 0; j < N2; j++) {
    const ru = Math.max(0, j - 1) * N2, rd = Math.min(N2 - 1, j + 1) * N2, r0 = j * N2;
    const sj = (rd - ru) * dx;
    for (let i = 0; i < N2; i++) {
      const il = i > 0 ? i - 1 : 0, ir = i < N2 - 1 ? i + 1 : N2 - 1, o = (r0 + i) * 4;
      out[o] = b8(depth[r0 + i] * sd);
      out[o + 1] = b8(127.5 + (depth[r0 + ir] - depth[r0 + il]) / ((ir - il) * dx) * sg);
      out[o + 2] = b8(127.5 + (depth[rd + i] - depth[ru + i]) / sj * sg);

    }
  }
  log.push(['pack', now() - t0]);
  return { N: N2, size, dx, data: out, depth, log };
}
