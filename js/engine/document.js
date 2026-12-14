/**
 * document.js — the painting itself: layers, the per-stroke scratch surface,
 * commits and the undo ring.
 *
 * Stroke flow (this is the only way pixels ever reach a layer):
 *
 *   begin()   clear the scratch; for smudge/eraser copy the layer into it,
 *             because those tools move existing paint rather than add new paint.
 *   …dabs     the Painter writes the mark into the scratch only.
 *   end()     post passes run, the dirty box is snapshotted for undo, then the
 *             box is blitted onto the layer with the brush's blend + opacity.
 *
 * Because a layer is untouched until commit, the live preview is simply
 * "layer + scratch", uniform-opacity brushes work without seams, and undo is a
 * small box copy instead of a whole-canvas snapshot.
 * @module engine/document
 */

import { makeCanvas, DabCache, makePaperTile, makeToothTile } from './textures.js';
import { makeNoiseField } from './passes.js';
import { Painter } from './paint.js';
import { StrokeBuilder } from './stroke.js';
import { normalizeBrush } from './params.js';
import { hash1, clamp } from './util.js';

const HISTORY_STEPS = 26;
const HISTORY_BYTES = 44 * 1024 * 1024;
const MAX_LAYERS = 8;

let layerSeq = 0;

export class Layer {
  constructor({ width, height, name, index }) {
    this.id = `L${++layerSeq}`;
    this.name = name || `Layer ${index + 1}`;
    this.visible = true;
    this.opacity = 1;
    this.blend = 'source-over';
    this.locked = false;
    // no willReadFrequently: layers are written and composited constantly and
    // only read once per stroke, so a GPU-backed surface is the right trade
    const { canvas, ctx } = makeCanvas(width, height, { alpha: true });
    this.canvas = canvas;
    this.ctx = ctx;
  }

  clear() {
    this.ctx.setTransform(1, 0, 0, 1, 0, 0);
    this.ctx.globalAlpha = 1;
    this.ctx.globalCompositeOperation = 'source-over';
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
  }
}

function hexToRgbSimple(hex) {
  const n = parseInt(String(hex).replace('#', ''), 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

function normalizeBox(box) {
  if (!box) return { x: 0, y: 0, w: 0, h: 0 };
  const x = Math.max(0, Math.floor(box.x || 0));
  const y = Math.max(0, Math.floor(box.y || 0));
  const w = Math.max(1, Math.round(box.w || 1));
  const h = Math.max(1, Math.round(box.h || 1));
  return { x, y, w, h };
}

export class ArtDocument {
  /**
   * @param {object} opts {width, height, paper, lightAngle}
   */
  constructor({ width, height, paper, lightAngle = -2.35 }) {
    this.width = width;
    this.height = height;
    this.layers = [];
    this.active = 0;
    this.history = [];
    this.redo = [];
    this.historyBytes = 0;
    this.canUndo = false;
    this.canRedo = false;
    this.stroke = null;
    this.lightAngle = lightAngle;

    this.dabCache = new DabCache();
    const scr = makeCanvas(width, height, { alpha: true });
    this.scratch = scr.canvas;
    this.scratchCtx = scr.ctx;

    // seamless granulation / tooth noise field, shared by all post passes
    this.field = makeNoiseField(256, 30, 3, 1337);
    this.pigment = { r: 30, g: 34, b: 48 };

    this.painter = new Painter({
      ctx: this.scratchCtx,
      width,
      height,
      dabs: this.dabCache,
      env: {},
    });

    this.addLayer('Paint');
    if (paper) this.setPaper(paper);
  }

  // ------------------------------------------------------------------ paper

  setPaper(paper) {
    this.paper = paper;
    this.paperTile = makePaperTile(paper);
    this.toothTile = makeToothTile(paper);
    this.toothPattern = this.scratchCtx.createPattern(this.toothTile, 'repeat');
    this.pigment = hexToRgbSimple(paper.color);
    this.painter.setEnv({
      field: this.field,
      toothPattern: this.toothPattern,
      toothStrength: clamp(paper.tooth * 1.15, 0.05, 1),
      pigment: { ...this.pigment },
      lightAngle: this.lightAngle,
    });
    this.paperPatternOwner = null;
    return this;
  }

  /** Patterns belong to the context that made them; build one for `ctx`. */
  paperPatternFor(ctx) {
    if (!this._patterns) this._patterns = new Map();
    let p = this._patterns.get(ctx);
    if (!p) {
      p = ctx.createPattern(this.paperTile, 'repeat');
      this._patterns.set(ctx, p);
    }
    return p;
  }

  // ----------------------------------------------------------------- layers

  addLayer(name, at = this.layers.length) {
    if (this.layers.length >= MAX_LAYERS) return null;
    const layer = new Layer({ width: this.width, height: this.height, name, index: at });
    this.layers.splice(clamp(at, 0, this.layers.length), 0, layer);
    this.active = this.layers.indexOf(layer);
    return layer;
  }

  removeLayer(index) {
    if (this.layers.length <= 1) return false;
    const [gone] = this.layers.splice(index, 1);
    if (gone) {
      gone.canvas.width = 1;
      gone.canvas.height = 1;
    }
    if (this.active >= this.layers.length) this.active = this.layers.length - 1;
    const remap = (list) => list
      .filter((h) => h.layer !== index)
      .map((h) => (h.layer > index ? { ...h, layer: h.layer - 1 } : h));
    this.historyBytes = 0;
    this.history = remap(this.history);
    this.redo = remap(this.redo);
    for (const h of this.history) this.historyBytes += h.before.data.byteLength + h.after.data.byteLength;
    this.canUndo = this.history.length > 0;
    return true;
  }

  moveLayer(index, dir) {
    const j = clamp(index + dir, 0, this.layers.length - 1);
    if (j === index) return false;
    const [l] = this.layers.splice(index, 1);
    this.layers.splice(j, 0, l);
    const a = this.active;
    if (a === index) this.active = j;
    else if (a === j) this.active = index;
    return true;
  }

  get activeLayer() {
    return this.layers[clamp(this.active, 0, this.layers.length - 1)];
  }

  // ---------------------------------------------------------------- strokes

  /**
   * @param {object} opts {brush, color, symmetry}
   * @returns {StrokeBuilder|null}
   */
  /**
   * @param {object} opts {brush, color, symmetry, seed}
   *   `seed` pins the stroke's randomness. Left out, every stroke draws a fresh seed
   *   from the clock (so no two marks are identical); passing one makes the mark
   *   exactly reproducible, which is what the tests and any replay need.
   */
  beginStroke({ brush, color, symmetry = { mode: 'none' }, seed = 0 }) {
    const b = normalizeBrush(brush);
    const layer = this.activeLayer;
    if (!layer || layer.locked || !layer.visible) return null;
    const ctx = this.scratchCtx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    ctx.clearRect(0, 0, this.width, this.height);

    const needsUnder = b.mode === 'smudge' || b.mode === 'eraser';
    if (needsUnder) ctx.drawImage(layer.canvas, 0, 0);

    this.painter.setEnv({
      field: this.field,
      toothPattern: this.toothPattern,
      toothStrength: clamp(this.paper ? this.paper.tooth * 1.15 : 0.4, 0.05, 1),
      pigment: { ...this.pigment },
      lightAngle: this.lightAngle,
    });
    this.painter.setUnderSampler(b.mix > 0 ? this._underSampler(layer) : null);

    const strokeSeed = Number.isFinite(seed) && seed > 0
      ? (seed | 0) + 1
      : ((hash1(Date.now() & 0xffff, this.history.length + 1) * 1e9) | 0) + 1;
    const builder = new StrokeBuilder({
      brush: b,
      color,
      seed: strokeSeed,
      doc: { width: this.width, height: this.height },
      symmetry,
      sink: this.painter,
    });
    this.stroke = {
      builder,
      brush: b,
      layer,
      layerIndex: this.layers.indexOf(layer),
      needsUnder,
      seed: strokeSeed,
      box: null,
    };
    return builder;
  }

  /** Cheap low-res probe of "what colour is already here" for wet mixing. */
  _underSampler(layer) {
    const n = 132;
    const buf = this._underBuf || (this._underBuf = makeCanvas(n, n, { alpha: true, willReadFrequently: true }));
    const { ctx, canvas } = buf;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(layer.canvas, 0, 0, canvas.width, canvas.height);
    const d = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    const w = canvas.width;
    const h = canvas.height;
    return (x, y) => {
      const sx = clamp(Math.floor((x / this.width) * w), 0, w - 1);
      const sy = clamp(Math.floor((y / this.height) * h), 0, h - 1);
      const o = (sy * w + sx) * 4;
      if (d[o + 3] < 24) return null;
      return { r: d[o], g: d[o + 1], b: d[o + 2] };
    };
  }

  sample(kind, raw) {
    const st = this.stroke;
    if (!st) return null;
    if (kind === 'begin') return st.builder.begin(raw);
    if (kind === 'move') return st.builder.move(raw);
    return null;
  }

  tick(tMs) {
    if (this.stroke) this.stroke.builder.tick(tMs);
  }

  /** Finish the live stroke, run post passes and commit it to its layer. */
  endStroke(lastSample) {
    const st = this.stroke;
    if (!st) return null;
    const bbox = st.builder.end(lastSample);
    const info = this.painter.lastResult || {};
    this.stroke = null;
    const box = normalizeBox(bbox);
    if (box.w <= 0 || box.h <= 0) return null;

    const layer = st.layer;
    const ctx = layer.ctx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    const before = this._grab(ctx, box);

    // Only tools that carry a copy of the layer (smudge / eraser) may replace the
    // box. A normal mark must composite *over* whatever is already there, or any
    // earlier paint inside the bounding box would be silently erased.
    if (st.needsUnder) {
      ctx.clearRect(box.x, box.y, box.w, box.h);
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = 'source-over';
    } else {
      ctx.globalAlpha = clamp(st.brush.opacity, 0.01, 1);
      ctx.globalCompositeOperation = st.brush.blend;
    }
    ctx.drawImage(this.scratch, box.x, box.y, box.w, box.h, box.x, box.y, box.w, box.h);
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;

    const after = this._grab(ctx, box);
    this._pushHistory({ layer: st.layerIndex, box, before, after });
    return { box, dabs: info.dabs || 0, passes: info.passes || [], ms: info.ms || 0 };
  }

  cancelStroke() {
    this.stroke = null;
  }

  _grab(ctx, box) {
    try {
      return ctx.getImageData(box.x, box.y, box.w, box.h);
    } catch (err) {
      return null;
    }
  }

  _pushHistory(entry) {
    if (!entry.before || !entry.after) return;
    this.history.push(entry);
    this.historyBytes += entry.before.data.byteLength + entry.after.data.byteLength;
    this._discard(this.redo);
    this.redo = [];
    while (this.history.length > HISTORY_STEPS || this.historyBytes > HISTORY_BYTES) {
      const old = this.history.shift();
      if (old) this.historyBytes -= old.before.data.byteLength + old.after.data.byteLength;
    }
    this.canUndo = this.history.length > 0;
    this.canRedo = false;
  }

  _discard(list) {
    for (const h of list) {
      h.before = null;
      h.after = null;
    }
  }

  undo() {
    const h = this.history.pop();
    if (!h) return null;
    const layer = this.layers[h.layer];
    if (!layer) return null;
    const now = this._grab(layer.ctx, h.box);
    layer.ctx.putImageData(h.before, h.box.x, h.box.y);
    this.redo.push({ ...h, before: now });
    this.canUndo = this.history.length > 0;
    this.canRedo = true;
    return h.box;
  }

  redoStroke() {
    const h = this.redo.pop();
    if (!h) return null;
    const layer = this.layers[h.layer];
    if (!layer) return null;
    const now = this._grab(layer.ctx, h.box);
    layer.ctx.putImageData(h.after, h.box.x, h.box.y);
    this.history.push({ ...h, after: now });
    this.canUndo = true;
    this.canRedo = this.redo.length > 0;
    return h.box;
  }

  // ------------------------------------------------------------ composition

  /**
   * @param {object} opts {live, showPaper, hideActiveLayer}
   *   live=false renders the settled stack only (used for the cached base bitmap).
   *   hideActiveLayer drops the stroke's own layer so the scratch copy can stand
   *   in for it while an eraser or smudge stroke is in flight.
   */
  composite(ctx, view, dpr, { live = true, showPaper = true, hideActiveLayer = false } = {}) {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const rw = this.width * view.s;
    const rh = this.height * view.s;
    if (showPaper) {
      ctx.fillStyle = this.paper.color;
      ctx.fillRect(view.tx, view.ty, rw, rh);
    }
    view.apply(ctx, dpr);
    if (showPaper) {
      const pat = this.paperPatternFor(ctx);
      if (pat) {
        ctx.save();
        ctx.fillStyle = pat;
        ctx.fillRect(0, 0, this.width, this.height);
        ctx.restore();
      }
    }
    const hide = hideActiveLayer && this.stroke ? this.stroke.layerIndex : -1;
    for (let i = 0; i < this.layers.length; i++) {
      const l = this.layers[i];
      if (!l.visible || l.opacity <= 0 || i === hide) continue;
      const isTarget = live && this.stroke && i === this.stroke.layerIndex;
      ctx.save();
      ctx.globalAlpha = l.opacity;
      ctx.globalCompositeOperation = l.blend;
      ctx.imageSmoothingEnabled = view.s < 1.6;
      ctx.drawImage(isTarget && this.stroke.needsUnder ? this.scratch : l.canvas, 0, 0);
      ctx.restore();
      if (isTarget && !this.stroke.needsUnder) {
        ctx.save();
        ctx.globalAlpha = clamp(this.stroke.brush.opacity, 0.01, 1);
        ctx.globalCompositeOperation = this.stroke.brush.blend;
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(this.scratch, 0, 0);
        ctx.restore();
      }
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  }

  flatten({ transparent = false } = {}) {
    const { canvas, ctx } = makeCanvas(this.width, this.height, { alpha: true });
    if (!transparent) {
      const pat = ctx.createPattern(this.paperTile, 'repeat');
      ctx.fillStyle = pat || this.paper.color;
      ctx.fillRect(0, 0, this.width, this.height);
    }
    for (const l of this.layers) {
      if (!l.visible || l.opacity <= 0) continue;
      ctx.save();
      ctx.globalAlpha = l.opacity;
      ctx.globalCompositeOperation = l.blend;
      ctx.drawImage(l.canvas, 0, 0);
      ctx.restore();
    }
    return canvas;
  }

  clearLayer(index = this.active) {
    const layer = this.layers[index];
    if (!layer) return;
    const box = { x: 0, y: 0, w: this.width, h: this.height };
    const ctx = layer.ctx;
    const before = this._grab(ctx, box);
    layer.clear();
    const after = this._grab(ctx, box);
    if (before && after) this._pushHistory({ layer: index, box, before, after });
  }

  /** Eyedropper: flattened colour of the committed layers at a doc point. */
  pickColor(x, y) {
    const buf = this._pickBuf || (this._pickBuf = makeCanvas(1, 1, { alpha: true, willReadFrequently: true }));
    const { ctx } = buf;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
    ctx.clearRect(0, 0, 1, 1);
    const px = Math.max(0, Math.min(this.width - 1, Math.floor(x)));
    const py = Math.max(0, Math.min(this.height - 1, Math.floor(y)));
    for (let i = 0; i < this.layers.length; i++) {
      const l = this.layers[i];
      if (!l.visible || l.opacity <= 0) continue;
      ctx.globalAlpha = l.opacity;
      ctx.globalCompositeOperation = l.blend;
      ctx.drawImage(l.canvas, px, py, 1, 1, 0, 0, 1, 1);
    }
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    const d = ctx.getImageData(0, 0, 1, 1).data;
    return { r: d[0], g: d[1], b: d[2], a: d[3] / 255 };
  }

  /** Release every backing surface — Safari counts canvas memory per document. */
  destroy() {
    this.cancelStroke();
    this._discard(this.history);
    this._discard(this.redo);
    this.layers.forEach((l) => {
      l.canvas.width = 1;
      l.canvas.height = 1;
      if (l._thumb) {
        l._thumb.width = 1;
        l._thumb.height = 1;
        l._thumb = null;
      }
    });
    this.layers.length = 0;
    this.liveBytes = 0;
    this.scratch.width = 1;
    this.scratch.height = 1;
    if (this.paperCanvas) {
      this.paperCanvas.width = 1;
      this.paperCanvas.height = 1;
    }
    if (this._underBuf) {
      this._underBuf.width = 1;
      this._underBuf.height = 1;
    }
    this._underData = null;
    if (this.painter && this.painter.dabs) this.painter.dabs.clear();
  }
}
