/**
 * color.js — colour model + paint mixing helpers.
 * The engine works in 8-bit RGB internally (fast to key sprite caches) and
 * keeps HSV around for the picker and for colour dynamics.
 * Pure module: no DOM.
 * @module engine/color
 */

import { clamp, clamp01, lerp } from './util.js';

export function hexToRgb(hex) {
  let h = String(hex).trim().replace(/^#/, '');
  if (h.length === 3) h = h.split('').map((c) => c + c).join('');
  const n = parseInt(h.slice(0, 6), 16);
  if (Number.isNaN(n)) return { r: 0, g: 0, b: 0 };
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

export function rgbToHex(r, g, b) {
  const to = (v) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0');
  return `#${to(r)}${to(g)}${to(b)}`;
}

export function rgbToHsv(r, g, b) {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;
  let h = 0;
  if (d > 0) {
    if (max === rn) h = ((gn - bn) / d) % 6;
    else if (max === gn) h = (bn - rn) / d + 2;
    else h = (rn - gn) / d + 4;
    h = (h * 60 + 360) % 360;
  }
  const s = max === 0 ? 0 : d / max;
  return { h, s, v: max };
}

export function hsvToRgb(h, s, v) {
  const hh = ((h % 360) + 360) % 360;
  const ss = clamp01(s);
  const vv = clamp01(v);
  const c = vv * ss;
  const x = c * (1 - Math.abs(((hh / 60) % 2) - 1));
  const m = vv - c;
  let r = 0;
  let g = 0;
  let b = 0;
  if (hh < 60) [r, g, b] = [c, x, 0];
  else if (hh < 120) [r, g, b] = [x, c, 0];
  else if (hh < 180) [r, g, b] = [0, c, x];
  else if (hh < 240) [r, g, b] = [0, x, c];
  else if (hh < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  return {
    r: Math.round(clamp(r + m, 0, 1) * 255),
    g: Math.round(clamp(g + m, 0, 1) * 255),
    b: Math.round(clamp(b + m, 0, 1) * 255),
  };
}

export function css({ r, g, b }, a = 1) {
  return a >= 1 ? `rgb(${r},${g},${b})` : `rgba(${r},${g},${b},${a})`;
}

export function packRGB({ r, g, b }) {
  return ((r & 255) << 16) | ((g & 255) << 8) | (b & 255);
}

export function unpackRGB(int) {
  return { r: (int >> 16) & 255, g: (int >> 8) & 255, b: int & 255 };
}

/** Linear RGB mix — cheap approximation of wet paint blending. */
export function mix(a, b, t) {
  return {
    r: Math.round(lerp(a.r, b.r, clamp01(t))),
    g: Math.round(lerp(a.g, b.g, clamp01(t))),
    b: Math.round(lerp(a.b, b.b, clamp01(t))),
  };
}

/** Kubelka-Munk absorption coefficient for a reflectance value. */
export function ksFromReflectance(R) {
  const r = clamp(R, 0.004, 0.996);
  return (1 - r) * (1 - r) / (2 * r);
}

/** Inverse of ksFromReflectance. */
export function reflectanceFromKs(ks) {
  const k = Math.max(0, ks);
  return 1 + k - Math.sqrt(k * k + 2 * k);
}

/**
 * Physically-motivated subtractive mixing: average absorption coefficients and
 * convert back, so blue + yellow makes green instead of the muddy grey a linear
 * mix gives. Used for wet-on-wet paint.
 */
export function mixSubtractive(a, b, t) {
  const k = clamp01(t);
  const chans = [a.r, a.g, a.b];
  const other = [b.r, b.g, b.b];
  const out = [0, 1, 2].map((i) => {
    const ks = lerp(ksFromReflectance(chans[i] / 255), ksFromReflectance(other[i] / 255), k);
    return Math.round(clamp(reflectanceFromKs(ks) * 255, 0, 255));
  });
  return { r: out[0], g: out[1], b: out[2] };
}

export function luminance({ r, g, b }) {
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
}

export function shade(c, amount) {
  // amount > 0 lightens toward white, < 0 darkens toward black
  if (amount >= 0) return mix(c, { r: 255, g: 255, b: 255 }, amount);
  return mix(c, { r: 0, g: 0, b: 0 }, -amount);
}

export function multiply(c, m) {
  return { r: clamp(c.r * m, 0, 255), g: clamp(c.g * m, 0, 255), b: clamp(c.b * m, 0, 255) };
}

/** Jitter a colour for colour dynamics. Returns ints so cache keys are stable. */
export function jitterColor(c, { hue = 0, sat = 0, val = 0 } = {}, rnd = Math.random) {
  if (!hue && !sat && !val) return { r: c.r, g: c.g, b: c.b };
  const { h, s, v } = rgbToHsv(c.r, c.g, c.b);
  return hsvToRgb(
    h + (rnd() * 2 - 1) * hue,
    clamp01(s + (rnd() * 2 - 1) * sat),
    clamp01(v + (rnd() * 2 - 1) * val),
  );
}

/** Snap to the 5-bit-per-channel grid used by the sprite cache. */
export function quantize(c, bits = 5) {
  const step = 255 / ((1 << bits) - 1);
  const q = (v) => Math.round(clamp(v, 0, 255) / step) * step;
  return { r: Math.round(q(c.r)), g: Math.round(q(c.g)), b: Math.round(q(c.b)) };
}

export const PALETTE_DEFAULT = [
  '#101418', '#4b5563', '#9aa5b1', '#f4f1ea', '#ffffff',
  '#b91c1c', '#e4572e', '#f2a541', '#f6e7a1', '#8c6d3f',
  '#1f6f5c', '#57cc99', '#cfe8d8', '#2b4c7e', '#5b8bd0',
  '#98c1d9', '#5e3a95', '#a97ede', '#e07aa8', '#f7cfe0',
];
