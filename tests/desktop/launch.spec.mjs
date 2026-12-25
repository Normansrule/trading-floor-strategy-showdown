// Launch the real desktop app and check: it loads from app://, runs the Showdown with no errors, keeps the CSP,
// and cannot reach the network. Run: xvfb-run -a node tests/desktop/launch.spec.mjs   (needs the Electron binary,
// i.e. `npm ci` WITHOUT --ignore-scripts, and the playwright package).
import assert from 'node:assert/strict';
import { _electron as electron } from 'playwright';
import os from 'node:os';
import path from 'node:path';
import { mkdtempSync, mkdirSync, copyFileSync } from 'node:fs';

const userData = mkdtempSync(path.join(os.tmpdir(), 'ss-desktop-'));
const app = await electron.launch({ args: ['.', `--user-data-dir=${userData}`, '--no-sandbox'], cwd: path.resolve('.') });
try {
  const win = await app.firstWindow();
  const errors = [];
  win.on('pageerror', e => errors.push(String(e)));
  win.on('console', m => { if (m.type() === 'error' && !/404|Not found/i.test(m.text())) errors.push(m.text()); });
  await win.waitForLoadState('load');
  assert.equal(new URL(win.url()).protocol, 'app:', `loaded from ${win.url()}`);
  await win.waitForFunction(() => /strateg/i.test(document.querySelector('#status-text')?.textContent || ''), null, { timeout: 30000 });
  const status = await win.textContent('#status-text');
  const canvases = await win.evaluate(() => document.querySelectorAll('canvas').length);
  assert.ok(canvases > 3, `charts rendered (${canvases})`);
  const pageErrors = [...errors]; // before the deliberate blocked-request probes below, which log CSP errors
  const csp = await win.evaluate(async () => (await fetch('index.html')).headers.get('content-security-policy'));
  assert.match(csp || '', /default-src 'self'/, 'CSP header present');
  const net = await win.evaluate(async () => { try { await fetch('https://example.com/'); return 'reached'; } catch { return 'blocked'; } });
  assert.equal(net, 'blocked', 'outbound network from the page must be blocked');
  const local = await win.evaluate(async () => (await fetch('data/local/french.json')).status);
  assert.equal(local, 404, 'no bundled French data');
  const traversal = await win.evaluate(async () => (await fetch('data/local/..%2f..%2fpackage.json')).status);
  assert.equal(traversal, 404, 'encoded traversal refused');
  const nodeAccess = await win.evaluate(() => typeof require === 'undefined' && typeof process === 'undefined');
  assert.ok(nodeAccess, 'no Node.js in the page');
  await win.screenshot({ path: process.env.SHOT || path.join(userData, 'desktop.png') });
  assert.deepEqual(pageErrors, []);

  // The trading floor: runs on the simulated market with no bridge, no Node and no network.
  const floorErrors = [];
  win.on('pageerror', e => floorErrors.push(String(e)));
  await win.goto('app://showdown/floor.html');
  await win.waitForSelector('body[data-ready="true"]', { timeout: 30000 });
  await win.fill('#cmd', 'buy 100 alfa');
  await win.press('#cmd', 'Enter');
  await win.waitForFunction(() => /filled/.test(document.querySelector('#cmd-msg')?.textContent || ''), null, { timeout: 10000 });
  const floor = await win.evaluate(() => ({
    bridge: typeof window.floorBridge, ipc: typeof window.ipcRenderer, node: typeof require === 'undefined' && typeof process === 'undefined',
    rows: document.querySelectorAll('#watch-body tr').length, canvas: document.querySelectorAll('#chart canvas').length,
  }));
  assert.equal(floor.bridge, 'undefined', 'no preload bridge until ADR 0001 is accepted');
  assert.equal(floor.ipc, 'undefined');
  assert.ok(floor.node, 'no Node.js on the floor');
  assert.equal(floor.rows, 8, 'watchlist rendered');
  assert.ok(floor.canvas >= 1, 'chart rendered');
  assert.deepEqual(floorErrors, []);

  // The macro board: synthetic until the user downloads data; no bridge; the key window's origin is unreachable.
  const macroErrors = [];
  win.on('pageerror', e => macroErrors.push(String(e)));
  await win.goto('app://showdown/macro.html');
  await win.waitForFunction(() => document.querySelectorAll('#series-body tr').length > 0, null, { timeout: 30000 });
  const macro = await win.evaluate(async () => ({
    badge: document.querySelector('#mode-badge').textContent,
    session: (await fetch('data/session/macro.json')).status,
    keyOrigin: await fetch('app://keyentry/index.html').then(r => r.status, () => 'blocked'),
    bridge: typeof window.floorBridge,
  }));
  assert.equal(macro.badge, 'SYNTHETIC', 'synthetic until Data → Macro board: update data');
  assert.equal(macro.session, 404, 'no macro data in memory yet');
  assert.equal(macro.keyOrigin, 'blocked', 'the main window cannot reach the key window\'s origin');
  assert.equal(macro.bridge, 'undefined');
  assert.deepEqual(macroErrors, []);

  // The FRED key window: opened from the Data menu, separate session, key posted once, never visible to the page.
  await app.evaluate(({ Menu }) => {
    const data = Menu.getApplicationMenu().items.find(i => i.label === 'Data');
    data.submenu.items.find(i => i.label.startsWith('Macro board: set FRED API key')).click();
  });
  const keyWin = await app.waitForEvent('window', { timeout: 15000 });
  await keyWin.waitForLoadState('load');
  assert.equal(keyWin.url(), 'app://keyentry/index.html');
  assert.ok(await keyWin.evaluate(() => typeof require === 'undefined' && typeof process === 'undefined'), 'no Node.js in the key window');
  assert.equal(await keyWin.evaluate(() => fetch('https://example.com/').then(() => 'reached', () => 'blocked')), 'blocked');
  await keyWin.fill('#key', 'not-a-key');
  await keyWin.click('button[type="submit"]');
  await keyWin.waitForFunction(() => /32 lower-case/.test(document.querySelector('#msg').textContent), null, { timeout: 10000 });
  const fakeKey = 'k1'.repeat(16); // fake, deliberately low-entropy
  await keyWin.fill('#key', fakeKey);
  await keyWin.click('button[type="submit"]');
  await keyWin.waitForFunction(() => /Saved|memory/.test(document.querySelector('#msg').textContent), null, { timeout: 10000 });
  assert.equal(await keyWin.inputValue('#key'), '', 'the field is cleared');
  const leaked = await win.evaluate(k => document.documentElement.outerHTML.includes(k), fakeKey);
  assert.equal(leaked, false);

  // The SEC filings page: synthetic until the user looks a company up; the lookup window's origin is unreachable.
  const filingsErrors = [];
  win.on('pageerror', e => filingsErrors.push(String(e)));
  await win.goto('app://showdown/filings.html');
  await win.waitForFunction(() => document.querySelectorAll('#list-body tr').length > 0, null, { timeout: 30000 });
  const filings = await win.evaluate(async () => ({
    badge: document.querySelector('#mode-badge').textContent,
    session: (await fetch('data/session/filings.json')).status,
    entryOrigin: await fetch('app://edgarentry/index.html').then(r => r.status, () => 'blocked'),
    sec: await fetch('https://data.sec.gov/submissions/CIK0000320193.json').then(() => 'reached', () => 'blocked'),
    links: document.querySelectorAll('#list-body a').length,
  }));
  assert.equal(filings.badge, 'SYNTHETIC');
  assert.equal(filings.session, 404, 'no filings in memory yet');
  assert.equal(filings.entryOrigin, 'blocked', 'the main window cannot reach the lookup window\'s origin');
  assert.equal(filings.sec, 'blocked', 'the page cannot reach EDGAR itself');
  assert.equal(filings.links, 0, 'no sec.gov links for the invented company');
  assert.deepEqual(filingsErrors, []);

  // The lookup window: separate session, no Node.js, no network; refuses a missing email before any request.
  await app.evaluate(({ Menu }) => {
    const data = Menu.getApplicationMenu().items.find(i => i.label === 'Data');
    data.submenu.items.find(i => i.label.startsWith('Filings: look up a company')).click();
  });
  const entryWin = await app.waitForEvent('window', { timeout: 15000 });
  await entryWin.waitForLoadState('load');
  assert.equal(entryWin.url(), 'app://edgarentry/index.html');
  assert.ok(await entryWin.evaluate(() => typeof require === 'undefined' && typeof process === 'undefined'), 'no Node.js in the lookup window');
  assert.equal(await entryWin.evaluate(() => fetch('https://data.sec.gov/').then(() => 'reached', () => 'blocked')), 'blocked');
  const refused = await entryWin.evaluate(async () => {
    const nonce = document.querySelector('meta[name="fe-nonce"]').content;
    const r = await fetch('lookup', { method: 'POST', body: new URLSearchParams({ nonce, email: 'not-an-email', query: 'MSFT' }) });
    return { status: r.status, body: await r.json() };
  });
  assert.equal(refused.status, 400);
  assert.match(refused.body.error, /contact email/);
  await entryWin.close();
  console.log('desktop launch OK:', status.trim());
} finally {
  await app.close();
}

// Second launch: a dataset saved in the app-data folder (as Data → Download does) is picked up automatically.
const userData2 = mkdtempSync(path.join(os.tmpdir(), 'ss-desktop-'));
mkdirSync(path.join(userData2, 'data'), { recursive: true });
copyFileSync('tests/fixtures/crosscheck-dataset.json', path.join(userData2, 'data', 'french.json'));
const app2 = await electron.launch({ args: ['.', `--user-data-dir=${userData2}`, '--no-sandbox'], cwd: path.resolve('.') });
try {
  const win = await app2.firstWindow();
  await win.waitForFunction(() => /cross-check fixture/i.test(document.body?.textContent || ''), null, { timeout: 30000 });
  const label = await win.evaluate(() => document.body.textContent.includes('Downloaded with the desktop app'));
  assert.ok(label, 'source labelled as desktop-downloaded data');
  console.log('desktop app-data dataset OK');
} finally {
  await app2.close();
}
