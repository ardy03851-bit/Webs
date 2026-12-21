import { tryUrl } from './urls.js';

// url(…) with optional quotes; also catches @import url(…).
const URL_RE = /url\(\s*(['"]?)([^'")]+?)\1\s*\)/gi;
// @import "x.css"; @import 'x.css';
const IMPORT_STR_RE = /@import\s+(['"])([^'"]+?)\1/gi;

function shouldSkip(ref) {
  const t = ref.trim();
  if (!t || t.startsWith('#')) return true;
  const lc = t.toLowerCase();
  return lc.startsWith('data:') || lc.startsWith('blob:') || lc.startsWith('about:') ||
    lc.startsWith('javascript:') || lc.startsWith('mailto:');
}

function eachRef(css, cb) {
  for (const m of css.matchAll(URL_RE)) cb(m[0], m[2]);
  for (const m of css.matchAll(IMPORT_STR_RE)) cb(m[0], m[2]);
}

/** Collect absolute http(s) URLs referenced by a stylesheet. */
export function extractCssUrls(css, baseUrl) {
  const out = new Set();
  eachRef(css, (raw, ref) => {
    if (shouldSkip(ref)) return;
    const u = tryUrl(ref, baseUrl);
    if (u) out.add(u.toString());
  });
  return [...out];
}

/**
 * Rewrite url()/@import refs in CSS.
 * resolve(absUrlNoFrag) -> local relative path | null
 * unmapped URLs are absolutised against baseUrl so they still load online.
 */
export function rewriteCss(css, baseUrl, resolve) {
  const replaceRef = (raw, ref) => {
    if (shouldSkip(ref)) return raw;
    const u = tryUrl(ref, baseUrl);
    if (!u) return raw;
    const frag = u.hash || '';
    u.hash = '';
    const local = resolve(u.toString());
    if (local) return raw.replace(ref, local + frag);
    // Not mirrored: keep it loading from the live web.
    return raw.replace(ref, u.toString() + frag);
  };
  let out = css.replace(URL_RE, (raw, _q, ref) => replaceRef(raw, ref));
  out = out.replace(IMPORT_STR_RE, (raw, _q, ref) => replaceRef(raw, ref));
  return out;
}
