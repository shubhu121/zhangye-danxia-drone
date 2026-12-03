// Screenshot harness: renders named camera views of the running app in headless Chromium
// (software GL) and writes PNGs. Used for visual review during development.
//   node tools/shoot.mjs [--url=http://127.0.0.1:5173] [--out=shots] [--size=1280x720]
//                        [--near=2048] [--far=768] [--shadowRes=2048] [--prefix=s1_] view [view...]
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { chromium } = require('/usr/local/lib/node_modules/playwright');

const opt = { url: 'http://127.0.0.1:4173', out: 'shots', size: '1280x720', near: 2048, far: 768, shadowRes: 2048, prefix: '', horizonBicubic: '1' };
const views = [];
for (const a of process.argv.slice(2)) {
  const m = a.match(/^--(\w+)=(.*)$/);
  if (m) opt[m[1]] = m[2]; else views.push(a);
}
if (!views.length) views.push('establishing');
const [W, H] = opt.size.split('x').map(Number);
fs.mkdirSync(opt.out, { recursive: true });

// A persistent profile keeps the IndexedDB terrain cache between runs (generation is slow).
const context = await chromium.launchPersistentContext(opt.profile || '.pwprofile', {
  executablePath: '/usr/local/bin/chromium',
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist',
    '--enable-webgl', '--disable-gpu-vsync', '--disable-gpu-watchdog', '--no-sandbox'],
  viewport: { width: W, height: H }, deviceScaleFactor: 1,
});
const browser = context;
const page = await context.newPage();
page.on('console', (m) => { const t = m.text(); if (!/GPU stall|GL Driver Message/.test(t)) console.log('[page]', t); });
page.on('pageerror', (e) => console.log('[pageerror]', e.message));
const q = new URLSearchParams({ near: opt.near, far: opt.far, shadowRes: opt.shadowRes, dpr: '1', shot: views[0] });
if (opt.gullyN) q.set('gullyN', opt.gullyN);
if (opt.gullyAmp !== undefined) q.set('gullyAmp', opt.gullyAmp);
if (opt.aniso) q.set('aniso', opt.aniso);
if (opt.dbg) q.set('dbg', opt.dbg);
for (const k of ['rill', 'gully', 'hollow', 'ledge', 'bench']) if (opt[k] !== undefined) q.set(k, opt[k]);
if (opt.noCache) q.set('noCache', '1');
if (opt.vstreak0) q.set('vstreak0', '1');
if (opt.vdisp !== undefined) q.set('vdisp', opt.vdisp);
if (opt.horizonBicubic === '0') q.set('horizonBicubic', '0');
if (opt.noBspline) q.set('noBspline', '1');
const t0 = Date.now();
await page.goto(`${opt.url}/?${q}`, { waitUntil: 'load' });
try {
  await page.waitForFunction(() => window.__ready === true || window.__error, null, { timeout: 900000 });
} catch (e) { console.log('timeout waiting for ready'); }
const err = await page.evaluate(() => window.__error || null);
if (err) { console.log('PAGE ERROR:', err); await context.close(); process.exit(1); }
console.log('ready in', ((Date.now() - t0) / 1000).toFixed(1), 's', JSON.stringify(await page.evaluate(() => window.__info)));
for (const v of views) {
  const t1 = Date.now();
  const ms = await page.evaluate((name) => window.__shoot(name), v);
  const file = path.join(opt.out, `${opt.prefix}${v}.png`);
  await page.screenshot({ path: file, timeout: 600000 });
  console.log("wrote", file, ((Date.now() - t1) / 1000).toFixed(1) + " s", "frame", ms, "ms");
}
await context.close();
