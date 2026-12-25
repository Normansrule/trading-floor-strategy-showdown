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

  // Backtest lab (G7): runs on the local dataset, checks on by default, no TimesFM record yet, Lab menu present.
  const labErrors = [];
  win.on('pageerror', e => labErrors.push(String(e)));
  await win.goto('app://showdown/lab.html');
  await win.waitForFunction(() => /settings ·/.test(document.querySelector('#lab-msg')?.textContent || ''), null, { timeout: 30000 });
  const lab = await win.evaluate(() => ({
    badge: document.querySelector('#lab-data-badge').textContent, level: document.querySelector('#lab-verdict').dataset.level,
    pbo: document.querySelector('#lab-check-pbo').checked, dsr: document.querySelector('#lab-check-dsr').checked,
    card: document.querySelector('#lab-fc-body').textContent, bridge: typeof window.floorBridge,
  }));
  assert.equal(lab.badge, 'FRENCH DATA (LOCAL)');
  assert.ok(lab.pbo && lab.dsr, 'both overfitting checks on by default');
  assert.ok(['pass', 'fail', 'insufficient'].includes(lab.level), `verdict ${lab.level}`);
  assert.match(lab.card, /No TimesFM record on this computer/);
  assert.equal(lab.bridge, 'undefined');
  assert.deepEqual(labErrors, []);
  const menu = await app2.evaluate(({ Menu }) => Menu.getApplicationMenu().items.map(i => [i.label, i.submenu?.items.map(x => x.label).filter(Boolean)]));
  const labMenu = menu.find(([l]) => l === 'Lab');
  assert.ok(labMenu, 'Lab menu');
  assert.ok(labMenu[1].some(l => /TimesFM: download the weights/.test(l)));
  console.log('desktop backtest lab OK');
} finally {
  await app2.close();
}
