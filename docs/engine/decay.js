// Publication decay: does a strategy's edge shrink after its paper came out?
// Spec: docs/research/INFORMATION_DIFFUSION.md §4. Cross-checked against tests/python/reference.py to 1e-9.
//
// McLean & Pontiff (2016) compare returns in the original sample, after it but before publication, and after
// publication, with dummies in one regression. We do the same on any return series the engine produces.
// Nothing here is a recommendation. History is a base rate, not a forecast.
import { mean, std, olsNeweyWest } from './mathx.js';
import { MIN_PERIOD_MONTHS } from './diffusion.js';

/**
 * Publication of each strategy's primary paper. `year` must equal docs/data/citations.json (tested).
 * `sampleEnd` (last month of the paper's own sample) stays null until it is read in the paper itself:
 * without it the split is simply before / after publication.
 * Benchmarks (buy-and-hold, 1/N) and our own constructions (inverse volatility) have no publication.
 * Mean-variance is omitted: Markowitz (1952) predates every dataset we load, so there is no "before".
 */
export const PUBLICATIONS = Object.freeze({
  'faber-sma': { key: 'faber2007tactical', year: 2007, sampleEnd: null },
  tsmom: { key: 'moskowitz2012tsmom', year: 2012, sampleEnd: null },
  'xs-momentum': { key: 'jegadeesh1993winners', year: 1993, sampleEnd: null },
  'st-reversal': { key: 'jegadeesh1990predictable', year: 1990, sampleEnd: null },
  'ggr-pairs': { key: 'gatev2006pairs', year: 2006, sampleEnd: null },
});

export const DECAY_SOURCES = Object.freeze([
  { key: 'mclean2016academic', where: 'In-sample / post-sample / post-publication dummies; average decay across 97 predictors (CFA Institute digest)', level: 'secondary' },
  { key: 'newey1987hac', where: 'HAC standard errors', level: 'paper' },
]);

/** First month counted as post-publication: January after the publication year (our choice: we store no month). */
export function postPublicationStart(year) {
  return `${String(year + 1).padStart(4, '0')}-01`;
}

function windowStats(dates, y, id, idx) {
  const rec = { id, T: idx.length, first: idx.length ? dates[idx[0]] : null, last: idx.length ? dates[idx[idx.length - 1]] : null };
  if (idx.length < MIN_PERIOD_MONTHS) return { ...rec, available: false, reason: `Only ${idx.length} months; at least ${MIN_PERIOD_MONTHS} are needed.` };
  const v = idx.map(i => y[i]);
  const r = olsNeweyWest(v, []);
  return { ...rec, available: true, mean: r.beta[0], annMean: 12 * r.beta[0], annSharpe: mean(v) / std(v) * Math.sqrt(12), se: r.se[0], t: r.t[0] };
}

/**
 * @param {string[]} dates  'YYYY-MM', one per return
 * @param {number[]} y      monthly (excess) returns
 * @param {{publishedYear: number, sampleEnd?: string|null}} options
 */
export function publicationSplit(dates, y, { publishedYear, sampleEnd = null }) {
  if (dates.length !== y.length) throw new Error('publicationSplit: dates and returns differ in length.');
  if (y.some(v => !Number.isFinite(v))) throw new Error('publicationSplit: returns contain a missing value.');
  const pub = postPublicationStart(publishedYear);
  const all = dates.map((_, i) => i);
  const post = all.filter(i => dates[i] >= pub);
  const windows = [windowStats(dates, y, 'full', all)];
  let groups;
  if (sampleEnd) {
    const ins = all.filter(i => dates[i] <= sampleEnd);
    const mid = all.filter(i => dates[i] > sampleEnd && dates[i] < pub);
    windows.push(windowStats(dates, y, 'in-sample', ins), windowStats(dates, y, 'post-sample-pre-publication', mid));
    groups = [ins, mid, post];
  } else {
    const pre = all.filter(i => dates[i] < pub);
    windows.push(windowStats(dates, y, 'pre-publication', pre));
    groups = [pre, post];
  }
  windows.push(windowStats(dates, y, 'post-publication', post));

  let regression;
  if (!groups.every(g => g.length >= MIN_PERIOD_MONTHS)) {
    regression = { available: false, note: `Every regime needs at least ${MIN_PERIOD_MONTHS} months.` };
  } else {
    const X = [], terms = ['const'];
    if (sampleEnd) { X.push(dates.map(d => (d > sampleEnd && d < pub ? 1 : 0))); terms.push('postSample'); }
    X.push(dates.map(d => (d >= pub ? 1 : 0))); terms.push('postPublication');
    const r = olsNeweyWest(y, X);
    const a = r.beta[0], b = r.beta[r.beta.length - 1];
    regression = {
      available: true, terms, beta: r.beta, t: r.t, lags: r.lags,
      relativeChange: a > 0 ? b / a : null,
      note: a > 0
        ? 'relativeChange = post-publication coefficient ÷ pre-publication mean (−0.58 would match the McLean–Pontiff average).'
        : 'The pre-publication mean is not positive, so a relative change is not meaningful and is withheld.',
    };
  }
  return { postPublicationStart: pub, windows, regression, notes: 'Uses the return series it is given (net of costs when given a run\'s excessNet). History is a base rate, not a forecast.' };
}
