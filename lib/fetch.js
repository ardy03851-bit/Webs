import { parseContentType } from './mime.js';

// A realistic desktop Safari UA — many CDNs and hosters reject unknown agents.
export const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 ' +
  '(KHTML, like Gecko) Version/17.4 Safari/605.1.15';

/**
 * Fetch a URL as bytes with timeout, size cap and redirect following.
 * Returns { status, ok, finalUrl, type, charset, buf }.
 */
export async function fetchBinary(url, { timeoutMs = 25000, maxBytes = 60 * 1024 * 1024, signal } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(new Error('timeout')), timeoutMs);
  const onAbort = () => ctrl.abort();
  if (signal) {
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }
  try {
    const res = await fetch(url, {
      redirect: 'follow',
      signal: ctrl.signal,
      headers: {
        'user-agent': UA,
        accept: '*/*;q=0.8',
        'accept-language': 'en-US,en;q=0.9',
      },
    });
    const { type, charset } = parseContentType(res.headers.get('content-type'));
    const chunks = [];
    let total = 0;
    if (res.body) {
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > maxBytes) {
          try { await reader.cancel(); } catch { /* ignore */ }
          const err = new Error('File is too large to mirror');
          err.tooLarge = true;
          throw err;
        }
        chunks.push(Buffer.from(value));
      }
    }
    return {
      status: res.status,
      ok: res.ok,
      finalUrl: res.url || url,
      type,
      charset,
      buf: Buffer.concat(chunks),
    };
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onAbort);
  }
}

/** Turn a low-level fetch failure into a message a human can act on. */
export function friendlyFetchError(err, url) {
  if (err?.cancelled) return err.message;
  const code = err?.cause?.code || err?.code;
  let host = url;
  try { host = new URL(url).host; } catch { /* keep raw */ }
  switch (code) {
    case 'ENOTFOUND':
    case 'EAI_AGAIN':
      return `Could not find the server “${host}” — check the address and your connection.`;
    case 'ECONNREFUSED':
      return `The server “${host}” refused the connection.`;
    case 'ECONNRESET':
    case 'EPIPE':
      return `The connection to “${host}” was interrupted.`;
    case 'ETIMEDOUT':
      return `Timed out while connecting to “${host}”.`;
    default:
      break;
  }
  if (err?.name === 'AbortError' || /timeout/i.test(String(err?.message))) {
    return `Timed out while fetching ${url}`;
  }
  if (err?.tooLarge) return err.message;
  return err?.message || `Could not fetch ${url}`;
}
