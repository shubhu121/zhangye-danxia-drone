// Offline preview of the fine-scale drainage network (hollows, gullies, rills): runs the generator
// and the detail pass in Node and writes shaded-relief maps of the dissected terrain.
//   node tools/preview_detail.mjs [nearN=2048] [farN=384] [N2=2*nearN] [--nocache]
import fs from 'node:fs';
import { generateWorld } from '../src/terrain/generate.js';
import { deriveGullies, DEPTH_PACK } from '../src/terrain/detail.js';
import { writePNG } from './png.mjs';

const nearN = +(process.argv[2] || 2048), farN = +(process.argv[3] || 384), N2 = +(process.argv[4] || nearN * 2);
const noCache = process.argv.includes('--nocache');
const dir = '.cache';
fs.mkdirSync(dir, { recursive: true });
const files = [`${dir}/near_${nearN}_h.f32`, `${dir}/near_${nearN}_mask.f32`, `${dir}/near_${nearN}_sed.f32`];
let near;
if (!noCache && files.every((f) => fs.existsSync(f))) {
  const load = (f) => { const b = fs.readFileSync(f); return new Float32Array(b.buffer, b.byteOffset, b.byteLength / 4); };
  near = { N: nearN, size: 24000, dx: 24000 / nearN, h: load(files[0]), mask: load(files[1]), sediment: load(files[2]) };
  console.log('loaded cached near field');
} else {
  const t0 = performance.now();
  const world = generateWorld({ nearN, farN }, () => {});
  near = world.near;
  console.log('world', ((performance.now() - t0) / 1000).toFixed(1), 's');
  fs.writeFileSync(files[0], Buffer.from(near.h.buffer, near.h.byteOffset, near.h.byteLength));
  fs.writeFileSync(files[1], Buffer.from(near.mask.buffer, near.mask.byteOffset, near.mask.byteLength));
  fs.writeFileSync(files[2], Buffer.from(near.sediment.buffer, near.sediment.byteOffset, near.sediment.byteLength));
}
const t1 = performance.now();
const g = deriveGullies(near, { N2 });
console.log('gullies', ((performance.now() - t1) / 1000).toFixed(1), 's', JSON.stringify(g.log.map((l) => [l[0], Math.round(l[1])])));
let dmax = 0, dsum = 0, cnt = 0;
for (let i = 0; i < g.depth.length; i++) { const v = g.depth[i]; if (v > dmax) dmax = v; if (v > 0.2) { dsum += v; cnt++; } }
console.log('max depth', dmax.toFixed(1), 'mean channel depth', (dsum / Math.max(1, cnt)).toFixed(2), 'channel fraction', (cnt / g.depth.length).toFixed(3));

const bs = (v) => { const a = 1 - v, b = 2 - v, c = 3 - v, d = 4 - v; const sa = a * a * a, sb = b * b * b, sc = c * c * c, sd = d * d * d; const x = sa, y = sb - 4 * sa, z = sc - 4 * sb + 6 * sa, w = 6 - x - y - z; return [x / 6, y / 6, z / 6, w / 6]; };
const { N, size, h } = near, half = size / 2;
function baseAt(x, z) {
  const st = (x + half) / size * N - 0.5, tz = (z + half) / size * N - 0.5;
  const ix = Math.floor(st), iz = Math.floor(tz), wx = bs(st - ix), wy = bs(tz - iz);
  let s = 0;
  for (let j = 0; j < 4; j++) {
    const r = Math.min(N - 1, Math.max(0, iz + j - 1)) * N;
    let v = 0;
    for (let i = 0; i < 4; i++) v += wx[i] * h[r + Math.min(N - 1, Math.max(0, ix + i - 1))];
    s += wy[j] * v;
  }
  return s;
}
function gullyAt(x, z) {
  const G = g.N, gd = g.data;
  let gx = (x + half) / g.dx - 0.5, gz = (z + half) / g.dx - 0.5;
  gx = Math.min(G - 1.001, Math.max(0, gx)); gz = Math.min(G - 1.001, Math.max(0, gz));
  const jx = gx | 0, jz = gz | 0, ux = gx - jx, uz = gz - jz, j = (jz * G + jx) * 4;
  const a = gd[j], b = gd[j + 4], c = gd[j + G * 4], d = gd[j + G * 4 + 4];
  return (a + (b - a) * ux + (c - a) * uz + (a - b - c + d) * ux * uz) / 255 * DEPTH_PACK;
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
    grid[j * GW + i] = baseAt(x, z) - (withDepth ? gullyAt(x, z) : 0);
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

render(-3500, 2500, 1500, 5500, 1000, 'shots/g_hero.png', 15);
render(-900, 900, 2900, 4100, 1000, 'shots/g_close.png', 15);
render(-900, 900, 2900, 4100, 1000, 'shots/g_close_base.png', 15, false);
render(-250, 250, 3300, 3700, 1000, 'shots/g_rill.png', 15);
{
  const G = g.N, x0 = -900, x1 = 900, z0 = 2900, z1 = 4100, W = 1000, Hh = Math.round((z1 - z0) / (x1 - x0) * W);
  const rgb = new Uint8Array(W * Hh * 3);
  for (let j = 0; j < Hh; j++) for (let i = 0; i < W; i++) {
    const gx = Math.min(G - 1, Math.max(0, Math.round((x0 + (i + 0.5) * (x1 - x0) / W + half) / g.dx - 0.5)));
    const gz = Math.min(G - 1, Math.max(0, Math.round((z0 + (j + 0.5) * (z1 - z0) / Hh + half) / g.dx - 0.5)));
    const v = g.depth[gz * G + gx], a = g.data[(gz * G + gx) * 4 + 3], k = (j * W + i) * 3;
    rgb[k] = Math.min(255, v / 12 * 255); rgb[k + 1] = a; rgb[k + 2] = 40;
  }
  writePNG('shots/g_depth.png', W, Hh, rgb);
  console.log('wrote shots/g_depth.png');
}
