// Publication decay (docs/research/INFORMATION_DIFFUSION.md §4): does a strategy's edge shrink after its paper?
// JavaScript engine vs the independent Python reference, plus known answers and metadata checks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

import { publicationSplit, PUBLICATIONS, postPublicationStart } from '../../docs/engine/decay.js';
import { STRATEGIES } from '../../docs/engine/strategies/index.js';
import { compare, COST_PRESETS } from '../../docs/engine/runner.js';
import { FIXTURES, loadJson, assertClose, assertArrayClose } from './helpers.mjs';

const ds = loadJson(path.join(FIXTURES, 'decay-dataset.json'));
const exp = loadJson(path.join(FIXTURES, 'expected-decay.json'));
const WIN = ['T', 'mean', 'annMean', 'annSharpe', 'se', 't'];

test('publication split matches the Python reference to 1e-9', () => {
  for (const c of ds.cases) {
    const js = publicationSplit(ds.dates, ds.series[c.series], c.options);
    const e = exp.cases[c.name];
    assert.deepEqual(js.windows.map(w => [w.id, w.first, w.last, w.available]), e.windows.map(w => [w.id, w.first, w.last, w.available]), c.name);
    js.windows.forEach((w, i) => { if (w.available) for (const k of WIN) assertClose(w[k], e.windows[i][k], `${c.name}.${w.id}.${k}`); });
    assert.equal(js.regression.available, e.regression.available, `${c.name} regression`);
    if (e.regression.available) {
      assert.deepEqual(js.regression.terms, e.regression.terms);
      assertArrayClose(js.regression.beta, e.regression.beta, `${c.name}.beta`);
      assertArrayClose(js.regression.t, e.regression.t, `${c.name}.t`);
      assert.equal(js.regression.lags, e.regression.lags);
      assertClose(js.regression.relativeChange ?? NaN, e.regression.relativeChange ?? NaN, `${c.name}.relativeChange`);
    }
  }
});

test('post-publication starts in January of the year after the citation year (our conservative choice)', () => {
  assert.equal(postPublicationStart(1993), '1994-01');
});

test('a planted 75% decay is recovered by the dummy regression', () => {
  const r = publicationSplit(ds.dates, ds.series.planted, { publishedYear: 1995, sampleEnd: '1989-12' });
  assert.ok(Math.abs(r.regression.relativeChange - (-0.75)) < 0.25, `relative change ${r.regression.relativeChange}`);
});

test('relative change is withheld when the pre-publication mean is not positive', () => {
  const neg = ds.series.planted.map(x => -x);
  const r = publicationSplit(ds.dates, neg, { publishedYear: 1995 });
  assert.equal(r.regression.relativeChange, null);
  assert.match(r.regression.note, /not positive/);
});

test('publication metadata: every entry names a real strategy and its year equals citations.json', () => {
  const cites = new Map(loadJson('docs/data/citations.json').map(c => [c.key, c]));
  const ids = new Set(STRATEGIES.map(s => s.id));
  for (const [id, p] of Object.entries(PUBLICATIONS)) {
    assert.ok(ids.has(id), `${id} is a strategy`);
    assert.equal(p.year, cites.get(p.key)?.year, `${id}: year of ${p.key}`);
    assert.ok(STRATEGIES.find(s => s.id === id).sources.some(s => s.key === p.key), `${id} cites ${p.key}`);
    assert.equal(p.sampleEnd ?? null, null, `${id}: no in-sample end is used until one is verified from the paper`);
  }
  assert.ok(!('buy-hold-market' in PUBLICATIONS) && !('equal-weight' in PUBLICATIONS), 'benchmarks have no publication');
});

test('runs on engine output (crosscheck fixture, realistic costs)', () => {
  const cds = loadJson(path.join(FIXTURES, 'crosscheck-dataset.json'));
  const res = compare(cds, [{ id: 'xs-momentum', params: {} }], { costs: COST_PRESETS.realistic });
  const run = res.runs[0];
  const r = publicationSplit(run.dates, run.excessNet, { publishedYear: PUBLICATIONS['xs-momentum'].year });
  assert.equal(r.windows.reduce((s, w) => s + (w.id === 'full' ? 0 : w.T), 0), run.dates.length);
});
