/**
 * A note on the numbers: everything here runs through the pure-JS rasteriser in
 * fake-canvas.mjs, so blits (drawImage, pattern fills, blend modes) are CPU work
 * that Safari does on the GPU. The column that matters for engine tuning is
 * `commit`, which is where the per-pixel post passes run — those stay on the CPU
 * on device too.
 *
 * bench.mjs — headless cost probe for the brush engine (run: node tests/bench.mjs).
 *
 * Uses the pure-JS rasteriser in fake-canvas.mjs, so blit numbers are a
 * pessimistic floor: a real iPad gets a GPU-backed 2D canvas. The per-dab maths —
 * the part this engine actually owns — is the same code either way.
 */
import { installFakeDom, FakeCanvas } from './fake-canvas.mjs';
import { installDom } from './dom-shim.mjs';

installFakeDom();
installDom(FakeCanvas);

const { ArtDocument } = await import('../js/engine/document.js');
const { PRESETS } = await import('../js/engine/brushes.js');
const { PAPERS } = await import('../js/engine/textures.js');
const { clamp01, now } = await import('../js/engine/util.js');

const W = 2048;
const H = 1365;

/** One S-curve stroke of `points` samples, drawn then committed. */
function run(brushId, overrides = {}, { points = 140, holdMs = 1600 } = {}) {
  const doc = new ArtDocument({ width: W, height: H, paper: PAPERS[1] });
  const brush = { ...PRESETS[brushId], ...overrides };
  const b = doc.beginStroke({ brush, color: { r: 30, g: 40, b: 60 } });
  if (!b) {
    doc.destroy();
    return null;
  }
  const t0 = now();
  doc.sample('begin', {
    t: t0,
    x: 200,
    y: H / 2,
    p: 0.25,
    tilt: 0.3,
  });
  for (let i = 1; i <= points; i++) {
    const u = i / points;
    doc.sample('move', {
      t: t0 + u * holdMs,
      x: 200 + u * (W - 400),
      y: H / 2 + Math.sin(u * Math.PI * 3) * 180,
      p: clamp01(0.25 + 0.6 * Math.sin(u * Math.PI)),
      tilt: 0.3,
    });
  }
  const marks = b.dabCount;
  const sampleMs = now() - t0;
  const c0 = now();
  const res = doc.endStroke({ t: t0 + holdMs, x: W - 200, y: H / 2, p: 0.2, tilt: 0.3 });
  const commitMs = now() - c0;
  doc.destroy();
  return { sampleMs, commitMs, marks, dabs: res ? res.dabs : 0, passes: res ? res.passes : [] };
}

const CASES = [
  ['fineliner', 'ink line'],
  ['graphite', 'pencil bristles'],
  ['charcoal', 'fuzzy charcoal'],
  ['round', 'soft brush'],
  ['gouache', 'opaque + impasto-ish'],
  ['impasto', 'palette knife lighting'],
  ['wc-wash', 'watercolour + wet edges'],
  ['airbrush', 'spray'],
  ['finger', 'smudge'],
  ['eraser', 'eraser'],
];

const rows = [['brush', 'what', 'marks', 'samples', 'commit', 'post passes']];
for (const [id, what] of CASES) {
  const r = run(id);
  if (!r) continue;
  rows.push([id, what, String(Math.max(r.marks, r.dabs)), `${r.sampleMs.toFixed(1)}ms`, `${r.commitMs.toFixed(1)}ms`, r.passes.join('+') || '—']);
}
const fat = run('wc-wash', { size: 220, spacing: 0.03 }, { points: 90 });
rows.push(['wc-wash', '220px, dense — worst case', String(Math.max(fat.marks, fat.dabs)), `${fat.sampleMs.toFixed(1)}ms`, `${fat.commitMs.toFixed(1)}ms`, fat.passes.join('+') || '—']);

const w = rows.reduce((acc, r) => r.map((c, i) => Math.max(acc[i] || 0, c.length)), []);
console.log(rows.map((r) => r.map((c, i) => c.padEnd(w[i])).join('  ')).join('\n'));

