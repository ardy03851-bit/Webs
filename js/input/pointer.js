/**
 * pointer.js — stylus and gesture capture for the stage.
 *
 * iPad-specific behaviour this handles:
 *   · Apple Pencil → drawing, fingers → pan / pinch-zoom (at the same time)
 *   · `getCoalescedEvents()` so the 240 Hz pencil data is not thrown away
 *   · `altitudeAngle` / `azimuthAngle` for tilt-aware tip flattening
 *   · pressure fallback for mouse / finger input on desktop
 *   · pointer capture, `touch-action: none`, no page scroll or double-tap zoom
 * @module input/pointer
 */

import { clamp, clamp01, dist } from '../engine/util.js';

export class PointerCapture {
  /**
   * @param {object} opts
   * @param {HTMLElement} opts.element stage element receiving the events
   * @param {(x:number,y:number)=>{x:number,y:number}} opts.toDoc screen → canvas px
   * @param {object} opts.handlers {onBegin,onMove,onEnd,onHover,onGesture,onToolTap,onBlocked}
   */
  constructor({ element, toDoc, handlers }) {
    this.el = element;
    this.toDoc = toDoc;
    this.h = handlers;
    this.pointers = new Map();
    this.strokePointer = null;
    this.gesture = null;
    this.panPointer = null;
    this._panLast = null;
    this.allowFingerDraw = false;
    this.lastPinch = null;
    this.hover = null;
    this.rawPressure = 0.5;
    this.bind();
  }

  bind() {
    const el = this.el;
    el.addEventListener('pointerdown', (e) => this.onDown(e), { passive: false });
    el.addEventListener('pointermove', (e) => this.onMove(e), { passive: false });
    el.addEventListener('pointerup', (e) => this.onUp(e));
    el.addEventListener('pointercancel', (e) => this.onUp(e));
    el.addEventListener('pointerleave', (e) => {
      this.hover = null;
      this.h.onHover?.(null);
    });
    // Safari still offers the legacy pinch gesture for the page itself
    el.addEventListener('gesturestart', (e) => e.preventDefault());
    el.addEventListener('contextmenu', (e) => e.preventDefault());
    el.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
    // Safari can drop an up event when a system gesture steals the pointer;
    // these listeners make sure no phantom finger stays in the map.
    window.addEventListener('pointerup', (e) => this.forget(e));
    window.addEventListener('pointercancel', (e) => this.forget(e));
    window.addEventListener('blur', () => this.abortAll());
  }

  /** True when the input device is the primary drawing tool. */
  isStylus(e) {
    if (e.pointerType === 'pen') return true;
    if (e.pointerType === 'touch') return this.allowFingerDraw;
    if (e.pointerType === 'mouse') return e.buttons === 1 && !e.shiftKey && !e.altKey && !e.ctrlKey;
    return false;
  }

  sample(e) {
    const rect = this.el.getBoundingClientRect();
    const p = this.toDoc(e.clientX - rect.left, e.clientY - rect.top);
    let press = e.pressure;
    if (!Number.isFinite(press) || press <= 0) press = 0.5;
    if (e.pointerType !== 'pen') press = null; // let the caller derive it from speed
    return {
      x: p.x,
      y: p.y,
      p: press,
      tilt: Number.isFinite(e.tiltX) || Number.isFinite(e.tiltY) ? tiltFromPointer(e) : undefined,
      altitude: Number.isFinite(e.altitudeAngle) ? e.altitudeAngle : undefined,
      az: Number.isFinite(e.azimuthAngle) ? e.azimuthAngle : undefined,
      t: e.timeStamp,
      type: e.pointerType,
    };
  }

  forget(e) {
    if (e.pointerId === this.panPointer) {
      this.panPointer = null;
      this._panLast = null;
    }
    if (!this.pointers.has(e.pointerId)) return;
    this.pointers.delete(e.pointerId);
    if (this.gesture && this.touchCount() < 2) this.gesture = null;
  }

  onDown(e) {
    this.el.setPointerCapture?.(e.pointerId);
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, type: e.pointerType });
    if (this.h.onToolTap?.(e)) return;
    // Two fingers on the glass always mean navigate, never draw. A pencil stroke
    // that is already in flight is left alone; a finger stroke is handed over.
    if (e.pointerType === 'mouse' && (e.buttons === 2 || e.buttons === 4)) {
      this.panPointer = e.pointerId;
      this._panLast = { x: e.clientX, y: e.clientY };
      e.preventDefault();
      return;
    }
    if (e.pointerType === 'touch' && this.touchCount() >= 2) {
      this.beginGesture();
      if (this.strokePointer !== null && this.strokePressureless) this.endStroke();
      e.preventDefault();
      return;
    }
    const stylus = this.isStylus(e);
    if (!stylus && this.strokePointer === null && this.touchCount() < 2) {
      const why = e.pointerType === 'touch' && !this.allowFingerDraw ? 'finger'
        : e.pointerType === 'mouse' ? 'modifier' : 'busy';
      this.h.onBlocked?.(why, e);
    }
    if (stylus && this.strokePointer === null) {
      this.strokePointer = e.pointerId;
      this.strokePressureless = e.pointerType !== 'pen';
      this.rawPressure = 0.5;
      this._lastRaw = null;
      const s = this.sample(e);
      this.h.onBegin?.(s, e);
      e.preventDefault();
    }
  }

  onMove(e) {
    if (this.panPointer === e.pointerId) {
      this.h.onGesture?.({
        scale: 1,
        dx: e.clientX - this._panLast.x,
        dy: e.clientY - this._panLast.y,
        cx: 0,
        cy: 0,
      });
      this._panLast = { x: e.clientX, y: e.clientY };
      e.preventDefault();
      return;
    }
    const prev = this.pointers.get(e.pointerId);
    if (prev) {
      prev.x = e.clientX;
      prev.y = e.clientY;
    }
    if (this.pointers.size === 0 || (!this.strokePointer && !this.gesture)) {
      // a mouse hover is as useful as a pen hover: the caller draws the live tip
      if (e.pointerType === 'pen' || e.pointerType === 'mouse') this.h.onHover?.(this.sample(e), e);
      return;
    }
    if (this.gesture && this.touchCount() >= 2) {
      this.updateGesture(e);
      e.preventDefault();
      if (e.pointerId !== this.strokePointer) return;
      // the pencil is still down: fall through so drawing continues while panning
    }
    if (e.pointerId !== this.strokePointer) return;
    const events = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : null;
    const list = events && events.length ? events : [e];
    const samples = [];
    for (const ev of list) samples.push(this.sample(ev));
    // derive pressure for non-pen input so mouse users still get dynamics
    if (this.strokePressureless) {
      let prevPt = this._lastRaw || samples[0];
      for (const s of samples) {
        const dt = Math.max(1, s.t - prevPt.t);
        const v = dist(prevPt.x, prevPt.y, s.x, s.y) / (dt / 1000);
        const target = clamp01(0.9 - v / 1800);
        this.rawPressure = this.rawPressure + (target - this.rawPressure) * 0.25;
        s.p = clamp(this.rawPressure, 0.06, 1);
        prevPt = s;
      }
      this._lastRaw = samples[samples.length - 1];
    }
    this._lastSample = samples[samples.length - 1];
    this.h.onMove?.(samples, e);
    e.preventDefault?.();
  }

  onUp(e) {
    this.pointers.delete(e.pointerId);
    if (e.pointerId === this.panPointer) {
      this.panPointer = null;
      this._panLast = null;
    }
    if (this.gesture && this.touchCount() < 2) {
      this.gesture = null;
      this.lastPinch = null;
    }
    if (e.pointerId === this.strokePointer) {
      this.endStroke(e);
    }
  }

  endStroke(e) {
    if (this.strokePointer === null) return;
    const s = e ? this.sample(e) : this._lastSample;
    this.strokePointer = null;
    this._lastRaw = null;
    this.h.onEnd?.(s, e);
  }

  abortAll() {
    this.pointers.clear();
    this.gesture = null;
    this.panPointer = null;
    this._panLast = null;
    if (this.strokePointer !== null) this.endStroke();
  }

  touchCount() {
    let n = 0;
    for (const p of this.pointers.values()) if (p.type === 'touch') n++;
    return n;
  }

  touchPoints() {
    return [...this.pointers.values()].filter((p) => p.type === 'touch');
  }

  beginGesture() {
    const pts = this.touchPoints();
    if (pts.length < 2) return;
    this.gesture = {
      d: dist(pts[0].x, pts[0].y, pts[1].x, pts[1].y),
      cx: (pts[0].x + pts[1].x) / 2,
      cy: (pts[0].y + pts[1].y) / 2,
    };
  }

  updateGesture(e) {
    const pts = this.touchPoints();
    if (pts.length < 2) return;
    const d = dist(pts[0].x, pts[0].y, pts[1].x, pts[1].y);
    const cx = (pts[0].x + pts[1].x) / 2;
    const cy = (pts[0].y + pts[1].y) / 2;
    const rect = this.el.getBoundingClientRect();
    if (this.gesture) {
      const scale = this.gesture.d > 8 ? d / this.gesture.d : 1;
      this.h.onGesture?.({
        scale,
        dx: cx - this.gesture.cx,
        dy: cy - this.gesture.cy,
        cx: cx - rect.left,
        cy: cy - rect.top,
      });
    }
    this.gesture = { d, cx, cy };
    e.preventDefault?.();
  }

  onWheel(e) {
    e.preventDefault();
    const rect = this.el.getBoundingClientRect();
    if (e.ctrlKey || e.metaKey) {
      this.h.onGesture?.({
        scale: 1 - e.deltaY * 0.0025,
        dx: 0,
        dy: 0,
        cx: e.clientX - rect.left,
        cy: e.clientY - rect.top,
      });
    } else {
      this.h.onGesture?.({ scale: 1, dx: -e.deltaX, dy: -e.deltaY, cx: 0, cy: 0 });
    }
  }

  /** Called every animation frame while a stroke is held. */
  tick() {
    this.h.onTick?.();
  }
}

/** PointerEvent tiltX/tiltY (radians from vertical) → 0..1 laid-down amount. */
function tiltFromPointer(e) {
  const tx = Number.isFinite(e.tiltX) ? e.tiltX : 0;
  const ty = Number.isFinite(e.tiltY) ? e.tiltY : 0;
  const mag = Math.hypot(tx, ty);
  if (mag > 0) return clamp01(mag / (Math.PI / 2));
  if (typeof e.altitudeAngle === 'number' && Number.isFinite(e.altitudeAngle)) {
    return clamp01(1 - e.altitudeAngle / (Math.PI / 2));
  }
  return 0;
}
