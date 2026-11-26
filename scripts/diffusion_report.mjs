// Print the information-diffusion diagnostics (docs/engine/diffusion.js) for the locally fetched French data.
//
//   python3 scripts/fetch_french.py && node scripts/diffusion_report.mjs [path/to/french.json]
//
// Reads docs/data/local/french.json (gitignored; never committed). Prints numbers only; no network.
import { readFileSync } from 'node:fs';
import { momentumBySize, leadLag } from '../docs/engine/diffusion.js';

const file = process.argv[2] || new URL('../docs/data/local/french.json', import.meta.url);
const ds = JSON.parse(readFileSync(file, 'utf8'));
const hasSix = ds.sizeMomentum?.available === true;
const input = hasSix ? { dates: ds.dates, ...ds.sizeMomentum.series } : null;
const pct = x => (100 * x).toFixed(2).padStart(7);
const f2 = x => x.toFixed(2).padStart(6);
console.log(`${ds.title}\n${ds.dates[0]} to ${ds.dates.at(-1)}; gross of costs; paper portfolios. History is a base rate, not a forecast.\n`);
if (!hasSix) console.log(`Size/momentum diagnostics skipped: ${ds.sizeMomentum?.reason || 'no 6 size/momentum series (fetch 6_Portfolios_ME_Prior_12_2_CSV.zip too)'}.`);
if (hasSix) {
console.log('Momentum (winners minus losers), annualised mean % and Newey-West t');
console.log('period                          months   small    t     big     t     gap     t');
for (const r of momentumBySize(input)) {
  if (!r.available) { console.log(`${r.id.padEnd(30)} ${String(r.T).padStart(6)}  ${r.reason}`); continue; }
  console.log(`${r.id.padEnd(30)} ${String(r.T).padStart(6)} ${pct(r.small.annMean)} ${f2(r.small.t)} ${pct(r.big.annMean)} ${f2(r.big.t)} ${pct(r.gap.annMean)} ${f2(r.gap.t)}`);
}
console.log('\nLead-lag at one month (correlations; ±2·corrSE is a rough 95% band under no dependence)');
console.log('period          months  small~big(-1)  big~small(-1)  asymmetry  2·SE   b(big-1) t');
for (const r of leadLag(input)) {
  if (!r.available) { console.log(`${r.id.padEnd(15)} ${String(r.T).padStart(6)}  ${r.reason}`); continue; }
  console.log(`${r.id.padEnd(15)} ${String(r.T).padStart(6)} ${f2(r.corrSmallOnLagBig).padStart(14)} ${f2(r.corrBigOnLagSmall).padStart(14)} ${f2(r.asymmetry).padStart(10)} ${f2(2 * r.corrSE)} ${f2(r.smallOnLag.beta[1])} ${f2(r.smallOnLag.t[1])}`);
}
}

// Publication decay of each published strategy on the same data, realistic costs (docs/engine/decay.js).
const { compare, COST_PRESETS } = await import('../docs/engine/runner.js');
const { publicationSplit, PUBLICATIONS } = await import('../docs/engine/decay.js');
console.log('\nPublication decay, realistic costs: annualised excess mean % and Newey-West t; change = post-publication coefficient ÷ pre-publication mean');
console.log('strategy        published  pre %     t   post %     t   change');
for (const [id, p] of Object.entries(PUBLICATIONS)) {
  let run;
  try { run = compare(ds, [{ id, params: {} }], { costs: COST_PRESETS.realistic }).runs[0]; } catch (e) { console.log(`${id.padEnd(15)} n/a: ${e.message}`); continue; }
  const r = publicationSplit(run.dates, run.excessNet, { publishedYear: p.year });
  const [pre, post] = [r.windows.find(w => w.id === 'pre-publication'), r.windows.find(w => w.id === 'post-publication')];
  const cell = w => (w.available ? `${pct(w.annMean)} ${f2(w.t)}` : '      n/a      ');
  const ch = r.regression.relativeChange;
  console.log(`${id.padEnd(15)} ${String(p.year).padStart(9)} ${cell(pre)} ${cell(post)} ${ch == null ? '   n/a' : f2(ch)}`);
}
