// Seeded CPU noise primitives. Pure JS: runs in the main thread, in a Web Worker and in Node
// (used by the offline terrain preview tool). No dependencies.

export function createNoise(seed = 1) {
  const perm = new Uint8Array(512);
  const p = new Uint8Array(256);
  for (let i = 0; i < 256; i++) p[i] = i;
  let s = (Math.imul(seed | 0, 2654435761) ^ 0x9e3779b9) >>> 0 || 1;
  const rnd = () => {
    s ^= s << 13; s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5; s >>>= 0;
    return s / 4294967296;
  };
  for (let i = 255; i > 0; i--) {
    const j = (rnd() * (i + 1)) | 0;
    const t = p[i]; p[i] = p[j]; p[j] = t;
  }
  for (let i = 0; i < 512; i++) perm[i] = p[i & 255];
  const gx = new Float32Array(256), gy = new Float32Array(256);
  for (let i = 0; i < 256; i++) {
    const a = rnd() * 6.283185307179586;
    gx[i] = Math.cos(a); gy[i] = Math.sin(a);
  }

  // 2D gradient noise, roughly [-1, 1]
  function n2(x, y) {
    let xi = Math.floor(x), yi = Math.floor(y);
    const xf = x - xi, yf = y - yi;
    xi &= 255; yi &= 255;
    const u = xf * xf * xf * (xf * (xf * 6 - 15) + 10);
    const v = yf * yf * yf * (yf * (yf * 6 - 15) + 10);
    const a = perm[xi] + yi, b = perm[xi + 1] + yi;
    const aa = perm[a], ab = perm[a + 1], ba = perm[b], bb = perm[b + 1];
    const d00 = gx[aa] * xf + gy[aa] * yf;
    const d10 = gx[ba] * (xf - 1) + gy[ba] * yf;
    const d01 = gx[ab] * xf + gy[ab] * (yf - 1);
    const d11 = gx[bb] * (xf - 1) + gy[bb] * (yf - 1);
    const x1 = d00 + u * (d10 - d00), x2 = d01 + u * (d11 - d01);
    return (x1 + v * (x2 - x1)) * 1.41421356;
  }

  function fbm(x, y, oct = 4, lac = 2.0, gain = 0.5) {
    let a = 1, f = 1, sum = 0, norm = 0;
    for (let i = 0; i < oct; i++) {
      sum += a * n2(x * f + i * 17.13, y * f - i * 9.71);
      norm += a; a *= gain; f *= lac;
    }
    return sum / norm;
  }

  // ridged multifractal in [0,1]
  function ridged(x, y, oct = 4, lac = 2.0, gain = 0.5) {
    let a = 1, f = 1, sum = 0, norm = 0, prev = 1;
    for (let i = 0; i < oct; i++) {
      let v = 1 - Math.abs(n2(x * f + i * 31.7, y * f + i * 5.3));
      v *= v;
      sum += a * v * prev; norm += a;
      prev = v; a *= gain; f *= lac;
    }
    return sum / norm;
  }

  // gaussian bump
  function gauss2(dx, dy, sx, sy) {
    const q = (dx * dx) / (2 * sx * sx) + (dy * dy) / (2 * sy * sy);
    return q > 12 ? 0 : Math.exp(-q);
  }

  return { n2, fbm, ridged, gauss2, rnd };
}

export function smoothstep(a, b, x) {
  let t = (x - a) / (b - a);
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return t * t * (3 - 2 * t);
}

export function clamp(x, a, b) { return x < a ? a : x > b ? b : x; }
