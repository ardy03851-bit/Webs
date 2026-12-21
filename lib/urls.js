import { createHash } from 'node:crypto';
import path from 'node:path';

const SCHEME_RE = /^[a-z][a-z0-9+.-]*:/i;

// Schemes we never try to fetch or rewrite.
const SKIP_SCHEMES = [
  'data:', 'blob:', 'about:', 'javascript:', 'mailto:', 'tel:', 'sms:', 'ftp:',
  'file:', 'ws:', 'wss:', 'intent:', 'market:', 'callto:', 'skype:', 'magnet:',
  'bitcoin:', 'chrome-extension:', 'android-app:', 'itms-apps:', 'facetime:',
  'sip:', 'xmpp:', 'irc:', 'ircs:', 'nfc:', 'geo:', 'spotify:', 'whatsapp:',
  'tg:', 'steam:', 'zoommtg:', 'slack:', 'ms-word:', 'ms-excel:', 'view-source:',
];

/**
 * Resolve `ref` against `base` into an absolute http(s) URL, or null for
 * anything we should leave untouched (fragments, mailto, data:, invalid…).
 */
export function tryUrl(ref, base) {
  if (typeof ref !== 'string') return null;
  const t = ref.trim();
  if (!t || t.startsWith('#')) return null;
  const lc = t.toLowerCase();
  if (SKIP_SCHEMES.some((s) => lc.startsWith(s))) return null;
  if (!base && !SCHEME_RE.test(t) && !t.startsWith('//')) return null;
  try {
    const u = base ? new URL(t, base) : new URL(t);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return u;
  } catch {
    return null;
  }
}

/**
 * Normalise user input into a crawlable absolute URL.
 * Accepts "example.com", "localhost:3000/x", "https://example.com/path".
 */
export function normalizeStart(input) {
  let s = String(input ?? '').trim();
  if (!s) throw new Error('Please enter a website URL.');
  if (s.length > 2048) throw new Error('That URL is too long.');
  if (s.startsWith('/')) throw new Error('Please enter a full website URL, e.g. https://example.com');
  // host:port/path typed without a scheme
  if (!SCHEME_RE.test(s)) {
    s = /^[a-z0-9.-]+:\d+(\/|$)/i.test(s) ? 'http://' + s : 'https://' + s;
  }
  let u;
  try {
    u = new URL(s);
  } catch {
    throw new Error("That doesn't look like a valid website URL.");
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    throw new Error('Only http:// and https:// URLs are supported.');
  }
  u.hash = '';
  u.username = '';
  u.password = '';
  return u.toString();
}

/** Strip "www." so www.example.com and example.com count as one site. */
export function registrableHost(host) {
  const h = String(host || '').toLowerCase();
  return h.startsWith('www.') ? h.slice(4) : h;
}

/** Coarse "same site" check: exact host, www-variant, or a subdomain of it. */
export function sameSiteAs(entryKey, u) {
  const host = String(u.hostname || u.host || '').toLowerCase();
  const a = registrableHost(host);
  const b = registrableHost(entryKey);
  if (a === b) return true;
  return a.endsWith('.' + b) || b.endsWith('.' + a);
}

/** Map key: absolute URL without its fragment. */
export function keyOf(u) {
  const url = typeof u === 'string' ? new URL(u) : new URL(u.toString());
  url.hash = '';
  return url.toString();
}

// ---------------------------------------------------------------------------
// Filesystem layout
// ---------------------------------------------------------------------------

const FILENAME_BAD = /[*?"<>|]/g;
const FILENAME_CTRL = /[\u0000-\u001f]/g;
const LONG_SEGMENT = 180;

function shortHash(s) {
  return createHash('sha1').update(s).digest('hex').slice(0, 8);
}

/** Make one URL path segment safe on every filesystem (idempotent). */
export function sanitizeSegment(seg) {
  let s = seg.replace(FILENAME_BAD, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase())
    .replace(FILENAME_CTRL, '');
  if (s.length > LONG_SEGMENT) {
    s = s.slice(0, LONG_SEGMENT) + '~' + shortHash(seg);
  }
  return s;
}

/** Directory name used under _ext/ for a (host, port) pair. */
export function hostDirName(hostWithPort) {
  // ":" would break Windows filesystems; "~" is URL-safe and never ambiguous.
  return sanitizeSegment(String(hostWithPort).replace(/:/g, '~'));
}

/**
 * Where a URL's bytes live inside the mirror tree.
 *  - main-site files keep their path at the root (…/ → …/index.html)
 *  - extensionless paths gain .html so files and directories never clash
 *  - query strings become a stable "~<encoded>" suffix
 *  - other hosts live under _ext/<host>[~port]/
 */
export function urlToPath(input, mainHost) {
  const u = typeof input === 'string' ? new URL(input) : input;
  const isMain = u.host === mainHost;
  let rel = u.pathname.replace(/^\/+/, '');
  const dirLike = u.pathname.endsWith('/') || rel === '';
  if (dirLike) {
    rel += 'index.html';
  } else {
    const last = rel.slice(rel.lastIndexOf('/') + 1);
    const dot = last.lastIndexOf('.');
    if (dot <= 0) rel += '.html'; // no extension (or leading-dot file)
  }
  // Encode query into the file name so variants never collide.
  if (u.search.length > 1) rel += '~' + encodeURIComponent(u.search.slice(1));
  // Sanitise each segment (paths are already percent-encoded by the URL parser).
  rel = rel.split('/').map(sanitizeSegment).join('/');
  if (!isMain) {
    rel = '_ext/' + hostDirName(u.host) + '/' + rel;
  }
  return rel;
}

/** Relative href from one mirror file to another (posix, URL-ready). */
export function relBetween(fromFile, toFile) {
  const from = path.posix.dirname(fromFile);
  let rel = path.posix.relative(from === '' ? '.' : from, toFile);
  if (!rel) rel = path.posix.basename(toFile);
  return rel;
}

/** Claim a path for a URL, suffixing deterministically on collision. */
export function claimPath(owners, absUrl, basePath) {
  let p = basePath;
  for (let i = 0; i < 6; i++) {
    const owner = owners.get(p);
    if (owner === undefined || owner === absUrl) break;
    p = basePath + '~h' + shortHash(absUrl) + (i ? '_' + i : '');
  }
  owners.set(p, absUrl);
  return p;
}

const ASSET_EXTS = new Set([
  'css', 'js', 'mjs', 'cjs', 'json', 'map', 'webmanifest', 'manifest',
  'png', 'jpg', 'jpeg', 'gif', 'svg', 'webp', 'avif', 'ico', 'bmp', 'cur',
  'woff', 'woff2', 'ttf', 'otf', 'eot', 'ttc',
  'mp4', 'webm', 'ogv', 'mov', 'm4v',
  'mp3', 'wav', 'ogg', 'oga', 'm4a', 'flac', 'aac', 'opus',
  'pdf', 'zip', 'gz', 'tgz', 'tar', 'rar', '7z', 'br',
  'wasm', 'txt', 'csv', 'xml', 'rss', 'atom', 'vtt', 'srt',
  'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'odt', 'ods', 'odp', 'rtf',
  'epub', 'mobi', 'apk', 'dmg', 'pkg', 'msi', 'exe', 'deb', 'rpm',
]);

/** True when a URL clearly points at a downloadable file rather than a page. */
export function looksLikeAssetPath(u) {
  let url;
  try {
    url = typeof u === 'string' ? new URL(u) : u;
  } catch {
    return false;
  }
  const seg = url.pathname.split('/').pop() || '';
  const dot = seg.lastIndexOf('.');
  if (dot <= 0) return false;
  return ASSET_EXTS.has(seg.slice(dot + 1).toLowerCase());
}

// ---------------------------------------------------------------------------
// srcset
// ---------------------------------------------------------------------------

/** Parse a srcset value into its URL candidates (descriptors dropped). */
export function parseSrcset(value) {
  const out = [];
  if (typeof value !== 'string' || !value.trim()) return out;
  if (value.includes('data:')) {
    // Data URIs contain commas — fall back to descriptor-pair matching.
    for (const m of value.matchAll(/(?:https?:\/\/[^\s,]+|(?:\/|\.\.?\/)[^\s,]+)\s+[\d.]+[xw]/g)) {
      out.push(m[0].split(/\s+/)[0]);
    }
    return out;
  }
  for (const part of value.split(',')) {
    const t = part.trim();
    if (!t) continue;
    const m = t.match(/^(\S+)/);
    if (m) out.push(m[1]);
  }
  return out;
}

/** Rewrite every URL inside a srcset via resolveOne(ref) -> newRef | null. */
export function rewriteSrcset(value, resolveOne) {
  if (typeof value !== 'string' || !value.trim()) return value;
  if (value.includes('data:')) {
    return value.replace(
      /((?:https?:\/\/[^\s,]+|(?:\/|\.\.?\/)[^\s,]+)(?=\s+[\d.]+[xw]))/g,
      (raw) => resolveOne(raw) || raw,
    );
  }
  return value
    .split(',')
    .map((part) => {
      const t = part.trim();
      if (!t) return part;
      const m = t.match(/^(\S+)([\s\S]*)$/);
      if (!m) return part;
      const [, url, desc] = m;
      const next = resolveOne(url);
      return (next || url) + (desc || '');
    })
    .join(', ');
}
