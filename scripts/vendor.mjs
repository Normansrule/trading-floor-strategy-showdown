#!/usr/bin/env node
// Copy the pinned browser libraries from node_modules into docs/vendor/ and rewrite docs/vendor/SHA256SUMS.
// Run after changing the echarts, katex, animejs or Playfair Display version in package.json:   npm ci && npm run vendor
// CI runs `node scripts/vendor.mjs --check`: it writes nothing and fails if docs/vendor/ differs from the installed
// packages, so a version bump (for example from Dependabot) cannot land without the re-vendored files.
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FILES = [
  ['node_modules/echarts/dist/echarts.min.js', 'docs/vendor/echarts/echarts.min.js'],
  ['node_modules/echarts/LICENSE', 'docs/vendor/echarts/LICENSE'],
  ['node_modules/katex/dist/katex.min.js', 'docs/vendor/katex/katex.min.js'],
  ['node_modules/katex/LICENSE', 'docs/vendor/katex/LICENSE'],
  ['node_modules/animejs/dist/bundles/anime.esm.min.js', 'docs/vendor/animejs/anime.esm.min.js'],
  ['node_modules/animejs/LICENSE.md', 'docs/vendor/animejs/LICENSE.md'],
  // Display face for headings (Dark Luxe). SIL Open Font License 1.1; Latin subset only, served from this origin.
  ['node_modules/@fontsource-variable/playfair-display/files/playfair-display-latin-wght-normal.woff2', 'docs/vendor/playfair-display/playfair-display-latin-wght-normal.woff2'],
  ['node_modules/@fontsource-variable/playfair-display/files/playfair-display-latin-wght-italic.woff2', 'docs/vendor/playfair-display/playfair-display-latin-wght-italic.woff2'],
  ['node_modules/@fontsource-variable/playfair-display/LICENSE', 'docs/vendor/playfair-display/OFL.txt'],
];
if (process.argv.includes('--check')) {
  const stale = FILES.filter(([from, to]) =>
    !existsSync(path.join(ROOT, to)) || !readFileSync(path.join(ROOT, from)).equals(readFileSync(path.join(ROOT, to))));
  for (const [from, to] of stale) console.error(`::error file=${to}::${to} differs from ${from}. Run: npm ci && npm run vendor`);
  if (stale.length) process.exit(1);
  console.log(`docs/vendor/ matches the installed packages (${FILES.length} files).`);
  process.exit(0);
}
for (const [from, to] of FILES) {
  mkdirSync(path.dirname(path.join(ROOT, to)), { recursive: true });
  copyFileSync(path.join(ROOT, from), path.join(ROOT, to));
}
const sums = FILES.filter(([, to]) => /\.(js|woff2)$/.test(to))
  .map(([, to]) => `${createHash('sha256').update(readFileSync(path.join(ROOT, to))).digest('hex')}  ${to}`);
writeFileSync(path.join(ROOT, 'docs/vendor/SHA256SUMS'), sums.join('\n') + '\n');
console.log(sums.join('\n'));
