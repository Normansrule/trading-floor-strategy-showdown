// FRED® and ALFRED® (Federal Reserve Bank of St. Louis) API: request URLs and response parsers for the macro board.
//
// Pure functions: no network, no storage, no key handling. The desktop main process builds a URL here, adds the
// user's own API key itself, fetches, and hands the JSON body back to the parsers. Every parser refuses a payload it
// does not understand (FredError with a code) instead of guessing, so a changed or failed response never turns into a
// confident wrong number. Response shapes follow the FRED API documentation (docs/MACRO_SPEC.md §2).

export class FredError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

export const FRED_HOST = 'api.stlouisfed.org';
export const FRED_BASE = `https://${FRED_HOST}/fred`;
/** The notice the FRED API Terms of Use require every application to show (docs/MACRO_SPEC.md §1). */
export const FRED_NOTICE = 'This product uses the FRED® API but is not endorsed or certified by the Federal Reserve Bank of St. Louis.';
export const OPEN_END = '9999-12-31';

const SERIES_RE = /^[A-Z0-9_]{1,30}$/;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const ENDPOINTS = new Set(['series', 'series/observations', 'series/release', 'release/dates']);

function day(s, what) {
  if (!DAY_RE.test(String(s))) throw new FredError('bad_date', `${what}: not a date in YYYY-MM-DD form: ${s}`);
  return s;
}

export function checkSeriesId(id) {
  if (!SERIES_RE.test(String(id))) throw new FredError('bad_series_id', `Not a FRED series id: ${id}`);
  return id;
}

/**
 * The request URL for one FRED endpoint, WITHOUT the api_key (the main process appends it just before the request,
 * so a URL that is logged or shown never carries the key). Only the four endpoints the board uses are allowed.
 */
export function fredUrl(endpoint, params) {
  if (!ENDPOINTS.has(endpoint)) throw new FredError('bad_endpoint', `Endpoint not used by the macro board: ${endpoint}`);
  const u = new URL(`${FRED_BASE}/${endpoint}`);
  for (const [k, v] of Object.entries(params)) {
    if (k === 'api_key') throw new FredError('key_in_params', 'The API key is added by the main process, never here.');
    if (v !== undefined && v !== null) u.searchParams.set(k, String(v));
  }
  u.searchParams.set('file_type', 'json');
  return u.href;
}

/** URL for every vintage of a series' observations from `observationStart` on (ALFRED real-time periods). */
export function vintagesUrl(seriesId, observationStart) {
  checkSeriesId(seriesId); day(observationStart, 'observation_start');
  return fredUrl('series/observations', {
    series_id: seriesId, observation_start: observationStart,
    realtime_start: observationStart, realtime_end: OPEN_END,
  });
}

export const seriesUrl = seriesId => fredUrl('series', { series_id: checkSeriesId(seriesId) });
export const seriesReleaseUrl = seriesId => fredUrl('series/release', { series_id: checkSeriesId(seriesId) });

/** Scheduled dates of one release from `from` on, including dates whose data are not out yet. */
export function releaseDatesUrl(releaseId, from) {
  if (!Number.isInteger(releaseId) || releaseId <= 0) throw new FredError('bad_release_id', `Not a release id: ${releaseId}`);
  day(from, 'realtime_start');
  return fredUrl('release/dates', {
    release_id: releaseId, realtime_start: from, realtime_end: OPEN_END,
    include_release_dates_with_no_data: 'true', sort_order: 'asc',
  });
}

function obj(x, what) {
  if (!x || typeof x !== 'object' || Array.isArray(x)) throw new FredError('bad_payload', `${what}: expected a JSON object.`);
  return x;
}
function arr(x, what) {
  if (!Array.isArray(x)) throw new FredError('bad_payload', `${what}: expected a list.`);
  return x;
}

/** FRED reports an error as { error_code, error_message }; surface it rather than parse it as data. */
function checkApiError(body) {
  if (body && typeof body === 'object' && 'error_code' in body) {
    throw new FredError('api_error', `FRED error ${body.error_code}: ${String(body.error_message ?? '').slice(0, 200)}`);
  }
}

/**
 * series/observations with real-time periods → vintage records for docs/engine/data/vintage.js.
 * FRED writes a missing value as "."; such records are dropped and counted, never read as zero.
 */
export function parseVintages(body) {
  checkApiError(body);
  const rows = arr(obj(body, 'observations response').observations, 'observations');
  const records = [];
  let missing = 0;
  for (const r of rows) {
    obj(r, 'observation');
    const rec = { date: day(r.date, 'date'), realtimeStart: day(r.realtime_start, 'realtime_start'), realtimeEnd: day(r.realtime_end, 'realtime_end') };
    if (r.value === '.') { missing++; continue; }
    if (typeof r.value !== 'string' || !/^-?\d+(\.\d+)?([eE][-+]?\d+)?$/.test(r.value)) {
      throw new FredError('bad_value', `${r.date}: value is not a number: ${String(r.value).slice(0, 20)}`);
    }
    records.push({ ...rec, value: Number(r.value) });
  }
  return { records, missing };
}

/** series → the metadata the board shows, and whether FRED's notes mark the series as copyrighted. */
export function parseSeries(body) {
  checkApiError(body);
  const list = arr(obj(body, 'series response').seriess, 'seriess');
  if (list.length !== 1) throw new FredError('bad_payload', `Expected one series, got ${list.length}.`);
  const s = obj(list[0], 'series');
  const notes = typeof s.notes === 'string' ? s.notes : '';
  return {
    id: checkSeriesId(s.id),
    title: String(s.title ?? ''),
    units: String(s.units ?? ''),
    frequency: String(s.frequency ?? ''),
    seasonalAdjustment: String(s.seasonal_adjustment_short ?? ''),
    lastUpdated: String(s.last_updated ?? ''),
    copyrighted: isCopyrightNotice(notes),
    notes: notes.slice(0, 2000),
  };
}

/**
 * FRED's legal page says series owned by third parties carry a copyright notice in their notes (MACRO_SPEC §1).
 * Matching the word is deliberately broad: a false positive only asks the user one extra question.
 */
export function isCopyrightNotice(notes) {
  return /copyright|©|\(c\)\s*\d{4}/i.test(String(notes));
}

/** series/release → { id, name } of the release the series belongs to. */
export function parseSeriesRelease(body) {
  checkApiError(body);
  const list = arr(obj(body, 'release response').releases, 'releases');
  if (list.length < 1) throw new FredError('bad_payload', 'The series belongs to no release.');
  const r = obj(list[0], 'release');
  if (!Number.isInteger(r.id) || r.id <= 0) throw new FredError('bad_payload', 'Release without a numeric id.');
  return { id: r.id, name: String(r.name ?? '') };
}

/** release/dates → sorted unique 'YYYY-MM-DD' dates. */
export function parseReleaseDates(body) {
  checkApiError(body);
  const list = arr(obj(body, 'release dates response').release_dates, 'release_dates');
  const dates = list.map(r => day(obj(r, 'release date').date, 'release date'));
  return [...new Set(dates)].sort();
}
