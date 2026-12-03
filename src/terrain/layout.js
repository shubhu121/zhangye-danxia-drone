// World layout: the hand-designed macro geography of the flight area (trunk valleys, the hero
// formation, the gorge, the basin) plus the large-scale plateau surface. Everything else is
// produced by the erosion model. Units are metres; +x = east, +z = south, +y = up.
import { createNoise, smoothstep, clamp } from '../core/noise.js';

export const NEAR = { N: 2048, size: 24000 };
export const FAR = { N: 768, size: 96000 };

class Poly {
  constructor(pts) {
    this.x = pts.map((p) => p[0]);
    this.z = pts.map((p) => p[1]);
    this.e = pts.map((p) => p[2] || 0);
    this.n = pts.length;
    let x0 = 1e30, x1 = -1e30, z0 = 1e30, z1 = -1e30;
    for (const p of pts) {
      x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]);
      z0 = Math.min(z0, p[1]); z1 = Math.max(z1, p[1]);
    }
    this.bb = [x0, x1, z0, z1];
  }
  // distance to the polyline + interpolated elevation at the closest point
  eval(x, z, out) {
    let best = 1e30, be = 0;
    for (let i = 0; i < this.n - 1; i++) {
      const ax = this.x[i], az = this.z[i];
      const vx = this.x[i + 1] - ax, vz = this.z[i + 1] - az;
      let t = ((x - ax) * vx + (z - az) * vz) / (vx * vx + vz * vz);
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const dx = x - (ax + t * vx), dz = z - (az + t * vz);
      const d2 = dx * dx + dz * dz;
      if (d2 < best) { best = d2; be = this.e[i] + t * (this.e[i + 1] - this.e[i]); }
    }
    out.d = Math.sqrt(best); out.e = be;
  }
}

export function createLayout(seed = 1) {
  const n = createNoise(seed + 7);
  const tmp = { d: 0, e: 0 };

  // Trunk valleys (fixed base level). wf = half width of the flat floor, ws = width of the side slope.
  const valleys = [
    { // V1: the vast open valley of the establishing shot, running west
      name: 'V1', wf: 520, ws: 1300, mw: 500,
      pts: [[48000, 5600], [40000, 6150], [32000, 5500], [24000, 6250], [18000, 5700], [12000, 6050], [9000, 5550], [6000, 5800],
        [3000, 5450], [0, 5300], [-3000, 5600], [-6000, 5250], [-9000, 5500], [-12000, 4900], [-18000, 5450], [-24000, 5400],
        [-32000, 4900], [-40000, 5500], [-48000, 5000]].map((p) => [p[0], p[1], -80 + ((p[0] + 48000) / 96000) * 200]),
    },
    { // V2: the gorge through the hero ridge
      name: 'V2', wf: 90, ws: 700, mw: 90, gorge: true,
      pts: [[-2300, 4500, 10], [-2250, 3800, 22], [-2400, 3000, 40], [-2300, 2200, 58], [-2350, 1700, 72]],
    },
    { // far-field trunk valleys
      name: 'V3', wf: 1500, ws: 2600, mw: 1475,
      pts: [[48000, -20000], [40000, -22500], [32000, -19500], [24000, -22000], [16000, -19000], [8000, -21500], [0, -19500],
        [-8000, -22500], [-16000, -19500], [-24000, -22000], [-32000, -18500], [-40000, -21500], [-48000, -19000]]
        .map((p) => [p[0], p[1], ((p[0] + 48000) / 96000) * 200]),
    },
    {
      name: 'V4', wf: 1200, ws: 2200, mw: 1175,
      pts: [[26500, 48000], [28500, 40000], [25500, 32000], [28000, 24000], [25000, 16000], [27500, 8000], [25000, 0],
        [27000, -8000], [24500, -16000], [28000, -24000], [25500, -32000], [28500, -40000], [26500, -48000]]
        .map((p) => [p[0], p[1], 60 - (p[1] / 48000) * 110]),
    },
  ];
  for (const v of valleys) {
    v.poly = new Poly(v.pts);
    const b = v.poly.bb, m = v.wf + v.ws + 200;
    v.box = [b[0] - m, b[1] + m, b[2] - m, b[3] + m];
  }
  const gorge = valleys[1].poly;

  // Designed ridges (seed the drainage; the resistant strata keep them standing).
  const ridges = [
    // The designed ridges only seed the drainage; the resistant strata keep them standing.
    { amp: 110, sigma: 650, pts: [[-2000, 3000], [600, 2950], [3400, 3050]] },      // M1 hero formation
    { amp: 100, sigma: 600, pts: [[-5600, 3050], [-3900, 2950], [-2700, 3000]] },  // M2 west of the gorge
    { amp: 120, sigma: 700, pts: [[-6500, -3000], [-3500, -3150], [-500, -2950], [2400, -3100]] }, // north rim
    { amp: 100, sigma: 600, pts: [[1000, 2300], [1400, 0], [1100, -2300]] },        // east rim
    { amp: 100, sigma: 600, pts: [[-5000, 2200], [-5400, 0], [-5100, -2300]] },     // west rim
  ];
  for (const r of ridges) {
    r.poly = new Poly(r.pts);
    const b = r.poly.bb, m = r.sigma * 3.5;
    r.box = [b[0] - m, b[1] + m, b[2] - m, b[3] + m];
  }

  // The basin the gorge opens into.
  const basins = [
    { cx: -2400, cz: 100, rx: 2300, rz: 2100, elev: (x, z) => 75 + (z > 100 ? -0.003 * (z - 100) : 0.001 * (100 - z)) },
  ];

  // Base surface: plateau + designed ridges, then the valleys and basins are cut in.
  function evalBase(x, z, out) {
    let h = 400 + 55 * n.fbm(x / 9000, z / 9000, 3) + 240 * n.n2(x / 30000 + 1.7, z / 30000 + 9.2);
    h += clamp(-0.008 * z, -150, 150);
    // Ridge skeleton: a ridged multifractal gives a hierarchical network of ranges and spurs,
    // so the drainage organises into trees instead of parallel rills on the slopes.
    h += 150 * (n.ridged(x / 6500 + 3.1, z / 6500 - 7.7, 4, 2.1, 0.5) - 0.5);
    // Distant ranges: a high range rises far above the colourful hills ahead of the route (west
    // and north-west), a lower one closes the horizon to the north. Both start beyond the near field.
    const qs = -x - 0.45 * z, qn = -z - 0.1 * x;
    h += 2300 * smoothstep(13500, 29000, qs) * (0.5 + 0.5 * n.ridged(x / 11000 + 1.3, z / 11000 - 2.9, 4, 2.0, 0.5))
      * (0.72 + 0.28 * n.n2(x / 8000 + 7.7, z / 8000 - 3.1));
    h += 1250 * smoothstep(24000, 42000, qn) * (0.7 + 0.3 * n.ridged(x / 14000 - 5.1, z / 14000 + 0.7, 3, 2.0, 0.5));
    for (const r of ridges) {
      if (x < r.box[0] || x > r.box[1] || z < r.box[2] || z > r.box[3]) continue;
      r.poly.eval(x, z, tmp);
      h += r.amp * Math.exp(-(tmp.d * tmp.d) / (2 * r.sigma * r.sigma));
    }
    let mask = 0;
    for (const b of basins) {
      const q = ((x - b.cx) / b.rx) ** 2 + ((z - b.cz) / b.rz) ** 2;
      if (q > 2.6) continue;
      // irregular outline: perturb the normalised radius
      const r = Math.sqrt(q) * (1 + 0.2 * n.n2(x / 1500 + 3.3, z / 1500 - 1.2)) + 0.05 * n.n2(x / 480 + 9.1, z / 480 + 2.6);
      const e = b.elev(x, z) + 14 * Math.min(1, r * r);       // gently concave floor
      const t = smoothstep(0.8, 1.3, r);
      h = e + (h - e) * t;
      mask = Math.max(mask, 1 - smoothstep(0.8, 1.0, r));
    }
    for (const v of valleys) {
      if (x < v.box[0] || x > v.box[1] || z < v.box[2] || z > v.box[3]) continue;
      v.poly.eval(x, z, tmp);
      const d = tmp.d + (v.gorge ? 0 : 260 * n.n2(x / 700 + 13.1, z / 700 - 4.2) + 90 * n.n2(x / 230 + 5.3, z / 230 + 8.8));
      if (d < v.wf + v.ws) {
        const t = smoothstep(v.wf, v.wf + v.ws, d);
        // floors are gently concave: a few metres higher at the edges than along the axis
        const e = tmp.e + (v.gorge ? 0 : 10 * Math.min(1, (d / v.wf) * (d / v.wf)));
        h = e + (h - e) * t;
      }
      if (d < v.mw + 150) mask = Math.max(mask, 1 - smoothstep(v.mw, v.mw + 150, d));
    }
    out.h = h; out.mask = mask;
  }

  // The gorge is narrower than the coarse first-stage grid, so it is cut explicitly at full
  // resolution: returns the blend factor (0 on the floor, 1 outside the gorge) and floor elevation.
  const gv = valleys[1];
  function gorgeCarve(x, z, out) {
    if (x < gv.box[0] || x > gv.box[1] || z < gv.box[2] || z > gv.box[3]) { out.t = 1; out.e = 0; return; }
    gorge.eval(x, z, tmp);
    out.e = tmp.e;
    out.t = smoothstep(gv.wf, gv.wf + gv.ws, tmp.d);
  }

  // Lateral rock-strength variation (facies): >1 = massive, cliff-forming; <1 = thinly bedded.
  function facies(x, z) {
    let f = 1 + 0.22 * n.n2(x / 2600 + 5.1, z / 2600 - 3.3);
    gorge.eval(x, z, tmp);
    if (tmp.d < 1600) f += 0.35 * Math.exp(-(tmp.d * tmp.d) / (2 * 420 * 420));
    return f;
  }

  // Channel-head drainage area: sets hillslope length (and therefore ridge height).
  function ac(x, z) {
    return 2.0e5 * Math.pow(2, 0.5 * n.n2(x / 3400 - 8.2, z / 3400 + 4.4));
  }

  return { evalBase, gorgeCarve, facies, ac, valleys, ridges, basins };
}
