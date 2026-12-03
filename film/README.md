# Zhangye Danxia: terrain study film

A 66-second, 1920x1080 film of the terrain renders, built with
[HyperFrames](https://hyperframes.heygen.com) (HeyGen's open-source HTML-to-video framework).

## What is here

| File | Purpose |
|---|---|
| `index.html` | The composition: eight stills with slow push and pull moves, crossfades, a 2.39:1 letterbox, captions, title and end cards, and the wind audio clip |
| `make_wind.py` | Generates the procedural wind bed (`assets/wind.wav`) |
| `assets/gsap.min.js` | GSAP 3.15, vendored |
| `hyperframes.json`, `meta.json`, `package.json` | HyperFrames project files |

## Assets that are not committed

Binary files are kept out of the repository. Regenerate them before rendering:

1. **Stills** (`assets/film_*.png`, 1920x1080). From the project root:

   ```bash
   node tools/shoot.mjs --near=2048 --far=768 --shadowRes=2048 --size=1920x1080 --prefix=film_ \
     overview establishing approach face gorgeMouth gorge basin panorama
   cp shots/film_*.png film/assets/
   ```

2. **Wind** (`assets/wind.wav`):

   ```bash
   cd film && python3 make_wind.py assets/wind.wav 66
   ```

3. **Fonts** (`assets/fonts/`). The composition loads GFS Baskerville and FreeSans through
   `@font-face`. On Debian they live at
   `/usr/share/fonts/truetype/baskerville/GFSBaskerville.otf` and
   `/usr/share/fonts/truetype/freefont/FreeSans.ttf`; copy both into `assets/fonts/`, or point the
   `@font-face` rules at a Google Fonts family.

## Render

```bash
cd film
npx hyperframes lint
HYPERFRAMES_BROWSER_PATH=/path/to/chrome-headless-shell \
  npx hyperframes render --quality high --fps 30 -o renders/zhangye-danxia.mp4
```

The `HYPERFRAMES_BROWSER_PATH` variable is only needed where HyperFrames refuses to launch a
browser from a world-writable directory. Without a GPU the render takes about 11 minutes.
