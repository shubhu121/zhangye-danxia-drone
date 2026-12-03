# Procedural wind ambience for the film (no samples, no music): band-shaped noise with slow
# gusts and a low rumble. Usage: python3 make_wind.py assets/wind.wav [seconds]
import sys
import wave
import numpy as np

out = sys.argv[1] if len(sys.argv) > 1 else 'assets/wind.wav'
dur = float(sys.argv[2]) if len(sys.argv) > 2 else 66.0
sr = 48000
n = int(sr * dur)
t = np.arange(n) / sr
f = np.fft.rfftfreq(n, 1 / sr)
f[0] = f[1]                      # no DC term
lf = np.log(f)


def shaped(seed):
    r = np.random.default_rng(seed)
    spec = np.fft.rfft(r.standard_normal(n)) / np.sqrt(f)
    hiss = np.fft.irfft(spec * np.exp(-0.5 * ((lf - np.log(420.0)) / 0.9) ** 2), n)
    low = np.fft.irfft(spec * np.exp(-0.5 * ((lf - np.log(55.0)) / 0.5) ** 2), n)
    x = 0.8 * hiss / np.abs(hiss).max() + 0.5 * low / np.abs(low).max()
    gust = 0.55 + 0.25 * np.sin(2 * np.pi * 0.07 * t + r.uniform(0, 6.28)) + 0.2 * np.sin(2 * np.pi * 0.031 * t + r.uniform(0, 6.28))
    return x * gust


st = np.stack([shaped(1), shaped(2)], axis=1)
env = np.minimum(1.0, t / 3.0) * np.minimum(1.0, (dur - t) / 4.0)
st = st * env[:, None]
st = st / np.abs(st).max() * 0.32
with wave.open(out, 'wb') as w:
    w.setnchannels(2)
    w.setsampwidth(2)
    w.setframerate(sr)
    w.writeframes((st * 32767).astype('<i2').tobytes())
print('wrote', out, dur, 's', n, 'samples')
