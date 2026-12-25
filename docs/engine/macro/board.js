// The macro board's numbers: one pure function from downloaded (or synthetic) inputs to everything the page shows.
//
// No network, no storage, no DOM. Every number the page prints comes out of buildBoard() and is cross-checked against
// the independent Python reference (tests/python/macro_reference.py) to 1e-9. The board states levels, changes,
// revisions, yield-curve spreads and release dates. It makes no forecast and no claim about what any value implies.
import { asOfSeries, firstRelease, latestRelease, revisionStats, contentAge, VintageError } from '../data/vintage.js';
import { FRED_SERIES, TREASURY_BUDGET_DAYS, CALENDAR_DAYS } from './catalog.js';
import { TENORS } from './treasury.js';

export class BoardError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const dayNum = s => Date.UTC(Number(s.slice(0, 4)), Number(s.slice(5, 7)) - 1, Number(s.slice(8, 10))) / 86400000;
const numDay = n => new Date(n * 86400000).toISOString().slice(0, 10);
export const addDays = (s, n) => numDay(dayNum(s) + n);

/** The same calendar month one year earlier ('2024-03-01' → '2023-03-01'). */
const yearEarlier = s => `${String(Number(s.slice(0, 4)) - 1).padStart(4, '0')}${s.slice(4)}`;

/**
 * Apply a board transform to an oldest-first series [{date, value}].
 *   level: the value itself;
 *   diff:  change from the previous observation;
 *   yoy:   percent change from the observation dated exactly one year earlier (monthly or quarterly data; an
 *          observation with no such partner is left out rather than paired with a neighbour).
 */
export function transformSeries(obs, transform) {
  if (transform === 'level') return obs.map(o => ({ date: o.date, value: o.value }));
  if (transform === 'diff') return obs.slice(1).map((o, i) => ({ date: o.date, value: o.value - obs[i].value }));
  if (transform === 'yoy') {
    const byDate = new Map(obs.map(o => [o.date, o.value]));
    const out = [];
    for (const o of obs) {
      const base = byDate.get(yearEarlier(o.date));
      if (base === undefined) continue;
      if (base === 0) throw new BoardError('zero_base', `${o.date}: a 12-month change from zero is undefined.`);
      out.push({ date: o.date, value: (o.value / base - 1) * 100 });
    }
    return out;
  }
  throw new BoardError('bad_transform', `Unknown transform: ${transform}`);
}

/** One FRED tile from that series' vintage records. */
export function seriesTile(def, meta, records, revisionWindow = 36) {
  const latest = latestRelease(records);
  const derived = transformSeries(latest, def.transform);
  if (!derived.length) return { id: def.id, label: def.label, unit: def.unit, status: 'empty', meta };
  const last = derived[derived.length - 1];
  const prev = derived.length > 1 ? derived[derived.length - 2] : null;
  // The latest observation as it was first published: the series as known on the day that value first appeared.
  const firstDay = firstRelease(records).find(o => o.date === last.date).knownFrom;
  const asFirst = transformSeries(asOfSeries(records, firstDay), def.transform).find(o => o.date === last.date);
  const recent = new Set(latest.slice(-revisionWindow).map(o => o.date));
  const rev = revisionStats(records.filter(r => recent.has(r.date)));
  return {
    id: def.id, label: def.label, unit: def.unit, status: 'ok', meta,
    date: last.date, value: last.value,
    prevDate: prev ? prev.date : null, prevValue: prev ? prev.value : null,
    change: prev ? last.value - prev.value : null,
    firstPublished: { on: firstDay, value: asFirst ? asFirst.value : null },
    revisedSinceFirst: asFirst ? last.value - asFirst.value : null,
    revisions: { window: rev.n, revised: rev.revised, meanAbs: rev.meanAbs, maxAbs: rev.maxAbs, units: meta?.units ?? '' },
    newest: latest[latest.length - 1].date,
    spark: derived.slice(-24).map(o => o.value),
  };
}

/** The Treasury row on or before a given day (oldest-first rows), or null. */
function rowOnOrBefore(rows, day) {
  let hit = null;
  for (const r of rows) { if (r.date <= day) hit = r; else break; }
  return hit;
}

function curvePoints(row) {
  return Object.keys(TENORS)
    .filter(c => row.yields[c] !== null && row.yields[c] !== undefined)
    .map(c => ({ tenor: c, years: TENORS[c], yield: row.yields[c] }))
    .sort((a, b) => a.years - b.years);
}

/** Yield curve today, about a month ago and about a year ago, and the two standard spreads (percentage points). */
export function treasuryBoard(rows) {
  if (!rows.length) throw new BoardError('no_rows', 'The Treasury file had no rows.');
  const last = rows[rows.length - 1];
  const monthAgo = rowOnOrBefore(rows, addDays(last.date, -30));
  const yearAgo = rowOnOrBefore(rows, addDays(last.date, -365));
  const spreadDefs = [['10Y-2Y', '10 Yr', '2 Yr'], ['10Y-3M', '10 Yr', '3 Mo']];
  const from = addDays(last.date, -365);
  const spreads = spreadDefs.map(([name, a, b]) => {
    const hist = rows
      .filter(r => r.date > from && r.yields[a] != null && r.yields[b] != null)
      .map(r => ({ date: r.date, value: r.yields[a] - r.yields[b] }));
    const lastS = hist.length ? hist[hist.length - 1] : null;
    return {
      name, long: a, short: b,
      date: lastS ? lastS.date : null, value: lastS ? lastS.value : null,
      min: hist.length ? Math.min(...hist.map(h => h.value)) : null,
      max: hist.length ? Math.max(...hist.map(h => h.value)) : null,
      daysNegative: hist.filter(h => h.value < 0).length, days: hist.length,
      spark: hist.slice(-60).map(h => h.value),
    };
  });
  return {
    date: last.date,
    curves: [
      { label: 'Latest', date: last.date, points: curvePoints(last) },
      ...(monthAgo ? [{ label: 'About a month earlier', date: monthAgo.date, points: curvePoints(monthAgo) }] : []),
      ...(yearAgo ? [{ label: 'About a year earlier', date: yearAgo.date, points: curvePoints(yearAgo) }] : []),
    ],
    spreads,
  };
}

/** Upcoming release dates within the look-ahead window, soonest first. releases: [{id, name, dates, seriesIds}]. */
export function calendarBoard(releases, now, days = CALENDAR_DAYS) {
  const until = addDays(now, days);
  const ev = [];
  for (const r of releases) {
    for (const d of r.dates) if (d >= now && d <= until) ev.push({ date: d, releaseId: r.id, name: r.name, seriesIds: [...r.seriesIds].sort() });
  }
  return ev.sort((a, b) => (a.date === b.date ? (a.name < b.name ? -1 : 1) : (a.date < b.date ? -1 : 1)));
}

/**
 * Everything the page shows.
 * input = {
 *   treasury: { kind: 'hit', rows } | { kind: 'failure', error },
 *   series:   [{ id, kind: 'hit', meta, records } | { id, kind: 'failure', error } | { id, kind: 'skipped', reason }],
 *   calendar: { kind: 'hit', releases } | { kind: 'failure', error } | { kind: 'skipped', reason },
 * }
 * A failed read is reported as failed, never shown as an empty or zero value.
 */
export function buildBoard(input, now) {
  if (!DAY_RE.test(String(now))) throw new BoardError('bad_now', `now must be YYYY-MM-DD: ${now}`);
  const failures = [];
  const sources = [];
  let rates = null;
  if (input.treasury?.kind === 'hit') {
    rates = treasuryBoard(input.treasury.rows);
    sources.push({ id: 'Treasury par yield curve', newest: rates.date, budgetDays: TREASURY_BUDGET_DAYS });
  } else if (input.treasury?.kind === 'failure') {
    failures.push({ source: 'Treasury par yield curve', error: String(input.treasury.error) });
  }
  const tiles = [];
  for (const def of FRED_SERIES) {
    const s = (input.series || []).find(x => x.id === def.id);
    if (!s) continue;
    if (s.kind === 'failure') { failures.push({ source: def.id, error: String(s.error) }); tiles.push({ id: def.id, label: def.label, status: 'failed', error: String(s.error) }); continue; }
    if (s.kind === 'skipped') { tiles.push({ id: def.id, label: def.label, status: 'skipped', reason: String(s.reason) }); continue; }
    try {
      const t = seriesTile(def, s.meta, s.records);
      tiles.push(t);
      if (t.status === 'ok') sources.push({ id: def.id, newest: t.newest, budgetDays: def.budgetDays });
    } catch (e) {
      if (!(e instanceof VintageError || e instanceof BoardError)) throw e;
      failures.push({ source: def.id, error: e.message });
      tiles.push({ id: def.id, label: def.label, status: 'failed', error: e.message });
    }
  }
  let calendar = null;
  if (input.calendar?.kind === 'hit') calendar = calendarBoard(input.calendar.releases, now);
  else if (input.calendar?.kind === 'failure') failures.push({ source: 'Release calendar', error: String(input.calendar.error) });
  const freshness = contentAge(sources, now);
  for (const t of tiles) {
    const f = freshness.sources.find(x => x.id === t.id);
    if (f) { t.ageDays = f.ageDays; t.fresh = f.status; }
  }
  if (rates) rates.fresh = freshness.sources.find(x => x.id === 'Treasury par yield curve').status;
  return { now, rates, tiles, calendar, freshness, failures };
}
