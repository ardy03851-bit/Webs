/**
 * util.js — math primitives for the brush engine.
 * Pure functions only: no DOM, safe to unit-test in node.
 * @module engine/util
 */

export const TAU = Math.PI * 2;
export const HALF_PI = Math.PI / 2;
export const DEG = Math.PI / 180;

/** Clamp to [a, b]. Defaults to [0, 1]. */
export function clamp(v, a = 0, b = 1) {
  return v < a ? a : v > b ? b : v;
}

export function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

export function lerp(a, b, t) {
  return a + (b - a) * t;
}

/** Inverse lerp, guarded against a zero-width range. */
export function invLerp(a, b, v) {
  return (v - a) / ((b - a) || 1e-9);
}

export function remap(v, inA, inB, outA, outB) {
  return lerp(outA, outB, clamp01(invLerp(inA, inB, v)));
}

export function smoothstep(e0, e1, x) {
  const t = clamp01(invLerp(e0, e1, x));
  return t * t * (3 - 2 * t);
}

export function smootherstep(e0, e1, x) {
  const t = clamp01(invLerp(e0, e1, x));
  return t * t * t * (t * (t * 6 - 15) + 10);
}

/** Shortest signed difference between two angles (radians). */
export function angleDelta(a, b) {
  let d = (b - a) % TAU;
  if (d > Math.PI) d -= TAU;
  if (d < -Math.PI) d += TAU;
  return d;
}

/** Frame-rate independent exponential approach. tau = time constant in ms. */
export function approach(current, target, dt, tau) {
  if (tau <= 0) return target;
  return current + (target - current) * (1 - Math.exp(-dt / tau));
}

export function dist(x0, y0, x1, y1) {
  const dx = x1 - x0;
  const dy = y1 - y0;
  return Math.hypot(dx, dy);
}

/** Deterministic 32-bit integer hash → unsigned int. */
export function hashi(n) {
  n = (n ^ 61) ^ (n >>> 16);
  n = (n + (n << 3)) | 0;
  n = n ^ (n >>> 4);
  n = Math.imul(n, 0x27d4eb2d);
  n = n ^ (n >>> 15);
  return n >>> 0;
}

/** Two-integer hash → [0,1). Stable across strokes for a given seed. */
export function hash2(x, y, seed = 0) {
  return (hashi((x | 0) * 374761393 + (y | 0) * 668265263 + (seed | 0) * 2654435761) & 0xffffff) / 0x1000000;
}

/** One-integer hash → [0,1). */
export function hash1(x, seed = 0) {
  return (hashi((x | 0) * 2246822519 + (seed | 0) * 3266489917) & 0xffffff) / 0x1000000;
}

/** Small, fast, seedable PRNG. Returns a function producing [0,1). */
export function rng(seed = 1) {
  let a = (seed >>> 0) || 1;
  return function next() {
    a = (a + 0x6d2b79f5) | 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 0x4294967296;
  };
}

/** Symmetric signed noise in [-1, 1] from a uniform generator. */
export function signed(next) {
  return next() * 2 - 1;
}

let uidCounter = 0;
export function uid(prefix = 'id') {
  uidCounter += 1;
  return `${prefix}-${Date.now().toString(36)}-${uidCounter.toString(36)}`;
}

/** Quantise a float to a bucket so it can be used in a cache key. */
export function bucket(v, steps) {
  return Math.round(clamp01(v) * steps);
}

export function now() {
  return (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
}

/** Round a rect outward to integer device pixels (history blits must align). */
export function intRect(x0, y0, x1, y1, w, h, grow = 0) {
  const bx = Math.max(0, Math.floor(x0) - grow);
  const by = Math.max(0, Math.floor(y0) - grow);
  const bx2 = Math.min(w, Math.ceil(x1) + grow);
  const by2 = Math.min(h, Math.ceil(y1) + grow);
  return { x: bx, y: by, w: Math.max(0, bx2 - bx), h: Math.max(0, by2 - by) };
}
