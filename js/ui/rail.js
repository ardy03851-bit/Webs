/**
 * rail.js — the brush library. Every tile is a live engine render.
 * @module ui/rail
 */

import { el, icon } from './dom.js';
import { renderThumb } from '../engine/thumbs.js';
import { PRESET_GROUPS, PRESETS } from '../engine/brushes.js';
import { normalizeBrush } from '../engine/params.js';

export class BrushRail {
  /**
   * @param {object} opts {mount, activeId, custom: [], onPick(brush, meta), onManage()}
   */
  constructor({ mount, activeId, custom = [], onPick, onSave, field }) {
    this.mount = mount;
    this.onPick = onPick;
    this.onSave = onSave;
    this.custom = custom;
    this.activeId = activeId;
    this.field = field;
    this.tiles = new Map();
    this.render();
  }

  groups() {
    const out = PRESET_GROUPS.map((g) => ({ id: g.id, label: g.label, brushes: g.brushes }));
    if (this.custom.length) {
      out.unshift({ id: 'custom', label: 'My brushes', brushes: this.custom });
    }
    return out;
  }

  render() {
    this.mount.innerHTML = '';
    for (const group of this.groups()) {
      const head = el('div', { class: 'rail-label', text: group.label });
      this.mount.appendChild(head);
      const list = el('div', { class: 'rail-list' });
      for (const brush of group.brushes) {
        list.appendChild(this.tile(brush, group.id));
      }
      this.mount.appendChild(list);
    }
    this.mount.appendChild(el('div', { class: 'rail-foot' }, [
      el('button', {
        class: 'rail-save', onClick: () => this.onSave(),
        html: `${icon('save', { size: 16 })}<span>Save brush</span>`,
        title: 'Save the tuned brush to My brushes',
      }),
    ]));
  }

  tile(brush, groupId) {
    const w = 104;
    const h = 62;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    canvas.className = 'tile-canvas';
    const btn = el('button', {
      class: `tile${brush.id === this.activeId ? ' is-active' : ''}`,
      dataset: { brush: brush.id, group: groupId },
      title: `${brush.name} · ${brush.mode}`,
      onClick: () => this.pick(brush.id, brush),
    }, [
      canvas,
      el('span', { class: 'tile-name', text: brush.name }),
    ]);
    this.tiles.set(brush.id, { btn, canvas, brush });
    return btn;
  }

  /** Thumbnails are expensive; fill them in lazily, a few per frame. */
  fillThumbs(color = { r: 26, g: 30, b: 38 }, bg = '#f6f2e9') {
    const queue = [...this.tiles.values()];
    const step = () => {
      const slice = queue.splice(0, 3);
      for (const t of slice) {
        const thumb = renderThumb(t.brush, {
          w: t.canvas.width,
          h: t.canvas.height,
          color,
          bg,
          field: this.field,
          scale: 0.16,
        });
        const ctx = t.canvas.getContext('2d');
        ctx.clearRect(0, 0, t.canvas.width, t.canvas.height);
        ctx.drawImage(thumb, 0, 0);
      }
      if (queue.length) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  pick(id) {
    const entry = this.tiles.get(id);
    if (!entry) return;
    this.setActive(id);
    this.onPick(normalizeBrush(entry.brush), entry.brush);
  }

  setActive(id) {
    this.activeId = id;
    for (const [key, t] of this.tiles) t.btn.classList.toggle('is-active', key === id);
  }

  setCustom(list) {
    this.custom = list;
    this.render();
  }

}

export { PRESETS };
