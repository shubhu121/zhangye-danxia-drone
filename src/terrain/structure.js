// Geological structure: the stratigraphic coordinate field P(x,z) (regional dip + folds) and the
// stratigraphic column (beds with colour, hardness and talus angle). The same column drives the
// erosion model on the CPU and the colour bands in the fragment shader.
import { createNoise, clamp } from '../core/noise.js';

export const S_MIN = -2500;      // stratigraphic level at the bottom of the column (m)
export const S_RANGE = 7000;     // thickness represented by the column (m)
export const COL_N = 8192;       // column texels
export const P_N = 1024;         // structure grid resolution
export const P_SIZE = 96000;     // structure grid extent (m), centred on the origin

// Colour families (sRGB 0-255), calibrated against aerial photographs of Zhangye Danxia:
// iron-oxide reds and oranges dominate, with cream sandstone, ochre, brown, and thinner
// grey-green and purple-grey mudstone bands.
const HUES = {
  red:    { w: 0.24, res: 0.25, cols: [[150, 62, 44], [166, 70, 47], [134, 55, 42], [176, 84, 52]] },
  orange: { w: 0.20, res: 0.50, cols: [[196, 104, 52], [206, 120, 58], [186, 94, 50], [212, 132, 68]] },
  ochre:  { w: 0.14, res: 0.65, cols: [[206, 158, 82], [214, 172, 98], [194, 142, 70], [222, 184, 116]] },
  cream:  { w: 0.12, res: 0.85, cols: [[224, 204, 172], [230, 214, 188], [212, 190, 156], [236, 224, 202]] },
  brown:  { w: 0.10, res: 0.40, cols: [[124, 84, 58], [106, 72, 52], [140, 98, 66], [114, 78, 56]] },
  purple: { w: 0.08, res: 0.20, cols: [[120, 90, 102], [108, 84, 98], [132, 104, 112], [100, 78, 92]] },
  green:  { w: 0.07, res: 0.30, cols: [[128, 134, 106], [140, 144, 116], [114, 122, 100], [148, 150, 124]] },
  maroon: { w: 0.05, res: 0.15, cols: [[108, 46, 40], [120, 52, 44], [98, 42, 38]] },
};
const HUE_KEYS = Object.keys(HUES);

export function createStructure(seed = 1) {
  const n = createNoise(seed + 101);

  // Elevation of the reference bed: the stratigraphic level exposed at a point is s = y - P(x,z).
  function P(x, z) {
    const zp = z * 0.9659 + x * 0.2588;                         // coordinate along the dip direction
    let p = 1600 * Math.sin((zp + 6000) / 10000);              // broad regional fold, 6-9 deg dip
    p += 260 * n.gauss2(x - 600, z - 2950, 3800, 1700);        // anticline under the hero formation
    p -= 240 * n.gauss2(x + 2400, z - 100, 2600, 2400);        // syncline under the basin
    p += 190 * n.fbm(x / 4300 + 11.3, z / 4300 - 7.1, 2);      // mesoscale folds: ridges rise and
    p += 40 * n.fbm(x / 1500 - 4.7, z / 1500 + 8.9, 2);       // fall along strike, outcrops wander
    p += 120 * n.n2(x / 21000 + 1.7, z / 21000 + 9.2);         // long-wavelength undulation
    return p;
  }

  const pgrid = new Float32Array(P_N * P_N);
  const half = P_SIZE / 2, cell = P_SIZE / P_N;
  for (let j = 0; j < P_N; j++) {
    const z = -half + (j + 0.5) * cell;
    for (let i = 0; i < P_N; i++) pgrid[j * P_N + i] = P(-half + (i + 0.5) * cell, z);
  }
  function sampleP(x, z) {
    let fx = (x + half) / cell - 0.5, fz = (z + half) / cell - 0.5;
    fx = clamp(fx, 0, P_N - 1.001); fz = clamp(fz, 0, P_N - 1.001);
    const ix = fx | 0, iz = fz | 0, tx = fx - ix, tz = fz - iz;
    const i = iz * P_N + ix;
    const a = pgrid[i], b = pgrid[i + 1], c = pgrid[i + P_N], d = pgrid[i + P_N + 1];
    return a + (b - a) * tx + (c - a) * tz + (a - b - c + d) * tx * tz;
  }

  // ---- stratigraphic column -------------------------------------------------------------
  const rnd = n.rnd;
  const gauss = () => { let u = 0, v = 0; while (u === 0) u = rnd(); v = rnd(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(6.2831853 * v); };
  const pickHue = () => {
    let r = rnd(), acc = 0;
    for (const k of HUE_KEYS) { acc += HUES[k].w; if (r <= acc) return k; }
    return 'red';
  };

  // Major resistant units sit at the stratigraphic levels that crop out along the designed big
  // ridges (hero formation, north rim, the ridge west of the gorge). The structure, not a painted
  // bump, is what holds those ridges up: the erosion model leaves resistant rock standing.
  const majors = [[600, 2950, 600, 170], [-3500, -3150, 640, 180], [-3900, 2950, 560, 150], [1300, 0, 520, 140]]
    .map(([x, z, h, t]) => { const s = h - sampleP(x, z); return { s0: s - t / 2, s1: s + t / 2, hue: pickHue(), major: true }; })
    .sort((a, b) => a.s0 - b.s0);
  const sGorgeFloor = 40 - sampleP(-2300, 3000);
  const sGorgeRim = 650 - sampleP(-2300, 3000);

  const forms = [];
  const fillRandom = (a, b) => {
    let s = a;
    while (s < b - 1) {
      let t = Math.exp(Math.log(260) + 0.5 * gauss());
      t = clamp(t, 110, 520);
      if (b - (s + t) < 60) t = b - s;
      forms.push({ s0: s, s1: s + t, hue: pickHue(), pRes: 0.45 + 0.2 * rnd() });
      s += t;
    }
  };
  let cur = S_MIN;
  for (const f of majors) { fillRandom(cur, f.s0); forms.push(f); cur = f.s1; }
  fillRandom(cur, S_MIN + S_RANGE);
  forms.sort((a, b) => a.s0 - b.s0);

  const kRaw = new Float32Array(COL_N), tRaw = new Float32Array(COL_N);
  const rgb = new Uint8Array(COL_N * 3);
  const bedId = new Uint16Array(COL_N);
  const beds = [];
  const ds = S_RANGE / COL_N;
  for (const f of forms) {
    let s = f.s0, prevRes = f.major ? true : f.pRes > 0.5;
    while (s < f.s1 - 1e-6) {
      // bed thickness: thick resistant beds, thinner weak beds, thin partings inside major units
      let bt = f.major
        ? (prevRes ? Math.exp(Math.log(55) + 0.45 * gauss()) : Math.exp(Math.log(9) + 0.5 * gauss()))
        : (prevRes ? Math.exp(Math.log(45) + 0.5 * gauss()) : Math.exp(Math.log(28) + 0.5 * gauss()));
      bt = clamp(bt, f.major ? (prevRes ? 25 : 4) : 10, f.major ? (prevRes ? 95 : 18) : (prevRes ? 110 : 80));
      if (f.s1 - (s + bt) < (f.major ? 4 : 10)) bt = f.s1 - s;
      // bed type with persistence
      const p = f.major ? (prevRes ? 0.86 : 0.2) : (prevRes ? f.pRes + 0.25 : f.pRes - 0.15);
      const res = rnd() < p;
      prevRes = res;
      // colour
      let hue = f.hue;
      if (rnd() < 0.12) hue = HUE_KEYS[(rnd() * HUE_KEYS.length) | 0];
      if (f.major && res) hue = ['cream', 'ochre', 'orange', 'cream', 'red', 'ochre'][(rnd() * 6) | 0];
      const cols = HUES[hue].cols;
      const c = cols[(rnd() * cols.length) | 0];
      const v = 0.9 + 0.2 * rnd();
      const j = () => (rnd() - 0.5) * 10;
      const col = [clamp(c[0] * v + j(), 0, 255), clamp(c[1] * v + j(), 0, 255), clamp(c[2] * v + j(), 0, 255)];
      // mechanical properties
      // strong lithologic contrast: resistant beds stand proud as ridges and cliffs, weak beds
      // weather back into slopes and valleys
      const K = res ? (f.major ? 0.55 + 0.15 * rnd() : 0.6 + 0.2 * rnd()) : 1.0 + 0.4 * rnd();
      // talus angles differ only slightly between beds: strong contrasts would terrace every
      // hillslope into contour-parallel benches; the fine ledges come from the shader instead
      const T = res ? (f.major ? 0.5 + 0.04 * rnd() : 0.48 + 0.05 * rnd()) : 0.45 + 0.05 * rnd();
      const id = beds.length;
      beds.push({ s0: s, s1: s + bt, res, col, hue });
      let i0 = Math.floor((s - S_MIN) / ds), i1 = Math.ceil((s + bt - S_MIN) / ds);
      if (i1 <= i0) i1 = i0 + 1;
      for (let i = Math.max(0, i0); i < Math.min(COL_N, i1); i++) {
        kRaw[i] = K; tRaw[i] = T; bedId[i] = id;
        rgb[i * 3] = col[0]; rgb[i * 3 + 1] = col[1]; rgb[i * 3 + 2] = col[2];
      }
      s += bt;
    }
  }

  // Effective properties for the erosion model: box-filtered over ±30 m, so that only the thick
  // units shape the relief. Thin beds leave the height field smooth (no cell-scale benches); they
  // show up as fine ledges in the shader instead.
  const kEff = new Float32Array(COL_N), tEff = new Float32Array(COL_N);
  const W = Math.round(30 / ds);
  {
    const preK = new Float64Array(COL_N + 1), preT = new Float64Array(COL_N + 1);
    for (let i = 0; i < COL_N; i++) { preK[i + 1] = preK[i] + kRaw[i]; preT[i + 1] = preT[i] + tRaw[i]; }
    for (let i = 0; i < COL_N; i++) {
      const a = Math.max(0, i - W), b = Math.min(COL_N, i + W + 1);
      kEff[i] = (preK[b] - preK[a]) / (b - a);
      tEff[i] = (preT[b] - preT[a]) / (b - a);
    }
  }

  // Fine filter (±1.5 m) for the geometric ledge profile used by the shader: sharp steps.
  const kFine = new Float32Array(COL_N);
  {
    const pre = new Float64Array(COL_N + 1);
    for (let i = 0; i < COL_N; i++) pre[i + 1] = pre[i] + kRaw[i];
    const W2 = Math.max(1, Math.round(1.5 / ds));
    for (let i = 0; i < COL_N; i++) {
      const a = Math.max(0, i - W2), b = Math.min(COL_N, i + W2 + 1);
      kFine[i] = (pre[b] - pre[a]) / (b - a);
    }
  }

  return { pgrid, sampleP, noise: n, column: { rgb, bedId, kEff, kFine, tEff, beds, forms }, sGorgeFloor, sGorgeRim };
}
