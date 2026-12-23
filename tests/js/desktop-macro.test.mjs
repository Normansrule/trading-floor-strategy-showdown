// Desktop macro board downloads and the FRED key window (desktop/electron/macro.mjs, keyentry.mjs), with a fake HTTP
// layer: no network. Responses are SYNTHETIC data written in the documented FRED and Treasury formats.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { isMacroUrl, isFredKey, withKey, scrub, downloadMacro, createPacer, monthsBefore, MACRO_HOSTS } from '../../desktop/electron/macro.mjs';
import { createKeyEntryHandler, isKeyEntryRequest, KEY_CSP } from '../../desktop/electron/keyentry.mjs';
import { syntheticMacroInput } from '../../docs/engine/macro/synthetic.js';
import { buildBoard } from '../../docs/engine/macro/board.js';
import { TENORS } from '../../docs/engine/macro/treasury.js';
import { ROOT } from './helpers.mjs';

const KEY = 'k1'.repeat(16); // a fake key (32 characters, deliberately low-entropy so secret scanners do not flag it)
const NOW = '2026-12-23';
const noWait = { pacer: fn => fn() };

test('only the two macro hosts, https, the board\'s own paths', () => {
  assert.deepEqual([...MACRO_HOSTS], ['api.stlouisfed.org', 'home.treasury.gov']);
  const ok = [
    'https://api.stlouisfed.org/fred/series/observations?series_id=UNRATE',
    'https://api.stlouisfed.org/fred/release/dates?release_id=50',
    'https://home.treasury.gov/resource-center/data-chart-center/interest-rates/daily-treasury-rates.csv/2026/all?type=daily_treasury_yield_curve',
  ];
  const bad = [
    'http://api.stlouisfed.org/fred/series?series_id=UNRATE',
    'https://api.stlouisfed.org:444/fred/series?series_id=UNRATE',
    'https://user:pw@api.stlouisfed.org/fred/series',
    'https://api.stlouisfed.org/fred/category',
    'https://fred.stlouisfed.org/fred/series',
    'https://api.stlouisfed.org.evil.example/fred/series',
    'https://home.treasury.gov/',
    'https://home.treasury.gov/resource-center/data-chart-center/interest-rates/daily-treasury-rates.csv/2026/all/../../x',
    'https://paper-api.alpaca.markets/v2/orders',
    'not a url',
  ];
  for (const u of ok) assert.ok(isMacroUrl(u), u);
  for (const u of bad) assert.equal(isMacroUrl(u), false, u);
});

test('the key goes only to FRED and is scrubbed from any message', () => {
  assert.ok(isFredKey(KEY));
  for (const k of ['', 'ABCDEFGHIJKLMNOPQRSTUVWXYZ123456', `${KEY}0`, 'abc', null]) assert.equal(isFredKey(k), false, String(k));
  assert.match(withKey('https://api.stlouisfed.org/fred/series?series_id=X', KEY), /api_key=k1k1k1/);
  assert.throws(() => withKey('https://home.treasury.gov/x', KEY));
  assert.equal(scrub(`failed https://api.stlouisfed.org/fred/series?api_key=${KEY}&x=1 (${KEY})`, KEY), 'failed https://api.stlouisfed.org/fred/series?api_key=[key]&x=1 ([key])');
});

test('pacer keeps requests at least the gap apart', async () => {
  let t = 0;
  const slept = [];
  const pace = createPacer(500, () => t, async ms => { slept.push(ms); t += ms; });
  await pace(() => 1); t += 100; await pace(() => 2); await pace(() => 3);
  assert.deepEqual(slept, [400, 500]);
});

test('monthsBefore', () => {
  assert.equal(monthsBefore('2026-12-23', 40), '2023-08-01');
  assert.equal(monthsBefore('2026-01-05', 1), '2025-12-01');
});

// ---------------------------------------------------------------- a fake FRED + Treasury built from synthetic data
function fakeServer({ copyrighted = [], failFor = [] } = {}) {
  const src = syntheticMacroInput();
  const calls = [];
  const csvFor = year => {
    const cols = Object.keys(TENORS);
    const rows = src.treasury.rows.filter(r => r.date.startsWith(String(year))).reverse();
    const lines = rows.map(r => [`${r.date.slice(5, 7)}/${r.date.slice(8, 10)}/${r.date.slice(0, 4)}`, ...cols.map(c => r.yields[c].toFixed(2))].join(','));
    return [`Date,${cols.map(c => `"${c}"`).join(',')}`, ...lines].join('\n');
  };
  const relOf = id => src.calendar.releases.find(r => r.seriesIds.includes(id)) || { id: 99, name: 'Other', dates: [] };
  const get = async url => {
    calls.push(url);
    const u = new URL(url);
    const sid = u.searchParams.get('series_id');
    if (failFor.includes(sid)) return { ok: false, status: 500, text: `boom api_key=${u.searchParams.get('api_key')}` };
    const ok = obj => ({ ok: true, status: 200, text: typeof obj === 'string' ? obj : JSON.stringify(obj) });
    if (u.host === 'home.treasury.gov') return ok(csvFor(Number(u.pathname.match(/(\d{4})\/all$/)[1])));
    switch (u.pathname) {
      case '/fred/series': return ok({ seriess: [{ id: sid, title: `Title ${sid}`, units: 'Percent', frequency: 'Monthly', notes: copyrighted.includes(sid) ? 'Copyright, 2026, Someone.' : 'Public notes.' }] });
      case '/fred/series/observations': {
        const s = src.series.find(x => x.id === sid);
        const recs = s && s.kind === 'hit' ? s.records : [{ date: '2026-11-01', value: 3.1, realtimeStart: '2026-11-02', realtimeEnd: '9999-12-31' }];
        return ok({ observations: recs.map(r => ({ realtime_start: r.realtimeStart, realtime_end: r.realtimeEnd, date: r.date, value: String(r.value) })) });
      }
      case '/fred/series/release': { const r = relOf(sid); return ok({ releases: [{ id: r.id, name: r.name }] }); }
      case '/fred/release/dates': { const r = src.calendar.releases.find(x => x.id === Number(u.searchParams.get('release_id'))); return ok({ release_dates: (r?.dates || []).map(date => ({ release_id: r.id, date })) }); }
      default: return { ok: false, status: 404, text: '' };
    }
  };
  return { get, calls, src };
}

test('full download: key only on FRED requests, every request allowlisted, board builds and matches the synthetic board', async () => {
  const { get, calls, src } = fakeServer();
  const out = await downloadMacro({ get, key: KEY, now: NOW, confirmCopyright: async () => true, generatedAt: 'T', ...noWait });
  assert.equal(out.kind, 'live');
  for (const c of calls) {
    assert.ok(isMacroUrl(c), c);
    assert.equal(new URL(c).searchParams.has('api_key'), new URL(c).host === 'api.stlouisfed.org', c);
  }
  const live = buildBoard(out.input, NOW);
  const synth = buildBoard(src, NOW);
  assert.deepEqual(live.failures, []);
  for (const id of ['CPIAUCSL', 'UNRATE', 'PAYEMS', 'INDPRO', 'DFF']) {
    assert.equal(live.tiles.find(t => t.id === id).value, synth.tiles.find(t => t.id === id).value, id);
  }
  assert.equal(live.rates.spreads[0].value, synth.rates.spreads[0].value);
  assert.equal(live.tiles.find(t => t.id === 'BAMLH0A0HYM2').status, 'skipped', 'optional series off by default');
  assert.ok(!JSON.stringify(out).includes(KEY), 'the key never appears in the payload');
});

test('a copyrighted series is downloaded only after the user confirms personal use', async () => {
  const asked = [];
  const a = fakeServer({ copyrighted: ['BAMLH0A0HYM2'] });
  const declined = await downloadMacro({ get: a.get, key: KEY, now: NOW, includeOptional: true, confirmCopyright: async m => { asked.push(m.id); return false; }, ...noWait });
  assert.deepEqual(asked, ['BAMLH0A0HYM2']);
  assert.equal(declined.input.series.find(s => s.id === 'BAMLH0A0HYM2').kind, 'skipped');
  assert.ok(!a.calls.some(c => c.includes('observations') && c.includes('BAMLH0A0HYM2')), 'no values requested after a "no"');
  const b = fakeServer({ copyrighted: ['BAMLH0A0HYM2'] });
  const accepted = await downloadMacro({ get: b.get, key: KEY, now: NOW, includeOptional: true, confirmCopyright: async () => true, ...noWait });
  const s = accepted.input.series.find(x => x.id === 'BAMLH0A0HYM2');
  assert.equal(s.kind, 'hit');
  assert.equal(s.meta.copyrighted, true);
});

test('no key: only Treasury is requested; FRED series and the calendar are skipped with a reason', async () => {
  const { get, calls } = fakeServer();
  const out = await downloadMacro({ get, key: null, now: NOW, confirmCopyright: async () => true, ...noWait });
  assert.ok(calls.every(c => new URL(c).host === 'home.treasury.gov'));
  assert.ok(out.input.series.every(s => s.kind === 'skipped'));
  assert.equal(out.input.calendar.kind, 'skipped');
  assert.equal(out.input.treasury.kind, 'hit');
});

test('a failed series is a failure with the key scrubbed; the others still arrive', async () => {
  const { get } = fakeServer({ failFor: ['UNRATE'] });
  const out = await downloadMacro({ get, key: KEY, now: NOW, confirmCopyright: async () => true, ...noWait });
  const u = out.input.series.find(s => s.id === 'UNRATE');
  assert.equal(u.kind, 'failure');
  assert.ok(!u.error.includes(KEY), u.error);
  assert.match(u.error, /api_key=\[key\]/);
  assert.equal(out.input.series.find(s => s.id === 'CPIAUCSL').kind, 'hit');
  const thrower = async () => { throw new Error(`network down for api_key=${KEY}`); };
  const all = await downloadMacro({ get: thrower, key: KEY, now: NOW, confirmCopyright: async () => true, ...noWait });
  assert.ok(!JSON.stringify(all).includes(KEY));
  assert.equal(all.input.treasury.kind, 'failure');
});

test('macro downloads never touch the disk; the key is kept with the asynchronous safeStorage API only', () => {
  const macro = readFileSync(path.join(ROOT, 'desktop/electron/macro.mjs'), 'utf8');
  const keyentry = readFileSync(path.join(ROOT, 'desktop/electron/keyentry.mjs'), 'utf8');
  for (const src of [macro, keyentry]) {
    assert.doesNotMatch(src, /from 'node:fs'|require\(|console\.(log|error|warn)/);
  }
  const main = readFileSync(path.join(ROOT, 'desktop/electron/main.mjs'), 'utf8');
  assert.doesNotMatch(main, /safeStorage\.(encryptString|decryptString|isEncryptionAvailable)\(/, 'no deprecated synchronous safeStorage calls');
  assert.match(main, /encryptStringAsync/);
  assert.doesNotMatch(main, /writeFile\([^)]*macroSession/, 'FRED data are never written to disk');
  assert.doesNotMatch(main, /console\.[a-z]+\([^)]*[Kk]ey/, 'the key is never logged');
  assert.doesNotMatch(main, /\bpreload\s*:/, 'still no preload script (ADR 0002)');
  assert.doesNotMatch(main, /ipcMain|ipcRenderer|contextBridge/, 'still no IPC (ADR 0002)');
});

// ---------------------------------------------------------------- key window handler
const files = { 'index.html': '<meta name="ke-nonce" content="__NONCE__">', 'key-entry.js': '//js', 'key-entry.css': '/*css*/' };
const post = body => new Request('app://keyentry/save', { method: 'POST', body: new URLSearchParams(body) });

test('key window: serves its three files with a strict CSP and the nonce', async () => {
  const handle = createKeyEntryHandler({ files, nonce: () => 'N1', saveKey: async () => 'stored' });
  const r = await handle(new Request('app://keyentry/index.html'));
  assert.equal(r.status, 200);
  assert.equal(await r.text(), '<meta name="ke-nonce" content="N1">');
  assert.equal(r.headers.get('content-security-policy'), KEY_CSP);
  assert.match(KEY_CSP, /default-src 'none'/);
  assert.equal((await handle(new Request('app://keyentry/../main.mjs'))).status, 404);
  assert.equal((await handle(new Request('app://showdown/index.html'))).status, 404);
  assert.equal((await handle(new Request('app://keyentry/save', { method: 'PUT', body: 'x' }))).status, 405);
  assert.ok(isKeyEntryRequest('app://keyentry/save'));
  assert.equal(isKeyEntryRequest('app://showdown/index.html'), false);
  assert.equal(isKeyEntryRequest('https://keyentry/'), false);
});

test('key window: needs the live nonce and a well-formed key; never echoes the key', async () => {
  const saved = [];
  let nonce = 'N1';
  const handle = createKeyEntryHandler({ files, nonce: () => nonce, saveKey: async k => { saved.push(k); return 'memory'; } });
  let r = await handle(post({ key: KEY, nonce: 'wrong' }));
  assert.equal(r.status, 403);
  r = await handle(post({ key: 'short', nonce: 'N1' }));
  assert.equal(r.status, 400);
  assert.ok(!(await r.text()).includes('short'));
  r = await handle(post({ key: `  ${KEY} `, nonce: 'N1' }));
  assert.equal(r.status, 200);
  const body = await r.text();
  assert.deepEqual(JSON.parse(body), { ok: true, where: 'memory' });
  assert.ok(!body.includes(KEY));
  assert.deepEqual(saved, [KEY]);
  nonce = null; // window closed
  assert.equal((await handle(post({ key: KEY, nonce: 'N1' }))).status, 403);
  const failing = createKeyEntryHandler({ files, nonce: () => 'N', saveKey: async () => { throw new Error(`disk ${KEY}`); } });
  const f = await failing(post({ key: KEY, nonce: 'N' }));
  assert.equal(f.status, 500);
  assert.ok(!(await f.text()).includes(KEY));
});
