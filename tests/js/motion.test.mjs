// Motion layer: local-only library, pinned and hash-checked, reduced motion respected, decoration only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';

const read = f => readFileSync(f, 'utf8');
const motion = read('docs/assets/js/motion.js');
const LIB = 'docs/vendor/animejs/anime.esm.min.js';

test('anime.js is vendored locally, pinned in package.json, hash listed in SHA256SUMS, licence shipped', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.match(pkg.devDependencies.animejs, /^\d+\.\d+\.\d+$/, 'exact version pin');
  const sum = createHash('sha256').update(readFileSync(LIB)).digest('hex');
  assert.ok(read('docs/vendor/SHA256SUMS').includes(`${sum}  ${LIB}`), 'SHA256SUMS matches the vendored file');
  assert.match(read('docs/vendor/animejs/LICENSE.md'), /MIT License/);
});

test('the vendored library makes no network calls', () => {
  const src = read(LIB);
  assert.doesNotMatch(src, /\bfetch\s*\(|XMLHttpRequest|WebSocket|EventSource|sendBeacon|importScripts/);
});

test('motion.js loads the library only from this origin, and only when motion is allowed', () => {
  const imports = [...motion.matchAll(/import\s*\(\s*([^)]+)\)/g)].map(m => m[1].trim());
  assert.deepEqual(imports, ['LIB']);
  assert.match(motion, /const LIB = '\.\.\/\.\.\/vendor\/animejs\/anime\.esm\.min\.js'/);
  assert.doesNotMatch(motion.replaceAll('http://www.w3.org/2000/svg', ''), /https?:\/\//, 'no URLs other than the SVG namespace');
  // boot() returns before importing when reduced motion is requested
  const boot = motion.slice(motion.indexOf('export async function boot'));
  assert.ok(boot.indexOf("if (!live) { release(); return; }") < boot.indexOf('await import(LIB)'));
  assert.match(motion, /prefers-reduced-motion: reduce/);
});

test('motion.js animates only transform and opacity, never innerHTML, never storage or network', () => {
  const props = new Set([...motion.matchAll(/\b(opacity|x|y|scale|draw|p|width|height|left|top|color|background\w*|margin\w*|padding\w*)\s*:\s*(?:\{|\[|\d|'|1\b)/g)].map(m => m[1]));
  for (const p of props) assert.ok(['opacity', 'x', 'y', 'scale', 'draw', 'p'].includes(p), `animates layout property ${p}`);
  assert.doesNotMatch(motion, /innerHTML|insertAdjacentHTML|outerHTML/);
  assert.doesNotMatch(motion, /localStorage|sessionStorage|indexedDB|\bfetch\s*\(|XMLHttpRequest|WebSocket/);
});

test('decoration only: no number is ever tweened on screen', () => {
  // The only text motion.js writes is the decode effect, which ends on the element's own text.
  assert.match(motion, /onComplete: \(\) => \{ el\.textContent = text; \}/);
  assert.doesNotMatch(motion, /toFixed|toLocaleString|Intl\.NumberFormat/, 'no count-up of figures');
});

test('pre-paint hide is bounded and skipped for reduced motion; CSS only hides under no-preference', () => {
  const init = read('docs/assets/js/theme-init.js');
  assert.match(init, /prefers-reduced-motion: reduce/);
  assert.match(init, /setTimeout\(function \(\) \{ root\.classList\.remove\('motion-pending'\); \}, 1500\)/);
  const css = read('docs/assets/css/site.css');
  const at = css.indexOf('.motion-pending');
  const block = css.lastIndexOf('@media (prefers-reduced-motion: no-preference)', at);
  assert.ok(block > -1 && at - block < 200, '.motion-pending rules sit inside a no-preference media query');
  assert.match(motion, /finally \{\s*release\(\);/);
});

test('every page keeps script-src self, so the motion module needs no CSP change', () => {
  for (const f of readdirSync('docs').filter(f => f.endsWith('.html'))) {
    const html = read(`docs/${f}`);
    const csp = html.match(/Content-Security-Policy" content="([^"]+)"/);
    if (!csp) continue;
    assert.match(csp[1], /script-src 'self'(;|$)/, `${f} script-src`);
    assert.doesNotMatch(csp[1], /unsafe-inline|unsafe-eval/, `${f} CSP stays strict`);
  }
});
