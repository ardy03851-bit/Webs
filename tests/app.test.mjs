import test from 'node:test';
import assert from 'node:assert/strict';
import { installFakeDom, FakeCanvas } from './fake-canvas.mjs';

installFakeDom();
const { installDom, pump } = await import('./dom-shim.mjs');
installDom(FakeCanvas);

const { ArtDocument } = await import('../js/engine/document.js');
await import('../js/app.js');
const studio = globalThis.window.pigment;

function keydown(key, mods = {}) {
  const fn = (globalThis.document._winListeners || new Map()).get('keydown');
  assert.ok(fn, 'app should bind a keydown handler');
  const target = globalThis.document.createElement('div');
  fn[0]({ key, target, preventDefault() {}, ...mods });
}

function strokeSamples(n = 18) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1);
    out.push({
      t: 1000 + i * 5,
      x: 300 + t * 420,
      y: 260 + Math.sin(t * Math.PI) * 60,
      p: 0.3 + 0.5 * Math.sin(t * Math.PI),
      az: 0.2,
      altitude: 1.2,
      type: 'pen',
    });
  }
  return out;
}

function drawThroughHandlers(samples = strokeSamples()) {
  const h = studio.capture.h;
  h.onBegin(samples[0]);
  h.onMove(samples.slice(1));
  h.onEnd(samples[samples.length - 1]);
}

function layerPixels() {
  const buf = studio.doc.activeLayer.canvas._buffer();
  let n = 0;
  for (let i = 3; i < buf.length; i += 4) if (buf[i] > 8) n++;
  return n;
}

test('boot: the studio starts, sizes the canvas and fills its panels', () => {
  assert.equal(studio.bootError, undefined, `boot failed: ${studio.bootError && studio.bootError.stack}`);
  assert.ok(studio.doc.width > 400 && studio.doc.height > 300, 'document should be sized from the stage');
  assert.ok(studio.doc.width * studio.doc.height < 9e6, 'document must respect the pixel budget');
  assert.ok(studio.rail.tiles.size >= 29, `library rail should list every preset (${studio.rail.tiles.size})`);
  assert.ok(studio.tuner.rows.size >= 40, `tuner should expose the schema (${studio.tuner.rows.size})`);
  assert.equal(studio.doc.layers.length, 1);
  assert.ok(studio.picker.swatchEls.length >= 20);
  pump(3);
  const painted = studio.display._buffer ? studio.display.width : 0;
  assert.ok(painted > 0, 'display canvas must be sized');
});

test('boot: no missing element ids were referenced', () => {
  // the shim returns null for any id absent from index.html, so a typo would have
  // thrown during boot; assert the critical handles really exist
  for (const id of ['stage', 'display', 'overlay', 'rail', 'paneEngine', 'paneSurface', 'paneStack', 'dock', 'hud', 'toast', 'sheet', 'symSheet']) {
    assert.ok(globalThis.document.getElementById(id), `#${id} is missing from index.html`);
  }
});

test('first run on a tablet: the app is usable with a finger, and publishes its profile', () => {
  // nothing has been drawn yet, so no Pencil has been seen
  const root = globalThis.document.documentElement;
  assert.equal(studio.inputMode, 'touch', 'the shim reports an iPad-class touch device');
  assert.equal(root.dataset.input, 'touch', 'CSS must be able to see the input class');
  assert.equal(root.dataset.size, 'roomy', '1280x800 is a roomy viewport');
  assert.equal(studio.pref('pencilSeen'), null, 'a fresh install has never seen a pencil');
  assert.equal(studio.capture.allowFingerDraw, true, 'a tablet must be able to draw before the pencil is found');
  assert.equal(globalThis.document.getElementById('toolFinger').classList.contains('is-on'), true);
});

test('drawing: pencil samples reach the layer through the engine', () => {
  const before = layerPixels();
  drawThroughHandlers();
  const after = layerPixels();
  assert.ok(after > before + 40, `stroke should paint (${before} → ${after})`);
  assert.equal(studio.doc.history.length, 1, 'commit should push one undo step');
  assert.ok(Number.isFinite(Number(globalThis.document.getElementById('hudDabs').textContent)));
});

test('drawing: held strokes keep spraying and the loop stays alive', () => {
  const h = studio.capture.h;
  const samples = strokeSamples(6);
  h.onBegin(samples[0]);
  h.onMove(samples.slice(1));
  const held = studio.doc.stroke;
  assert.ok(held, 'stroke should be live');
  for (let i = 0; i < 8; i++) {
    studio.doc.tick(1200 + i * 20);
    pump(1);
  }
  h.onEnd(samples[samples.length - 1]);
  assert.equal(studio.doc.stroke, null, 'stroke must be committed and cleared');
});

test('tools: eraser and picker switch cleanly, keys work', () => {
  studio.setTool('eraser');
  assert.equal(studio.brush.mode, 'eraser');
  keydown('b');
  assert.equal(studio.tool, 'brush');
  keydown('e');
  assert.equal(studio.tool, 'eraser');
  studio.setTool('pick');
  const hit = studio.capture.h.onToolTap({ clientX: 500, clientY: 300, pointerType: 'pen', pressure: 1, timeStamp: 1000, buttons: 1 });
  assert.equal(hit, true, 'picker should consume the tap');
  studio.setTool('brush');
  assert.equal(studio.capture.h.onToolTap({ clientX: 500, clientY: 300, pointerType: 'pen', pressure: 1, timeStamp: 1001, buttons: 1 }), false);
});

test('tuner: slider and mode controls write into the live brush', () => {
  studio.setTool('brush');
  studio.rail.pick('graphite');
  const sizeRow = studio.tuner.rows.get('size');
  sizeRow.input.value = '120';
  sizeRow.input.dispatch('input');
  assert.equal(studio.brush.size, 120);

  const chip = studio.tuner.modeChips[5]; // impasto
  chip.dispatch('click');
  assert.equal(studio.brush.mode, 'impasto');
  assert.ok(studio.doc.history.length >= 1);

  studio.setParam('mode', 'bristle');
  assert.equal(studio.brush.mode, 'bristle');
  // out-of-range values must clamp through the schema
  studio.setParam('size', 9999);
  assert.equal(studio.brush.size, 400);

  const flowRow = studio.tuner.rows.get('flow');
  flowRow.input.value = '0.25';
  flowRow.input.dispatch('input');
  assert.ok(Math.abs(studio.brush.flow - 0.25) < 1e-6);
});

test('dock: size, opacity and flow stay in sync with the brush', () => {
  studio.dock.size.value = '64';
  studio.dock.size.dispatch('input');
  assert.equal(studio.brush.size, 64);
  studio.dock.opacity.value = '0.4';
  studio.dock.opacity.dispatch('input');
  assert.ok(Math.abs(studio.brush.opacity - 0.4) < 1e-6);
  studio.syncDock();
  assert.equal(globalThis.document.getElementById('opacityOut').textContent, '40%');
});

test('gesture: pinch zooms around the fingers, two fingers pan', () => {
  studio.fit();
  const s0 = studio.view.s;
  studio.capture.h.onGesture({ scale: 1.35, dx: 0, dy: 0, cx: 400, cy: 300 });
  assert.ok(studio.view.s > s0 * 1.3, 'pinch should zoom in');
  const t0 = { x: studio.view.tx, y: studio.view.ty };
  studio.capture.h.onGesture({ scale: 1, dx: 40, dy: 25, cx: 400, cy: 300 });
  assert.ok(Math.abs(studio.view.tx - (t0.x + 40)) < 1e-6, 'pan must translate the view');
  const label = globalThis.document.getElementById('zoomReadout').textContent;
  assert.ok(/%$/.test(label), 'zoom readout should show a percentage');
});

test('layers: add, reorder, blend, opacity, clear and delete all work', () => {
  studio.setTool('brush');
  studio.rail.pick('round');
  const doc = studio.doc;
  const start = doc.layers.length;
  doc.addLayer('Wash');
  studio.layers.render();
  assert.equal(doc.layers.length, start + 1);
  assert.equal(doc.active, doc.layers.length - 1);
  drawThroughHandlers();
  const painted = layerPixels();
  assert.ok(painted > 0, 'new layer should accept paint');
  doc.layers[doc.active].blend = 'multiply';
  doc.layers[doc.active].opacity = 0.5;
  studio.dirty = true;
  pump(2);
  assert.ok(doc.moveLayer(doc.active, -1));
  studio.layers.render();
  assert.ok(doc.layers.length >= 2);
  doc.removeLayer(doc.layers.length - 1);
  studio.layers.render();
  assert.equal(doc.layers.length, start);
});

test('surfaces: paper switch and light angle rebuild the engine environment', () => {
  const buttons = globalThis.document.getElementById('paneSurface').querySelectorAll('.paper-btn');
  assert.ok(buttons.length >= 4, 'paper picker should render options');
  buttons[2].dispatch('click');
  assert.equal(studio.paper.id, 'rough');
  assert.ok(studio.doc.toothTile.width > 0);
  pump(2);
  studio.doc.lightAngle = -1.2;
  studio.painterLightSync();
  assert.equal(studio.doc.painter.env.lightAngle, -1.2);
});

test('symmetry: mode and count flow into the stroke builder', () => {
  studio.setTool('brush');
  studio.buildSymPane();
  const chips = globalThis.document.getElementById('symModes').children;
  chips[4].dispatch('click'); // radial
  assert.equal(studio.symmetry.mode, 'radial');
  const before = layerPixels();
  drawThroughHandlers(strokeSamples(10));
  assert.ok(layerPixels() > before, 'radial stroke should paint copies');
  chips[0].dispatch('click'); // off
  assert.equal(studio.symmetry.mode, 'none');
});

test('history: undo/redo buttons drive the document ring', () => {
  const undoBtn = globalThis.document.getElementById('btnUndo');
  const redoBtn = globalThis.document.getElementById('btnRedo');
  const n = studio.doc.history.length;
  assert.ok(n > 0);
  undoBtn.dispatch('click');
  assert.equal(studio.doc.history.length, n - 1);
  assert.equal(studio.doc.canRedo, true);
  redoBtn.dispatch('click');
  assert.equal(studio.doc.history.length, n);
  assert.equal(undoBtn.disabled, false);
});

test('brush library: picking a preset and saving a custom brush', () => {
  studio.rail.pick('impasto');
  assert.equal(studio.brush.mode, 'impasto');
  assert.equal(studio.tool, 'brush');
  const before = studio.custom.length;
  studio.setParam('size', 88, false);
  studio.rail.onSave();
  assert.equal(studio.custom.length, before + 1);
  const mine = studio.custom[0];
  assert.equal(mine.size, 88);
  studio.rail.pick(mine.id);
  assert.equal(studio.brush.size, 88);
});

test('colour: picker, swatches and export all behave', () => {
  studio.picker.setColor({ r: 220, g: 40, b: 90 }, true);
  assert.equal(studio.color.r, 220);
  const chip = globalThis.document.getElementById('colorChip');
  assert.equal(chip.style.background, '#dc285a');
  studio.picker.swatchEls[3].dispatch('click');
  studio.exportPNG();
  assert.ok(globalThis.document.getElementById('toast').textContent.includes('Saved PNG'));
});

test('persistence: preferences round-trip through localStorage', async () => {
  studio.persist();
  await new Promise((r) => setTimeout(r, 320));
  const raw = globalThis.localStorage.getItem('pigment.studio.v1');
  assert.ok(raw, 'prefs should be stored');
  const parsed = JSON.parse(raw);
  assert.equal(parsed.paper, studio.paper.id);
  assert.equal(parsed.tool, studio.tool);
  assert.ok(parsed.custom.length >= 1);
  assert.ok(parsed.brush.size > 0);
});

test('reset and new sheet: destructive actions stay undoable or announced', () => {
  studio.setTool('brush');
  studio.rail.pick('graphite');
  studio.setParam('size', 200, false);
  studio.resetBrush();
  assert.equal(studio.brush.size, 14, 'graphite preset default');
  // a saved brush must reset to its own saved values, not to a stock preset
  studio.rail.pick(studio.custom[0].id);
  studio.setParam('size', 5, false);
  studio.resetBrush();
  assert.equal(studio.brush.size, 88, 'custom brushes reset to their saved size');
  studio.newSheet();
  assert.equal(studio.doc.history.length, 0);
  drawThroughHandlers();
  assert.ok(layerPixels() > 0);
  pump(2);
});

test('new sheet: surfaces are reused, contents and history are wiped', () => {
  const doc = studio.doc;
  const firstLayer = doc.layers[0].canvas;
  drawThroughHandlers();
  pump(2);
  assert.ok(layerPixels() > 0, 'the sheet should have paint on it first');
  studio.newSheet();
  assert.equal(studio.doc, doc, 'a new sheet reuses the same surfaces (no reallocation churn)');
  assert.equal(doc.layers[0].canvas, firstLayer, 'layer canvases must not be swapped out');
  assert.equal(doc.history.length, 0, 'the undo ring is emptied');
  assert.equal(doc.redo.length, 0);
  assert.equal(layerPixels(), 0, 'the sheet really is blank');
  assert.equal(studio.stroke, null, 'no stroke may survive a new sheet');
  drawThroughHandlers();
  assert.ok(layerPixels() > 0, 'and drawing works again immediately');
  pump(2);
});

test('destroy: an unused document releases every surface', () => {
  const doomed = new ArtDocument({ width: 200, height: 160, paper: studio.paper });
  doomed.addLayer();
  doomed.destroy();
  assert.equal(doomed.layers.length, 0, 'layers must be dropped');
  assert.equal(doomed.history.length, 0, 'history must be dropped');
  assert.equal(doomed.scratch.width, 1, 'backing stores must be released');
  assert.equal(doomed.beginStroke({ brush: studio.brush, color: studio.color }), null, 'a dead document refuses strokes');
});

test('palm rejection: the first real pencil stroke hands fingers over to navigation', () => {
  studio.capture.allowFingerDraw = true;
  if (!studio._prefs) studio._prefs = {};
  studio._prefs.pencilSeen = false;
  drawThroughHandlers(strokeSamples(8));
  assert.equal(studio.pref('pencilSeen'), true, 'the pencil must be remembered');
  assert.equal(studio.capture.allowFingerDraw, false, 'a pencil means palm rejection');
  assert.equal(globalThis.document.getElementById('toolFinger').classList.contains('is-on'), false);
  // and only once: a second pencil stroke must not nag again
  const before = globalThis.document.getElementById('toast').textContent;
  drawThroughHandlers(strokeSamples(8));
  assert.equal(globalThis.document.getElementById('toast').textContent, before, 'pencil detection must not repeat');
});

test('a blocked finger is explained instead of doing nothing', () => {
  studio._blockedAt = 0;
  studio.explainBlocked('finger', { pointerType: 'touch' });
  const toast = globalThis.document.getElementById('toast');
  assert.ok(toast.classList.contains('is-shown'), 'the toast should be visible');
  assert.match(toast.textContent, /draw-with-finger/);
  // throttled, because a palm rest must not spam
  const text = toast.textContent;
  studio.explainBlocked('finger', { pointerType: 'touch' });
  assert.equal(toast.textContent, text);
});

test('cursor: the pointer stays visible until something replaces it', () => {
  const stage = globalThis.document.getElementById('stage');
  studio.setTool('brush');
  studio.lastPointerType = null;
  studio.cursorWant = null;
  studio.syncCursor();
  assert.equal(stage.style.cursor, 'crosshair', 'no hover sample yet, so keep a visible cursor');
  studio.lastPointerType = 'mouse';
  studio.syncCursor();
  assert.equal(stage.style.cursor, 'none', 'the overlay draws the tip for a hovering mouse');
  studio.lastPointerType = 'pen';
  studio.cursorWant = null;
  studio.syncCursor();
  assert.equal(stage.style.cursor, 'none');
  studio.lastPointerType = null;
  studio.cursorWant = null;
  studio.setTool('pick');
  assert.equal(stage.style.cursor, 'crosshair', 'the picker always keeps a crosshair');
  studio.setTool('brush');
});

test('the tuner sheet can always be dismissed', () => {
  const wrap = globalThis.document.getElementById('tunerWrap');
  globalThis.document.getElementById('btnTuner').click();
  assert.ok(wrap.classList.contains('is-open'), 'the toolbar button opens the panel');
  globalThis.document.getElementById('tunerGrab').click();
  assert.equal(wrap.classList.contains('is-open'), false, 'the grab handle must close it again');
});

test('density: a small window drops to a compact scale', () => {
  const root = globalThis.document.documentElement;
  globalThis.window.innerWidth = 430;
  globalThis.window.innerHeight = 620;
  assert.equal(studio.applyDensity(), true, 'crossing a breakpoint must report a change');
  assert.equal(root.dataset.size, 'tiny');
  assert.equal(studio.applyDensity(), false, 'an unchanged bucket must not churn the DOM');
  globalThis.window.innerWidth = 1280;
  globalThis.window.innerHeight = 800;
  assert.equal(studio.applyDensity(), true);
  assert.equal(root.dataset.size, 'roomy');
});

test('diagnostics: the app can describe its own state', () => {
  const report = studio.debug();
  assert.equal(typeof report, 'string');
  assert.match(report, /input (mouse|touch)/);
  assert.match(report, /density (roomy|compact|tiny)/);
  assert.match(report, /tool (brush|eraser|pick)/);
  assert.match(report, /boot ok/, 'the booted studio should report a clean start');
  assert.match(report, /doc \d+x\d+/);
});

test('icons are sized in the markup, not left to the default 300x150 svg box', async () => {
  const { svg, icon } = await import('../js/ui/dom.js');
  const raw = svg('<path d="M4 4h4v4H4Z" />');
  assert.match(raw, /width="20"/, 'an unsized inline svg falls back to 300x150 in a browser');
  assert.match(raw, /height="20"/);
  assert.match(raw, /viewBox="0 0 24 24"/);
  const markup = icon('undo');
  assert.equal(typeof markup, 'string', 'icon() is used as innerHTML, so it has to be markup');
  assert.match(markup, /^<span class="ico">/, 'icons keep their sizing wrapper');
  assert.match(markup, /width="20"/);
  assert.ok(!markup.includes('[object'), 'icon() must never stringify a node');
  assert.match(icon('eye', { size: 16 }), /width="16"/, 'per-call size must be honoured');
  // every chrome button got real markup
  for (const id of ['btnUndo', 'btnRedo', 'btnSave', 'btnTuner', 'toolBrush', 'toolFinger', 'sheetClose', 'symClose']) {
    const holder = globalThis.document.getElementById(id).innerHTML;
    assert.equal(typeof holder, 'string', `${id} innerHTML is not markup`);
    assert.match(holder, /<svg[^>]*width="20"/, `${id} has no sized icon`);
    assert.ok(!holder.includes('[object'), `${id} rendered a stringified node`);
  }
});

test('a failed boot clears the splash instead of covering the screen forever', () => {
  const boot = globalThis.document.getElementById('boot');
  const previousDisplay = boot.style.display;
  studio.reportError(new Error('synthetic failure'));
  assert.equal(boot.style.display, 'none', 'the splash must stop blocking input');
  const card = globalThis.document.getElementById('bootError');
  assert.ok(card, 'an error card should be created');
  assert.match(card.innerHTML, /synthetic failure/);
  assert.equal(studio.bootError.message, 'synthetic failure');
  // and the app must be able to recover its reported state afterwards
  studio.bootError = undefined;
  boot.style.display = previousDisplay;
  card.innerHTML = '';
});
