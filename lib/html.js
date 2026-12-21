import * as cheerio from 'cheerio';
import { tryUrl, parseSrcset, rewriteSrcset, registrableHost } from './urls.js';
import { rewriteCss, extractCssUrls } from './css.js';

// Every attribute that may carry a URL we care about.
const URL_ATTRS = new Set([
  'href', 'src', 'srcset', 'poster', 'data', 'action', 'background',
  'data-src', 'data-srcset', 'data-original', 'data-lazy', 'data-lazy-src',
  'data-bg', 'data-background', 'data-poster', 'data-href', 'data-url',
  'xlink:href',
]);

const SRCSET_ATTRS = new Set(['srcset', 'data-srcset']);

// <link rel=…> values that point at other pages rather than assets.
const LINK_PAGE_RELS = new Set(['canonical', 'next', 'prev', 'amphtml', 'chapter', 'section', 'up', 'first', 'last']);

function isHttpScheme(ref) {
  const t = String(ref || '').trim().toLowerCase();
  return t.startsWith('http://') || t.startsWith('https://') || t.startsWith('//');
}

/** Parse a meta refresh content value → target URL or null. */
function metaRefreshUrl(content) {
  const m = /url\s*=\s*['"]?([^'";]+)/i.exec(String(content || ''));
  return m ? m[1].trim() : null;
}

function metaImageName($el) {
  const prop = ($el.attr('property') || $el.attr('name') || '').toLowerCase();
  return /^(og:image|og:image:url|og:image:secure_url|twitter:image|twitter:image:src|msapplication-tileimage)$/.test(prop);
}

/**
 * Discover URLs in an HTML document.
 *  - sameSite(url) decides which navigations are followed as pages
 *  - external <a> links are skipped entirely (they stay live in the preview)
 * Returns { pages, assets, title } — absolute URL strings, fragments stripped.
 */
export function extractHtml(html, pageUrl, sameSite = () => true) {
  const $ = cheerio.load(html);
  let base = pageUrl;
  const baseHref = $('base[href]').first().attr('href');
  if (baseHref) {
    const b = tryUrl(baseHref, pageUrl);
    if (b) base = b.toString();
  }

  const pages = new Set();
  const assets = new Set();
  const addPage = (ref) => {
    if (!sameSite) return;
    const u = tryUrl(ref, base);
    if (u && sameSite(u)) { u.hash = ''; pages.add(u.toString()); }
  };
  const addAsset = (ref) => {
    const u = tryUrl(ref, base);
    if (u) { u.hash = ''; assets.add(u.toString()); }
  };

  // Navigations.
  $('a[href], area[href]').each((_, el) => addPage($(el).attr('href')));
  $('iframe[src], frame[src]').each((_, el) => {
    const ref = $(el).attr('src');
    const u = tryUrl(ref, base);
    if (!u) return;
    u.hash = '';
    if (sameSite(u)) pages.add(u.toString());
    else assets.add(u.toString()); // external widgets are stored, not followed
  });
  $('meta[http-equiv]').each((_, el) => {
    if (String($(el).attr('http-equiv')).toLowerCase() === 'refresh') {
      addPage(metaRefreshUrl($(el).attr('content')));
    }
  });

  // <link rel=…>
  $('link[href]').each((_, el) => {
    const $el = $(el);
    const rel = String($el.attr('rel') || '').toLowerCase().trim();
    const type = String($el.attr('type') || '').toLowerCase();
    if (LINK_PAGE_RELS.has(rel)) addPage($el.attr('href'));
    else if (rel === 'alternate' && !type) addPage($el.attr('href'));
    else addAsset($el.attr('href'));
  });

  // Media & script assets.
  $('img[src], script[src], source[src], video[src], audio[src], embed[src], ' +
    'input[src], track[src], object[data], video[poster]').each((_, el) => {
    const $el = $(el);
    addAsset($el.attr('src') || $el.attr('data') || $el.attr('poster'));
  });

  // Lazy-loading attributes used by common libraries.
  $('[data-src], [data-original], [data-lazy], [data-lazy-src], [data-bg], ' +
    '[data-background], [data-poster], [data-href], [data-url]').each((_, el) => {
    const $el = $(el);
    for (const a of ['data-src', 'data-original', 'data-lazy', 'data-lazy-src',
      'data-bg', 'data-background', 'data-poster', 'data-href', 'data-url']) {
      const v = $el.attr(a);
      if (v) addAsset(v);
    }
  });

  // srcset candidates.
  $('[srcset], [data-srcset]').each((_, el) => {
    const $el = $(el);
    for (const a of ['srcset', 'data-srcset']) {
      const v = $el.attr(a);
      if (v) for (const u of parseSrcset(v)) addAsset(u);
    }
  });

  // Inline styles + <style> blocks.
  $('[style]').each((_, el) => {
    for (const u of extractCssUrls($(el).attr('style') || '', base)) assets.add(u);
  });
  $('style').each((_, el) => {
    for (const u of extractCssUrls($(el).html() || '', base)) assets.add(u);
  });

  // Meta images (og:image …).
  $('meta[content]').each((_, el) => {
    const $el = $(el);
    if (metaImageName($el)) addAsset($el.attr('content'));
  });

  const title = ($('title').first().text() || '').replace(/\s+/g, ' ').trim().slice(0, 120);

  return { pages: [...pages], assets: [...assets], title };
}

/**
 * Small runtime injected into every mirrored page:
 *  - posts navigation events to the preview shell (path display, reload)
 *  - answers back/forward/reload commands from the shell
 *  - blocks context menu, image dragging and save-image long-press so the
 *    mirrored source stays out of reach — the page itself keeps working.
 */
export function bridgeSnippet() {
  return `<script data-mirror>(function(){
var W=window;
function send(m){try{parent.postMessage(m,'*')}catch(e){}}
function nav(){send({mirror:1,type:'nav',path:location.pathname+location.search+location.hash})}
W.addEventListener('load',nav);
W.addEventListener('DOMContentLoaded',nav);
W.addEventListener('hashchange',nav);
W.addEventListener('popstate',nav);
['pushState','replaceState'].forEach(function(k){var o=history[k];if(!o)return;history[k]=function(){var r=o.apply(this,arguments);nav();return r}});
W.addEventListener('message',function(e){
  if(e.source!==parent||!e.data||e.data.mirrorCmd!==1)return;
  try{
    if(e.data.cmd==='back')history.back();
    else if(e.data.cmd==='forward')history.forward();
    else if(e.data.cmd==='reload')location.reload();
  }catch(err){}
});
W.addEventListener('contextmenu',function(e){e.preventDefault()});
W.addEventListener('dragstart',function(e){e.preventDefault()});
W.addEventListener('keydown',function(e){
  if((e.ctrlKey||e.metaKey)&&(e.key==='s'||e.key==='u')){e.preventDefault()}
});
nav();
})();<\/script><style data-mirror>img,area{-webkit-user-select:none;-webkit-touch-callout:none;user-select:none}</style>`;
}

/**
 * Rewrite a parsed document so every resolvable URL points at its local file.
 * opts: {
 *   pageUrl:  absolute URL of this document (resolution base),
 *   resolve:  absUrl -> local relative path | null,
 *   siteKey:  registrable host of the mirror,
 *   bridge:   inject the preview bridge (default true),
 * }
 * Resolvable URLs become local; other http URLs are absolutised against the
 * original base so they still load from the live web; external links get
 * target=_blank so the preview never navigates away.
 */
export function rewriteHtml(html, { pageUrl, resolve, siteKey, bridge = true }) {
  const $ = cheerio.load(html);

  // Effective base (resolved, then removed — our layout differs from the original).
  let base = pageUrl;
  const $base = $('base[href]').first();
  if ($base.length) {
    const b = tryUrl($base.attr('href'), pageUrl);
    if (b) base = b.toString();
  }
  $('base').remove();

  // A page-level CSP would block the bridge; drop it (we serve no CSP).
  $('meta[http-equiv]').each((_, el) => {
    if (/content-security-policy/i.test(String($(el).attr('http-equiv')))) $(el).remove();
  });

  /** ref -> local path, or the absolutised original when not mirrored. */
  const toLocalOrAbs = (ref) => {
    if (typeof ref !== 'string' || !ref.trim()) return null;
    const t = ref.trim();
    if (t.startsWith('#')) return null;              // pure fragment: untouched
    if (/^[a-z][a-z0-9+.-]*:/i.test(t) && !/^https?:/i.test(t) && !t.startsWith('//')) {
      return null;                                   // mailto:, javascript:, data: …
    }
    const u = tryUrl(t, base);
    if (!u) return null;
    const frag = u.hash || '';
    u.hash = '';
    const local = resolve(u.toString());
    return (local !== null ? local : u.toString()) + frag;
  };

  const external = (absRef) => {
    const u = tryUrl(absRef, base);
    return !!u && siteKey && registrableHost(u.hostname) !== registrableHost(siteKey);
  };

  // Attribute pass.
  for (const el of $(' * ').toArray()) {
    const $el = $(el);
    const attrs = $el.attr();
    for (const attr of Object.keys(attrs)) {
      const name = attr.toLowerCase();
      const v = attrs[attr];
      if (SRCSET_ATTRS.has(name)) {
        if (!v || v.includes('data:')) continue;
        const next = rewriteSrcset(v, (ref) => {
          const u = tryUrl(ref, base);
          if (!u) return null;
          const frag = u.hash || '';
          u.hash = '';
          const local = resolve(u.toString());
          return (local !== null ? local : u.toString()) + frag;
        });
        if (next !== v) $el.attr(attr, next);
        continue;
      }
      if (!URL_ATTRS.has(name)) continue;
      const next = toLocalOrAbs(v);
      if (next !== null && next !== v) $el.attr(attr, next);
    }

    // External navigational links open outside the preview.
    const tag = (el.tagName || el.name || '').toLowerCase();
    if ((tag === 'a' || tag === 'area') && attrs.href && external(attrs.href)) {
      $el.attr('target', '_blank');
      const rel = new Set(String($el.attr('rel') || '').split(/\s+/).filter(Boolean));
      rel.add('noopener');
      rel.add('noreferrer');
      $el.attr('rel', [...rel].join(' '));
    }
  }

  // Inline style attributes.
  $('[style]').each((_, el) => {
    const $el = $(el);
    const v = $el.attr('style');
    const next = rewriteCss(v || '', base, resolve);
    if (next !== v) $el.attr('style', next);
  });

  // <style> blocks.
  $('style').each((_, el) => {
    const $el = $(el);
    const v = $el.html() || '';
    const next = rewriteCss(v, base, resolve);
    if (next !== v) $el.html(next);
  });

  // Meta refresh.
  $('meta[http-equiv]').each((_, el) => {
    const $el = $(el);
    if (String($el.attr('http-equiv')).toLowerCase() !== 'refresh') return;
    const content = $el.attr('content') || '';
    const target = metaRefreshUrl(content);
    if (!target) return;
    const next = toLocalOrAbs(target);
    if (next !== null) $el.attr('content', content.replace(target, next));
  });

  // Force UTF-8 — we always write files back as UTF-8.
  $('meta[charset]').attr('charset', 'utf-8');
  $('meta[http-equiv]').each((_, el) => {
    const $el = $(el);
    if (/content-type/i.test(String($el.attr('http-equiv')))) {
      $el.attr('content', 'text/html; charset=utf-8');
    }
  });
  if (!$('meta[charset]').length && !$('meta[http-equiv*="content-type" i]').length) {
    const $head = $('head');
    if ($head.length) $head.prepend('<meta charset="utf-8">');
    else $('html').prepend('<meta charset="utf-8">');
  }

  // Blind replacement inside inline <script> blocks (absolute → local).
  const scriptReplace = makeAbsoluteReplacer(resolve);
  $('script').each((_, el) => {
    const $el = $(el);
    if ($el.attr('src')) return;
    const src = $el.html();
    if (!src || !/https?:\/\//.test(src)) return;
    const next = scriptReplace(src);
    if (next !== src) $el.html(next);
  });

  if (bridge) {
    const $head = $('head');
    if ($head.length) $head.append(bridgeSnippet());
    else $('html').append(bridgeSnippet());
  }

  return $.html();
}

/**
 * Build a function that replaces known absolute URLs (and http/https,
 * scheme-relative, escaped-slash variants) inside a text blob with local
 * relative paths. Longest-first, with a boundary guard so `…/foo` never
 * eats `…/foobar`.
 */
export function makeAbsoluteReplacer(resolve) {
  const PUNCT = /[.,;:!?)\]}>]/;
  return (text) => {
    if (!text || !/https?:\/\//.test(text)) return text;
    const found = text.match(/(?:https?:)?\/\/[^\s"'`<>()\\]+/g) || [];
    const uniq = [...new Set(found)].sort((a, b) => b.length - a.length);
    let out = text;
    for (const raw of uniq) {
      // Trim sentence punctuation off the end before resolving.
      let lit = raw;
      while (lit.length > 8 && PUNCT.test(lit[lit.length - 1])) lit = lit.slice(0, -1);
      if (lit.length <= 8) continue;
      const hashAt = lit.indexOf('#');
      const frag = hashAt >= 0 ? lit.slice(hashAt) : '';
      const noFrag = hashAt >= 0 ? lit.slice(0, hashAt) : lit;

      const variants = noFrag.startsWith('//')
        ? ['https:' + noFrag, 'http:' + noFrag]
        : [noFrag, noFrag.replace(/^https:/, 'http:'), noFrag.replace(/^http:/, 'https:'),
          noFrag.replace(/^[a-z]+:/i, ''), noFrag.replace(/\//g, '\\/')];

      let local = null;
      let needle = null;
      for (const v of variants) {
        const r = resolve(v);
        if (r) { local = r; needle = v; break; }
      }
      if (local === null) continue;
      out = replaceAtBoundaries(out, needle, local + frag);
    }
    return out;
  };
}

function replaceAtBoundaries(text, needle, replacement) {
  let idx = 0;
  let out = '';
  while (true) {
    const at = text.indexOf(needle, idx);
    if (at === -1) { out += text.slice(idx); break; }
    const after = text.slice(at + needle.length, at + needle.length + 2);
    const before = at > 0 ? text[at - 1] : '';
    // Block when the literal is clearly part of a longer URL.
    const cont = /^[A-Za-z0-9/?#%&=_~+-]/.test(after) ||
      (after[0] === '.' && /[A-Za-z0-9]/.test(after[1] || ''));
    const joined = at > 0 && /[A-Za-z0-9]/.test(before);
    out += text.slice(idx, at);
    if (!cont && !joined) {
      out += replacement;
    } else {
      out += needle;
    }
    idx = at + needle.length;
  }
  return out;
}
