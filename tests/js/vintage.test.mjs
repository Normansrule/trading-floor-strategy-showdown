// Point-in-time data, freshness and read outcomes (docs/engine/data/vintage.js), the groundwork for the G5 macro board.
// All data here are SYNTHETIC records shaped like ALFRED vintages (realtime_start / realtime_end); no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { asOfSeries, firstRelease, latestRelease, revisionStats, contentAge, combineReads, VintageError } from '../../docs/engine/data/vintage.js';

// A monthly series for Jan..Mar 2020, published with a lag and later revised (dates are 'YYYY-MM-DD').
const V = [
  { date: '2020-01-01', value: 1.0, realtimeStart: '2020-02-07', realtimeEnd: '2020-03-05' },
  { date: '2020-01-01', value: 1.2, realtimeStart: '2020-03-06', realtimeEnd: '9999-12-31' },
  { date: '2020-02-01', value: 2.0, realtimeStart: '2020-03-06', realtimeEnd: '2020-04-02' },
  { date: '2020-02-01', value: 1.7, realtimeStart: '2020-04-03', realtimeEnd: '9999-12-31' },
  { date: '2020-03-01', value: 3.0, realtimeStart: '2020-04-03', realtimeEnd: '9999-12-31' },
];

test('asOfSeries returns only what was published on that day, with the value then current', () => {
  assert.deepEqual(asOfSeries(V, '2020-02-06'), []);
  assert.deepEqual(asOfSeries(V, '2020-02-07').map(o => [o.date, o.value]), [['2020-01-01', 1.0]]);
  assert.deepEqual(asOfSeries(V, '2020-03-06').map(o => [o.date, o.value]), [['2020-01-01', 1.2], ['2020-02-01', 2.0]]);
  assert.deepEqual(asOfSeries(V, '2021-01-01').map(o => [o.date, o.value]), [['2020-01-01', 1.2], ['2020-02-01', 1.7], ['2020-03-01', 3.0]]);
});

test('first and latest releases differ where the series was revised', () => {
  assert.deepEqual(firstRelease(V).map(o => o.value), [1.0, 2.0, 3.0]);
  assert.deepEqual(latestRelease(V).map(o => o.value), [1.2, 1.7, 3.0]);
  assert.deepEqual(firstRelease(V).map(o => o.knownFrom), ['2020-02-07', '2020-03-06', '2020-04-03']);
});

test('revision statistics: mean and largest absolute revision, share of revised observations', () => {
  const r = revisionStats(V);
  assert.equal(r.n, 3);
  assert.equal(r.revised, 2);
  assert.ok(Math.abs(r.meanAbs - (0.2 + 0.3 + 0) / 3) < 1e-12);
  assert.ok(Math.abs(r.maxAbs - 0.3) < 1e-12);
});

test('invalid input is refused with a reason, never guessed', () => {
  assert.throws(() => asOfSeries(V, '2020-13-01'), e => e instanceof VintageError && e.code === 'invalid_as_of');
  const overlap = [...V, { date: '2020-01-01', value: 9, realtimeStart: '2020-03-01', realtimeEnd: '2020-03-10' }];
  assert.throws(() => asOfSeries(overlap, '2020-03-07'), e => e.code === 'overlapping_vintages');
  assert.throws(() => asOfSeries([{ date: '2020-01-01', value: 1, realtimeStart: '2020-02-02', realtimeEnd: '2020-02-01' }], '2020-03-01'), e => e.code === 'bad_vintage');
});

test('content age: each source dated by its newest observation; the combined age is the OLDEST source', () => {
  const now = '2020-06-30';
  const r = contentAge([
    { id: 'fast', newest: '2020-06-29', budgetDays: 5 },
    { id: 'slow', newest: '2020-04-01', budgetDays: 45 },
    { id: 'undated', newest: null, budgetDays: 10 },
  ], now);
  assert.deepEqual(r.sources.map(s => [s.id, s.ageDays, s.status]), [['fast', 1, 'fresh'], ['slow', 90, 'stale'], ['undated', null, 'undatable']]);
  assert.equal(r.oldest.id, 'slow', 'a living source must not hide a dead one');
  assert.equal(r.status, 'stale');
});

test('content age never invents a date: all undatable gives no age and status undatable', () => {
  const r = contentAge([{ id: 'a', newest: null, budgetDays: 3 }], '2020-01-10');
  assert.equal(r.oldest, null);
  assert.equal(r.status, 'undatable');
});

test('read outcomes: a failure makes the combined read abstain; a miss is a real empty state', () => {
  assert.deepEqual(combineReads([{ id: 'a', kind: 'hit', value: 1 }, { id: 'b', kind: 'miss' }]), { kind: 'ok', values: { a: 1, b: null }, failed: [] });
  const f = combineReads([{ id: 'a', kind: 'hit', value: 1 }, { id: 'b', kind: 'failure', error: 'timeout' }]);
  assert.equal(f.kind, 'abstain');
  assert.deepEqual(f.failed, [{ id: 'b', error: 'timeout' }]);
  assert.equal(f.values, undefined, 'no partial answer is handed on after a failure');
  assert.throws(() => combineReads([{ id: 'a', kind: 'maybe' }]), /hit, miss or failure/);
});

test('look-ahead: a rule run on latest (revised) data can differ from the same rule on data as known at the time', () => {
  // Signal on each release day: is the latest known value above 1.5? Revised data flip the February answer.
  const asKnown = ['2020-03-06', '2020-04-03'].map(d => asOfSeries(V, d).at(-1).value > 1.5);
  const revised = latestRelease(V).slice(1).map(o => o.value > 1.5);
  assert.deepEqual(asKnown, [true, true]);
  assert.deepEqual(revised, [true, true]);
  const jan = [asOfSeries(V, '2020-02-07')[0].value > 1.1, latestRelease(V)[0].value > 1.1];
  assert.deepEqual(jan, [false, true], 'the revised January value would have signalled before anyone could know it');
});
