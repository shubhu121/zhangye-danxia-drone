// Terrain generation worker: runs the landscape evolution model off the main thread and returns
// typed arrays ready to be uploaded as textures.
import { generateWorld, deriveMaps, deriveMacro } from './generate.js';
import { deriveGullies } from './detail.js';
import { COL_N } from './structure.js';

self.onmessage = (e) => {
  const { opts } = e.data;
  const t0 = performance.now();
  const world = generateWorld(opts, (stage, p) => self.postMessage({ type: 'progress', stage, p }));
  const nearMaps = deriveMaps(world.near), farMaps = deriveMaps(world.far);
  const col = world.structure.column;
  // stratigraphic column texture: rgb = bed colour, a = relative hardness
  const column = new Uint8Array(COL_N * 4);
  for (let i = 0; i < COL_N; i++) {
    column[i * 4] = col.rgb[i * 3]; column[i * 4 + 1] = col.rgb[i * 3 + 1]; column[i * 4 + 2] = col.rgb[i * 3 + 2];
    column[i * 4 + 3] = Math.max(0, Math.min(255, (1.5 - col.kEff[i]) * 200));
  }
  // ledge profile along the column: r = protrusion (0..1), g = d(protrusion)/ds (scaled)
  const ds = 7000 / COL_N;
  const ledge = new Uint8Array(COL_N * 4);
  for (let i = 0; i < COL_N; i++) {
    const L = Math.max(0, Math.min(1, (1.3 - col.kFine[i]) / 0.9));
    const a = Math.max(0, i - 1), b = Math.min(COL_N - 1, i + 1);
    const La = Math.max(0, Math.min(1, (1.3 - col.kFine[a]) / 0.9)), Lb = Math.max(0, Math.min(1, (1.3 - col.kFine[b]) / 0.9));
    ledge[i * 4] = Math.round(L * 255);
    // derivative dL/ds, sqrt-encoded for resolution near zero: G = 0.5 + 0.5 * sign(d) * sqrt(|d|) / 0.5
    const d = (Lb - La) / ((b - a) * ds);
    ledge[i * 4 + 1] = Math.round(127.5 + 127.5 * Math.sign(d) * Math.sqrt(Math.abs(d)) / 0.5);
    ledge[i * 4 + 3] = 255;
  }
  const nearMacro = deriveMacro(world.near), farMacro = deriveMacro(world.far);
  // fine-scale drainage network of the near field (hollows, gullies, rills)
  self.postMessage({ type: 'progress', stage: 'gullies', p: 0 });
  const gullies = deriveGullies(world.near, { N2: opts.gullyN || world.near.N * 2 });
  const gully = { N: gullies.N, size: gullies.size, data: gullies.data };
  const near = { N: world.near.N, size: world.near.size, h: world.near.h, normal: nearMaps.normal, aux: nearMaps.aux, macro: nearMacro.data, macroN: nearMacro.M };
  const far = { N: world.far.N, size: world.far.size, h: world.far.h, normal: farMaps.normal, aux: farMaps.aux, macro: farMacro.data, macroN: farMacro.M };
  const pgrid = world.structure.pgrid;
  const genMs = performance.now() - t0;
  self.postMessage({ type: 'done', near, far, pgrid, column, ledge, gully, genMs, opts },
    [near.h.buffer, near.normal.buffer, near.aux.buffer, near.macro.buffer, far.h.buffer, far.normal.buffer, far.aux.buffer, far.macro.buffer,
      pgrid.buffer, column.buffer, ledge.buffer, gully.data.buffer]);
};
