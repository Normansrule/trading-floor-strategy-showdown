// TimesFM sidecar rules (ADR 0004): pins, download allowlist, child environment, arguments, and the saved record's
// validator (docs/engine/forecast-skill.js), which both the main process and the lab page use.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { readFileSync } from 'node:fs';

import { TIMESFM, WEIGHTS_URL, WEIGHTS_HOSTS, isWeightsRequestAllowed, weightsDir, unpackedRoot, sidecarEnv, checkArgs, parseCheck, runArgs, wrapSummary, tail } from '../../desktop/electron/sidecar.mjs';
import { validateTimesfmSummary } from '../../docs/engine/forecast-skill.js';
import { FIXTURES, loadJson } from './helpers.mjs';

const ROOT = path.resolve(import.meta.dirname, '..', '..');

test('the pins match timesfm_eval/model.py exactly (one checkpoint, one hash, one package version)', () => {
  const py = readFileSync(path.join(ROOT, 'timesfm_eval', 'model.py'), 'utf8');
  const get = name => py.match(new RegExp(`^${name} = "([^"]+)"`, 'm'))?.[1];
  assert.equal(get('REPO_ID'), TIMESFM.repo);
  assert.equal(get('REVISION'), TIMESFM.revision);
  assert.equal(get('WEIGHTS_SHA256'), TIMESFM.sha256);
  assert.equal(get('WEIGHTS_FILE'), TIMESFM.file);
  assert.equal(get('PACKAGE_PIN'), `timesfm[torch]==${TIMESFM.packagePin}`);
  assert.match(TIMESFM.revision, /^[0-9a-f]{40}$/);
  assert.match(TIMESFM.sha256, /^[0-9a-f]{64}$/);
  assert.equal(WEIGHTS_URL, `https://huggingface.co/google/timesfm-2.5-200m-pytorch/resolve/${TIMESFM.revision}/model.safetensors`);
  assert.ok(!/timesfm-?3/i.test(WEIGHTS_URL));
});

test('weights download: exact https hosts only', () => {
  assert.ok(isWeightsRequestAllowed(WEIGHTS_URL));
  assert.ok(isWeightsRequestAllowed('https://cas-bridge.xethub.hf.co/xet-bridge-us/abc?sig=1'));
  for (const u of [
    'http://huggingface.co/x', 'https://huggingface.co.evil.com/x', 'https://evil.com/huggingface.co', 'https://user@huggingface.co/x',
    'https://huggingface.co:8443/x', 'https://hf.co/x', 'https://xethub.hf.co/x', 'file:///etc/passwd', 'not a url',
  ]) assert.equal(isWeightsRequestAllowed(u), false, u);
  assert.ok(WEIGHTS_HOSTS.every(h => h === 'huggingface.co' || h.endsWith('.hf.co')));
});

test('weights folder is per revision under userData; packaged Python files are read from app.asar.unpacked', () => {
  assert.equal(weightsDir(path.resolve('/u')), path.join(path.resolve('/u'), 'models', 'timesfm-2.5-200m-pytorch', TIMESFM.revision));
  assert.equal(unpackedRoot('/opt/app/resources/app.asar'), '/opt/app/resources/app.asar.unpacked');
  assert.equal(unpackedRoot('/home/me/repo'), '/home/me/repo');
});

test('child environment: no inherited secrets, Hugging Face offline, proxies point at a closed port', () => {
  const env = sidecarEnv({ PATH: '/usr/bin', HOME: '/home/me', HF_TOKEN: 'hf_secret', FRED_API_KEY: 'k', AWS_SECRET_ACCESS_KEY: 's',
    PYTHONPATH: '/evil', HTTPS_PROXY: 'http://corp:8080', NO_PROXY: '*', ELECTRON_RUN_AS_NODE: '1' });
  assert.equal(env.PATH, '/usr/bin');
  for (const k of ['HF_TOKEN', 'FRED_API_KEY', 'AWS_SECRET_ACCESS_KEY', 'PYTHONPATH', 'ELECTRON_RUN_AS_NODE']) assert.equal(env[k], undefined, k);
  assert.equal(env.HF_HUB_OFFLINE, '1');
  assert.equal(env.HTTPS_PROXY, 'http://127.0.0.1:9');
  assert.equal(env.NO_PROXY, '');
});

test('arguments: isolated Python, fixed flags, absolute paths only', () => {
  assert.equal(checkArgs()[0], '-I');
  const a = runArgs({ appRoot: path.resolve('/app'), data: path.resolve('/u/data/french.json'), weights: path.resolve('/u/w'), out: path.resolve('/u/o.json') });
  assert.equal(a[0], '-I');
  assert.equal(a[1], path.join(path.resolve('/app'), 'scripts', 'run_timesfm.py'));
  assert.deepEqual(a.slice(2).filter(x => x.startsWith('--')), ['--data', '--model', '--weights', '--timing', '--out']);
  assert.equal(a[a.indexOf('--model') + 1], 'timesfm-2.5');
  assert.throws(() => runArgs({ appRoot: 'rel', data: '/d', weights: '/w', out: '/o' }), /absolute/);
});

test('interpreter check: needs Python 3.10+, numpy, scipy, torch and timesfm 2.0.2', () => {
  const ok = parseCheck('warning line\n{"python": "3.12.4", "numpy": "2.1", "scipy": "1.14", "torch": "2.5", "timesfm": "2.0.2"}\n');
  assert.equal(ok.ok, true);
  const v3 = parseCheck('{"python": "3.12.4", "numpy": "2.1", "scipy": "1.14", "torch": "2.5", "timesfm": "3.0.2"}');
  assert.equal(v3.ok, false);
  assert.match(v3.problems.join(' '), /pins 2\.0\.2/);
  const old = parseCheck('{"python": "3.8.10", "numpy": "1", "scipy": "1", "torch": null, "timesfm": null}');
  assert.equal(old.problems.length, 3);
  assert.equal(parseCheck('Python was not found').ok, false);
});

test('saved record: the runner output wraps and validates only for the pinned TimesFM 2.5', () => {
  // A real runner output on the synthetic fixture, with the historical-mean stand-in model (no weights in CI).
  const raw = loadJson(path.join(FIXTURES, 'runner-output-baseline.json'));
  assert.throws(() => wrapSummary(raw, { computedAt: '2026-12-25T00:00:00Z' }), /model must be timesfm-2\.5/);
  const asIf = { ...raw, model: 'timesfm-2.5' }; // shape check only: these numbers are NOT TimesFM's
  const s = wrapSummary(asIf, { computedAt: '2026-12-25T00:00:00Z', versions: { timesfm: '2.0.2' } });
  assert.equal(s.checkpoint.revision, TIMESFM.revision);
  assert.equal(s.versions.timesfm, '2.0.2');
  assert.deepEqual(Object.keys(s.windows).sort(), ['A', 'B', 'C']);
  // The runner cannot override the checkpoint it ran.
  const forged = wrapSummary({ ...asIf, checkpoint: { repo: 'google/timesfm-3.0-pytorch' } }, { computedAt: '2026-12-25T00:00:00Z' });
  assert.equal(forged.checkpoint.repo, TIMESFM.repo);
});

test('validator refuses TimesFM 3, foreign checkpoints, non-finite numbers, odd keys and oversized strings', () => {
  const raw = loadJson(path.join(FIXTURES, 'runner-output-baseline.json'));
  const good = wrapSummary({ ...raw, model: 'timesfm-2.5' }, { computedAt: '2026-12-25T00:00:00Z' });
  const clone = () => JSON.parse(JSON.stringify(good));
  const bad = [
    s => { s.model = 'timesfm-3.0'; },
    s => { s.checkpoint.repo = 'google/timesfm-3.0-pytorch'; },
    s => { s.checkpoint.revision = '1d95242'; },
    s => { s.input.sha256 = 'x'; },
    s => { s.windows.B.n = -1; },
    s => { delete s.windows.C; },
    s => { s.windows.A.label = 'x'.repeat(700); },
    s => { s.windows.A.extra = { 'a<b>': 1 }; },
    s => { s.computedAt = 'yesterday'; },
  ];
  for (const f of bad) { const s = clone(); f(s); assert.throws(() => validateTimesfmSummary(s), undefined, f.toString()); }
  const nan = clone(); nan.windows.A.mase = NaN;
  assert.throws(() => validateTimesfmSummary(nan), /finite/);
  const proto = JSON.parse(JSON.stringify(good).replace('"schema":1', '"__proto__":{"x":1},"schema":1'));
  assert.throws(() => validateTimesfmSummary(proto), /forbidden key|unexpected key/);
  assert.ok(validateTimesfmSummary(clone()));
});

test('stderr tail keeps the end, bounded', () => {
  assert.equal(tail('abc', 'def', 4), 'cdef');
  assert.equal(tail('', 'x'.repeat(10)).length, 10);
});
