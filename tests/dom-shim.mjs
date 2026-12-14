/**
 * dom-shim.mjs — a very small DOM for the app smoke test.
 *
 * Enough of HTMLElement/document/window/localStorage/ResizeObserver to boot
 * js/app.js for real (panels, tabs, dock, keyboard, pointer handlers), while
 * canvases are backed by the software rasteriser in fake-canvas.mjs.
 * getElementById only answers for ids that actually exist in index.html, so a
 * typo in a selector fails the test instead of silently returning null.
 */

import { readFileSync } from 'node:fs';
import { htmlIds } from './html-ids.mjs';

class Style {
  setProperty(k, v) {
    this[k] = v;
  }

  getPropertyValue(k) {
    return this[k] ?? '';
  }

  removeProperty(k) {
    delete this[k];
  }
}

class ClassList {
  constructor(node) {
    this.node = node;
    this.set = new Set();
  }

  _sync() {
    this.node._className = [...this.set].join(' ');
  }

  add(...names) {
    names.forEach((n) => n && this.set.add(n));
    this._sync();
  }

  remove(...names) {
    names.forEach((n) => this.set.delete(n));
    this._sync();
  }

  contains(n) {
    return this.set.has(n);
  }

  toggle(n, force) {
    const on = force === undefined ? !this.set.has(n) : !!force;
    if (on) this.set.add(n);
    else this.set.delete(n);
    this._sync();
    return on;
  }
}

export class ShimEl {
  constructor(tag, doc) {
    this.tagName = String(tag).toUpperCase();
    this.ownerDocument = doc;
    this.children = [];
    this.parentNode = null;
    this.style = new Style();
    this.dataset = {};
    this.attributes = {};
    this.listeners = new Map();
    this.classList = new ClassList(this);
    this._text = '';
    this._className = '';
    this.disabled = false;
    this.checked = false;
    this._value = '';
    this.width = 300;
    this.height = 150;
    this.scrollTop = 0;
  }

  get innerHTML() {
    return this._html || '';
  }

  set innerHTML(v) {
    if (v && typeof v === 'object') {
      throw new TypeError('innerHTML received a node; a browser would print "[object ' + (v.tagName || 'Object') + ']"');
    }
    this._html = String(v);
    if (v === '') this.children = [];
  }

  get className() {
    return this._className;
  }

  set className(v) {
    this._className = v;
    this.classList.set = new Set(String(v).split(/\s+/).filter(Boolean));
  }

  set id(v) {
    this._id = v;
  }

  get id() {
    return this._id || '';
  }

  get firstChild() {
    return this.children[0] || null;
  }

  setAttribute(k, v) {
    this.attributes[k] = String(v);
    if (k === 'class') this.className = v;
    else if (k === 'value') this.value = v;
    else if (['type', 'min', 'max', 'step', 'disabled', 'checked', 'href', 'download', 'selected'].includes(k)) this[k] = v;
    else this[k] = v;
  }

  getAttribute(k) {
    return this.attributes[k] ?? null;
  }

  appendChild(node) {
    if (!node) return node;
    node.parentNode = this;
    this.children.push(node);
    // a real document resolves getElementById for elements built in script too
    const doc = this.ownerDocument;
    if (node.id && doc && doc.register) doc.register(node.id, node);
    return node;
  }

  append(...nodes) {
    nodes.forEach((n) => this.appendChild(typeof n === 'string' ? this.ownerDocument.createTextNode(n) : n));
  }

  removeChild(node) {
    const i = this.children.indexOf(node);
    if (i >= 0) this.children.splice(i, 1);
  }

  remove() {
    this.parentNode?.removeChild(this);
  }

  get textContent() {
    if (this.children.length) return this.children.map((c) => c.textContent).join('');
    return this._text;
  }

  set textContent(v) {
    this.children = [];
    this._text = String(v);
  }

  get innerHTML() {
    return this._html || '';
  }

  set innerHTML(v) {
    this._html = String(v);
    this.children = [];
  }

  get value() {
    return this._value;
  }

  set value(v) {
    this._value = String(v);
  }

  get valueAsNumber() {
    return Number(this._value);
  }

  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(fn);
  }

  removeEventListener(type, fn) {
    const l = this.listeners.get(type) || [];
    const i = l.indexOf(fn);
    if (i >= 0) l.splice(i, 1);
  }

  dispatch(type, ev = {}) {
    const list = this.listeners.get(type) || [];
    const event = {
      type,
      target: this,
      currentTarget: this,
      preventDefault() {},
      stopPropagation() {},
      pointerId: 1,
      pointerType: 'pen',
      isPrimary: true,
      buttons: 1,
      clientX: 0,
      clientY: 0,
      timeStamp: 1000,
      pressure: 0.6,
      ...ev,
    };
    for (const fn of list) fn.call(this, event);
    return event;
  }

  get onclick() {
    return this._click;
  }

  set onclick(fn) {
    this._click = fn;
    this.listeners.set('click', [fn]);
  }

  click() {
    this.dispatch('click');
  }

  focus() {
    this.ownerDocument.activeElement = this;
  }

  setPointerCapture() {}

  releasePointerCapture() {}

  hasPointerCapture() {
    return false;
  }

  getBoundingClientRect() {
    const w = this._rectW ?? (this.tagName === 'CANVAS' ? this.width : 1280);
    const h = this._rectH ?? (this.tagName === 'CANVAS' ? this.height : 800);
    return { left: 0, top: 0, right: w, bottom: h, width: w, height: h };
  }

  matches(sel) {
    if (sel.startsWith('.')) return this.classList.contains(sel.slice(1));
    if (sel.startsWith('#')) return this.id === sel.slice(1);
    return this.tagName === sel.toUpperCase();
  }

  closest(sel) {
    let n = this;
    while (n) {
      if (n.matches(sel)) return n;
      n = n.parentNode;
    }
    return null;
  }

  _walk(out) {
    for (const c of this.children) {
      if (!c) continue;
      out.push(c);
      if (c._walk) c._walk(out);
    }
    return out;
  }

  querySelectorAll(sel) {
    return this._walk([]).filter((n) => n.matches && n.matches(sel));
  }

  querySelector(sel) {
    return this.querySelectorAll(sel)[0] || null;
  }

  // canvas surface is provided by the software rasteriser
  getContext() {
    throw new Error('getContext called on a non-canvas element');
  }
}

/** Bridge: a ShimEl that is also a software canvas. */
class ShimInput extends ShimEl {}
class ShimSelect extends ShimEl {}

export function attachCanvas(el, FakeCanvas) {
  const real = new FakeCanvas();
  el.tagName = 'CANVAS';
  Object.defineProperty(el, 'width', {
    get: () => real.width,
    set: (v) => { real.width = v; },
    configurable: true,
  });
  Object.defineProperty(el, 'height', {
    get: () => real.height,
    set: (v) => { real.height = v; },
    configurable: true,
  });
  el._ensure = () => real._ensure();
  el._buffer = () => real._ensure();
  el.getContext = (kind) => real.getContext(kind);
  el.toBlob = (cb) => cb({ size: Math.max(1, real.width * real.height) });
  el._canvas = real;
  return el;
}

export function installDom(FakeCanvas) {
  const defProp = (name, value) => Object.defineProperty(globalThis, name, { value, writable: true, configurable: true });
  const ids = htmlIds();
  const registry = new Map();
  const tabEls = ['engine', 'surface', 'stack'].map((name) => {
    const t = new ShimEl('button', null);
    t.className = 'tab';
    t.dataset.tab = name;
    return t;
  });

  const doc = {
    activeElement: null,
    listeners: new Map(),
    createElement(tag) {
      const el = tag === 'input' ? new ShimInput(tag, doc) : tag === 'select' ? new ShimSelect(tag, doc) : new ShimEl(tag, doc);
      el.ownerDocument = doc;
      if (tag === 'canvas') attachCanvas(el, FakeCanvas);
      return el;
    },
    createTextNode(text) {
      const t = new ShimEl('#text', doc);
      t._text = String(text);
      return t;
    },
    getElementById(id) {
      // script-created elements resolve first (a browser registers them on insert)
      if (registry.has(id)) return registry.get(id);
      if (!ids.has(id)) return null;
      {
        const meta = ids.get(id);
        const el = doc.createElement(meta.tag);
        el.id = id;
        el.className = meta.cls || '';
        if (meta.tag === 'input') {
          for (const [k, v] of Object.entries(meta.attrs || {})) el.setAttribute(k, v);
        }
        registry.set(id, el);
      }
      return registry.get(id);
    },
    querySelector(sel) {
      if (sel === '.tab') return tabEls[0];
      return registry.get(sel.replace('#', '')) || null;
    },
    querySelectorAll(sel) {
      if (sel === '.tab') return tabEls;
      return [];
    },
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    },
    dispatch(type, ev) {
      (this.listeners.get(type) || []).forEach((fn) => fn({ type, target: registry.get(ev?.targetId) || {}, preventDefault() {}, ...ev }));
    },
    register(id, el) {
      registry.set(id, el);
    },
  };
  doc.body = new ShimEl('body', doc);
  doc.documentElement = new ShimEl('html', doc);
  doc.documentElement.classList.add('js');

  const frames = [];
  defProp('document', doc);
  defProp('document', globalThis.document); // no-op guard = new Map();
  defProp('HTMLCanvasElement', ShimEl);
  defProp('HTMLInputElement', ShimInput);
  defProp('HTMLSelectElement', ShimSelect);
  defProp('window', {
    _win: doc,
    addEventListener(type, fn) {
      const map = doc._winListeners || (doc._winListeners = new Map());
      if (!map.has(type)) map.set(type, []);
      map.get(type).push(fn);
    },
    removeEventListener() {},
    devicePixelRatio: 2,
    innerWidth: 1280,
    innerHeight: 800,
    matchMedia: (q) => ({
      matches: /pointer:\s*fine/.test(q) ? false : false,
      media: q,
      addEventListener() {},
      removeEventListener() {},
    }),
  });
  defProp('navigator', { userAgent: 'Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15', maxTouchPoints: 10, deviceMemory: 8 });
  globalThis.requestAnimationFrame = (fn) => {
    frames.push(fn);
    return frames.length;
  };
  globalThis.cancelAnimationFrame = () => {};
  defProp('__frames', frames);
  defProp('ResizeObserver', class {
    observe() {}
    disconnect() {}
  });
  const store = new Map();
  globalThis.__store = store;
  defProp('localStorage', {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    clear: () => store.clear(),
  });
  globalThis.URL.createObjectURL = () => 'blob:fake';
  globalThis.URL.revokeObjectURL = () => {};
  if (!globalThis.performance) defProp('performance', { now: () => Date.now() });
  return { doc, frames, tabEls, store };
}

/** Run n animation frames with a synthetic clock. */
export function pump(n = 3, step = 16) {
  const frames = globalThis.__frames;
  let t = 1000;
  for (let i = 0; i < n; i++) {
    const queue = frames.splice(0, frames.length);
    t += step;
    for (const fn of queue) fn(t);
  }
}
