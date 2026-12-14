/**
 * app.js — the studio: document, tools, gestures, panels and the frame loop.
 *
 * Nothing here draws paint; it only moves input samples into the engine and
 * composited results onto the screen. The whole brush model lives in js/engine.
 * @module app
 */

import { ArtDocument } from './engine/document.js';
import { PAPERS, makeCanvas } from './engine/textures.js';
import { Viewport } from './engine/viewport.js';
import { PRESETS, cloneBrush } from './engine/brushes.js';
import { PARAMS, normalizeBrush } from './engine/params.js';
import { rgbToHex, hexToRgb } from './engine/color.js';
import { clamp, clamp01, lerp, now } from './engine/util.js';
import { PointerCapture } from './input/pointer.js';
import { BrushRail } from './ui/rail.js';
import { Tuner } from './ui/tuner.js';
import { ColorPicker } from './ui/color.js';
import { LayersPanel } from './ui/layers.js';
import { el, icon } from './ui/dom.js';

const STORE_KEY = 'pigment.studio.v1';
const $ = (id) => document.getElementById(id);

const SYM_MODES = [
  ['none', 'Off'],
  ['mirror-x', 'Mirror ▮'],
  ['mirror-y', 'Mirror ▬'],
  ['mirror-xy', 'Quad'],
  ['radial', 'Radial'],
];

function pixelBudget() {
  const ua = navigator.userAgent;
  const isIPad = /iPad/.test(ua) || (navigator.maxTouchPoints > 1 && !/Mobi/.test(ua));
  const mem = navigator.deviceMemory || (isIPad ? 4 : 8);
  // iOS/Safari kills the page when the canvas pool grows too large — stay under
  return isIPad ? (mem >= 8 ? 5.0e6 : 3.6e6) : 8.0e6;
}

class Studio {
  constructor() {
    this.stage = $('stage');
    this.display = $('display');
    this.overlay = $('overlay');
    this.dctx = this.display.getContext('2d', { alpha: false });
    this.octx = this.overlay.getContext('2d', { alpha: true });
    this.view = new Viewport();
    this.tool = 'brush';
    this.color = { r: 26, g: 30, b: 38 };
    this.paper = PAPERS[1];
    this.symmetry = { mode: 'none', count: 6, mirror: true };
    this.dirty = true;
    this.baseDirty = true;
    this.overlayDirty = true;
    this.stroke = null;
    this.last = { p: 0, tilt: 0, speed: 0 };
    this.pointer = null;
    this.hover = null;
    this.brushes = {
      brush: cloneBrush('graphite'),
      eraser: cloneBrush('eraser'),
    };
    this.custom = [];
    this.fpsSamples = [];
  }

  get brush() {
    return this.brushes[this.tool === 'eraser' ? 'eraser' : 'brush'];
  }

  // ------------------------------------------------------------------- boot

  boot() {
    this.detect();
    this.restore();
    this.buildDocument();
    this.buildUI();
    this.bindPointer();
    this.bindKeys();
    this.bindResize();
    this.fit(true);
    requestAnimationFrame((t) => this.loop(t));
    setTimeout(() => $('boot').classList.add('is-done'), 120);
    this.hintCopy();
    if (!this.pref('hintDone')) $('hint').classList.remove('is-gone');
    else $('hint').classList.add('is-gone');
  }

  detect() {
    this.dpr = clamp(window.devicePixelRatio || 2, 1, 2.6);
    this.maxTouch = navigator.maxTouchPoints || 0;
    this.hasTouch = this.maxTouch > 0;
    this.isIPad = /iPad/.test(navigator.userAgent) || (this.maxTouch > 1 && !/Mobi/.test(navigator.userAgent));
    this.hasPencil = this.hasTouch;
    this.budget = pixelBudget();
    // a fine pointer with no touch at all means this is a desktop browser: the
    // tablet target sizes are wrong there, and the stylesheet needs to know
    const fine = typeof window.matchMedia === 'function' ? window.matchMedia('(pointer: fine)').matches : !this.hasTouch;
    this.inputMode = this.hasTouch ? 'touch' : fine ? 'mouse' : 'touch';
    this.applyProfile();
  }

  /** Publishes the input + viewport profile as attributes so CSS can react. */
  /* Tell the user what their own input device does — generic tablet copy is
     how a desktop visitor concludes that nothing works. */
  hintCopy() {
    const title = $('hintTitle');
    const body = $('hintBody');
    if (!title || !body) return;
    if (this.inputMode === 'mouse') {
      title.textContent = 'Drag to paint. Scroll to pan, ⌘-scroll to zoom.';
      body.textContent = 'Right-drag pans · [ and ] resize the tip · every slider on the right is live · ⌘Z undoes';
    } else {
      title.textContent = this.capture && this.capture.allowFingerDraw
        ? 'Finger or Pencil draws. Two fingers pan and pinch.'
        : 'Pencil draws. Two fingers pan and pinch.';
      body.textContent = 'Tip tilt flattens the mark · the dock toggles finger drawing · everything in the side panel is live while you paint';
    }
  }

  applyProfile() {
    this.applyDensity();
    const root = document.documentElement;
    if (root && root.dataset) {
      root.dataset.input = this.inputMode;
      if (this.hasTouch) root.classList.add('has-touch');
    }
  }

  /** 'tiny' | 'compact' | 'roomy' — drives every target size in the stylesheet. */
  /** One-line summary of everything that could make input appear dead. */
  /* A splash screen that never clears is indistinguishable from a hung app, so the
     failure path removes the blocker and reports from the edge of the screen. */
  reportError(err) {
    this.bootError = err;
    console.error('[pigment] boot failed', err);
    const boot = $('boot');
    if (boot) boot.style.display = 'none';
    const raw = String((err && err.message) || err || 'unknown error');
    const msg = raw.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    let card = this._errorCard;
    if (!card) {
      card = el('div', { id: 'bootError', class: 'boot-error' });
      document.body.appendChild(card);
      this._errorCard = card;
    }
    card.innerHTML = `<b>Pigment could not start</b><span>${msg}</span>` +
      `<small>window.pigment.debug() prints the state</small>`;
  }

  debug() {
    const lines = [
      `input ${this.inputMode} · density ${this.density || '?'} · dpr ${this.dpr}`,
      `viewport ${Math.round(window.innerWidth)}x${Math.round(window.innerHeight)} · stage ${Math.round((this.stageCss || {}).w || 0)}x${Math.round((this.stageCss || {}).h || 0)}`,
      `canvas ${this.display.width}x${this.display.height} @ ${this.docScale.toFixed(2)}x · doc ${this.doc.width}x${this.doc.height}`,
      `tool ${this.tool} · brush ${this.brush.id} · layers ${this.doc.layers.length} active ${this.doc.active}`,
      `fingerDraw ${this.capture ? this.capture.allowFingerDraw : '-'} · pencilSeen ${!!this.pref('pencilSeen')} · hint ${$('hint').classList.contains('is-gone') ? 'closed' : 'open'}`,
      `boot ${this.bootError ? 'FAILED: ' + this.bootError.message : 'ok'}`,
    ];
    return lines.join('\n');
  }

  applyDensity() {
    const w = window.innerWidth || 1024;
    const h = window.innerHeight || 768;
    const short = Math.min(w, h);
    const size = short < 540 ? 'tiny' : short < 720 ? 'compact' : 'roomy';
    if (size === this.density) return false;
    this.density = size;
    const root = document.documentElement;
    if (root && root.dataset) root.dataset.size = size;
    return true;
  }

  buildDocument() {
    const rect = this.stage.getBoundingClientRect();
    const cssW = Math.max(320, Math.round(rect.width));
    const cssH = Math.max(320, Math.round(rect.height));
    let R = Math.min(this.dpr, 2);
    while (cssW * cssH * R * R > this.budget && R > 0.7) R *= 0.94;
    this.docScale = R;
    this.doc = new ArtDocument({
      width: Math.round(cssW * R),
      height: Math.round(cssH * R),
      paper: this.paper,
      lightAngle: this.pref('lightAngle') ?? -2.35,
    });
    this.doc.lightAngle = this.pref('lightAngle') ?? -2.35;
    this.sizeReadout = `${this.doc.width}×${this.doc.height} px @ ${R.toFixed(2)}×`;
  }

  // --------------------------------------------------------------------- UI

  buildUI() {
    // top bar icons
    $('btnUndo').innerHTML = icon('undo');
    $('btnRedo').innerHTML = icon('redo');
    $('btnZoomIn').innerHTML = icon('plus');
    $('btnZoomOut').innerHTML = icon('minus');
    $('btnFit').innerHTML = icon('fit');
    $('btnMirror').innerHTML = icon('mirror');
    $('btnLayers').innerHTML = icon('layers');
    $('btnSave').innerHTML = icon('download');
    $('btnTuner').innerHTML = icon('sliders');
    $('toolBrush').innerHTML = icon('pencil');
    $('toolEraser').innerHTML = icon('eraser');
    $('toolPick').innerHTML = icon('dropper');
    $('toolFinger').innerHTML = icon('target');
    $('sheetClose').innerHTML = icon('close');
    $('symClose').innerHTML = icon('close');

    $('btnUndo').onclick = () => this.undo();
    $('btnRedo').onclick = () => this.redo();
    $('btnZoomIn').onclick = () => this.zoomBy(1.25);
    $('btnZoomOut').onclick = () => this.zoomBy(1 / 1.25);
    $('btnFit').onclick = () => this.fit();
    $('zoomReadout').onclick = () => this.fit();
    $('btnSave').onclick = () => this.exportPNG();
    $('btnMirror').onclick = () => this.openSym();
    $('btnLayers').onclick = () => this.showTab('stack', true);
    $('btnTuner').onclick = () => $('tunerWrap').classList.toggle('is-open');
    $('tunerGrab').onclick = () => $('tunerWrap').classList.remove('is-open');
    $('toolBrush').onclick = () => this.setTool('brush');
    $('toolEraser').onclick = () => this.setTool('eraser');
    $('toolPick').onclick = () => this.setTool('pick');
    $('toolFinger').onclick = () => this.toggleFingerDraw();
    $('hintClose').onclick = () => this.dismissHint();
    $('colorChip').onclick = () => $('sheet').classList.add('is-open');
    $('sheetClose').onclick = () => $('sheet').classList.remove('is-open');
    $('symClose').onclick = () => $('symSheet').classList.remove('is-open');
    $('symSheet').addEventListener('pointerdown', (e) => {
      if (e.target === $('symSheet')) $('symSheet').classList.remove('is-open');
    });
    $('sheet').addEventListener('pointerdown', (e) => {
      if (e.target === $('sheet')) $('sheet').classList.remove('is-open');
    });

    // brush library
    this.rail = new BrushRail({
      mount: $('rail'),
      activeId: this.brush.id,
      custom: this.custom,
      field: this.doc.field,
      onPick: (brush, source) => this.pickBrush(brush, source),
      onSave: () => this.saveCustomBrush(),
    });
    this.rail.fillThumbs(this.color, this.paper.color);
    this.markBase();

    // parameter tuner
    this.tuner = new Tuner({
      mount: $('paneEngine'),
      getBrush: () => this.brush,
      onReset: () => this.resetBrush(),
      onChange: (key, value) => this.setParam(key, value),
    });
    this.tuner.sourceDefaults = PRESETS[this.brush.id] || normalizeBrush(this.brush);

    // colour
    this.picker = new ColorPicker({
      mount: $('colorPicker'),
      color: this.color,
      onChange: (rgb) => this.setColor(rgb),
      onEyedrop: () => {
        this.setTool('pick');
        $('sheet').classList.remove('is-open');
        this.toast('Tap the canvas to pick a colour');
      },
    });
    $('colorChip').style.background = rgbToHex(this.color.r, this.color.g, this.color.b);

    // paper + light pane
    this.buildSurfacePane();
    this.buildSymPane();

    this.layers = new LayersPanel({
      mount: $('paneStack'),
      doc: this.doc,
      onChange: (what) => {
        this.markBase();
        if (what === 'select') this.syncBrushName();
        if (what !== 'prop') this.layers.refreshThumbs();
        if (what === 'prop') this.debouncePersist();
        else this.persist();
      },
    });

    // dock sliders
    this.dock = {
      size: $('sizeSlider'),
      sizeOut: $('sizeOut'),
      opacity: $('opacitySlider'),
      opacityOut: $('opacityOut'),
      flow: $('flowSlider'),
      flowOut: $('flowOut'),
    };
    const live = (input) => {
      const min = Number(input.min);
      const max = Number(input.max);
      const pct = max > min ? ((Number(input.value) - min) / (max - min)) * 100 : 0;
      input.style.setProperty('--fill', `${clamp(pct, 0, 100)}%`);
    };
    document.addEventListener('input', (e) => {
      if (e.target instanceof HTMLInputElement && e.target.type === 'range') live(e.target);
    });
    this.dock.size.addEventListener('input', () => this.setParam('size', Number(this.dock.size.value), false));
    this.dock.opacity.addEventListener('input', () => this.setParam('opacity', Number(this.dock.opacity.value), false));
    this.dock.flow.addEventListener('input', () => this.setParam('flow', Number(this.dock.flow.value), false));
    this.syncDock();
    [...Object.values(this.dock)].forEach((n) => {
      if (n instanceof HTMLInputElement) live(n);
    });

    // tabs
    this.tabs = [...document.querySelectorAll('.tab')];
    this.tabs.forEach((tab) => {
      tab.onclick = () => this.showTab(tab.dataset.tab, true);
    });
    this.showTab('engine', false);
    this.syncBrushName();
    this.setTool(this.tool, false);
  }

  buildSurfacePane() {
    const mount = $('paneSurface');
    mount.innerHTML = '';
    mount.append(
      el('div', { class: 'panel-head' }, [
        el('span', { class: 'panel-title', text: 'Paper & light' }),
        el('span', { class: 'panel-count', text: this.sizeReadout }),
      ]),
    );
    const row = el('div', { class: 'picker-row' });
    for (const paper of PAPERS) {
      const btn = el('button', {
        class: `paper-btn${paper.id === this.paper.id ? ' is-on' : ''}`,
        dataset: { paper: paper.id },
        text: paper.label,
        style: { background: paper.color, color: paper.id === 'slate' ? '#e9ecf3' : '#171a21' },
        onClick: () => {
          this.paper = paper;
          this.doc.setPaper(paper);
          this.markBase();
          row.querySelectorAll('.paper-btn').forEach((b) => b.classList.toggle('is-on', b.dataset.paper === paper.id));
          this.rail.fillThumbs(this.color, paper.color);
          this.persist();
        },
      });
      row.appendChild(btn);
    }
    mount.appendChild(row);

    const light = el('input', {
      type: 'range',
      min: -6.28,
      max: 0,
      step: 0.02,
      value: this.doc.lightAngle,
      'aria-label': 'Light direction',
      onInput: (e) => {
        this.doc.lightAngle = Number(e.target.value);
        this.painterLightSync();
        this.dirty = true;
      },
    });
    mount.appendChild(el('div', { class: 'row' }, [
      el('div', { class: 'row-top' }, [el('label', { text: 'Light direction (impasto)' }), el('output', { text: `${Math.round((this.doc.lightAngle * 180) / Math.PI)}°` })]),
      light,
    ]));

    mount.appendChild(el('div', { class: 'row' }, [
      el('div', { class: 'row-top' }, [el('label', { text: 'Tip shape preview' })]),
    ]));
    const preview = document.createElement('canvas');
    preview.width = 288;
    preview.height = 108;
    preview.style.cssText = 'width:100%;border-radius:12px;border:1px solid var(--line);background:#f6f2e9;touch-action:none';
    mount.appendChild(preview);
    this.tipPreview = { canvas: preview, ctx: preview.getContext('2d') };
    this.drawTipPreview();

    mount.append(
      el('div', { class: 'row' }, [
        el('div', { class: 'row-top' }, [el('label', { text: 'Canvas' })]),
        el('div', { class: 'seg' }, [
          el('button', { class: 'seg-btn', text: 'Clear layer', onClick: () => { this.doc.clearLayer(); this.dirty = true; this.layers.refreshThumbs(); this.toast('Layer cleared — undo still works'); } }),
          el('button', { class: 'seg-btn', text: 'New sheet', onClick: () => this.newSheet() }),
        ]),
      ]),
    );
  }

  painterLightSync() {
    // the painter reads the light angle from its env at stroke start
    this.doc.painter.setEnv({ lightAngle: this.doc.lightAngle });
  }

  buildSymPane() {
    const mount = $('symModes');
    mount.innerHTML = '';
    this.symChips = SYM_MODES.map(([mode, label]) => el('button', {
      class: `chip${this.symmetry.mode === mode ? ' is-on' : ''}`,
      text: label,
      onClick: () => {
        this.symmetry.mode = mode;
        this.symChips.forEach((c, i) => c.classList.toggle('is-on', SYM_MODES[i][0] === mode));
        $('symCount').style.display = mode === 'radial' ? '' : 'none';
        this.overlayDirty = true;
        this.dirty = true;
        $('btnMirror').classList.toggle('is-on', mode !== 'none');
        this.persist();
      },
    }));
    mount.append(...this.symChips);
    const countWrap = $('symCount');
    countWrap.innerHTML = '';
    const out = el('output', { text: `${this.symmetry.count}×` });
    countWrap.append(
      el('div', { class: 'row-top' }, [el('label', { text: 'Radial copies' }), out]),
      el('input', {
        type: 'range',
        min: 2,
        max: 16,
        step: 1,
        value: this.symmetry.count,
        'aria-label': 'Radial copies',
        onInput: (e) => {
          this.symmetry.count = Number(e.target.value);
          out.textContent = `${this.symmetry.count}×`;
          this.overlayDirty = true;
          this.dirty = true;
        },
      }),
    );
    countWrap.style.display = this.symmetry.mode === 'radial' ? '' : 'none';
    $('btnMirror').classList.toggle('is-on', this.symmetry.mode !== 'none');
  }

  openSym() {
    $('symSheet').classList.add('is-open');
    this.showTab('engine', false);
  }

  showTab(name, force) {
    this.tabs.forEach((t) => t.classList.toggle('is-on', t.dataset.tab === name));
    for (const pane of [$('paneEngine'), $('paneSurface'), $('paneStack')]) {
      const wanted = (`${pane.id}` === `pane${name[0].toUpperCase()}${name.slice(1)}`);
      pane.classList.toggle('is-on', wanted);
    }
    if (force) $('tunerWrap').classList.add('is-open');
    if (name === 'stack') this.layers.refreshThumbs();
  }

  syncDock() {
    const b = this.brush;
    this.dock.size.max = String(Math.round(clamp(PARAMS.size.max * 0.6, 60, 400)));
    this.dock.size.value = String(Math.min(Number(this.dock.size.max), b.size));
    this.dock.sizeOut.textContent = Math.round(b.size);
    this.dock.opacity.value = b.opacity;
    this.dock.opacityOut.textContent = `${Math.round(b.opacity * 100)}%`;
    this.dock.flow.value = b.flow;
    this.dock.flowOut.textContent = `${Math.round(b.flow * 100)}%`;
    [this.dock.size, this.dock.opacity, this.dock.flow].forEach((n) => {
      n.style.setProperty('--fill', `${((n.valueAsNumber - Number(n.min)) / (Number(n.max) - Number(n.min))) * 100}%`);
    });
  }

  syncBrushName() {
    const node = $('brushName');
    const b = this.brush;
    node.textContent = this.tool === 'pick' ? 'Colour picker' : `${b.name}${this.customizeMark(b)} · ${b.mode}`;
    node.classList.add('is-shown');
    clearTimeout(this._nameTimer);
    this._nameTimer = setTimeout(() => node.classList.remove('is-shown'), 1400);
  }

  customizeMark(b) {
    const base = PRESETS[b.id];
    if (!base) return '';
    for (const k of Object.keys(PARAMS)) {
      if (PARAMS[k].type === 'num' && Math.abs(b[k] - base[k]) > 1e-6) return ' ●';
    }
    return '';
  }

  // ------------------------------------------------------------ brush state

  pickBrush(brush, source) {
    this.brushes.brush = source.group === 'custom'
      ? normalizeBrush({ ...source })
      : cloneBrush(source.id);
    this.tool = 'brush';
    this.setTool('brush', false);
    this.tuner.sourceDefaults = PRESETS[brush.id] || this.brushes.brush;
    this.tuner.sync(this.brush);
    this.syncDock();
    this.syncBrushName();
    this.drawTipPreview();
    this.overlayDirty = true;
    this.persist();
    this.dismissHint();
  }

  setParam(key, value, fromTuner = true) {
    const def = PARAMS[key];
    const b = this.brush;
    b[key] = def && def.type === 'num' ? clamp(Number(value), def.min, def.max) : value;
    if (key === 'mode') {
      this.tuner.sync(b);
    } else if (fromTuner) {
      this.syncDock();
    } else {
      this.tuner.sync(b);
    }
    this.overlayDirty = true;
    this.drawTipPreview();
    this.debouncePersist();
  }

  resetBrush() {
    const custom = this.custom.find((c) => c.id === this.brush.id);
    const base = PRESETS[this.brush.id] || custom || PRESETS.graphite;
    this.brushes[this.tool === 'eraser' ? 'eraser' : 'brush'] = normalizeBrush({ ...base });
    this.tuner.sync(this.brush);
    this.syncDock();
    this.toast(`${this.brush.name} reset`);
    this.persist();
  }

  saveCustomBrush() {
    const stamp = new Date().toISOString().slice(5, 10).replace('-', '.');
    const name = `${this.brush.name} ${stamp}`;
    const copy = normalizeBrush({ ...this.brush, id: `custom-${Date.now().toString(36)}`, name, group: 'custom' });
    this.custom.unshift(copy);
    this.rail.setCustom(this.custom);
    this.rail.setActive(copy.id);
    this.rail.fillThumbs(this.color, this.paper.color);
    this.markBase();
    this.persist();
    this.toast(`Saved “${name}” to My brushes`);
  }

  setTool(tool, notify = true) {
    // the eraser keeps its own tuning so swapping tools never loses a setting
    this.tool = tool;
    ['Brush', 'Eraser', 'Pick'].forEach((n) => {
      const node = $(`tool${n}`);
      node.classList.toggle('is-on', n.toLowerCase() === tool);
    });
    this.syncCursor();
    this.tuner.sync(this.brush);
    this.syncDock();
    if (notify) {
      this.syncBrushName();
      this.persist();
    }
    this.overlayDirty = true;
  }

  syncCursor() {
    // the overlay paints a live tip outline while a pen or mouse hovers, so the
    // system cursor is only hidden when something actually replaces it — hiding
    // it unconditionally leaves desktop users staring at nothing
    const tip = this.lastPointerType === 'pen' || this.lastPointerType === 'mouse';
    const want = this.tool === 'pick' ? 'crosshair' : tip ? 'none' : 'crosshair';
    if (this.cursorWant !== want) {
      this.cursorWant = want;
      this.stage.style.cursor = want;
    }
  }

  toggleFingerDraw() {
    this.capture.allowFingerDraw = !this.capture.allowFingerDraw;
    $('toolFinger').classList.toggle('is-on', this.capture.allowFingerDraw);
    this.toast(this.capture.allowFingerDraw ? 'Finger draws · two fingers still pan' : 'Finger pans and pinches only');
    this.persist();
  }

  setColor(rgb, fromCanvas) {
    this.color = rgb;
    $('colorChip').style.background = rgbToHex(rgb.r, rgb.g, rgb.b);
    if (!fromCanvas) this.picker.setColor(rgb, false);
    else this.picker.setColor(rgb, false);
    this.addSwatchOnce(rgbToHex(rgb.r, rgb.g, rgb.b));
    this.debouncePersist();
  }

  addSwatchOnce(hex) {
    if (!this._swatchSeen) this._swatchSeen = new Set();
    if (this._swatchSeen.has(hex)) return;
    this._swatchSeen.add(hex);
    if (this._swatchSeen.size > 4) this.picker.addSwatch(hex);
  }

  // ------------------------------------------------------------- rendering

  resizeCanvases() {
    const rect = this.stage.getBoundingClientRect();
    const dpr = this.dpr;
    const w = Math.max(1, Math.round(rect.width * dpr));
    const h = Math.max(1, Math.round(rect.height * dpr));
    if (this.display.width !== w || this.display.height !== h) {
      this.display.width = w;
      this.display.height = h;
      this.overlay.width = w;
      this.overlay.height = h;
      if (!this.baseCanvas) {
        const { canvas, ctx } = makeCanvas(w, h, { alpha: false });
        this.baseCanvas = canvas;
        this.baseCtx = ctx;
      } else {
        this.baseCanvas.width = w;
        this.baseCanvas.height = h;
      }
      this.markBase();
      this.overlayDirty = true;
    }
    this.stageCss = { w: rect.width, h: rect.height };
  }

  bindResize() {
    const ro = new ResizeObserver(() => {
      this.resizeCanvases();
      this.clampView();
      if (this.applyDensity()) this.markBase();
    });
    ro.observe(this.stage);
    window.addEventListener('orientationchange', () => setTimeout(() => { this.applyDensity(); this.resizeCanvases(); this.clampView(); }, 220));
  }

  fit(center = false) {
    this.resizeCanvases();
    const { w, h } = this.stageCss;
    this.view.fit(this.doc.width, this.doc.height, w, h, 0.94);
    if (center) this.zoomLabel();
    this.markBase();
    this.overlayDirty = true;
  }

  clampView() {
    const { w, h } = this.stageCss || { w: 800, h: 600 };
    const minS = Math.min(w / this.doc.width, h / this.doc.height) * 0.35;
    this.view.s = clamp(this.view.s, minS, 14);
    this.markBase();
    this.zoomLabel();
  }

  zoomBy(f) {
    const { w, h } = this.stageCss;
    this.view.zoomAt(f, w / 2, h / 2);
    this.clampView();
    this.overlayDirty = true;
  }

  zoomLabel() {
    const pct = Math.round(this.view.s * this.docScale * 100);
    $('zoomReadout').textContent = `${pct}%`;
  }

  /**
   * The settled stack (paper + layers) is expensive to re-composite every
   * frame, so it is cached in a base bitmap and only rebuilt when the view,
   * layers or paper change. A live stroke then costs exactly two blits.
   */
  renderBase() {
    const dpr = this.dpr;
    const ctx = this.baseCtx;
    const stroke = this.doc.stroke;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#08090b';
    ctx.fillRect(0, 0, this.baseCanvas.width, this.baseCanvas.height);
    const r = {
      x: this.view.tx * dpr,
      y: this.view.ty * dpr,
      w: this.doc.width * this.view.s * dpr,
      h: this.doc.height * this.view.s * dpr,
    };
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,.6)';
    ctx.shadowBlur = 26 * dpr;
    ctx.shadowOffsetY = 10 * dpr;
    ctx.fillStyle = this.paper.color;
    ctx.fillRect(r.x, r.y, r.w, r.h);
    ctx.restore();
    this.doc.composite(ctx, this.view, dpr, {
      live: false,
      hideActiveLayer: !!(stroke && stroke.needsUnder),
    });
  }

  markBase() {
    this.baseDirty = true;
    this.dirty = true;
  }

  present() {
    const dpr = this.dpr;
    if (this.baseDirty || !this.baseCtx) {
      this.renderBase();
      this.baseDirty = false;
    }
    const d = this.dctx;
    d.setTransform(1, 0, 0, 1, 0, 0);
    d.drawImage(this.baseCanvas, 0, 0);
    const stroke = this.doc.stroke;
    if (stroke) {
      this.view.apply(d, dpr);
      d.save();
      d.imageSmoothingEnabled = false;
      if (stroke.needsUnder) {
        d.globalAlpha = 1;
        d.globalCompositeOperation = 'source-over';
      } else {
        d.globalAlpha = clamp(stroke.brush.opacity, 0.01, 1);
        d.globalCompositeOperation = stroke.brush.blend;
      }
      d.drawImage(this.doc.scratch, 0, 0);
      d.restore();
      d.setTransform(1, 0, 0, 1, 0, 0);
    }
  }

  drawOverlay() {
    const { octx } = this;
    const dpr = this.dpr;
    octx.setTransform(1, 0, 0, 1, 0, 0);
    octx.clearRect(0, 0, this.overlay.width, this.overlay.height);
    octx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // symmetry guides
    if (this.symmetry.mode !== 'none') {
      const cx = this.view.tx + (this.doc.width / 2) * this.view.s;
      const cy = this.view.ty + (this.doc.height / 2) * this.view.s;
      octx.save();
      octx.strokeStyle = 'rgba(255,191,107,.42)';
      octx.lineWidth = 1;
      octx.setLineDash([5, 6]);
      const lines = [];
      if (this.symmetry.mode === 'mirror-x' || this.symmetry.mode === 'mirror-xy') lines.push(['v', cx]);
      if (this.symmetry.mode === 'mirror-y' || this.symmetry.mode === 'mirror-xy') lines.push(['h', cy]);
      if (this.symmetry.mode === 'radial') {
        const n = this.symmetry.count;
        const rad = Math.max(this.doc.width, this.doc.height) * this.view.s;
        for (let i = 0; i < n; i++) lines.push(['a', (i * Math.PI) / n, cx, cy, rad]);
      }
      for (const l of lines) {
        octx.beginPath();
        if (l[0] === 'v') {
          octx.moveTo(l[1], this.view.ty);
          octx.lineTo(l[1], this.view.ty + this.doc.height * this.view.s);
        } else if (l[0] === 'h') {
          octx.moveTo(this.view.tx, l[1]);
          octx.lineTo(this.view.tx + this.doc.width * this.view.s, l[1]);
        } else {
          octx.moveTo(l[2] + Math.cos(l[1]) * l[4], l[3] + Math.sin(l[1]) * l[4]);
          octx.lineTo(l[2] - Math.cos(l[1]) * l[4], l[3] - Math.sin(l[1]) * l[4]);
        }
        octx.stroke();
      }
      octx.restore();
    }

    // live tip outline
    const p = this.pointer || this.hover;
    if (p && this.tool !== 'pick') {
      const b = this.brush;
      const s = this.view.s;
      const sx = this.view.tx + p.x * s;
      const sy = this.view.ty + p.y * s;
      const pressure = p.p ?? 0.6;
      const size = clamp(b.size * lerp(1, Math.max(0.15, b.minSize), b.pSize), 1, 4000);
      const rx = (size * 0.5) * s;
      const ry = rx * Math.max(0.05, b.roundness);
      octx.save();
      octx.translate(sx, sy);
      octx.strokeStyle = this.tool === 'eraser' ? 'rgba(255,120,120,.9)' : 'rgba(255,255,255,.85)';
      octx.lineWidth = 1;
      octx.beginPath();
      octx.ellipse(0, 0, Math.max(2, rx), Math.max(2, ry), 0, 0, Math.PI * 2);
      octx.stroke();
      octx.strokeStyle = 'rgba(0,0,0,.55)';
      octx.beginPath();
      octx.ellipse(0, 0, Math.max(2, rx) + 1, Math.max(2, ry) + 1, 0, 0, Math.PI * 2);
      octx.stroke();
      octx.beginPath();
      octx.moveTo(-6, 0);
      octx.lineTo(6, 0);
      octx.moveTo(0, -6);
      octx.lineTo(0, 6);
      octx.stroke();
      octx.restore();
    }
  }

  drawTipPreview() {
    if (!this.tipPreview) return;
    const { canvas, ctx } = this.tipPreview;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = this.paper.color;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.globalAlpha = 1;
    const b = this.brush;
    const cx = canvas.width / 2;
    const cy = canvas.height / 2;
    const scale = Math.min(1, 92 / Math.max(12, b.size));
    const rx = b.size * 0.5 * scale;
    const ry = rx * Math.max(0.05, b.roundness);
    for (const [tilt, dx] of [[0, -58], [0.6, 0], [1, 58]]) {
      const r = b.tiltRound > 0 ? Math.max(0.05, lerp(1, b.roundness * 0.25, tilt * b.tiltRound)) : b.roundness;
      ctx.save();
      ctx.translate(cx + dx, cy);
      ctx.rotate((b.angle * Math.PI) / 180);
      ctx.beginPath();
      ctx.ellipse(0, 0, rx, rx * r, 0, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(${this.color.r},${this.color.g},${this.color.b},.85)`;
      ctx.fill();
      ctx.strokeStyle = 'rgba(0,0,0,.4)';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.restore();
      ctx.fillStyle = 'rgba(0,0,0,.5)';
      ctx.font = '9px system-ui';
      ctx.textAlign = 'center';
      ctx.fillText(['upright', 'tilted', 'laid down'][[0, 0.6, 1].indexOf(tilt)], cx + dx, cy + 42);
    }
  }

  loop(t) {
    if (this.doc && this.doc.stroke) {
      this.doc.tick(t);
      this.dirty = true;
    }
    if (this.dirty) {
      this.present();
      this.dirty = false;
      this.overlayDirty = true;
    }
    if (this.overlayDirty) {
      this.drawOverlay();
      this.overlayDirty = false;
    }
    this.updateHud();
    requestAnimationFrame((tt) => this.loop(tt));
  }

  updateHud() {
    const { p, tilt, speed } = this.last;
    if (Math.abs(p - (this._hp || 0)) < 0.01 && Math.abs(tilt - (this._ht || 0)) < 0.01) return;
    this._hp = p;
    this._ht = tilt;
    $('barPressure').style.height = `${Math.round(p * 100)}%`;
    $('barTilt').style.height = `${Math.round(tilt * 100)}%`;
    $('barSpeed').style.height = `${Math.round(clamp01(speed / 2200) * 100)}%`;
  }

  // ----------------------------------------------------------------- input

  bindPointer() {
    this.capture = new PointerCapture({
      element: this.stage,
      toDoc: (x, y) => this.view.toDoc(x, y),
      handlers: {
        onToolTap: (e) => {
          if (this.tool !== 'pick') return false;
          const s = this.capture.sample(e);
          const rgb = this.doc.pickColor(s.x, s.y);
          this.setColor({ r: rgb.r, g: rgb.g, b: rgb.b }, true);
          this.toast(`${rgbToHex(rgb.r, rgb.g, rgb.b)} picked`);
          return true;
        },
        onBegin: (s) => this.beginStroke(s),
        onMove: (list) => {
          if (!this.doc.stroke) return;
          for (const s of list) this.doc.sample('move', s);
          const lastSample = list[list.length - 1];
          this.trackSample(lastSample, list);
          this.dirty = true;
          this.overlayDirty = true;
        },
        onEnd: (s) => this.endStroke(s),
        onHover: (s) => {
          this.hover = s ? { x: s.x, y: s.y, type: s.type } : null;
          this.lastPointerType = s ? s.type : null;
          this.overlayDirty = true;
          this.syncCursor();
        },
        onBlocked: (why, e) => this.explainBlocked(why, e),
        onTick: () => {
          if (this.doc.stroke) this.dirty = true;
        },
        onGesture: ({ scale, dx, dy, cx, cy }) => {
          if (scale !== 1) this.view.zoomAt(scale, cx, cy);
          this.view.panBy(dx, dy);
          this.clampView();
          this.overlayDirty = true;
          this.baseDirty = true;
          this.dirty = true;
        },
      },
    });
    // First run on a tablet has to be able to draw with a finger, otherwise the
    // app looks dead until someone finds the toggle. Once a real Pencil shows up,
    // palm rejection becomes the default.
    const stored = this.pref('fingerDraw');
    this.capture.allowFingerDraw = stored === null ? this.hasTouch : !!stored;
    $('toolFinger').classList.toggle('is-on', this.capture.allowFingerDraw);
    this.syncCursor();
  }

  explainBlocked(why, e) {
    const t = now();
    if (this._blockedAt && t - this._blockedAt < 6000) return;
    this._blockedAt = t;
    if (why === 'finger') {
      this.toast('Fingers pan and pinch · tap the draw-with-finger button in the dock to paint with them');
    } else if (why === 'busy') {
      this.toast(e && e.pointerType === 'pen' ? 'The Pencil has priority while another stroke is open' : 'Two fingers navigate the canvas');
    }
  }

  /* A real Pencil arriving flips the tablet into palm rejection, once. */
  learnPencil(type) {
    if (type !== 'pen' || !this.hasTouch || this.pref('pencilSeen') || !this.capture) return;
    if (!this._prefs) this._prefs = {};
    this._prefs.pencilSeen = true;
    if (this.capture.allowFingerDraw) {
      this.capture.allowFingerDraw = false;
      $('toolFinger').classList.remove('is-on');
      this.toast('Apple Pencil detected · fingers now pan and pinch only');
      this.persist();
    }
  }

  trackSample(s, list) {
    this.last.p = s.p ?? 0.5;
    this.last.speed = 0;
    if (list && list.length > 1) {
      const a = list[list.length - 2];
      const b = list[list.length - 1];
      const dt = Math.max(1, b.t - a.t) / 1000;
      this.last.speed = Math.hypot(b.x - a.x, b.y - a.y) / dt;
    }
    this.last.tilt = s.tilt ?? 0;
    this.pointer = { x: s.x, y: s.y };
  }

  beginStroke(s) {
    if (!s) return;
    this.learnPencil(s.type);
    if (this.tool === 'pick') return;
    const b = normalizeBrush(this.brush);
    const layer = this.doc.activeLayer;
    if (layer && (layer.locked || !layer.visible)) {
      this.toast(layer.locked ? 'This layer is locked' : 'The active layer is hidden — turn it on in Stack');
      return;
    }
    const builder = this.doc.beginStroke({ brush: b, color: this.color, symmetry: this.symmetry });
    if (!builder) return;
    this.stage.classList.add('is-drawing');
    builder.begin(s);
    this.trackSample(s, null);
    this.dismissHint();
    if (this.doc.stroke && this.doc.stroke.needsUnder) this.markBase();
    else this.dirty = true;
    this.overlayDirty = true;
    this._strokeStart = now();
  }

  endStroke(s) {
    if (!this.doc.stroke) return;
    const res = this.doc.endStroke(s);
    this.stage.classList.remove('is-drawing');
    this.markBase();
    this.overlayDirty = true;
    if (res) {
      $('hudDabs').textContent = String(res.dabs);
      $('hudPass').textContent = res.passes.length ? res.passes.join('+') : '—';
      $('hudMs').textContent = (performance.now() - this._strokeStart).toFixed(0);
      this.layers.refreshThumbs();
      this.persist();
    }
    this.undoState();
  }

  undo() {
    const box = this.doc.undo();
    if (box) {
      this.markBase();
      this.layers.refreshThumbs();
      this.toast('Undo');
    }
    this.undoState();
  }

  redo() {
    const box = this.doc.redoStroke();
    if (box) {
      this.markBase();
      this.layers.refreshThumbs();
      this.toast('Redo');
    }
    this.undoState();
  }

  undoState() {
    $('btnUndo').disabled = !this.doc.canUndo;
    $('btnRedo').disabled = !this.doc.canRedo;
  }

  // --------------------------------------------------------------- actions

  newSheet() {
    this.doc.layers.forEach((l) => l.clear());
    this.doc.history = [];
    this.doc.redo = [];
    this.doc.canUndo = false;
    this.doc.canRedo = false;
    this.markBase();
    this.layers.render();
    this.undoState();
    this.toast('Fresh sheet — the undo history was cleared');
  }

  exportPNG() {
    const canvas = this.doc.flatten();
    canvas.toBlob((blob) => {
      if (!blob) {
        this.toast('Export failed — the canvas could not be encoded');
        return;
      }
      const url = URL.createObjectURL(blob);
      const a = el('a', {
        href: url,
        download: `pigment-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '')}.png`,
      });
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      this.toast(`Saved PNG · ${this.doc.width}×${this.doc.height}`);
    }, 'image/png');
  }

  dismissHint() {
    const h = $('hint');
    if (!h.classList.contains('is-gone')) {
      h.classList.add('is-gone');
      this.persist();
    }
  }

  toast(msg) {
    const t = $('toast');
    t.textContent = msg;
    t.classList.add('is-shown');
    clearTimeout(this._toastTimer);
    this._toastTimer = setTimeout(() => t.classList.remove('is-shown'), 1900);
  }

  bindKeys() {
    window.addEventListener('keydown', (e) => {
      if (e.target instanceof HTMLInputElement) return;
      const meta = e.metaKey || e.ctrlKey;
      if (meta && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) this.redo();
        else this.undo();
        return;
      }
      const b = this.brush;
      switch (e.key) {
        case '[':
          this.setParam('size', Math.max(PARAMS.size.min, b.size * 0.82));
          this.tuner.sync(b);
          break;
        case ']':
          this.setParam('size', Math.min(PARAMS.size.max, b.size * 1.22));
          this.tuner.sync(b);
          break;
        case 'b':
        case 'B':
          this.setTool('brush');
          break;
        case 'e':
        case 'E':
          this.setTool('eraser');
          break;
        case 'i':
        case 'I':
          this.setTool('pick');
          break;
        case '0':
          this.fit();
          break;
        case '+':
        case '=':
          this.zoomBy(1.2);
          break;
        case '-':
        case '_':
          this.zoomBy(1 / 1.2);
          break;
        case 'Escape':
          $('sheet').classList.remove('is-open');
          $('symSheet').classList.remove('is-open');
          $('tunerWrap').classList.remove('is-open');
          break;
        default:
          break;
      }
    });
  }

  // ------------------------------------------------------------- storage

  pref(key, fallback = null) {
    if (!this._prefs) this._prefs = {};
    return this._prefs[key] !== undefined ? this._prefs[key] : fallback;
  }

  restore() {
    let saved = null;
    try {
      saved = JSON.parse(localStorage.getItem(STORE_KEY) || 'null');
    } catch (err) {
      saved = null;
    }
    if (!saved) return;
    this._prefs = saved;
    if (saved.paper) {
      const p = PAPERS.find((x) => x.id === saved.paper);
      if (p) this.paper = p;
    }
    if (saved.color) this.color = hexToRgb(saved.color);
    if (Array.isArray(saved.custom)) this.custom = saved.custom.map((c) => normalizeBrush(c));
    if (saved.symmetry) this.symmetry = saved.symmetry;
    if (saved.brushId && PRESETS[saved.brushId]) {
      this.brushes.brush = normalizeBrush({ ...cloneBrush(saved.brushId), ...(saved.brush || {}) });
    } else if (saved.brush) {
      this.brushes.brush = normalizeBrush(saved.brush);
    }
    if (saved.eraser) this.brushes.eraser = normalizeBrush(saved.eraser);
    this.tool = saved.tool === 'eraser' || saved.tool === 'pick' ? saved.tool : 'brush';
  }

  persist() {
    if (!this._persistTimer) {
      this._persistTimer = setTimeout(() => {
        this._persistTimer = null;
        try {
          localStorage.setItem(STORE_KEY, JSON.stringify({
            brushId: this.brush.id,
            brush: this.brushes.brush,
            eraser: this.brushes.eraser,
            color: rgbToHex(this.color.r, this.color.g, this.color.b),
            paper: this.paper.id,
            tool: this.tool,
            custom: this.custom.slice(0, 12),
            symmetry: this.symmetry,
            hintDone: $('hint').classList.contains('is-gone'),
            fingerDraw: this.capture ? this.capture.allowFingerDraw : false,
            pencilSeen: !!this.pref('pencilSeen'),
            lightAngle: this.doc ? this.doc.lightAngle : -2.35,
          }));
        } catch (err) {
          /* storage full or blocked — the app still works, it just won't remember */
        }
      }, 240);
    }
  }

  debouncePersist() {
    this.persist();
  }
}

const studio = new Studio();
window.pigment = studio;

try {
  studio.boot();
} catch (err) {
  studio.reportError(err);
}
window.addEventListener('error', (e) => {
  // a late failure (font, storage, a stray API) should still be explained
  if (!studio.bootError && e && e.message) console.error('[pigment]', e.message);
});
