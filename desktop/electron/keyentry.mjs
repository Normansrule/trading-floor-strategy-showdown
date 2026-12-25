// The FRED API key window: a request handler for app://keyentry/, used ONLY by a separate window in its own in-memory
// session (partition 'macro-key'). The key goes from that window's form to the main process in one POST to this
// handler; it is never sent to the trading pages, which have no preload script, no IPC and whose session does not
// route app://keyentry at all. No Electron import, so it is unit-tested with plain Node (Request/Response are globals).
// Design: docs/adr/0002-macro-data-without-a-bridge.md.
import { isFredKey } from './macro.mjs';

export const KEY_HOST = 'keyentry';
export const KEY_ORIGIN = `app://${KEY_HOST}`;
export const KEY_START_URL = `${KEY_ORIGIN}/index.html`;
export const KEY_CSP = "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const MAX_BODY = 1024;

const baseHeaders = {
  'Content-Security-Policy': KEY_CSP, 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store', 'Cross-Origin-Resource-Policy': 'same-origin',
};
const reply = (status, body, type) => new Response(body, { status, headers: { ...baseHeaders, 'Content-Type': type } });
const jsonReply = (status, obj) => reply(status, JSON.stringify(obj), 'application/json; charset=utf-8');

/** Is this request one the key window's session may make? */
export function isKeyEntryRequest(url) {
  try { const u = new URL(url); return u.protocol === 'app:' && u.host === KEY_HOST; } catch { return false; }
}

/**
 * @param {object} o
 * @param {{ 'index.html': string, 'key-entry.js': string, 'key-entry.css': string }} o.files  page text
 * @param {() => string|null} o.nonce   the nonce minted when the window opened (null: no window open)
 * @param {(key: string) => Promise<'stored'|'memory'>} o.saveKey  encrypts and keeps the key
 */
export function createKeyEntryHandler({ files, nonce, saveKey }) {
  return async request => {
    let u;
    try { u = new URL(request.url); } catch { return reply(400, 'Bad request', 'text/plain'); }
    if (u.host !== KEY_HOST) return reply(404, 'Not found', 'text/plain');
    if (request.method === 'GET') {
      if (u.pathname === '/index.html') return reply(200, files['index.html'].replace('__NONCE__', nonce() ?? ''), 'text/html; charset=utf-8');
      if (u.pathname === '/key-entry.js') return reply(200, files['key-entry.js'], 'text/javascript; charset=utf-8');
      if (u.pathname === '/key-entry.css') return reply(200, files['key-entry.css'], 'text/css; charset=utf-8');
      return reply(404, 'Not found', 'text/plain');
    }
    if (request.method !== 'POST' || u.pathname !== '/save') return reply(405, 'Method not allowed', 'text/plain');
    const text = await request.text();
    if (text.length > MAX_BODY) return jsonReply(413, { ok: false, error: 'Too long.' });
    const p = new URLSearchParams(text);
    const expected = nonce();
    if (!expected || p.get('nonce') !== expected) return jsonReply(403, { ok: false, error: 'This window has expired. Close it and open it again from the Data menu.' });
    const key = (p.get('key') || '').trim();
    if (!isFredKey(key)) return jsonReply(400, { ok: false, error: 'A FRED API key is 32 lower-case letters and digits.' });
    try {
      const where = await saveKey(key);
      return jsonReply(200, { ok: true, where });
    } catch {
      return jsonReply(500, { ok: false, error: 'The key could not be saved.' }); // never echo the key or the error text
    }
  };
}
