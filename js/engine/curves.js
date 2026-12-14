/**
 * curves.js — response shaping for pressure / velocity / tilt input.
 * A "response" maps a normalised input [0,1] onto an output [0,1] and then
 * into an output range, exactly like the pressure curves in a desktop app but
 * parameterised so every brush can have its own feel.
 * Pure module: no DOM.
 * @module engine/curves
 */

import { clamp01, lerp, smoothstep } from './util.js';

export const CURVE_KINDS = [
  'linear',
  'soft',
  'firm',
  'expose',
  'multiply',
  's-curve',
  'step',
  'log',
];

/**
 * Shape t∈[0,1] according to a named curve.
 * `k` (0..1) controls how aggressive the shaping is.
 */
export function shape(t, kind = 'linear', k = 0.5) {
  t = clamp01(t);
  switch (kind) {
    case 'soft': // light touch already gives a lot — good for inks
      return Math.pow(t, lerp(2.2, 0.45, k));
    case 'firm': // needs real pressure
      return Math.pow(t, lerp(0.45, 2.4, k));
    case 'expose':
      return 1 - Math.pow(1 - t, lerp(1.2, 4.5, k));
    case 'multiply':
      return Math.pow(t, lerp(1.2, 5.0, k));
    case 's-curve': {
      const m = smoothstep(0, 1, t);
      return lerp(t, m, k);
    }
    case 'step': {
      const edge = 0.5 - k * 0.4;
      return smoothstep(edge, edge + Math.max(0.02, 0.5 - k * 0.46), t);
    }
    case 'log':
      return Math.log1p(t * (1 + 30 * k)) / Math.log(2 + 30 * k);
    case 'linear':
    default:
      return t;
  }
}

/**
 * Full response: input → shaped → mapped into [outMin, outMax].
 * `amount` scales how much the response deviates from `neutral`.
 */
export function response(input, {
  kind = 'linear',
  k = 0.5,
  amount = 1,
  outMin = 0,
  outMax = 1,
  neutral = null,
} = {}) {
  const s = shape(input, kind, k);
  const lo = neutral === null ? outMin : lerp(neutral, outMin, amount);
  const hi = neutral === null ? outMax : lerp(neutral, outMax, amount);
  return lerp(lo, hi, s);
}

/**
 * Pressure → tip size. Zero pressure still yields minFactor of the nominal
 * size so a hairline is possible without the stroke vanishing.
 */
export function sizeFromPressure(pressure, size, minFactor = 0.15, amount = 1, kind = 'soft', k = 0.5) {
  const shaped = shape(clamp01(pressure), kind, k);
  const full = size;
  const min = size * minFactor;
  // amount = 0 → pressure ignored; amount = 1 → full min..size travel.
  return lerp(full, min, amount) + (full - lerp(full, min, amount)) * shaped;
}

/** Velocity response: faster travel thins / fades a mark (calligraphic feel). */
export function speedFactor(speedNorm, amount = 0, min = 0.35) {
  if (amount <= 0) return 1;
  return lerp(1, min, clamp01(speedNorm) * amount);
}

/** Tilt response: 0 = pen upright (round tip), 1 = fully laid down. */
export function tiltRoundness(tiltNorm, amount = 1, minRoundness = 0.12) {
  return lerp(1, minRoundness, clamp01(tiltNorm) * clamp01(amount));
}

/**
 * Taper curve used for stroke entry/exit. u∈[0,1] is normalised distance
 * travelled from the taper origin; returns a width multiplier.
 */
export function taperCurve(u, ease = 0.55) {
  u = clamp01(u);
  const s = smoothstep(0, 1, u);
  return lerp(u, s, ease);
}

/** Build a printable lookup table of a curve (used by the curve editor UI). */
export function curveTable(kind, k, n = 33) {
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = shape(i / (n - 1), kind, k);
  return out;
}
