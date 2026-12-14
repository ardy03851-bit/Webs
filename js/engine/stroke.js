/**
 * stroke.js — the stroke builder.
 *
 * Turns a stream of stylus samples into the geometry every render mode needs:
 * either a stream of *dabs* placed by arc length (stamp / bristle / airbrush /
 * watercolour / impasto / eraser) or a stream of *segments* (ribbon). It owns:
 *
 *   · the stabiliser (streamline + lag compensation)
 *   · pressure / speed / tilt → size, alpha, roundness response curves
 *   · arc-length dab placement with per-dab variable spacing
 *   · entry + exit tapers, including velocity-driven exit taper
 *   · time-based spray emission for airbrushes
 *   · symmetry instancing and the stroke bounding box
 *
 * It has no idea what a canvas is — it talks to a `sink` object with
 * `begin() / dab() / segment() / end()`, which makes it testable headless.
 * The sink receives *reused* objects; it must consume them immediately.
 * @module engine/stroke
 */

import { clamp, clamp01, lerp, hash2, dist, TAU } from './util.js';
import { shape, response, sizeFromPressure, speedFactor, tiltRoundness, taperCurve } from './curves.js';
import { StrokeSmoother, ChannelSmoother } from './stabilizer.js';
import { hsvToRgb, rgbToHsv, mix as mixRgb, shade as shadeRgb } from './color.js';

/** Affine transforms for the symmetry modes. */
export function symmetryTransforms(sym, docW, docH) {
  const cx = sym.center ? sym.center.x : docW / 2;
  const cy = sym.center ? sym.center.y : docH / 2;
  const out = [{ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }];
  const rot = (rad) => ({ a: Math.cos(rad), b: Math.sin(rad), c: -Math.sin(rad), d: Math.cos(rad), e: cx, f: cy });
  const mirrorX = (m) => ({ a: -m.a, b: -m.b, c: m.c, d: m.d, e: 2 * cx * m.a + m.e, f: 2 * cx * m.b + m.f });
  const mirrorY = (m) => ({ a: m.a, b: m.b, c: -m.c, d: -m.d, e: 2 * cy * m.c + m.e, f: 2 * cy * m.d + m.f });
  switch (sym.mode) {
    case 'mirror-x':
      out.push(mirrorX(out[0]));
      break;
    case 'mirror-y':
      out.push(mirrorY(out[0]));
      break;
    case 'mirror-xy':
      out.push(mirrorX(out[0]), mirrorY(out[0]), { a: -1, b: 0, c: 0, d: -1, e: 2 * cx, f: 2 * cy });
      break;
    case 'radial': {
      const n = clamp(sym.count | 0 || 6, 2, 16);
      for (let i = 1; i < n; i++) out.push(rot((i * TAU) / n));
      if (sym.mirror) {
        const base = out.length;
        for (let i = 0; i < base; i++) out.push(mirrorX(out[i]));
      }
      break;
    }
    default:
      break;
  }
  return out;
}

function applyMatrix(m, x, y) {
  return { x: m.a * x + m.c * y + m.e, y: m.b * x + m.d * y + m.f };
}
function matrixAngle(m, angle) {
  const dx = m.a * Math.cos(angle) + m.c * Math.sin(angle);
  const dy = m.b * Math.cos(angle) + m.d * Math.sin(angle);
  return Math.atan2(dy, dx);
}
const IDENTITY = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };

export class StrokeBuilder {
  /**
   * @param {object} opts
   * @param {object} opts.brush  normalised brush parameters
   * @param {object} opts.color  {r,g,b} current paint colour
   * @param {object} opts.sink   {begin,dab,segment,end}
   * @param {{width:number,height:number}} opts.doc
   * @param {object} [opts.symmetry]
   * @param {number} [opts.seed]
   */
  constructor({ brush, color, sink, doc, symmetry, seed = 1 }) {
    this.b = brush;
    this.color = color || { r: 20, g: 20, b: 24 };
    this.sink = sink;
    this.doc = doc;
    this.seed = seed >>> 0;
    this.symmetry = symmetryTransforms(symmetry || { mode: 'none' }, doc.width, doc.height);
    this.hasSymmetry = this.symmetry.length > 1;

    this.smoother = new StrokeSmoother({
      strength: brush.stabilizer,
      autoSpeed: brush.autoSpeed,
      lead: brush.lead,
    });
    this.fPressure = new ChannelSmoother(14);
    this.fTilt = new ChannelSmoother(20);
    this.fAz = new ChannelSmoother(24);

    this.active = false;
    this.ended = false;
    this.prev = null;          // last committed attribute point
    this.carry = 0;            // arc length banked toward the next dab
    this.travel = 0;           // total path length so far
    this.stampIndex = 0;
    this.time = 0;             // last sample time (ms)
    this.lastT = null;         // for pressure / tilt channel smoothing
    this.bbox = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
    this.dabCount = 0;

    // per-stroke colour jitter, so a stroke has a coherent drift
    const rnd = (i) => hash2(i * 13, i * 29, this.seed);
    this.strokeTint = brush.colorPer === 'stroke' || brush.colorPer === 'slow'
      ? this._jitterColor(rnd(7))
      : { ...this.color };
    this.nibDir = brush.nibAngle * (Math.PI / 180); // broad-nib orientation, dragged along

    // scratch objects reused for every emission (zero allocation per dab)
    this._dab = {
      x: 0, y: 0, r: 1, rx: 1, ry: 1, angle: 0, alpha: 0, color: this.color,
      pressure: 0, speed: 0, size: 1, hardness: brush.hardness, index: 0,
      travel: 0, seed: 0, tilt: 0, az: 0, mode: brush.mode, brush: brush,
    };
    this._seg = {
      x0: 0, y0: 0, x1: 0, y1: 0, w0: 1, w1: 1, angle0: 0, angle1: 0,
      alpha: 0, color: this.color, pressure: 0, speed: 0, index: 0,
      brush, nib0: 0, nib1: 0, travel: 0,
    };
  }

  _jitterColor(r) {
    const b = this.b;
    if (!b.hueJitter && !b.satJitter && !b.valJitter) return { ...this.color };
    const { h, s, v } = rgbToHsv(this.color.r, this.color.g, this.color.b);
    return hsvToRgb(
      h + (r() - 0.5) * 2 * b.hueJitter,
      clamp01(s + (r() - 0.5) * 2 * b.satJitter),
      clamp01(v + (r() - 0.5) * 2 * b.valJitter),
    );
  }

  /** Pen altitude (0 = flat on glass, PI/2 = vertical) → 0..1 "laid down". */
  static tiltFromAltitude(altitude) {
    if (typeof altitude !== 'number' || !Number.isFinite(altitude)) return 0;
    return clamp01(1 - altitude / (Math.PI / 2));
  }

  // ---------------------------------------------------------------- lifecycle

  begin(sample) {
    this.active = true;
    this.lastT = null;
    const s = this._sample(sample);
    this.sink && this.sink.begin && this.sink.begin(this);
    this.prev = this._attrs(s);
    this.time = s.t;
    // opening dab / cap so a tap leaves a mark of the right size
    if (this.b.mode === 'ribbon') {
      this._emitSegment(this.prev, this.prev, true);
    } else {
      this._emitDab(this.prev, 1);
    }
    return this;
  }

  move(sample) {
    if (!this.active || this.ended) return this;
    const s = this._sample(sample);
    const pt = this._attrs(s);
    const dt = Math.max(0.5, s.t - this.time);
    this.time = s.t;
    this._walk(this.prev, pt);
    this._spray(this.prev, dt);
    this.prev = pt;
    return this;
  }

  /** Called from the render loop while the pen is held still. */
  tick(tMs) {
    if (!this.active || this.ended || !this.prev) return this;
    const dt = Math.max(0.5, tMs - this.time);
    this.time = tMs;
    this._spray(this.prev, dt, true);
    return this;
  }

  end(sample) {
    if (!this.active || this.ended) return null;
    this.ended = true;
    if (sample) {
      const s = this._sample(sample);
      const pt = this._attrs(s);
      this._walk(this.prev, pt);
      this.prev = pt;
    }
    this._taper();
    const bbox = this._finishBbox();
    this.sink && this.sink.end && this.sink.end(this, bbox);
    this.active = false;
    return bbox;
  }

  // ------------------------------------------------------------------ samples

  _sample(raw) {
    const sm = this.smoother.process(raw.t, raw.x, raw.y);
    const dt = this.lastT === null ? 4 : Math.max(0.5, Math.min(120, raw.t - this.lastT));
    this.lastT = raw.t;
    const p = this.fPressure.process(dt, clamp01(raw.p != null ? raw.p : 0.5));
    let tilt = raw.tilt;
    if (typeof tilt !== 'number' || !Number.isFinite(tilt)) {
      tilt = StrokeBuilder.tiltFromAltitude(raw.altitude);
    }
    return {
      t: raw.t,
      x: sm.x,
      y: sm.y,
      p,
      tilt: this.fTilt.process(dt, clamp01(tilt)),
      az: raw.az,
      speed: Math.hypot(sm.vx, sm.vy), // doc px / second
      dir: Math.atan2(sm.vy, sm.vx),
    };
  }

  /** Convert a stabilised sample into full drawing attributes. */
  _attrs(s) {
    const b = this.b;
    const speedNorm = clamp01(s.speed / Math.max(60, b.minSpeed));

    let size = sizeFromPressure(s.p, b.size, b.minSize, b.pSize, b.pSizeCurve, 0.5);
    size *= speedFactor(speedNorm, b.speedSize, 0.4);

    // entry taper: ramp the tip open over the first few millimetres
    if (b.taperIn > 0) {
      const open = taperCurve(clamp01(this.travel / Math.max(1, b.taperIn * b.size * 1.2)), 0.5);
      size *= lerp(1, Math.max(0.03, open), b.taperIn);
    }

    // tip flatness from pen tilt (a real pencil side-stroke)
    let roundness = b.roundness;
    if (b.tiltRound > 0) {
      const flat = tiltRoundness(s.tilt * b.tiltRound, 1, Math.max(0.03, b.roundness * 0.25));
      roundness = Math.min(roundness, flat);
    }

    let angle;
    switch (b.angleMode) {
      case 'fixed':
        angle = b.angle * (Math.PI / 180);
        break;
      case 'azimuth':
        angle = (typeof s.az === 'number' && Number.isFinite(s.az))
          ? lerp(s.dir, s.az, clamp01(b.azimuthAngle || 1))
          : s.dir;
        break;
      case 'tilt':
        angle = (typeof s.az === 'number' && Number.isFinite(s.az))
          ? lerp(s.dir, s.az + Math.PI / 2, clamp01(b.azimuthAngle || 1))
          : s.dir;
        break;
      default:
        angle = s.dir;
    }
    angle += hash2(this.stampIndex, 3, this.seed) * 2 * b.jitterAngle * Math.PI - b.jitterAngle * Math.PI;

    let alpha = b.flow * response(s.p, {
      kind: b.pAlphaCurve, k: 0.5, amount: b.pAlpha, outMin: 0, outMax: 1, neutral: 1,
    });
    alpha *= speedFactor(speedNorm, b.speedAlpha, 0.35);
    alpha *= 1 - b.jitterAlpha * (0.5 - hash2(this.stampIndex, 11, this.seed));

    let color = this.strokeTint;
    if (b.colorPer === 'stamp') {
      color = this._jitterColor(() => hash2(this.stampIndex, 17, this.seed));
    } else if (b.colorPer === 'slow') {
      const phase = 0.5 + 0.5 * Math.sin(this.travel * 0.012 + this.seed);
      color = mixRgb(this.color, this.strokeTint, phase);
    }
    if (b.pressureTint > 0) {
      color = shadeRgb(color, -0.16 * b.pressureTint * s.p + 0.05 * b.pressureTint * (1 - s.p));
    }

    // broad nib dragged behind the direction of travel
    if (b.nibOn) {
      const lag = clamp01(b.nibLag);
      const target = s.dir;
      let d = target - this.nibDir;
      while (d > Math.PI) d -= TAU;
      while (d < -Math.PI) d += TAU;
      this.nibDir += d * (1 - lag * 0.85);
    }

    return {
      x: s.x, y: s.y, size, roundness, angle, alpha, color,
      pressure: s.p, speed: s.speed, dir: s.dir, tilt: s.tilt, az: s.az,
      nib: this.nibDir,
    };
  }

  // --------------------------------------------------------------- emission

  _dabSpacing(a) {
    const b = this.b;
    if (b.mode === 'ribbon') return clamp(a.size * 0.28, 1.2, 9);
    const base = Math.max(0.6, b.spacing * a.size * (b.mode === 'airbrush' ? 2.4 : 1));
    const min = b.mode === 'smudge' ? Math.max(1, a.size * 0.06) : 0.8;
    return Math.max(min, base);
  }

  _walk(p0, p1) {
    const L = dist(p0.x, p0.y, p1.x, p1.y);
    this.travel += L;
    if (this.b.mode === 'ribbon') {
      // dense, near-constant vertex spacing gives smooth width transitions
      const step = clamp(Math.max(p0.size, p1.size) * 0.3, 1.4, 8);
      let d = this.carry;
      if (L < 0.05) {
        this.carry = 0;
        return;
      }
      let guard = 0;
      while (d <= L && guard++ < 4000) {
        const t0 = Math.max(0, (d - step) / L);
        const t1 = Math.min(1, d / L);
        this._emitSegment(this._lerpAttrs(p0, p1, t0), this._lerpAttrs(p0, p1, t1));
        d += step;
      }
      this.carry = d - L;
      return;
    }
    if (L < 0.02) return;
    let d = this.carry;
    let guard = 0;
    while (guard++ < 6000) {
      const t = L > 0 ? d / L : 1;
      const a = this._lerpAttrs(p0, p1, Math.min(1, t));
      this._emitDab(a);
      const sp = this._dabSpacing(a);
      d += sp;
      if (d > L) {
        this.carry = d - L;
        return;
      }
    }
    this.carry = 0;
  }

  _lerpAttrs(p0, p1, t) {
    if (t <= 0) return p0;
    if (t >= 1) return p1;
    let nd = p1.nib - p0.nib;
    while (nd > Math.PI) nd -= TAU;
    while (nd < -Math.PI) nd += TAU;
    return {
      x: lerp(p0.x, p1.x, t),
      y: lerp(p0.y, p1.y, t),
      size: lerp(p0.size, p1.size, t),
      roundness: lerp(p0.roundness, p1.roundness, t),
      angle: p0.angle + (p1.angle - p0.angle) * t,
      alpha: lerp(p0.alpha, p1.alpha, t),
      color: p0.color,
      pressure: lerp(p0.pressure, p1.pressure, t),
      speed: lerp(p0.speed, p1.speed, t),
      tilt: lerp(p0.tilt, p1.tilt, t),
      az: t < 0.5 ? p0.az : p1.az,
      nib: p0.nib + nd * t,
      dir: p0.dir + (p1.dir - p0.dir) * t,
    };
  }

  _emitDab(a, extraScale = 1, extraAlpha = 1) {
    const b = this.b;
    const i = this.stampIndex++;
    const jitterR = 1 + (hash2(i, 5, this.seed) * 2 - 1) * b.jitterSize;
    const size = Math.max(0.35, a.size * jitterR * extraScale);
    const radius = size * 0.5;
    const ry = Math.max(0.3, radius * Math.max(0.04, a.roundness));
    const rx = Math.max(0.3, radius);
    const d = this._dab;
    d.x = a.x;
    d.y = a.y;
    d.size = size;
    d.rx = rx;
    d.ry = ry;
    d.angle = a.angle;
    d.alpha = clamp01(a.alpha * extraAlpha);
    d.color = a.color;
    d.pressure = a.pressure;
    d.speed = clamp01(a.speed / Math.max(60, b.minSpeed));
    d.hardness = b.hardness;
    d.index = i;
    d.travel = this.travel;
    d.seed = (hash2(i, 1, this.seed) * 1e9) | 0;
    d.tilt = a.tilt;
    d.az = a.az;
    d.nib = a.nib;
    d.dir = a.dir;
    d.scatter = b.scatter;

    if (b.scatter > 0) {
      const sx = (hash2(i, 21, this.seed) * 2 - 1) * b.scatter * radius;
      const sy = (hash2(i, 23, this.seed) * 2 - 1) * b.scatter * radius;
      d.x += sx;
      d.y += sy;
    }
    this.dabCount++;

    const pad = Math.max(rx, ry) * (1 + b.scatter) + 2;

    if (!this.hasSymmetry) {
      this._grow(d.x, d.y, pad);
      this.sink.dab(d, b);
      return;
    }
    for (const m of this.symmetry) {
      const p = applyMatrix(m, d.x, d.y);
      this._grow(p.x, p.y, pad);
      const savedX = d.x;
      const savedY = d.y;
      const savedA = d.angle;
      const savedN = d.nib;
      d.x = p.x;
      d.y = p.y;
      d.angle = matrixAngle(m, d.angle);
      d.nib = matrixAngle(m, savedN);
      if (m.a * m.d < 0) d.angle = -d.angle;
      this.sink.dab(d, b);
      d.x = savedX;
      d.y = savedY;
      d.angle = savedA;
      d.nib = savedN;
    }
  }

  _emitSegment(p0, p1, isStart = false) {
    const b = this.b;
    const s = this._seg;
    s.x0 = p0.x;
    s.y0 = p0.y;
    s.x1 = p1.x;
    s.y1 = p1.y;
    s.w0 = Math.max(0.25, p0.size * (b.nibOn ? b.nibWidth : 1));
    s.w1 = Math.max(0.25, p1.size * (b.nibOn ? b.nibWidth : 1));
    s.thick0 = s.w0 * Math.max(0.04, b.nibThick);
    s.thick1 = s.w1 * Math.max(0.04, b.nibThick);
    s.nib0 = p0.nib;
    s.nib1 = p1.nib;
    s.alpha = clamp01(p1.alpha);
    s.color = p1.color;
    s.pressure = p1.pressure;
    s.speed = clamp01(p1.speed / Math.max(60, b.minSpeed));
    s.index = isStart ? 0 : this.stampIndex++;
    s.travel = this.travel;
    s.roundness = Math.max(0.05, p1.roundness);
    s.angle = p1.angle;
    s.tilt = p1.tilt;
    const pad = Math.max(s.w0, s.w1) * 0.5 + 2;
    if (!this.hasSymmetry) {
      this._grow(s.x0, s.y0, pad);
      this._grow(s.x1, s.y1, pad);
      this.sink.segment(s, b);
      return;
    }
    for (const m of this.symmetry) {
      const a0 = applyMatrix(m, s.x0, s.y0);
      const a1 = applyMatrix(m, s.x1, s.y1);
      this._grow(a0.x, a0.y, pad);
      this._grow(a1.x, a1.y, pad);
      const sx0 = s.x0;
      const sy0 = s.y0;
      const sx1 = s.x1;
      const sy1 = s.y1;
      const sn0 = s.nib0;
      const sn1 = s.nib1;
      const sa = s.angle;
      s.x0 = a0.x;
      s.y0 = a0.y;
      s.x1 = a1.x;
      s.y1 = a1.y;
      s.nib0 = matrixAngle(m, sn0);
      s.nib1 = matrixAngle(m, sn1);
      s.angle = matrixAngle(m, sa);
      if (m.a * m.d < 0) {
        s.nib0 = -s.nib0;
        s.nib1 = -s.nib1;
        s.angle = -s.angle;
      }
      this.sink.segment(s, b);
      s.x0 = sx0;
      s.y0 = sy0;
      s.x1 = sx1;
      s.y1 = sy1;
      s.nib0 = sn0;
      s.nib1 = sn1;
      s.angle = sa;
    }
  }

  /** Time-based emission (airbrush / spray), also used for "held" strokes. */
  _spray(a, dtMs, stationary = false) {
    const b = this.b;
    if (!b.rate) return;
    if (b.mode !== 'airbrush' && stationary) return;
    this.sprayAcc = (this.sprayAcc || 0) + (b.rate * dtMs) / 1000;
    let n = Math.floor(this.sprayAcc);
    if (n <= 0) return;
    n = Math.min(n, 90);
    this.sprayAcc -= Math.floor(this.sprayAcc);
    for (let i = 0; i < n; i++) {
      this._emitDab(a, 0.55 + hash2(this.stampIndex + i, 31, this.seed) * 0.9, 1);
    }
  }

  /** Velocity-driven exit taper: lifts while moving leave a real flick. */
  _taper() {
    const b = this.b;
    const a = this.prev;
    if (!a) return;
    const speedNorm = clamp01(a.speed / Math.max(60, b.minSpeed));
    const len = b.taperOut * (a.size * 1.2 + speedNorm * b.size * 3.2);
    if (len < 1.5) return;
    const dir = a.dir;
    const ux = Math.cos(dir);
    const uy = Math.sin(dir);
    const stepLen = b.mode === 'ribbon'
      ? clamp(a.size * 0.3, 1.4, 8)
      : Math.max(0.8, b.spacing * a.size);
    const steps = Math.max(3, Math.min(90, Math.round(len / stepLen)));
    let prevPt = a;
    for (let i = 1; i <= steps; i++) {
      const u = i / steps;
      const k = taperCurve(1 - u, 0.5);
      const pt = {
        x: a.x + ux * len * u,
        y: a.y + uy * len * u,
        size: Math.max(0.25, a.size * k),
        roundness: a.roundness,
        angle: a.angle,
        alpha: a.alpha * k,
        color: a.color,
        pressure: a.pressure * k,
        speed: a.speed,
        tilt: a.tilt,
        az: a.az,
        nib: a.nib,
        dir,
      };
      if (b.mode === 'ribbon') this._emitSegment(prevPt, pt);
      else this._emitDab(pt, 1, k);
      prevPt = pt;
    }
  }

  _grow(x, y, pad) {
    const bb = this.bbox;
    if (x - pad < bb.x0) bb.x0 = x - pad;
    if (y - pad < bb.y0) bb.y0 = y - pad;
    if (x + pad > bb.x1) bb.x1 = x + pad;
    if (y + pad > bb.y1) bb.y1 = y + pad;
  }

  _finishBbox() {
    const bb = this.bbox;
    if (!Number.isFinite(bb.x0)) return { x: 0, y: 0, w: 0, h: 0 };
    const pad = Math.max(2, this.b.size * 0.1);
    let x0 = Math.max(0, Math.floor(bb.x0 - pad));
    let y0 = Math.max(0, Math.floor(bb.y0 - pad));
    let x1 = Math.min(this.doc.width, Math.ceil(bb.x1 + pad));
    let y1 = Math.min(this.doc.height, Math.ceil(bb.y1 + pad));
    // a stroke flung off the edge of the sheet must not produce an off-canvas box
    if (x1 <= x0) x0 = Math.max(0, x1 - 1);
    if (y1 <= y0) y0 = Math.max(0, y1 - 1);
    return { x: x0, y: y0, w: Math.max(1, x1 - x0), h: Math.max(1, y1 - y0) };
  }
}

export { shape };
