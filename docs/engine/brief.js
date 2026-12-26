// Desk Brief v1: an impersonal, rule-written summary of where one market series stands today against its own
// history, in four sections (valuation, trend, momentum, volatility).
// Spec: docs/BRIEF_SPEC.md. Every number is computed by briefNumbers() and cross-checked against the independent
// Python reference (tests/python/reference.py, brief_numbers) to 1e-9.
//
// Rules the code enforces (tested in tests/js/brief.test.mjs):
//   • the text is a pure function of the data: no user input, account, position or preference reaches it, so the
//     brief is identical for every reader of the same data;
//   • every sentence names the numbers it states (ids into `numbers`) and at least one citation key;
//   • no sentence tells anyone to act or says what will happen (BANNED_WORDS);
//   • every section ends with CLOSING.
import { mean, std, correlation } from './mathx.js';

export const CLOSING = 'History is a base rate, not a forecast.';
export const MIN_MONTHS = 240;
export const SMA_MONTHS = 10; // Faber (2007/2013): 10-month simple moving average, checked monthly
export const LOOKBACK = 12; // Moskowitz, Ooi & Pedersen (2012): 12-month look-back
export const VOL_WINDOW = 12; // our choice: one year of monthly returns
export const VALUATION_HORIZON = 120; // our choice: ten years, the horizon Campbell & Shiller (1998) emphasise

/** Words that would turn a description into advice or a prediction. Matched case-insensitively as whole words. */
export const BANNED_WORDS = ['buy', 'sell', 'should', 'recommend', 'recommends', 'recommended', 'will', 'expect', 'expected',
  'likely', 'unlikely', 'bullish', 'bearish', 'overvalued', 'undervalued', 'cheap', 'expensive', 'predict', 'predicts',
  'forecast', 'target', 'opportunity', 'must', 'avoid', 'safe'];

/** Linear-interpolation quantile (Hyndman & Fan type 7, numpy's default) of a non-empty array. */
export function quantile7(xs, p) {
  const s = Float64Array.from(xs).sort();
  const hh = (s.length - 1) * p;
  const lo = Math.floor(hh);
  return lo + 1 < s.length ? s[lo] + (hh - lo) * (s[lo + 1] - s[lo]) : s[lo];
}

/** Fifth of a distribution: number of quintile cuts (type 7 at 0.2, 0.4, 0.6, 0.8) strictly below x (0..4). */
export function quintileCuts(xs) { return [0.2, 0.4, 0.6, 0.8].map(p => quantile7(xs, p)); }
export function quintileOf(x, cuts) { return cuts.filter(c => x > c).length; }

const shareAtOrBelow = (xs, x) => xs.filter(v => v <= x).length / xs.length;
const sharePositive = xs => (xs.length ? xs.filter(v => v > 0).length / xs.length : null);
const med = xs => (xs.length ? quantile7(xs, 0.5) : null);
const q = (xs, p) => (xs.length ? quantile7(xs, p) : null);
const avg = xs => (xs.length ? mean(xs) : null);
/** Compounded growth of 1 over months a..b inclusive, net of cash when `cash` is given. */
function growth(ret, cash, a, b) {
  let g = 1;
  for (let s = a; s <= b; s++) g *= cash ? (1 + ret[s]) / (1 + cash[s]) : 1 + ret[s];
  return g;
}

/**
 * All the numbers in the brief. series: { dates, ret, cash, cape? } with ret[t] the total return from month t−1 to t
 * (no nulls) and cash[t] the cash return over the same month (0 when the data have none).
 * Returns { asOf, valuationAsOf, numbers } where numbers maps id → number (or null when a group is empty).
 */
export function briefNumbers(series) {
  const { dates, ret, cash } = series;
  const n = ret.length;
  if (n < MIN_MONTHS) throw new Error(`The brief needs at least ${MIN_MONTHS} months; this series has ${n}.`);
  if (cash.length !== n || dates.length !== n) throw new Error('dates, ret and cash must have the same length.');
  if (ret.some(r => !Number.isFinite(r) || r <= -1) || cash.some(r => !Number.isFinite(r))) throw new Error('Returns must be finite and above −100%.');
  const T = n - 1;
  const N = {};

  // ---- Trend: total-return index vs its 10-month simple moving average (Faber) ----
  const idx = []; let lvl = 1;
  for (let t = 0; t < n; t++) { lvl *= 1 + ret[t]; idx.push(lvl); }
  const above = [];
  for (let t = SMA_MONTHS - 1; t < n; t++) {
    const sma = mean(idx.slice(t - SMA_MONTHS + 1, t + 1));
    above[t] = idx[t] > sma;
    if (t === T) N['trend.gap'] = idx[T] / sma - 1;
  }
  N['trend.above'] = above[T] ? 1 : 0;
  const trendMonths = above.slice(SMA_MONTHS - 1);
  N['trend.nMonths'] = trendMonths.length;
  N['trend.shareAbove'] = trendMonths.filter(Boolean).length / trendMonths.length;
  const tSame = [], tOther = [];
  for (let t = SMA_MONTHS - 1; t < T; t++) (above[t] === above[T] ? tSame : tOther).push(ret[t + 1] - cash[t + 1]);
  Object.assign(N, {
    'trend.nSame': tSame.length, 'trend.meanSame': avg(tSame), 'trend.posSame': sharePositive(tSame),
    'trend.nOther': tOther.length, 'trend.meanOther': avg(tOther), 'trend.posOther': sharePositive(tOther),
  });

  // ---- Momentum: 12-month return over cash (Moskowitz, Ooi & Pedersen) ----
  const L = LOOKBACK;
  const m12 = t => growth(ret, cash, t - L + 1, t) - 1;
  N['mom.r12'] = m12(T);
  const posNow = N['mom.r12'] > 0;
  N['mom.positive'] = posNow ? 1 : 0;
  const mSame = [], mOther = [];
  for (let t = L - 1; t <= T - L; t++) ((m12(t) > 0) === posNow ? mSame : mOther).push(growth(ret, cash, t + 1, t + L) - 1);
  Object.assign(N, {
    'mom.nSame': mSame.length, 'mom.medSame': med(mSame), 'mom.posSame': sharePositive(mSame), 'mom.indepSame': Math.floor(mSame.length / L),
    'mom.nOther': mOther.length, 'mom.medOther': med(mOther), 'mom.posOther': sharePositive(mOther),
  });

  // ---- Volatility: annualized standard deviation of the last 12 monthly returns ----
  const W = VOL_WINDOW;
  const vol = t => std(ret.slice(t - W + 1, t + 1)) * Math.sqrt(12);
  const vAll = []; for (let t = W - 1; t <= T; t++) vAll.push(vol(t));
  const vNow = vAll[vAll.length - 1];
  const vCuts = quintileCuts(vAll);
  const vBucket = quintileOf(vNow, vCuts);
  const vSame = [], vFwdAll = [], vPairsNow = [];
  for (let t = W - 1; t <= T - W; t++) {
    const now = vol(t), next = vol(t + W);
    vFwdAll.push(next); vPairsNow.push(now);
    if (quintileOf(now, vCuts) === vBucket) vSame.push(next);
  }
  Object.assign(N, {
    'vol.now': vNow, 'vol.pct': shareAtOrBelow(vAll, vNow), 'vol.nReadings': vAll.length, 'vol.bucket': vBucket,
    'vol.nSame': vSame.length, 'vol.medSame': med(vSame), 'vol.p10Same': q(vSame, 0.1), 'vol.p90Same': q(vSame, 0.9),
    'vol.medAll': med(vFwdAll), 'vol.nPairs': vPairsNow.length,
    'vol.corr': vPairsNow.length > 2 ? correlation(vPairsNow, vFwdAll) : null,
  });

  // ---- Valuation: CAPE (needs earnings data; only the Shiller set has them) ----
  let valuationAsOf = null;
  if (series.cape) {
    const cape = series.cape;
    let c = T; while (c >= 0 && !(cape[c] > 0)) c--;
    if (c >= 0) {
      valuationAsOf = dates[c];
      const valid = []; for (let t = 0; t <= T; t++) if (cape[t] > 0) valid.push(t);
      const vals = valid.map(t => cape[t]);
      const cuts = quintileCuts(vals);
      const b = quintileOf(cape[c], cuts);
      const H = VALUATION_HORIZON;
      const same = [], all = [];
      for (const t of valid) {
        if (t + H > T) continue;
        const ann = growth(ret, null, t + 1, t + H) ** (12 / H) - 1;
        all.push(ann);
        if (quintileOf(cape[t], cuts) === b) same.push(ann);
      }
      Object.assign(N, {
        'val.cape': cape[c], 'val.pct': shareAtOrBelow(vals, cape[c]), 'val.nValid': vals.length, 'val.bucket': b,
        'val.nSame': same.length, 'val.medSame': med(same), 'val.p10Same': q(same, 0.1), 'val.p90Same': q(same, 0.9), 'val.indepSame': Math.floor(same.length / H),
        'val.nAll': all.length, 'val.medAll': med(all), 'val.p10All': q(all, 0.1), 'val.p90All': q(all, 0.9),
      });
    }
  }
  return { asOf: dates[T], valuationAsOf, numbers: N };
}

/** What each number is, for the numbers table every sentence links to. kind: pct | num | int | share | flag | fifth. */
export const NUMBER_DEFS = Object.freeze({
  'val.cape': { kind: 'num', label: 'CAPE in the latest month with one', how: 'Real price ÷ average real earnings of the previous 10 years, as published in the data (PE10 column).' },
  'val.pct': { kind: 'share', label: 'Share of CAPE readings at or below it', how: 'Count of months with CAPE ≤ the latest value ÷ months with a CAPE.' },
  'val.nValid': { kind: 'int', label: 'Months with a CAPE', how: 'Months where the data give a positive CAPE.' },
  'val.bucket': { kind: 'fifth', label: 'Fifth of the CAPE range', how: 'Quintile cuts (type-7 quantiles at 20/40/60/80%) of every CAPE in the data, including later months.' },
  'val.nSame': { kind: 'int', label: 'Months in the same fifth with 10 later years', how: 'Months whose CAPE lies in the same fifth and that are followed by 120 months of returns.' },
  'val.medSame': { kind: 'pct', label: 'Median next-10-year annualized total return, same fifth', how: '(Π(1 + r) over the next 120 months)^(1/10) − 1, nominal, median over those months.' },
  'val.p10Same': { kind: 'pct', label: '10th percentile, same fifth', how: 'Type-7 quantile at 10%.' },
  'val.p90Same': { kind: 'pct', label: '90th percentile, same fifth', how: 'Type-7 quantile at 90%.' },
  'val.indepSame': { kind: 'int', label: 'Non-overlapping 10-year periods in that group', how: '⌊months ÷ 120⌋: the overlapping windows hold about this much independent history.' },
  'val.nAll': { kind: 'int', label: 'All months with a CAPE and 10 later years', how: 'As above, without the fifth condition.' },
  'val.medAll': { kind: 'pct', label: 'Median next-10-year annualized return, all months', how: 'Median over all those months.' },
  'val.p10All': { kind: 'pct', label: '10th percentile, all months', how: 'Type-7 quantile at 10%.' },
  'val.p90All': { kind: 'pct', label: '90th percentile, all months', how: 'Type-7 quantile at 90%.' },
  'trend.gap': { kind: 'pct', label: 'Total-return index vs its 10-month average', how: 'I_T ÷ mean(I_{T−9..T}) − 1, where I is the compounded total-return index.' },
  'trend.above': { kind: 'flag', label: 'Index above its 10-month average', how: '1 if I_T > its 10-month simple moving average, else 0.' },
  'trend.nMonths': { kind: 'int', label: 'Months with a full 10-month average', how: 'Every month from the 10th on.' },
  'trend.shareAbove': { kind: 'share', label: 'Share of those months above the average', how: 'Count above ÷ months with a full average.' },
  'trend.nSame': { kind: 'int', label: 'Earlier months in the same state', how: 'Months (not the latest) on the same side of the average as the latest month.' },
  'trend.meanSame': { kind: 'pct', label: 'Average next-month return over cash, same state', how: 'Mean of r_{t+1} − cash_{t+1}.' },
  'trend.posSame': { kind: 'share', label: 'Share positive, same state', how: 'Share of those next-month returns over cash above zero.' },
  'trend.nOther': { kind: 'int', label: 'Months in the other state', how: 'Months on the other side of the average.' },
  'trend.meanOther': { kind: 'pct', label: 'Average next-month return over cash, other state', how: 'Mean of r_{t+1} − cash_{t+1}.' },
  'trend.posOther': { kind: 'share', label: 'Share positive, other state', how: 'Share above zero.' },
  'mom.r12': { kind: 'pct', label: '12-month return over cash', how: 'Π(1 + r) ÷ Π(1 + cash) over the last 12 months − 1.' },
  'mom.positive': { kind: 'flag', label: '12-month return over cash above zero', how: '1 if above zero, else 0.' },
  'mom.nSame': { kind: 'int', label: 'Earlier months with the same sign and 12 later months', how: 'Months whose own 12-month return over cash had the same sign.' },
  'mom.medSame': { kind: 'pct', label: 'Median next-12-month return over cash, same sign', how: 'Type-7 median.' },
  'mom.posSame': { kind: 'share', label: 'Share positive, same sign', how: 'Share of next-12-month returns over cash above zero.' },
  'mom.indepSame': { kind: 'int', label: 'Non-overlapping years in that group', how: '⌊months ÷ 12⌋.' },
  'mom.nOther': { kind: 'int', label: 'Months with the other sign', how: 'As above, other sign.' },
  'mom.medOther': { kind: 'pct', label: 'Median next-12-month return over cash, other sign', how: 'Type-7 median.' },
  'mom.posOther': { kind: 'share', label: 'Share positive, other sign', how: 'Share above zero.' },
  'vol.now': { kind: 'pct', label: 'Volatility of the last 12 monthly returns, annualized', how: 'Sample standard deviation (n − 1) × √12.' },
  'vol.pct': { kind: 'share', label: 'Share of 12-month readings at or below it', how: 'Over every trailing 12-month window in the data.' },
  'vol.nReadings': { kind: 'int', label: 'Trailing 12-month readings', how: 'Every month from the 12th on.' },
  'vol.bucket': { kind: 'fifth', label: 'Fifth of the volatility range', how: 'Quintile cuts of every reading in the data, including later months.' },
  'vol.nSame': { kind: 'int', label: 'Months in the same fifth with 12 later months', how: 'Readings in the same fifth followed by a full 12 months.' },
  'vol.medSame': { kind: 'pct', label: 'Median volatility of the next 12 months, same fifth', how: 'Type-7 median of the following non-overlapping 12-month reading.' },
  'vol.p10Same': { kind: 'pct', label: '10th percentile, same fifth', how: 'Type-7 quantile at 10%.' },
  'vol.p90Same': { kind: 'pct', label: '90th percentile, same fifth', how: 'Type-7 quantile at 90%.' },
  'vol.medAll': { kind: 'pct', label: 'Median volatility of the next 12 months, all months', how: 'Type-7 median.' },
  'vol.corr': { kind: 'num', label: 'Correlation of one 12-month reading with the next', how: 'Pearson correlation of vol_t and vol_{t+12}.' },
  'vol.nPairs': { kind: 'int', label: 'Pairs in that correlation', how: 'Months with a reading and a following one.' },
});

const FIFTHS = ['lowest fifth', 'second fifth', 'middle fifth', 'fourth fifth', 'highest fifth'];

/** Format a number for the brief text. Pure; the page uses the same function so text and table agree. */
export function formatNumber(id, x) {
  if (x === null || x === undefined || Number.isNaN(x)) return 'n/a';
  const kind = NUMBER_DEFS[id]?.kind ?? 'num';
  const neg = s => s.replace(/^-/, '−');
  switch (kind) {
    case 'pct': return neg((x * 100).toFixed(1)) + '%';
    case 'share': return x > 0 && x < 0.005 ? 'under 1%' : x < 1 && x > 0.995 ? 'over 99%' : (x * 100).toFixed(0) + '%';
    case 'int': return Math.round(x).toLocaleString('en-US');
    case 'fifth': return FIFTHS[x];
    case 'flag': return x ? 'yes' : 'no';
    default: return neg(x.toFixed(2));
  }
}

/**
 * Turn the numbers into sentences. Each sentence: { parts, nums, cites } where parts is a list of strings and
 * { num: id } placeholders (the page renders each placeholder as a link to its row in the numbers table).
 * dataset: { title, synthetic, priceType } (only used for wording that depends on the data's construction).
 */
export function buildBrief(series, dataset = {}) {
  const { asOf, valuationAsOf, numbers: N } = briefNumbers(series);
  const S = (cites, ...parts) => ({ parts, cites, nums: parts.filter(p => typeof p === 'object').map(p => p.num) });
  const v = id => ({ num: id });
  const sections = [];

  // Valuation
  if (valuationAsOf) {
    const sents = [
      S(['campbell1998valuation', 'shiller_data'], `The cyclically adjusted price-to-earnings ratio (CAPE) for ${valuationAsOf} is `, v('val.cape'), '.'),
      S(['shiller_data'], v('val.pct'), ' of the ', v('val.nValid'), ' months with a CAPE in this data set had a value at or below it, which places it in the ', v('val.bucket'), ' of the full range.'),
    ];
    if (N['val.nSame'] > 0) {
      sents.push(S(['campbell1998valuation'], 'In the ', v('val.nSame'), ' months in that same fifth that have ten later years of data, the next ten years’ annualized total return had a median of ', v('val.medSame'),
        ', with 10th and 90th percentiles of ', v('val.p10Same'), ' and ', v('val.p90Same'), '.'));
      sents.push(S(['campbell1998valuation'], 'Those windows overlap: together they hold the equivalent of only ', v('val.indepSame'), N['val.indepSame'] === 1 ? ' non-overlapping ten-year period' : ' non-overlapping ten-year periods', ', so this range rests on little independent history.'));
    } else {
      sents.push(S(['campbell1998valuation'], 'None of the ', v('val.nAll'), ' months with ten later years of data had a CAPE in that same fifth, so there is no history to compare.'));
    }
    sents.push(S(['campbell1998valuation'], 'Across all ', v('val.nAll'), ' months with ten later years, the median was ', v('val.medAll'), ' (10th to 90th percentile ', v('val.p10All'), ' to ', v('val.p90All'), ').'));
    sents.push(S(['shiller_data'], 'The fifths are cut from the whole sample, later months included, and earnings for the latest months are interpolated, so this is a description of the record, not a rule anyone could have followed in real time.'));
    sections.push({ id: 'valuation', title: 'Valuation', sentences: sents, closing: CLOSING });
  } else {
    sections.push({ id: 'valuation', title: 'Valuation', unavailable: true,
      sentences: [S(['campbell1998valuation'], 'This data set has no earnings series, so no valuation figure is shown. The S&P Composite (Shiller) data set has one.')], closing: CLOSING });
  }

  // Trend
  const side = N['trend.above'] ? 'above' : 'at or below';
  const other = N['trend.above'] ? 'at or below' : 'above';
  const trend = [
    S(['faber2007tactical'], `In ${asOf} the total-return index was ${side} its 10-month simple moving average (SMA), the signal in Faber’s moving-average rule: index ÷ SMA − 1 was `, v('trend.gap'), '.'),
    S(['faber2007tactical'], 'It was above its SMA in ', v('trend.shareAbove'), ' of the ', v('trend.nMonths'), ' months with a full average.'),
    S(['faber2007tactical'], `After the `, v('trend.nSame'), ` earlier months ${side} the average, the next month’s return over cash averaged `, v('trend.meanSame'), ' and was positive in ', v('trend.posSame'), ' of them.'),
    S(['faber2007tactical'], `After the `, v('trend.nOther'), ` months ${other} it, the average was `, v('trend.meanOther'), ', positive in ', v('trend.posOther'), '.'),
  ];
  if (dataset.priceType === 'monthly average') trend.push(S(['working1960averages', 'shiller_data'], 'These prices are monthly averages of daily closes, which adds positive autocorrelation to monthly returns even in a pure random walk and so flatters trend signals.'));
  sections.push({ id: 'trend', title: 'Trend', sentences: trend, closing: CLOSING });

  // Momentum
  const sign = N['mom.positive'] ? 'above zero' : 'zero or below';
  const otherSign = N['mom.positive'] ? 'zero or below' : 'above zero';
  sections.push({ id: 'momentum', title: 'Momentum', closing: CLOSING, sentences: [
    S(['moskowitz2012tsmom'], `The return over cash for the 12 months to ${asOf} was `, v('mom.r12'), ', the look-back used by time-series momentum.'),
    S(['moskowitz2012tsmom'], `After the `, v('mom.nSame'), ` earlier months whose own 12-month return over cash was also ${sign}, the next 12 months’ return over cash had a median of `, v('mom.medSame'), ' and was positive in ', v('mom.posSame'), ' of them.'),
    S(['moskowitz2012tsmom'], `After the `, v('mom.nOther'), ` months with a 12-month return ${otherSign}, the median was `, v('mom.medOther'), ', positive in ', v('mom.posOther'), '.'),
    S(['moskowitz2012tsmom'], 'Neighbouring 12-month windows share 11 months, so the same-sign group holds about ', v('mom.indepSame'), ' non-overlapping years.'),
  ] });

  // Volatility
  sections.push({ id: 'volatility', title: 'Volatility', closing: CLOSING, sentences: [
    S(['cont2001stylized'], 'The annualized volatility of the last 12 monthly returns was ', v('vol.now'), '.'),
    S(['cont2001stylized'], v('vol.pct'), ' of the ', v('vol.nReadings'), ' trailing 12-month readings in this data set were at or below it, which places it in the ', v('vol.bucket'), '.'),
    S(['bollerslev1986garch', 'cont2001stylized'], 'In the ', v('vol.nSame'), ' months in the same fifth, volatility over the following 12 months had a median of ', v('vol.medSame'), ' (10th to 90th percentile ', v('vol.p10Same'), ' to ', v('vol.p90Same'), '), against ', v('vol.medAll'), ' over all months.'),
    S(['cont2001stylized'], 'The correlation between one 12-month reading and the next was ', v('vol.corr'), ' across ', v('vol.nPairs'), ' months: volatility tends to cluster, which is a statement about risk, not about direction.'),
  ] });

  return { asOf, valuationAsOf, dataset: { title: dataset.title ?? '', synthetic: !!dataset.synthetic }, numbers: N, sections };
}

/** Plain text of a sentence, with numbers formatted. */
export function sentenceText(sentence, numbers) {
  const t = sentence.parts.map(p => (typeof p === 'string' ? p : formatNumber(p.num, numbers[p.num]))).join('');
  return t.charAt(0).toUpperCase() + t.slice(1);
}

/** Words from BANNED_WORDS found in a text (for tests and a runtime guard). */
export function bannedWordsIn(text) {
  const words = text.toLowerCase().match(/[a-z]+/g) || [];
  return BANNED_WORDS.filter(w => words.includes(w));
}
