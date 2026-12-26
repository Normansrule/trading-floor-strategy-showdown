// Dark Luxe look: contrast of every token pair (WCAG AA), the vendored display font, and motion that stays
// decorative (transform and opacity only, never under prefers-reduced-motion).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const css = readFileSync('docs/assets/css/site.css', 'utf8');

/** Custom properties declared in the first rule whose selector is exactly `sel`. */
function tokens(sel) {
  const at = css.indexOf(`${sel} {`);
  assert.ok(at > -1, `rule ${sel} exists`);
  const body = css.slice(at + sel.length + 2, css.indexOf('\n}', at));
  return Object.fromEntries([...body.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map(m => [m[1], m[2].trim()]));
}

function luminance(hex) {
  const h = hex.replace('#', '');
  const [r, g, b] = [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16) / 255)
    .map(v => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
export function contrast(a, b) {
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

const light = tokens(':root');
const dark = { ...light, ...tokens(':root[data-theme="dark"]') };
const floor = tokens('.floor-root');

// [text, background, minimum]: 4.5 for text, 3 for focus rings and input borders (non-text contrast)
const SITE_PAIRS = [
  ...['--ink', '--ink-2', '--ink-3', '--accent'].flatMap(t => ['--page', '--surface', '--surface-2'].map(b => [t, b, 4.5])),
  ['--accent-ink', '--accent', 4.5], ['--ink', '--accent-wash', 4.5], ['--accent', '--accent-wash', 4.5],
  ['--caution-ink', '--caution-bg', 4.5], ['--danger', '--danger-bg', 4.5], ['--danger', '--surface', 4.5],
  ['--focus', '--page', 3], ['--focus', '--surface', 3], ['--rule-strong', '--surface', 3],
];

for (const [name, t] of [['Ivory (light)', light], ['Dark Luxe', dark]]) {
  test(`${name}: every text and control pair meets WCAG AA`, () => {
    for (const [fg, bg, min] of SITE_PAIRS) {
      const r = contrast(t[fg], t[bg]);
      assert.ok(r >= min, `${fg} ${t[fg]} on ${bg} ${t[bg]}: ${r.toFixed(2)} < ${min}`);
    }
  });
  test(`${name}: every gold-leaf stop is readable on the page (titles are gold leaf)`, () => {
    const stops = t['--gold-leaf'].match(/#[0-9a-f]{6}/gi);
    assert.ok(stops.length >= 3);
    for (const s of stops) assert.ok(contrast(s, t['--page']) >= 4.5, `${s} on ${t['--page']}`);
  });
}

test('Dark Luxe: primary buttons (gold leaf) keep their dark label readable on every stop', () => {
  for (const s of dark['--gold-leaf'].match(/#[0-9a-f]{6}/gi)) {
    assert.ok(contrast(dark['--accent-ink'], s) >= 4.5, `${dark['--accent-ink']} on ${s}`);
  }
});

test('the no-script fallback for a dark system setting repeats the Dark Luxe tokens exactly', () => {
  const at = css.indexOf(':root:not([data-theme]) {');
  assert.ok(at > -1);
  const body = css.slice(at, css.indexOf('}', at));
  for (const [k, v] of Object.entries(tokens(':root[data-theme="dark"]'))) assert.ok(body.includes(`${k}: ${v};`), k);
});

test('floor: text, gains, losses, gold and caution hues meet AA on every panel colour', () => {
  for (const fg of ['--f-ink', '--f-dim', '--f-faint', '--f-up', '--f-down', '--f-accent', '--f-amber']) {
    for (const bg of ['--f-bg', '--f-panel', '--f-panel-2', '--f-head', '--f-sel']) {
      const r = contrast(floor[fg], floor[bg]);
      assert.ok(r >= 4.5, `${fg} ${floor[fg]} on ${bg} ${floor[bg]}: ${r.toFixed(2)}`);
    }
  }
  // gold is reserved for focus and selection: gains and losses never turn gold
  assert.notEqual(floor['--f-up'], floor['--f-accent']);
  assert.notEqual(floor['--f-down'], floor['--f-accent']);
  assert.notEqual(floor['--f-amber'], floor['--f-accent'], 'caution must not look like focus');
});

test('the display font is vendored from this origin, hash-listed, with its SIL Open Font License', () => {
  const sums = readFileSync('docs/vendor/SHA256SUMS', 'utf8');
  for (const f of ['playfair-display-latin-wght-normal.woff2', 'playfair-display-latin-wght-italic.woff2']) {
    const p = `docs/vendor/playfair-display/${f}`;
    const sum = createHash('sha256').update(readFileSync(p)).digest('hex');
    assert.ok(sums.includes(`${sum}  ${p}`), `${p} in SHA256SUMS`);
    assert.ok(css.includes(`url("../../vendor/playfair-display/${f}")`), `${f} referenced by @font-face`);
  }
  assert.match(readFileSync('docs/vendor/playfair-display/OFL.txt', 'utf8'), /SIL Open Font License/);
  assert.match(JSON.parse(readFileSync('package.json', 'utf8')).devDependencies['@fontsource-variable/playfair-display'], /^\d+\.\d+\.\d+$/);
});

test('the stylesheet loads nothing from another origin', () => {
  const urls = [...css.matchAll(/https?:\/\/[^\s'")]+/g)].map(m => m[0]).filter(u => !u.startsWith('http://www.w3.org/2000/svg'));
  assert.deepEqual(urls, []);
  assert.doesNotMatch(css, /@import/);
});

test('flair motion: keyframes move only transform and opacity, and run only under no-preference', () => {
  const frames = [...css.matchAll(/@keyframes (lux-[\w-]+) \{/g)];
  assert.ok(frames.length >= 2);
  for (const m of frames) {
    let depth = 1, i = m.index + m[0].length;
    for (; depth && i < css.length; i++) depth += css[i] === '{' ? 1 : css[i] === '}' ? -1 : 0;
    const body = css.slice(m.index + m[0].length, i - 1);
    const props = new Set([...body.matchAll(/([\w-]+)\s*:/g)].map(x => x[1]));
    for (const p of props) assert.ok(['transform', 'opacity'].includes(p), `${m[1]} animates ${p}`);
  }
  const motionBlock = css.slice(css.indexOf('@keyframes lux-draw'));
  const allowed = motionBlock.slice(motionBlock.indexOf('@media (prefers-reduced-motion: no-preference)'), motionBlock.indexOf('@media print'));
  for (const m of css.matchAll(/animation:[^;]*lux-|transition: transform/g)) {
    assert.ok(allowed.includes(css.slice(m.index, m.index + 60).split(';')[0]), `motion outside the no-preference query: ${css.slice(m.index, m.index + 60)}`);
  }
});

test('Dark Luxe is the default theme; a saved Ivory choice wins', () => {
  const init = readFileSync('docs/assets/js/theme-init.js', 'utf8');
  assert.match(init, /var t = 'dark';/);
  assert.match(init, /if \(saved === 'light' \|\| saved === 'dark'\) t = saved;/);
});
