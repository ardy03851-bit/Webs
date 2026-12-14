/**
 * imageops.js — the small amount of real image processing the engine needs.
 * Everything here works on typed arrays so it can be unit-tested in node and
 * reused by both the impasto relief pass and the watercolour edge pass.
 * Pure module: no DOM.
 * @module engine/imageops
 */

import { clamp, clamp01 } from './util.js';

/** Extract a 0..1 alpha field from RGBA bytes. */
export function alphaField(data, w, h, out = new Float32Array(w * h)) {
  for (let i = 0, p = 3; i < out.length; i++, p += 4) out[i] = data[p] / 255;
  return out;
}

/**
 * Separable box blur on a scalar field with *normalised* clamped edges
 * (the window shrinks at the border instead of duplicating pixels, which is
 * what keeps a flat field flat and never produces negative values).
 * Two passes of a box blur approximate a Gaussian well enough for paint.
 */
export function boxBlur(src, w, h, radius, passes = 1, dst = null) {
  const r = Math.max(0, Math.round(radius));
  const n = w * h;
  if (r === 0) {
    const out = dst || new Float32Array(n);
    out.set(src);
    return out;
  }
  const final = dst || new Float32Array(n);
  const hbuf = new Float32Array(n);
  const vbuf = final === src ? new Float32Array(n) : final;
  const pre = new Float32Array(Math.max(w, h) + 1);
  let cur = src;
  for (let p = 0; p < passes; p++) {
    // horizontal
    for (let y = 0; y < h; y++) {
      const row = y * w;
      let acc = 0;
      pre[0] = 0;
      for (let x = 0; x < w; x++) {
        acc += cur[row + x];
        pre[x + 1] = acc;
      }
      for (let x = 0; x < w; x++) {
        const lo = x > r ? x - r : 0;
        const hi = Math.min(w - 1, x + r);
        hbuf[row + x] = (pre[hi + 1] - pre[lo]) / (hi - lo + 1);
      }
    }
    // vertical
    for (let x = 0; x < w; x++) {
      let acc = 0;
      pre[0] = 0;
      for (let y = 0; y < h; y++) {
        acc += hbuf[y * w + x];
        pre[y + 1] = acc;
      }
      for (let y = 0; y < h; y++) {
        const lo = y > r ? y - r : 0;
        const hi = Math.min(h - 1, y + r);
        vbuf[y * w + x] = (pre[hi + 1] - pre[lo]) / (hi - lo + 1);
      }
    }
    cur = vbuf;
  }
  if (final !== cur) final.set(cur);
  return final;
}

/** Central-difference gradient of a scalar field → {gx, gy}. */
export function gradient(field, w, h, gx = new Float32Array(w * h), gy = new Float32Array(w * h)) {
  for (let y = 0; y < h; y++) {
    const up = clamp(y - 1, 0, h - 1) * w;
    const dn = clamp(y + 1, 0, h - 1) * w;
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const l = row + clamp(x - 1, 0, w - 1);
      const rr = row + clamp(x + 1, 0, w - 1);
      gx[row + x] = (field[rr] - field[l]) * 0.5;
      gy[row + x] = (field[dn + x] - field[up + x]) * 0.5;
    }
  }
  return { gx, gy };
}

/**
 * Lambert + Blinn-Phong shading of a height field — this is what makes the
 * impasto brushes read as thick paint rather than flat colour.
 *
 * @returns {{shade:Float32Array, spec:Float32Array}} shade in [0,1] (1 = lit),
 *          spec in [0,1] (highlight amount)
 */
export function bumpShade(height, w, h, {
  depth = 1,
  gloss = 0.5,
  shininess = 24,
  lightAngle = -2.4,   // radians in the image plane
  lightAlt = 0.85,     // radians above the surface
  ambient = 0.62,
  shade = new Float32Array(w * h),
  spec = new Float32Array(w * h),
} = {}) {
  const { gx, gy } = gradient(height, w, h);
  const lx = Math.cos(lightAngle) * Math.cos(lightAlt);
  const ly = Math.sin(lightAngle) * Math.cos(lightAlt);
  const lz = Math.sin(lightAlt);
  // half vector for a camera straight down the z axis
  const hl = Math.hypot(lx, ly, lz + 1) || 1;
  const hx = lx / hl;
  const hy = ly / hl;
  const hz = (lz + 1) / hl;
  const k = depth * 6;
  for (let i = 0; i < height.length; i++) {
    const nx = -gx[i] * k;
    const ny = -gy[i] * k;
    const inv = 1 / Math.sqrt(nx * nx + ny * ny + 1);
    const diff = clamp01(inv * (nx * lx + ny * ly + lz));
    shade[i] = ambient + (1 - ambient) * Math.pow(diff, 0.85);
    const sd = clamp01(inv * (nx * hx + ny * hy + hz));
    spec[i] = gloss * Math.pow(sd, shininess);
  }
  return { shade, spec };
}

/**
 * Watercolour rim field: pigment concentrates where the wet front stops, so
 * `a - blur(a)` is exactly the edge line. Returned values are 0..1.
 */
export function rimField(a, blurred, out = new Float32Array(a.length), boost = 1.6, gain = 1) {
  for (let i = 0; i < a.length; i++) {
    out[i] = clamp01((a[i] - blurred[i]) * boost) * gain;
  }
  return out;
}

/** Nearest-free bilinear LUT sample (granulation needs smoothness). */
export function sampleBilinear(lut, size, u, v) {
  const x = clamp(u, 0, size - 1.001);
  const y = clamp(v, 0, size - 1.001);
  const x0 = x | 0;
  const y0 = y | 0;
  const tx = x - x0;
  const ty = y - y0;
  const i = y0 * size + x0;
  const a = lut[i];
  const b = lut[i + 1];
  const c = lut[i + size];
  const d = lut[i + size + 1];
  return (a + (b - a) * tx) * (1 - ty) + (c + (d - c) * tx) * ty;
}

/** Downsample an RGBA buffer by an integer factor (cheap mipmap blur step). */
export function downsampleRGBA(src, w, h, factor, dst = null) {
  const nw = Math.max(1, Math.floor(w / factor));
  const nh = Math.max(1, Math.floor(h / factor));
  const out = dst || new Uint8ClampedArray(nw * nh * 4);
  for (let y = 0; y < nh; y++) {
    for (let x = 0; x < nw; x++) {
      let r = 0;
      let g = 0;
      let bl = 0;
      let a = 0;
      let n = 0;
      for (let dy = 0; dy < factor; dy++) {
        const sy = Math.min(h - 1, y * factor + dy);
        for (let dx = 0; dx < factor; dx++) {
          const sx = Math.min(w - 1, x * factor + dx);
          const o = (sy * w + sx) * 4;
          r += src[o];
          g += src[o + 1];
          bl += src[o + 2];
          a += src[o + 3];
          n++;
        }
      }
      const oo = (y * nw + x) * 4;
      out[oo] = r / n;
      out[oo + 1] = g / n;
      out[oo + 2] = bl / n;
      out[oo + 3] = a / n;
    }
  }
  out.width = nw;
  out.height = nh;
  return out;
}
