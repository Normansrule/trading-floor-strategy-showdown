// Point-in-time ("as known then") data, freshness and read outcomes: groundwork for the G5 macro board.
//
// Records follow the shape of ALFRED vintages (Federal Reserve Bank of St. Louis): each observation `date` has one
// record per published value, valid from `realtimeStart` to `realtimeEnd` (inclusive, 'YYYY-MM-DD';
// '9999-12-31' = still current). A backtest must use asOfSeries(records, day), never the latest revised values,
// or it trades on numbers nobody had (look-ahead bias).
//
// Freshness and read outcomes re-express two ideas from World Monitor's documentation (AGPL-3.0; no code copied):
// a combined feed is only as fresh as its OLDEST source, an undatable payload reports no date rather than a guessed
// one, and a read that FAILED is never treated as an empty result.
// Pure functions: no network, no storage.

export class VintageError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
function checkDay(s, code = 'invalid_as_of') {
  const m = DAY_RE.exec(String(s));
  const ok = m && Number(m[2]) >= 1 && Number(m[2]) <= 12 && Number(m[3]) >= 1 && Number(m[3]) <= 31;
  if (!ok) throw new VintageError(code, `Not a date in YYYY-MM-DD form: ${s}`);
  return s;
}

function validate(records) {
  const byDate = new Map();
  for (const r of records) {
    checkDay(r.date, 'bad_vintage'); checkDay(r.realtimeStart, 'bad_vintage'); checkDay(r.realtimeEnd, 'bad_vintage');
    if (r.realtimeEnd < r.realtimeStart) throw new VintageError('bad_vintage', `${r.date}: vintage ends before it starts.`);
    if (!Number.isFinite(r.value)) throw new VintageError('bad_vintage', `${r.date}: value is not a number.`);
    if (!byDate.has(r.date)) byDate.set(r.date, []);
    byDate.get(r.date).push(r);
  }
  for (const [d, rs] of byDate) {
    rs.sort((a, b) => (a.realtimeStart < b.realtimeStart ? -1 : 1));
    for (let k = 1; k < rs.length; k++) {
      if (rs[k].realtimeStart <= rs[k - 1].realtimeEnd) throw new VintageError('overlapping_vintages', `${d}: two values were current at once (${rs[k].realtimeStart}).`);
    }
  }
  return [...byDate.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1));
}

/** The series as published on `day`: for each observation date, the value current that day. Dates not yet published are absent. */
export function asOfSeries(records, day) {
  checkDay(day);
  const out = [];
  for (const [date, rs] of validate(records)) {
    const r = rs.find(x => x.realtimeStart <= day && day <= x.realtimeEnd);
    if (r) out.push({ date, value: r.value, knownFrom: r.realtimeStart });
  }
  return out;
}

/** The first published value of every observation (what a real-time investor saw first). */
export function firstRelease(records) {
  return validate(records).map(([date, rs]) => ({ date, value: rs[0].value, knownFrom: rs[0].realtimeStart }));
}

/** The latest published value of every observation (today's revised history). */
export function latestRelease(records) {
  return validate(records).map(([date, rs]) => ({ date, value: rs[rs.length - 1].value, knownFrom: rs[rs.length - 1].realtimeStart }));
}

/** How much the series was revised between first and latest release. */
export function revisionStats(records) {
  const first = firstRelease(records), last = latestRelease(records);
  const d = first.map((f, i) => Math.abs(last[i].value - f.value));
  return {
    n: d.length,
    revised: d.filter(x => x > 0).length,
    meanAbs: d.length ? d.reduce((a, b) => a + b, 0) / d.length : null,
    maxAbs: d.length ? Math.max(...d) : null,
  };
}

const dayNum = s => Date.UTC(Number(s.slice(0, 4)), Number(s.slice(5, 7)) - 1, Number(s.slice(8, 10))) / 86400000;

/**
 * Freshness of several sources. Each source: { id, newest: 'YYYY-MM-DD' | null, budgetDays }.
 * A source is 'stale' when its newest observation is older than its budget, 'undatable' when it has no date.
 * The combined status is that of the OLDEST datable source, or 'undatable' if none is datable; any stale source
 * makes the whole 'stale'.
 */
export function contentAge(sources, now) {
  checkDay(now);
  const rows = sources.map(s => {
    if (s.newest == null) return { id: s.id, newest: null, ageDays: null, budgetDays: s.budgetDays, status: 'undatable' };
    checkDay(s.newest, 'bad_source_date');
    const ageDays = dayNum(now) - dayNum(s.newest);
    return { id: s.id, newest: s.newest, ageDays, budgetDays: s.budgetDays, status: ageDays > s.budgetDays ? 'stale' : 'fresh' };
  });
  const dated = rows.filter(r => r.ageDays !== null);
  const oldest = dated.length ? dated.reduce((a, b) => (b.ageDays > a.ageDays ? b : a)) : null;
  const status = !dated.length ? 'undatable' : rows.some(r => r.status === 'stale') ? 'stale' : 'fresh';
  return { sources: rows, oldest, status };
}

/**
 * Combine reads that each report 'hit' (with value), 'miss' (legitimately empty) or 'failure' (did not complete).
 * Any failure makes the whole read abstain and hand on no values, so an outage never becomes a confident empty answer.
 */
export function combineReads(reads) {
  const failed = [];
  const values = {};
  for (const r of reads) {
    if (r.kind === 'hit') values[r.id] = r.value;
    else if (r.kind === 'miss') values[r.id] = null;
    else if (r.kind === 'failure') failed.push({ id: r.id, error: r.error ?? 'unknown' });
    else throw new Error(`Read ${r.id}: kind must be hit, miss or failure.`);
  }
  return failed.length ? { kind: 'abstain', failed } : { kind: 'ok', values, failed };
}
