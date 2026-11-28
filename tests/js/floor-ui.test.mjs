// The simple ("learn") mode of the trading floor: order preview, first-run guide, glossary and page structure.
// Engine: docs/engine/floor/guide.js. Page: docs/floor.html + docs/assets/js/floor.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { createMarket, step } from '../../docs/engine/floor/market.js';
import { createAccount, submit } from '../../docs/engine/floor/paper.js';
import { estimateOrder, GUIDE_STEPS, guideStep, GLOSSARY } from '../../docs/engine/floor/guide.js';

const market = () => { const m = createMarket({ seed: 11, warmup: 600 }); step(m); return m; };

test('the market-order preview equals the paper fill on the same tick (buy and sell, small and large)', () => {
  for (const [side, qty] of [['B', 100], ['S', 300], ['B', 25_000], ['S', 40_000]]) {
    const m = market();
    const est = estimateOrder(m, { side, qty, sym: 'alfa', type: 'market' });
    const { order } = submit(createAccount(), m, { side, qty, sym: 'alfa', type: 'market' });
    assert.equal(est.error, null);
    assert.ok(Math.abs(est.avgPx - order.avgPx) < 1e-9, `${side} ${qty}: ${est.avgPx} vs ${order.avgPx}`);
    assert.ok(Math.abs(est.notional - order.avgPx * qty) < 1e-6);
  }
});

test('the preview shows what the spread and size cost compared with the mid', () => {
  const m = market();
  const s = m.inst[0];
  const est = estimateOrder(m, { side: 'B', qty: 100, sym: 'alfa', type: 'market' });
  assert.ok(Math.abs(est.spreadCostRoundTrip - 100 * (s.ask - s.bid)) < 1e-9);
  assert.ok(est.costVsMid >= 0, 'buying never beats the mid');
  const big = estimateOrder(m, { side: 'B', qty: 40_000, sym: 'alfa', type: 'market' });
  assert.ok(big.avgPx > est.avgPx, 'a larger order walks the book to worse prices');
});

test('limit previews price at the limit and say they may not fill; bad tickets return the engine error', () => {
  const m = market();
  const lim = estimateOrder(m, { side: 'B', qty: 200, sym: 'brvo', type: 'limit', limit: Math.round(m.inst[1].bid * 100) / 100 });
  assert.equal(lim.error, null);
  assert.ok(Math.abs(lim.notional - 200 * lim.avgPx) < 1e-9);
  assert.match(lim.note, /only if/i);
  assert.match(estimateOrder(m, { side: 'B', qty: 0, sym: 'alfa', type: 'market' }).error, /above zero/);
  assert.match(estimateOrder(m, { side: 'B', qty: 100, sym: 'zzzz', type: 'market' }).error, /Unknown symbol/);
});

test('the guide walks three steps in order and ends when all are done', () => {
  assert.equal(GUIDE_STEPS.length, 3);
  assert.equal(guideStep({ picked: false, ordered: false, holding: false }), 0);
  assert.equal(guideStep({ picked: true, ordered: false, holding: false }), 1);
  assert.equal(guideStep({ picked: true, ordered: true, holding: false }), 2);
  assert.equal(guideStep({ picked: false, ordered: true, holding: true }), 0, 'steps are taken in order');
  assert.equal(guideStep({ picked: true, ordered: true, holding: true }), 3);
  for (const s of GUIDE_STEPS) assert.ok(s.title && s.text && s.panel, 'each step names its panel');
});

test('every glossary abbreviation is spelled out, and every term the page abbreviates is in the glossary', () => {
  for (const [term, meaning] of GLOSSARY) assert.ok(term && meaning.length > 20, term);
  const terms = GLOSSARY.map(g => g[0]);
  for (const t of ['P&L', 'VWAP', 'Bid', 'Ask', 'Spread', 'Market order', 'Limit order', 'Volatility', 'Beta', 'Basis point (bp)']) {
    assert.ok(terms.some(x => x.startsWith(t)), `glossary has ${t}`);
  }
});

test('the page opens in learn mode with five panels, plain labels, the guide and the order form', () => {
  const html = readFileSync('docs/floor.html', 'utf8');
  assert.match(html, /<div class="floor-grid" id="grid" data-mode="simple">/);
  assert.match(html, /id="guide"/);
  assert.match(html, /data-panel="ticket"/);
  for (const id of ['tk-side-buy', 'tk-side-sell', 'tk-qty', 'tk-type', 'tk-limit', 'tk-preview', 'tk-place']) assert.match(html, new RegExp(`id="${id}"`), id);
  assert.match(html, /<label for="tk-qty"/);
  assert.match(html, /profit and loss \(P&amp;L\)/i);
  assert.match(html, /aria-pressed="true" data-mode="simple"|data-mode="simple" aria-pressed="true"/);
  assert.match(html, /id="glossary-body"/);
  // still simulated, paper, disclaimed, CSP, no inline code
  assert.match(html, /not investment advice/i);
  assert.match(html, /http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self';/);
  assert.doesNotMatch(html, /\sstyle="/);
  assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/);
});

test('simple mode hides only the professional panels; pro mode shows all six', () => {
  const css = readFileSync('docs/assets/css/site.css', 'utf8');
  assert.match(css, /\.floor-grid\[data-mode="simple"\] > \[data-panel="depth"\],\s*\.floor-grid\[data-mode="simple"\] > \[data-panel="tape"\] \{ display: none; \}/);
  assert.match(css, /\.floor-grid\[data-mode="pro"\] > \[data-panel="ticket"\] \{ display: none; \}/);
});
