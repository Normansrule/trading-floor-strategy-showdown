// SYNTHETIC EDGAR submissions for the website and the tests: an invented company, written in the shape of
// data.sec.gov/submissions/CIK##########.json (docs/FILINGS_SPEC.md §2). Nothing here is a real filing. The CIK
// 9999999999 is far above any CIK EDGAR has issued, and the page shows no sec.gov links in synthetic mode.
export const SYNTHETIC_CIK = '9999999999';
export const SYNTHETIC_NOW = '2026-12-23';

function rng(seed) { // mulberry32: small, deterministic
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const iso = t => new Date(t).toISOString().slice(0, 10);
const utc = (y, m, d) => Date.UTC(y, m - 1, d);

/** @returns {object} a submissions-shaped JSON object, newest filing first */
export function syntheticSubmissions(seed = 6) {
  const r = rng(seed);
  const rows = [];
  let seq = 1;
  const add = (form, filed, period, doc, desc) => rows.push({
    accessionNumber: `9999999999-${String(filed.slice(2, 4))}-${String(seq++).padStart(6, '0')}`,
    filingDate: filed, reportDate: period, form, primaryDocument: doc, primaryDocDescription: desc,
  });
  for (const y of [2024, 2025, 2026]) {
    add('10-K', iso(utc(y, 2, 20 + Math.floor(r() * 8))), `${y - 1}-12-31`, `synth-${y - 1}1231.htm`, '10-K');
    add('DEF 14A', iso(utc(y, 3, 25 + Math.floor(r() * 4))), '', 'synth-proxy.htm', 'DEF 14A');
    for (const [m, end] of [[5, '03-31'], [8, '06-30'], [11, '09-30']]) {
      if (utc(y, m, 10) > utc(2026, 12, 23)) continue;
      add('10-Q', iso(utc(y, m, 1 + Math.floor(r() * 9))), `${y}-${end}`, `synth-${y}${end.replace('-', '')}.htm`, '10-Q');
    }
    for (let k = 0; k < 6; k++) {
      const filed = iso(utc(y, 1 + Math.floor(r() * 12), 1 + Math.floor(r() * 28)));
      if (filed <= '2026-12-23') add('8-K', filed, filed, 'synth-8k.htm', '8-K');
    }
    for (let k = 0; k < 9; k++) {
      const filed = iso(utc(y, 1 + Math.floor(r() * 12), 1 + Math.floor(r() * 28)));
      if (filed <= '2026-12-23') add('4', filed, filed, 'xslF345X05/form4.xml', 'FORM 4');
    }
  }
  add('SC 13G/A', '2026-02-11', '', 'synth-13g.txt', 'SC 13G/A');
  add('S-8', '2025-06-02', '', 'synth-s8.htm', 'S-8');
  rows.sort((a, b) => (a.filingDate < b.filingDate ? 1 : -1));
  const col = k => rows.map(x => x[k]);
  return {
    cik: SYNTHETIC_CIK.replace(/^0+/, ''),
    entityType: 'operating',
    sicDescription: 'Synthetic example (not a real industry code)',
    name: 'Example Synthetic Corp (SYNTHETIC)',
    tickers: ['SYNTH'],
    exchanges: ['SIM'],
    fiscalYearEnd: '1231',
    filings: {
      recent: {
        accessionNumber: col('accessionNumber'), filingDate: col('filingDate'), reportDate: col('reportDate'),
        form: col('form'), primaryDocument: col('primaryDocument'), primaryDocDescription: col('primaryDocDescription'),
      },
      files: [{ name: 'CIK9999999999-submissions-001.json', filingCount: 212, filingFrom: '2001-01-01', filingTo: '2023-12-31' }],
    },
  };
}
