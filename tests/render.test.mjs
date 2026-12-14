import test from 'node:test';
import assert from 'node:assert/strict';
import { installFakeDom } from './fake-canvas.mjs';

installFakeDom();

const { ArtDocument } = await import('../js/engine/document.js');
const { PRESETS } = await import('../js/engine/brushes.js');
const { renderThumb } = await import('../js/engine/thumbs.js');
const { PAPERS } = await import('../js/engine/textures.js');

const COLOR = { r: 28, g: 36, b: 66 };

function curve({ n = 30, x0 = 60, y0 = 120, x1 = 240, y1 = 90, dt = 5, sweep = 40, p = undefined }) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1);
    out.push({
      t: 1000 + i * dt,
      x: x0 + (x1 - x0) * t,
      y: y0 + (y1 - y0) * t + Math.sin(t * Math.PI * 1.6) * sweep * 0.35,
      p: 0.25 + 0.6 * Math.sin(t * Math.PI),
      az: -0.4 + t,
      altitude: Math.PI / 2 - 0.35,
      type: 'pen',
    });
  }
  return out;
}

function newDoc(width = 320, height = 240) {
  return new ArtDocument({ width, height, paper: PAPERS[0] });
}

function newTallDoc() {
  const rows = Object.keys(PRESETS).length;
  return newDoc(320, 40 + rows * 42 + 140);
}

function pixels(canvas) {
  return Array.from(canvas._ensure());
}

function alphaPixels(canvas) {
  const buf = canvas._ensure();
  let n = 0;
  for (let i = 3; i < buf.length; i += 4) if (buf[i] > 8) n++;
  return n;
}

function centroid(canvas) {
  const buf = canvas._ensure();
  let sx = 0;
  let sy = 0;
  let sw = 0;
  for (let y = 0; y < canvas.height; y++) {
    for (let x = 0; x < canvas.width; x++) {
      const a = buf[(y * canvas.width + x) * 4 + 3];
      if (a > 40) {
        sx += x * a;
        sy += y * a;
        sw += a;
      }
    }
  }
  return sw ? { x: sx / sw, y: sy / sw } : null;
}

let strokeSeed = 1000;

function paint(doc, brush, samples, extra = {}) {
  // pin the seed so a scatter/jitter brush cannot make this suite flaky
  const seed = extra.seed || (strokeSeed += 7);
  const builder = doc.beginStroke({
    brush,
    color: extra.color || COLOR,
    symmetry: extra.symmetry || { mode: 'none' },
    seed,
  });
  assert.ok(builder, `${brush.name}: stroke refused`);
  builder.begin(samples[0]);
  for (let i = 1; i < samples.length; i++) builder.move(samples[i]);
  for (let i = 1; i <= 4; i++) builder.tick(samples[samples.length - 1].t + i * 5);
  return doc.endStroke(samples[samples.length - 1]);
}

test('pipeline: every preset paints through the real scratch → commit path', () => {
  const doc = newTallDoc();
  const layer = doc.activeLayer;
  let index = 0;
  for (const id of Object.keys(PRESETS)) {
    const brush = PRESETS[id];
    const base = 40 + index * 42;
    index++;
    if (brush.mode === 'eraser') {
      // Seed comes from the clock, so scatter and jitter differ per run: rather than
      // hoping this row still holds earlier paint, lay down a solid band to erase.
      const lctx = layer.ctx;
      lctx.setTransform(1, 0, 0, 1, 0, 0);
      lctx.globalAlpha = 1;
      lctx.globalCompositeOperation = 'source-over';
      lctx.fillStyle = 'rgba(20, 30, 60, 1)';
      lctx.fillRect(24, base - 30, 232, 38);
    }
    const before = alphaPixels(layer.canvas);
    const res = paint(doc, brush, curve({ n: 26, y0: base, y1: base - 26, x1: 250 }));
    assert.ok(res, `${id} returned no commit`);
    assert.ok(res.box.x >= 0 && res.box.y >= 0);
    assert.ok(res.box.x + res.box.w <= doc.width, `${id} bbox overflow`);
    assert.ok(res.box.y + res.box.h <= doc.height, `${id} bbox overflow (y)`);
    const after = alphaPixels(layer.canvas);
    if (brush.mode === 'smudge') {
      // a smudge over blank paper has nothing to move — it must still emit dabs
      assert.ok(res.dabs > 0, `${id} emitted no dabs`);
    } else if (brush.mode === 'eraser') {
      assert.ok(after < before, `${id} removed nothing from a solid band (${before} → ${after})`);
    } else {
      assert.ok(after > before + 5, `${id} produced no pixels on the layer (+${after - before})`);
    }
    if (brush.mode === 'watercolor') assert.ok(res.passes.includes('wash'), `${id} skipped the wash pass`);
    if (brush.mode === 'impasto') assert.ok(res.passes.includes('relief'), `${id} skipped the relief pass`);
    if (brush.tooth > 0.3 && brush.mode !== 'smudge' && brush.mode !== 'eraser') {
      assert.ok(res.passes.includes('tooth'), `${id} skipped the tooth pass`);
    }
  }
  // the undo ring is deliberately bounded; it must hold up to its cap
  assert.ok(doc.history.length >= Math.min(26, Object.keys(PRESETS).length), 'history should track strokes');
  assert.ok(doc.history.length <= 26, 'history must stay inside its ring');
});

test('pipeline: symmetric strokes cover mirrored quadrants', () => {
  const doc = newDoc();
  const layer = doc.activeLayer;
  paint(doc, PRESETS.round, curve({ n: 18, x0: 170, y0: 60, x1: 300, y1: 110, sweep: 0 }), {
    symmetry: { mode: 'mirror-x' },
  });
  const buf = layer.canvas._ensure();
  let left = 0;
  let right = 0;
  for (let y = 0; y < doc.height; y++) {
    for (let x = 0; x < doc.width; x++) {
      if (buf[(y * doc.width + x) * 4 + 3] < 20) continue;
      if (x < doc.width / 2) left++;
      else right++;
    }
  }
  assert.ok(left > 20 && right > 20, `mirror copies must land on both halves (${left}/${right})`);
  assert.ok(Math.abs(left - right) < Math.max(left, right) * 0.55, 'mirror halves should be roughly balanced');
});

test('pipeline: eraser removes pixels from the layer', () => {
  const doc = newDoc();
  const layer = doc.activeLayer;
  const solid = { ...PRESETS.round, size: 200, flow: 1, opacity: 1, bristles: 0, spacing: 0.06, blend: 'source-over' };
  paint(doc, solid, curve({ n: 14, x0: 90, x1: 230, y0: 120, y1: 120, p: 1, sweep: 0 }));
  const before = alphaPixels(layer.canvas);
  assert.ok(before > 2000, `expected a filled swatch, got ${before}`);
  const eraser = { ...PRESETS.eraser, size: 90, flow: 1, spacing: 0.1 };
  paint(doc, eraser, curve({ n: 14, x0: 90, x1: 230, y0: 120, y1: 120, sweep: 0 }));
  const after = alphaPixels(layer.canvas);
  assert.ok(after < before * 0.9, `erase should cut coverage: ${before} → ${after}`);
});

test('pipeline: smudge drags paint along the stroke', () => {
  const doc = newDoc();
  const layer = doc.activeLayer;
  const blob = { ...PRESETS.round, size: 70, flow: 1, opacity: 1, bristles: 0, spacing: 0.05 };
  paint(doc, blob, curve({ n: 6, x0: 80, x1: 82, y0: 120, y1: 120, sweep: 0 }));
  const c0 = centroid(layer.canvas);
  paint(doc, PRESETS.finger, curve({ n: 22, x0: 85, x1: 230, y0: 120, y1: 122, sweep: 0 }));
  const c1 = centroid(layer.canvas);
  assert.ok(c0 && c1);
  assert.ok(c1.x > c0.x + 10, `smudge must move the mark rightwards: ${c0.x.toFixed(1)} → ${c1.x.toFixed(1)}`);
});

test('pipeline: ribbon brushes report their segments as marks', () => {
  // the HUD reads res.dabs; a swept-ellipse stroke emits segments, not sprites,
  // so both counters have to agree or the readout lies
  const doc = newDoc(320, 240);
  let checked = 0;
  for (const id of Object.keys(PRESETS)) {
    const brush = PRESETS[id];
    if (brush.mode !== 'ribbon') continue;
    const res = paint(doc, brush, curve({ n: 20, x1: 250 }));
    assert.ok(res && res.dabs > 20, `${id} reported ${res && res.dabs} marks`);
    checked++;
  }
  assert.ok(checked >= 4, 'expected several ribbon presets in the library');
});

test('history: undo restores, redo re-applies', () => {
  const doc = newDoc();
  const layer = doc.activeLayer;
  const empty = alphaPixels(layer.canvas);
  paint(doc, PRESETS['brush-pen'], curve({ n: 20 }));
  const painted = alphaPixels(layer.canvas);
  assert.ok(painted > empty);
  assert.ok(doc.canUndo);
  doc.undo();
  assert.equal(alphaPixels(layer.canvas), empty, 'undo must return to blank');
  assert.ok(doc.canRedo);
  doc.redoStroke();
  assert.ok(Math.abs(alphaPixels(layer.canvas) - painted) < painted * 0.02, 'redo must restore the mark');
});

test('history: stroke opacity and blend modes are honoured on commit', () => {
  const solid = newDoc();
  const faint = newDoc();
  const b = { ...PRESETS['brush-pen'], opacity: 1 };
  paint(solid, b, curve({ n: 16 }));
  paint(faint, { ...b, opacity: 0.35 }, curve({ n: 16 }));
  const avg = (doc) => {
    const buf = doc.layers[0].canvas._ensure();
    let s = 0;
    let n = 0;
    for (let i = 3; i < buf.length; i += 4) {
      if (buf[i] > 8) {
        s += buf[i];
        n++;
      }
    }
    return n ? s / n : 0;
  };
  assert.ok(avg(faint) < avg(solid) * 0.85, 'stroke opacity must scale the committed mark');
});

test('wet mixing: impasto reads the colour already on the layer', () => {
  const doc = newDoc();
  const layer = doc.activeLayer;
  // lay down a warm ground first
  paint(doc, { ...PRESETS.round, size: 180, blend: 'source-over', opacity: 1, flow: 1, bristles: 0, spacing: 0.05 },
    curve({ n: 12, x0: 70, x1: 250, y0: 120, y1: 120, sweep: 0 }),
    { color: { r: 236, g: 176, b: 62 } });
  const oil = { ...PRESETS.impasto, size: 40, mix: 0.9, spacing: 0.08, relief: 0.9 };
  const res = paint(doc, oil, curve({ n: 14, x0: 90, x1: 210, y0: 120, y1: 122, sweep: 0 }));
  assert.ok(res.passes.includes('relief'));
  // the painted pixels must have shifted toward the ground colour (not stay pure blue)
  const buf = layer.canvas._ensure();
  let warm = 0;
  for (let i = 0; i < buf.length; i += 4) {
    if (buf[i + 3] > 200 && buf[i] > buf[i + 2] + 20) warm++;
  }
  assert.ok(warm > 20, `wet mixing should pull warm ground into the stroke, got ${warm}`);
});

test('thumbs: library previews render without touching a browser', () => {
  const doc = newDoc(64, 64);
  for (const id of Object.keys(PRESETS)) {
    const canvas = renderThumb(PRESETS[id], { w: 96, h: 56, color: COLOR, bg: '#f5f2ea', field: doc.field, scale: 0.16 });
    assert.ok(canvas.width === 96 && canvas.height === 56);
    assert.ok(alphaPixels(canvas) > 40, `${id} thumb is empty`);
  }
});

test('determinism: a pinned seed reproduces a mark byte for byte', () => {
  const ids = ['graphite', 'charcoal', 'wc-wash', 'airbrush', 'spatter', 'fineliner'];
  for (const id of ids) {
    const brush = PRESETS[id];
    const samples = curve({ n: 22, x1: 260 });
    const a = newDoc(320, 240);
    const b = newDoc(320, 240);
    paint(a, brush, samples, { seed: 4242 });
    paint(b, brush, samples, { seed: 4242 });
    assert.deepEqual(
      pixels(a.activeLayer.canvas),
      pixels(b.activeLayer.canvas),
      `${id} should be reproducible from its seed`,
    );
    const randoms = ['jitterSize', 'jitterAlpha', 'hueJitter', 'scatter', 'speckle', 'bristles'];
    const hasRandomness = randoms.some((k) => (brush[k] || 0) > 0);
    if (hasRandomness) {
      const c = newDoc(320, 240);
      paint(c, brush, samples, { seed: 90210 });
      assert.notDeepEqual(
        pixels(a.activeLayer.canvas),
        pixels(c.activeLayer.canvas),
        `${id} ignores its seed — the randomness would not be reproducible either way`,
      );
      c.destroy();
    }
    a.destroy();
    b.destroy();
  }
});
