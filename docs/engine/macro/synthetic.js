// SYNTHETIC inputs for the macro board: what the website shows (it has no data licence and no network), and what the
// tests run on. Shaped exactly like the parsed FRED and Treasury downloads, generated from a seed, with publication
// lags and revisions so the point-in-time parts of the board have something to show. None of these numbers is real.
import { makeRng } from '../mathx.js';
import { FRED_SERIES } from './catalog.js';
import { addDays } from './board.js';
import { TENORS } from './treasury.js';

const r2 = x => Math.round(x * 100) / 100;
const OPEN = '9999-12-31';
const monthStart = (y, m) => `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-01`;

/** Monthly vintages: each month first published on the 10th of the next month, revised once a month later. */
function monthlyVintages(rng, end, months, start, drift, vol, revVol) {
  const [ey, em] = [Number(end.slice(0, 4)), Number(end.slice(5, 7))];
  const recs = [];
  let level = start;
  for (let k = months; k >= 1; k--) {
    let y = ey, m = em - k;
    while (m < 1) { m += 12; y--; }
    level = r2(level * (1 + drift) + vol * rng.normal());
    const date = monthStart(y, m);
    let ny = y, nm = m + 1; if (nm > 12) { nm = 1; ny++; }
    const pub1 = `${monthStart(ny, nm).slice(0, 8)}10`;
    const pub2 = addDays(pub1, 30);
    const first = r2(level + revVol * rng.normal());
    if (pub1 > end) continue;
    if (pub2 > end) { recs.push({ date, value: first, realtimeStart: pub1, realtimeEnd: OPEN }); continue; }
    recs.push({ date, value: first, realtimeStart: pub1, realtimeEnd: addDays(pub2, -1) });
    recs.push({ date, value: level, realtimeStart: pub2, realtimeEnd: OPEN });
  }
  return recs;
}

function businessDays(from, to) {
  const out = [];
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const wd = new Date(`${d}T00:00:00Z`).getUTCDay();
    if (wd !== 0 && wd !== 6) out.push(d);
  }
  return out;
}

/** A full synthetic board input ending on `end` ('YYYY-MM-DD'). */
export function syntheticMacroInput({ seed = 20261223, end = '2026-12-22' } = {}) {
  const rng = makeRng(seed);
  // Treasury: a curve that moves as a level factor plus a slope factor, two years of business days.
  const days = businessDays(addDays(end, -730), end);
  let level = 4.0, slope = 0.3;
  const rows = days.map(date => {
    level += 0.03 * rng.normal(); slope += 0.015 * rng.normal();
    const yields = {};
    for (const [c, yrs] of Object.entries(TENORS)) yields[c] = r2(level + slope * Math.log1p(yrs) + 0.01 * rng.normal());
    return { date, yields };
  });
  const params = {
    CPIAUCSL: [310, 0.0025, 0.4, 0.05], UNRATE: [4.0, 0, 0.08, 0.05], PAYEMS: [158000, 0.001, 60, 40],
    INDPRO: [102, 0.0005, 0.4, 0.2], BAMLH0A0HYM2: [3.5, 0, 0.1, 0],
  };
  const series = FRED_SERIES.filter(s => !s.optional).map(def => {
    let records;
    if (def.id === 'DFF') {
      records = businessDays(addDays(end, -400), addDays(end, -1)).map(d => ({ date: d, value: 4.33, realtimeStart: addDays(d, 1), realtimeEnd: OPEN }));
    } else {
      const [s0, drift, vol, rev] = params[def.id];
      records = monthlyVintages(rng, end, 40, s0, drift, vol, rev);
    }
    return { id: def.id, kind: 'hit', meta: { id: def.id, title: `${def.label} (synthetic)`, units: def.unit, frequency: def.id === 'DFF' ? 'Daily' : 'Monthly', copyrighted: false }, records };
  });
  series.push({ id: 'BAMLH0A0HYM2', kind: 'skipped', reason: 'Optional third-party series: the desktop app asks you to confirm personal use before downloading it.' });
  const releases = [
    { id: 1, name: 'Consumer prices (synthetic schedule)', seriesIds: ['CPIAUCSL'], dates: [addDays(end, 22), addDays(end, 52)] },
    { id: 2, name: 'Jobs report (synthetic schedule)', seriesIds: ['PAYEMS', 'UNRATE'], dates: [addDays(end, 17), addDays(end, 45)] },
    { id: 3, name: 'Industrial production (synthetic schedule)', seriesIds: ['INDPRO'], dates: [addDays(end, 25)] },
    { id: 4, name: 'Interest rates (synthetic schedule)', seriesIds: ['DFF'], dates: [addDays(end, 1), addDays(end, 2), addDays(end, 3)] },
  ];
  return { treasury: { kind: 'hit', rows }, series, calendar: { kind: 'hit', releases } };
}
