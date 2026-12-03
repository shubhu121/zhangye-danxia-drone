// Offline prototype of the flow-aligned dissection (rills, gullies, hollows): line-integral
// convolution of band-pass noise along the downslope direction, shaded as relief. Mirrors the
// shader maths so parameters can be tuned without a browser.
//   node tools/preview_lic.mjs [nearN=2048] [farN=384]
import { generateWorld, deriveMacro } from '../src/terrain/generate.js';
import { createNoise } from '../src/core/noise.js';
import { writePNG } from './png.mjs';

const nearN = +(process.argv[2] || 2048), farN = +(process.argv[3] || 384);
const world = generateWorld({ nearN, farN }, () => {});
const near = world.near;
const macro = deriveMacro(near);
const M = macro.M, cellM = near.size / M, half = near.size / 2;
const low = createNoise(5);

const smooth = (a, b, x) => { let t = (x - a) / (b - a); t = t < 0 ? 0 : t > 1 ? 1 : t; return t * t * (3 - 2 * t); };

// ---- noise tile: band-pass periodic gradient noise (port of the GLSL), value + gradient --------
const TS = 1024;
function pcg(v) {
  let s = (Math.imul(v, 747796405) + 2891336453) >>> 0;
  let w = Math.imul(((s >>> ((s >>> 28) + 4)) ^ s) >>> 0, 277803737) >>> 0;
  return ((w >>> 22) ^ w) >>> 0;
}
function grad2(cx, cy, per) {
  const h = pcg((((cx % per) + per) % per) + pcg((((cy % per) + per) % per)));
  const a = h * (6.2831853 / 4294967296);
  return [Math.cos(a), Math.sin(a)];
}
function pnoise(x, y, per) {
  const ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy;
  const ux = fx * fx * fx * (fx * (fx * 6 - 15) + 10), uy = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
  const g00 = grad2(ix, iy, per), g10 = grad2(ix + 1, iy, per), g01 = grad2(ix, iy + 1, per), g11 = grad2(ix + 1, iy + 1, per);
  const a = g00[0] * fx + g00[1] * fy, b = g10[0] * (fx - 1) + g10[1] * fy;
  const c = g01[0] * fx + g01[1] * (fy - 1), d = g11[0] * (fx - 1) + g11[1] * (fy - 1);
  return (a + (b - a) * ux + (c + (d - c) * ux - (a + (b - a) * ux)) * uy) * 1.6;
}
const nv = new Float32Array(TS * TS);
for (let j = 0; j < TS; j++) for (let i = 0; i < TS; i++) {
  const u = (i + 0.5) / TS, v = (j + 0.5) / TS;
  const s0 = 0.5 * pnoise(u * 96, v * 96, 96) + 0.7 * pnoise(u * 128 + 7.3, v * 128 + 3.1, 128) + 0.5 * pnoise(u * 160 + 1.7, v * 160 + 9.2, 160);
  nv[j * TS + i] = 0.5 + 0.35 * s0;
}

function sampleNoise(u, v) {
  const x = u * TS - 0.5, y = v * TS - 0.5;
  const ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy;
  const x0 = ((ix % TS) + TS) % TS, y0 = ((iy % TS) + TS) % TS, x1 = (x0 + 1) % TS, y1 = (y0 + 1) % TS;
  return (nv[y0 * TS + x0] * (1 - fx) + nv[y0 * TS + x1] * fx) * (1 - fy) + (nv[y1 * TS + x0] * (1 - fx) + nv[y1 * TS + x1] * fx) * fy;
}

const m4 = [0, 0, 0, 0];
function macroAt(x, z) {
  let fx = (x + half) / cellM - 0.5, fz = (z + half) / cellM - 0.5;
  fx = Math.min(M - 1.001, Math.max(0, fx)); fz = Math.min(M - 1.001, Math.max(0, fz));
  const ix = fx | 0, iz = fz | 0, tx = fx - ix, tz = fz - iz, i = iz * M + ix;
  const w00 = (1 - tx) * (1 - tz), w10 = tx * (1 - tz), w01 = (1 - tx) * tz, w11 = tx * tz;
  m4[0] = macro.gx[i] * w00 + macro.gx[i + 1] * w10 + macro.gx[i + M] * w01 + macro.gx[i + M + 1] * w11;
  m4[1] = macro.gz[i] * w00 + macro.gz[i + 1] * w10 + macro.gz[i + M] * w01 + macro.gz[i + M + 1] * w11;
  m4[2] = Math.hypot(m4[0], m4[1]);
  m4[3] = macro.mask[i] * w00 + macro.mask[i + 1] * w10 + macro.mask[i + M] * w01 + macro.mask[i + M + 1] * w11;
  return m4;
}

const OCT = [
  { lam: 7.5, A: 1.2, n: 6 },
  { lam: 30, A: 4.5, n: 6 },
  { lam: 120, A: 12, n: 3 },
];
const KS = +(process.argv[4] || 14);
const stats = OCT.map(() => ({ s: 0, s2: 0, c: 0 }));

function depth(x, z, px) {
  const m = macroAt(x, z), sl = m[2];
  if (sl < 0.09) return 0;
  const il = 1 / sl, dxn = -m[0] * il, dzn = -m[1] * il;
  const sf = smooth(0.09, 0.26, sl) * (1 - smooth(0.05, 0.5, m[3]));
  const vr = 0.55 + 0.45 * smooth(-0.2, 0.3, low.n2(x / 9000 + 1.3, z / 9000 - 4.1));
  const wx = x + 107 * (low.n2(x / 2600 + 7.1, z / 2600 + 2.3) * 0.5), wz = z + 107 * (low.n2(x / 3100 - 3.7, z / 3100 + 8.9) * 0.5);
  let D = 0;
  for (let k = 0; k < OCT.length; k++) {
    const o = OCT[k], fade = 1 - smooth(o.lam / 7, o.lam / 3.5, px);
    if (fade <= 0) continue;
    const inv = 1 / (128 * o.lam), h = 0.5 * o.lam;
    let acc = 0, ws = 0;
    for (let i = -o.n; i <= o.n; i++) {
      const wi = Math.cos(Math.PI * i / (2 * o.n + 2)) ** 2;
      acc += sampleNoise((wx + dxn * h * i) * inv, (wz + dzn * h * i) * inv) * wi; ws += wi;
    }
    const s = (acc / ws - 0.5) * KS;
    stats[k].s += s; stats[k].s2 += s * s; stats[k].c++;
    D += o.A * sf * vr * fade * (1 - Math.min(1, Math.abs(s)));
  }
  return D;
}

function baseAt(x, z) {
  const { N, dx, h } = near;
  let fx = (x + half) / dx - 0.5, fz = (z + half) / dx - 0.5;
  fx = Math.min(N - 1.001, Math.max(0, fx)); fz = Math.min(N - 1.001, Math.max(0, fz));
  const ix = fx | 0, iz = fz | 0, tx = fx - ix, tz = fz - iz, i = iz * N + ix;
  return h[i] + (h[i + 1] - h[i]) * tx + (h[i + N] - h[i]) * tz + (h[i] - h[i + 1] - h[i + N] + h[i + N + 1]) * tx * tz;
}

function sunDir(azDeg, elDeg) {
  const az = azDeg * Math.PI / 180, el = elDeg * Math.PI / 180;
  return [Math.sin(az) * Math.cos(el), Math.sin(el), -Math.cos(az) * Math.cos(el)];
}

function render(x0, x1, z0, z1, W, file, el = 15, withDepth = true) {
  const sun = sunDir(235, el), sx = (x1 - x0) / W, Hh = Math.round((z1 - z0) / sx);
  const GW = W + 2, GH = Hh + 2, grid = new Float32Array(GW * GH);
  for (let j = 0; j < GH; j++) for (let i = 0; i < GW; i++) {
    const x = x0 + (i - 0.5) * sx, z = z0 + (j - 0.5) * sx;
    grid[j * GW + i] = baseAt(x, z) - (withDepth ? depth(x, z, sx) : 0);
  }
  const hs = (i, j) => { i = i < 0 ? 0 : i > GW - 2 ? GW - 2 : i; j = j < 0 ? 0 : j > GH - 2 ? GH - 2 : j; return grid[j * GW + i]; };
  const rgb = new Uint8Array(W * Hh * 3);
  for (let j = 0; j < Hh; j++) {
    for (let i = 0; i < W; i++) {
      const gi = i + 1, gj = j + 1;
      const hx = (hs(gi + 1, gj) - hs(gi - 1, gj)) / (2 * sx), hz = (hs(gi, gj + 1) - hs(gi, gj - 1)) / (2 * sx);
      const l = Math.hypot(hx, 1, hz), nx = -hx / l, ny = 1 / l, nz = -hz / l, y = hs(gi, gj);
      let sh = 1;
      for (let t = sx; t < 4000; t *= 1.2) {
        const py = y + 0.5 + sun[1] * t;
        if (py > 3000) break;
        const ii = gi + sun[0] * t / sx, jj = gj + sun[2] * t / sx;
        if (ii < 0 || jj < 0 || ii > GW - 1 || jj > GH - 1) break;
        const i0 = ii | 0, j0 = jj | 0, fx = ii - i0, fz = jj - j0;
        const v = (hs(i0, j0) * (1 - fx) + hs(i0 + 1, j0) * fx) * (1 - fz) + (hs(i0, j0 + 1) * (1 - fx) + hs(i0 + 1, j0 + 1) * fx) * fz;
        if (v > py) { sh = 0; break; }
      }
      const ndl = Math.max(0, nx * sun[0] + ny * sun[1] + nz * sun[2]);
      const light = 0.25 * (0.5 + 0.5 * ny) + 1.2 * ndl * sh;
      const k = (j * W + i) * 3;
      rgb[k] = Math.min(255, 190 * light); rgb[k + 1] = Math.min(255, 150 * light); rgb[k + 2] = Math.min(255, 120 * light);
    }
  }
  writePNG(file, W, Hh, rgb);
  console.log('wrote', file, W + 'x' + Hh);
}

render(-3500, 2500, 1500, 5500, 1000, 'shots/lic_hero.png', 15);
render(-900, 900, 2900, 4100, 1000, 'shots/lic_close.png', 15);
render(-900, 900, 2900, 4100, 1000, 'shots/lic_close_base.png', 15, false);
render(-250, 250, 3300, 3700, 1000, 'shots/lic_rill.png', 15);
for (let k = 0; k < OCT.length; k++) {
  const st = stats[k], mean = st.s / Math.max(1, st.c);
  console.log('octave', OCT[k].lam, 'mean', mean.toFixed(3), 'std', Math.sqrt(st.s2 / Math.max(1, st.c) - mean * mean).toFixed(3), 'n', st.c);
}
