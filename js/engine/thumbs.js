/**
 * thumbs.js — brush previews rendered by the real engine.
 *
 * Every swatch in the library rail is an actual stroke produced by the same
 * Painter + StrokeBuilder the canvas uses, at a fraction of the size. No mock
 * previews, no PNG sprites: if the engine changes, the library changes with it.
 * @module engine/thumbs
 */

import { makeCanvas, DabCache } from './textures.js';
import { Painter } from './paint.js';
import { StrokeBuilder } from './stroke.js';
import { normalizeBrush } from './params.js';

let sharedCache = null;

/**
 * @param {object} brush normalised brush parameters
 * @param {object} opts {w, h, color, bg, paperPattern, field, scale}
 * @returns {HTMLCanvasElement}
 */
export function renderThumb(brush, opts = {}) {
  const w = Math.round(opts.w || 96);
  const h = Math.round(opts.h || 56);
  const color = opts.color || { r: 26, g: 30, b: 38 };
  const { canvas, ctx } = makeCanvas(w, h, { alpha: true, willReadFrequently: true });
  if (opts.bg) {
    ctx.fillStyle = opts.bg;
    ctx.fillRect(0, 0, w, h);
  }

  const scale = opts.scale || 0.2;
  const b = normalizeBrush({
    ...brush,
    size: Math.max(2, Math.min(brush.size * scale, Math.min(w, h) * 0.34)),
    minSize: brush.minSize,
    stabilizer: Math.min(0.35, brush.stabilizer),
    lead: 0,
    tooth: brush.tooth * 0.5,
  });

  const painter = new Painter({
    ctx,
    width: w,
    height: h,
    dabs: sharedCache || (sharedCache = new DabCache(500, 96)),
    env: {
      field: opts.field || null,
      toothPattern: opts.paperPattern ? ctx.createPattern(opts.paperPattern, 'repeat') : null,
      toothStrength: 0.5,
      pigment: { r: 60, g: 60, b: 70 },
      lightAngle: -2.2,
    },
  });
  if (b.mix > 0) {
    painter.setUnderSampler(() => ({ r: 198, g: 176, b: 140 }));
  }

  const builder = new StrokeBuilder({
    brush: b,
    color,
    seed: 1234,
    doc: { width: w, height: h },
    symmetry: { mode: 'none' },
    sink: painter,
  });

  // an S-curve with a pressure swell in the middle: shows taper, width and grain
  const samples = [];
  const n = 46;
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1);
    samples.push({
      t: 1000 + i * 6,
      x: w * 0.1 + t * w * 0.8,
      y: h * 0.5 + Math.sin(t * Math.PI * 1.55 - 0.2) * h * 0.22,
      p: Math.pow(Math.sin(t * Math.PI), 0.55) * 0.92 + 0.08,
      tilt: 0.25,
      az: -0.6 + t * 0.5,
      altitude: Math.PI / 2 - 0.4,
    });
  }
  builder.begin(samples[0]);
  for (let i = 1; i < samples.length; i++) builder.move(samples[i]);
  // keep the spray brushes alive without stretching the canvas
  for (let i = 1; i <= 6; i++) builder.tick(1000 + (n + i) * 6);
  builder.end(samples[samples.length - 1]);
  return canvas;
}

/**
 * Draw a thumb into an existing canvas (keeps allocation low while scrolling).
 */
export function paintThumbInto(target, brush, opts) {
  const src = renderThumb(brush, { w: target.width, h: target.height, ...opts });
  const ctx = target.getContext('2d');
  ctx.clearRect(0, 0, target.width, target.height);
  ctx.drawImage(src, 0, 0);
}
