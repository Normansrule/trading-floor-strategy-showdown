// Backtest lab page (G7). Engine: docs/engine/lab.js (tests/js/lab.test.mjs). Spec: docs/LAB_SPEC.md.
// Everything runs in this tab. The only files read are the user's own local dataset and TimesFM summary, which exist
// only in the desktop app (app://showdown/data/local/…); on the website both are absent and the page says so.
import { fetchLocalDataset, makeSyntheticDataset } from '../../engine/data/loaders.js';
import { COST_PRESETS, prepareDataset } from '../../engine/runner.js';
import { STRATEGIES, getStrategy } from '../../engine/strategies/index.js';
import { gridFromAxes, createLedger, runLab, familyKey, MAX_VARIANTS, MIN_BLOCK_MONTHS } from '../../engine/lab.js';
import { validateTimesfmSummary } from '../../engine/forecast-skill.js';
import { $, h, clear, fmt, initPage, makeChart, chartBase, axisStyle, tooltipBase, debounce } from './common.js';

initPage();

const state = { ds: null, fingerprint: null, ledger: createLedger(), last: null, chart: null };
const NONE = '';

function setMsg(kind, text) { const m = $('#lab-msg'); m.dataset.kind = kind; m.textContent = text; }

// ---------------------------------------------------------------- form
const tunable = s => Object.keys(s.params).length > 0;

function fillStrategies() {
  const sel = $('#lab-strategy');
  for (const s of STRATEGIES) sel.append(h('option', { value: s.id }, s.name + (tunable(s) ? '' : ' (no settings to vary)')));
  sel.value = 'faber-sma';
}

function axisEls(i) {
  const fs = $(`#lab-axis-${i}`);
  return { fs, param: fs.querySelector('.lab-axis__param'), from: fs.querySelector('[data-k="from"]'), to: fs.querySelector('[data-k="to"]'), step: fs.querySelector('[data-k="step"]') };
}

function setAxisDefaults(i, strat, name) {
  const a = axisEls(i);
  const spec = strat.params[name];
  const on = !!spec;
  for (const el of [a.from, a.to, a.step]) { el.disabled = !on; el.value = ''; }
  if (!on) return;
  for (const el of [a.from, a.to, a.step]) { el.min = spec.min; el.max = spec.max; el.step = spec.step; }
  a.from.value = spec.min; a.to.value = spec.max; a.step.value = spec.step;
}

function onStrategyChange() {
  const strat = getStrategy($('#lab-strategy').value);
  const names = Object.keys(strat.params);
  $('#lab-strategy-note').textContent = `${strat.summary} Evidence: ${strat.evidence}.`;
  for (const i of [0, 1]) {
    const a = axisEls(i);
    clear(a.param);
    a.param.append(h('option', { value: NONE }, i === 0 ? (names.length ? 'Nothing (one run at the defaults)' : 'No settings to vary') : 'Nothing'));
    for (const n of names) a.param.append(h('option', { value: n }, strat.params[n].label));
    a.param.disabled = !names.length;
    a.param.value = i === 0 && names.length ? names[0] : NONE;
    setAxisDefaults(i, strat, a.param.value);
  }
  preview();
}

function readAxes() {
  const axes = [];
  for (const i of [0, 1]) {
    const a = axisEls(i);
    if (!a.param.value) continue;
    axes.push({ name: a.param.value, from: a.from.valueAsNumber, to: a.to.valueAsNumber, step: a.step.valueAsNumber });
  }
  return axes;
}

function readForm() {
  const strat = getStrategy($('#lab-strategy').value);
  const paramSets = gridFromAxes(strat, readAxes());
  return {
    strategyId: strat.id, paramSets,
    costs: COST_PRESETS[$('#lab-costs').value],
    start: $('#lab-start').value || undefined, end: $('#lab-end').value || undefined,
    checks: { pbo: $('#lab-check-pbo').checked, deflated: $('#lab-check-dsr').checked },
  };
}

const preview = debounce(() => {
  const out = $('#lab-preview');
  try {
    const f = readForm();
    const fam = familyKey(state.fingerprint, f.start, f.end);
    out.dataset.kind = '';
    out.textContent = `${f.paramSets.length} setting${f.paramSets.length === 1 ? '' : 's'} (at most ${MAX_VARIANTS} per run). ` +
      `Settings already tried on this data and date range: ${state.ledger.count(fam)}.` +
      (!f.checks.pbo || !f.checks.deflated ? ' A check is off: the result will be marked unchecked.' : '');
    $('#lab-run').disabled = false;
  } catch (err) {
    out.dataset.kind = 'err';
    out.textContent = err.message;
    $('#lab-run').disabled = true;
  }
}, 80);

// ---------------------------------------------------------------- run and render
function run(ev) {
  ev?.preventDefault();
  let f;
  try { f = readForm(); } catch (err) { setMsg('err', err.message); return; }
  setMsg('', `Running ${f.paramSets.length} settings…`);
  $('#lab-run').disabled = true;
  requestAnimationFrame(() => setTimeout(() => {
    try {
      const t0 = performance.now();
      const r = runLab(state.ds, { ...f, ledger: state.ledger });
      state.last = r;
      render(r);
      setMsg('ok', `${r.N} settings · ${r.dates[0]} to ${r.dates[r.dates.length - 1]} (${r.T} months) · ${fmt((performance.now() - t0) / 1000, 'num', 1)} s`);
    } catch (err) {
      setMsg('err', err.message);
    } finally {
      $('#lab-run').disabled = false;
      preview();
    }
  }, 0));
}

function render(r) {
  $('#lab-trials').textContent = String(state.ledger.count(r.family));
  renderVerdict(r);
  renderRows(r);
  renderChart(r);
}

const ann = x => fmt(x, 'num', 2);

function renderVerdict(r) {
  const box = $('#lab-verdict');
  box.dataset.level = r.verdict.level;
  $('#lab-verdict-head').textContent = r.verdict.headline;
  const ul = clear($('#lab-verdict-reasons'));
  for (const t of r.verdict.reasons) ul.append(h('li', {}, t));
  $('#lab-verdict-meta').textContent = r.verdict.level.toUpperCase();
  const dl = clear($('#lab-stats'));
  const kv = (k, v) => dl.append(h('dt', {}, k), h('dd', {}, v));
  const best = r.rows[r.best];
  kv('Best setting', best.label || 'defaults');
  kv('Its Sharpe (annualized, in sample)', ann(best.sharpeAnnual));
  if (r.dsr.status === 'ok') {
    kv('Deflated Sharpe ratio', fmt(r.dsr.dsr, 'num', 2));
    kv('Luck bar (best of N, annualized)', ann(r.dsr.sr0Annual));
    kv('Settings counted (N)', `${r.dsr.N} (${r.dsr.inGrid} in this run)`);
  } else kv('Deflated Sharpe ratio', r.dsr.status === 'off' ? 'off' : 'needs 2+ settings');
  if (r.pbo.status === 'ok') {
    kv('Probability of overfitting', fmt(r.pbo.pbo * 100, 'num', 0) + '%');
    kv('Winner loses money out of sample', fmt(r.pbo.probLoss * 100, 'num', 0) + '% of splits');
    kv('Splits', `${fmt(r.pbo.combinations, 'int')} (${r.pbo.S} blocks of ${r.pbo.blockLength} months${r.pbo.droppedRows ? `; first ${r.pbo.droppedRows} unused` : ''})`);
  } else {
    kv('Probability of overfitting', { off: 'off', single: 'needs 2+ settings', 'too-short': `needs ${2 * MIN_BLOCK_MONTHS}+ months` }[r.pbo.status]);
  }
  kv('Months', `${r.T} (${r.dates[0]} to ${r.dates[r.dates.length - 1]})`);
  kv('Costs', `${r.conditions?.costs?.tradeCostBps ?? '?'} bp per trade`);
}

function renderRows(r) {
  const body = clear($('#lab-rows-body'));
  const order = r.rows.map((x, i) => i).sort((a, b) => r.rows[b].sharpe - r.rows[a].sharpe || a - b);
  const wins = r.pbo.status === 'ok' ? r.pbo.winCount : null;
  for (const i of order) {
    const row = r.rows[i];
    body.append(h('tr', { class: i === r.best ? 'is-best' : null },
      h('th', { scope: 'row' }, row.label || 'defaults', i === r.best ? h('span', { class: 'lab-tag' }, ' best') : null),
      h('td', { class: 'r' }, ann(row.sharpeAnnual)),
      h('td', { class: 'r' }, wins ? fmt(wins[i], 'int') : '—')));
  }
  $('#lab-rows-empty').hidden = true;
  $('#lab-rows-meta').textContent = `${r.N} settings · ${r.strategy.name}`;
}

function renderChart(r) {
  const el = $('#lab-chart');
  if (typeof echarts === 'undefined') return;
  if (r.pbo.status !== 'ok') {
    $('#lab-deg-meta').textContent = 'no splits';
    makeChart(el, t => ({ ...chartBase(t), title: { text: 'No splits to show for this run.', left: 'center', top: 'middle', textStyle: { color: t.ink3, fontSize: 12, fontWeight: 400 } } }));
    return;
  }
  const A = Math.sqrt(12);
  const pts = r.pbo.isSharpe.map((x, i) => [x * A, r.pbo.oosSharpe[i] * A]);
  const lo = Math.floor(Math.min(...pts.flat(), 0) * 10) / 10, hi = Math.ceil(Math.max(...pts.flat(), 0) * 10) / 10;
  $('#lab-deg-meta').textContent = `slope ${fmt(r.pbo.degradation.slope, 'num', 2)} · R² ${fmt(r.pbo.degradation.r2, 'num', 2)}`;
  makeChart(el, t => ({
    ...chartBase(t),
    grid: { left: 52, right: 16, top: 12, bottom: 44 },
    tooltip: { ...tooltipBase(t), trigger: 'item', formatter: p => `Picking half ${fmt(p.value[0])} · other half ${fmt(p.value[1])}` },
    xAxis: { type: 'value', name: 'Sharpe on the picking half (annualized)', nameLocation: 'middle', nameGap: 28, min: lo, max: hi, ...axisStyle(t) },
    yAxis: { type: 'value', name: 'Other half', nameLocation: 'middle', nameGap: 36, min: lo, max: hi, ...axisStyle(t) },
    series: [
      { type: 'scatter', data: pts, symbolSize: 4, itemStyle: { color: t.series[0], opacity: 0.45 }, large: pts.length > 2000 },
      { type: 'line', data: [[lo, lo], [hi, hi]], symbol: 'none', silent: true, lineStyle: { color: t.ink3, width: 1, type: 'dashed' } },
    ],
  }));
}

// ---------------------------------------------------------------- Forecast skill card (TimesFM)
const pct = x => fmt(x * 100, 'num', 1) + '%';
const passText = p => (p === true ? 'pass' : p === false ? 'fail' : 'not run');

async function renderForecastCard(isLocal) {
  const body = clear($('#lab-fc-body'));
  let raw = null;
  if (isLocal) {
    try {
      const res = await fetch('data/local/timesfm-summary.json', { cache: 'no-store', credentials: 'same-origin' });
      if (res.ok) raw = await res.json();
    } catch { raw = null; }
  }
  if (!raw) {
    $('#lab-fc-meta').textContent = 'no record';
    body.append(h('p', { class: 'fp__empty' }, isLocal
      ? 'No TimesFM record on this computer yet. In the desktop app: Lab menu → set up Python, download the TimesFM 2.5 weights, then run the evaluation on your French data. It takes a while on a CPU.'
      : 'TimesFM runs only in the desktop app, as a local Python process on your own data. This site publishes no TimesFM results yet: the clean out-of-sample window is too short to test anything (see the power note in the spec).'));
    return;
  }
  let s;
  try { s = validateTimesfmSummary(raw); } catch (err) {
    $('#lab-fc-meta').textContent = 'unreadable';
    body.append(h('p', { class: 'fp__empty' }, `The saved TimesFM summary could not be read: ${err.message}`));
    return;
  }
  $('#lab-fc-meta').textContent = `${s.input.first} to ${s.input.last} · ${s.input.synthetic ? 'SYNTHETIC' : 'your data'}`;
  body.append(h('p', { class: 'lab-help' }, `Checkpoint ${s.checkpoint.repo} at ${s.checkpoint.revision.slice(0, 7)} (Apache-2.0), computed on this computer ${s.computedAt.slice(0, 10)}. Input SHA-256 ${s.input.sha256.slice(0, 12)}…`));
  const table = h('table', { class: 'ft lab-fc' },
    h('caption', { class: 'visually-hidden' }, 'TimesFM out-of-sample record by window: months, directional accuracy with a Wilson 95% interval, MASE, 80% band coverage, and the frozen tests.'),
    h('thead', {}, h('tr', {}, ['Window', 'Months', 'Direction right', 'MASE', '80% band holds', 'Returns test', 'Calibration test'].map((c, i) => h('th', { scope: 'col', class: i ? 'r' : null }, c)))));
  const tb = h('tbody');
  for (const w of ['A', 'B', 'C']) {
    const r = s.windows[w];
    tb.append(h('tr', {},
      h('th', { scope: 'row', title: r.label }, `${w}: ${r.label}`),
      h('td', { class: 'r' }, fmt(r.n, 'int')),
      h('td', { class: 'r' }, r.direction ? `${pct(r.direction.accuracy)} (${pct(r.direction.wilson95[0])}–${pct(r.direction.wilson95[1])})` : '—'),
      h('td', { class: 'r' }, r.mase == null ? '—' : fmt(r.mase, 'num', 2)),
      h('td', { class: 'r' }, r.calibration ? pct(r.calibration.coverage80.coverage) : '—'),
      h('td', { class: 'r' }, r.tests?.returns?.applies === false ? 'B only' : passText(r.tests?.returns?.pass)),
      h('td', { class: 'r' }, passText(r.tests?.calibration?.pass))));
  }
  table.append(tb);
  body.append(table);
  for (const w of ['A', 'B']) body.append(h('p', { class: 'lab-help' }, `Window ${w}: ${s.windows[w].powerNote}`));
  if (s.timing) {
    const d = s.timing.deflatedSharpe, p = s.timing.pbo;
    body.append(h('p', { class: 'lab-help' },
      `Timing strategy (in the market when the forecast is above zero, ${s.timing.costBps} bp per trade, 12 frozen variants, ${s.timing.distinctVariants} distinct): ` +
      `deflated Sharpe ${d ? fmt(d.dsr, 'num', 2) : '—'}, probability of overfitting ${fmt(p.pbo * 100, 'num', 0)}% → ${passText(s.timing.test.pass)}. ` +
      `Buy and hold over the same months: Sharpe ${fmt(s.timing.buyHold.sharpeAnnual, 'num', 2)} (annualized).`));
  }
  body.append(h('p', { class: 'lab-help' }, 'Window C overlaps the model’s possible training data and is never a headline. History is a base rate, not a forecast.'));
}

// ---------------------------------------------------------------- boot
async function boot() {
  fillStrategies();
  let local = null;
  try { local = await fetchLocalDataset(); } catch { local = null; }
  state.ds = local || makeSyntheticDataset(7);
  $('#synthetic-banner').hidden = !!local;
  $('#lab-data-badge').textContent = local ? 'FRENCH DATA (LOCAL)' : 'SYNTHETIC';
  // Fingerprint once, so the preview's count uses the engine's family key.
  state.fingerprint = prepareDataset(state.ds).fingerprint;
  if (typeof echarts === 'undefined') await new Promise(res => window.addEventListener('load', res, { once: true }));
  onStrategyChange();
  $('#lab-strategy').addEventListener('change', onStrategyChange);
  for (const i of [0, 1]) {
    const a = axisEls(i);
    a.param.addEventListener('change', () => { setAxisDefaults(i, getStrategy($('#lab-strategy').value), a.param.value); preview(); });
  }
  $('#lab-form').addEventListener('input', preview);
  $('#lab-form').addEventListener('change', preview);
  $('#lab-form').addEventListener('submit', run);
  $('#lab-forget').addEventListener('click', () => {
    state.ledger.clear();
    $('#lab-trials').textContent = '0';
    setMsg('', 'Forgot every tried setting. The next run starts the count again; only do this if you are starting a genuinely new question.');
    preview();
  });
  setMsg('', local ? `Data: ${state.ds.title} (your local copy).` : 'Data: the synthetic dataset (seed 7).');
  await renderForecastCard(!!local || location.protocol === 'app:');
  run();
}
boot().catch(err => setMsg('err', err.message));
