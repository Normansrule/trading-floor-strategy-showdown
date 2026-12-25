// TimesFM sidecar (G7, docs/adr/0004-timesfm-sidecar.md): pure helpers, no Electron import, unit-tested with plain
// Node (tests/js/sidecar.test.mjs). main.mjs does the I/O: the weights download, the Python child process, the dialogs.
//
// Shape of the design:
//   • the MAIN PROCESS downloads the TimesFM 2.5 weights once, on request, from an exact-host allowlist, and checks
//     them against the pinned SHA-256 before keeping them;
//   • the user points the app at their OWN Python (a virtual environment with timesfm[torch]==2.0.2 installed);
//     the app never installs Python packages;
//   • the child process gets a minimal environment with the Hugging Face libraries forced offline and every proxy
//     pointed at a closed local port, reads only the files it is given, and writes one JSON summary;
//   • the summary is validated (docs/engine/forecast-skill.js) before it is saved next to the user's data, where the
//     lab page reads it over app://showdown/data/local/. The page has no channel to the main process.
import path from 'node:path';
import { validateTimesfmSummary, SUMMARY_SCHEMA, SUMMARY_KIND } from '../../docs/engine/forecast-skill.js';

/** Pinned checkpoint (read on Hugging Face 2026-12-25; also in timesfm_eval/model.py, checked equal by a test). */
export const TIMESFM = Object.freeze({
  repo: 'google/timesfm-2.5-200m-pytorch',
  revision: '1d952420fba87f3c6dee4f240de0f1a0fbc790e3',
  file: 'model.safetensors',
  sha256: '2f776efe6245e42b24bc4153ffdf61810140210e4bd3b01fb21f7aa779ab6ce8',
  approxBytes: 925e6,
  maxBytes: 1100e6,
  licence: 'Apache-2.0',
  packagePin: '2.0.2',
});
export const WEIGHTS_URL = `https://huggingface.co/${TIMESFM.repo}/resolve/${TIMESFM.revision}/${TIMESFM.file}`;

/**
 * Exact hosts the weights download may touch. huggingface.co answers the resolve URL with a redirect to its file
 * storage; the storage host names below are Hugging Face's documented ones, NOT yet observed from this app (the
 * cloud build machine cannot reach them). A redirect anywhere else is refused, and the error names the host.
 */
export const WEIGHTS_HOSTS = Object.freeze(['huggingface.co', 'cas-bridge.xethub.hf.co', 'cdn-lfs.hf.co', 'cdn-lfs-us-1.hf.co', 'cdn-lfs-eu-1.hf.co']);

export function isWeightsRequestAllowed(url) {
  let u;
  try { u = new URL(url); } catch { return false; }
  return u.protocol === 'https:' && !u.username && !u.password && (u.port === '' || u.port === '443') && WEIGHTS_HOSTS.includes(u.hostname);
}

/** Where the weights live: <userData>/models/timesfm-2.5-200m-pytorch/<revision>/model.safetensors. */
export function weightsDir(userDataDir) {
  return path.join(userDataDir, 'models', 'timesfm-2.5-200m-pytorch', TIMESFM.revision);
}

/** In a packaged app the Python files are unpacked next to app.asar (package.json → build.asarUnpack). */
export function unpackedRoot(appPath) {
  return appPath.endsWith('.asar') ? `${appPath}.unpacked` : appPath;
}

/** Environment variables the child keeps (enough to find the interpreter's DLLs and a temp folder). */
export const ENV_KEEP = Object.freeze(['PATH', 'Path', 'SYSTEMROOT', 'SystemRoot', 'WINDIR', 'COMSPEC', 'HOME', 'USERPROFILE',
  'HOMEDRIVE', 'HOMEPATH', 'LOCALAPPDATA', 'APPDATA', 'TEMP', 'TMP', 'TMPDIR', 'LANG', 'LC_ALL']);
const DEAD_PROXY = 'http://127.0.0.1:9'; // the discard port: nothing listens, so any stray request fails at once

/** Minimal environment for the child: no API keys or tokens inherited, Hugging Face offline, proxies dead. */
export function sidecarEnv(parentEnv) {
  const env = {};
  for (const k of ENV_KEEP) if (typeof parentEnv[k] === 'string') env[k] = parentEnv[k];
  Object.assign(env, {
    HF_HUB_OFFLINE: '1', TRANSFORMERS_OFFLINE: '1', HF_DATASETS_OFFLINE: '1', HF_HUB_DISABLE_TELEMETRY: '1',
    HTTP_PROXY: DEAD_PROXY, HTTPS_PROXY: DEAD_PROXY, ALL_PROXY: DEAD_PROXY, http_proxy: DEAD_PROXY, https_proxy: DEAD_PROXY, all_proxy: DEAD_PROXY,
    NO_PROXY: '', no_proxy: '',
    PYTHONIOENCODING: 'utf-8', PYTHONHASHSEED: '0', OMP_NUM_THREADS: '1', MKL_NUM_THREADS: '1',
  });
  return env;
}

/** Python run in isolated mode (-I: no user site, no PYTHON* variables, script folder not on the path). */
export const CHECK_CODE = [
  'import json, platform',
  'out = {"python": platform.python_version()}',
  'for m in ("numpy", "scipy", "torch", "timesfm"):',
  '    try:',
  '        mod = __import__(m)',
  '        out[m] = getattr(mod, "__version__", "unknown")',
  '    except Exception as e:',
  '        out[m] = None',
  'try:',
  '    from importlib.metadata import version',
  '    out["timesfm"] = version("timesfm") if out.get("timesfm") is not None else None',
  'except Exception:',
  '    pass',
  'print(json.dumps(out))',
].join('\n');

export function checkArgs() { return ['-I', '-c', CHECK_CODE]; }

/** Read the interpreter check. ok only with Python 3.10+, numpy, scipy, torch and timesfm 2.0.2 importable. */
export function parseCheck(stdout) {
  const line = String(stdout).trim().split(/\r?\n/).pop() || '';
  let v;
  try { v = JSON.parse(line); } catch { return { ok: false, versions: null, problems: ['The interpreter did not answer the check. Is it a Python executable?'] }; }
  const problems = [];
  const [maj, min] = String(v.python || '').split('.').map(Number);
  if (!(maj === 3 && min >= 10)) problems.push(`Python ${v.python || '?'} found; 3.10 or newer is needed.`);
  for (const m of ['numpy', 'scipy', 'torch']) if (!v[m]) problems.push(`${m} is not installed in this environment.`);
  if (!v.timesfm) problems.push(`timesfm is not installed. Install the pinned version: pip install "timesfm[torch]==${TIMESFM.packagePin}"`);
  else if (v.timesfm !== TIMESFM.packagePin) problems.push(`timesfm ${v.timesfm} found; this app pins ${TIMESFM.packagePin} (the TimesFM 2.5 API).`);
  return { ok: problems.length === 0, versions: v, problems };
}

/** Arguments for the evaluation run. Fixed flags only; every path comes from the app, never from the page. */
export function runArgs({ appRoot, data, weights, out }) {
  for (const [k, p] of Object.entries({ appRoot, data, weights, out })) {
    if (typeof p !== 'string' || !path.isAbsolute(p)) throw new Error(`${k} must be an absolute path`);
  }
  return ['-I', path.join(appRoot, 'scripts', 'run_timesfm.py'), '--data', data, '--model', 'timesfm-2.5', '--weights', weights, '--timing', '--out', out];
}

/** Turn the runner's output into the saved record, and validate it. Throws on anything unexpected. */
export function wrapSummary(raw, { computedAt, versions }) {
  if (!raw || typeof raw !== 'object') throw new Error('TimesFM summary: not an object');
  return validateTimesfmSummary({
    ...raw,
    schema: SUMMARY_SCHEMA, kind: SUMMARY_KIND, computedAt,
    checkpoint: { repo: TIMESFM.repo, revision: TIMESFM.revision, sha256: TIMESFM.sha256, licence: TIMESFM.licence },
    versions: { ...(raw.versions || {}), ...(versions || {}) },
  });
}

/** Keep the end of a child's stderr for an error dialog, without growing without bound. */
export function tail(prev, chunk, max = 8000) {
  const s = prev + chunk;
  return s.length > max ? s.slice(s.length - max) : s;
}
