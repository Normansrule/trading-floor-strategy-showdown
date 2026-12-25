// Backtest lab (docs/LAB_SPEC.md): grids, block choice, the session ledger, the verdict, and the 1e-9 cross-check
// against the independent Python reference (tests/python/reference.py → lab_run).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

import { gridFromAxes, chooseS, createLedger, runLab, labVerdict, configKey, MAX_VARIANTS, BASE_RATE } from '../../docs/engine/lab.js';
import { getStrategy } from '../../docs/engine/strategies/index.js';
import { COST_PRESETS } from '../../docs/engine/runner.js';
import { FIXTURES, loadJson, assertClose, assertArrayClose } from './helpers.mjs';

const TOL = { rel: 1e-9, abs: 1e-12 };
const ds = loadJson(path.join(FIXTURES, 'crosscheck-dataset.json'));

test('gridFromAxes: one axis, two axes, defaults kept, decimal steps exact', () => {
  const faber = getStrategy('faber-sma');
  assert.deepEqual(gridFromAxes(faber, []), [{}]);
  assert.deepEqual(gridFromAxes(faber, [{ name: 'L', from: 2, to: 6, step: 2 }]), [{ L: 2 }, { L: 4 }, { L: 6 }]);
  const xs = gridFromAxes(getStrategy('xs-momentum'), [{ name: 'J', from: 3, to: 6, step: 3 }, { name: 'K', from: 1, to: 2, step: 1 }]);
  assert.deepEqual(xs, [{ J: 3, K: 1 }, { J: 3, K: 2 }, { J: 6, K: 1 }, { J: 6, K: 2 }]);
  const k = gridFromAxes(getStrategy('ggr-pairs'), [{ name: 'k', from: 0.5, to: 1.5, step: 0.25 }]).map(p => p.k);
  assert.deepEqual(k, [0.5, 0.75, 1, 1.25, 1.5]);
  const tv = gridFromAxes(getStrategy('tsmom'), [{ name: 'targetVol', from: 0.1, to: 0.3, step: 0.1 }]).map(p => p.targetVol);
  assert.deepEqual(tv, [0.1, 0.2, 0.3]); // not 0.30000000000000004
});

test('gridFromAxes refuses out-of-range, fractional whole-number, duplicate and oversized grids', () => {
  const faber = getStrategy('faber-sma');
  assert.throws(() => gridFromAxes(faber, [{ name: 'L', from: 1, to: 5, step: 1 }]), /between 2 and 24/);
  assert.throws(() => gridFromAxes(faber, [{ name: 'L', from: 2, to: 5, step: 0.5 }]), /whole numbers/);
  assert.throws(() => gridFromAxes(faber, [{ name: 'L', from: 5, to: 2, step: 1 }]), /must not be below/);
  assert.throws(() => gridFromAxes(faber, [{ name: 'L', from: 2, to: 5, step: 0 }]), /above zero/);
  assert.throws(() => gridFromAxes(faber, [{ name: 'X', from: 2, to: 5, step: 1 }]), /no parameter/);
  const xs = getStrategy('xs-momentum');
  assert.throws(() => gridFromAxes(xs, [{ name: 'J', from: 1, to: 2, step: 1 }, { name: 'J', from: 1, to: 2, step: 1 }]), /only once/);
  // 12 × 12 = 144 > MAX_VARIANTS
  assert.ok(MAX_VARIANTS < 144);
  assert.throws(() => gridFromAxes(xs, [{ name: 'J', from: 1, to: 12, step: 1 }, { name: 'K', from: 1, to: 12, step: 1 }]), /at most/);
});

test('chooseS: largest even S with at least 6 months per block, else null', () => {
  assert.equal(chooseS(600), 16);
  assert.equal(chooseS(600, 20), 20);
  assert.equal(chooseS(95), 14);   // 95/16 = 5.9 → 14 blocks of 6
  assert.equal(chooseS(12), 2);
  assert.equal(chooseS(11), null);
  assert.equal(chooseS(600, 15), 14); // odd preference rounds down
});

test('ledger: a configuration run twice counts once; other settings on the same months add to N', () => {
  const ledger = createLedger();
  const costs = COST_PRESETS.realistic;
  const a = runLab(ds, { strategyId: 'faber-sma', paramSets: [{ L: 8 }, { L: 10 }], costs, ledger });
  assert.equal(a.dsr.N, 2);
  const b = runLab(ds, { strategyId: 'faber-sma', paramSets: [{ L: 10 }, { L: 12 }], costs, ledger });
  assert.equal(b.dsr.N, 3, 'L = 10 is not counted twice');
  assert.equal(b.family, a.family);
  const c = runLab(ds, { strategyId: 'faber-sma', paramSets: [{ L: 10 }], costs: COST_PRESETS.naive, ledger });
  assert.equal(c.dsr.N, 4, 'other costs are another configuration');
  assert.notEqual(configKey('faber-sma', { L: 10 }, COST_PRESETS.naive), configKey('faber-sma', { L: 10 }, COST_PRESETS.realistic));
  const d = runLab(ds, { strategyId: 'faber-sma', paramSets: [{ L: 10 }, { L: 12 }], costs, ledger, start: '2001-07', end: '2012-12' });
  assert.notEqual(d.family, a.family, 'other months are another family');
  assert.equal(d.dsr.N, 2);
});

test('checks are on by default; switching one off gives an "unchecked" verdict, never a pass', () => {
  const costs = COST_PRESETS.realistic;
  const params = gridFromAxes(getStrategy('faber-sma'), [{ name: 'L', from: 2, to: 24, step: 1 }]);
  const on = runLab(ds, { strategyId: 'faber-sma', paramSets: params, costs });
  assert.deepEqual(on.checks, { pbo: true, deflated: true });
  assert.equal(on.pbo.status, 'ok');
  assert.equal(on.dsr.status, 'ok');
  const off = runLab(ds, { strategyId: 'faber-sma', paramSets: params, costs, checks: { deflated: false } });
  assert.equal(off.dsr.status, 'off');
  assert.equal(off.verdict.level, 'unchecked');
  assert.match(off.verdict.reasons[0], /deflated Sharpe ratio/);
});

test('verdict rule: pass only when PBO < 0.5 AND DSR > 0.95', () => {
  const ok = (pbo, dsr) => labVerdict({ status: 'ok', pbo }, { status: 'ok', dsr, N: 10 }).level;
  assert.equal(ok(0.2, 0.96), 'pass');
  assert.equal(ok(0.5, 0.99), 'fail');
  assert.equal(ok(0.1, 0.95), 'fail');
  assert.equal(labVerdict({ status: 'single' }, { status: 'single', N: 1 }).level, 'insufficient');
  assert.equal(labVerdict({ status: 'too-short', T: 10 }, { status: 'ok', dsr: 0.99, N: 5 }).level, 'insufficient');
  assert.equal(typeof BASE_RATE, 'string');
});

test('JS lab == Python reference lab_run on the crosscheck dataset (1e-9)', () => {
  const exp = loadJson(path.join(FIXTURES, 'expected-lab.json'));
  assert.ok(exp.cases.length >= 4);
  for (const c of exp.cases) {
    const cfg = c.config;
    const r = runLab(ds, { strategyId: cfg.id, paramSets: cfg.params, costs: COST_PRESETS[cfg.costs], S: cfg.S, trials: cfg.trials });
    const name = cfg.name;
    assert.equal(r.T, c.T, `${name}: T`);
    assert.equal(r.N, c.N, `${name}: N`);
    assert.equal(r.best, c.best, `${name}: best`);
    assertArrayClose(r.rows.map(x => x.sharpe), c.sharpe, `${name}: Sharpe`, TOL);
    assert.equal(r.pbo.status, c.pbo.status, `${name}: PBO status`);
    if (c.pbo.status === 'ok') {
      assert.equal(r.pbo.S, c.pbo.S, `${name}: S`);
      assert.equal(r.pbo.combinations, c.pbo.combinations, `${name}: combinations`);
      assertClose(r.pbo.pbo, c.pbo.pbo, `${name}: PBO`, TOL);
      assertClose(r.pbo.probLoss, c.pbo.probLoss, `${name}: prob. of loss`, TOL);
      assertClose(r.pbo.degradation.slope, c.pbo.slope, `${name}: slope`, TOL);
      assertClose(r.pbo.degradation.r2, c.pbo.r2, `${name}: R²`, TOL);
      assertArrayClose(r.pbo.lambdas, c.pbo.lambdas, `${name}: λ`, TOL);
    }
    assert.equal(r.dsr.status, c.dsr.status, `${name}: DSR status`);
    if (c.dsr.status === 'ok') {
      assert.equal(r.dsr.N, c.dsr.N, `${name}: N trials`);
      assertClose(r.dsr.dsr, c.dsr.dsr, `${name}: DSR`, TOL);
      assertClose(r.dsr.sr0, c.dsr.sr0, `${name}: SR0`, TOL);
      assertClose(r.dsr.V, c.dsr.V, `${name}: V`, TOL);
    }
    assert.equal(r.verdict.level, c.verdict, `${name}: verdict`);
  }
});
