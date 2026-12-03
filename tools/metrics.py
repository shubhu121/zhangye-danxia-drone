# Self-check against the critic's measurements: detail (mean |Laplacian| of luminance), floor tonal
# spread, the green-pixel fraction (vegetation as a scale cue) and the orientation coherence of
# the lineation (structure tensor; real slopes measure about 0.1-0.2, a comb measures 0.7+).
#   python3 tools/metrics.py shots/t78_
import sys
import numpy as np
from PIL import Image

prefix = sys.argv[1] if len(sys.argv) > 1 else 'shots/t78_'
views = ['overview', 'establishing', 'approach', 'face', 'gorgeMouth', 'gorge', 'basin', 'panorama']
print('%-13s %7s %7s %7s %9s %9s %9s' % ('view', '|lap|', 'hp_std', 'green%', 'floor std', 'floor +-5%', 'coherence'))
for v in views:
    try:
        im = np.asarray(Image.open(prefix + v + '.png').convert('RGB')).astype(np.float32)
    except FileNotFoundError:
        continue
    lum = 0.2126 * im[..., 0] + 0.7152 * im[..., 1] + 0.0722 * im[..., 2]
    lap = np.abs(4 * lum[1:-1, 1:-1] - lum[:-2, 1:-1] - lum[2:, 1:-1] - lum[1:-1, :-2] - lum[1:-1, 2:]).mean()
    k = 9
    pad = np.pad(lum, k // 2, mode='edge')
    c = np.cumsum(np.cumsum(pad, axis=0), axis=1)
    box = (c[k:, k:] - c[:-k, k:] - c[k:, :-k] + c[:-k, :-k]) / (k * k)
    hp = float((lum[: box.shape[0], : box.shape[1]] - box).std())
    g = (im[..., 1] > im[..., 0] + 6) & (im[..., 1] > im[..., 2] + 6)
    green = 100.0 * g.mean()
    fl = lum[int(lum.shape[0] * 0.75):, :]
    med = np.median(fl)
    within = 100.0 * (np.abs(fl - med) <= 5).mean()
    band = lum[int(lum.shape[0] * 0.35):int(lum.shape[0] * 0.65), :]
    gx = band[1:-1, 2:] - band[1:-1, :-2]
    gy = band[2:, 1:-1] - band[:-2, 1:-1]
    jxx, jyy, jxy = float((gx * gx).mean()), float((gy * gy).mean()), float((gx * gy).mean())
    coh = np.sqrt((jxx - jyy) ** 2 + 4 * jxy ** 2) / max(jxx + jyy, 1e-6)
    print('%-13s %7.2f %7.2f %7.3f %9.2f %9.1f %9.3f' % (v, lap, hp, green, fl.std(), within, coh))
