// SEC filings page (docs/filings.html). Data: the desktop app's in-memory session file when it exists
// (app://showdown/data/session/filings.json, made by the main process after a lookup), otherwise a SYNTHETIC
// company. Counts come from summarize() (docs/engine/filings/edgar.js). Values are written with textContent only;
// links are built by the engine from checked accession numbers and point to www.sec.gov only.
import { $, h, clear, initPage } from './common.js';
import { parseSubmissions, summarize, filterFilings, FORM_GROUPS, EDGAR_WWW_HOST } from '../../engine/filings/edgar.js';
import { syntheticSubmissions, SYNTHETIC_NOW } from '../../engine/filings/synthetic.js';

const SESSION_URL = 'data/session/filings.json';
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const SEC_PREFIX = `https://${EDGAR_WWW_HOST}/Archives/edgar/data/`;

async function loadInput() {
  try {
    const res = await fetch(SESSION_URL, { cache: 'no-store' });
    if (res.ok) {
      const body = await res.json();
      if (body && body.kind === 'live' && body.company && Array.isArray(body.company.filings) && DAY.test(body.now)) return { live: true, ...body };
    }
  } catch { /* website, or the desktop app before a lookup: fall through to synthetic */ }
  return { live: false, now: SYNTHETIC_NOW, company: parseSubmissions(syntheticSubmissions()) };
}

const GROUP_LABEL = new Map([...FORM_GROUPS.map(g => [g.id, g.label]), ['other', 'Other forms']]);
const secLink = (href, text, label) => (typeof href === 'string' && href.startsWith(SEC_PREFIX)
  ? h('a', { href, rel: 'noopener noreferrer', 'aria-label': label }, text) : null);
const reportCell = r => (r ? `${r.form} for ${r.reportDate ?? 'period not stated'}, filed ${r.filingDate}` : 'none in the recent list');

function renderMode(src) {
  if (src.live) {
    const badge = $('#mode-badge');
    badge.textContent = 'SEC EDGAR';
    badge.className = 'floor-badge floor-badge--paper';
    badge.title = 'Looked up by the desktop app at your request; held in memory only';
    $('#mode-msg').textContent = `Looked up ${src.generatedAt.replace('T', ' ').slice(0, 16)} UTC for "${src.query}". Filings appear on EDGAR when accepted; this list is a snapshot from that moment. Held in memory only: quitting the app discards it.`;
    $('#notice').firstChild.textContent = 'SEC filings · data from SEC EDGAR, looked up at your request and held in memory only · not investment advice. ';
    $('#source').textContent = 'data.sec.gov';
  } else {
    $('#mode-msg').textContent = 'Synthetic example: an invented company with invented filings. The desktop app looks up real companies on SEC EDGAR.';
    $('#source').textContent = 'synthetic';
  }
  $('#as-of').textContent = src.live ? src.generatedAt.replace('T', ' ').slice(0, 16) + ' UTC' : src.now;
}

function renderCompany(src, c, sum) {
  $('#co-name').textContent = c.name || '—';
  $('#co-cik').textContent = c.cik;
  $('#co-tickers').textContent = c.tickers.length ? c.tickers.map((t, i) => (c.exchanges[i] ? `${t} (${c.exchanges[i]})` : t)).join(', ') : '—';
  $('#co-sic').textContent = c.sicDescription || '—';
  $('#co-fye').textContent = c.fiscalYearEnd ? `${c.fiscalYearEnd.slice(0, 2)}-${c.fiscalYearEnd.slice(2)} (month-day)` : '—';
  $('#co-annual').textContent = reportCell(sum.latestAnnual);
  $('#co-quarterly').textContent = reportCell(sum.latestQuarterly);
  $('#co-meta').textContent = src.live ? 'SEC EDGAR' : 'SYNTHETIC';
}

function renderSummary(sum) {
  const body = clear($('#sum-body'));
  for (const g of sum.groups) {
    const forms = FORM_GROUPS.find(x => x.id === g.id)?.forms.filter(f => !f.includes('/A')).slice(0, 3).join(', ') ?? 'everything else';
    body.appendChild(h('tr', {}, h('th', { scope: 'row' }, GROUP_LABEL.get(g.id)), h('td', { class: 'dim' }, forms), h('td', { class: 'r num' }, String(g.count))));
  }
  body.appendChild(h('tr', {}, h('th', { scope: 'row' }, 'Total'), h('td', {}), h('td', { class: 'r num' }, String(sum.total))));
  $('#sum-meta').textContent = `${sum.from} to ${sum.now}`;
}

function renderList(src, c) {
  const group = $('#group').value;
  const rows = filterFilings(c.filings, { group, form: $('#form').value });
  const body = clear($('#list-body'));
  const shown = rows.slice(0, 200);
  for (const f of shown) {
    const links = src.live
      ? [secLink(f.document, 'Document', `${f.form} filed ${f.filingDate}: document on sec.gov`), ' ', secLink(f.index, 'Index', `${f.form} filed ${f.filingDate}: filing index on sec.gov`)]
      : [h('span', { class: 'dim' }, 'synthetic, no link')];
    body.appendChild(h('tr', {},
      h('td', { class: 'num' }, f.filingDate), h('td', {}, f.form), h('td', { class: 'num' }, f.reportDate ?? '—'),
      h('td', {}, f.description || GROUP_LABEL.get(f.group)), h('td', { class: 'num dim' }, f.accessionNumber), h('td', {}, links)));
  }
  $('#list-empty').hidden = rows.length > 0;
  $('#list-meta').textContent = rows.length > shown.length ? `newest ${shown.length} of ${rows.length}` : `${rows.length} of ${c.filings.length}`;
  const older = $('#list-older');
  older.hidden = !c.olderFilings;
  older.textContent = c.olderFilings ? `EDGAR lists ${c.olderFilings} older filings in separate files; this panel shows only the recent list.` : '';
}

async function main() {
  initPage();
  const src = await loadInput();
  let sum;
  try {
    sum = summarize(src.company, src.now);
  } catch (e) {
    $('#mode-msg').textContent = `The data could not be read: ${e.message}`;
    $('#mode-msg').dataset.kind = 'err';
    return;
  }
  const sel = $('#group');
  for (const g of [...FORM_GROUPS.map(x => x.id), 'other']) sel.appendChild(h('option', { value: g }, GROUP_LABEL.get(g)));
  renderMode(src);
  renderCompany(src, src.company, sum);
  renderSummary(sum);
  renderList(src, src.company);
  sel.addEventListener('change', () => renderList(src, src.company));
  $('#form').addEventListener('input', () => renderList(src, src.company));
}

main();
