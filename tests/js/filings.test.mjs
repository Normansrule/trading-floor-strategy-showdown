// SEC filings engine (docs/engine/filings/edgar.js) and page rules. Fixtures are hand-written in EDGAR's documented
// shape (tests/fixtures/filings/README.md); no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import {
  padCik, submissionsUrl, parseQuery, isContactEmail, userAgent, parseTickers, parseSubmissions, filingLinks,
  formGroup, summarize, filterFilings, daysBefore, FORM_GROUPS, EDGAR_NOTICE, TICKERS_URL,
} from '../../docs/engine/filings/edgar.js';
import { syntheticSubmissions, SYNTHETIC_CIK, SYNTHETIC_NOW } from '../../docs/engine/filings/synthetic.js';
import { ROOT } from './helpers.mjs';

const fixture = name => JSON.parse(readFileSync(path.join(ROOT, 'tests', 'fixtures', 'filings', name), 'utf8'));

test('CIK: ten digits with leading zeros; nothing else', () => {
  assert.equal(padCik(320193), '0000320193');
  assert.equal(padCik('0000320193'), '0000320193');
  for (const bad of ['', '0', '12345678901', '12a', '-5', null]) assert.throws(() => padCik(bad), String(bad));
  assert.equal(submissionsUrl('789019'), 'https://data.sec.gov/submissions/CIK0000789019.json');
  assert.equal(TICKERS_URL, 'https://www.sec.gov/files/company_tickers.json');
});

test('query: a ticker or a CIK; class shares written the EDGAR way', () => {
  assert.deepEqual(parseQuery(' msft '), { kind: 'ticker', ticker: 'MSFT' });
  assert.deepEqual(parseQuery('brk.b'), { kind: 'ticker', ticker: 'BRK-B' });
  assert.deepEqual(parseQuery('789019'), { kind: 'cik', cik: '0000789019' });
  for (const bad of ['', 'MS FT', '../x', 'A'.repeat(12), '<script>', 'AAPL?x=1']) assert.throws(() => parseQuery(bad), bad);
});

test('User-Agent: app name and the user\'s contact email, nothing that could split a header', () => {
  assert.equal(userAgent('me@example.org', '0.4.0'), 'Trading Floor Strategy Showdown/0.4.0 me@example.org');
  for (const bad of ['', 'me', 'me@', '@example.org', 'me@example', 'a b@example.org', 'me@example.org\r\nX: y', '"me"@example.org', 'me@exa..mple.org', `${'a'.repeat(250)}@x.org`]) {
    assert.equal(isContactEmail(bad), false, bad);
    assert.throws(() => userAgent(bad));
  }
});

test('ticker file: ticker → 10-digit CIK; malformed files are refused', () => {
  const m = parseTickers(fixture('company-tickers-small.json'));
  assert.deepEqual(m.get('FXEX'), { ticker: 'FXEX', cik: '9999999998', title: 'Fixture Example Inc.' });
  assert.equal(m.get('OTHR').cik, '9999999997');
  for (const bad of [null, [], {}, { 0: { cik_str: '1', ticker: 'X', title: 'x' } }, { 0: { cik_str: 1, title: 'x' } }]) assert.throws(() => parseTickers(bad));
});

test('submissions: columnar arrays become filings, newest first, with sec.gov links', () => {
  const c = parseSubmissions(fixture('submissions-small.json'));
  assert.equal(c.cik, '9999999998');
  assert.equal(c.name, 'Fixture Example Inc.');
  assert.deepEqual(c.tickers, ['FXEX', 'FXEX-P']);
  assert.deepEqual(c.exchanges, ['SIM', ''], 'a null exchange stays blank');
  assert.equal(c.fiscalYearEnd, '0630');
  assert.equal(c.olderFilings, 1537);
  assert.equal(c.filings.length, 7);
  assert.deepEqual(c.filings.map(f => f.filingDate), ['2026-12-01', '2026-11-04', '2026-08-20', '2026-01-10', '2025-12-23', '2025-12-22', '2024-08-30']);
  const q = c.filings[1];
  assert.equal(q.form, '10-Q');
  assert.equal(q.group, 'quarterly');
  assert.equal(q.reportDate, '2026-09-30');
  assert.equal(q.index, 'https://www.sec.gov/Archives/edgar/data/9999999998/999999999826000006/9999999998-26-000006-index.htm');
  assert.equal(q.document, 'https://www.sec.gov/Archives/edgar/data/9999999998/999999999826000006/quarterly-report.htm');
  assert.equal(c.filings[3].reportDate, null, 'an empty report date is missing, not invented');
  assert.equal(c.filings[5].document, null, 'a document path with .. gets no link');
  assert.ok(c.filings[5].index.startsWith('https://www.sec.gov/Archives/'), 'the index link stays');
});

test('submissions it does not understand are refused, never guessed', () => {
  const good = fixture('submissions-small.json');
  const mutate = f => { const j = structuredClone(good); f(j); return j; };
  const bads = [
    mutate(j => { j.filings.recent.form.pop(); }),
    mutate(j => { delete j.filings.recent.primaryDocument; }),
    mutate(j => { j.filings.recent.filingDate[0] = '12/01/2026'; }),
    mutate(j => { j.filings.recent.accessionNumber[0] = '../../x'; }),
    mutate(j => { j.cik = 'abc'; }),
    mutate(j => { delete j.filings; }),
  ];
  for (const b of bads) assert.throws(() => parseSubmissions(b));
});

test('form groups', () => {
  assert.equal(formGroup('10-K'), 'annual');
  assert.equal(formGroup('20-F'), 'annual');
  assert.equal(formGroup('10-q'), 'quarterly');
  assert.equal(formGroup('8-K/A'), 'current');
  assert.equal(formGroup('4'), 'insider');
  assert.equal(formGroup('SC 13G/A'), 'ownership');
  assert.equal(formGroup('DEF 14A'), 'proxy');
  assert.equal(formGroup('S-1'), 'registration');
  assert.equal(formGroup('CORRESP'), 'other');
  const all = FORM_GROUPS.flatMap(g => g.forms);
  assert.equal(new Set(all).size, all.length, 'each form is in one group only');
});

test('summary: counts in the 365 days up to the retrieval date, latest reports', () => {
  const c = parseSubmissions(fixture('submissions-small.json'));
  assert.equal(daysBefore('2026-12-23', 365), '2025-12-23');
  assert.equal(daysBefore('2024-03-01', 1), '2024-02-29');
  const s = summarize(c, '2026-12-23');
  assert.equal(s.from, '2025-12-23');
  // In the window (filingDate > 2025-12-23 and ≤ 2026-12-23): 4, 10-Q, 10-K, SC 13G/A. The 8-K on 2025-12-23 is out.
  assert.equal(s.total, 4);
  const by = Object.fromEntries(s.groups.map(g => [g.id, g.count]));
  assert.deepEqual(by, { annual: 1, quarterly: 1, current: 0, insider: 1, ownership: 1, proxy: 0, registration: 0, other: 0 });
  assert.equal(s.groups.reduce((a, g) => a + g.count, 0), s.total);
  assert.deepEqual(s.latestAnnual, { form: '10-K', filingDate: '2026-08-20', reportDate: '2026-06-30', accessionNumber: '9999999998-26-000005' });
  assert.equal(s.latestQuarterly.filingDate, '2026-11-04');
  // As of an earlier day, later filings are ignored.
  assert.equal(summarize(c, '2026-01-01').latestQuarterly.form, '10-Q/A');
  assert.throws(() => summarize(c, '2026/12/23'));
});

test('filter by group and form text', () => {
  const c = parseSubmissions(fixture('submissions-small.json'));
  assert.equal(filterFilings(c.filings).length, 7);
  assert.deepEqual(filterFilings(c.filings, { group: 'annual' }).map(f => f.filingDate), ['2026-08-20', '2024-08-30']);
  assert.deepEqual(filterFilings(c.filings, { form: '10-q' }).map(f => f.form), ['10-Q', '10-Q/A']);
  assert.equal(filterFilings(c.filings, { group: 'proxy' }).length, 0);
});

test('synthetic company parses, is labelled, and uses a CIK EDGAR has not issued', () => {
  const s = syntheticSubmissions();
  assert.deepEqual(syntheticSubmissions(), s, 'deterministic');
  const c = parseSubmissions(s);
  assert.equal(c.cik, SYNTHETIC_CIK);
  assert.match(c.name, /SYNTHETIC/);
  assert.ok(c.filings.length > 30);
  assert.ok(c.filings.every(f => f.filingDate <= SYNTHETIC_NOW));
  const sum = summarize(c, SYNTHETIC_NOW);
  assert.ok(sum.latestAnnual && sum.latestQuarterly);
});

test('filings modules never make a network request, touch storage or write HTML', () => {
  const files = {
    'edgar.js': path.join(ROOT, 'docs/engine/filings/edgar.js'),
    'synthetic.js': path.join(ROOT, 'docs/engine/filings/synthetic.js'),
    'filings.js (page)': path.join(ROOT, 'docs/assets/js/filings.js'),
  };
  for (const [name, p] of Object.entries(files)) {
    const code = readFileSync(p, 'utf8');
    for (const bad of [/\bXMLHttpRequest\b/, /\bWebSocket\b/, /\bEventSource\b/, /sendBeacon/, /innerHTML|outerHTML|insertAdjacentHTML/, /\beval\(|new Function\(/, /localStorage|sessionStorage|indexedDB|document\.cookie/]) {
      assert.doesNotMatch(code, bad, `${name}: ${bad}`);
    }
    if (name !== 'filings.js (page)') assert.doesNotMatch(code, /\bfetch\(/, `${name}: engine modules are pure`);
  }
  const page = readFileSync(files['filings.js (page)'], 'utf8');
  const fetches = [...page.matchAll(/fetch\(([^)]*)\)/g)].map(m => m[1].trim());
  assert.deepEqual(fetches, ['SESSION_URL, { cache: \'no-store\' }'], 'the page fetches only the desktop session file on its own origin');
  assert.match(page, /const SESSION_URL = 'data\/session\/filings\.json';/);
});

test('the page carries the EDGAR notice, the disclaimer, the synthetic label and no recommendation language', () => {
  const html = readFileSync(path.join(ROOT, 'docs', 'filings.html'), 'utf8');
  assert.ok(html.includes(EDGAR_NOTICE), 'EDGAR notice');
  assert.match(html, /<a href="https:\/\/www\.sec\.gov\/search-filings\/edgar-search-assistance\/accessing-edgar-data">/, 'terms page link');
  assert.match(html, /href="disclaimer\.html"/);
  assert.match(html, /SYNTHETIC/);
  assert.match(html, /not investment advice/i);
  assert.doesNotMatch(html, /Bloomberg|\bbuy\b|\bsell\b|bullish|bearish/i);
});
