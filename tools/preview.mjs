// Offline terrain preview: runs the generator in Node and writes shaded-relief maps with the
// stratigraphic colours, so the geomorphology can be iterated on without a browser.
//   node tools/preview.mjs [nearN=1024] [farN=384]
import { generateWorld } from '../src/terrain/generate.js';
import { S_MIN, S_RANGE, COL_N } from '../src/terrain/structure.js';
import { writePNG } from './png.mjs';

const nearN = +(process.argv[2] || 1024), farN = +(process.argv[3] || 384);
const t0 = performance.now();
let last = t0;
const world = generateWorld({ nearN, farN }, (stage, p) => {
  if (p === 0 || p === 1) { const t = performance.now(); console.log(`[${stage}] done in ${(t - last).toFixed(0)} ms`); last = t; }
});
console.log('total', ((performance.now() - t0) / 1000).toFixed(2), 's');

const { near, far, structure } = world;
const col = structure.column;
for (const f of [near, far]) {
  let mn = 1e9, mx = -1e9;
  for (let i = 0; i < f.h.length; i++) { const v = f.h[i]; if (v < mn) mn = v; if (v > mx) mx = v; }
  console.log(f.N, 'elev range', mn.toFixed(1), mx.toFixed(1));
}

function sunDir(azDeg, elDeg) {
  const az = azDeg * Math.PI / 180, el = elDeg * Math.PI / 180;
  return [Math.sin(az) * Math.cos(el), Math.sin(el), -Math.cos(az) * Math.cos(el)];
}

function render(f, x0, x1, z0, z1, W, file, sun = sunDir(235, 15)) {
  const { N, dx, size, h } = f, half = size / 2;
  const sx = (x1 - x0) / W, sz = (z1 - z0) / W;
  const H = Math.round((z1 - z0) / sx);
  const rgb = new Uint8Array(W * H * 3);
  const hs = (x, z) => {
    let fx = (x + half) / dx - 0.5, fz = (z + half) / dx - 0.5;
    fx = Math.min(N - 1.001, Math.max(0, fx)); fz = Math.min(N - 1.001, Math.max(0, fz));
    const ix = fx | 0, iz = fz | 0, tx = fx - ix, tz = fz - iz, i = iz * N + ix;
    const a = h[i], b = h[i + 1], c = h[i + N], d = h[i + N + 1];
    return a + (b - a) * tx + (c - a) * tz + (a - b - c + d) * tx * tz;
  };
  for (let j = 0; j < H; j++) {
    for (let i = 0; i < W; i++) {
      const x = x0 + (i + 0.5) * sx, z = z0 + (j + 0.5) * sz;
      const e = 0.5 * dx;
      const hx = (hs(x + e, z) - hs(x - e, z)) / (2 * e), hz = (hs(x, z + e) - hs(x, z - e)) / (2 * e);
      const l = Math.hypot(hx, 1, hz);
      const nx = -hx / l, ny = 1 / l, nz = -hz / l;
      const y = hs(x, z);
      // shadow: march towards the sun
      let sh = 1;
      for (let t = dx; t < 9000; t *= 1.22) {
        const px = x + sun[0] * t, pz = z + sun[2] * t, py = y + 0.5 + sun[1] * t;
        if (py > 3000) break;
        if (hs(px, pz) > py) { sh = 0; break; }
      }
      const ndl = Math.max(0, nx * sun[0] + ny * sun[1] + nz * sun[2]);
      const light = 0.22 * (0.5 + 0.5 * ny) + 1.15 * ndl * sh;
      const s = y - structure.sampleP(x, z);
      let idx = ((s - S_MIN) / S_RANGE * COL_N) | 0; idx = Math.min(COL_N - 1, Math.max(0, idx));
      const k = (j * W + i) * 3;
      rgb[k] = Math.min(255, col.rgb[idx * 3] * light);
      rgb[k + 1] = Math.min(255, col.rgb[idx * 3 + 1] * light);
      rgb[k + 2] = Math.min(255, col.rgb[idx * 3 + 2] * light);
    }
  }
  writePNG(file, W, H, rgb);
  console.log('wrote', file, W + 'x' + H);
}

render(near, -12000, 12000, -12000, 12000, 1000, 'shots/terrain_map.png');
render(near, -6000, 6000, -4500, 7500, 1000, 'shots/terrain_zoom.png');
render(far, -48000, 48000, -48000, 48000, 800, 'shots/terrain_far.png');
