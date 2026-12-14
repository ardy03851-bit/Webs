/**
 * passes.js — whole-stroke post-processing passes.
 *
 * These are what separate "a bunch of circles" from paint: the relief lighting
 * pass for impasto, the rim/granulation pass for watercolour, and the paper
 * tooth pass for dry media. They run once per stroke over the stroke's dirty
 * rectangle, so a 500 px flick costs a few milliseconds, not per dab.
 * @module engine/passes
 */

import { clamp, clamp01, lerp } from './util.js';
import { alphaField, boxBlur, bumpShade, rimField, sampleBilinear } from './imageops.js';
import { fbm2 } from './noise.js';

/** Precomputed granulation / tooth noise field (wraps every `size` px). */
export function makeNoiseField(size = 256, scale = 26, octaves = 4, seed = 1337) {
  const lut = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = (x / size) * scale;
      const v = (y / size) * scale;
      // toroidal sampling keeps the field seamless without a permutation table
      const a = fbm2(
        Math.cos((x / size) * Math.PI * 2) * 4 + u,
        Math.sin((x / size) * Math.PI * 2) * 4 + v,
        octaves,
        seed,
      );
      const b = fbm2(
        Math.cos((y / size) * Math.PI * 2) * 4 + u,
        Math.sin((y / size) * Math.PI * 2) * 4 + v,
        octaves,
        seed + 991,
      );
      lut[y * size + x] = (a + b) * 0.5;
    }
  }
  return { lut, size, freq: size / scale };
}

/**
 * Impasto: read paint thickness straight out of the alpha channel, derive a
 * surface normal, then shade diffuse + specular. Because it is a pixel pass the
 * result is baked into the layer and costs nothing to composite later.
 */
export function applyRelief(ctx, box, {
  relief = 0.9,
  gloss = 0.5,
  depth = 1,
  lightAngle = -2.35,
  lightAlt = 0.9,
  ambient = 0.72,
  shininess = 26,
} = {}) {
  const { x, y, w, h } = box;
  if (w < 3 || h < 3 || relief <= 0) return false;
  let img;
  try {
    img = ctx.getImageData(x, y, w, h);
  } catch (err) {
    return false;
  }
  const d = img.data;
  const n = w * h;
  const height = alphaField(d, w, h, new Float32Array(n));
  const smooth = boxBlur(height, w, h, 1, 2, new Float32Array(n));
  const { shade, spec } = bumpShade(smooth, w, h, {
    depth: depth * (0.35 + relief * 0.9),
    gloss,
    shininess,
    lightAngle,
    lightAlt,
    ambient,
    shade: new Float32Array(n),
    spec: new Float32Array(n),
  });
  for (let i = 0; i < n; i++) {
    const p = i * 4;
    const al = d[p + 3];
    if (al < 2) continue;
    // do not shade right at the antialiased edge or the mark gains a crust
    const edge = smoothstep01(al / 255, 0.05, 0.45);
    const s = lerp(1, shade[i], edge);
    const sp = spec[i] * edge;
    d[p] = clamp(d[p] * s + sp * 235, 0, 255);
    d[p + 1] = clamp(d[p + 1] * s + sp * 232, 0, 255);
    d[p + 2] = clamp(d[p + 2] * s + sp * 226, 0, 255);
  }
  ctx.putImageData(img, x, y);
  return true;
}

function smoothstep01(x, e0, e1) {
  const t = clamp01((x - e0) / Math.max(1e-6, e1 - e0));
  return t * t * (3 - 2 * t);
}

/**
 * Watercolour: pigment migrates to the edge of the wet shape (rim darkening)
 * and settles into the hollows of the paper (granulation).
 */
export function applyWaterEdges(ctx, box, {
  edgeDarken = 0.6,
  granulation = 0.4,
  bleed = 0.4,
  offsetX = 0,
  offsetY = 0,
  field = null,
  pigment = null,
} = {}) {
  const { x, y, w, h } = box;
  if (w < 3 || h < 3) return false;
  if (edgeDarken <= 0 && granulation <= 0) return false;
  let img;
  try {
    img = ctx.getImageData(x, y, w, h);
  } catch (err) {
    return false;
  }
  const d = img.data;
  const n = w * h;
  let rim = null;
  if (edgeDarken > 0) {
    const a = alphaField(d, w, h, new Float32Array(n));
    const radius = Math.max(1, Math.round(1 + bleed * 5));
    const blurred = boxBlur(a, w, h, radius, 2, new Float32Array(n));
    rim = rimField(a, blurred, new Float32Array(n), 1.15 + edgeDarken * 2.6, 1);
  }
  const lut = field ? field.lut : null;
  const fs = field ? field.size : 256;
  const ff = field ? field.freq : 10;
  const pk = pigment || { r: 40, g: 45, b: 60 };
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      const idx = j * w + i;
      const p = idx * 4;
      const al = d[p + 3];
      if (al < 2 && !(rim && rim[idx] > 0.01)) continue;
      let a = al / 255;
      let mul = 1;
      if (rim) {
        const r0 = rim[idx];
        a += r0 * 0.62 * edgeDarken;
        mul *= 1 - r0 * 0.5 * edgeDarken;
      }
      if (lut && granulation > 0) {
        const g = sampleBilinear(lut, fs, (offsetX + i) * ff / fs, (offsetY + j) * ff / fs);
        const dv = (0.48 - g) * 1.35 * granulation;
        a *= 1 + dv * 0.4;
        mul *= 1 + dv * 0.55;
      }
      a = clamp01(a);
      d[p] = clamp(d[p] * mul + (1 - mul) * pk.r * 0.35, 0, 255);
      d[p + 1] = clamp(d[p + 1] * mul + (1 - mul) * pk.g * 0.35, 0, 255);
      d[p + 2] = clamp(d[p + 2] * mul + (1 - mul) * pk.b * 0.35, 0, 255);
      d[p + 3] = Math.round(a * 255);
    }
  }
  ctx.putImageData(img, x, y);
  return true;
}

/**
 * Paper tooth: lifts deposit off the raised part of the sheet. One pattern fill
 * with destination-out over the dirty box — the pattern is anchored to the
 * canvas origin so it lines up with the visible paper underneath.
 */
export function applyTooth(ctx, box, pattern, amount = 0.5, grow = 0) {
  if (!pattern || amount <= 0) return false;
  const x = Math.max(0, box.x - grow);
  const y = Math.max(0, box.y - grow);
  const w = Math.min(ctx.canvas.width - x, box.w + grow * 2);
  const h = Math.min(ctx.canvas.height - y, box.h + grow * 2);
  if (w <= 0 || h <= 0) return false;
  ctx.save();
  ctx.globalCompositeOperation = 'destination-out';
  ctx.globalAlpha = clamp01(amount);
  ctx.fillStyle = pattern;
  ctx.fillRect(x, y, w, h);
  ctx.restore();
  return true;
}

/** Uniform stroke density: alpha of the whole mark when overlaps must not build. */
export function scaleAlpha(box, factor) {
  return clamp01(factor);
}

