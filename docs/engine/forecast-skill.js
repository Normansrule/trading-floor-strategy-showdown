// Forecast skill record (G7): the shape of the TimesFM summary the desktop app saves after a local run
// (desktop/electron/sidecar.mjs writes it, docs/assets/js/lab.js shows it). The same validator runs in both places:
// in the main process before anything is written to disk, and in the page before anything is shown.
// No DOM and no Node APIs here.

export const SUMMARY_SCHEMA = 1;
export const SUMMARY_KIND = 'timesfm-summary';
export const SUMMARY_MAX_BYTES = 2 * 1024 * 1024;
/** The only model whose results may be recorded. TimesFM 3.0 is non-commercial and is refused (TIMESFM_SPEC §1). */
export const ALLOWED_MODEL = 'timesfm-2.5';
export const WINDOW_IDS = ['A', 'B', 'C'];

const MAX_DEPTH = 8;
const MAX_STRING = 600;
const SHA256 = /^[0-9a-f]{64}$/;
const GIT_SHA = /^[0-9a-f]{40}$/;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

function fail(msg) { throw new Error(`TimesFM summary: ${msg}`); }

/** Deep copy that keeps only plain data: finite numbers, booleans, null, short strings, arrays and plain objects. */
function plain(x, path, depth = 0) {
  if (depth > MAX_DEPTH) fail(`${path} is nested too deeply`);
  if (x === null || typeof x === 'boolean') return x;
  if (typeof x === 'number') { if (!Number.isFinite(x)) fail(`${path} is not a finite number`); return x; }
  if (typeof x === 'string') { if (x.length > MAX_STRING) fail(`${path} is too long`); return x; }
  if (Array.isArray(x)) { if (x.length > 10000) fail(`${path} is too long`); return x.map((v, i) => plain(v, `${path}[${i}]`, depth + 1)); }
  if (typeof x === 'object' && Object.getPrototypeOf(x) === Object.prototype) {
    const out = {};
    for (const [k, v] of Object.entries(x)) {
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') fail(`${path} has a forbidden key`);
      if (!/^[A-Za-z0-9 _.=>,-]{1,60}$/.test(k)) fail(`${path} has an unexpected key`);
      out[k] = plain(v, `${path}.${k}`, depth + 1);
    }
    return out;
  }
  fail(`${path} has an unsupported value`);
}

const isInt = x => Number.isInteger(x) && x >= 0;

/**
 * Validate and copy a saved summary. Throws with a plain message on anything unexpected.
 * @param {unknown} raw parsed JSON
 */
export function validateTimesfmSummary(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail('not an object');
  const s = plain(raw, 'summary');
  if (s.schema !== SUMMARY_SCHEMA || s.kind !== SUMMARY_KIND) fail('unknown schema');
  if (s.model !== ALLOWED_MODEL) fail(`model must be ${ALLOWED_MODEL}`);
  if (typeof s.computedAt !== 'string' || Number.isNaN(Date.parse(s.computedAt))) fail('computedAt is not a date');
  const c = s.checkpoint;
  if (!c || c.repo !== 'google/timesfm-2.5-200m-pytorch' || !GIT_SHA.test(c.revision || '') || !SHA256.test(c.sha256 || '')) fail('checkpoint is not the pinned TimesFM 2.5 checkpoint');
  const i = s.input;
  if (!i || !SHA256.test(i.sha256 || '') || !MONTH.test(i.first || '') || !MONTH.test(i.last || '') || !isInt(i.months) || typeof i.synthetic !== 'boolean') fail('input description is incomplete');
  if (!s.windows || typeof s.windows !== 'object') fail('windows missing');
  for (const w of WINDOW_IDS) {
    const r = s.windows[w];
    if (!r || r.window !== w || typeof r.label !== 'string' || !isInt(r.n)) fail(`window ${w} is incomplete`);
    if (r.n >= 3 && (!r.tests || typeof r.tests !== 'object')) fail(`window ${w} has no tests`);
    if (typeof r.powerNote !== 'string') fail(`window ${w} has no power note`);
  }
  if (s.timing != null) {
    const t = s.timing;
    if (!t.pbo || typeof t.pbo.pbo !== 'number' || !t.test || !t.buyHold || !isInt(t.distinctVariants)) fail('timing result is incomplete');
  }
  return s;
}
