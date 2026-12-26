// Desk Brief v1 (docs/BRIEF_SPEC.md): numbers vs the independent Python reference to 1e-9, plus the wording rules
// (impersonal, every sentence linked to numbers and a citation, no advice words, the closing line on every section).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

import { briefNumbers, buildBrief, sentenceText, bannedWordsIn, quantile7, quintileCuts, quintileOf, formatNumber,
  NUMBER_DEFS, CLOSING, MIN_MONTHS } from '../../docs/engine/brief.js';
import { makeSyntheticDataset } from '../../docs/engine/data/loaders.js';
import { FIXTURES, loadJson, assertClose } from './helpers.mjs';

const ds = loadJson(path.join(FIXTURES, 'brief-dataset.json'));
const exp = loadJson(path.join(FIXTURES, 'expected-brief.json'));
const citations = new Set(loadJson('docs/data/citations.json').map(c => c.key));

const seriesFor = c => ({ dates: ds.dates, ret: ds.series[c.ret], cash: ds.series[c.cash], cape: c.cape ? ds.series[c.cape] : null });

test('brief numbers match the Python reference to 1e-9 (every id, every case)', () => {
  for (const c of ds.cases) {
    const js = briefNumbers(seriesFor(c));
    const e = exp.cases[c.name];
    assert.equal(js.asOf, e.asOf, `${c.name} asOf`);
    assert.equal(js.valuationAsOf, e.valuationAsOf, `${c.name} valuationAsOf`);
    assert.deepEqual(Object.keys(js.numbers).sort(), Object.keys(e.numbers).sort(), `${c.name} ids`);
    for (const [k, v] of Object.entries(e.numbers)) {
      if (v === null) assert.equal(js.numbers[k], null, `${c.name}.${k} null`);
      else assertClose(js.numbers[k], v, `${c.name}.${k}`);
    }
  }
});

test('the fixture cases cover both trend states, both momentum signs and missing CAPE', () => {
  const nums = ds.cases.map(c => exp.cases[c.name].numbers);
  assert.ok(nums.some(n => n['trend.above'] === 1) && nums.some(n => n['trend.above'] === 0));
  assert.ok(nums.some(n => n['mom.positive'] === 1) && nums.some(n => n['mom.positive'] === 0));
  assert.ok(nums.some(n => !('val.cape' in n)));
});

test('an empty comparison group gives nulls and a sentence that says so', () => {
  const n = 300; // CAPE rises every month: the latest is in the highest fifth, and no month there has ten later years
  const s = { dates: Array.from({ length: n }, (_, i) => `${2000 + Math.floor(i / 12)}-${String(i % 12 + 1).padStart(2, '0')}`),
    ret: Array.from({ length: n }, (_, i) => 0.01 * Math.sin(i)), cash: new Array(n).fill(0), cape: Array.from({ length: n }, (_, i) => 10 + i / 10) };
  const b = buildBrief(s, {});
  assert.equal(b.numbers['val.bucket'], 4);
  assert.equal(b.numbers['val.nSame'], 0);
  assert.equal(b.numbers['val.medSame'], null);
  const text = b.sections[0].sentences.map(x => sentenceText(x, b.numbers)).join(' ');
  assert.match(text, /no history to compare/);
  assert.doesNotMatch(text, /n\/a/);
});

test('type-7 quantiles and fifths: known answers', () => {
  assert.equal(quantile7([1, 2, 3, 4], 0.5), 2.5);
  assert.equal(quantile7([10], 0.9), 10);
  assertClose(quantile7([0, 10], 0.1), 1);
  const cuts = quintileCuts([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.deepEqual(cuts.map(x => +x.toFixed(12)), [2.8, 4.6, 6.4, 8.2]);
  assert.equal(quintileOf(1, cuts), 0);
  assert.equal(quintileOf(4.6, cuts), 1, 'a value equal to a cut stays in the lower fifth');
  assert.equal(quintileOf(10, cuts), 4);
});

test('a hand-checkable series: constant 1% a month with zero cash', () => {
  const n = 300;
  const s = { dates: Array.from({ length: n }, (_, i) => `${2000 + Math.floor(i / 12)}-${String(i % 12 + 1).padStart(2, '0')}`), ret: new Array(n).fill(0.01), cash: new Array(n).fill(0) };
  const N = briefNumbers(s).numbers;
  assertClose(N['mom.r12'], 1.01 ** 12 - 1);
  assert.equal(N['trend.above'], 1);
  assert.equal(N['trend.shareAbove'], 1);
  assert.equal(N['trend.nOther'], 0);
  assert.equal(N['trend.meanOther'], null);
  assertClose(N['trend.meanSame'], 0.01);
  const sma = Array.from({ length: 10 }, (_, k) => 1.01 ** (n - k)).reduce((a, b) => a + b) / 10;
  assertClose(N['trend.gap'], 1.01 ** n / sma - 1);
  assertClose(N['vol.now'], 0, { abs: 1e-15 });
});

test('fewer than the minimum months is refused, not silently summarised', () => {
  const s = { dates: new Array(MIN_MONTHS - 1).fill('2000-01'), ret: new Array(MIN_MONTHS - 1).fill(0), cash: new Array(MIN_MONTHS - 1).fill(0) };
  assert.throws(() => briefNumbers(s), /at least 240 months/);
});

function allBriefs() {
  const syn = makeSyntheticDataset(7);
  return [
    ...ds.cases.map(c => buildBrief(seriesFor(c), { title: c.name, priceType: c.name === 'with-cape' ? 'monthly average' : 'month-end', synthetic: true })),
    buildBrief({ dates: syn.dates, ret: syn.market, cash: syn.rf, cape: null }, { title: 'synthetic', synthetic: true, priceType: 'synthetic' }),
  ];
}

test('every section has the four topics in order and ends with the closing line', () => {
  for (const b of allBriefs()) {
    assert.deepEqual(b.sections.map(s => s.id), ['valuation', 'trend', 'momentum', 'volatility']);
    for (const s of b.sections) assert.equal(s.closing, CLOSING);
  }
  assert.equal(CLOSING, 'History is a base rate, not a forecast.');
});

test('every sentence links to known numbers and at least one citation that exists in citations.json', () => {
  for (const b of allBriefs()) {
    for (const s of b.sections) {
      for (const sent of s.sentences) {
        const text = sentenceText(sent, b.numbers);
        assert.ok(sent.cites.length >= 1, `no citation: ${text}`);
        for (const k of sent.cites) assert.ok(citations.has(k), `unknown citation ${k}`);
        for (const id of sent.nums) {
          assert.ok(id in NUMBER_DEFS, `undefined number id ${id}`);
          assert.ok(id in b.numbers, `number ${id} not computed`);
        }
        assert.ok(!/n\/a|NaN|undefined|null/.test(text), `unformatted value in: ${text}`);
      }
      // every topic section with data states numbers in all but its caveat sentences
      if (!s.unavailable) assert.ok(s.sentences.filter(x => x.nums.length > 0).length >= s.sentences.length - 1, `${s.id}: too many sentences without numbers`);
    }
  }
});

test('no sentence uses a word of advice or prediction', () => {
  for (const b of allBriefs()) for (const s of b.sections) for (const sent of s.sentences) {
    const text = sentenceText(sent, b.numbers);
    assert.deepEqual(bannedWordsIn(text), [], text);
  }
  assert.deepEqual(bannedWordsIn('You should buy now'), ['buy', 'should']);
});

test('impersonal: the same data give byte-identical briefs, and nothing else is an input', () => {
  const c = ds.cases[0];
  const a = JSON.stringify(buildBrief(seriesFor(c), { title: 't', priceType: 'month-end' }));
  const b = JSON.stringify(buildBrief(structuredClone(seriesFor(c)), { title: 't', priceType: 'month-end' }));
  assert.equal(a, b);
  assert.equal(buildBrief.length, 1, 'buildBrief(series, dataset) takes the data only; dataset only labels it');
});

test('numbers table formatting', () => {
  assert.equal(formatNumber('mom.r12', -0.1234), '−12.3%');
  assert.equal(formatNumber('val.bucket', 4), 'highest fifth');
  assert.equal(formatNumber('trend.nMonths', 1479), '1,479');
  assert.equal(formatNumber('vol.corr', 0.5059), '0.51');
  assert.equal(formatNumber('trend.meanOther', null), 'n/a');
});
