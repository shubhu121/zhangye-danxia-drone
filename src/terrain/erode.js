// Landscape evolution model on a regular grid:
//   * depression filling (priority flood with a monotone bucket queue) so flow routing is always valid
//   * stream-power incision (implicit, Braun & Willett) with erodibility from the stratigraphic column
//     and a channel-head area threshold so hillslopes are governed by the threshold slope
//   * threshold-slope (thermal) erosion with a rock-dependent talus angle -> cliffs in resistant beds
//   * uniform uplift, so the landscape relaxes towards a steady state with structurally controlled relief
import { S_MIN, S_RANGE, COL_N } from './structure.js';

export function createEroder(N, dx, o) {
  const n = N * N;
  const h = new Float32Array(n);
  const recv = new Int32Array(n);
  const rdist = new Float32Array(n);
  const order = new Int32Array(n);
  const stack = new Int32Array(n);
  const firstDonor = new Int32Array(n);
  const nextDonor = new Int32Array(n);
  const area = new Float32Array(n);
  const dh = new Float32Array(n);
  const kk = new Float32Array(n);
  const tal = new Float32Array(n);
  const mask = o.mask, pOff = o.pOff, fac = o.fac, ac = o.ac;
  const colK = o.colK, colT = o.colT;
  const facPow = o.facPow ?? 1.5, facT = o.facT ?? 1.0;

  const NB = 1 << 16, E0 = -800, ERANGE = 8000;
  const invW = NB / ERANGE;
  const head = new Int32Array(NB), next = new Int32Array(n), visited = new Uint8Array(n);
  const EPS = 1e-4 * dx;

  function flood() {
    head.fill(-1); visited.fill(0);
    let cur = 0, k = 0;
    const push = (i, e) => {
      let b = ((e - E0) * invW) | 0;
      if (b < cur) b = cur; else if (b >= NB) b = NB - 1;
      next[i] = head[b]; head[b] = i;
    };
    for (let i = 0; i < n; i++) {
      const x = i % N;
      if (i < N || i >= n - N || x === 0 || x === N - 1) { visited[i] = 1; push(i, h[i]); }
    }
    const D = 1.4142135623730951;
    while (k < n) {
      while (head[cur] === -1) cur++;
      const i = head[cur]; head[cur] = next[i];
      order[k++] = i;
      const x = i % N, y = (i - x) / N;
      const fi = h[i];
      if (x > 0) { const j = i - 1; if (!visited[j]) { visited[j] = 1; const f = fi + EPS; if (h[j] < f) h[j] = f; push(j, h[j]); } }
      if (x < N - 1) { const j = i + 1; if (!visited[j]) { visited[j] = 1; const f = fi + EPS; if (h[j] < f) h[j] = f; push(j, h[j]); } }
      if (y > 0) { const j = i - N; if (!visited[j]) { visited[j] = 1; const f = fi + EPS; if (h[j] < f) h[j] = f; push(j, h[j]); } }
      if (y < N - 1) { const j = i + N; if (!visited[j]) { visited[j] = 1; const f = fi + EPS; if (h[j] < f) h[j] = f; push(j, h[j]); } }
      if (x > 0 && y > 0) { const j = i - N - 1; if (!visited[j]) { visited[j] = 1; const f = fi + EPS * D; if (h[j] < f) h[j] = f; push(j, h[j]); } }
      if (x < N - 1 && y > 0) { const j = i - N + 1; if (!visited[j]) { visited[j] = 1; const f = fi + EPS * D; if (h[j] < f) h[j] = f; push(j, h[j]); } }
      if (x > 0 && y < N - 1) { const j = i + N - 1; if (!visited[j]) { visited[j] = 1; const f = fi + EPS * D; if (h[j] < f) h[j] = f; push(j, h[j]); } }
      if (x < N - 1 && y < N - 1) { const j = i + N + 1; if (!visited[j]) { visited[j] = 1; const f = fi + EPS * D; if (h[j] < f) h[j] = f; push(j, h[j]); } }
    }
  }

  // Receiver selection: steepest descent (D8) with a smooth multiplicative jitter of the
  // neighbour slopes. Pure D8 quantises flow to eight directions and gives unnaturally straight,
  // grid-aligned flow lines; the jitter (fixed in space, ~8 cells wide) lets the paths wander
  // where two directions are nearly equally steep, while well-defined channels still route
  // coherently. The jitter is relative, so it acts the same on gentle valley floors and steep slopes.
  const pert = new Float32Array(n);
  if (o.noise) {
    const wl = 24 * dx, half = (N * dx) / 2;
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
      pert[j * N + i] = 1 + 0.4 * o.noise.n2((-half + (i + 0.5) * dx) / wl, (-half + (j + 0.5) * dx) / wl);
    }
  }
  function route() {
    const S2 = 0.7071067811865476, D = 1.4142135623730951;
    for (let i = 0; i < n; i++) {
      const x = i % N, y = (i - x) / N;
      if (x === 0 || y === 0 || x === N - 1 || y === N - 1) { recv[i] = -1; rdist[i] = 1; continue; }
      const hi = h[i];
      let best = -1, bs = 0, bd = 1, d;
      d = (hi - h[i - 1]) * pert[i - 1]; if (d > bs) { bs = d; best = i - 1; bd = 1; }
      d = (hi - h[i + 1]) * pert[i + 1]; if (d > bs) { bs = d; best = i + 1; bd = 1; }
      d = (hi - h[i - N]) * pert[i - N]; if (d > bs) { bs = d; best = i - N; bd = 1; }
      d = (hi - h[i + N]) * pert[i + N]; if (d > bs) { bs = d; best = i + N; bd = 1; }
      d = (hi - h[i - N - 1]) * pert[i - N - 1] * S2; if (d > bs) { bs = d; best = i - N - 1; bd = D; }
      d = (hi - h[i - N + 1]) * pert[i - N + 1] * S2; if (d > bs) { bs = d; best = i - N + 1; bd = D; }
      d = (hi - h[i + N - 1]) * pert[i + N - 1] * S2; if (d > bs) { bs = d; best = i + N - 1; bd = D; }
      d = (hi - h[i + N + 1]) * pert[i + N + 1] * S2; if (d > bs) { bs = d; best = i + N + 1; bd = D; }
      recv[i] = best; rdist[i] = bd;
    }
  }

  // topological order, outlets first (stack traversal of the receiver tree)
  function buildOrder() {
    firstDonor.fill(-1);
    for (let i = 0; i < n; i++) {
      const r = recv[i];
      if (r >= 0) { nextDonor[i] = firstDonor[r]; firstDonor[r] = i; }
    }
    let sp = 0, k = 0;
    for (let i = 0; i < n; i++) if (recv[i] < 0) stack[sp++] = i;
    while (sp > 0) {
      const i = stack[--sp];
      order[k++] = i;
      for (let d = firstDonor[i]; d >= 0; d = nextDonor[d]) stack[sp++] = d;
    }
    if (k !== n) throw new Error('routing order incomplete: ' + k + '/' + n);
  }

  function accumulate() {
    const a0 = dx * dx;
    for (let i = 0; i < n; i++) area[i] = a0;
    for (let k = n - 1; k >= 0; k--) {
      const i = order[k], r = recv[i];
      if (r >= 0) area[r] += area[i];
    }
  }

  function step(u) {
    const invDS = COL_N / S_RANGE;
    for (let i = 0; i < n; i++) {
      let idx = ((h[i] - pOff[i]) * invDS) | 0;
      if (idx < 0) idx = 0; else if (idx >= COL_N) idx = COL_N - 1;
      const f = fac[i];
      kk[i] = o.kk0 * colK[idx] / Math.pow(f, facPow);
      tal[i] = colT[idx] * f * facT;
    }
    accumulate();
    for (let k = 0; k < n; k++) {
      const i = order[k], r = recv[i];
      if (r < 0) continue;
      const m = mask[i];
      if (m >= 0.999) continue;
      const am = area[i] - ac[i];
      const c = am > 0 ? (kk[i] * Math.sqrt(am) * (1 - m)) / rdist[i] : 0;
      h[i] = (h[i] + u * (1 - m) + c * h[r]) / (1 + c);
    }
  }

  // Threshold-slope limiter along the drainage tree, swept receivers-first: no cell may stand
  // more than its talus height above its receiver, so hillslopes sit exactly at the talus angle
  // of the rock they are cut in (cliffs in resistant beds, ledges and slopes in weak ones).
  // Material removed by the limiter is treated as exported by the channel network.
  function clampSlopes() {
    for (let k = 0; k < n; k++) {
      const i = order[k], r = recv[i];
      if (r < 0 || mask[i] >= 0.999) continue;
      // hillslopes sit at the talus angle of their rock; channel heads may be somewhat steeper
      const lim = h[r] + tal[i] * (area[i] < ac[i] ? 1 : 1.6) * dx * rdist[i];
      if (h[i] > lim) h[i] = lim;
    }
  }

  function smooth(iters, k) {
    for (let it = 0; it < iters; it++) {
      dh.fill(0);
      for (let y = 1; y < N - 1; y++) {
        for (let x = 1; x < N - 1; x++) {
          const i = y * N + x;
          if (mask[i] >= 0.999) continue;
          dh[i] = k * (h[i - 1] + h[i + 1] + h[i - N] + h[i + N] - 4 * h[i]);
        }
      }
      for (let i = 0; i < n; i++) h[i] += dh[i];
    }
  }

  function run(iters, u, floodEvery, onIter) {
    for (let it = 0; it < iters; it++) {
      if (it % floodEvery === 0) { flood(); route(); buildOrder(); }
      step(u);
      clampSlopes();
      if (onIter) onIter(it);
    }
  }

  return { h, area, recv, order, mask, flood, route, buildOrder, accumulate, step, clampSlopes, smooth, run };
}
