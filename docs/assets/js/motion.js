// Motion layer for the site and the floor. Built on anime.js (MIT, vendored in docs/vendor/animejs, no CDN).
//
// Rules this file keeps (tests/js/motion.test.mjs checks them):
// - Decoration only. It never animates a number: values appear in their final form, so nothing on screen
//   is ever a figure that tested code did not produce.
// - prefers-reduced-motion: reduce → the library is not even downloaded, and nothing moves.
// - Only transform and opacity are animated (compositor-only, so it holds 60 frames per second).
// - Content is never left hidden: theme-init.js hides intro blocks for at most 1.5 s before first paint,
//   and boot() always clears that, even if anime.js fails to load.

const REDUCE = '(prefers-reduced-motion: reduce)';
const PENDING = 'motion-pending';
const REVEAL = '.panel, .fig, .card, .term, .term-chart, .floor-about';
const LIB = '../../vendor/animejs/anime.esm.min.js';

let lib = null;          // the anime.js module once loaded, else null
let live = false;        // motion allowed right now

export function motionAllowed() {
  return typeof matchMedia === 'function' && !matchMedia(REDUCE).matches;
}

function release() { document.documentElement.classList.remove(PENDING); }

/** Split a heading's text into word spans for a masked rise. Screen readers keep the original text. */
function splitWords(el) {
  if (el.dataset.split) return [];
  const text = el.textContent.trim();
  if (!text || el.children.length) return [];   // only plain-text headings: never restructure markup
  el.dataset.split = '1';
  el.setAttribute('aria-label', text);
  el.textContent = '';
  const words = [];
  text.split(/\s+/).forEach((w, i, all) => {
    const mask = document.createElement('span');
    mask.className = 'mx-mask';
    mask.setAttribute('aria-hidden', 'true');
    const word = document.createElement('span');
    word.className = 'mx-word';
    word.textContent = w;
    mask.appendChild(word);
    el.appendChild(mask);
    if (i < all.length - 1) el.appendChild(document.createTextNode(' '));
    words.push(word);
  });
  return words;
}

/** A thin accent rule under the page title, drawn left to right. Purely decorative. */
function addRule(intro) {
  if (intro.querySelector('.mx-rule')) return null;
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('class', 'mx-rule');
  svg.setAttribute('viewBox', '0 0 240 6');
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  const line = document.createElementNS(ns, 'line');
  line.setAttribute('x1', '1'); line.setAttribute('y1', '3'); line.setAttribute('x2', '239'); line.setAttribute('y2', '3');
  svg.appendChild(line);
  intro.querySelector('h1')?.after(svg);
  return line;
}

function intro(a) {
  const box = document.querySelector('.page-intro');
  if (!box) return;
  const h1 = box.querySelector('h1');
  const words = h1 ? splitWords(h1) : [];
  const rest = Array.from(box.children).filter(el => el !== h1 && !el.classList.contains('mx-rule'));
  const line = addRule(box);
  const tl = a.createTimeline({ defaults: { ease: 'out(4)' } });
  if (words.length) tl.add(words, { y: { from: '105%', to: '0%' }, duration: 720, delay: a.stagger(45) }, 0);
  if (line) {
    const [drawable] = a.svg.createDrawable(line);
    tl.add(drawable, { draw: ['0 0', '0 1'], duration: 900, ease: 'inOut(3)' }, 160);
  }
  if (rest.length) tl.add(rest, { opacity: { from: 0, to: 1 }, y: { from: 14, to: 0 }, duration: 640, delay: a.stagger(70) }, 220);
}

/** Blocks fade and rise as they scroll into view; blocks visible at load come in as one staggered wave. */
function reveals(a) {
  const els = Array.from(document.querySelectorAll(REVEAL)).filter(el => !el.closest('.page-intro'));
  if (!els.length) return;
  a.set(els, { opacity: 0, y: 18 });
  if (typeof IntersectionObserver !== 'function') { a.set(els, { opacity: 1, y: 0 }); return; }
  let batch = [];
  let queued = false;
  const flush = () => {
    queued = false;
    const now = batch; batch = [];
    a.animate(now, { opacity: 1, y: 0, duration: 680, ease: 'out(4)', delay: a.stagger(80, { start: 120 }) });
  };
  const io = new IntersectionObserver(entries => {
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      io.unobserve(e.target);
      batch.push(e.target);
    }
    if (batch.length && !queued) { queued = true; requestAnimationFrame(flush); }
  }, { rootMargin: '0px 0px -8% 0px', threshold: 0.05 });
  els.forEach(el => io.observe(el));
}

/** Floor: panels tile in from the centre of the grid; badges decode like a terminal coming online. */
function floorOpen(a) {
  const panels = Array.from(document.querySelectorAll('.floor-grid > .fp')).filter(p => p.offsetParent !== null);
  if (panels.length) {
    a.animate(panels, {
      opacity: { from: 0, to: 1 }, scale: { from: 0.97, to: 1 }, y: { from: 10, to: 0 },
      duration: 620, ease: 'out(4)', delay: a.stagger(55, { grid: gridShape(panels), from: 'center' }),
    });
  }
  document.querySelectorAll('.floor-badge:not([data-live])').forEach((b, i) => decode(b, 260 + i * 140)); // data-live: text set by the page later
}

function gridShape(els) {
  const tops = new Set(els.map(e => Math.round(e.getBoundingClientRect().top)));
  const rows = Math.max(1, tops.size);
  return [Math.ceil(els.length / rows), rows];
}

/** Text decode: shade glyphs resolve into the real word, left to right. The real text is set at the end. */
const GLYPHS = '░▒▓█';
function decode(el, delay = 0) {
  if (!lib || !live) return;
  const text = el.textContent;
  if (!el.hasAttribute('aria-label')) el.setAttribute('aria-label', text);
  const state = { p: 0 };
  lib.animate(state, {
    p: 1, duration: 520, delay, ease: 'out(2)',
    onUpdate: () => {
      const k = Math.floor(state.p * text.length);
      let s = text.slice(0, k);
      for (let i = k; i < text.length; i++) s += text[i] === ' ' ? ' ' : GLYPHS[(i + Math.floor(state.p * 40)) % GLYPHS.length];
      el.textContent = s;
    },
    onComplete: () => { el.textContent = text; },
  });
}

// ------------------------------------------------------------------ public hooks used by page scripts

/**
 * Animate a layout change (FLIP: first, last, invert, play). `mutate` changes the DOM; each element in
 * `selector` that stays visible glides from its old box to its new one. Without motion it only mutates.
 */
export function flip(selector, mutate) {
  if (!lib || !live) { mutate(); return; }
  const els = Array.from(document.querySelectorAll(selector));
  const before = new Map(els.map(el => [el, el.getBoundingClientRect()]));
  mutate();
  const moved = [];
  for (const el of els) {
    if (el.offsetParent === null) continue;
    const a = before.get(el);
    const b = el.getBoundingClientRect();
    if (!a || a.width === 0) { moved.push([el, { opacity: { from: 0, to: 1 }, scale: { from: 0.96, to: 1 } }]); continue; }
    const dx = a.left - b.left, dy = a.top - b.top;
    if (Math.abs(dx) < 1 && Math.abs(dy) < 1 && Math.abs(a.width - b.width) < 1) continue;
    moved.push([el, { x: { from: dx, to: 0 }, y: { from: dy, to: 0 } }]);
  }
  moved.forEach(([el, props], i) => lib.animate(el, { ...props, duration: 560, delay: i * 18, ease: 'inOut(4)' }));
}

/** A short spring pop, for a step completed or an order filled. */
export function pop(el) {
  if (!lib || !live || !el) return;
  lib.animate(el, { scale: [{ to: 1.06, duration: 120, ease: 'out(3)' }, { to: 1, duration: 420, ease: 'out(4)' }] });
}

/** Run a decode on an element whose text just changed (e.g. a status word). */
export { decode };

/** Entry point, called once from initPage(). Never throws; always clears the pre-paint hide. */
export async function boot() {
  live = motionAllowed();
  if (!live) { release(); return; }
  try {
    lib = await import(LIB);
    if (!motionAllowed()) { live = false; return; }
    const page = document.body.classList.contains('floor-page') ? 'floor' : 'site';
    intro(lib);
    reveals(lib);
    if (page === 'floor') floorOpen(lib);
    matchMedia(REDUCE).addEventListener?.('change', e => {
      live = !e.matches;
      if (!e.matches) return;
      const els = document.querySelectorAll(`${REVEAL}, .fp, .mx-word`);
      lib.remove(els);
      els.forEach(el => { el.style.opacity = ''; el.style.transform = ''; });
    });
  } catch {
    lib = null; live = false;
    document.querySelectorAll(REVEAL).forEach(el => { el.style.opacity = ''; el.style.transform = ''; });
  } finally {
    release();
  }
}
