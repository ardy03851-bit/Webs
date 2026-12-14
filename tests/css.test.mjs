/**
 * css.test.mjs — the checks a DOM shim cannot make.
 *
 * There is no layout engine in these tests, so instead of measuring pixels this
 * suite guards the *contract* between the markup, the script and the stylesheet:
 * every element the app creates must be styled, every density profile must win the
 * cascade, and the sheet/drawer states the app toggles must actually exist in CSS.
 * No dependencies — plain text analysis, so `npm test` works on a clean checkout.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../css/studio.css', import.meta.url), 'utf8');
const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const js = ['app.js', 'ui/dom.js', 'ui/rail.js', 'ui/tuner.js', 'ui/color.js', 'ui/layers.js', 'input/pointer.js']
  .map((f) => readFileSync(new URL(`../js/${f}`, import.meta.url), 'utf8'))
  .join('\n');

/** Strip comments so a stray word in prose cannot satisfy a lookup. */
const code = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
const CSS = code(css);

function classesIn(text) {
  const out = new Set();
  for (const m of text.matchAll(/class\s*=\s*"([^"]*)"/g)) m[1].trim().split(/\s+/).forEach((c) => c && out.add(c));
  for (const m of text.matchAll(/classList\.(?:add|toggle|remove|contains)\(\s*[`'"]([\w-]+)/g)) out.add(m[1]);
  for (const m of text.matchAll(/class:\s*[`']([\w -]+)/g)) m[1].trim().split(/\s+/).forEach((c) => c && out.add(c));
  for (const m of text.matchAll(/[`']([\w-]+(?: is-on| is-open| is-gone| is-shown| is-done))[`']/g)) out.add(m[1].trim().split(' ')[0]);
  return out;
}

test('the stylesheet parses: braces balance and no stray characters', () => {
  let depth = 0;
  let line = 1;
  const broken = [];
  for (let i = 0; i < CSS.length; i++) {
    const ch = CSS[i];
    if (ch === '\n') line++;
    else if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth < 0) broken.push(`extra } on line ${line}`);
    }
  }
  assert.equal(depth, 0, `unbalanced braces (${broken.join(', ') || 'unclosed block at EOF'})`);
  assert.ok(!/[^\x09\x0a\x0d\x20-\x7e]/.test(css.replace(/[\u2013\u2014\u2018\u2019\u201c\u201d\u00b7\u00d7\u25ae\u25ac\u00b0\u2212\u2610\u2715]/g, '')), 'non-latin characters in CSS are almost always a typo');
});

test('every element the app builds is styled by the stylesheet', () => {
  const used = new Set([...classesIn(html), ...classesIn(js)]);
  const styled = new Set([...CSS.matchAll(/\.([a-zA-Z][\w-]*)/g)].map((m) => m[1]));
  // state classes that only ever ride along with a styled base class
  const structural = new Set(['js', 'is-on', 'is-open', 'is-gone', 'is-done', 'is-shown', 'is-active', 'is-hidden', 'is-drawing', 'has-touch']);
  // hooks with no look of their own: they only select an element that .icon-btn styles
  const hooks = new Set(['tool', 'tuner-toggle']);
  const unstyled = [...used].filter((c) => !styled.has(c) && !structural.has(c) && !hooks.has(c) && /^[\w-]+$/.test(c));
  assert.deepEqual(unstyled, [], `classes rendered with no CSS rule: ${unstyled.join(', ')}`);
});

test('density profiles beat the no-JS :root fallback', () => {
  const profiles = ["html[data-input='mouse']", "html[data-size='compact']", "html[data-size='tiny']"];
  for (const sel of profiles) {
    const at = CSS.indexOf(sel);
    assert.ok(at > 0, `${sel} must exist`);
    assert.ok(!/^\s*\[data-/.test(css.slice(Math.max(0, at - 40), at).split('\n').pop() || ''), 'profile selectors must carry the html prefix for specificity');
  }
  // the fallback media block must never come after the profiles for the same var
  const fallback = CSS.indexOf('--rail-w: 104px');
  const mouse = CSS.indexOf("html[data-input='mouse']");
  assert.ok(mouse < fallback, 'profiles are declared before the fallback so equal specificity is still correct');
});

test('the states app.js toggles all have visual consequences', () => {
  const pairs = [
    ['.boot.is-done', 'boot splash disappears'],
    ['.hint.is-gone', 'hint card disappears'],
    ['.sheet.is-open', 'colour sheet opens'],
    ['.sym-sheet.is-open', 'symmetry sheet opens'],
    ['.toast.is-shown', 'toast appears'],
    ['.tab-pane.is-on', 'only the active tuner pane shows'],
    ['.tuner-wrap.is-open', 'compact tuner sheet opens'],
    ['.tile.is-active', 'selected brush is marked'],
    ['.is-drawing', 'stage knows a stroke is live'],
  ];
  for (const [sel] of pairs) {
    assert.ok(CSS.includes(sel), `missing rule for ${sel}`);
  }
  // panes must be hidden by default, otherwise all three stack on top of each other
  const paneBase = CSS.match(/\.tab-pane\s*\{[^}]*\}/);
  assert.ok(paneBase && /display:\s*none/.test(paneBase[0]), '.tab-pane must default to display:none');
  const paneOn = CSS.match(/\.tab-pane\.is-on\s*\{[^}]*\}/);
  assert.ok(paneOn && /display:\s*(block|flex|grid)/.test(paneOn[0]), '.tab-pane.is-on must display');
});

test('touch scrolling stays possible inside panels but never on the stage', () => {
  const stage = CSS.match(/#stage\s*\{[^}]*\}/) || CSS.match(/\.stage\s*\{[^}]*\}/);
  assert.ok(stage && /touch-action:\s*none/.test(stage[0]), 'the stage must swallow touch gestures so drawing works');
  const rail = CSS.match(/\.rail\s*\{[^}]*\}/);
  assert.ok(rail && /touch-action:\s*pan-y/.test(rail[0]), 'the rail must still scroll vertically');
  const pane = CSS.match(/\.tab-pane\s*\{[^}]*\}/);
  assert.ok(pane && /touch-action:\s*pan-y/.test(pane[0]), 'the tuner must still scroll');
});

test('ids referenced from app.js exist in the markup (no silent null lookups)', () => {
  const ids = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
  // the app is allowed to look up an id it creates itself (the boot error card)
  const madeByApp = new Set([...js.matchAll(/\{\s*id:\s*'([\w-]+)'/g)].map((m) => m[1]));
  const looked = new Set([...js.matchAll(/\$\('([\w-]+)'\)/g)].map((m) => m[1]));
  const missing = [...looked].filter((id) => !ids.has(id) && !madeByApp.has(id));
  assert.deepEqual(missing, [], `app.js looks up ids that index.html does not define: ${missing.join(', ')}`);
  assert.ok(ids.size >= 30, 'sanity: the shell should have plenty of anchors');
});

test('hit-testing: overlays that are only decoration cannot eat taps', () => {
  const overlay = CSS.match(/#overlay\s*\{[^}]*\}/);
  assert.ok(overlay && /pointer-events:\s*none/.test(overlay[0]), 'the overlay canvas must not intercept pointers');
  const hud = CSS.match(/\.hud\s*\{[^}]*\}/);
  assert.ok(hud && /pointer-events:\s*none/.test(hud[0]), 'the HUD is a readout, not a target');
  const boot = CSS.match(/\.boot\.is-done\s*\{[^}]*\}/);
  assert.ok(boot && /pointer-events:\s*none/.test(boot[0]), 'a finished splash must stop blocking clicks');
  const hint = CSS.match(/\.hint\s*\{[\s\S]*?\n\}/);
  assert.ok(hint && /pointer-events:\s*none/.test(hint[0]), 'the hint card must not cover the canvas');
});

test('icon sizing: the wrapper must not override a requested size', () => {
  const ico = CSS.match(/\.ico\s*\{[^}]*\}/);
  assert.ok(ico, '.ico should be styled');
  const svgRule = CSS.match(/\.ico svg\s*\{[^}]*\}/);
  assert.ok(svgRule, '.ico svg should be styled');
  assert.ok(!/width:\s*100%/.test(svgRule[0]), 'forcing 100% would flatten every 15/16px icon to the wrapper size');
  assert.ok(/\.ico svg:not\(\[width\]\)/.test(CSS), 'an svg with no size attribute still needs a fallback box');
});
