# Zhangye Danxia drone flight

A photorealistic first-person cinematic drone flight through Zhangye Danxia National Geopark
(Gansu, China), built with Three.js and **zero external assets**: every texture, mesh, mountain,
particle and sound is generated procedurally at runtime.

## Status

System 1 (terrain and geological geography) is in its critic loop and has not passed yet.
Systems 2-10 are not started. The critic is a separate agent that sees only rendered frames and
compares them with real aerial photographs of Zhangye Danxia.

| Critic round | Geology | Structure | Erosion | Scale | Lighting | Atmosphere | Camera | Photo vs game | Verdict |
|---|---|---|---|---|---|---|---|---|---|
| 2 | 3 | 1 | 2 | 3 | 3 | 3 | 4 | 2 | FAIL |
| 3 | 3 | 3 | 2 | 3 | 4 | 2 | 4 | 2 | FAIL |
| 4 | 3 | 1 | 2 | 3 | 3 | 5 | 4 | 2 | FAIL |
| 5 | 4 | 3 | 2 | 4 | 4 | 5 | 4 | 3 | FAIL (best so far) |
| 6 | 3 | 2 | 2 | 2 | 3 | 4 | 4 | 2 | FAIL |

The standing gap the critic measures: the frames carry 3-9x less high-frequency detail than
genuine drone footage, and no slope shows a rill or gully network at the 1-100 m scale.

## Run it

```bash
npm install
npm run build
npm run serve        # http://127.0.0.1:4173
```

`npm run dev` starts the Vite dev server; on some network mounts its file watcher crashes, which
is why the build + static server path is the tested one.

The first load generates the terrain in a Web Worker (about 70 s on a desktop CPU) and caches it
in IndexedDB, so later visits start at once. Click the canvas to capture the mouse; WASD moves,
Space / Ctrl changes altitude, Shift flies faster. There is no HUD.

URL parameters: `?near=2048&far=768&shadowRes=2048&shot=<view>` (`overview`, `establishing`,
`approach`, `face`, `gorgeMouth`, `gorge`, `basin`, `panorama`), `dbg=<1..14>` for debug views.

## How it works

- **Terrain (`src/terrain/`)**: a landscape-evolution model (depression filling, stream-power
  incision with erodibility from a stratigraphic column, talus slope limiting, uplift) on a 2048²
  near field (24 km, 11.7 m cells) and a 768² far field (96 km). `detail.js` then routes a 4096²
  multiple-flow-direction drainage network on the near field and bakes hollows, gullies and rills
  into a gully map.
- **Renderer (`src/render/`)**: a geometry clipmap with a cubic B-spline surface, baked
  light-horizon shadows, flow-aligned rills by line-integral convolution, strata benches, valley
  washes and analytic height fog. The sky is a placeholder gradient.
- **Tools (`tools/`)**: `shoot.mjs` renders named views in headless Chromium (software GL),
  `preview*.mjs` write offline terrain previews, `metrics.py` reproduces the critic's
  detail / tonal-spread / vegetation / coherence measurements.

## Notes

- Development happened in a sandbox without a GPU, so the 60 FPS target is unmeasured and a full
  eight-view review set takes about ten minutes there.
- The reference photographs the critic downloaded are not included in this repository.
