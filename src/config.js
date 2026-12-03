// Global tunables. Everything here is plain data so the worker, the renderer and the offline
// tools can share it.
export const CONFIG = {
  terrain: { nearN: 2048, farN: 768, seed: 1 },
  // golden hour: low sun in the south-west
  sun: { azimuth: 200, elevation: 17 },
  quality: {
    clipN: 128,        // cells per clipmap level side
    levels: 11,        // 1 m cells at level 0, 1 km cells at level 10 (65 km half-extent)
    baseCell: 1.0,
    shadowRes: 2048,
    shadowSteps: 200,
    maxPixelRatio: 1.5,
  },
};

export function sunDirection(azimuthDeg, elevationDeg, out) {
  const az = (azimuthDeg * Math.PI) / 180, el = (elevationDeg * Math.PI) / 180;
  const x = Math.sin(az) * Math.cos(el), y = Math.sin(el), z = -Math.cos(az) * Math.cos(el);
  if (out) return out.set(x, y, z);
  return { x, y, z };
}

// URL parameters: ?near=1024&far=384&shadowRes=1024&shot=establishing&dpr=1 ...
export function readParams() {
  const p = new URLSearchParams(typeof location !== 'undefined' ? location.search : '');
  const num = (k, d) => (p.has(k) ? Number(p.get(k)) : d);
  return {
    nearN: num('near', CONFIG.terrain.nearN),
    farN: num('far', CONFIG.terrain.farN),
    gullyN: num('gullyN', 0),
    gullyAmp: p.has('gullyAmp') ? num('gullyAmp', 1) : undefined,
    seed: num('seed', CONFIG.terrain.seed),
    shadowRes: num('shadowRes', CONFIG.quality.shadowRes),
    shadowSteps: num('shadowSteps', 200),
    horizonBicubic: p.get('horizonBicubic') !== '0',
    noBspline: p.has('noBspline'),
    noVertStreak: p.has('vstreak0'),
    vdisp: p.has('vdisp') ? num('vdisp', 1) : undefined,
    rill: p.has('rill') ? num('rill', 0) : undefined,
    gully: p.has('gully') ? num('gully', 0) : undefined,
    hollow: p.has('hollow') ? num('hollow', 0) : undefined,
    ledge: p.has('ledge') ? num('ledge', 0) : undefined,
    bench: p.has('bench') ? num('bench', 0) : undefined,
    debugView: num('dbg', 0),
    dpr: num('dpr', 0),
    aniso: num('aniso', 8),
    shot: p.get('shot'),
    noCache: p.has('noCache'),
    debug: p.has('debug'),
  };
}
