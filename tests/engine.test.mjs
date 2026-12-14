import test from 'node:test';
import assert from 'node:assert/strict';

import { clamp, lerp, hash2 } from '../js/engine/util.js';
import { shape, response, sizeFromPressure, taperCurve } from '../js/engine/curves.js';
import { hsvToRgb, rgbToHsv, mixSubtractive, quantize } from '../js/engine/color.js';
import { StrokeSmoother } from '../js/engine/stabilizer.js';
import { boxBlur, alphaField, rimField, bumpShade } from '../js/engine/imageops.js';
import { StrokeBuilder, symmetryTransforms } from '../js/engine/stroke.js';
import { Painter } from '../js/engine/paint.js';
import { PRESETS, cloneBrush } from '../js/engine/brushes.js';
import { PARAMS, normalizeBrush, visibleFor } from '../js/engine/params.js';

/** Recording sink: snapshots every dab/segment (the engine reuses objects). */
function recorder() {
  const dabs = [];
  const segments = [];
  return {
    dabs,
    segments,
    began: 0,
    ended: 0,
    begin() { this.began++; },
    dab(d) { dabs.push({ ...d, color: { ...d.color } }); },
    segment(s) { segments.push({ ...s, color: { ...s.color } }); },
    end(stroke, box) { this.ended++; this.box = box; },
  };
}

/** Straight-line sample generator, t in ms, pressure constant. */
function path({ n = 40, x0 = 100, y0 = 100, x1 = 400, y1 = 100, dt = 4, p = 0.6, az = 0, tilt = undefined, altitude = Math.PI / 2 - 0.3 }) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1);
    out.push({
      t: 1000 + i * dt,
      x: lerp(x0, x1, t),
      y: lerp(y0, y1, t),
      p,
      tilt,
      az,
      altitude,
    });
  }
  return out;
}

function run(brush, samples, { symmetry, doc = { width: 1200, height: 1200 } } = {}) {
  const sink = recorder();
  const builder = new StrokeBuilder({
    brush: normalizeBrush(brush),
    color: { r: 30, g: 40, b: 60 },
    sink,
    doc,
    symmetry,
    seed: 7,
  });
  builder.begin(samples[0]);
  for (let i = 1; i < samples.length; i++) builder.move(samples[i]);
  const box = builder.end(samples[samples.length - 1]);
  return { sink, box, builder };
}

test('util: clamp/lerp/hash are stable', () => {
  assert.equal(clamp(2), 1);
  assert.equal(clamp(-2), 0);
  assert.equal(clamp(0.5, 0, 2), 0.5);
  assert.equal(lerp(0, 10, 0.25), 2.5);
  assert.equal(hash2(3, 5, 1), hash2(3, 5, 1));
  assert.notEqual(hash2(3, 5, 1), hash2(4, 5, 1));
});

test('curves: pressure shaping is monotonic and bounded', () => {
  let prev = -1;
  for (let i = 0; i <= 40; i++) {
    const t = i / 40;
    const v = shape(t, 'soft', 0.5);
    assert.ok(v >= prev - 1e-9, 'soft curve must not go backwards');
    assert.ok(v >= 0 && v <= 1.0001, 'output stays in range');
    prev = v;
  }
  assert.equal(shape(0, 'firm', 0.5), 0);
  assert.ok(shape(0.5, 'firm', 0.6) < shape(0.5, 'soft', 0.6));
  assert.equal(response(1, { kind: 'linear', amount: 1, outMin: 0.2, outMax: 1 }), 1);
  assert.ok(Math.abs(response(0, { kind: 'linear', amount: 1, outMin: 0.2, outMax: 1 }) - 0.2) < 1e-9);
});

test('curves: size response honours minFactor and amount', () => {
  const full = sizeFromPressure(1, 40, 0.2, 1, 'linear', 0.5);
  const light = sizeFromPressure(0, 40, 0.2, 1, 'linear', 0.5);
  assert.ok(Math.abs(full - 40) < 1e-6, `expected 40, got ${full}`);
  assert.ok(Math.abs(light - 8) < 1e-6, `expected 8, got ${light}`);
  const noPressure = sizeFromPressure(0, 40, 0.2, 0, 'linear', 0.5);
  assert.ok(Math.abs(noPressure - 40) < 1e-6, 'amount 0 must ignore pressure');
});

test('curves: taper curve runs 1 → 0', () => {
  assert.ok(taperCurve(0) < 0.02);
  assert.ok(taperCurve(1) > 0.98);
});

test('color: hsv round trip and subtractive mixing', () => {
  const cases = [[20, 40, 60], [255, 12, 90], [4, 200, 250], [128, 128, 128]];
  for (const [r, g, b] of cases) {
    const { h, s, v } = rgbToHsv(r, g, b);
    const back = hsvToRgb(h, s, v);
    assert.ok(Math.abs(back.r - r) <= 1 && Math.abs(back.g - g) <= 1 && Math.abs(back.b - b) <= 1,
      `round trip ${r},${g},${b} -> ${JSON.stringify(back)}`);
  }
  const blue = { r: 30, g: 80, b: 200 };
  const yellow = { r: 240, g: 210, b: 40 };
  const green = mixSubtractive(blue, yellow, 0.5);
  assert.ok(green.g > green.r && green.g > green.b, `blue+yellow should go green, got ${JSON.stringify(green)}`);
  const q = quantize({ r: 130, g: 131, b: 129 });
  assert.equal(q.r, q.g);
});

test('stabilizer: one-euro kills jitter but keeps a fast line', () => {
  const sm = new StrokeSmoother({ strength: 0.7, autoSpeed: 0.9, lead: 0 });
  let sumRaw = 0;
  let sumSmooth = 0;
  let prevRaw = 0;
  let prevSm = 0;
  for (let i = 1; i <= 200; i++) {
    const x = i * 3 + (i % 2 ? 4 : -4); // steady ramp with alternating jitter
    const r = sm.process(i * 4, x, 100);
    sumRaw += Math.abs(x - prevRaw);
    sumSmooth += Math.abs(r.x - prevSm);
    prevRaw = x;
    prevSm = r.x;
  }
  // jitter doubles the travelled distance of the raw signal; smoothing removes it
  assert.ok(sumSmooth < sumRaw * 0.75, `smoothed travel ${sumSmooth} should be well under raw ${sumRaw}`);
});

test('stabilizer: lead pushes the nib forward along travel', () => {
  const mk = (lead) => {
    const sm = new StrokeSmoother({ strength: 0.3, autoSpeed: 1, lead });
    let last = null;
    for (let i = 1; i <= 60; i++) last = sm.process(1000 + i * 4, i * 8, 200);
    return last.x;
  };
  assert.ok(mk(0.9) > mk(0) + 1, 'lead must anticipate a moving stroke');
});

test('stroke: stamp mode places dabs by arc length', () => {
  const { sink, box } = run(
    { ...PRESETS.round, mode: 'stamp', spacing: 0.2, size: 20, pSize: 0, stabilizer: 0, lead: 0, taperOut: 0, scatter: 0, jitterSize: 0, bristles: 0 },
    path({ n: 40, dt: 4 }),
  );
  // 300 px of travel / (0.2 * 20 = 4 px) ≈ 75 dabs, plus the entry dab
  assert.ok(sink.dabs.length > 65 && sink.dabs.length < 85, `dab count ${sink.dabs.length}`);
  const spacings = [];
  for (let i = 1; i < sink.dabs.length; i++) {
    spacings.push(Math.hypot(sink.dabs[i].x - sink.dabs[i - 1].x, sink.dabs[i].y - sink.dabs[i - 1].y));
  }
  const mean = spacings.reduce((a, b) => a + b, 0) / spacings.length;
  assert.ok(Math.abs(mean - 4) < 0.4, `mean spacing ${mean} should track the 4 px target`);
  assert.ok(box.w >= 300 && box.x <= 100, 'bbox must cover the stroke');
});

test('stroke: pressure drives size and alpha', () => {
  const soft = run({ ...PRESETS.graphite, mode: 'stamp', spacing: 0.5, size: 60, pSize: 1, minSize: 0.1, stabilizer: 0, lead: 0, taperIn: 0, taperOut: 0, flow: 1, pAlpha: 1, pAlphaCurve: 'linear' }, path({ n: 20, p: 0.1 }));
  const hard = run({ ...PRESETS.graphite, mode: 'stamp', spacing: 0.5, size: 60, pSize: 1, minSize: 0.1, stabilizer: 0, lead: 0, taperIn: 0, taperOut: 0, flow: 1, pAlpha: 1, pAlphaCurve: 'linear' }, path({ n: 20, p: 1 }));
  const a = soft.sink.dabs[Math.floor(soft.sink.dabs.length / 2)];
  const b = hard.sink.dabs[Math.floor(hard.sink.dabs.length / 2)];
  assert.ok(b.size > a.size * 2, `full pressure (${b.size}) must be far wider than feather (${a.size})`);
  assert.ok(b.alpha > a.alpha, 'full pressure must deposit more');
});

test('stroke: a fast lift-off leaves a real flick', () => {
  const samples = path({ n: 24, x0: 100, x1: 400, dt: 2.5 });
  const withTaper = run({ ...PRESETS['brush-pen'], mode: 'stamp', spacing: 0.3, size: 30, taperOut: 1, stabilizer: 0, lead: 0 }, samples);
  const without = run({ ...PRESETS['brush-pen'], mode: 'stamp', spacing: 0.3, size: 30, taperOut: 0, stabilizer: 0, lead: 0 }, samples);
  const lastX = (r) => Math.max(...r.sink.dabs.map((d) => d.x));
  assert.ok(lastX(withTaper) > lastX(without) + 20, 'exit taper must extend the mark along travel');
  const tail = withTaper.sink.dabs.slice(-6);
  assert.ok(tail[tail.length - 1].size < tail[0].size, 'the flick must come to a point');
});

test('stroke: entry taper starts thin', () => {
  const { sink } = run({ ...PRESETS.round, mode: 'stamp', spacing: 0.4, size: 60, pSize: 0, taperIn: 0.9, taperOut: 0, stabilizer: 0, lead: 0, bristles: 0, jitterSize: 0 }, path({ n: 20, p: 1 }));
  const first = sink.dabs.slice(0, 3).map((d) => d.size);
  const after = sink.dabs.slice(-6).map((d) => d.size);
  assert.ok(Math.max(...first) < Math.min(...after) * 0.6, `entry ${first} should open into ${after}`);
});

test('stroke: ribbon emits segments with pressure-driven width', () => {
  const light = run({ ...PRESETS['fineliner'], mode: 'ribbon', nibOn: false, pSize: 1, minSize: 0.2, stabilizer: 0, lead: 0 }, path({ n: 30, p: 0.2 }));
  const heavy = run({ ...PRESETS['fineliner'], mode: 'ribbon', nibOn: false, pSize: 1, minSize: 0.2, stabilizer: 0, lead: 0 }, path({ n: 30, p: 1 }));
  assert.equal(light.sink.dabs.length, 0, 'ribbon mode must not emit dabs');
  assert.ok(light.sink.segments.length > 20, `segments ${light.sink.segments.length}`);
  const w = (r) => r.sink.segments[Math.floor(r.sink.segments.length / 2)].w1;
  assert.ok(w(heavy) > w(light) * 2, `heavy ${w(heavy)} vs light ${w(light)}`);
});

test('stroke: broad nib produces thick and thin from direction alone', () => {
  const { sink } = run(
    { ...PRESETS['broad-nib'], mode: 'ribbon', nibOn: true, nibAngle: 90, nibLag: 0, nibThick: 0.08, size: 40, pSize: 0, stabilizer: 0, lead: 0, taperIn: 0, taperOut: 0 },
    path({ n: 20, x0: 100, x1: 100, y0: 100, y1: 400 }), // travelling straight down, nib horizontal
  );
  const seg = sink.segments[Math.floor(sink.segments.length / 2)];
  // nib along x, travel along y → the footprint projects at nearly full width
  assert.ok(seg.w1 > 39, `cross-nib stroke should be full width, got ${seg.w1}`);
});

test('stroke: tilt flattens the tip into an ellipse', () => {
  const opts = { ...PRESETS.conte, mode: 'stamp', tiltRound: 1, roundness: 1, pSize: 0, spacing: 0.6, stabilizer: 0, lead: 0, bristles: 0, carrier: 0 };
  const upright = run(opts, path({ n: 26, dt: 8, p: 0.8, altitude: Math.PI / 2 - 0.02 }));
  const laid = run(opts, path({ n: 26, dt: 8, p: 0.8, altitude: 0.12 }));
  const tail = (r) => r.sink.dabs.slice(-4);
  const r1 = tail(upright).reduce((a, d) => a + d.ry / d.rx, 0) / 4;
  const r2 = tail(laid).reduce((a, d) => a + d.ry / d.rx, 0) / 4;
  assert.ok(r1 > 0.9, `upright pen should stay round, got ${r1}`);
  assert.ok(r2 < r1 - 0.35, `laid-down tip must flatten: ${r1} → ${r2}`);
});

test('stroke: airbrush sprays over time even when held still', () => {
  const sink = recorder();
  const builder = new StrokeBuilder({
    brush: normalizeBrush({ ...PRESETS.airbrush, rate: 200, spacing: 1.2, size: 60, stabilizer: 0, lead: 0 }),
    color: { r: 10, g: 10, b: 10 },
    sink,
    doc: { width: 800, height: 800 },
    seed: 3,
  });
  const s = path({ n: 3, x0: 200, x1: 200, y0: 200, y1: 200 });
  builder.begin(s[0]);
  for (let i = 20; i <= 500; i += 20) builder.tick(1000 + i);
  assert.ok(sink.dabs.length > 60, `held spray should keep emitting, got ${sink.dabs.length}`);
  const spread = new Set(sink.dabs.map((d) => `${Math.round(d.x / 10)}:${Math.round(d.y / 10)}`));
  assert.ok(spread.size > 5, 'spray must scatter across the tip');
});

test('stroke: symmetry mirrors and radials instances', () => {
  const mirror = run({ ...PRESETS.round, mode: 'stamp', spacing: 0.5, size: 20, stabilizer: 0, lead: 0, taperOut: 0 }, path({ n: 12, x0: 300, x1: 400, y0: 300, y1: 400 }), { symmetry: { mode: 'mirror-x' }, doc: { width: 800, height: 800 } });
  const plain = run({ ...PRESETS.round, mode: 'stamp', spacing: 0.5, size: 20, stabilizer: 0, lead: 0, taperOut: 0 }, path({ n: 12, x0: 300, x1: 400, y0: 300, y1: 400 }), { doc: { width: 800, height: 800 } });
  assert.equal(mirror.sink.dabs.length, plain.sink.dabs.length * 2);
  const xs = mirror.sink.dabs.map((d) => d.x);
  assert.ok(Math.min(...xs) < 400 && Math.max(...xs) > 400, 'mirror instances must land on both sides');
  const mirrorSet = new Set(mirror.sink.dabs.map((d) => Math.round(d.x)));
  assert.ok([...mirrorSet].some((v) => v < 380), 'a reflected copy must exist');

  const radial = symmetryTransforms({ mode: 'radial', count: 6, center: { x: 0, y: 0 } }, 100, 100);
  assert.equal(radial.length, 6);
  const first = radial[1];
  assert.ok(Math.abs(first.a - Math.cos(Math.PI / 3)) < 1e-6, 'radial step must be 60°');
});

test('stroke: jitter is deterministic for a given seed', () => {
  const opts = { ...PRESETS.charcoal, mode: 'bristle', jitterSize: 0.8, scatter: 0.4, spacing: 0.5, stabilizer: 0, lead: 0, taperOut: 0 };
  const a = run(opts, path({ n: 16 }));
  const b = run(opts, path({ n: 16 }));
  assert.equal(a.sink.dabs.length, b.sink.dabs.length);
  for (let i = 0; i < a.sink.dabs.length; i++) {
    assert.equal(a.sink.dabs[i].x, b.sink.dabs[i].x);
    assert.equal(a.sink.dabs[i].size, b.sink.dabs[i].size);
  }
});

test('stroke: bbox always covers emitted geometry', () => {
  const { sink, box } = run({ ...PRESETS['wc-round'], mode: 'watercolor', spacing: 0.4, size: 90, scatter: 0.6, stabilizer: 0, lead: 0 }, path({ n: 18, x0: 60, x1: 500, y0: 90, y1: 300 }), { doc: { width: 600, height: 400 } });
  assert.ok(box.x >= 0 && box.y >= 0);
  assert.ok(box.x + box.w <= 600 && box.y + box.h <= 400, 'bbox must stay inside the document');
  assert.ok(box.x <= Math.min(...sink.dabs.map((d) => d.x)) + 1);
});

test('imageops: box blur preserves a constant field and smooths a spike', () => {
  const w = 32;
  const h = 32;
  const flat = new Float32Array(w * h).fill(0.4);
  const out = boxBlur(flat, w, h, 3, 2, new Float32Array(w * h));
  for (let i = 0; i < out.length; i++) assert.ok(Math.abs(out[i] - 0.4) < 1e-5);

  const spike = new Float32Array(w * h);
  spike[16 * w + 16] = 1;
  const blurred = boxBlur(spike, w, h, 2, 2, new Float32Array(w * h));
  assert.ok(blurred[16 * w + 16] < 0.25 && blurred[16 * w + 16] > 0, 'peak must spread');
  assert.ok(blurred[16 * w + 17] > 0.001, 'neighbour must receive energy');
});

test('imageops: rim field is zero on fills and peaks on edges', () => {
  const w = 64;
  const h = 64;
  const a = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) a[y * w + x] = x < 40 ? 1 : 0;
  const blurred = boxBlur(a, w, h, 4, 2, new Float32Array(w * h));
  const rim = rimField(a, blurred, new Float32Array(w * h), 2, 1);
  // field varies along x, so index as row*w + col
  assert.ok(rim[32 * w + 39] > 0.4, `edge must light up, got ${rim[32 * w + 39]}`);
  assert.ok(rim[32 * w + 10] < 0.02, `middle of a fill must stay clean, got ${rim[32 * w + 10]}`);
  assert.ok(rim[32 * w + 55] < 0.02, 'outside the shape must stay clean');
});

test('imageops: bump shading follows surface normals', () => {
  const w = 64;
  const h = 64;
  const flat = new Float32Array(w * h).fill(0.5);
  const r1 = bumpShade(flat, w, h, { depth: 1, gloss: 0.5 });
  assert.ok(r1.shade[1000] > 0.85 && r1.shade[1000] <= 1.001, `flat plate must be near-fully lit, got ${r1.shade[1000]}`);
  assert.ok(r1.spec[1000] < 0.6);

  const ridge = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) ridge[y * w + x] = Math.sin(x * 0.4) * 0.25 + 0.5;
  const r2 = bumpShade(ridge, w, h, { depth: 1, gloss: 0.8, shininess: 12 });
  const spread = Math.max(...r2.shade) - Math.min(...r2.shade);
  assert.ok(spread > 0.15, `a ridge must create shading spread, got ${spread}`);
  assert.ok(Math.max(...r2.spec) > 0.05, 'a ridge must catch a highlight');
});

test('imageops: alphaField reads the 4th byte', () => {
  const d = new Uint8ClampedArray([1, 2, 3, 255, 4, 5, 6, 128]);
  const f = alphaField(d, 2, 1);
  assert.equal(f[0], 1);
  assert.ok(Math.abs(f[1] - 128 / 255) < 1e-6);
});

test('paint: ribbon half-width follows the tip ellipse', () => {
  const hw = Painter.prototype._ribbonHW;
  const nx = 0;
  const ny = 1; // travelling along +x, normal is y
  const round = hw(40, 1, 0, nx, ny);
  assert.ok(Math.abs(round - 20) < 1e-6, `round tip half width ${round}`);
  // tip long axis aligned with travel → only the thin axis projects across it
  const thin = hw(40, 0.25, 0, nx, ny);
  assert.ok(Math.abs(thin - 5) < 1e-6, `flat tip along travel ${thin}`);
  // tip long axis across travel → full width, the classic broad-nib thick stroke
  const thick = hw(40, 0.25, Math.PI / 2, nx, ny);
  assert.ok(Math.abs(thick - 20) < 1e-6, `broad nib across travel ${thick}`);
});

test('presets: every brush is schema-valid and renders something', () => {
  const ids = Object.keys(PRESETS);
  assert.ok(ids.length >= 20, `expected a full library, got ${ids.length}`);
  for (const id of ids) {
    const brush = PRESETS[id];
    assert.equal(brush.mode, normalizeBrush(brush).mode, `${id} mode`);
    for (const [k, v] of Object.entries(brush)) {
      if (!(k in PARAMS) && !['id', 'name', 'group'].includes(k)) assert.fail(`${id}: unknown param ${k}`);
      if (PARAMS[k] && PARAMS[k].type === 'num') {
        assert.ok(v >= PARAMS[k].min - 1e-9 && v <= PARAMS[k].max + 1e-9, `${id}.${k} = ${v} out of range`);
      }
    }
    const { sink } = run(brush, path({ n: 26, x0: 80, x1: 520, y0: 160, y1: 220, dt: 5 }), { doc: { width: 640, height: 360 } });
    const marks = sink.dabs.length + sink.segments.length;
    assert.ok(marks > 5, `${id} produced only ${marks} marks`);
    assert.ok(sink.dabs.every((d) => Number.isFinite(d.x) && Number.isFinite(d.y) && d.size > 0));
    assert.ok(sink.box.w > 0 && sink.box.h > 0, `${id} produced an empty bbox`);
    assert.ok(brush.size >= PARAMS.size.min);
  }
});

test('presets: brush cloning keeps the library immutable', () => {
  const c = cloneBrush('graphite', { size: 99, name: 'My Pencil', id: 'mine' });
  assert.equal(c.size, 99);
  assert.equal(PRESETS.graphite.size, 14);
  const clamped = cloneBrush('graphite', { size: 100000 });
  assert.equal(clamped.size, PARAMS.size.max, 'out-of-range edits must clamp');
});

test('params: tuning panels only expose relevant controls per mode', () => {
  assert.equal(visibleFor('relief', 'impasto'), true);
  assert.equal(visibleFor('relief', 'stamp'), false);
  assert.equal(visibleFor('edgeDarken', 'watercolor'), true);
  assert.equal(visibleFor('nibWidth', 'ribbon'), true);
  assert.equal(visibleFor('nibWidth', 'airbrush'), false);
  assert.equal(visibleFor('smudge', 'smudge'), true);
  assert.equal(visibleFor('size', 'impasto'), true);
});
