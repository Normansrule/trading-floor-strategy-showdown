// Macro board (G5): FRED and Treasury parsers, the board model, the Python cross-check and the page's safety rules.
// All data here are SYNTHETIC, shaped like the documented FRED and Treasury responses (docs/MACRO_SPEC.md). FRED's
// terms bar storing FRED content, so no recorded FRED response is kept in this repository.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

import {
  fredUrl, vintagesUrl, seriesUrl, seriesReleaseUrl, releaseDatesUrl, parseVintages, parseSeries, parseSeriesRelease,
  parseReleaseDates, isCopyrightNotice, FredError, FRED_NOTICE, FRED_HOST,
} from '../../docs/engine/macro/fred.js';
import { parseTreasuryCsv, mergeTreasuryYears, treasuryCsvUrl, TreasuryError, TREASURY_HOST } from '../../docs/engine/macro/treasury.js';
import { buildBoard, transformSeries, calendarBoard, BoardError } from '../../docs/engine/macro/board.js';
import { syntheticMacroInput } from '../../docs/engine/macro/synthetic.js';
import { FRED_SERIES } from '../../docs/engine/macro/catalog.js';
import { ROOT, FIXTURES, loadJson, assertClose } from './helpers.mjs';

// ---------------------------------------------------------------- FRED
test('FRED URLs: fixed host, JSON, never an api_key, only the endpoints the board uses', () => {
  for (const u of [vintagesUrl('CPIAUCSL', '2023-08-01'), seriesUrl('UNRATE'), seriesReleaseUrl('UNRATE'), releaseDatesUrl(10, '2026-12-23')]) {
    const p = new URL(u);
    assert.equal(p.protocol, 'https:');
    assert.equal(p.host, FRED_HOST);
    assert.equal(p.searchParams.get('file_type'), 'json');
    assert.equal(p.searchParams.has('api_key'), false);
  }
  const v = new URL(vintagesUrl('CPIAUCSL', '2023-08-01'));
  assert.equal(v.pathname, '/fred/series/observations');
  assert.equal(v.searchParams.get('realtime_start'), '2023-08-01');
  assert.equal(v.searchParams.get('realtime_end'), '9999-12-31');
  const r = new URL(releaseDatesUrl(10, '2026-12-23'));
  assert.equal(r.pathname, '/fred/release/dates');
  assert.equal(r.searchParams.get('include_release_dates_with_no_data'), 'true');
  assert.throws(() => fredUrl('series/observations', { series_id: 'X', api_key: 'k' }), e => e.code === 'key_in_params');
  assert.throws(() => fredUrl('category', {}), e => e.code === 'bad_endpoint');
  assert.throws(() => seriesUrl('../x'), e => e.code === 'bad_series_id');
  assert.throws(() => seriesUrl('cpi&api_key=1'), e => e.code === 'bad_series_id');
  assert.throws(() => releaseDatesUrl(-1, '2026-01-01'), e => e.code === 'bad_release_id');
});

test('FRED notice is the exact sentence the Terms of Use require', () => {
  assert.equal(FRED_NOTICE, 'This product uses the FRED® API but is not endorsed or certified by the Federal Reserve Bank of St. Louis.');
});

const obsBody = observations => ({ realtime_start: '2024-01-01', realtime_end: '9999-12-31', count: observations.length, observations });

test('observations with real-time periods become vintage records; "." is missing, not zero', () => {
  const { records, missing } = parseVintages(obsBody([
    { realtime_start: '2024-02-13', realtime_end: '2024-03-11', date: '2024-01-01', value: '308.417' },
    { realtime_start: '2024-03-12', realtime_end: '9999-12-31', date: '2024-01-01', value: '308.5' },
    { realtime_start: '2024-03-12', realtime_end: '9999-12-31', date: '2024-02-01', value: '.' },
  ]));
  assert.equal(missing, 1);
  assert.deepEqual(records, [
    { date: '2024-01-01', realtimeStart: '2024-02-13', realtimeEnd: '2024-03-11', value: 308.417 },
    { date: '2024-01-01', realtimeStart: '2024-03-12', realtimeEnd: '9999-12-31', value: 308.5 },
  ]);
});

test('FRED payloads it does not understand are refused, never guessed', () => {
  assert.throws(() => parseVintages({ error_code: 400, error_message: 'Bad Request.' }), e => e instanceof FredError && e.code === 'api_error');
  assert.throws(() => parseVintages({}), e => e.code === 'bad_payload');
  assert.throws(() => parseVintages(obsBody([{ realtime_start: '2024-01-01', realtime_end: '9999-12-31', date: '2024-01-01', value: 'NaN' }])), e => e.code === 'bad_value');
  assert.throws(() => parseVintages(obsBody([{ realtime_start: '2024-01-01', realtime_end: '9999-12-31', date: '1/1/2024', value: '1' }])), e => e.code === 'bad_date');
  assert.throws(() => parseSeries({ seriess: [] }), e => e.code === 'bad_payload');
  assert.throws(() => parseSeriesRelease({ releases: [{ id: '10' }] }), e => e.code === 'bad_payload');
});

test('series metadata: copyright notices in the notes are detected', () => {
  const meta = parseSeries({ seriess: [{ id: 'BAMLH0A0HYM2', title: 'Spread', units: 'Percent', frequency: 'Daily, Close', notes: 'Copyright, 2026, ICE Data Indices. Reproduction prohibited.' }] });
  assert.equal(meta.copyrighted, true);
  assert.equal(parseSeries({ seriess: [{ id: 'UNRATE', title: 'Unemployment Rate', notes: 'The unemployment rate represents …' }] }).copyrighted, false);
  assert.equal(parseSeries({ seriess: [{ id: 'GNPCA', title: 'Real GNP' }] }).copyrighted, false, 'notes are optional');
  assert.ok(isCopyrightNotice('© 2026 Someone'));
  assert.ok(isCopyrightNotice('copyright 2026'));
});

test('series release and release dates', () => {
  assert.deepEqual(parseSeriesRelease({ releases: [{ id: 10, name: 'Consumer Price Index', press_release: true }] }), { id: 10, name: 'Consumer Price Index' });
  assert.deepEqual(parseReleaseDates({ release_dates: [{ release_id: 10, date: '2027-01-13' }, { release_id: 10, date: '2026-12-10' }, { release_id: 10, date: '2027-01-13' }] }), ['2026-12-10', '2027-01-13']);
});

// ---------------------------------------------------------------- Treasury
const HEAD = 'Date,"1 Mo","1.5 Month","2 Mo","3 Mo","4 Mo","6 Mo","1 Yr","2 Yr","3 Yr","5 Yr","7 Yr","10 Yr","20 Yr","30 Yr"';

test('Treasury CSV: columns by name, oldest first, empty cells are null', () => {
  const rows = parseTreasuryCsv(`${HEAD}\n12/22/2026,4.10,4.11,4.12,4.13,4.14,4.15,4.16,4.20,4.25,4.30,4.35,4.40,4.70,4.65\n12/21/2026,4.00,,4.02,4.03,4.04,4.05,4.06,4.10,4.15,4.20,4.25,4.30,4.60,4.55\n`);
  assert.deepEqual(rows.map(r => r.date), ['2026-12-21', '2026-12-22']);
  assert.equal(rows[0].yields['1.5 Month'], null);
  assert.equal(rows[1].yields['10 Yr'], 4.4);
  // A reordered file with an extra, unknown column reads the same values.
  const re = parseTreasuryCsv('Date,"10 Yr","Extra","3 Mo","2 Yr"\n12/22/2026,4.40,9,4.13,4.20\n');
  assert.deepEqual(re[0].yields, { '10 Yr': 4.4, '3 Mo': 4.13, '2 Yr': 4.2 });
});

test('Treasury CSV it does not understand is refused', () => {
  const bad = [
    ['Day,"3 Mo","2 Yr","10 Yr"\n', 'bad_header'],
    ['Date,"3 Mo","10 Yr"\n12/22/2026,4,4\n', 'bad_header'],
    [`Date,"3 Mo","2 Yr","10 Yr"\n2026-12-22,4,4,4\n`, 'bad_row'],
    [`Date,"3 Mo","2 Yr","10 Yr"\n12/22/2026,4,4\n`, 'bad_row'],
    [`Date,"3 Mo","2 Yr","10 Yr"\n12/22/2026,4,abc,4\n`, 'bad_row'],
    [`Date,"3 Mo","2 Yr","10 Yr"\n12/22/2026,4,4,44\n`, 'bad_row'],
    [`Date,"3 Mo","2 Yr","10 Yr"\n12/22/2026,4,4,4\n12/22/2026,4,4,4\n`, 'bad_row'],
    ['', 'bad_payload'],
  ];
  for (const [csv, code] of bad) assert.throws(() => parseTreasuryCsv(csv), e => e instanceof TreasuryError && e.code === code, csv);
  const a = parseTreasuryCsv(`Date,"3 Mo","2 Yr","10 Yr"\n12/22/2026,4,4,4\n`);
  assert.throws(() => mergeTreasuryYears(a, a), e => e.code === 'bad_row');
});

test('Treasury URL: fixed host, one year', () => {
  const u = new URL(treasuryCsvUrl(2026));
  assert.equal(u.host, TREASURY_HOST);
  assert.equal(u.searchParams.get('field_tdr_date_value'), '2026');
  assert.throws(() => treasuryCsvUrl(1980), e => e.code === 'bad_year');
});

// ---------------------------------------------------------------- board
test('transforms: level, diff, 12-month change only against the same date a year earlier', () => {
  const s = [{ date: '2025-01-01', value: 100 }, { date: '2025-02-01', value: 101 }, { date: '2026-01-01', value: 103 }, { date: '2026-03-01', value: 104 }];
  assert.deepEqual(transformSeries(s, 'diff').map(o => o.value), [1, 2, 1]);
  const y = transformSeries(s, 'yoy');
  assert.deepEqual(y.map(o => o.date), ['2026-01-01'], 'March 2026 has no March 2025 partner and is left out');
  assertClose(y[0].value, 3, 'yoy');
  assert.throws(() => transformSeries([{ date: '2025-01-01', value: 0 }, { date: '2026-01-01', value: 1 }], 'yoy'), e => e instanceof BoardError);
});

test('the board reproduces the independent Python reference to 1e-9', () => {
  const fx = loadJson(path.join(FIXTURES, 'macro', 'synthetic-input.json'));
  const exp = loadJson(path.join(FIXTURES, 'macro', 'expected-board.json'));
  const b = buildBoard(fx.input, fx.now);
  const ids = Object.keys(exp.tiles);
  assert.deepEqual(b.tiles.filter(t => t.status === 'ok').map(t => t.id).sort(), ids.sort());
  for (const t of b.tiles.filter(x => x.status === 'ok')) {
    const e = exp.tiles[t.id];
    assert.equal(t.date, e.date, `${t.id} date`);
    assert.equal(t.firstPublished.on, e.firstPublishedOn, `${t.id} first published on`);
    for (const [k, v] of [['value', t.value], ['prevValue', t.prevValue], ['change', t.change], ['firstPublished', t.firstPublished.value], ['revisedSinceFirst', t.revisedSinceFirst]]) assertClose(v, e[k], `${t.id} ${k}`);
    assert.equal(t.revisions.window, e.revisions.window);
    assert.equal(t.revisions.revised, e.revisions.revised);
    assertClose(t.revisions.meanAbs, e.revisions.meanAbs, `${t.id} meanAbs`);
    assertClose(t.revisions.maxAbs, e.revisions.maxAbs, `${t.id} maxAbs`);
  }
  b.rates.curves.forEach((c, i) => {
    assert.equal(c.date, exp.treasury.curves[i][0]);
    assert.equal(c.points.length, exp.treasury.curves[i][1].length);
    c.points.forEach((p, j) => { assertClose(p.years, exp.treasury.curves[i][1][j][0], 'years'); assertClose(p.yield, exp.treasury.curves[i][1][j][1], 'yield'); });
  });
  for (const s of b.rates.spreads) {
    const e = exp.treasury.spreads[s.name];
    for (const k of ['value', 'min', 'max']) assertClose(s[k], e[k], `${s.name} ${k}`);
    assert.equal(s.daysNegative, e.daysNegative);
    assert.equal(s.days, e.days);
  }
  assert.deepEqual(b.calendar.map(e => [e.date, e.name, e.releaseId]), exp.calendar);
});

test('the synthetic fixture is exactly what the generator makes (so the website shows tested numbers)', () => {
  const fx = loadJson(path.join(FIXTURES, 'macro', 'synthetic-input.json'));
  assert.deepEqual(syntheticMacroInput(), fx.input);
});

test('a failed read is reported as failed, never as an empty or zero value', () => {
  const b = buildBoard({
    treasury: { kind: 'failure', error: 'HTTP 503' },
    series: [{ id: 'UNRATE', kind: 'failure', error: 'FRED error 429' }, { id: 'BAMLH0A0HYM2', kind: 'skipped', reason: 'not confirmed' }],
    calendar: { kind: 'failure', error: 'timeout' },
  }, '2026-12-23');
  assert.equal(b.rates, null);
  assert.equal(b.calendar, null);
  assert.deepEqual(b.failures.map(f => f.source), ['Treasury par yield curve', 'UNRATE', 'Release calendar']);
  const u = b.tiles.find(t => t.id === 'UNRATE');
  assert.equal(u.status, 'failed');
  assert.equal('value' in u, false);
  assert.equal(b.tiles.find(t => t.id === 'BAMLH0A0HYM2').status, 'skipped');
  assert.equal(b.freshness.status, 'undatable');
});

test('a tile with inconsistent vintages fails alone; the rest of the board still shows', () => {
  const fx = loadJson(path.join(FIXTURES, 'macro', 'synthetic-input.json'));
  const input = structuredClone(fx.input);
  const s = input.series.find(x => x.id === 'UNRATE');
  s.records.push({ ...s.records[0], realtimeEnd: '9999-12-31' }); // two values current at once
  const b = buildBoard(input, fx.now);
  assert.equal(b.tiles.find(t => t.id === 'UNRATE').status, 'failed');
  assert.equal(b.tiles.find(t => t.id === 'CPIAUCSL').status, 'ok');
  assert.ok(b.rates);
});

test('freshness: a monthly tile past its budget is stale and makes the board stale', () => {
  const fx = loadJson(path.join(FIXTURES, 'macro', 'synthetic-input.json'));
  assert.equal(buildBoard(fx.input, fx.now).freshness.status, 'fresh');
  const later = buildBoard(fx.input, '2027-03-15');
  assert.equal(later.freshness.status, 'stale');
  assert.equal(later.tiles.find(t => t.id === 'CPIAUCSL').fresh, 'stale');
});

test('calendar: only the look-ahead window, soonest first', () => {
  const ev = calendarBoard([{ id: 2, name: 'B', seriesIds: ['X'], dates: ['2026-12-01', '2026-12-30', '2027-03-01'] }, { id: 1, name: 'A', seriesIds: ['Y'], dates: ['2026-12-30'] }], '2026-12-23');
  assert.deepEqual(ev.map(e => [e.date, e.name]), [['2026-12-30', 'A'], ['2026-12-30', 'B']]);
});

// ---------------------------------------------------------------- page and module rules
const MACRO_DIR = path.join(ROOT, 'docs', 'engine', 'macro');
const macroSources = () => [
  ...readdirSync(MACRO_DIR).map(f => [f, readFileSync(path.join(MACRO_DIR, f), 'utf8')]),
  ['macro.js (page)', readFileSync(path.join(ROOT, 'docs', 'assets', 'js', 'macro.js'), 'utf8')],
];

test('macro modules never make a network request, touch storage or write HTML', () => {
  for (const [name, src] of macroSources()) {
    const code = src.replace(/^\s*\/\/.*$/gm, '');
    for (const bad of [/\bXMLHttpRequest\b/, /\bWebSocket\b/, /\bEventSource\b/, /sendBeacon/, /innerHTML|outerHTML|insertAdjacentHTML/, /\beval\(|new Function\(/, /localStorage|sessionStorage|indexedDB|document\.cookie/]) {
      assert.doesNotMatch(code, bad, `${name}: ${bad}`);
    }
    if (name !== 'macro.js (page)') assert.doesNotMatch(code, /\bfetch\(/, `${name}: engine modules are pure`);
  }
  const page = readFileSync(path.join(ROOT, 'docs', 'assets', 'js', 'macro.js'), 'utf8');
  const fetches = [...page.matchAll(/fetch\(([^)]*)\)/g)].map(m => m[1].trim());
  assert.deepEqual(fetches, ['SESSION_URL, { cache: \'no-store\' }'], 'the page fetches only the desktop session file on its own origin');
  assert.match(page, /const SESSION_URL = 'data\/session\/macro\.json';/);
});

test('the page carries the FRED notice, the Terms of Use link, the disclaimer and the synthetic label', () => {
  const html = readFileSync(path.join(ROOT, 'docs', 'macro.html'), 'utf8');
  assert.ok(html.includes(FRED_NOTICE.replace('®', '&reg;')) || html.includes(FRED_NOTICE), 'FRED notice');
  assert.ok(html.includes('https://fred.stlouisfed.org/docs/api/terms_of_use.html'), 'Terms of Use link');
  assert.match(html, /href="disclaimer\.html"/);
  assert.match(html, /SYNTHETIC/);
  assert.match(html, /not investment advice/i);
  assert.doesNotMatch(html, /Bloomberg/i);
});

test('every catalogue series id is a valid FRED id and has a known transform', () => {
  for (const s of FRED_SERIES) {
    assert.doesNotThrow(() => seriesUrl(s.id));
    assert.ok(['level', 'diff', 'yoy'].includes(s.transform));
  }
});
