// SEC EDGAR filings: request URLs, response parsers and the panel's summary. Pure functions, no network, no DOM, so
// the desktop main process (desktop/electron/edgar.mjs), the page (docs/assets/js/filings.js) and the tests share them.
// Terms and formats: docs/FILINGS_SPEC.md.
//
// EDGAR's terms (www.sec.gov "Accessing EDGAR Data" and the Privacy and Security Policy, read 2026-12-25): at most
// 10 requests per second per user, a declared User-Agent naming who you are with a contact email, no API keys, and
// data.sec.gov sends no CORS headers (so only the desktop main process can call it, never a web page).

export const EDGAR_DATA_HOST = 'data.sec.gov';
export const EDGAR_WWW_HOST = 'www.sec.gov';
export const TICKERS_URL = 'https://www.sec.gov/files/company_tickers.json';
export const EDGAR_NOTICE = 'Filing data from SEC EDGAR (U.S. Securities and Exchange Commission). This app is not affiliated with or endorsed by the SEC.';
export const APP_NAME = 'Trading Floor Strategy Showdown';

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** A 10-digit Central Index Key (CIK) with leading zeros, from a number or digit string of 1–10 digits. */
export function padCik(cik) {
  const s = String(cik).trim();
  if (!/^\d{1,10}$/.test(s) || /^0+$/.test(s)) throw new Error(`Not a CIK: ${s.slice(0, 20)}`);
  return s.padStart(10, '0');
}

export const submissionsUrl = cik => `https://${EDGAR_DATA_HOST}/submissions/CIK${padCik(cik)}.json`;

/**
 * What the user typed: a CIK (digits) or a ticker (letters, digits, '.', '-'; EDGAR writes class shares as BRK-B).
 * @returns {{kind: 'cik', cik: string} | {kind: 'ticker', ticker: string}}
 */
export function parseQuery(text) {
  const s = String(text ?? '').trim().toUpperCase();
  if (/^\d{1,10}$/.test(s)) return { kind: 'cik', cik: padCik(s) };
  if (/^[A-Z][A-Z0-9]{0,9}([.-][A-Z0-9]{1,4})?$/.test(s)) return { kind: 'ticker', ticker: s.replace('.', '-') };
  throw new Error('Type a ticker (for example MSFT or BRK-B) or a CIK number (up to 10 digits).');
}

/** A plausible contact email for the User-Agent. Deliberately strict: no spaces, quotes, angle brackets or controls. */
export function isContactEmail(email) {
  return typeof email === 'string' && email.length <= 254 && /^[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/.test(email)
    && !/\.\./.test(email);
}

/** EDGAR asks for "Sample Company Name AdminContact@<sample company domain>.com": who is asking, and how to reach them. */
export function userAgent(email, version = '') {
  if (!isContactEmail(email)) throw new Error('EDGAR needs a valid contact email in the User-Agent.');
  return `${APP_NAME}${version ? `/${version}` : ''} ${email}`;
}

/** company_tickers.json: {"0": {"cik_str": 320193, "ticker": "AAPL", "title": "Apple Inc."}, …} → Map ticker → entry. */
export function parseTickers(json) {
  if (!json || typeof json !== 'object' || Array.isArray(json)) throw new Error('Ticker file: unexpected format.');
  const out = new Map();
  for (const row of Object.values(json)) {
    if (!row || typeof row.ticker !== 'string' || !Number.isInteger(row.cik_str) || typeof row.title !== 'string') {
      throw new Error('Ticker file: unexpected row.');
    }
    const t = row.ticker.toUpperCase();
    if (!out.has(t)) out.set(t, { ticker: t, cik: padCik(row.cik_str), title: row.title });
  }
  if (!out.size) throw new Error('Ticker file: empty.');
  return out;
}

const RECENT_FIELDS = ['accessionNumber', 'filingDate', 'reportDate', 'form', 'primaryDocument', 'primaryDocDescription'];

/** The archive folder and documents of one filing on www.sec.gov. */
export function filingLinks(cik, accessionNumber, primaryDocument) {
  if (!/^\d{10}-\d{2}-\d{6}$/.test(accessionNumber)) throw new Error(`Not an accession number: ${String(accessionNumber).slice(0, 30)}`);
  const folder = `https://${EDGAR_WWW_HOST}/Archives/edgar/data/${Number(padCik(cik))}/${accessionNumber.replace(/-/g, '')}`;
  const doc = primaryDocument && /^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/.test(primaryDocument) && !primaryDocument.includes('..')
    ? `${folder}/${primaryDocument}` : null;
  return { index: `${folder}/${accessionNumber}-index.htm`, document: doc };
}

/**
 * submissions/CIK##########.json → company and its recent filings, newest first.
 * filings.recent is a "compact columnar data array": parallel arrays, one entry per filing (SEC: at least a year or
 * 1,000 filings, whichever is more). Older filings sit in extra files listed in filings.files; the panel does not
 * fetch them and says how many filings they hold.
 */
export function parseSubmissions(json) {
  if (!json || typeof json !== 'object') throw new Error('Submissions: unexpected format.');
  const cik = padCik(json.cik);
  const recent = json.filings?.recent;
  if (!recent || !Array.isArray(recent.accessionNumber)) throw new Error('Submissions: no recent filings array.');
  const n = recent.accessionNumber.length;
  for (const f of RECENT_FIELDS) {
    if (!Array.isArray(recent[f]) || recent[f].length !== n) throw new Error(`Submissions: field ${f} is missing or has the wrong length.`);
  }
  const filings = [];
  for (let i = 0; i < n; i++) {
    const filingDate = recent.filingDate[i];
    if (!DAY.test(filingDate)) throw new Error(`Submissions: bad filing date ${String(filingDate).slice(0, 20)}.`);
    const reportDate = DAY.test(recent.reportDate[i]) ? recent.reportDate[i] : null; // empty for many forms
    const form = String(recent.form[i]);
    const links = filingLinks(cik, recent.accessionNumber[i], recent.primaryDocument[i]);
    filings.push({
      accessionNumber: recent.accessionNumber[i], form, group: formGroup(form), filingDate, reportDate,
      description: String(recent.primaryDocDescription[i] || ''), ...links,
    });
  }
  filings.sort((a, b) => (a.filingDate < b.filingDate ? 1 : a.filingDate > b.filingDate ? -1 : a.accessionNumber < b.accessionNumber ? 1 : -1));
  const files = Array.isArray(json.filings.files) ? json.filings.files : [];
  return {
    cik,
    name: String(json.name || ''),
    tickers: Array.isArray(json.tickers) ? json.tickers.map(String) : [],
    exchanges: Array.isArray(json.exchanges) ? json.exchanges.map(x => (x ? String(x) : '')) : [],
    sicDescription: String(json.sicDescription || ''),
    fiscalYearEnd: /^\d{4}$/.test(json.fiscalYearEnd || '') ? json.fiscalYearEnd : null,
    filings,
    olderFilings: files.reduce((s, f) => s + (Number.isInteger(f?.filingCount) ? f.filingCount : 0), 0),
  };
}

// Form groups for the filter. Plain descriptions of what each form is, from the form names; no judgement.
export const FORM_GROUPS = Object.freeze([
  { id: 'annual', label: 'Annual reports', forms: ['10-K', '10-K/A', '10-KT', '20-F', '20-F/A', '40-F', '40-F/A'] },
  { id: 'quarterly', label: 'Quarterly reports', forms: ['10-Q', '10-Q/A', '10-QT'] },
  { id: 'current', label: 'Current reports', forms: ['8-K', '8-K/A', '6-K', '6-K/A'] },
  { id: 'insider', label: 'Insider transactions', forms: ['3', '3/A', '4', '4/A', '5', '5/A', '144'] },
  { id: 'ownership', label: 'Ownership (5 % and funds)', forms: ['SC 13D', 'SC 13D/A', 'SC 13G', 'SC 13G/A', 'SCHEDULE 13D', 'SCHEDULE 13D/A', 'SCHEDULE 13G', 'SCHEDULE 13G/A', '13F-HR', '13F-HR/A'] },
  { id: 'proxy', label: 'Proxy statements', forms: ['DEF 14A', 'DEFA14A', 'PRE 14A', 'DEFM14A'] },
  { id: 'registration', label: 'Registrations and prospectuses', forms: ['S-1', 'S-1/A', 'S-3', 'S-3/A', 'S-4', 'S-8', 'F-1', 'F-3', '424B1', '424B2', '424B3', '424B4', '424B5'] },
]);
const FORM_TO_GROUP = new Map(FORM_GROUPS.flatMap(g => g.forms.map(f => [f, g.id])));
export const formGroup = form => FORM_TO_GROUP.get(String(form).toUpperCase()) ?? 'other';

/** The day `days` before `day` ('YYYY-MM-DD', UTC calendar). */
export function daysBefore(day, days) {
  const t = Date.UTC(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8, 10)) - days * 86_400_000;
  return new Date(t).toISOString().slice(0, 10);
}

/**
 * The panel's summary: for each form group, how many filings in the 365 days up to `now` (inclusive), and the latest
 * annual and quarterly report (filing date and period). Counts only; nothing here rates the company.
 */
export function summarize(company, now) {
  if (!DAY.test(now)) throw new Error('now must be YYYY-MM-DD');
  const from = daysBefore(now, 365);
  const inYear = company.filings.filter(f => f.filingDate > from && f.filingDate <= now);
  const groups = [...FORM_GROUPS.map(g => g.id), 'other'].map(id => ({ id, count: inYear.filter(f => f.group === id).length }));
  const latest = id => {
    const f = company.filings.find(x => x.group === id && x.filingDate <= now);
    return f ? { form: f.form, filingDate: f.filingDate, reportDate: f.reportDate, accessionNumber: f.accessionNumber } : null;
  };
  return {
    from, now, total: inYear.length, groups,
    latestAnnual: latest('annual'), latestQuarterly: latest('quarterly'),
    newest: company.filings[0]?.filingDate ?? null,
  };
}

/** Filter for the table: a group id or 'all', and an optional form search ("8-K"). */
export function filterFilings(filings, { group = 'all', form = '' } = {}) {
  const q = String(form).trim().toUpperCase();
  return filings.filter(f => (group === 'all' || f.group === group) && (!q || f.form.toUpperCase().includes(q)));
}
