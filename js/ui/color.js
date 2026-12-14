/**
 * color.js — HSV colour picker built for touch (square + hue rail + swatches).
 * @module ui/color
 */

import { el } from './dom.js';
import { hsvToRgb, rgbToHsv, rgbToHex, hexToRgb, PALETTE_DEFAULT } from '../engine/color.js';
import { clamp01 } from '../engine/util.js';

const SQ = 148;
const HUE_W = 24;

export class ColorPicker {
  /**
   * @param {object} opts {mount, color:{r,g,b}, onChange(rgb), onEyedrop()}
   */
  constructor({ mount, color, onChange, onEyedrop }) {
    this.onChange = onChange;
    this.onEyedrop = onEyedrop;
    this.hsv = rgbToHsv(color.r, color.g, color.b);
    this.mount = mount;
    this.build();
    this.setColor(color, false);
  }

  build() {
    const sq = document.createElement('canvas');
    sq.width = sq.height = SQ;
    sq.className = 'cp-square';
    const hue = document.createElement('canvas');
    hue.width = HUE_W;
    hue.height = SQ;
    hue.className = 'cp-hue';
    this.sq = sq;
    this.hue = hue;
    this.sqCtx = sq.getContext('2d', { alpha: false });
    this.hueCtx = hue.getContext('2d', { alpha: false });

    this.chip = el('span', { class: 'cp-chip' });
    this.hexInput = el('input', {
      class: 'cp-hex',
      type: 'text',
      spellcheck: 'false',
      maxlength: 7,
      value: '#000000',
      onChange: (e) => {
        const rgb = hexToRgb(e.target.value);
        this.setColor(rgb, true);
      },
    });
    this.swatches = el('div', { class: 'cp-swatches' });
    this.swatchEls = PALETTE_DEFAULT.map((hex) => {
      const b = el('button', {
        class: 'cp-swatch',
        style: { background: hex },
        title: hex,
        onClick: () => this.setColor(hexToRgb(hex), true),
      });
      this.swatches.appendChild(b);
      return b;
    });

    this.drag(sq, (x, y) => {
      this.hsv.s = clamp01(x / SQ);
      this.hsv.v = clamp01(1 - y / SQ);
      this.emit();
    });
    this.drag(hue, (x, y) => {
      this.hsv.h = (clamp01(y / SQ) * 360) % 360;
      this.drawSquare();
      this.drawMarkers();
      this.emit(false);
    });

    const drop = el('button', {
      class: 'cp-drop',
      title: 'Pick colour from the canvas',
      onClick: () => this.onEyedrop?.(),
      text: 'Pick',
    });
    this.mount.append(
      el('div', { class: 'cp-row' }, [
        el('div', { class: 'cp-pads' }, [sq, hue]),
        el('div', { class: 'cp-meta' }, [this.chip, this.hexInput, drop]),
      ]),
      this.swatches,
    );
    this.drawHue();
    this.drawSquare();
  }

  drag(node, handler) {
    let active = false;
    const move = (e) => {
      if (!active) return;
      const r = node.getBoundingClientRect();
      handler(e.clientX - r.left, e.clientY - r.top);
      e.preventDefault();
    };
    node.addEventListener('pointerdown', (e) => {
      active = true;
      node.setPointerCapture?.(e.pointerId);
      const r = node.getBoundingClientRect();
      handler(e.clientX - r.left, e.clientY - r.top);
      e.preventDefault();
    });
    node.addEventListener('pointermove', move);
    node.addEventListener('pointerup', () => { active = false; });
    node.addEventListener('pointercancel', () => { active = false; });
  }

  drawHue() {
    const ctx = this.hueCtx;
    const g = ctx.createLinearGradient(0, 0, 0, SQ);
    for (let i = 0; i <= 6; i++) {
      const c = hsvToRgb((i / 6) * 360, 1, 1);
      g.addColorStop(i / 6, rgbToHex(c.r, c.g, c.b));
    }
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, HUE_W, SQ);
  }

  drawSquare() {
    const ctx = this.sqCtx;
    const pure = hsvToRgb(this.hsv.h, 1, 1);
    ctx.fillStyle = rgbToHex(pure.r, pure.g, pure.b);
    ctx.fillRect(0, 0, SQ, SQ);
    const white = ctx.createLinearGradient(0, 0, SQ, 0);
    white.addColorStop(0, '#fff');
    white.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = white;
    ctx.fillRect(0, 0, SQ, SQ);
    const black = ctx.createLinearGradient(0, 0, 0, SQ);
    black.addColorStop(0, 'rgba(0,0,0,0)');
    black.addColorStop(1, '#000');
    ctx.fillStyle = black;
    ctx.fillRect(0, 0, SQ, SQ);
  }

  drawMarkers() {
    // the canvases are the gradients themselves, so markers are drawn on top
    const ctx = this.sqCtx;
    this.drawSquare();
    ctx.beginPath();
    ctx.arc(this.hsv.s * SQ, (1 - this.hsv.v) * SQ, 6, 0, Math.PI * 2);
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(this.hsv.s * SQ, (1 - this.hsv.v) * SQ, 7.5, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(0,0,0,.5)';
    ctx.lineWidth = 1;
    ctx.stroke();
    const h = this.hueCtx;
    h.clearRect(0, 0, HUE_W, SQ);
    this.drawHue();
    const y = (this.hsv.h / 360) * SQ;
    h.strokeStyle = '#fff';
    h.lineWidth = 2;
    h.beginPath();
    h.moveTo(1, y);
    h.lineTo(HUE_W - 1, y);
    h.stroke();
  }

  setColor(rgb, notify) {
    if (typeof rgb === 'string') rgb = hexToRgb(rgb);
    this.hsv = rgbToHsv(rgb.r, rgb.g, rgb.b);
    this.drawMarkers();
    const hex = rgbToHex(rgb.r, rgb.g, rgb.b);
    this.chip.style.background = hex;
    this.hexInput.value = hex;
    this.color = rgb;
    if (notify) this.emit();
    else this.emit(false);
  }

  emit(upstream = true) {
    const rgb = hsvToRgb(this.hsv.h, this.hsv.s, this.hsv.v);
    const hex = rgbToHex(rgb.r, rgb.g, rgb.b);
    this.chip.style.background = hex;
    if (document.activeElement !== this.hexInput) this.hexInput.value = hex;
    this.color = rgb;
    if (upstream) this.onChange?.(rgb, hex);
  }

  addSwatch(hex) {
    if (this.swatchEls.length > 40) return;
    const rgb = typeof hex === 'string' ? hexToRgb(hex) : hex;
    const colour = typeof hex === 'string' ? hex : rgbToHex(rgb.r, rgb.g, rgb.b);
    const b = el('button', {
      class: 'cp-swatch',
      style: { background: colour },
      title: colour,
      onClick: () => this.setColor(hexToRgb(colour), true),
    });
    this.swatches.appendChild(b);
    this.swatchEls.push(b);
  }
}
