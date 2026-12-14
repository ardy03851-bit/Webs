/**
 * fake-canvas.mjs — a minimal software 2D canvas used only by the tests.
 *
 * The engine draws with ~a dozen context calls (affine drawImage blits, fills,
 * getImageData/putImageData, patterns). Implementing those on plain typed arrays
 * lets the whole stroke → scratch → post-pass → commit pipeline run in node, so
 * the render path is covered by tests instead of by hope.
 */

function parseColor(style, fallback = [0, 0, 0, 1]) {
  if (typeof style !== 'string') return fallback;
  const s = style.trim();
  let m = s.match(/^rgba?\(([^)]+)\)$/);
  if (m) {
    const p = m[1].split(',').map((v) => parseFloat(v));
    return [p[0] | 0, p[1] | 0, p[2] | 0, p.length > 3 ? p[3] : 1];
  }
  m = s.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (m) {
    let h = m[1];
    if (h.length === 3) h = h.split('').map((c) => c + c).join('');
    const n = parseInt(h, 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255, 1];
  }
  return fallback;
}

class FakePattern {
  constructor(source) {
    this.source = source;
    this.transform = null;
  }

  setTransform(m) {
    this.transform = m;
  }
}

class FakeCtx {
  constructor(canvas) {
    this.canvas = canvas;
    this.m = [1, 0, 0, 1, 0, 0];
    this.stack = [];
    this.globalAlpha = 1;
    this.globalCompositeOperation = 'source-over';
    this.fillStyle = '#000';
    this.strokeStyle = '#000';
    this.lineWidth = 1;
    this.shadowColor = 'transparent';
    this.shadowBlur = 0;
    this.shadowOffsetY = 0;
    this.imageSmoothingEnabled = true;
    this.imageSmoothingQuality = 'low';
    this.font = '';
    this.textAlign = 'left';
    this.path = null;
  }

  // ---- state -----------------------------------------------------------
  save() {
    this.stack.push({ ...this.m, globalAlpha: this.globalAlpha, gco: this.globalCompositeOperation, fillStyle: this.fillStyle });
  }

  restore() {
    const s = this.stack.pop();
    if (!s) return;
    this.m = [s[0], s[1], s[2], s[3], s[4], s[5]];
    this.globalAlpha = s.globalAlpha;
    this.globalCompositeOperation = s.gco;
    this.fillStyle = s.fillStyle;
  }

  setTransform(a, b, c, d, e, f) {
    this.m = [a, b, c, d, e, f];
  }

  getTransform() {
    return { a: this.m[0], b: this.m[1], c: this.m[2], d: this.m[3], e: this.m[4], f: this.m[5] };
  }

  translate(x, y) {
    this.m = [this.m[0], this.m[1], this.m[2], this.m[3], this.m[0] * x + this.m[2] * y + this.m[4], this.m[1] * x + this.m[3] * y + this.m[5]];
  }

  rotate(a) {
    const c = Math.cos(a);
    const s = Math.sin(a);
    this.m = [this.m[0] * c + this.m[2] * s, this.m[1] * c + this.m[3] * s, this.m[0] * -s + this.m[2] * c, this.m[1] * -s + this.m[3] * c, this.m[4], this.m[5]];
  }

  scale(x, y) {
    this.m = [this.m[0] * x, this.m[1] * x, this.m[2] * y, this.m[3] * y, this.m[4], this.m[5]];
  }

  // ---- buffers ---------------------------------------------------------
  createImageData(w, h) {
    return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) };
  }

  putImageData(img, dx, dy) {
    const buf = this.canvas._ensure();
    const W = this.canvas.width;
    for (let y = 0; y < img.height; y++) {
      const ty = dy + y;
      if (ty < 0 || ty >= this.canvas.height) continue;
      for (let x = 0; x < img.width; x++) {
        const tx = dx + x;
        if (tx < 0 || tx >= W) continue;
        const so = (y * img.width + x) * 4;
        const to = (ty * W + tx) * 4;
        buf[to] = img.data[so];
        buf[to + 1] = img.data[so + 1];
        buf[to + 2] = img.data[so + 2];
        buf[to + 3] = img.data[so + 3];
      }
    }
  }

  getImageData(x, y, w, h) {
    const buf = this.canvas._ensure();
    const W = this.canvas.width;
    const out = this.createImageData(w, h);
    for (let j = 0; j < h; j++) {
      const sy = Math.round(y) + j;
      for (let i = 0; i < w; i++) {
        const sx = Math.round(x) + i;
        const so = (sy * W + sx) * 4;
        const to = (j * w + i) * 4;
        if (sx < 0 || sy < 0 || sx >= this.canvas.width || sy >= this.canvas.height || so + 3 >= buf.length) continue;
        out.data[to] = buf[so];
        out.data[to + 1] = buf[so + 1];
        out.data[to + 2] = buf[so + 2];
        out.data[to + 3] = buf[so + 3];
      }
    }
    return out;
  }

  createPattern(source) {
    return new FakePattern(source);
  }

  // ---- rects -----------------------------------------------------------
  fillRect(x, y, w, h) {
    const [r, g, b, a] = parseColor(this.fillStyle instanceof FakePattern ? 'rgba(200,200,200,1)' : this.fillStyle);
    this._blendRect(x, y, w, h, [r, g, b], a * this.globalAlpha, this.globalCompositeOperation, this.fillStyle instanceof FakePattern ? this.fillStyle.source : null);
  }

  clearRect(x, y, w, h) {
    this._blendRect(x, y, w, h, [0, 0, 0], 0, 'clear', null);
  }

  _blendRect(x, y, w, h, rgb, alpha, gco, pattern) {
    const m = this.m;
    const buf = this.canvas._ensure();
    const W = this.canvas.width;
    const H = this.canvas.height;
    const corners = [[x, y], [x + w, y], [x, y + h], [x + w, y + h]].map(([px, py]) => [
      m[0] * px + m[2] * py + m[4],
      m[1] * px + m[3] * py + m[5],
    ]);
    const x0 = Math.max(0, Math.floor(Math.min(...corners.map((c) => c[0]))));
    const x1 = Math.min(W, Math.ceil(Math.max(...corners.map((c) => c[0]))));
    const y0 = Math.max(0, Math.floor(Math.min(...corners.map((c) => c[1]))));
    const y1 = Math.min(H, Math.ceil(Math.max(...corners.map((c) => c[1]))));
    const inv = invert(m);
    for (let py = y0; py < y1; py++) {
      for (let px = x0; px < x1; px++) {
        const ux = inv[0] * (px + 0.5) + inv[2] * (py + 0.5) + inv[4];
        const uy = inv[1] * (px + 0.5) + inv[3] * (py + 0.5) + inv[5];
        if (ux < x || ux > x + w || uy < y || uy > y + h) continue;
        let sa = alpha;
        if (pattern) {
          const pb = pattern._ensure ? pattern._ensure() : null;
          if (pb) {
            const sx = Math.floor(ux) % pattern.width;
            const sy = Math.floor(uy) % pattern.height;
            sa = (pb[(sy * pattern.width + (sx < 0 ? sx + pattern.width : sx)) * 4 + 3] / 255) * alpha;
          }
        }
        blendAt(buf, (py * W + px) * 4, rgb, sa, gco);
      }
    }
  }

  // ---- paths (approximated by their bounding box) ----------------------
  beginPath() {
    this.path = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity, ops: 0 };
  }

  _pt(x, y) {
    if (!this.path) this.beginPath();
    const p = this.path;
    p.x0 = Math.min(p.x0, x);
    p.y0 = Math.min(p.y0, y);
    p.x1 = Math.max(p.x1, x);
    p.y1 = Math.max(p.y1, y);
    p.ops++;
  }

  moveTo(x, y) { this._pt(x, y); }
  lineTo(x, y) { this._pt(x, y); }
  closePath() {}
  quadraticCurveTo(a, b, x, y) { this._pt(x, y); }
  bezierCurveTo(a, b, c, d, x, y) { this._pt(x, y); }
  arc(x, y, r) { this._pt(x - r, y - r); this._pt(x + r, y + r); }
  ellipse(x, y, rx, ry) { this._pt(x - rx, y - ry); this._pt(x + rx, y + ry); }
  rect(x, y, w, h) { this._pt(x, y); this._pt(x + w, y + h); }
  setLineDash() {}
  stroke() { this.fill(); }

  fill() {
    const p = this.path;
    if (!p || !Number.isFinite(p.x0)) return;
    const [r, g, b, a] = parseColor(this.fillStyle);
    this._blendRect(p.x0, p.y0, Math.max(1, p.x1 - p.x0), Math.max(1, p.y1 - p.y0), [r, g, b], a * this.globalAlpha, this.globalCompositeOperation, null);
  }

  // ---- images ----------------------------------------------------------
  drawImage(src, ...args) {
    let sx = 0;
    let sy = 0;
    let sw = src.width;
    let sh = src.height;
    let dx;
    let dy;
    let dw;
    let dh;
    if (args.length === 2) [dx, dy] = args;
    else if (args.length === 4) [dx, dy, dw, dh] = args;
    else if (args.length === 8) [sx, sy, sw, sh, dx, dy, dw, dh] = args;
    else throw new Error(`drawImage: ${args.length} arguments unsupported by the fake`);
    if (dw === undefined) dw = sw;
    if (dh === undefined) dh = sh;
    if (!(sw > 0) || !(sh > 0) || !(dw > 0) || !(dh > 0)) return;
    const sbuf = src._ensure ? src._ensure() : null;
    if (!sbuf) return;
    const buf = this.canvas._ensure();
    const W = this.canvas.width;
    const H = this.canvas.height;
    const m = this.m;
    const inv = invert(m);
    const corners = [[dx, dy], [dx + dw, dy], [dx, dy + dh], [dx + dw, dy + dh]].map(([px, py]) => [
      m[0] * px + m[2] * py + m[4],
      m[1] * px + m[3] * py + m[5],
    ]);
    const x0 = Math.max(0, Math.floor(Math.min(...corners.map((c) => c[0]))));
    const x1 = Math.min(W, Math.ceil(Math.max(...corners.map((c) => c[0]))));
    const y0 = Math.max(0, Math.floor(Math.min(...corners.map((c) => c[1]))));
    const y1 = Math.min(H, Math.ceil(Math.max(...corners.map((c) => c[1]))));
    const gco = this.globalCompositeOperation;
    const ga = this.globalAlpha;
    for (let py = y0; py < y1; py++) {
      for (let px = x0; px < x1; px++) {
        const ux = inv[0] * (px + 0.5) + inv[2] * (py + 0.5) + inv[4];
        const uy = inv[1] * (px + 0.5) + inv[3] * (py + 0.5) + inv[5];
        const fx = sx + ((ux - dx) / dw) * sw;
        const fy = sy + ((uy - dy) / dh) * sh;
        if (fx < 0 || fy < 0 || fx >= src.width || fy >= src.height) continue;
        if (ux < dx || ux > dx + dw || uy < dy || uy > dy + dh) continue;
        const so = ((fy | 0) * src.width + (fx | 0)) * 4;
        const sa = (sbuf[so + 3] / 255) * ga;
        const o = (py * W + px) * 4;
        if (gco === 'clear') {
          buf[o] = buf[o + 1] = buf[o + 2] = buf[o + 3] = 0;
          continue;
        }
        blendAt(buf, o, [sbuf[so], sbuf[so + 1], sbuf[so + 2]], sa, gco);
      }
    }
  }

  createLinearGradient() { return { addColorStop() {} }; }
  createRadialGradient() { return { addColorStop() {} }; }
  createConicGradient() { return { addColorStop() {} }; }
  measureText() { return { width: 10 }; }
  fillText() {}
}

function invert(m) {
  const det = m[0] * m[3] - m[1] * m[2] || 1e-9;
  return [m[3] / det, -m[1] / det, -m[2] / det, m[0] / det,
    (m[2] * m[5] - m[3] * m[4]) / det, (m[1] * m[4] - m[0] * m[5]) / det];
}

function blendAt(buf, o, rgb, sa, gco) {
  const da = buf[o + 3] / 255;
  const dr = buf[o];
  const dg = buf[o + 1];
  const db = buf[o + 2];
  let na;
  let nr;
  let ng;
  let nb;
  switch (gco) {
    case 'clear':
      na = 0; nr = ng = nb = 0;
      break;
    case 'destination-out':
      na = da * (1 - sa);
      nr = dr; ng = dg; nb = db;
      break;
    case 'destination-in':
      na = da * sa;
      nr = dr; ng = dg; nb = db;
      break;
    case 'copy':
      na = sa; nr = rgb[0]; ng = rgb[1]; nb = rgb[2];
      break;
    case 'lighter':
      na = Math.min(1, da + sa);
      nr = Math.min(255, dr + rgb[0] * sa);
      ng = Math.min(255, dg + rgb[1] * sa);
      nb = Math.min(255, db + rgb[2] * sa);
      break;
    case 'multiply': {
      na = sa + da * (1 - sa);
      const br = [dr * (rgb[0] / 255), dg * (rgb[1] / 255), db * (rgb[2] / 255)];
      nr = na > 0 ? (br[0] * sa + dr * da * (1 - sa)) / na : 0;
      ng = na > 0 ? (br[1] * sa + dg * da * (1 - sa)) / na : 0;
      nb = na > 0 ? (br[2] * sa + db * da * (1 - sa)) / na : 0;
      break;
    }
    case 'source-over':
    default:
      na = sa + da * (1 - sa);
      nr = na > 0 ? (rgb[0] * sa + dr * da * (1 - sa)) / na : 0;
      ng = na > 0 ? (rgb[1] * sa + dg * da * (1 - sa)) / na : 0;
      nb = na > 0 ? (rgb[2] * sa + db * da * (1 - sa)) / na : 0;
      break;
  }
  buf[o] = Math.round(Math.max(0, Math.min(255, nr)));
  buf[o + 1] = Math.round(Math.max(0, Math.min(255, ng)));
  buf[o + 2] = Math.round(Math.max(0, Math.min(255, nb)));
  buf[o + 3] = Math.round(Math.max(0, Math.min(255, na * 255)));
}

class FakeCanvas {
  constructor() {
    this._w = 1;
    this._h = 1;
    this._buf = null;
    this._ctx = null;
    this.style = {};
  }

  get width() { return this._w; }

  set width(v) {
    this._w = Math.max(1, Math.round(v));
    this._buf = null;
  }

  get height() { return this._h; }

  set height(v) {
    this._h = Math.max(1, Math.round(v));
    this._buf = null;
  }

  _ensure() {
    if (!this._buf) this._buf = new Uint8ClampedArray(this._w * this._h * 4);
    return this._buf;
  }

  getContext() {
    if (!this._ctx) this._ctx = new FakeCtx(this);
    this._ensure();
    return this._ctx;
  }

  toBlob(cb) { cb({ size: this._w * this._h }); }
}

export function installFakeDom() {
  if (globalThis.__fakeDom) return;
  globalThis.__fakeDom = true;
  const defProp = (name, value) => Object.defineProperty(globalThis, name, { value, writable: true, configurable: true });
  defProp('HTMLCanvasElement', FakeCanvas);
  defProp('document', {
    createElement: (tag) => (tag === 'canvas' ? new FakeCanvas() : { style: {}, appendChild() {}, append() {}, addEventListener() {}, setAttribute() {}, classList: { add() {}, remove() {}, toggle() {} } }),
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener() {},
    body: { appendChild() {} },
    activeElement: null,
  });
  if (!globalThis.performance) defProp('performance', { now: () => Date.now() });
  if (!globalThis.window) defProp('window', { addEventListener() {} });
}

export { FakeCanvas, FakeCtx };
