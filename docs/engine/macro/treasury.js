// U.S. Department of the Treasury "Daily Treasury Par Yield Curve Rates": download URL and CSV parser.
//
// Pure functions: no network, no storage. The CSV is the "Download CSV" file Treasury serves for one calendar year
// (newest day first, dates MM/DD/YYYY, yields in percent). Columns are read BY NAME, not by position: Treasury has
// added tenors before (the 1.5-month column), so an unknown column is ignored and a missing required one is an error.
// Source notes and what was verified when: docs/MACRO_SPEC.md §3.

export class TreasuryError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

export const TREASURY_HOST = 'home.treasury.gov';

/** One year of the daily par yield curve as CSV. */
export function treasuryCsvUrl(year) {
  if (!Number.isInteger(year) || year < 1990 || year > 2100) throw new TreasuryError('bad_year', `Year out of range: ${year}`);
  return `https://${TREASURY_HOST}/resource-center/data-chart-center/interest-rates/daily-treasury-rates.csv/${year}/all`
    + `?type=daily_treasury_yield_curve&field_tdr_date_value=${year}&page&_format=csv`;
}

/** Column name → maturity in years. */
export const TENORS = {
  '1 Mo': 1 / 12, '1.5 Month': 1.5 / 12, '2 Mo': 2 / 12, '3 Mo': 3 / 12, '4 Mo': 4 / 12, '6 Mo': 6 / 12,
  '1 Yr': 1, '2 Yr': 2, '3 Yr': 3, '5 Yr': 5, '7 Yr': 7, '10 Yr': 10, '20 Yr': 20, '30 Yr': 30,
};
/** Columns the board cannot do without (the spreads use them). */
export const REQUIRED = ['3 Mo', '2 Yr', '10 Yr'];

const MAX_ROWS = 400; // one year of business days is about 250

function splitCsvLine(line) {
  // Treasury's file has no quoted commas; strip optional quotes around each field.
  return line.split(',').map(f => f.trim().replace(/^"(.*)"$/, '$1'));
}

/**
 * Parse one year's CSV → rows sorted OLDEST first: { date: 'YYYY-MM-DD', yields: { '<column>': number|null } }.
 * An empty cell (a tenor not quoted that day) is null, never zero.
 */
export function parseTreasuryCsv(text) {
  if (typeof text !== 'string') throw new TreasuryError('bad_payload', 'Expected CSV text.');
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/).filter(l => l.trim() !== '');
  if (!lines.length) throw new TreasuryError('bad_payload', 'Empty file.');
  if (lines.length - 1 > MAX_ROWS) throw new TreasuryError('bad_payload', `More rows than one year can have (${lines.length - 1}).`);
  const head = splitCsvLine(lines[0]);
  if (head[0] !== 'Date') throw new TreasuryError('bad_header', `First column is "${head[0]}", expected "Date".`);
  const cols = head.map((h, i) => (i > 0 && h in TENORS ? h : null));
  for (const r of REQUIRED) if (!cols.includes(r)) throw new TreasuryError('bad_header', `Column "${r}" is missing.`);
  const seen = new Set();
  const rows = [];
  for (let k = 1; k < lines.length; k++) {
    const f = splitCsvLine(lines[k]);
    if (f.length !== head.length) throw new TreasuryError('bad_row', `Row ${k}: ${f.length} fields, header has ${head.length}.`);
    const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(f[0]);
    if (!m) throw new TreasuryError('bad_row', `Row ${k}: date "${f[0].slice(0, 12)}" is not MM/DD/YYYY.`);
    const date = `${m[3]}-${m[1]}-${m[2]}`;
    if (seen.has(date)) throw new TreasuryError('bad_row', `Row ${k}: ${date} appears twice.`);
    seen.add(date);
    const yields = {};
    cols.forEach((c, i) => {
      if (!c) return;
      const s = f[i];
      if (s === '' || s === 'N/A') { yields[c] = null; return; }
      if (!/^-?\d+(\.\d+)?$/.test(s)) throw new TreasuryError('bad_row', `Row ${k}, ${c}: "${s.slice(0, 12)}" is not a number.`);
      const v = Number(s);
      if (v < -5 || v > 30) throw new TreasuryError('bad_row', `Row ${k}, ${c}: ${v}% is outside any plausible yield.`);
      yields[c] = v;
    });
    rows.push({ date, yields });
  }
  rows.sort((a, b) => (a.date < b.date ? -1 : 1));
  return rows;
}

/** Merge several years' rows (each oldest first) into one oldest-first list; a date in two files is an error. */
export function mergeTreasuryYears(...years) {
  const all = years.flat();
  const dates = new Set();
  for (const r of all) {
    if (dates.has(r.date)) throw new TreasuryError('bad_row', `${r.date} appears in two files.`);
    dates.add(r.date);
  }
  return all.sort((a, b) => (a.date < b.date ? -1 : 1));
}
