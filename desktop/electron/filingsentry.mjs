// The filings lookup window: a request handler for app://edgarentry/, used ONLY by a separate window in its own
// in-memory session (partition 'edgar-entry'), like the FRED key window (ADR 0002). The user types the contact email
// EDGAR requires in the User-Agent and a ticker or CIK; the form posts them once to this handler, the main process
// downloads, and the trading page then reads the result from app://showdown/data/session/filings.json. The trading
// pages have no preload script and no IPC, and their session does not route app://edgarentry at all.
// No Electron import, so it is unit-tested with plain Node (Request/Response are globals).
// Design: docs/adr/0003-filings-without-a-bridge.md.
import { isContactEmail, parseQuery } from '../../docs/engine/filings/edgar.js';

export const ENTRY_HOST = 'edgarentry';
export const ENTRY_ORIGIN = `app://${ENTRY_HOST}`;
export const ENTRY_START_URL = `${ENTRY_ORIGIN}/index.html`;
export const ENTRY_CSP = "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const MAX_BODY = 1024;

const baseHeaders = {
  'Content-Security-Policy': ENTRY_CSP, 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store', 'Cross-Origin-Resource-Policy': 'same-origin',
};
const reply = (status, body, type) => new Response(body, { status, headers: { ...baseHeaders, 'Content-Type': type } });
const jsonReply = (status, obj) => reply(status, JSON.stringify(obj), 'application/json; charset=utf-8');
const escapeAttr = s => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Is this request one the lookup window's session may make? */
export function isEntryRequest(url) {
  try { const u = new URL(url); return u.protocol === 'app:' && u.host === ENTRY_HOST; } catch { return false; }
}

/**
 * @param {object} o
 * @param {{ 'index.html': string, 'filings-entry.js': string, 'filings-entry.css': string }} o.files  page text
 * @param {() => string|null} o.nonce          minted when the window opened (null: no window open)
 * @param {() => string} o.savedEmail          the remembered contact email, or ''
 * @param {(r: {email: string, query: string, remember: boolean}) => Promise<string>} o.lookup
 *        downloads and returns a short success message; throws an Error whose message is safe to show
 */
export function createEntryHandler({ files, nonce, savedEmail, lookup }) {
  let busy = false;
  return async request => {
    let u;
    try { u = new URL(request.url); } catch { return reply(400, 'Bad request', 'text/plain'); }
    if (u.host !== ENTRY_HOST) return reply(404, 'Not found', 'text/plain');
    if (request.method === 'GET') {
      if (u.pathname === '/index.html') {
        const html = files['index.html'].replace('__NONCE__', escapeAttr(nonce() ?? '')).replace('__EMAIL__', escapeAttr(savedEmail() || ''));
        return reply(200, html, 'text/html; charset=utf-8');
      }
      if (u.pathname === '/filings-entry.js') return reply(200, files['filings-entry.js'], 'text/javascript; charset=utf-8');
      if (u.pathname === '/filings-entry.css') return reply(200, files['filings-entry.css'], 'text/css; charset=utf-8');
      return reply(404, 'Not found', 'text/plain');
    }
    if (request.method !== 'POST' || u.pathname !== '/lookup') return reply(405, 'Method not allowed', 'text/plain');
    const text = await request.text();
    if (text.length > MAX_BODY) return jsonReply(413, { ok: false, error: 'Too long.' });
    const p = new URLSearchParams(text);
    const expected = nonce();
    if (!expected || p.get('nonce') !== expected) return jsonReply(403, { ok: false, error: 'This window has expired. Close it and open it again from the Data menu.' });
    const email = (p.get('email') || '').trim();
    if (!isContactEmail(email)) return jsonReply(400, { ok: false, error: 'EDGAR asks every program to give a contact email address. Enter yours.' });
    const query = (p.get('query') || '').trim();
    try { parseQuery(query); } catch (e) { return jsonReply(400, { ok: false, error: e.message }); }
    if (busy) return jsonReply(409, { ok: false, error: 'A lookup is already running.' });
    busy = true;
    try {
      const message = await lookup({ email, query, remember: p.get('remember') === 'on' });
      return jsonReply(200, { ok: true, message });
    } catch (e) {
      return jsonReply(502, { ok: false, error: String(e?.message || 'The lookup failed.').split(email).join('[contact email]').slice(0, 400) });
    } finally {
      busy = false;
    }
  };
}
