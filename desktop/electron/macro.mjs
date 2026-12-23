// Macro board downloads for the desktop app (main process only). No Electron import, so it is unit-tested with plain
// Node and a fake `get`. Design: docs/adr/0002-macro-data-without-a-bridge.md; terms and request list:
// docs/MACRO_SPEC.md.
//
//   • Only two hosts, written out in full; only the FRED endpoints and the Treasury CSV path the board uses.
//   • The FRED API key is appended here, at the last moment, and scrubbed from every error message.
//   • Requests go one at a time, at least MIN_GAP_MS apart (FRED publishes no numeric limit).
//   • A series whose FRED notes carry a copyright notice is downloaded only if confirmCopyright() says yes.
//   • The result is a plain object the main process keeps IN MEMORY; nothing here writes to disk.
import {
  FRED_HOST, vintagesUrl, seriesUrl, seriesReleaseUrl, releaseDatesUrl,
  parseVintages, parseSeries, parseSeriesRelease, parseReleaseDates,
} from '../../docs/engine/macro/fred.js';
import { TREASURY_HOST, treasuryCsvUrl, parseTreasuryCsv, mergeTreasuryYears } from '../../docs/engine/macro/treasury.js';
import { FRED_SERIES, HISTORY_MONTHS } from '../../docs/engine/macro/catalog.js';

export const MACRO_HOSTS = Object.freeze([FRED_HOST, TREASURY_HOST]);
export const MIN_GAP_MS = 500;
export const MAX_RESPONSE_BYTES = 5 * 1024 * 1024;
export const TIMEOUT_MS = 20_000;
export const SESSION_DATA_PATH = '/data/session/macro.json';

const FRED_PATHS = new Set(['/fred/series', '/fred/series/observations', '/fred/series/release', '/fred/release/dates']);
const TREASURY_PATH = /^\/resource-center\/data-chart-center\/interest-rates\/daily-treasury-rates\.csv\/\d{4}\/all$/;

/** May the main process request this URL for the macro board? Exact hosts and paths, https only, no credentials. */
export function isMacroUrl(url) {
  let u;
  try { u = new URL(url); } catch { return false; }
  if (u.protocol !== 'https:' || u.username || u.password || u.port) return false;
  if (u.host === FRED_HOST) return FRED_PATHS.has(u.pathname);
  if (u.host === TREASURY_HOST) return TREASURY_PATH.test(u.pathname);
  return false;
}

/** FRED keys are 32 lower-case letters and digits (FRED API documentation, read 2026-12-23). */
export const isFredKey = k => typeof k === 'string' && /^[a-z0-9]{32}$/.test(k);

export function withKey(url, key) {
  if (!isFredKey(key)) throw new Error('No valid FRED API key.');
  const u = new URL(url);
  if (u.host !== FRED_HOST) throw new Error('The FRED key is only ever sent to FRED.');
  u.searchParams.set('api_key', key);
  return u.href;
}

/** Remove the key from any text (error messages, URLs) before it can be shown or logged. */
export function scrub(text, key) {
  let s = String(text);
  if (key) s = s.split(key).join('[key]');
  return s.replace(/api_key=[^&\s"]*/gi, 'api_key=[key]');
}

/** The first day of the month `months` before `now` ('YYYY-MM-DD'). */
export function monthsBefore(now, months) {
  let y = Number(now.slice(0, 4)), m = Number(now.slice(5, 7)) - months;
  while (m < 1) { m += 12; y--; }
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-01`;
}

/**
 * A request pacer: run() waits until at least `gap` ms have passed since the previous request started.
 * `clock` and `sleep` are injectable for tests.
 */
export function createPacer(gap = MIN_GAP_MS, clock = () => Date.now(), sleep = ms => new Promise(r => setTimeout(r, ms))) {
  let last = -Infinity;
  return async fn => {
    const wait = last + gap - clock();
    if (wait > 0) await sleep(wait);
    last = clock();
    return fn();
  };
}

/**
 * Download everything the board needs.
 * @param {object} o
 * @param {(url: string) => Promise<{ok: boolean, status: number, text: string}>} o.get  does the HTTP GET (main process)
 * @param {string|null} o.key            the user's FRED key, or null (then only the Treasury curve is downloaded)
 * @param {string} o.now                 today, 'YYYY-MM-DD'
 * @param {boolean} [o.includeOptional]  also download optional series
 * @param {(meta) => Promise<boolean>} o.confirmCopyright  asked once per copyrighted series; false skips it
 * @returns {Promise<{kind: 'live', now, generatedAt, input}>}
 */
export async function downloadMacro({ get, key, now, includeOptional = false, confirmCopyright, pacer = createPacer(), generatedAt = new Date().toISOString() }) {
  const request = async url => {
    if (!isMacroUrl(url)) throw new Error('Refused: not on the macro board allowlist.');
    const full = new URL(url).host === FRED_HOST ? withKey(url, key) : url;
    let res;
    try { res = await pacer(() => get(full)); } catch (e) { throw new Error(scrub(e?.message ?? e, key)); }
    if (!res.ok) throw new Error(`HTTP ${res.status}${res.text ? `: ${scrub(res.text, key).slice(0, 160)}` : ''}`);
    if (res.text.length > MAX_RESPONSE_BYTES) throw new Error('Response larger than expected.');
    return res.text;
  };
  const json = async url => {
    const t = await request(url);
    try { return JSON.parse(t); } catch { throw new Error('Response is not JSON.'); }
  };
  const fail = e => scrub(e?.message ?? e, key);

  // Treasury: this year and last year (the one-year spread history and the year-earlier curve need both).
  let treasury;
  try {
    const y = Number(now.slice(0, 4));
    const prev = parseTreasuryCsv(await request(treasuryCsvUrl(y - 1)));
    const cur = parseTreasuryCsv(await request(treasuryCsvUrl(y)));
    treasury = { kind: 'hit', rows: mergeTreasuryYears(prev, cur) };
  } catch (e) { treasury = { kind: 'failure', error: fail(e) }; }

  const series = [];
  const releases = new Map();
  const wanted = FRED_SERIES.filter(s => includeOptional || !s.optional);
  for (const def of FRED_SERIES) {
    if (!wanted.includes(def)) { series.push({ id: def.id, kind: 'skipped', reason: 'Optional series, not requested (Data → Macro board: update data, tick the optional series).' }); continue; }
    if (!key) { series.push({ id: def.id, kind: 'skipped', reason: 'No FRED API key yet (Data → Macro board: set FRED API key).' }); continue; }
    try {
      const meta = parseSeries(await json(seriesUrl(def.id)));
      if (meta.copyrighted && !(await confirmCopyright(meta))) {
        series.push({ id: def.id, kind: 'skipped', reason: 'Copyrighted series: personal use was not confirmed, so it was not downloaded.' });
        continue;
      }
      const { records } = parseVintages(await json(vintagesUrl(def.id, monthsBefore(now, HISTORY_MONTHS))));
      series.push({ id: def.id, kind: 'hit', meta: { id: meta.id, title: meta.title, units: meta.units, frequency: meta.frequency, copyrighted: meta.copyrighted, lastUpdated: meta.lastUpdated }, records });
      const rel = parseSeriesRelease(await json(seriesReleaseUrl(def.id)));
      if (!releases.has(rel.id)) releases.set(rel.id, { id: rel.id, name: rel.name, seriesIds: [] });
      releases.get(rel.id).seriesIds.push(def.id);
    } catch (e) {
      series.push({ id: def.id, kind: 'failure', error: fail(e) });
    }
  }

  let calendar;
  if (!key) calendar = { kind: 'skipped', reason: 'No FRED API key yet.' };
  else {
    try {
      const out = [];
      for (const r of releases.values()) out.push({ ...r, dates: parseReleaseDates(await json(releaseDatesUrl(r.id, now))) });
      calendar = { kind: 'hit', releases: out };
    } catch (e) { calendar = { kind: 'failure', error: fail(e) }; }
  }
  return { kind: 'live', now, generatedAt, input: { treasury, series, calendar } };
}
