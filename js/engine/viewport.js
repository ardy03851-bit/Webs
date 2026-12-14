/**
 * viewport.js — the pan/zoom transform between canvas pixels and screen points.
 *
 * `s` is CSS pixels per document pixel. On an iPad the document backing store is
 * built at the native panel resolution, so a freshly fitted canvas has s ≈ 0.5
 * and brush sizes read as physical marks on a real sheet of paper.
 * @module engine/viewport
 */

import { clamp } from './util.js';

export class Viewport {
  constructor({ s = 1, tx = 0, ty = 0 } = {}) {
    this.s = s;
    this.tx = tx;
    this.ty = ty;
  }

  fit(docW, docH, stageW, stageH, margin = 0.96) {
    const s = Math.min(stageW / docW, stageH / docH) * margin;
    this.s = s;
    this.tx = (stageW - docW * s) / 2;
    this.ty = (stageH - docH * s) / 2;
    return this;
  }

  /** Screen point (CSS px, stage-relative) → document pixel. */
  toDoc(x, y) {
    return { x: (x - this.tx) / this.s, y: (y - this.ty) / this.s };
  }

  toScreen(x, y) {
    return { x: x * this.s + this.tx, y: y * this.s + this.ty };
  }

  zoomAt(factor, cx, cy, min = 0.05, max = 24) {
    const ns = clamp(this.s * factor, min, max);
    const k = ns / this.s;
    this.tx = cx - (cx - this.tx) * k;
    this.ty = cy - (cy - this.ty) * k;
    this.s = ns;
    return this;
  }

  panBy(dx, dy) {
    this.tx += dx;
    this.ty += dy;
    return this;
  }

  /** Bake the dpr + pan/zoom into a 2d context. */
  apply(ctx, dpr) {
    ctx.setTransform(dpr * this.s, 0, 0, dpr * this.s, dpr * this.tx, dpr * this.ty);
  }

  clone() {
    return new Viewport({ s: this.s, tx: this.tx, ty: this.ty });
  }
}
