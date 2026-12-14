/**
 * html-ids.mjs — reads index.html and reports the ids/classes it really declares.
 * Used by the DOM shim so app.js can only find elements that exist in the markup.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const html = readFileSync(join(here, '..', 'index.html'), 'utf8');

const TAG = /<([a-zA-Z][a-zA-Z0-9-]*)\s([^>]*?)>/g;
const ATTR = /(id|class|type|min|max|step|value)="([^"]*)"/g;

export function htmlIds() {
  const map = new Map();
  let m;
  while ((m = TAG.exec(html))) {
    const tag = m[1];
    const raw = m[2];
    const attrs = {};
    let a;
    ATTR.lastIndex = 0;
    while ((a = ATTR.exec(raw))) attrs[a[1]] = a[2];
    if (!attrs.id) continue;
    map.set(attrs.id, { tag, cls: attrs.class || '', attrs });
  }
  return map;
}

export function htmlHasClass(name) {
  return new RegExp(`class="[^"]*\\b${name}\\b`).test(html);
}

export function scriptSources() {
  return [...html.matchAll(/<script[^>]*src="([^"]+)"/g)].map((m) => m[1]);
}

export function styleHrefs() {
  return [...html.matchAll(/<link[^>]*rel="stylesheet"[^>]*href="([^"]+)"/g)].map((m) => m[1]);
}
