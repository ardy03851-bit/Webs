/**
 * stabilizer.js — input smoothing ("streamline") for the brush engine.
 *
 * Two stages:
 *  1. A One Euro filter (Casiez et al. CHI 2012) which removes the jitter of a
 *     stylus while keeping fast strokes responsive — the cutoff rises with
 *     speed, so slow movement is heavily smoothed and quick movement is not.
 *  2. An optional velocity lookahead that *predicts* forward along the current
 *     direction, which cancels most of the perceived lag between the nib and
 *     the Apple Pencil tip.
 *
 * The class is written so it can run headless in tests (it takes explicit
 * timestamps rather than reading a clock).
 * @module engine/stabilizer
 */

import { clamp, clamp01, lerp, approach } from './util.js';

class LowPass {
  constructor() {
    this.y = 0;
    this.s = 0;
    this.initialised = false;
  }

  filter(x, alpha) {
    if (!this.initialised) {
      this.y = x;
      this.s = x;
      this.initialised = true;
      return x;
    }
    const a = clamp(alpha, 0, 1);
    this.s = a * x + (1 - a) * this.s;
    return this.s;
  }

  last() {
    return this.s;
  }

  reset() {
    this.initialised = false;
  }
}

class OneEuro {
  constructor({ minCutoff = 1.0, beta = 0.007, dCutoff = 1.0 } = {}) {
    this.minCutoff = minCutoff;
    this.beta = beta;
    this.dCutoff = dCutoff;
    this.x = new LowPass();
    this.dx = new LowPass();
    this.t = null;
  }

  alpha(cutoff, dt) {
    const tau = 1 / (2 * Math.PI * cutoff);
    return 1 / (1 + tau / dt);
  }

  tune(minCutoff, beta, dCutoff) {
    this.minCutoff = minCutoff;
    this.beta = beta;
    this.dCutoff = dCutoff;
  }

  /** @param {number} t seconds @param {number} x value */
  filter(t, x) {
    if (this.t === null) {
      this.t = t;
      this.x.filter(x, 1);
      this.dx.filter(0, 1);
      return this.x.last();
    }
    let dt = t - this.t;
    if (dt <= 0) dt = 1 / 1000;
    if (dt > 0.5) dt = 0.5; // long gap → treat as a fresh move
    this.t = t;
    const dx = (x - this.x.last()) / dt;
    const edx = this.dx.filter(dx, this.alpha(this.dCutoff, dt));
    const cutoff = this.minCutoff + this.beta * Math.abs(edx);
    return this.x.filter(x, this.alpha(cutoff, dt));
  }

  reset() {
    this.x.reset();
    this.dx.reset();
    this.t = null;
  }
}

export { OneEuro, LowPass };

/**
 * StrokeSmoother — the thing the stroke builder actually uses.
 *
 * @param {object} opts
 * @param {number} opts.strength 0..1 amount of streamline
 * @param {number} opts.autoSpeed 0..1 how much smoothing relaxes at speed
 * @param {number} opts.lead      0..1 lookahead prediction strength
 * @param {number} opts.latency   ms of extra prediction
 */
export class StrokeSmoother {
  constructor({ strength = 0.35, autoSpeed = 0.8, lead = 0.12, latency = 0 } = {}) {
    this.strength = 0;
    this.autoSpeed = 0;
    this.lead = 0;
    this.latency = 0;
    this.fx = new OneEuro();
    this.fy = new OneEuro();
    this.vx = new LowPass();
    this.vy = new LowPass();
    this.prev = null;
    this.set({ strength, autoSpeed, lead, latency });
  }

  set({ strength, autoSpeed, lead, latency } = {}) {
    if (strength !== undefined) this.strength = clamp01(strength);
    if (autoSpeed !== undefined) this.autoSpeed = clamp01(autoSpeed);
    if (lead !== undefined) this.lead = clamp01(lead);
    if (latency !== undefined) this.latency = Math.max(0, latency);
    // 0.9 Hz is very lazy; 8 Hz is nearly raw. The Apple Pencil reports at
    // ~240 Hz, so the difference is audible in the line quality.
    const minCutoff = lerp(7.5, 0.75, this.strength ** 1.35);
    const beta = lerp(0.9, 0.02, this.autoSpeed);
    this.fx.tune(minCutoff, beta, 1.4);
    this.fy.tune(minCutoff, beta, 1.4);
    return this;
  }

  reset() {
    this.fx.reset();
    this.fy.reset();
    this.vx.reset();
    this.vy.reset();
    this.prev = null;
  }

  /**
   * @param {number} tMs timestamp in milliseconds
   * @param {number} x raw doc-space x
   * @param {number} y raw doc-space y
   * @returns {{x:number,y:number,vx:number,vy:number,speed:number}}
   */
  process(tMs, x, y) {
    const t = tMs / 1000 + this.latency / 1000;
    const sx = this.fx.filter(t, x);
    const sy = this.fy.filter(t, y);
    let vx = 0;
    let vy = 0;
    if (this.prev) {
      const dt = Math.max(1e-4, t - this.prev.t);
      // velocity of the *smoothed* signal, itself lightly low-passed
      vx = this.vx.filter((sx - this.prev.x) / dt, 0.35);
      vy = this.vy.filter((sy - this.prev.y) / dt, 0.35);
    }
    this.prev = { t, x: sx, y: sy };
    let px = sx;
    let py = sy;
    if (this.lead > 0) {
      const horizon = this.lead * 0.09; // up to ~90 ms of prediction
      const maxShift = 26; // px, so prediction can never jump across the canvas
      let dx = vx * horizon;
      let dy = vy * horizon;
      const m = Math.hypot(dx, dy);
      if (m > maxShift) {
        dx *= maxShift / m;
        dy *= maxShift / m;
      }
      px += dx;
      py += dy;
    }
    return { x: px, y: py, vx, vy, speed: Math.hypot(vx, vy) };
  }
}

/** Simple first-order smoothing used for pressure / tilt channels. */
export class ChannelSmoother {
  constructor(tau = 12) {
    this.tau = tau;
    this.v = null;
  }

  reset(value = null) {
    this.v = value;
  }

  process(dtMs, target) {
    if (this.v === null) {
      this.v = target;
      return this.v;
    }
    this.v = approach(this.v, target, dtMs, this.tau);
    return this.v;
  }
}
