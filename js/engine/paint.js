/**
 * paint.js — the renderers. One sink implementation, eight render modes.
 *
 * Every mode is a different model of how a tool deposits material:
 *
 *   ribbon      swept ellipse footprint (ink, markers, broad nibs with drag)
 *   stamp       soft dab sprites (brushes)
 *   bristle     persistent bristle trails inside one ferrule (pencil, charcoal)
 *   airbrush    time-driven particle spray (rate, scatter, speckle)
 *   watercolor  low-alpha wet blobs + a post pass for rim + granulation
 *   impasto     opaque paint whose alpha doubles as a height field → lit
 *   smudge      re-deposits the pixels underneath, offset along the stroke
 *   eraser      same sprites, destination-out
 *
 * Strokes are painted into the document's *scratch* canvas, so a layer is never
 * touched mid-stroke: that makes uniform-opacity modes, live undo and clean
 * commits all fall out for free.
 * @module engine/paint
 */

import { clamp, clamp01, lerp, hash2, rng } from './util.js';
import { DabCache, softMask } from './textures.js';
import { mixSubtractive, css } from './color.js';
import { applyRelief, applyWaterEdges, applyTooth } from './passes.js';
import { scratch1 } from './noise.js';

const MASK_SIZE = 96;

export class Painter {
  /**
   * @param {object} opts
   * @param {CanvasRenderingContext2D} opts.ctx scratch context (document-sized)
   * @param {number} opts.width
   * @param {number} opts.height
   * @param {DabCache} [opts.dabs]
   * @param {object} [opts.env] {field, toothPattern, pigment}
   */
  constructor({ ctx, width, height, dabs, env = {} }) {
    this.ctx = ctx;
    this.width = width;
    this.height = height;
    this.dabs = dabs || new DabCache();
    this.env = env;
    this.under = null;
    this.b = null;
    this.bristles = null;
    this._tmpBuf = null;
    this._tinyBuf = null;
    this.stats = { dabs: 0, ms: 0 };
  }

  setEnv(env) {
    this.env = { ...this.env, ...env };
  }

  setUnderSampler(fn) {
    this.under = fn;
  }

  // ------------------------------------------------------------------ stroke

  begin(stroke) {
    const b = stroke.b;
    this.b = b;
    this.stroke = stroke;
    this.mode = b.mode;
    this.uniform = !b.buildUp;
    this.color = stroke.color;
    this.seed = stroke.seed;
    this.nextRnd = rng(stroke.seed || 1);
    this.dabCount = 0;
    this.dirty = false;

    const wantsBristles = b.bristles > 0 && (this.mode === 'bristle' || this.mode === 'stamp' || this.mode === 'watercolor' || this.mode === 'impasto');
    this.bristles = wantsBristles ? this._makeBristles(b, stroke.seed) : null;
    this.ctx.globalAlpha = 1;
    this.ctx.globalCompositeOperation = 'source-over';
    return this;
  }

  _makeBristles(b, seed) {
    const next = rng(seed * 7919 + 13);
    const list = [];
    const n = Math.round(clamp(b.bristles, 1, 128));
    for (let i = 0; i < n; i++) {
      // sqrt keeps the bundle density even across the disc
      const a = next() * Math.PI * 2;
      const r = Math.sqrt(next());
      list.push({
        ox: Math.cos(a) * r,
        oy: Math.sin(a) * r,
        size: lerp(0.5, 1.25, next()),
        alpha: lerp(0.45, 1.15, next()),
        phase: next() * 100,
        wobble: lerp(0.15, 1, next()),
        seed: (next() * 1e6) | 0,
        x: null,
        y: null,
      });
    }
    return list;
  }

  // -------------------------------------------------------------- sprite help

  _sprite(color, over = {}) {
    const b = this.b;
    return this.dabs.get({
      color,
      hardness: over.hardness !== undefined ? over.hardness : b.hardness,
      edge: over.edge !== undefined ? over.edge : b.edgeRough,
      grain: over.grain !== undefined ? over.grain : b.grain,
      grainScale: b.grainScale,
      streaks: over.streaks !== undefined ? over.streaks : 0,
      ring: !!over.ring,
      seed: (this.seed + (over.seed | 0)) % 6,
    });
  }

  _blit(sprite, x, y, rx, ry, angle, alpha) {
    if (alpha <= 0.001) return;
    const ctx = this.ctx;
    ctx.globalAlpha = clamp(alpha, 0, 1);
    ctx.save();
    ctx.translate(x, y);
    if (angle) ctx.rotate(angle);
    ctx.drawImage(sprite, -rx, -ry, rx * 2, ry * 2);
    ctx.restore();
    this.stats.dabs++;
    this.dirty = true;
  }

  /** Alpha of one deposit: uniform-opacity tools ignore per-dab alpha. */
  _a(d) {
    if (this.uniform) return 1;
    return d.alpha;
  }

  /** Recover the pure pressure/velocity response from a dab (flow removed). */
  _resp(d) {
    const f = this.b.flow || 1;
    return f > 0.001 ? clamp(d.alpha / f, 0, 1.4) : 1;
  }

  // ----------------------------------------------------------------- stamp

  _stamp(d) {
    const b = this.b;
    const sprite = this._sprite(d.color, { seed: d.seed & 7 });
    // spin every dab a little so a repeated tip sprite never looks like a stamp
    const wob = hash2(d.index, 41, this.seed) * Math.PI * (0.4 + b.jitterAngle);
    this._blit(sprite, d.x, d.y, d.rx, d.ry, d.angle + wob, this._a(d));
    if (this.bristles) this._bristles(d, 0.55);
  }

  // --------------------------------------------------------------- bristles

  _bristles(d, scale = 1) {
    const b = this.b;
    if (!this.bristles) return;
    const list = this.bristles;
    const rx = d.rx * b.bristleSpread;
    const ry = d.ry * b.bristleSpread;
    const ca = Math.cos(d.angle);
    const sa = Math.sin(d.angle);
    const lag = clamp01(b.bristleCurve);
    const small = this._sprite(d.color, {
      hardness: clamp01(b.hardness * 0.85 + 0.1),
      edge: Math.max(0.35, b.edgeRough),
      grain: Math.min(1, b.grain * 1.25 + 0.25),
      seed: 3,
    });
    const resp = this._resp(d);
    for (let i = 0; i < list.length; i++) {
      const br = list[i];
      // bristles sit on the flattened tip ellipse and wobble as they drag
      const ox = br.ox * rx;
      const oy = br.oy * ry;
      const wob = scratch1(d.travel * 0.045 + br.phase, br.seed, 3) - 0.5;
      const wx = wob * b.bristleJitter * rx * br.wobble * 0.5;
      const wy = -wob * b.bristleJitter * ry * br.wobble * 0.5;
      const tx = d.x + (ca * ox - sa * oy) + wx;
      const ty = d.y + (sa * ox + ca * oy) + wy;
      if (br.x === null) {
        br.x = tx;
        br.y = ty;
      } else {
        const k = 1 - lag * 0.75;
        br.x = lerp(br.x, tx, k);
        br.y = lerp(br.y, ty, k);
      }
      const size = Math.max(0.35, b.bristleSize * d.size * br.size * 0.5);
      const squash = Math.max(0.2, d.ry / Math.max(0.01, d.rx));
      const alpha = this._a(d) * br.alpha * scale * (0.35 + 0.65 * resp) * (0.5 + 0.5 * d.pressure);
      this._blit(small, br.x, br.y, size, size * squash, d.angle, alpha);
    }
    if (b.carrier > 0) {
      const cs = this._sprite(d.color, { hardness: b.hardness * 0.8, edge: 0.15, grain: b.grain * 0.7, seed: 5 });
      this._blit(cs, d.x, d.y, d.rx, d.ry, d.angle, this._a(d) * b.carrier * 0.5);
    }
  }

  _bristleOnly(d) {
    this._bristles(d, 1);
    const b = this.b;
    if (b.carrier > 0) {
      const cs = this._sprite(d.color, { hardness: b.hardness * 0.7, edge: 0.2, grain: Math.max(0.3, b.grain), seed: 2 });
      this._blit(cs, d.x, d.y, d.rx * 0.9, d.ry * 0.9, d.angle, this._a(d) * b.carrier * 0.7);
    }
  }

  // --------------------------------------------------------------- airbrush

  _airbrush(d) {
    const b = this.b;
    const resp = this._resp(d);
    const body = this._sprite(d.color, { hardness: b.hardness * 0.8, edge: 0.25, grain: Math.max(0.2, b.grain), seed: 1 });
    this._blit(body, d.x, d.y, d.rx, d.ry, d.angle, this._a(d) * 0.9);
    const speckles = 1 + Math.round(3 * d.pressure);
    const hard = this._sprite(d.color, { hardness: 1, edge: 0.55, grain: b.grain * 0.5, seed: 4 });
    for (let i = 0; i < speckles; i++) {
      const u = hash2(d.index * 4 + i, 61, this.seed);
      const v = hash2(d.index * 4 + i, 67, this.seed);
      const ang = u * Math.PI * 2;
      const rad = Math.sqrt(v) * d.rx * (0.35 + b.scatter * 0.75);
      const s = Math.max(0.4, d.rx * lerp(0.06, 0.22, hash2(d.index * 4 + i, 71, this.seed)) * (1 + b.jitterSize));
      this._blit(hard, d.x + Math.cos(ang) * rad, d.y + Math.sin(ang) * rad, s, s, ang, this._a(d) * (0.35 + 0.65 * resp) * 0.9);
    }
  }

  // ------------------------------------------------------------- watercolour

  _water(d) {
    const b = this.b;
    const resp = this._resp(d);
    const alpha = clamp01(b.wash * (0.45 + 0.75 * resp));
    const blob = this._sprite(d.color, {
      hardness: clamp01(b.hardness * 0.55),
      edge: clamp01(0.35 + b.edgeRough * 0.8),
      grain: Math.max(0.2, b.grain),
      seed: 0,
    });
    const spread = 0.12 + b.bleed * 0.4;
    const n = 2 + (b.bleed > 0.55 ? 1 : 0);
    for (let i = 0; i < n; i++) {
      const u = hash2(d.index * 3 + i, 83, this.seed) * 2 - 1;
      const v = hash2(d.index * 3 + i, 89, this.seed) * 2 - 1;
      const g = 1 + (hash2(d.index * 3 + i, 97, this.seed) - 0.5) * b.jitterSize;
      this._blit(
        blob,
        d.x + u * d.rx * spread,
        d.y + v * d.ry * spread,
        d.rx * (1 + b.bleed * 0.25) * g,
        d.ry * (1 + b.bleed * 0.25) * g,
        d.angle + u,
        alpha,
      );
    }
    if (this.bristles) this._bristles(d, 0.5);
    // blooms: slow strokes dump a wet ring
    if (b.blooms > 0 && d.speed < 0.55) {
      const ring = this._sprite(d.color, {
        hardness: 0.82,
        edge: 0.5,
        grain: b.grain * 0.6,
        ring: true,
        seed: 1,
      });
      const w = (0.55 - d.speed) / 0.55;
      this._blit(ring, d.x, d.y, d.rx * 1.15, d.ry * 1.15, d.angle, b.wash * w * b.blooms * 1.4);
    }
  }

  // ----------------------------------------------------------------- impasto

  _impasto(d) {
    const b = this.b;
    let color = d.color;
    if (b.mix > 0 && this.under) {
      const u = this.under(d.x, d.y);
      if (u) color = mixSubtractive(color, u, clamp01(b.mix * (0.35 + 0.65 * d.pressure)));
    }
    const sprite = this._sprite(color, {
      hardness: b.hardness,
      edge: Math.max(0.08, b.edgeRough * 0.6),
      grain: b.grain * 0.4,
      streaks: b.streaks,
      seed: d.seed & 3,
    });
    const a = clamp01(this._a(d) * b.opacityRamp);
    this._blit(sprite, d.x, d.y, d.rx, d.ry, d.angle, a);
    // paint drags behind a fast stroke
    if (d.speed > 0.35) {
      const back = d.speed * 0.45;
      this._blit(
        sprite,
        d.x - Math.cos(d.dir) * d.rx * back,
        d.y - Math.sin(d.dir) * d.rx * back,
        d.rx * (1 - back * 0.35),
        d.ry * (1 - back * 0.35),
        d.angle,
        a * 0.55,
      );
    }
    if (this.bristles) this._bristles(d, 0.35);
  }

  // ------------------------------------------------------------------ smudge

  _ensureBuf(name, size) {
    let buf = this[name];
    const want = Math.min(320, Math.max(8, Math.ceil(size)));
    if (!buf || buf.canvas.width < want) {
      const c = document.createElement('canvas');
      c.width = c.height = want;
      buf = { canvas: c, ctx: c.getContext('2d', { alpha: true, willReadFrequently: true }) };
      this[name] = buf;
    }
    return buf;
  }

  _smudge(d) {
    const b = this.b;
    const ctx = this.ctx;
    const r = Math.max(2, d.rx);
    const dir = d.dir || 0;
    const shift = r * (0.25 + b.smudge * 0.55);
    const sx = d.x - Math.cos(dir) * shift;
    const sy = d.y - Math.sin(dir) * shift;
    const tmp = this._ensureBuf('_tmpBuf', r * 2 + 4);
    const t = tmp.ctx;
    const size = Math.max(12, Math.min(tmp.canvas.width, Math.ceil(r * 2 + 4)));
    const half = size / 2;
    t.setTransform(1, 0, 0, 1, 0, 0);
    t.globalCompositeOperation = 'source-over';
    t.clearRect(0, 0, size, size);
    // 1. take the paint that lies behind the tip
    t.drawImage(
      ctx.canvas,
      Math.round(sx - half), Math.round(sy - half), size, size,
      0, 0, size, size,
    );
    // 2. soften it — downsample/upsample mipmap blur, no ctx.filter dependency
    if (b.smear > 0.02) {
      const k = clamp(2 + b.smear * 12, 2, 16);
      const ns = Math.max(6, Math.round(size / k));
      const tiny = this._ensureBuf('_tinyBuf', ns);
      const tt = tiny.ctx;
      const tw = tiny.canvas.width;
      tt.setTransform(1, 0, 0, 1, 0, 0);
      tt.clearRect(0, 0, tw, tw);
      tt.drawImage(tmp.canvas, 0, 0, size, size, 0, 0, tw, tw);
      t.clearRect(0, 0, size, size);
      t.imageSmoothingEnabled = true;
      t.imageSmoothingQuality = 'high';
      t.drawImage(tiny.canvas, 0, 0, tw, tw, 0, 0, size, size);
    }
    // 3. mask to a soft round tip
    t.globalCompositeOperation = 'destination-in';
    t.drawImage(softMask(MASK_SIZE, clamp01(b.hardness), 2, 0.35, 0), 0, 0, size, size);
    t.globalCompositeOperation = 'source-over';
    // 4. drop it back at the tip
    ctx.save();
    ctx.globalAlpha = clamp01(b.smudge * (0.35 + 0.65 * this._resp(d)));
    ctx.drawImage(tmp.canvas, 0, 0, size, size, d.x - half, d.y - half, size, size);
    if (b.pick > 0) {
      ctx.globalAlpha = clamp01(b.pick * 0.45);
      ctx.drawImage(
        tmp.canvas, 0, 0, size, size,
        d.x - half - Math.cos(dir) * r * 0.2,
        d.y - half - Math.sin(dir) * r * 0.2,
        size * 0.85,
        size * 0.85,
      );
    }
    ctx.restore();
    this.dirty = true;
    this.stats.dabs++;
  }

  // ------------------------------------------------------------------ eraser

  _erase(d) {
    const b = this.b;
    const ctx = this.ctx;
    const mask = softMask(MASK_SIZE, clamp01(b.hardness), 1, Math.max(0.2, b.edgeRough), b.grain * 0.5);
    ctx.save();
    ctx.globalCompositeOperation = 'destination-out';
    ctx.globalAlpha = clamp01(this._a(d));
    ctx.translate(d.x, d.y);
    if (d.angle) ctx.rotate(d.angle);
    ctx.drawImage(mask, -d.rx, -d.ry, d.rx * 2, d.ry * 2);
    ctx.restore();
    this.dirty = true;
    this.stats.dabs++;
  }

  // ------------------------------------------------------------------ ribbon

  /** Half-width of an ellipse footprint projected onto the stroke normal. */
  _ribbonHW(w, roundness, ang, nx, ny) {
    const a = w * 0.5;
    const b = a * clamp01(roundness);
    const ca = Math.cos(ang);
    const sa = Math.sin(ang);
    const along = nx * ca + ny * sa;
    const across = -nx * sa + ny * ca;
    return Math.max(0.18, Math.hypot(a * along, b * across));
  }

  _ribbon(s) {
    const b = this.b;
    const ctx = this.ctx;
    const dx = s.x1 - s.x0;
    const dy = s.y1 - s.y0;
    const len = Math.hypot(dx, dy);
    const ang = len > 0.01 ? Math.atan2(dy, dx) : s.angle;
    const nx = -Math.sin(ang);
    const ny = Math.cos(ang);
    const roundness = b.nibOn ? clamp01(b.nibThick) : clamp01(s.roundness);
    const tipAngle0 = b.nibOn ? s.nib0 : s.angle;
    const tipAngle1 = b.nibOn ? s.nib1 : s.angle;
    const hw0 = this._ribbonHW(s.w0, roundness, tipAngle0, nx, ny);
    const hw1 = this._ribbonHW(s.w1, roundness, tipAngle1, nx, ny);
    const rough = b.ribbonRough > 0 ? b.ribbonRough : 0;
    const j0 = rough ? (scratch1(s.index * 0.5, this.seed, 2) - 0.5) * rough * hw0 : 0;
    const j1 = rough ? (scratch1(s.index * 0.5 + 3.7, this.seed, 2) - 0.5) * rough * hw1 : 0;

    ctx.globalAlpha = this._a(s);
    ctx.fillStyle = css(s.color);
    ctx.beginPath();
    ctx.moveTo(s.x0 + nx * (hw0 + j0), s.y0 + ny * (hw0 + j0));
    ctx.lineTo(s.x1 + nx * (hw1 + j1), s.y1 + ny * (hw1 + j1));
    ctx.lineTo(s.x1 - nx * (hw1 - j1), s.y1 - ny * (hw1 - j1));
    ctx.lineTo(s.x0 - nx * (hw0 - j0), s.y0 - ny * (hw0 - j0));
    ctx.closePath();
    ctx.fill();
    // the tool footprint itself, so corners and caps keep the tip shape
    this._footprint(s.x1, s.y1, s.w1, roundness, tipAngle1, s.color);
    if (this.mode === 'ribbon' && b.edgeRough > 0.02) this._ribbonGrain(s, hw1, ang);
    this.dirty = true;
    this.stats.dabs++;
    this.dabCount++; // ribbon segments count as marks too, so the HUD is honest
  }

  _footprint(x, y, w, roundness, angle, color) {
    const ctx = this.ctx;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle);
    ctx.fillStyle = css(color);
    ctx.beginPath();
    ctx.ellipse(0, 0, Math.max(0.18, w * 0.5), Math.max(0.18, w * 0.5 * clamp01(roundness)), 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  _ribbonGrain(s, hw, ang) {
    // break the edge up where the pen pressed hard (dry-brush behaviour)
    const b = this.b;
    const ctx = this.ctx;
    const n = Math.max(1, Math.round(b.edgeRough * 4));
    ctx.save();
    ctx.globalCompositeOperation = 'destination-out';
    for (let i = 0; i < n; i++) {
      const u = hash2(s.index * 5 + i, 131, this.seed);
      if (u > b.edgeRough * 0.55) continue;
      ctx.globalAlpha = 0.35;
      const off = (hash2(s.index * 5 + i, 137, this.seed) * 2 - 1) * hw;
      ctx.beginPath();
      ctx.arc(s.x1 + Math.cos(ang + Math.PI / 2) * off, s.y1 + Math.sin(ang + Math.PI / 2) * off, Math.max(0.4, hw * 0.4), 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
    ctx.globalAlpha = 1;
  }

  // ------------------------------------------------------------------ switch

  dab(d) {
    const b = this.b;
    switch (b.mode) {
      case 'bristle':
        this._bristleOnly(d);
        break;
      case 'airbrush':
        this._airbrush(d);
        break;
      case 'watercolor':
        this._water(d);
        break;
      case 'impasto':
        this._impasto(d);
        break;
      case 'smudge':
        this._smudge(d);
        break;
      case 'eraser':
        this._erase(d);
        break;
      case 'ribbon':
        this._stamp(d);
        break;
      case 'stamp':
      default:
        this._stamp(d);
        break;
    }
    this.dabCount++;
  }

  segment(s) {
    this._ribbon(s);
  }

  // ------------------------------------------------------------- post passes

  end(stroke, box) {
    const b = this.b;
    const ctx = this.ctx;
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';

    if (!this.dirty) {
      this.lastResult = { dabs: this.dabCount, passes: [], ms: 0 };
      return this.lastResult;
    }

    const passes = [];
    const area = box.w * box.h;
    const budget = 1_400_000;
    const t0 = performance.now();

    if (b.mode === 'impasto' && b.relief > 0 && area <= budget) {
      applyRelief(ctx, box, {
        relief: b.relief,
        gloss: b.gloss,
        depth: b.paintLoad,
        lightAngle: this.env.lightAngle !== undefined ? this.env.lightAngle : -2.35,
        ambient: 0.74,
        shininess: lerp(14, 60, b.gloss),
      });
      passes.push('relief');
    }
    if (b.mode === 'watercolor' && area <= budget) {
      applyWaterEdges(ctx, box, {
        edgeDarken: b.edgeDarken,
        granulation: b.granulation,
        bleed: b.bleed,
        offsetX: box.x,
        offsetY: box.y,
        field: this.env.field,
        pigment: this.env.pigment || { r: 30, g: 34, b: 48 },
      });
      passes.push('wash');
    }
    if (b.tooth > 0 && this.env.toothPattern && b.mode !== 'smudge' && b.mode !== 'eraser') {
      applyTooth(ctx, box, this.env.toothPattern, clamp01(b.tooth * (this.env.toothStrength || 0.55)), 2);
      passes.push('tooth');
    }
    this.stats.ms = performance.now() - t0;
    this.lastResult = { dabs: this.dabCount, passes, ms: this.stats.ms };
    return this.lastResult;
  }
}

export { DabCache };
