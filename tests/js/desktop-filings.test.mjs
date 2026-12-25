// Desktop SEC EDGAR lookups and the lookup window (desktop/electron/edgar.mjs, filingsentry.mjs), with a fake HTTP
// layer and a fake clock: no network. Responses are the hand-written fixtures in tests/fixtures/filings/.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { isEdgarUrl, createRateLimiter, lookupFilings, scrubEmail, EDGAR_HOSTS, RATE_LIMIT, RATE_WINDOW_MS } from '../../desktop/electron/edgar.mjs';
import { createEntryHandler, isEntryRequest, ENTRY_CSP } from '../../desktop/electron/filingsentry.mjs';
import { ROOT } from './helpers.mjs';

const EMAIL = 'tester@example.org';
const fx = name => readFileSync(path.join(ROOT, 'tests', 'fixtures', 'filings', name), 'utf8');
const noWait = fn => fn();

test('only two EDGAR URLs shapes, https, no query, exact hosts', () => {
  assert.deepEqual([...EDGAR_HOSTS], ['data.sec.gov', 'www.sec.gov']);
  const ok = ['https://data.sec.gov/submissions/CIK0000320193.json', 'https://www.sec.gov/files/company_tickers.json'];
  const bad = [
    'http://data.sec.gov/submissions/CIK0000320193.json',
    'https://data.sec.gov/submissions/CIK320193.json',
    'https://data.sec.gov/submissions/CIK0000320193.json?x=1',
    'https://data.sec.gov/api/xbrl/companyfacts/CIK0000320193.json',
    'https://data.sec.gov:8443/submissions/CIK0000320193.json',
    'https://u:p@data.sec.gov/submissions/CIK0000320193.json',
    'https://data.sec.gov.evil.example/submissions/CIK0000320193.json',
    'https://www.sec.gov/files/company_tickers_exchange.json',
    'https://www.sec.gov/Archives/edgar/data/320193/',
    'https://efts.sec.gov/LATEST/search-index?q=x',
    'https://api.stlouisfed.org/fred/series',
    'not a url',
  ];
  for (const u of ok) assert.ok(isEdgarUrl(u), u);
  for (const u of bad) assert.equal(isEdgarUrl(u), false, u);
});

// The G6 gate test: never more than 10 EDGAR requests in any one-second window.
test('rate limiter: at most 10 request starts in any 1-second window, even with 35 concurrent callers', async () => {
  assert.equal(RATE_LIMIT, 10);
  assert.equal(RATE_WINDOW_MS, 1000);
  let t = 0;
  const starts = [];
  const limit = createRateLimiter(RATE_LIMIT, RATE_WINDOW_MS, () => t, async ms => { t += ms; });
  await Promise.all(Array.from({ length: 35 }, (_, i) => limit(async () => { starts.push(t); return i; })));
  assert.equal(starts.length, 35);
  for (let i = 0; i < starts.length; i++) {
    const inWindow = starts.filter(s => s >= starts[i] && s < starts[i] + 1000).length;
    assert.ok(inWindow <= 10, `window starting ${starts[i]} ms holds ${inWindow} requests`);
  }
  assert.deepEqual(starts.slice(0, 12), [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1000, 1000], 'the 11th request waits for the window to slide');
  assert.equal(starts.at(-1), 3000, 'and no longer than needed');
});

test('rate limiter with the real clock: 12 quick requests take at least one second', async () => {
  const limit = createRateLimiter(10, 1000);
  const t0 = Date.now();
  const at = [];
  await Promise.all(Array.from({ length: 12 }, () => limit(async () => at.push(Date.now() - t0))));
  assert.ok(at[10] >= 990, `11th request started after ${at[10]} ms`);
  for (let i = 0; i + 10 < at.length; i++) assert.ok(at[i + 10] - at[i] >= 990);
});

test('rate limiter: a failing request does not jam the queue', async () => {
  const limit = createRateLimiter(10, 1000);
  await assert.rejects(limit(async () => { throw new Error('x'); }));
  assert.equal(await limit(async () => 7), 7);
});

function fakeGet(routes) {
  const calls = [];
  const get = async (url, headers) => {
    calls.push({ url, headers });
    const r = routes[url];
    if (!r) return { ok: false, status: 404, text: '' };
    return typeof r === 'string' ? { ok: true, status: 200, text: r } : r;
  };
  return { get, calls };
}

test('ticker lookup: ticker file once per session, then submissions; every request carries the User-Agent', async () => {
  const { get, calls } = fakeGet({
    'https://www.sec.gov/files/company_tickers.json': fx('company-tickers-small.json'),
    'https://data.sec.gov/submissions/CIK9999999998.json': fx('submissions-small.json'),
  });
  const cache = { tickers: null };
  const out = await lookupFilings({ get, email: EMAIL, query: 'fxex', version: '0.4.0', cache, limit: noWait, generatedAt: '2026-12-25T19:00:00.000Z' });
  assert.equal(out.kind, 'live');
  assert.equal(out.query, 'FXEX');
  assert.equal(out.now, '2026-12-25');
  assert.equal(out.company.cik, '9999999998');
  assert.equal(out.company.filings.length, 7);
  assert.deepEqual(calls.map(c => c.url), ['https://www.sec.gov/files/company_tickers.json', 'https://data.sec.gov/submissions/CIK9999999998.json']);
  for (const c of calls) assert.equal(c.headers['User-Agent'], 'Trading Floor Strategy Showdown/0.4.0 tester@example.org');
  await lookupFilings({ get, email: EMAIL, query: 'FXEX', cache, limit: noWait });
  assert.equal(calls.filter(c => c.url.endsWith('company_tickers.json')).length, 1, 'ticker file cached in memory');
  assert.ok(!JSON.stringify(out).includes(EMAIL), 'the email is not in the data served to the page');
});

test('CIK lookup skips the ticker file; unknown ticker and CIK are clear errors', async () => {
  const { get, calls } = fakeGet({
    'https://www.sec.gov/files/company_tickers.json': fx('company-tickers-small.json'),
    'https://data.sec.gov/submissions/CIK9999999998.json': fx('submissions-small.json'),
  });
  await lookupFilings({ get, email: EMAIL, query: '9999999998', limit: noWait });
  assert.deepEqual(calls.map(c => c.url), ['https://data.sec.gov/submissions/CIK9999999998.json']);
  await assert.rejects(lookupFilings({ get, email: EMAIL, query: 'NOPE', limit: noWait }), /No company with ticker NOPE/);
  await assert.rejects(lookupFilings({ get, email: EMAIL, query: '123', limit: noWait }), /no filer with CIK 0000000123/);
});

test('a refusal (403 or 429) stops at once with the SEC\'s waiting advice; no retries', async () => {
  for (const status of [403, 429]) {
    const { get, calls } = fakeGet({ 'https://data.sec.gov/submissions/CIK9999999998.json': { ok: false, status, text: 'Request Rate Threshold Exceeded' } });
    await assert.rejects(lookupFilings({ get, email: EMAIL, query: '9999999998', limit: noWait }), /wait 10 minutes/);
    assert.equal(calls.length, 1);
  }
});

test('no lookup without a valid contact email; the email is scrubbed from errors', async () => {
  const { get, calls } = fakeGet({});
  await assert.rejects(lookupFilings({ get, email: '', query: 'FXEX', limit: noWait }), /contact email/);
  await assert.rejects(lookupFilings({ get, email: 'x@y', query: 'FXEX', limit: noWait }), /contact email/);
  assert.equal(calls.length, 0, 'nothing is sent without the declared User-Agent');
  const failing = async () => { throw new Error(`socket closed for ${EMAIL}`); };
  await assert.rejects(lookupFilings({ get: failing, email: EMAIL, query: '9999999998', limit: noWait }), e => !e.message.includes(EMAIL) && /\[contact email\]/.test(e.message));
  assert.equal(scrubEmail(`a ${EMAIL} b`, EMAIL), 'a [contact email] b');
});

test('EDGAR modules never touch the disk or the console; main.mjs keeps filings in memory and still has no bridge', () => {
  for (const f of ['desktop/electron/edgar.mjs', 'desktop/electron/filingsentry.mjs']) {
    const src = readFileSync(path.join(ROOT, f), 'utf8');
    assert.doesNotMatch(src, /from 'node:fs'|require\(|console\.(log|error|warn)/, f);
  }
  const main = readFileSync(path.join(ROOT, 'desktop/electron/main.mjs'), 'utf8');
  assert.doesNotMatch(main, /writeFile\([^)]*filingsSession/, 'filings are never written to disk');
  assert.doesNotMatch(main, /console\.[a-z]+\([^)]*[Ee]mail/, 'the email is never logged');
  assert.match(main, /createRateLimiter\(\)/, 'one shared limiter');
  assert.match(main, /lookupFilings\(\{[^}]*limit: edgarLimit/, 'every lookup goes through it');
  assert.doesNotMatch(main, /\bpreload\s*:/);
  assert.doesNotMatch(main, /ipcMain|ipcRenderer|contextBridge/);
});

// ---------------------------------------------------------------- lookup window handler
const files = { 'index.html': '<meta name="fe-nonce" content="__NONCE__"><input value="__EMAIL__">', 'filings-entry.js': '//js', 'filings-entry.css': '/*css*/' };
const post = body => new Request('app://edgarentry/lookup', { method: 'POST', body: new URLSearchParams(body) });

test('lookup window: serves its files with a strict CSP; the remembered email is escaped into the form', async () => {
  const handle = createEntryHandler({ files, nonce: () => 'N1', savedEmail: () => 'a"b@example.org', lookup: async () => 'ok' });
  const r = await handle(new Request('app://edgarentry/index.html'));
  assert.equal(r.status, 200);
  assert.equal(await r.text(), '<meta name="fe-nonce" content="N1"><input value="a&quot;b@example.org">');
  assert.equal(r.headers.get('Content-Security-Policy'), ENTRY_CSP);
  assert.match(ENTRY_CSP, /default-src 'none'/);
  assert.equal((await handle(new Request('app://edgarentry/other'))).status, 404);
  assert.equal((await handle(new Request('app://showdown/index.html'))).status, 404);
  assert.ok(isEntryRequest('app://edgarentry/lookup'));
  assert.equal(isEntryRequest('app://showdown/filings.html'), false);
  assert.equal(isEntryRequest('https://data.sec.gov/'), false);
});

test('lookup window: needs the live nonce, a contact email and a valid query; one lookup at a time', async () => {
  const seen = [];
  let release;
  const handle = createEntryHandler({ files, nonce: () => 'N1', savedEmail: () => '', lookup: r => { seen.push(r); return new Promise(res => { release = () => res('Found 7'); }); } });
  assert.equal((await handle(post({ nonce: 'old', email: EMAIL, query: 'FXEX' }))).status, 403);
  assert.equal((await handle(post({ nonce: 'N1', email: 'nope', query: 'FXEX' }))).status, 400);
  assert.equal((await handle(post({ nonce: 'N1', email: EMAIL, query: '../x' }))).status, 400);
  assert.equal((await handle(post({ nonce: 'N1', email: EMAIL, query: 'x'.repeat(2000) }))).status, 413);
  assert.equal((await handle(new Request('app://edgarentry/lookup'))).status, 404, 'GET cannot trigger a lookup');
  assert.equal((await handle(new Request('app://edgarentry/lookup', { method: 'PUT', body: 'x' }))).status, 405);
  assert.equal(seen.length, 0);
  const first = handle(post({ nonce: 'N1', email: EMAIL, query: 'FXEX', remember: 'on' }));
  await new Promise(r => setTimeout(r, 0));
  assert.equal((await handle(post({ nonce: 'N1', email: EMAIL, query: 'FXEX' }))).status, 409);
  release();
  const r = await first;
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { ok: true, message: 'Found 7' });
  assert.deepEqual(seen, [{ email: EMAIL, query: 'FXEX', remember: true }]);
});

test('lookup window: a failed lookup returns its message without the email', async () => {
  const handle = createEntryHandler({ files, nonce: () => 'N1', savedEmail: () => '', lookup: async ({ email }) => { throw new Error(`refused for ${email}`); } });
  const r = await handle(post({ nonce: 'N1', email: EMAIL, query: 'FXEX' }));
  assert.equal(r.status, 502);
  const out = await r.json();
  assert.equal(out.ok, false);
  assert.equal(out.error, 'refused for [contact email]');
});
