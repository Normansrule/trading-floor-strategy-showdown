// SEC EDGAR downloads for the desktop app's filings panel (main process only). No Electron import, so it is
// unit-tested with plain Node and a fake `get`. Design: docs/adr/0003-filings-without-a-bridge.md; terms and formats:
// docs/FILINGS_SPEC.md.
//
//   • Exact URLs only: data.sec.gov/submissions/CIK##########.json and www.sec.gov/files/company_tickers.json.
//   • Every request carries a User-Agent naming this app and the contact email the USER entered (EDGAR's rule).
//     The repository holds no email address.
//   • A sliding-window limiter allows at most RATE_LIMIT requests in any RATE_WINDOW_MS window (EDGAR: no more than
//     10 requests per second per user). One limiter per app process, shared by every lookup.
//   • A 403 or 429 from EDGAR stops the lookup; nothing retries automatically (SEC: once the rate has stayed below the
//     threshold for 10 minutes, access resumes).
//   • The result is a plain object the main process keeps IN MEMORY; nothing here writes to disk.
import {
  EDGAR_DATA_HOST, EDGAR_WWW_HOST, TICKERS_URL, submissionsUrl, parseQuery, parseTickers, parseSubmissions, userAgent,
} from '../../docs/engine/filings/edgar.js';

export const EDGAR_HOSTS = Object.freeze([EDGAR_DATA_HOST, EDGAR_WWW_HOST]);
export const RATE_LIMIT = 10;
export const RATE_WINDOW_MS = 1000;
export const MAX_RESPONSE_BYTES = 20 * 1024 * 1024; // the ticker file is about 1 MB; large filers' submissions a few MB
export const TIMEOUT_MS = 20_000;
export const SESSION_DATA_PATH = '/data/session/filings.json';

const SUBMISSIONS_PATH = /^\/submissions\/CIK\d{10}\.json$/;

/** May the main process request this URL for the filings panel? Exact hosts and paths, https, no query, no credentials. */
export function isEdgarUrl(url) {
  let u;
  try { u = new URL(url); } catch { return false; }
  if (u.protocol !== 'https:' || u.username || u.password || u.port || u.search || u.hash) return false;
  if (u.host === EDGAR_DATA_HOST) return SUBMISSIONS_PATH.test(u.pathname);
  if (u.host === EDGAR_WWW_HOST) return u.href === TICKERS_URL;
  return false;
}

/**
 * At most `limit` request starts in any window of `windowMs` milliseconds (sliding window over the last `limit`
 * start times). Calls are serialised, so concurrent callers queue instead of racing past the limit.
 * `clock` and `sleep` are injectable for tests.
 */
export function createRateLimiter(limit = RATE_LIMIT, windowMs = RATE_WINDOW_MS, clock = () => Date.now(), sleep = ms => new Promise(r => setTimeout(r, ms))) {
  if (!(Number.isInteger(limit) && limit > 0 && windowMs > 0)) throw new Error('bad limiter settings');
  const starts = [];
  let queue = Promise.resolve();
  return fn => {
    const turn = queue.then(async () => {
      for (;;) {
        const now = clock();
        while (starts.length && starts[0] <= now - windowMs) starts.shift();
        if (starts.length < limit) { starts.push(now); return; }
        await sleep(starts[0] + windowMs - now);
      }
    });
    queue = turn.catch(() => {});
    return turn.then(fn);
  };
}

/** Text safe to show: the contact email is replaced, so error dialogs and screenshots do not carry it. */
export function scrubEmail(text, email) {
  let s = String(text);
  if (email) s = s.split(email).join('[contact email]');
  return s;
}

/**
 * Look up one company and its recent filings.
 * @param {object} o
 * @param {(url: string, headers: Record<string,string>) => Promise<{ok: boolean, status: number, text: string}>} o.get
 * @param {string} o.email         the contact email the user entered
 * @param {string} o.query         ticker or CIK as typed
 * @param {string} [o.version]     app version for the User-Agent
 * @param {{tickers: Map|null}} [o.cache]  in-memory cache of the ticker file for this app session
 * @param {(fn) => Promise} [o.limit]      the shared rate limiter
 */
export async function lookupFilings({ get, email, query, version = '', cache = { tickers: null }, limit = createRateLimiter(), generatedAt = new Date().toISOString() }) {
  const ua = userAgent(email, version);
  const q = parseQuery(query);
  const request = async url => {
    if (!isEdgarUrl(url)) throw new Error('Refused: not on the EDGAR allowlist.');
    let res;
    try { res = await limit(() => get(url, { 'User-Agent': ua, Accept: 'application/json' })); } catch (e) { throw new Error(scrubEmail(e?.message ?? e, email)); }
    if (res.status === 403 || res.status === 429) {
      // EDGAR answers 403 both to an undeclared User-Agent ("Your Request Originates from an Undeclared Automated
      // Tool", seen 2026-12-25) and, per its policy, to clients over the rate limit.
      throw new Error(`EDGAR refused the request (HTTP ${res.status}). EDGAR refuses requests whose User-Agent does not declare a contact email, and limits automated access to 10 requests per second; after a refusal, wait 10 minutes before trying again.`);
    }
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    if (res.text.length > MAX_RESPONSE_BYTES) throw new Error('Response larger than expected.');
    try { return JSON.parse(res.text); } catch { throw new Error('Response is not JSON.'); }
  };

  let cik, listed = null;
  if (q.kind === 'cik') cik = q.cik;
  else {
    if (!cache.tickers) {
      const json = await request(TICKERS_URL);
      if (!json) throw new Error('The SEC ticker file was not found.');
      cache.tickers = parseTickers(json);
    }
    listed = cache.tickers.get(q.ticker) ?? null;
    if (!listed) throw new Error(`No company with ticker ${q.ticker} in the SEC ticker file. Try its CIK number instead.`);
    cik = listed.cik;
  }
  const json = await request(submissionsUrl(cik));
  if (!json) throw new Error(`EDGAR has no filer with CIK ${cik}.`);
  const company = parseSubmissions(json);
  if (company.cik !== cik) throw new Error('EDGAR returned a different CIK than requested.');
  return { kind: 'live', query: q.kind === 'cik' ? q.cik : q.ticker, now: generatedAt.slice(0, 10), generatedAt, company };
}
