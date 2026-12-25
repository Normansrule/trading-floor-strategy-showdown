// TimesFM sidecar, Electron side (G7, docs/adr/0004-timesfm-sidecar.md). The pure rules live in sidecar.mjs; this file
// does the I/O: a menu, one download, one child process at a time. Kept apart from main.mjs so the main process file
// only wires it in.
import { app, dialog, session, shell } from 'electron';
import { promises as fsp, createReadStream, createWriteStream } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import path from 'node:path';

import { TIMESFM, WEIGHTS_URL, isWeightsRequestAllowed, weightsDir, unpackedRoot, sidecarEnv, checkArgs, parseCheck, runArgs, wrapSummary, tail } from './sidecar.mjs';
import { SUMMARY_MAX_BYTES } from '../../docs/engine/forecast-skill.js';

const SUMMARY_NAME = 'timesfm-summary.json';
const SETTINGS_NAME = 'timesfm-sidecar.json';

/**
 * @param {{getWindow: () => Electron.BrowserWindow | null, dataRoot: () => string, onChange: () => void}} ctx
 *   onChange rebuilds the menu (labels depend on state).
 */
export function createTimesfm(ctx) {
  let child = null;
  let downloading = false;
  let blockedHost = null;
  const settingsPath = () => path.join(app.getPath('userData'), SETTINGS_NAME);
  const weightsFile = () => path.join(weightsDir(app.getPath('userData')), TIMESFM.file);
  const win = () => ctx.getWindow();

  async function readSettings() {
    try { const s = JSON.parse(await fsp.readFile(settingsPath(), 'utf8')); return typeof s.python === 'string' ? s : {}; } catch { return {}; }
  }
  const exists = async p => { try { return (await fsp.stat(p)).isFile(); } catch { return false; } };

  function checkInterpreter(python) {
    return new Promise(resolve => {
      execFile(python, checkArgs(), { env: sidecarEnv(process.env), timeout: 180000, windowsHide: true, maxBuffer: 64 * 1024 },
        (err, stdout) => resolve(err && !stdout ? { ok: false, versions: null, problems: [`Could not run it: ${err.message}`] } : parseCheck(stdout)));
    });
  }

  async function choosePython() {
    const { canceled, filePaths } = await dialog.showOpenDialog(win(), {
      title: 'Choose the Python interpreter for TimesFM',
      message: 'Pick the python executable inside a virtual environment where you installed timesfm[torch]==2.0.2.',
      properties: ['openFile', 'showHiddenFiles'],
    });
    if (canceled || !filePaths[0]) return;
    const python = filePaths[0];
    const check = await checkInterpreter(python);
    if (!check.ok) {
      dialog.showErrorBox('This Python cannot run TimesFM yet', `${python}\n\n${check.problems.join('\n')}\n\nNothing was saved.`);
      return;
    }
    await fsp.writeFile(settingsPath(), JSON.stringify({ python, checkedAt: new Date().toISOString(), versions: check.versions }), { mode: 0o600 });
    await dialog.showMessageBox(win(), { type: 'info', message: 'Python is ready for TimesFM.', detail: `${python}\n${Object.entries(check.versions).map(([k, v]) => `${k} ${v}`).join(' · ')}` });
    ctx.onChange();
  }

  async function sha256File(file) {
    const h = createHash('sha256');
    for await (const chunk of createReadStream(file)) h.update(chunk);
    return h.digest('hex');
  }

  async function downloadWeights() {
    if (downloading) return;
    if (await exists(weightsFile())) {
      await dialog.showMessageBox(win(), { type: 'info', message: 'The TimesFM 2.5 weights are already on this computer.', detail: weightsFile() });
      return;
    }
    const { response } = await dialog.showMessageBox(win(), {
      type: 'question', buttons: ['Download', 'Cancel'], defaultId: 0, cancelId: 1, title: 'Download TimesFM 2.5',
      message: 'Download the TimesFM 2.5 weights (about 925 MB)?',
      detail: `From Hugging Face, ${TIMESFM.repo}, pinned to revision ${TIMESFM.revision.slice(0, 7)}, licence ${TIMESFM.licence}. The file is checked against its published SHA-256 and kept only on this computer:\n${weightsFile()}\n\nTimesFM 3.0 is never downloaded: its licence is non-commercial.`,
    });
    if (response !== 0) return;
    downloading = true; ctx.onChange();
    const dir = path.dirname(weightsFile());
    const part = `${weightsFile()}.part`;
    try {
      await fsp.mkdir(dir, { recursive: true });
      const ses = session.fromPartition('timesfm-download'); // in-memory session used for nothing else
      blockedHost = null;
      ses.webRequest.onBeforeRequest((d, cb) => {
        const ok = isWeightsRequestAllowed(d.url);
        if (!ok) { try { blockedHost = new URL(d.url).hostname; } catch { blockedHost = '(unreadable URL)'; } }
        cb({ cancel: !ok });
      });
      let res;
      try { res = await ses.fetch(WEIGHTS_URL, { bypassCustomProtocolHandlers: true }); } catch (err) {
        throw new Error(blockedHost ? `The download was redirected to ${blockedHost}, which is not on the allowlist (docs/adr/0004-timesfm-sidecar.md). Nothing was saved.` : err.message);
      }
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
      const declared = Number(res.headers.get('content-length') || 0);
      if (declared > TIMESFM.maxBytes) throw new Error('the file is larger than expected');
      const h = createHash('sha256');
      const out = createWriteStream(part, { mode: 0o600 });
      let bytes = 0;
      for await (const chunk of res.body) {
        bytes += chunk.length;
        if (bytes > TIMESFM.maxBytes) { out.destroy(); throw new Error('the file is larger than expected'); }
        h.update(chunk);
        if (!out.write(chunk)) await new Promise(r => out.once('drain', r));
        win()?.setProgressBar(Math.min(0.99, bytes / (declared || TIMESFM.approxBytes)));
      }
      await new Promise((resolve, reject) => out.end(err => (err ? reject(err) : resolve())));
      const got = h.digest('hex');
      if (got !== TIMESFM.sha256) throw new Error(`the file does not match the pinned SHA-256 (got ${got.slice(0, 12)}…)`);
      await fsp.rename(part, weightsFile());
      await dialog.showMessageBox(win(), { type: 'info', message: 'TimesFM 2.5 weights saved and verified.', detail: weightsFile() });
    } catch (err) {
      await fsp.rm(part, { force: true });
      dialog.showErrorBox('TimesFM download failed', err.message);
    } finally {
      downloading = false; win()?.setProgressBar(-1); ctx.onChange();
    }
  }

  async function runEvaluation() {
    if (child) return;
    const { python } = await readSettings();
    const data = path.join(ctx.dataRoot(), 'french.json');
    const missing = [];
    if (!python || !(await exists(python))) missing.push('• Lab → TimesFM: choose Python…');
    if (!(await exists(weightsFile()))) missing.push('• Lab → TimesFM: download the weights…');
    if (!(await exists(data))) missing.push('• Data → Download French Data Library files…');
    if (missing.length) { dialog.showErrorBox('Not ready to run TimesFM', `First do:\n${missing.join('\n')}`); return; }
    const check = await checkInterpreter(python);
    if (!check.ok) { dialog.showErrorBox('This Python cannot run TimesFM', check.problems.join('\n')); return; }
    const { response } = await dialog.showMessageBox(win(), {
      type: 'question', buttons: ['Run', 'Cancel'], defaultId: 0, cancelId: 1, title: 'Run TimesFM',
      message: 'Run the TimesFM walk-forward evaluation on your French data?',
      detail: 'One forecast per month after a 120-month burn-in, for 4 context lengths, on this computer’s CPU. Expect it to take a long time (tens of minutes or more). The model runs offline in your own Python; only a summary is saved, next to your data. You can stop it from the Lab menu.',
    });
    if (response !== 0) return;
    const tmp = path.join(app.getPath('userData'), `timesfm-run-${randomUUID()}.json`);
    let stderr = '';
    const startedAt = Date.now();
    try {
      child = spawn(python, runArgs({ appRoot: unpackedRoot(app.getAppPath()), data, weights: path.dirname(weightsFile()), out: tmp }),
        { env: sidecarEnv(process.env), stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true, shell: false });
    } catch (err) { child = null; dialog.showErrorBox('Could not start TimesFM', err.message); return; }
    ctx.onChange();
    win()?.setProgressBar(2); // indeterminate
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', c => { stderr = tail(stderr, c); });
    const code = await new Promise(resolve => { child.on('error', () => resolve(-1)); child.on('exit', (c, sig) => resolve(sig ? sig : c)); });
    child = null; win()?.setProgressBar(-1); ctx.onChange();
    try {
      if (code !== 0) throw new Error(code === 'SIGTERM' || code === 'SIGKILL' ? 'Stopped.' : `Python exited with ${code}.\n\n${stderr.slice(-2000)}`);
      // One handle for the size check and the read, so the file cannot change in between.
      const fh = await fsp.open(tmp, 'r');
      let text;
      try {
        if ((await fh.stat()).size > SUMMARY_MAX_BYTES) throw new Error('the summary is larger than expected');
        const buf = Buffer.alloc(SUMMARY_MAX_BYTES + 1);
        const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
        if (bytesRead > SUMMARY_MAX_BYTES) throw new Error('the summary is larger than expected');
        text = buf.subarray(0, bytesRead).toString('utf8');
      } finally { await fh.close(); }
      const summary = wrapSummary(JSON.parse(text), { computedAt: new Date().toISOString(), versions: check.versions });
      await fsp.mkdir(ctx.dataRoot(), { recursive: true });
      await fsp.writeFile(path.join(ctx.dataRoot(), SUMMARY_NAME), JSON.stringify(summary));
      await dialog.showMessageBox(win(), { type: 'info', message: 'TimesFM evaluation finished.', detail: `${Math.round((Date.now() - startedAt) / 60000)} minutes. The Forecast skill card in the Backtest lab now shows your record.` });
      win()?.webContents.reloadIgnoringCache();
    } catch (err) {
      dialog.showErrorBox('TimesFM evaluation did not finish', err.message);
    } finally {
      await fsp.rm(tmp, { force: true });
    }
  }

  function stop() { if (child) child.kill(); }

  async function removeAll() {
    const { response } = await dialog.showMessageBox(win(), {
      type: 'warning', buttons: ['Remove', 'Cancel'], defaultId: 1, cancelId: 1,
      message: 'Remove the TimesFM weights, the saved TimesFM record and the Python setting from this computer?',
    });
    if (response !== 0) return;
    await fsp.rm(path.dirname(weightsFile()), { recursive: true, force: true });
    await fsp.rm(path.join(ctx.dataRoot(), SUMMARY_NAME), { force: true });
    await fsp.rm(settingsPath(), { force: true });
    ctx.onChange();
    win()?.webContents.reloadIgnoringCache();
  }

  function menuItems() {
    return [
      { label: 'TimesFM: choose Python…', enabled: !child, click: () => choosePython() },
      { label: downloading ? 'TimesFM: downloading the weights…' : 'TimesFM: download the weights (925 MB)…', enabled: !downloading, click: () => downloadWeights() },
      { label: child ? 'TimesFM: running…' : 'TimesFM: run the evaluation on your French data…', enabled: !child && !downloading, click: () => runEvaluation() },
      { label: 'TimesFM: stop the run', enabled: !!child, click: () => stop() },
      { label: 'TimesFM: show the weights folder', click: async () => { await fsp.mkdir(path.dirname(weightsFile()), { recursive: true }); shell.openPath(path.dirname(weightsFile())); } },
      { label: 'TimesFM: remove weights and record…', enabled: !child && !downloading, click: () => removeAll() },
    ];
  }

  return { menuItems, stop, sha256File };
}
