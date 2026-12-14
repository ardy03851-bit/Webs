/**
 * dom.js — tiny element + icon helpers so the whole UI stays dependency free.
 * @module ui/dom
 */

export function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'html') node.innerHTML = v;
    else if (k === 'text') node.textContent = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(node.style, v);
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'dataset') Object.assign(node.dataset, v);
    else node.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of [].concat(children)) {
    if (c === null || c === undefined || c === false) continue;
    node.appendChild(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(String(c)) : c);
  }
  return node;
}

export function svg(path, opts = {}) {
  const { size = 20, stroke = 1.7, fill = 'none', cls = '' } = opts;
  return `<svg class="icon ${cls}" viewBox="0 0 24 24" width="${size}" height="${size}" fill="${fill}"
    stroke="currentColor" stroke-width="${stroke}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
}

export const ICONS = {
  undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h9a6 6 0 0 1 0 12H7"/>',
  redo: '<path d="m15 14 5-5-5-5"/><path d="M20 9h-9a6 6 0 0 0 0 12h6"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  minus: '<path d="M5 12h14"/>',
  fit: '<path d="M4 9V5h4M20 9V5h-4M4 15v4h4M20 15v4h-4"/>',
  layers: '<path d="m12 3 9 5-9 5-9-5 9-5Z"/><path d="m3 13 9 5 9-5"/>',
  download: '<path d="M12 3v12"/><path d="m7 11 5 5 5-5"/><path d="M4 20h16"/>',
  sliders: '<path d="M4 7h11M18 7h2M4 17h4M11 17h9"/><circle cx="16" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>',
  brush: '<path d="M4 20c1.6 0 3-1.2 3-2.8 0-1.5-1.1-2.6-2.6-2.6C2.9 14.6 2 15.8 2 17c0 1.7 1 3 2 3Z"/><path d="M8.5 15.5 20 4.7a1.8 1.8 0 0 0-2.6-2.5L6 13"/>',
  eraser: '<path d="m14 3 7 7-9 9H6l-3-3 11-13Z"/><path d="M8 8l8 8"/>',
  dropper: '<path d="m13 3 8 8-3 3-8-8-2 6-3-3 2-2-4-4 4-4 4 4-2 2Z"/>',
  mirror: '<path d="M12 3v18"/><path d="M8 7 4 12l4 5V7Z"/><path d="m16 7 4 5-4 5V7Z"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>',
  eye: '<path d="M2 12s3.6-6 10-6 10 6 10 6-3.6 6-10 6S2 12 2 12Z"/><circle cx="12" cy="12" r="2.6"/>',
  'eye-off': '<path d="m3 3 18 18"/><path d="M10.6 6.2A9.9 9.9 0 0 1 12 6c6.4 0 10 6 10 6a17 17 0 0 1-3.3 3.9M6.3 8.1C3.8 9.6 2 12 2 12s3.6 6 10 6a10 10 0 0 0 3.4-.6"/>',
  chevron: '<path d="m6 9 6 6 6-6"/>',
  check: '<path d="m4 12 5 5L20 6"/>',
  close: '<path d="M6 6 18 18M18 6 6 18"/>',
  sparkle: '<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8L12 3Z"/>',
  save: '<path d="M5 4h11l3 3v13H5Z"/><path d="M8 4v6h8V4M9 20v-5h6v5"/>',
  pencil: '<path d="M4 20h4L20 8l-4-4L4 16v4Z"/><path d="m14 6 4 4"/>',
  target: '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="2.5"/>',
  grid: '<path d="M4 4h16v16H4Z"/><path d="M4 10h16M4 15h16M10 4v16M15 4v16"/>',
  rotate: '<path d="M20 12a8 8 0 1 1-2.3-5.6"/><path d="M20 3v5h-5"/>',
};

/**
 * Markup for an inline icon. This must stay a *string*: it is used both as
 * `node.innerHTML = icon(...)` and inside template literals, and assigning an
 * element to innerHTML makes the browser print "[object HTMLSpanElement]".
 */
export function icon(name, opts = {}) {
  return `<span class="ico">${svg(ICONS[name] || ICONS.target, opts)}</span>`;
}

export function iconBtn(name, { title, act, cls = '', onClick, pressed } = {}) {
  return el('button', {
    class: `icon-btn ${cls}${pressed ? ' is-on' : ''}`,
    title,
    'aria-label': title,
    dataset: act ? { act } : undefined,
    onClick,
    html: svg(ICONS[name] || ICONS.target, { size: 20 }),
  });
}

/** Clamp helper for readouts. */
export function fmt(v, step) {
  if (step >= 1) return String(Math.round(v));
  const digits = step >= 0.1 ? 1 : 2;
  return v.toFixed(digits);
}

export function debounce(fn, ms = 220) {
  let t = null;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
}
