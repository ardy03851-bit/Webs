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

test('pointer: a mouse left-drag paints', () => {
  const { stage, calls } = harness();
  stage.emit('pointerdown', { pointerId: 1, pointerType: 'mouse', buttons: 1, pressure: 0.5, clientX: 80, clientY: 60, timeStamp: 1 });
  stage.emit('pointermove', { pointerId: 1, pointerType: 'mouse', buttons: 1, pressure: 0.5, clientX: 120, clientY: 90, timeStamp: 9 });
  stage.emit('pointerup', { pointerId: 1, pointerType: 'mouse', buttons: 0, clientX: 120, clientY: 90, timeStamp: 14 });
  assert.equal(calls.begin.length, 1, 'mouse must be able to draw');
  assert.equal(calls.move.length, 1);
  assert.equal(calls.end.length, 1);
});

test('pointer: mouse hover is reported so the tip cursor can follow it', () => {
  const { stage, calls } = harness();
  stage.emit('pointermove', { pointerId: 1, pointerType: 'mouse', buttons: 0, clientX: 44, clientY: 55, timeStamp: 3 });
  assert.equal(calls.hover.length, 1, 'a plain mouse move must produce a hover sample');
  assert.equal(calls.hover[0].type, 'mouse');
});

test('pointer: modified clicks never draw, and say why', () => {
  const { stage, capture, calls } = harness();
  const blocks = [];
  capture.h.onBlocked = (why) => blocks.push(why);
  stage.emit('pointerdown', { pointerId: 1, pointerType: 'mouse', buttons: 2, clientX: 10, clientY: 10, timeStamp: 1 });
  stage.emit('pointerup', { pointerId: 1, pointerType: 'mouse', buttons: 0, clientX: 10, clientY: 10, timeStamp: 2 });
  stage.emit('pointerdown', { pointerId: 1, pointerType: 'mouse', buttons: 1, shiftKey: true, clientX: 10, clientY: 10, timeStamp: 3 });
  assert.equal(calls.begin.length, 0, 'a modified click is navigation, not paint');
  assert.deepEqual(blocks, ['modifier'], 'only the modified left-drag needs an explanation');
});

test('pointer: a blocked finger reports why it did not draw', () => {
  const { stage, capture, calls } = harness();
  const blocks = [];
  capture.h.onBlocked = (why) => blocks.push(why);
  capture.allowFingerDraw = false;
  stage.emit('pointerdown', { pointerId: 3, pointerType: 'touch', clientX: 20, clientY: 20, timeStamp: 1 });
  assert.equal(calls.begin.length, 0);
  assert.deepEqual(blocks, ['finger']);
  stage.emit('pointerup', { pointerId: 3, pointerType: 'touch', clientX: 20, clientY: 20, timeStamp: 2 });
});

test('pointer: right-drag pans the canvas instead of painting', () => {
  const { stage, calls } = harness();
  stage.emit('pointerdown', { pointerId: 1, pointerType: 'mouse', buttons: 2, clientX: 300, clientY: 200, timeStamp: 1 });
  stage.emit('pointermove', { pointerId: 1, pointerType: 'mouse', buttons: 2, clientX: 340, clientY: 230, timeStamp: 6 });
  assert.equal(calls.begin.length, 0, 'the right button must never paint');
  assert.equal(calls.gesture.length, 1, 'it should pan');
  assert.equal(calls.gesture[0].dx, 40);
  assert.equal(calls.gesture[0].dy, 30);
  stage.emit('pointerup', { pointerId: 1, pointerType: 'mouse', buttons: 0, clientX: 340, clientY: 230, timeStamp: 9 });
  stage.emit('pointermove', { pointerId: 1, pointerType: 'mouse', buttons: 0, clientX: 400, clientY: 230, timeStamp: 12 });
  assert.equal(calls.gesture.length, 1, 'panning stops when the button is released');
});
