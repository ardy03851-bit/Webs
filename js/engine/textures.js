/**
 * textures.js — procedural tip sprites, grain and paper.
 *
 * Nothing here is an image asset: every dab in the app is a tip *profile*
 * rasterised once into a cached sprite (soft edge + grain + irregular outline +
 * bristle ridges) and then blitted with a transform. Because the alpha channel
 * of the sprite *is* the paint thickness, the impasto lighting pass can read
 * relief straight out of the painted pixels.
 * @module engine/textures
 */

import { clamp, clamp01, lerp, bucket, smoothstep } from './util.js';
import { valueNoise2, fbm2, ridged2 } from './noise.js';
import { quantize } from './color.js';

export function makeCanvas(w, h, opts) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  const ctx = c.getContext('2d', opts || { alpha: true, willReadFrequently: true });
  return { canvas: c, ctx };
}

/** Tip falloff: solid core up to `hardness`, then a power ramp. */
export function profile(t, hardness) {
  if (t >= 1) return 0;
  const e = clamp01(hardness);
  const core = e * 0.96;
  if (t <= core) return 1;
  const u = (t - core) / Math.max(1e-4, 1 - core);
  const power = lerp(1.15, 2.6, e);
  const a = Math.pow(1 - u, power);
  return a * (1 - smoothstep(0.985, 1, t));
}

const SPRITE = 176; // footprint resolution; scaled per dab

/**
 * Annulus profile — the pigment ring a wet brush leaves when it slows down.
 * `hardness` moves the ring outward and tightens it.
 */
export function ringProfile(t, hardness) {
  const centre = lerp(0.52, 0.86, clamp01(hardness));
  const width = lerp(0.44, 0.16, clamp01(hardness));
  const u = Math.abs(t - centre) / Math.max(0.05, width);
  return u >= 1 ? 0 : Math.pow(1 - u, 1.35) * (1 - smoothstep(0.9, 1, t));
}

function spriteKey(spec) {
  const c = spec.color;
  return [
    ((c.r & 255) << 16) | ((c.g & 255) << 8) | (c.b & 255),
    bucket(spec.hardness, 16),
    bucket(spec.edge, 8),
    bucket(spec.grain, 6),
    bucket(spec.streaks, 6),
    bucket(spec.grainScale / 5, 6),
    spec.ring ? 1 : 0,
    spec.seed % 6,
  ].join(':');
}

export class DabCache {
  /**
   * @param {number} max cache entries before the oldest tip is dropped
   * @param {number} spriteSize footprint resolution (lower for previews)
   */
  constructor(max = 260, spriteSize = SPRITE) {
    this.map = new Map();
    this.max = max;
    this.spriteSize = clamp(Math.round(spriteSize), 32, 320);
  }

  /**
   * @param {object} spec {color, hardness, edge, grain, grainScale, streaks, seed}
   * @returns {HTMLCanvasElement} sprite whose alpha is the tip profile
   */
  get(spec) {
    const c = quantize(spec.color, 5);
    const key = spriteKey({ ...spec, color: c });
    const hit = this.map.get(key);
    if (hit) {
      // cheap LRU: re-insert so the freshest entries survive eviction
      this.map.delete(key);
      this.map.set(key, hit);
      return hit;
    }
    const sprite = this._build(c, spec);
    if (this.map.size > this.max) {
      const oldest = this.map.keys().next().value;
      this.map.delete(oldest);
    }
    this.map.set(key, sprite);
    return sprite;
  }

  _build(color, spec) {
    const S = this.spriteSize;
    const { canvas, ctx } = makeCanvas(S, S);
    const img = ctx.createImageData(S, S);
    const data = img.data;
    const hardness = clamp01(spec.hardness);
    const edge = clamp01(spec.edge || 0);
    const grain = clamp01(spec.grain || 0);
    const streaks = clamp01(spec.streaks || 0);
    const gs = clamp(spec.grainScale || 1, 0.2, 5);
    const seed = (spec.seed | 0) || 1;
    const h = S / 2;
    const inv = 1 / h;
    for (let j = 0; j < S; j++) {
      const ny = (j + 0.5) * inv - 1;
      for (let i = 0; i < S; i++) {
        const nx = (i + 0.5) * inv - 1;
        const rr = Math.sqrt(nx * nx + ny * ny);
        let a = 0;
        if (rr < 1.02) {
          let ang = Math.atan2(ny, nx);
          // irregular outline: the tip edge is wobbled by a noise ring
          let r = rr;
          if (edge > 0) {
            const ring = valueNoise2(1.7 + Math.cos(ang) * 1.35, 1.7 + Math.sin(ang) * 1.35, seed)
              + 0.45 * valueNoise2(1.7 + Math.cos(ang * 2.3) * 2.6, 1.7 + Math.sin(ang * 2.3) * 2.6, seed + 91);
            r *= 1 + (ring - 0.75) * edge * 0.55;
          }
          a = spec.ring ? ringProfile(clamp01(r), hardness) : profile(clamp01(r), hardness);
          if (a > 0) {
            // grain: high-frequency speckle inside the mark
            if (grain > 0) {
              const g = fbm2(i * 0.14 * gs, j * 0.14 * gs, 3, seed + 7);
              a *= 1 - grain * 0.85 * g;
            }
            // bristle streaks: ridges running along the tip's long axis
            if (streaks > 0) {
              const ridge = Math.sin((ny * 8.5 + valueNoise2(nx * 2.2, ny * 2.2, seed + 33) * 3.4) * Math.PI)
                * ridged2(nx * 3.4, ny * 3.4, 2, seed + 51);
              a *= 1 + streaks * 0.42 * ridge;
            }
          }
        }
        a = clamp(a, 0, 1);
        const o = (j * S + i) * 4;
        data[o] = color.r;
        data[o + 1] = color.g;
        data[o + 2] = color.b;
        data[o + 3] = Math.round(a * 255);
      }
    }
    ctx.putImageData(img, 0, 0);
    return canvas;
  }

  clear() {
    this.map.clear();
  }
}

/**
 * A soft *solid* tip used by the ribbon renderer (round caps) and by the
 * smudge mask: white, alpha-only, so it can be used with destination-in/out.
 */
export function softMask(size, hardness, seed = 3, edge = 0, grain = 0) {
  const cache = softMask._c || (softMask._c = new Map());
  const key = `${size}|${bucket(hardness, 12)}|${bucket(edge, 6)}|${bucket(grain, 4)}|${seed % 4}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const S = size;
  const { canvas, ctx } = makeCanvas(S, S);
  const img = ctx.createImageData(S, S);
  const d = img.data;
  const h = S / 2;
  const inv = 1 / h;
  for (let j = 0; j < S; j++) {
    const ny = (j + 0.5) * inv - 1;
    for (let i = 0; i < S; i++) {
      const nx = (i + 0.5) * inv - 1;
      const rr = Math.sqrt(nx * nx + ny * ny);
      let a = profile(clamp01(rr * (1 + (edge > 0 ? (valueNoise2(1.7 + nx * 1.3, 1.7 + ny * 1.3, seed) - 0.5) * edge * 0.5 : 0))), hardness);
      if (grain > 0 && a > 0) a *= 1 - grain * 0.8 * fbm2(i * 0.2, j * 0.2, 2, seed + 11);
      const o = (j * S + i) * 4;
      d[o] = 255;
      d[o + 1] = 255;
      d[o + 2] = 255;
      d[o + 3] = Math.round(clamp01(a) * 255);
    }
  }
  ctx.putImageData(img, 0, 0);
  if (cache.size > 40) cache.delete(cache.keys().next().value);
  cache.set(key, canvas);
  return canvas;
}

// ------------------------------------------------------------------- paper --

export const PAPERS = [
  { id: 'hotpress', label: 'Hot Press', color: '#f7f4ec', tooth: 0.16, scale: 1.1, fibre: 0.5, warmth: 0.1 },
  { id: 'coldpress', label: 'Cold Press', color: '#f4efe3', tooth: 0.42, scale: 1.9, fibre: 0.75, warmth: 0.14 },
  { id: 'rough', label: 'Rough', color: '#f1e9d8', tooth: 0.68, scale: 3.1, fibre: 1, warmth: 0.2 },
  { id: 'kraft', label: 'Kraft', color: '#c9a978', tooth: 0.5, scale: 2.2, fibre: 0.9, warmth: 0.3 },
  { id: 'slate', label: 'Slate Board', color: '#3b4148', tooth: 0.22, scale: 1.4, fibre: 0.35, warmth: 0 },
  { id: 'smooth', label: 'Smooth Bond', color: '#ffffff', tooth: 0.08, scale: 0.7, fibre: 0.25, warmth: 0 },
];

/** 512² tileable paper surface: fibre + tooth bumps, lit slightly. */
export function makePaperTile(paper) {
  const S = 512;
  const { canvas, ctx } = makeCanvas(S, S);
  const img = ctx.createImageData(S, S);
  const d = img.data;
  const scale = 1 / (S / (34 * paper.scale));
  for (let j = 0; j < S; j++) {
    const v = j * scale;
    for (let i = 0; i < S; i++) {
      const u = i * scale;
      // wrap-friendly sampling: noise evaluated on a torus via two coordinates
      const ang0 = (i / S) * Math.PI * 2;
      const ang1 = (j / S) * Math.PI * 2;
      const px = Math.cos(ang0) * 6 + u;
      const py = Math.sin(ang0) * 6 + u;
      const qx = Math.cos(ang1) * 6 + v;
      const qy = Math.sin(ang1) * 6 + v;
      const bump = valueNoise2(px, qx, 1201) * 0.5 + valueNoise2(py, qy, 2402) * 0.5;
      let tooth = fbm2(px * 1.6 + qx * 0.4, py * 0.5 + qy * 1.7, 4, 88, 2.05, 0.55);
      const fibre = ridged2(px * 0.55, qy * 1.9, 3, 404) * paper.fibre;
      let n = tooth * 0.62 + bump * 0.2 + fibre * 0.18;
      // fake directional light from the tooth gradient → paper looks physical
      const lum = 1 + (n - 0.5) * (0.1 + paper.tooth * 0.26);
      const base = hexToRgbLocal(paper.color);
      const o = (j * S + i) * 4;
      d[o] = clamp(base.r * lum, 0, 255);
      d[o + 1] = clamp(base.g * lum * (1 - paper.warmth * 0.02 * (n - 0.5)), 0, 255);
      d[o + 2] = clamp(base.b * lum * (1 - paper.warmth * 0.05), 0, 255);
      d[o + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

/**
 * Alpha mask of the paper's peaks — used with destination-out so a dry media
 * mark "catches" on the tooth exactly where the paper is raised.
 */
export function makeToothTile(paper) {
  const S = 256;
  const { canvas, ctx } = makeCanvas(S, S);
  const img = ctx.createImageData(S, S);
  const d = img.data;
  const scale = 1 / (S / (34 * paper.scale));
  for (let j = 0; j < S; j++) {
    const v = j * scale;
    for (let i = 0; i < S; i++) {
      const u = i * scale;
      const ang0 = (i / S) * Math.PI * 2;
      const ang1 = (j / S) * Math.PI * 2;
      const px = Math.cos(ang0) * 6 + u;
      const py = Math.sin(ang0) * 6 + u;
      const qx = Math.cos(ang1) * 6 + v;
      const qy = Math.sin(ang1) * 6 + v;
      const n = fbm2(px * 1.7 + qx * 0.5, py * 0.6 + qy * 1.8, 4, 88, 2.02, 0.55);
      const peaks = smoothstep(0.5, 0.95, n) * paper.tooth;
      const o = (j * S + i) * 4;
      d[o] = 0;
      d[o + 1] = 0;
      d[o + 2] = 0;
      d[o + 3] = Math.round(clamp01(peaks) * 255);
    }
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

/** Fine paint grain, tiled, used to break up impasto highlights. */
export function makeGrainTile(size = 128, strength = 0.5, scale = 1, seed = 9) {
  const { canvas, ctx } = makeCanvas(size, size);
  const img = ctx.createImageData(size, size);
  const d = img.data;
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      const n = fbm2(i * 0.09 * scale, j * 0.09 * scale, 3, seed, 2.4, 0.6);
      const a = clamp01((n - 0.5) * 2 * strength + 0.5) * 255;
      const o = (j * size + i) * 4;
      d[o] = 255;
      d[o + 1] = 255;
      d[o + 2] = 255;
      d[o + 3] = a;
    }
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

function hexToRgbLocal(hex) {
  const n = parseInt(hex.replace('#', ''), 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}
