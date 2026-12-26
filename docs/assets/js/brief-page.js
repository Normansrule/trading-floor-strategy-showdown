// Desk Brief page (docs/BRIEF_SPEC.md). Renders buildBrief() output: every number links to its row in the numbers
// table, every sentence carries its citations, every section ends with the closing line. Nothing here reads any
// stored preference, account or position: the brief depends on the chosen data series alone.
import { buildBrief, formatNumber, sentenceText, bannedWordsIn, NUMBER_DEFS } from '../../engine/brief.js';
import { $, h, clear, initPage, loadCitations, authorsShort, citationNode } from './common.js';
import { initMarketPicker } from './market-data.js';

initPage();

const anchor = id => 'num-' + id.replace(/\./g, '-');
function setStatus(kind, text) { $('#br-status').dataset.state = kind; $('#br-status-text').textContent = text; }

function renderSentence(sent, numbers, cites) {
  let first = true;
  const nodes = sent.parts.map(p => {
    let text = typeof p === 'string' ? p : formatNumber(p.num, numbers[p.num]);
    if (first && text) { text = text.charAt(0).toUpperCase() + text.slice(1); first = false; }
    return typeof p === 'string' ? text
      : h('a', { class: 'brief__num', href: '#' + anchor(p.num), title: NUMBER_DEFS[p.num].label }, text);
  });
  const refs = sent.cites.map(k => {
    const c = cites.get(k);
    return h('a', { class: 'brief__cite', href: `sources.html#ref-${k}` }, c ? `${authorsShort(c)} ${c.year ?? 'n.d.'}` : k);
  });
  return h('span', { class: 'brief__s' }, nodes, ' ', h('span', { class: 'brief__refs' }, '[', refs.flatMap((r, i) => (i ? ['; ', r] : [r])), ']'), ' ');
}

async function render(series) {
  $('#br-error').textContent = '';
  let brief;
  try {
    brief = buildBrief({ dates: series.dates, ret: series.ret, cash: series.cash, cape: series.cape },
      { title: series.title, synthetic: series.synthetic, priceType: series.priceType });
  } catch (err) {
    setStatus('error', err.message); $('#br-error').textContent = err.message; return;
  }
  // Runtime guard: refuse to show a brief that breaks the wording rules (the tests check the same thing).
  const bad = brief.sections.flatMap(s => s.sentences.flatMap(x => bannedWordsIn(sentenceText(x, brief.numbers))));
  if (bad.length) { const m = `Brief withheld: it would use the words ${[...new Set(bad)].join(', ')}.`; setStatus('error', m); $('#br-error').textContent = m; return; }

  const cites = await loadCitations().catch(() => new Map());
  $('#brief-h').textContent = series.title;
  clear($('#brief-meta')).append(
    `As of ${brief.asOf}`,
    brief.valuationAsOf && brief.valuationAsOf !== brief.asOf ? ` (latest CAPE: ${brief.valuationAsOf})` : '',
    ' · the same text for every reader · written by rules in this browser',
    series.synthetic ? h('span', { class: 'chip chip--sim brief__chip' }, 'Synthetic data') : '');
  clear($('#brief-body')).append(...brief.sections.map(s => h('section', { class: 'brief__sec' + (s.unavailable ? ' brief__sec--off' : ''), 'aria-labelledby': `brief-${s.id}` },
    h('h3', { class: 'brief__sec-title', id: `brief-${s.id}` }, s.title),
    h('p', { class: 'brief__text' }, s.sentences.map(x => renderSentence(x, brief.numbers, cites))),
    h('p', { class: 'brief__close' }, s.closing))));

  const rows = Object.keys(NUMBER_DEFS).filter(id => id in brief.numbers).map(id => h('tr', { id: anchor(id) },
    h('td', { class: 'txt' }, NUMBER_DEFS[id].label, h('span', { class: 'sub' }, id)),
    h('td', { class: 'strong' }, formatNumber(id, brief.numbers[id])),
    h('td', { class: 'txt' }, NUMBER_DEFS[id].how)));
  clear($('#brief-numbers')).append(h('table', { class: 'data' },
    h('caption', { class: 'visually-hidden' }, 'Every number in the Desk Brief, its value and how it is computed'),
    h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, 'Number'), h('th', { scope: 'col' }, 'Value'), h('th', { scope: 'col', class: 'txt' }, 'How it is computed'))),
    h('tbody', {}, rows)));

  const keys = [...new Set(brief.sections.flatMap(s => s.sentences.flatMap(x => x.cites)))];
  clear($('#brief-refs')).append(...keys.filter(k => cites.get(k)).map(k => citationNode(cites.get(k))));
  setStatus('done', `Brief written for ${brief.asOf}.`);
}

async function boot() {
  await initMarketPicker($('#market-picker'), series => { render(series); }, setStatus);
}
boot().catch(err => { $('#br-error').textContent = err.message; setStatus('error', err.message); });
