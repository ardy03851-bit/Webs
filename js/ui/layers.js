/**
 * layers.js — the layer stack panel (opacity, blend mode, ordering).
 * @module ui/layers
 */

import { el, icon } from './dom.js';
import { clamp01 } from '../engine/util.js';

const BLENDS = [
  ['source-over', 'Normal'],
  ['multiply', 'Multiply'],
  ['darken', 'Darken'],
  ['color-burn', 'Burn'],
  ['overlay', 'Overlay'],
  ['soft-light', 'Soft light'],
  ['screen', 'Screen'],
  ['lighten', 'Lighten'],
];

export class LayersPanel {
  /**
   * @param {object} opts {mount, doc, onChange}
   */
  constructor({ mount, doc, onChange }) {
    this.mount = mount;
    this.doc = doc;
    this.onChange = onChange;
    this.render();
  }

  render() {
    const { doc } = this;
    this.mount.innerHTML = '';
    this.mount.append(
      el('div', { class: 'panel-head' }, [
        el('span', { class: 'panel-title', text: 'Layers' }),
        el('span', { class: 'panel-count', text: `${doc.layers.length}/8` }),
        el('button', {
          class: 'mini-btn',
          title: 'Add layer',
          onClick: () => {
            if (doc.addLayer(`Layer ${doc.layers.length + 1}`)) this.onChange('add');
            this.render();
          },
          html: icon('plus', { size: 16 }),
        }),
      ]),
    );
    const list = el('div', { class: 'layer-list' });
    // topmost first, like every painting app
    for (let i = doc.layers.length - 1; i >= 0; i--) {
      list.appendChild(this.row(doc.layers[i], i));
    }
    this.mount.appendChild(list);
  }

  row(layer, index) {
    const { doc } = this;
    const active = doc.active === index;
    const thumb = document.createElement('canvas');
    thumb.width = 52;
    thumb.height = 40;
    thumb.className = 'layer-thumb';

    const vis = el('button', {
      class: `icon-btn tiny ${layer.visible ? '' : 'is-off'}`,
      title: layer.visible ? 'Hide layer' : 'Show layer',
      onClick: () => {
        layer.visible = !layer.visible;
        this.onChange('prop');
        this.render();
      },
      html: icon(layer.visible ? 'eye' : 'eye-off', { size: 16 }),
    });

    const body = el('div', { class: 'layer-body' }, [
      el('div', { class: 'layer-name', text: layer.name }),
      el('div', { class: 'layer-meta', text: layer.blend === 'source-over' ? 'Normal' : labelFor(layer.blend) }),
    ]);

    const line = el('div', { class: 'layer-line' }, [thumb, body, vis]);
    const row = el('div', { class: `layer-row${active ? ' is-active' : ''}${layer.visible ? '' : ' is-hidden-layer'}` }, [line]);
    row._layerIndex = index;
    row.addEventListener('click', (e) => {
      if (e.target.closest('.icon-btn')) return;
      doc.active = index;
      this.onChange('select');
      this.render();
    });

    if (active) {
      const detail = el('div', { class: 'layer-detail' });
      const opacity = el('input', {
        type: 'range',
        min: 0,
        max: 1,
        step: 0.01,
        value: layer.opacity,
        'aria-label': 'Layer opacity',
        onInput: (e) => {
          layer.opacity = clamp01(Number(e.target.value));
          opOut.textContent = `${Math.round(layer.opacity * 100)}%`;
          this.onChange('prop');
        },
      });
      const opOut = el('output', { text: `${Math.round(layer.opacity * 100)}%` });
      const blend = el(
        'select',
        {
          class: 'select',
          'aria-label': 'Layer blend mode',
          onChange: (e) => {
            layer.blend = e.target.value;
            this.onChange('prop');
            this.render();
          },
        },
        BLENDS.map(([v, label]) => el('option', { value: v, text: label, selected: v === layer.blend })),
      );
      const tools = el('div', { class: 'layer-tools' }, [
        el('button', {
          class: 'mini-btn',
          title: 'Move up',
          onClick: () => {
            if (doc.moveLayer(index, 1)) this.onChange('order');
            this.render();
          },
          html: icon('chevron', { size: 15 }),
        }),
        el('button', {
          class: 'mini-btn flip',
          title: 'Move down',
          onClick: () => {
            if (doc.moveLayer(index, -1)) this.onChange('order');
            this.render();
          },
          html: icon('chevron', { size: 15 }),
        }),
        el('button', {
          class: 'mini-btn',
          title: 'Duplicate layer',
          onClick: () => {
            const l = doc.addLayer(`${layer.name} copy`, index);
            if (l) {
              l.ctx.drawImage(layer.canvas, 0, 0);
              l.opacity = layer.opacity;
              l.blend = layer.blend;
              doc.active = index;
              this.onChange('add');
            }
            this.render();
          },
          html: icon('layers', { size: 15 }),
        }),
        el('button', {
          class: 'mini-btn danger',
          title: 'Clear layer',
          onClick: () => {
            doc.clearLayer(index);
            this.onChange('clear');
            this.render();
          },
          html: icon('trash', { size: 15 }),
        }),
        el('button', {
          class: 'mini-btn danger',
          title: 'Delete layer',
          disabled: doc.layers.length <= 1,
          onClick: () => {
            if (doc.removeLayer(index)) this.onChange('remove');
            this.render();
          },
          html: `<span class="x">×</span>`,
        }),
      ]);
      detail.append(
        el('div', { class: 'layer-slider' }, [el('span', { class: 'micro', text: 'Opacity' }), opacity, opOut]),
        el('div', { class: 'layer-blend' }, [el('span', { class: 'micro', text: 'Blend' }), blend]),
        tools,
      );
      row.appendChild(detail);
    }
    this.drawThumb(thumb, layer);
    return row;
  }

  drawThumb(canvas, layer) {
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = 'rgba(255,255,255,.05)';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    const scale = Math.min(canvas.width / layer.canvas.width, canvas.height / layer.canvas.height);
    const w = layer.canvas.width * scale;
    const h = layer.canvas.height * scale;
    ctx.drawImage(layer.canvas, (canvas.width - w) / 2, (canvas.height - h) / 2, w, h);
  }

  refreshThumbs() {
    const rows = [...this.mount.querySelectorAll('.layer-row')];
    let k = 0;
    for (const row of rows) {
      const thumb = row.querySelector('.layer-thumb');
      if (!thumb) continue;
      const index = this.doc.layers.length - 1 - k;
      if (this.doc.layers[index]) this.drawThumb(thumb, this.doc.layers[index]);
      k++;
    }
  }
}

function labelFor(mode) {
  const hit = BLENDS.find(([v]) => v === mode);
  return hit ? hit[1] : mode;
}
