import test from 'node:test';
import assert from 'node:assert/strict';
import { installFakeDom } from './fake-canvas.mjs';

installFakeDom();
const { installDom } = await import('./dom-shim.mjs');
const { FakeCanvas } = await import('./fake-canvas.mjs');
installDom(FakeCanvas);
const { PointerCapture } = await import('../js/input/pointer.js');

/** Minimal event-target stand-in for the stage. */
function makeStage() {
  const listeners = new Map();
  return {
    listeners,
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    setPointerCapture() {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 1000, height: 700 }),
    emit(type, ev = {}) {
      const event = {
        type,
        preventDefault() {},
        stopPropagation() {},
        pointerId: 1,
        pointerType: 'pen',
        buttons: 1,
        pressure: 0.5,
        clientX: 100,
        clientY: 100,
        timeStamp: 1000,
        ...ev,
      };
      (listeners.get(type) || []).forEach((fn) => fn(event));
      return event;
    },
  };
}

function harness() {
  const calls = { begin: [], move: [], end: [], gesture: [], hover: [], tap: [] };
  const stage = makeStage();
  const capture = new PointerCapture({
    element: stage,
    toDoc: (x, y) => ({ x, y }),
    handlers: {
      onBegin: (s) => calls.begin.push(s),
      onMove: (list) => calls.move.push(list.length),
      onEnd: (s) => calls.end.push(s),
      onGesture: (g) => calls.gesture.push(g),
      onHover: (h) => calls.hover.push(h),
      onToolTap: () => {
        calls.tap.push(1);
        return false;
      },
    },
  });
  return { stage, capture, calls };
}

test('pointer: a pencil stroke produces begin → move → end', () => {
  const { stage, calls } = harness();
  stage.emit('pointerdown', { pointerId: 1, pointerType: 'pen', pressure: 0.4, clientX: 120, clientY: 90, timeStamp: 100 });
  stage.emit('pointermove', { pointerId: 1, pointerType: 'pen', pressure: 0.6, clientX: 140, clientY: 100, timeStamp: 104 });
  stage.emit('pointermove', { pointerId: 1, pointerType: 'pen', pressure: 0.8, clientX: 160, clientY: 110, timeStamp: 108 });
  stage.emit('pointerup', { pointerId: 1, pointerType: 'pen', clientX: 160, clientY: 110, timeStamp: 112 });
  assert.equal(calls.begin.length, 1);
  assert.equal(calls.move.length, 2);
  assert.equal(calls.end.length, 1);
  assert.equal(calls.begin[0].x, 120, 'screen → doc mapping must be applied');
  assert.ok(calls.begin[0].p > 0 && calls.begin[0].p <= 1);
});

test('pointer: pencil keeps drawing while two fingers pan the canvas', () => {
  const { stage, capture, calls } = harness();
  stage.emit('pointerdown', { pointerId: 1, pointerType: 'pen', clientX: 100, clientY: 100, timeStamp: 100 });
  stage.emit('pointerdown', { pointerId: 2, pointerType: 'touch', clientX: 400, clientY: 300, timeStamp: 101 });
  stage.emit('pointerdown', { pointerId: 3, pointerType: 'touch', clientX: 500, clientY: 300, timeStamp: 102 });
  assert.equal(calls.end.length, 0, 'a finger arriving must not cancel the pencil stroke');
  stage.emit('pointermove', { pointerId: 2, pointerType: 'touch', clientX: 430, clientY: 320, timeStamp: 110 });
  assert.ok(calls.gesture.length >= 1, 'two fingers should drive the gesture handler');
  stage.emit('pointermove', { pointerId: 1, pointerType: 'pen', clientX: 150, clientY: 140, timeStamp: 111 });
  assert.equal(calls.move.length, 1, 'the pencil must still feed the stroke during a pinch');
  stage.emit('pointerup', { pointerId: 2, pointerType: 'touch', timeStamp: 120 });
  stage.emit('pointerup', { pointerId: 3, pointerType: 'touch', timeStamp: 121 });
  assert.equal(capture.gesture, null, 'gesture ends when the second finger lifts');
  stage.emit('pointerup', { pointerId: 1, pointerType: 'pen', timeStamp: 122 });
  assert.equal(calls.end.length, 1);
});

test('pointer: pinch scales around the finger centroid', () => {
  const { stage, calls } = harness();
  stage.emit('pointerdown', { pointerId: 2, pointerType: 'touch', clientX: 400, clientY: 300, timeStamp: 10 });
  stage.emit('pointerdown', { pointerId: 3, pointerType: 'touch', clientX: 500, clientY: 300, timeStamp: 11 });
  stage.emit('pointermove', { pointerId: 3, pointerType: 'touch', clientX: 550, clientY: 300, timeStamp: 20 });
  const g = calls.gesture[calls.gesture.length - 1];
  assert.ok(g.scale > 1.05, `spread grew so scale should exceed 1 (${g.scale})`);
  assert.ok(Math.abs(g.cx - 475) < 1, 'centroid should track the fingers');
});

test('pointer: finger drawing is opt-in and cancels on the second finger', () => {
  const { stage, capture, calls } = harness();
  capture.allowFingerDraw = false;
  stage.emit('pointerdown', { pointerId: 5, pointerType: 'touch', clientX: 10, clientY: 10, timeStamp: 1 });
  assert.equal(calls.begin.length, 0, 'fingers must not draw until enabled');
  stage.emit('pointerup', { pointerId: 5, pointerType: 'touch', clientX: 10, clientY: 10, timeStamp: 2 });
  capture.allowFingerDraw = true;
  stage.emit('pointerdown', { pointerId: 6, pointerType: 'touch', clientX: 10, clientY: 10, timeStamp: 2 });
  assert.equal(calls.begin.length, 1);
  stage.emit('pointerdown', { pointerId: 7, pointerType: 'touch', clientX: 90, clientY: 90, timeStamp: 3 });
  assert.equal(calls.end.length, 1, 'a second finger hands the stroke over to the gesture');
});

test('pointer: hover reports the pen position without a stroke', () => {
  const { stage, calls } = harness();
  stage.emit('pointermove', { pointerId: 9, pointerType: 'pen', buttons: 0, clientX: 300, clientY: 220, timeStamp: 5 });
  assert.equal(calls.hover.length, 1);
  assert.equal(calls.hover[0].x, 300);
  stage.emit('pointerleave', { pointerId: 9, pointerType: 'pen' });
  assert.equal(calls.hover[calls.hover.length - 1], null);
});

test('pointer: non-pen input gets derived pressure so dynamics still work', () => {
  const { stage, capture, calls } = harness();
  capture.allowFingerDraw = true;
  stage.emit('pointerdown', { pointerId: 4, pointerType: 'touch', pressure: 0, clientX: 100, clientY: 100, timeStamp: 0 });
  for (let i = 1; i <= 12; i++) {
    stage.emit('pointermove', { pointerId: 4, pointerType: 'touch', pressure: 0, clientX: 100 + i * 30, clientY: 100, timeStamp: i * 8 });
  }
  const last = capture.rawPressure;
  assert.ok(last > 0 && last < 1, `derived pressure should be mid-range, got ${last}`);
  assert.ok(calls.move.length >= 10);
});
