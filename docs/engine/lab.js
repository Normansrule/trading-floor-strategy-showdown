// Backtest lab (G7): run a grid of settings of one published strategy on identical conditions and report the best
// setting ONLY together with the two overfitting checks, which are on by default:
//   • probability of backtest overfitting (PBO) by combinatorially symmetric cross-validation (CSCV),
//     Bailey, Borwein, López de Prado & Zhu (2017) → overfit.js, spec §8;
//   • deflated Sharpe ratio (DSR) of the best setting, Bailey & López de Prado (2014) → metrics.js, spec §5,
//     deflated by EVERY setting tried in this session on the same data and months, not only the current grid.
// Exact semantics: docs/LAB_SPEC.md. Python twin: tests/python/reference.py → lab_run (cross-checked to 1e-9).
import { getStrategy } from './strategies/index.js';
import { sweep, cscv, MAX_S } from './overfit.js';
import { deflatedSharpe } from './metrics.js';
import { skewness, kurtosisRaw, variance } from './mathx.js';
import { canonicalJson } from './hash.js';

/** Most settings one lab run may try (one grid). Keeps a run under a few seconds in a browser. */
export const MAX_VARIANTS = 120;
/** Default number of CSCV blocks (as on the Overfitting page and in the G3 timing test). */
export const DEFAULT_S = 16;
/** Fewest months per CSCV block. With fewer, each half-sample Sharpe ratio rests on too few months. */
export const MIN_BLOCK_MONTHS = 6;
/** Frozen pass bars (the same as the G3 timing test, docs/TIMESFM_SPEC.md §8). */
export const DSR_BAR = 0.95;
export const PBO_BAR = 0.5;
export const BASE_RATE = 'History is a base rate, not a forecast.';

const ANN = Math.sqrt(12);
const round9 = x => Math.round(x * 1e9) / 1e9;

/**
 * Parameter sets for a grid over at most two of a strategy's parameters; every other parameter keeps its default.
 * @param {object} strategy a strategy card from strategies/index.js
 * @param {{name: string, from: number, to: number, step: number}[]} axes 0, 1 or 2 axes
 * @returns {object[]} list of parameter objects (only the axis parameters are set)
 */
export function gridFromAxes(strategy, axes = []) {
  if (axes.length > 2) throw new Error('The lab varies at most two parameters at a time.');
  if (new Set(axes.map(a => a.name)).size !== axes.length) throw new Error('Each parameter can be varied only once.');
  const values = axes.map(a => {
    const spec = strategy.params[a.name];
    if (!spec) throw new Error(`${strategy.name} has no parameter "${a.name}".`);
    const from = Number(a.from), to = Number(a.to), step = Number(a.step);
    if (![from, to, step].every(Number.isFinite)) throw new Error(`${spec.label}: from, to and step must be numbers.`);
    if (step <= 0) throw new Error(`${spec.label}: the step must be above zero.`);
    if (to < from) throw new Error(`${spec.label}: "to" must not be below "from".`);
    if (from < spec.min || to > spec.max) throw new Error(`${spec.label} must stay between ${spec.min} and ${spec.max}.`);
    if (spec.step >= 1 && (!Number.isInteger(from) || !Number.isInteger(step))) throw new Error(`${spec.label} takes whole numbers only.`);
    const count = Math.floor((to - from) / step + 1e-9) + 1;
    if (count > MAX_VARIANTS) throw new Error(`Too many settings (${count}); the lab tries at most ${MAX_VARIANTS} per run.`);
    return Array.from({ length: count }, (_, i) => round9(from + i * step));
  });
  if (!axes.length) return [{}];
  const total = values.reduce((n, v) => n * v.length, 1);
  if (total > MAX_VARIANTS) throw new Error(`Too many settings (${total}); the lab tries at most ${MAX_VARIANTS} per run.`);
  if (axes.length === 1) return values[0].map(v => ({ [axes[0].name]: v }));
  return values[0].flatMap(v0 => values[1].map(v1 => ({ [axes[0].name]: v0, [axes[1].name]: v1 })));
}

/** Largest even S ≤ preferred (and ≤ MAX_S) with at least MIN_BLOCK_MONTHS months per block; null if none. */
export function chooseS(T, preferred = DEFAULT_S) {
  for (let S = Math.min(preferred, MAX_S) - (Math.min(preferred, MAX_S) % 2); S >= 2; S -= 2) {
    if (Math.floor(T / S) >= MIN_BLOCK_MONTHS) return S;
  }
  return null;
}

/**
 * Trials are pooled per dataset and REQUESTED date range (not the effective window, which moves with the slowest
 * variant's warm-up): every setting tried on the same data and range counts towards N, the conservative choice.
 */
export function familyKey(fingerprint, start, end) {
  return `${fingerprint}|${start || ''}|${end || ''}`;
}

/** One key per configuration: the same strategy, parameters and costs always give the same Sharpe ratio. */
export function configKey(id, params, costs) {
  return canonicalJson({ id, params, costs: { tradeCostBps: costs.tradeCostBps, borrowBpsPerYear: costs.borrowBpsPerYear } });
}

/**
 * Session ledger of every configuration tried. A configuration run twice counts once; anything else run on the same
 * data and months (another grid, another strategy, other costs) adds to N. Kept in memory only.
 */
export function createLedger() {
  const families = new Map();
  return {
    add(family, entries) {
      if (!families.has(family)) families.set(family, new Map());
      const m = families.get(family);
      for (const e of entries) if (!m.has(e.key)) m.set(e.key, e.sharpe);
    },
    trials(family) { return [...(families.get(family)?.values() || [])]; },
    count(family) { return families.get(family)?.size || 0; },
    clear() { families.clear(); },
  };
}

/**
 * Run one lab experiment.
 * @param {object} ds dataset (raw or prepared)
 * @param {object} o
 * @param {string} o.strategyId
 * @param {object[]} o.paramSets from gridFromAxes
 * @param {object} o.costs a COST_PRESETS entry or {tradeCostBps, borrowBpsPerYear}
 * @param {string} [o.start] @param {string} [o.end]
 * @param {number} [o.S] preferred CSCV blocks (reduced by chooseS when the window is short)
 * @param {{pbo?: boolean, deflated?: boolean}} [o.checks] both on unless explicitly false
 * @param {number[]} [o.trials] explicit per-month Sharpe ratios of every configuration tried (overrides the ledger)
 * @param {ReturnType<typeof createLedger>} [o.ledger] session ledger; this run's settings are added to it
 */
export function runLab(ds, o) {
  const strat = getStrategy(o.strategyId);
  if (!strat) throw new Error(`Unknown strategy "${o.strategyId}".`);
  if (!o.paramSets?.length) throw new Error('No settings to run.');
  if (o.paramSets.length > MAX_VARIANTS) throw new Error(`The lab tries at most ${MAX_VARIANTS} settings per run.`);
  const checks = { pbo: o.checks?.pbo !== false, deflated: o.checks?.deflated !== false };
  const sw = sweep(ds, o.strategyId, o.paramSets, { costs: o.costs, start: o.start, end: o.end });
  const T = sw.columns[0].length, N = sw.columns.length;
  let best = 0;
  for (let n = 1; n < N; n++) if (sw.sharpe[n] > sw.sharpe[best]) best = n;

  const family = familyKey(sw.fingerprint, o.start, o.end);
  if (o.ledger) o.ledger.add(family, sw.params.map((p, i) => ({ key: configKey(o.strategyId, p, o.costs), sharpe: sw.sharpe[i] })));
  const trials = o.trials || (o.ledger ? o.ledger.trials(family) : sw.sharpe.slice());

  let pbo;
  if (!checks.pbo) pbo = { status: 'off' };
  else if (N < 2) pbo = { status: 'single' };
  else {
    const S = chooseS(T, o.S || DEFAULT_S);
    if (S == null) pbo = { status: 'too-short', T, minMonths: 2 * MIN_BLOCK_MONTHS };
    else {
      const r = cscv(sw.columns, { S });
      pbo = {
        status: 'ok', pbo: r.pbo, probLoss: r.probLoss, degradation: r.degradation, S: r.S, blockLength: r.blockLength,
        droppedRows: r.droppedRows, combinations: r.combinations, lambdas: r.results.map(x => x.lambda),
        isSharpe: r.results.map(x => x.isSharpe), oosSharpe: r.results.map(x => x.oosSharpe), winCount: r.winCount,
      };
    }
  }

  let dsr;
  if (!checks.deflated) dsr = { status: 'off' };
  else if (trials.length < 2) dsr = { status: 'single', N: trials.length };
  else {
    const ex = sw.columns[best];
    const V = variance(trials);
    const d = deflatedSharpe(sw.sharpe[best], T, skewness(ex), kurtosisRaw(ex), V, trials.length);
    dsr = { status: 'ok', dsr: d.dsr, sr0: d.sr0, sr0Annual: d.sr0 * ANN, N: trials.length, V, inGrid: N };
  }

  return {
    strategy: { id: strat.id, name: strat.name, evidence: strat.evidence },
    window: sw.window, conditions: sw.conditions, family, T, N,
    rows: sw.labels.map((label, i) => ({ label, params: sw.params[i], sharpe: sw.sharpe[i], sharpeAnnual: sw.sharpe[i] * ANN })),
    dates: sw.dates, best, bestExcess: sw.columns[best],
    checks, pbo, dsr, verdict: labVerdict(pbo, dsr),
  };
}

/**
 * Plain-language verdict. Frozen rule: a best setting "survives" only if DSR > 0.95 AND PBO < 0.5.
 * Returns {level: 'pass' | 'fail' | 'unchecked' | 'insufficient', headline, reasons[]}.
 */
export function labVerdict(pbo, dsr) {
  if (pbo.status === 'off' || dsr.status === 'off') {
    const off = [pbo.status === 'off' && 'probability of backtest overfitting', dsr.status === 'off' && 'deflated Sharpe ratio'].filter(Boolean).join(' and ');
    return { level: 'unchecked', headline: 'Checks switched off: the best setting is not adjusted for the settings you tried.',
      reasons: [`You turned off the ${off}. The best in-sample Sharpe ratio is then biased upwards, and more so the more settings you try.`] };
  }
  const reasons = [];
  if (pbo.status === 'ok') {
    reasons.push(pbo.pbo < PBO_BAR
      ? `Probability of backtest overfitting ${(pbo.pbo * 100).toFixed(0)}%: below the 50% bar.`
      : `Probability of backtest overfitting ${(pbo.pbo * 100).toFixed(0)}%: the in-sample winner falls to the bottom half out of sample at least half the time.`);
  } else if (pbo.status === 'too-short') {
    reasons.push(`Too few months (${pbo.T}) to split into blocks of ${MIN_BLOCK_MONTHS}: the probability of backtest overfitting cannot be estimated.`);
  } else if (pbo.status === 'single') {
    reasons.push('One setting only: there is no selection, so the probability of backtest overfitting does not apply.');
  }
  if (dsr.status === 'ok') {
    reasons.push(dsr.dsr > DSR_BAR
      ? `Deflated Sharpe ratio ${dsr.dsr.toFixed(2)} after ${dsr.N} settings tried: above the 0.95 bar.`
      : `Deflated Sharpe ratio ${dsr.dsr.toFixed(2)} after ${dsr.N} settings tried: not enough evidence that the best setting beats luck (bar 0.95).`);
  } else {
    reasons.push('One setting tried on these months: nothing to deflate against yet, so this is a single backtest.');
  }
  if (pbo.status === 'ok' && dsr.status === 'ok') {
    const pass = pbo.pbo < PBO_BAR && dsr.dsr > DSR_BAR;
    return { level: pass ? 'pass' : 'fail',
      headline: pass ? 'The best setting survives both overfitting checks on these months.' : 'The best setting does not survive the overfitting checks.',
      reasons };
  }
  return { level: 'insufficient', headline: 'Not enough settings or months to check for overfitting.', reasons };
}
