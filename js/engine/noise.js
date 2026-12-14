/**
 * noise.js — procedural noise used for paper tooth, grain, wet edges and
 * bristle wobble. Everything is hash-based (no permutation tables) so it is
 * reproducible from an integer seed and tileable enough for our purposes.
 * Pure module: no DOM.
 * @module engine/noise
 */

import { hash2, hash1, smoothstep, lerp } from './util.js';

/** Tileable value noise in 2D. `period` wraps the lattice so patterns repeat. */
export function valueNoise2(x, y, seed = 0, period = 0) {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const xf = x - xi;
  const yf = y - yi;
  const w = (i, p) => (p ? ((i % p) + p) % p : i);
  const x0 = w(xi, period);
  const x1 = w(xi + 1, period);
  const y0 = w(yi, period);
  const y1 = w(yi + 1, period);
  const u = smoothstep(0, 1, xf);
  const v = smoothstep(0, 1, yf);
  const a = hash2(x0, y0, seed);
  const b = hash2(x1, y0, seed);
  const c = hash2(x0, y1, seed);
  const d = hash2(x1, y1, seed);
  return lerp(lerp(a, b, u), lerp(c, d, u), v);
}

/** Fractal Brownian motion. Returns roughly [0, 1]. */
export function fbm2(x, y, octaves = 4, seed = 0, lacunarity = 2.03, gain = 0.5) {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let fx = x;
  let fy = y;
  for (let i = 0; i < octaves; i++) {
    sum += amp * valueNoise2(fx, fy, seed + i * 131);
    norm += amp;
    amp *= gain;
    fx *= lacunarity;
    fy *= lacunarity;
  }
  return norm ? sum / norm : 0;
}

/** Ridged noise — good for paper fibres and watercolor granulation clumps. */
export function ridged2(x, y, octaves = 3, seed = 0) {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let fx = x;
  let fy = y;
  for (let i = 0; i < octaves; i++) {
    const n = 1 - Math.abs(valueNoise2(fx, fy, seed + i * 97) * 2 - 1);
    sum += amp * n;
    norm += amp;
    amp *= 0.5;
    fx *= 2.11;
    fy *= 2.11;
  }
  return norm ? sum / norm : 0;
}

/**
 * 1D scratch noise along a stroke — used for bristle wobble and brush-mark
 * texture along the direction of travel.
 */
export function scratch1(x, seed = 0, octaves = 3) {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let fx = x;
  for (let i = 0; i < octaves; i++) {
    const i0 = Math.floor(fx);
    const t = smoothstep(0, 1, fx - i0);
    const a = hash1(i0, seed + i * 71);
    const b = hash1(i0 + 1, seed + i * 71);
    sum += amp * lerp(a, b, t);
    norm += amp;
    amp *= 0.5;
    fx *= 2.17;
  }
  return norm ? sum / norm : 0;
}

/** Cheap deterministic jitter for a stamp index — no PRNG state needed. */
export function jitter(index, axis = 0, seed = 0) {
  return hash2(index * 3 + axis, index * 7 + axis * 11, seed) * 2 - 1;
}
