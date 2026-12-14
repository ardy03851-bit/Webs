/**
 * tuner.js — the brush parameter panel.
 * Built entirely from the engine's parameter schema, so a new brush parameter
 * appears in the UI automatically and can never drift out of sync.
 * @module ui/tuner
 */

import { el, icon, fmt } from './dom.js';
import { PARAMS, GROUPS, DEFAULTS, visibleFor, normalizeBrush } from '../engine/params.js';

const MODES = [
  ['ribbon', 'Ribbon'],
  ['stamp', 'Stamp'],
  ['bristle', 'Bristles'],
  ['airbrush', 'Airbrush'],
  ['watercolor', 'Water'],
  ['impasto', 'Impasto'],
  ['smudge', 'Smudge'],
  ['eraser', 'Erase'],
];

export class Tuner {
  /**
   * @param {object} opts
   * @param {HTMLElement} opts.mount
   * @param {()=>object} opts.getBrush
   * @param {(key:string,value:number|string|boolean)=>void} opts.onChange
   * @param {()=>void} opts.onReset
   */
  constructor({ mount, getBrush, onChange, onReset }) {
    this.mount = mount;
    this.getBrush = getBrush;
    this.onChange = onChange;
    this.onReset = onReset;
    this.rows = new Map();
    this.build();
  }

  build() {
    this.mount.innerHTML = '';
    const head = el('div', { class: 'tuner-head' }, [
      el('div', { class: 'tuner-title-wrap' }, [
        el('div', { class: 'tuner-title', text: 'Brush engine' }),
        el('div', { class: 'tuner-sub', text: 'every value below is live' }),
      ]),
      el('button', { class: 'ghost-btn', onClick: () => this.onReset?.(), text: 'Reset' }),
    ]);
    this.mount.appendChild(head);

    const modeWrap = el('div', { class: 'mode-chips', role: 'group', 'aria-label': 'Render mode' });
    this.modeChips = MODES.map(([value, label]) => el('button', {
      class: 'chip',
      text: label,
      title: label,
      onClick: () => this.onChange('mode', value),
    }));
    modeWrap.append(...this.modeChips);
    this.mount.appendChild(modeWrap);

    for (const group of GROUPS) {
      const keys = Object.keys(PARAMS).filter((k) => PARAMS[k].group === group.id && k !== 'mode');
      const section = el('details', { class: 'tuner-group', open: group.id === 'tip' || group.id === 'dynamic' });
      section.appendChild(el('summary', {}, [
        el('span', { class: 'g-name', text: group.label }),
        el('span', { class: 'g-caret', html: icon('chevron', { size: 15 }) }),
      ]));
      const body = el('div', { class: 'g-body', dataset: { group: group.id } });
      for (const key of keys) body.appendChild(this.row(key));
      section.appendChild(body);
      this.mount.appendChild(section);
      group._body = body;
      group._section = section;
      group._keys = keys;
    }
    this.groups = GROUPS;
    this.sync();
  }

  row(key) {
    const def = PARAMS[key];
    const wrap = el('div', { class: 'row', dataset: { key, type: def.type } });
    if (def.type === 'num') {
      const out = el('output', { text: '' });
      const label = el('label', {
        text: def.label,
        title: def.hint || def.label,
        onDblclick: () => this.resetOne(key),
      });
      const input = el('input', {
        type: 'range',
        min: def.min,
        max: def.max,
        step: def.step,
        value: def.default,
        'aria-label': def.label,
        onInput: (e) => {
          const v = Number(e.target.value);
          this.onChange(key, v);
          out.textContent = `${fmt(v, def.step)}${def.unit ? ` ${def.unit}` : ''}`;
        },
      });
      wrap.append(el('div', { class: 'row-top' }, [label, out]), input);
      this.rows.set(key, { def, input, out });
    } else if (def.type === 'bool') {
      const input = el('input', {
        type: 'checkbox',
        class: 'switch',
        onChange: (e) => this.onChange(key, e.target.checked),
      });
      wrap.append(
        el('div', { class: 'row-top is-inline' }, [
          el('label', { text: def.label, title: def.hint || '' }),
          input,
        ]),
      );
      this.rows.set(key, { def, input });
    } else {
      const select = el('div', { class: 'seg' });
      const buttons = def.options.map(([value, label]) => el('button', {
        class: 'seg-btn',
        text: label,
        title: label,
        onClick: () => this.onChange(key, value),
      }));
      select.append(...buttons);
      wrap.append(el('div', { class: 'row-top' }, [el('label', { text: def.label })]), select);
      this.rows.set(key, { def, input: select, buttons });
    }
    return wrap;
  }

  resetOne(key) {
    const preset = this.sourceDefaults || DEFAULTS;
    this.onChange(key, preset[key] !== undefined ? preset[key] : DEFAULTS[key]);
  }

  /** Push the current brush values into the controls + hide irrelevant groups. */
  sync(brush = this.getBrush()) {
    const b = normalizeBrush(brush);
    for (const [key, r] of this.rows) {
      const v = b[key];
      if (r.def.type === 'num') {
        r.input.value = v;
        if (r.out) r.out.textContent = `${fmt(v, r.def.step)}${r.def.unit ? ` ${r.def.unit}` : ''}`;
      } else if (r.def.type === 'bool') {
        r.input.checked = !!v;
      } else {
        r.buttons.forEach((btn, i) => btn.classList.toggle('is-on', r.def.options[i][0] === v));
      }
      const visible = visibleFor(key, b.mode);
      r.wrap = r.wrap || this.mount.querySelector(`.row[data-key="${key}"]`);
      if (r.wrap) r.wrap.classList.toggle('is-hidden', !visible);
    }
    for (const g of this.groups) {
      const anyVisible = g._keys.some((k) => visibleFor(k, b.mode));
      g._section.classList.toggle('is-hidden', !anyVisible);
    }
    this.modeChips.forEach((chip, i) => chip.classList.toggle('is-on', MODES[i][0] === b.mode));
  }
}
