// Trading Floor Strategy Showdown desktop app (Electron main process).
//
// Same code as the website: the window loads docs/ unchanged. What the desktop adds:
//   • works offline, nothing to host;
//   • one menu command downloads the Kenneth R. French Data Library files the user asks for, parses them with the
//     SAME engine code the browser uses (docs/engine/data/loaders.js), and saves the dataset in this computer's
//     app-data folder. The data never leave the computer and are never bundled with the app.
//
// Security model (docs/SECURITY_MODEL.md, "Desktop app"):
//   • the page runs sandboxed with contextIsolation, no Node.js, no preload script and no IPC: it cannot touch the
//     file system or the network beyond its own read-only app:// origin;
//   • every request that is not app://showdown is cancelled; no localhost server, no open port;
//   • the page's own Content Security Policy is sent as a response header on every app:// response;
//   • new windows are refused; https links open in the system browser; navigation away from app:// is refused;
//   • all permission requests (camera, notifications, …) are denied;
//   • the only outbound requests are the French library downloads, the macro board downloads (FRED and Treasury) and
//     the filings lookups (SEC EDGAR), made by the main process, to exact URL/host allowlists, after the user asks,
//     with a size cap;
//   • macro board data are kept in memory only and served to the page at app://showdown/data/session/macro.json;
//     the user's FRED key is entered in a separate window with its own session (ADR 0002) and kept with the
//     asynchronous safeStorage API.
//   • filings lookups (ADR 0003) are typed into a separate window (contact email + ticker), sent to EDGAR with that
//     email in the User-Agent, at most 10 requests per second, held in memory only and served at
//     app://showdown/data/session/filings.json.
import { app, BrowserWindow, Menu, dialog, protocol, safeStorage, session, shell } from 'electron';
import { randomBytes } from 'node:crypto';
import { promises as fsp, createReadStream } from 'node:fs';
import { Readable } from 'node:stream';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { MIME, pageCsp, securityHeaders } from '../server.mjs';
import { SCHEME, HOST, START_URL, mapAppUrl, isAllowedRequest, isExternalLinkAllowed, isFrenchDownloadUrl } from './routes.mjs';
import { FRENCH_FILES, FRENCH_LIBRARY_URL, loadFrenchFiles } from '../../docs/engine/data/loaders.js';
import { SHILLER_SOURCE, parseShillerCsv } from '../../docs/engine/data/shiller.js';
import { sha256Hex } from '../../docs/engine/hash.js';
import { migrateLegacyData } from './migrate.mjs';
import { downloadMacro, isMacroUrl, isFredKey, scrub, SESSION_DATA_PATH, MAX_RESPONSE_BYTES, TIMEOUT_MS } from './macro.mjs';
import { createKeyEntryHandler, isKeyEntryRequest, KEY_START_URL, KEY_ORIGIN } from './keyentry.mjs';
import { FRED_NOTICE } from '../../docs/engine/macro/fred.js';
import { FRED_SERIES } from '../../docs/engine/macro/catalog.js';
import { lookupFilings, createRateLimiter, isEdgarUrl, scrubEmail, SESSION_DATA_PATH as FILINGS_DATA_PATH, MAX_RESPONSE_BYTES as EDGAR_MAX_BYTES, TIMEOUT_MS as EDGAR_TIMEOUT_MS } from './edgar.mjs';
import { createEntryHandler, isEntryRequest, ENTRY_START_URL, ENTRY_ORIGIN } from './filingsentry.mjs';
import { isContactEmail } from '../../docs/engine/filings/edgar.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DOCS_ROOT = path.resolve(HERE, '..', '..', 'docs');
const REPO_URL = 'https://github.com/Normansrule/trading-floor-strategy-showdown';
const MAX_DOWNLOAD_BYTES = 25 * 1024 * 1024; // each French zip is well under 1 MB today

const dataRoot = () => path.join(app.getPath('userData'), 'data');
const datasetPath = () => path.join(dataRoot(), 'french.json');
const fredKeyPath = () => path.join(app.getPath('userData'), 'fred-key.bin'); // encrypted with safeStorage, never plain text
const FRED_TERMS_URL = 'https://fred.stlouisfed.org/docs/api/terms_of_use.html';

// Macro board state: held in memory only and gone when the app quits (FRED's terms bar storing its content).
let macroSession = null;     // JSON text served at app://showdown/data/session/macro.json
let memoryFredKey = null;    // only when the system has no secure key store
let keyWindow = null;
let keyNonce = null;
let includeOptionalSeries = false;

// Filings panel state (ADR 0003): the last lookup, in memory only; the contact email, only if the user ticked
// "remember" (it is the user's own address, not a secret, but it never goes into the repository or a log).
let filingsSession = null;   // JSON text served at app://showdown/data/session/filings.json
let edgarEmail = '';
let entryWindow = null;
let entryNonce = null;
const edgarCache = { tickers: null };
const edgarLimit = createRateLimiter(); // one limiter for the whole app: ≤ 10 EDGAR requests in any second
const edgarEmailPath = () => path.join(app.getPath('userData'), 'edgar-contact.json');

protocol.registerSchemesAsPrivileged([
  { scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, codeCache: true } },
]);
app.enableSandbox();
if (!app.requestSingleInstanceLock()) app.quit();

let mainWindow = null;
const headers = securityHeaders(pageCsp(DOCS_ROOT));

async function handleAppRequest(request) {
  if (request.method !== 'GET' && request.method !== 'HEAD') return new Response('Method not allowed', { status: 405, headers });
  if (new URL(request.url).pathname === SESSION_DATA_PATH) {
    if (!macroSession) return new Response('Not found', { status: 404, headers });
    return new Response(request.method === 'HEAD' ? null : macroSession, { status: 200, headers: { ...headers, 'Content-Type': 'application/json; charset=utf-8' } });
  }
  if (new URL(request.url).pathname === FILINGS_DATA_PATH) {
    if (!filingsSession) return new Response('Not found', { status: 404, headers });
    return new Response(request.method === 'HEAD' ? null : filingsSession, { status: 200, headers: { ...headers, 'Content-Type': 'application/json; charset=utf-8' } });
  }
  const file = mapAppUrl(request.url, { docsRoot: DOCS_ROOT, dataRoot: dataRoot() });
  if (!file) return new Response('Not found', { status: 404, headers });
  try {
    const st = await fsp.stat(file);
    if (!st.isFile()) return new Response('Not found', { status: 404, headers });
    const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
    const body = request.method === 'HEAD' ? null : Readable.toWeb(createReadStream(file));
    return new Response(body, { status: 200, headers: { ...headers, 'Content-Type': type, 'Content-Length': String(st.size) } });
  } catch {
    return new Response('Not found', { status: 404, headers });
  }
}

function lockDownSession(ses) {
  ses.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !isAllowedRequest(details.url) }));
  ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  ses.setPermissionCheckHandler(() => false);
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1360,
    height: 900,
    minWidth: 380,
    title: 'Trading Floor Strategy Showdown',
    backgroundColor: '#f7f8fa',
    show: false,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInSubFrames: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      spellcheck: false,
      devTools: !app.isPackaged,
    },
  });
  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isExternalLinkAllowed(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (url.startsWith(`${SCHEME}://${HOST}/`)) return;
    event.preventDefault();
    if (isExternalLinkAllowed(url)) shell.openExternal(url);
  });
  mainWindow.webContents.on('will-attach-webview', event => event.preventDefault());
  mainWindow.loadURL(START_URL);
}

async function downloadFrenchData() {
  const list = FRENCH_FILES.map(f => `• ${f.name}${f.required ? '' : ' (optional)'}`).join('\n');
  const { response } = await dialog.showMessageBox(mainWindow, {
    type: 'question',
    buttons: ['Download', 'Cancel'],
    defaultId: 0,
    cancelId: 1,
    title: 'Download data',
    message: 'Download monthly data from the Kenneth R. French Data Library?',
    detail: `These files are fetched from ${FRENCH_LIBRARY_URL.replace(/data_library\.html$/, '')} and saved only on this computer:\n\n${list}\n\nThe library publishes no licence, so the data are for your own use and are never bundled with this app or uploaded anywhere.`,
  });
  if (response !== 0) return;
  const files = [];
  const failed = [];
  for (const f of FRENCH_FILES) {
    if (!isFrenchDownloadUrl(f.url, FRENCH_FILES)) continue;
    try {
      // A separate in-memory session: the window's session cancels every non-app:// request.
      const res = await session.fromPartition('french-downloads').fetch(f.url, { bypassCustomProtocolHandlers: true });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      if (!new URL(res.url || f.url).href.startsWith(new URL(f.url).origin + '/')) throw new Error('redirected to another site');
      const buf = new Uint8Array(await res.arrayBuffer());
      if (buf.length > MAX_DOWNLOAD_BYTES) throw new Error('file larger than expected');
      files.push({ name: f.name, bytes: buf });
    } catch (err) {
      if (f.required) failed.push(`${f.name}: ${err.message}`);
    }
  }
  if (failed.length) {
    dialog.showErrorBox('Download failed', `${failed.join('\n')}\n\nYou can also download the zips yourself from the Data Library page and drop them on the Showdown page.`);
    return;
  }
  try {
    const dataset = await loadFrenchFiles(files);
    dataset.provenance = { ...(dataset.provenance || {}), downloadedBy: 'Trading Floor Strategy Showdown desktop app', downloadedAt: new Date().toISOString() };
    await fsp.mkdir(dataRoot(), { recursive: true });
    await fsp.writeFile(datasetPath(), JSON.stringify(dataset));
    await dialog.showMessageBox(mainWindow, { type: 'info', message: 'Data saved on this computer.', detail: datasetPath() });
    mainWindow.webContents.reloadIgnoringCache();
  } catch (err) {
    dialog.showErrorBox('Could not read the downloaded files', err.message);
  }
}

async function downloadShillerData() {
  const { response } = await dialog.showMessageBox(mainWindow, {
    type: 'question', buttons: ['Download', 'Cancel'], defaultId: 0, cancelId: 1, title: 'Download data',
    message: 'Download Robert Shiller’s monthly S&P Composite data (1871–2023)?',
    detail: `From the open-data package ${SHILLER_SOURCE.repo} on GitHub, pinned to commit ${SHILLER_SOURCE.commit.slice(0, 7)} and checked against its SHA-256. Saved only on this computer.\n\n${SHILLER_SOURCE.licence}`,
  });
  if (response !== 0) return;
  try {
    const res = await session.fromPartition('french-downloads').fetch(SHILLER_SOURCE.url, { bypassCustomProtocolHandlers: true });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.length > MAX_DOWNLOAD_BYTES) throw new Error('file larger than expected');
    if (sha256Hex(bytes) !== SHILLER_SOURCE.sha256) throw new Error('the file does not match the pinned SHA-256');
    parseShillerCsv(new TextDecoder().decode(bytes)); // refuse anything that does not parse
    await fsp.mkdir(dataRoot(), { recursive: true });
    await fsp.writeFile(path.join(dataRoot(), 'shiller.csv'), bytes);
    await dialog.showMessageBox(mainWindow, { type: 'info', message: 'Shiller data saved on this computer.', detail: path.join(dataRoot(), 'shiller.csv') });
    mainWindow.webContents.reloadIgnoringCache();
  } catch (err) {
    dialog.showErrorBox('Download failed', err.message);
  }
}

// ---------------------------------------------------------------- macro board (docs/adr/0002-macro-data-without-a-bridge.md)
async function secureStoreUsable() {
  if (!(await safeStorage.isAsyncEncryptionAvailable())) return false;
  // On Linux without a keyring Electron falls back to a fixed, well-known key ('basic_text'): not secret, so not used.
  return !(process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text');
}

async function saveFredKey(key) {
  if (!isFredKey(key)) throw new Error('invalid key');
  if (await secureStoreUsable()) {
    const enc = await safeStorage.encryptStringAsync(key);
    await fsp.mkdir(app.getPath('userData'), { recursive: true });
    await fsp.writeFile(fredKeyPath(), enc, { mode: 0o600 });
    memoryFredKey = null;
    return 'stored';
  }
  memoryFredKey = key;
  return 'memory';
}

async function loadFredKey() {
  if (memoryFredKey) return memoryFredKey;
  try {
    const { result } = await safeStorage.decryptStringAsync(await fsp.readFile(fredKeyPath()));
    return isFredKey(result) ? result : null;
  } catch { return null; }
}

let keySessionReady = false;
async function openKeyWindow() {
  if (keyWindow && !keyWindow.isDestroyed()) { keyWindow.focus(); return; }
  const ses = session.fromPartition('macro-key'); // in-memory, separate from the trading pages
  if (!keySessionReady) {
    const dir = path.join(HERE, 'key-entry');
    const files = {};
    for (const f of ['index.html', 'key-entry.js', 'key-entry.css']) files[f] = await fsp.readFile(path.join(dir, f), 'utf8');
    ses.protocol.handle(SCHEME, createKeyEntryHandler({
      files,
      nonce: () => keyNonce,
      saveKey: async key => {
        const where = await saveFredKey(key);
        setTimeout(() => { if (keyWindow && !keyWindow.isDestroyed()) keyWindow.close(); }, 1500);
        return where;
      },
    }));
    ses.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !isKeyEntryRequest(details.url) }));
    ses.setPermissionRequestHandler((_wc, _p, callback) => callback(false));
    ses.setPermissionCheckHandler(() => false);
    keySessionReady = true;
  }
  keyNonce = randomBytes(24).toString('base64url');
  keyWindow = new BrowserWindow({
    parent: mainWindow, modal: true, width: 560, height: 470, resizable: false, minimizable: false, title: 'FRED API key',
    webPreferences: { partition: 'macro-key', sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, devTools: false, spellcheck: false },
  });
  keyWindow.removeMenu();
  keyWindow.webContents.setWindowOpenHandler(({ url }) => { if (isExternalLinkAllowed(url)) shell.openExternal(url); return { action: 'deny' }; });
  keyWindow.webContents.on('will-navigate', (event, url) => {
    if (url.startsWith(`${KEY_ORIGIN}/`)) return;
    event.preventDefault();
    if (isExternalLinkAllowed(url)) shell.openExternal(url);
  });
  keyWindow.on('closed', () => { keyWindow = null; keyNonce = null; });
  keyWindow.loadURL(KEY_START_URL);
}

async function removeFredKey() {
  const { response } = await dialog.showMessageBox(mainWindow, {
    type: 'warning', buttons: ['Remove', 'Cancel'], defaultId: 1, cancelId: 1,
    message: 'Remove your FRED API key from this computer?', detail: 'The macro board data in memory are cleared too.',
  });
  if (response !== 0) return;
  memoryFredKey = null;
  macroSession = null;
  await fsp.rm(fredKeyPath(), { force: true });
}

async function macroGet(url) {
  if (!isMacroUrl(url)) throw new Error('not on the macro board allowlist');
  // A separate in-memory session: the window's session cancels every non-app:// request.
  const res = await session.fromPartition('macro-downloads').fetch(url, { bypassCustomProtocolHandlers: true, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!isMacroUrl(res.url || url)) throw new Error('redirected off the allowlist');
  const buf = new Uint8Array(await res.arrayBuffer());
  if (buf.length > MAX_RESPONSE_BYTES) throw new Error('response larger than expected');
  return { ok: res.ok, status: res.status, text: new TextDecoder().decode(buf) };
}

async function updateMacroData() {
  const key = await loadFredKey();
  const optional = FRED_SERIES.filter(s => s.optional).map(s => s.label).join(', ');
  const { response, checkboxChecked } = await dialog.showMessageBox(mainWindow, {
    type: 'question', buttons: ['Download', 'Cancel'], defaultId: 0, cancelId: 1, title: 'Macro board',
    message: 'Download the macro board data?',
    detail: [
      'U.S. Treasury par yield curve (this year and last) from home.treasury.gov.',
      key ? 'FRED: five economic series with their revision history, and their release dates, from api.stlouisfed.org with your own API key.'
        : 'No FRED API key is set, so FRED series are skipped (Data → Macro board: set FRED API key).',
      '',
      FRED_NOTICE,
      `By downloading FRED data you agree to the FRED® API Terms of Use: ${FRED_TERMS_URL}`,
      '',
      'Everything is kept in memory only and discarded when you quit. Nothing is uploaded.',
    ].join('\n'),
    checkboxLabel: key ? `Also download: ${optional} (third-party data; asks you to confirm personal use)` : undefined,
    checkboxChecked: includeOptionalSeries,
  });
  if (response !== 0) return;
  includeOptionalSeries = !!checkboxChecked;
  const confirmCopyright = async meta => {
    const r = await dialog.showMessageBox(mainWindow, {
      type: 'warning', buttons: ['Download for my personal use', 'Skip this series'], defaultId: 1, cancelId: 1, title: 'Copyrighted series',
      message: `“${meta.title}” (${meta.id}) is owned by a third party.`,
      detail: `FRED marks it with a copyright notice:\n\n${meta.notes.slice(0, 500)}\n\nFRED's terms allow third-party series for your own personal use only; any other use needs the owner's permission. The values are kept in memory only, for this session.`,
    });
    return r.response === 0;
  };
  try {
    const today = new Date().toISOString().slice(0, 10);
    const payload = await downloadMacro({ get: macroGet, key, now: today, includeOptional: includeOptionalSeries, confirmCopyright });
    macroSession = JSON.stringify(payload);
    mainWindow.loadURL(`${SCHEME}://${HOST}/macro.html`);
  } catch (err) {
    dialog.showErrorBox('Macro board download failed', scrub(err.message, key));
  }
}

// ---------------------------------------------------------------- filings panel (docs/adr/0003-filings-without-a-bridge.md)
async function loadEdgarEmail() {
  try {
    const { email } = JSON.parse(await fsp.readFile(edgarEmailPath(), 'utf8'));
    if (isContactEmail(email)) edgarEmail = email;
  } catch { /* none saved */ }
}

async function rememberEdgarEmail(email, remember) {
  edgarEmail = email;
  if (remember) {
    await fsp.mkdir(app.getPath('userData'), { recursive: true });
    await fsp.writeFile(edgarEmailPath(), JSON.stringify({ email }), { mode: 0o600 });
  } else {
    await fsp.rm(edgarEmailPath(), { force: true });
  }
}

async function edgarGet(url, reqHeaders) {
  if (!isEdgarUrl(url)) throw new Error('not on the EDGAR allowlist');
  // A separate in-memory session: the window's session cancels every non-app:// request.
  const ses = session.fromPartition('edgar-downloads');
  ses.setUserAgent(reqHeaders['User-Agent']);
  const res = await ses.fetch(url, { headers: reqHeaders, bypassCustomProtocolHandlers: true, credentials: 'omit', signal: AbortSignal.timeout(EDGAR_TIMEOUT_MS) });
  if (!isEdgarUrl(res.url || url)) throw new Error('redirected off the allowlist');
  const buf = new Uint8Array(await res.arrayBuffer());
  if (buf.length > EDGAR_MAX_BYTES) throw new Error('response larger than expected');
  return { ok: res.ok, status: res.status, text: new TextDecoder().decode(buf) };
}

let entrySessionReady = false;
async function openFilingsWindow() {
  if (entryWindow && !entryWindow.isDestroyed()) { entryWindow.focus(); return; }
  const ses = session.fromPartition('edgar-entry'); // in-memory, separate from the trading pages
  if (!entrySessionReady) {
    const dir = path.join(HERE, 'filings-entry');
    const files = {};
    for (const f of ['index.html', 'filings-entry.js', 'filings-entry.css']) files[f] = await fsp.readFile(path.join(dir, f), 'utf8');
    ses.protocol.handle(SCHEME, createEntryHandler({
      files,
      nonce: () => entryNonce,
      savedEmail: () => edgarEmail,
      lookup: async ({ email, query, remember }) => {
        await rememberEdgarEmail(email, remember);
        let payload;
        try {
          payload = await lookupFilings({ get: edgarGet, email, query, version: app.getVersion(), cache: edgarCache, limit: edgarLimit });
        } catch (err) {
          throw new Error(scrubEmail(err.message, email));
        }
        filingsSession = JSON.stringify(payload);
        mainWindow.loadURL(`${SCHEME}://${HOST}/filings.html`);
        setTimeout(() => { if (entryWindow && !entryWindow.isDestroyed()) entryWindow.close(); }, 1200);
        return `Found ${payload.company.filings.length} recent filings for ${payload.company.name}.`;
      },
    }));
    ses.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !isEntryRequest(details.url) }));
    ses.setPermissionRequestHandler((_wc, _p, callback) => callback(false));
    ses.setPermissionCheckHandler(() => false);
    entrySessionReady = true;
  }
  entryNonce = randomBytes(24).toString('base64url');
  entryWindow = new BrowserWindow({
    parent: mainWindow, modal: true, width: 560, height: 560, resizable: false, minimizable: false, title: 'Look up SEC filings',
    webPreferences: { partition: 'edgar-entry', sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, devTools: false, spellcheck: false },
  });
  entryWindow.removeMenu();
  entryWindow.webContents.setWindowOpenHandler(({ url }) => { if (isExternalLinkAllowed(url)) shell.openExternal(url); return { action: 'deny' }; });
  entryWindow.webContents.on('will-navigate', (event, url) => {
    if (url.startsWith(`${ENTRY_ORIGIN}/`)) return;
    event.preventDefault();
    if (isExternalLinkAllowed(url)) shell.openExternal(url);
  });
  entryWindow.on('closed', () => { entryWindow = null; entryNonce = null; });
  entryWindow.loadURL(ENTRY_START_URL);
}

async function forgetEdgarEmail() {
  const { response } = await dialog.showMessageBox(mainWindow, {
    type: 'warning', buttons: ['Forget', 'Cancel'], defaultId: 1, cancelId: 1,
    message: 'Forget the contact email used for SEC EDGAR?', detail: 'The filing list in memory is cleared too.',
  });
  if (response !== 0) return;
  edgarEmail = '';
  filingsSession = null;
  await fsp.rm(edgarEmailPath(), { force: true });
}

async function removeFrenchData() {
  const { response } = await dialog.showMessageBox(mainWindow, {
    type: 'warning', buttons: ['Remove', 'Cancel'], defaultId: 1, cancelId: 1,
    message: 'Remove all downloaded data (French and Shiller) from this computer?',
  });
  if (response !== 0) return;
  await fsp.rm(datasetPath(), { force: true });
  await fsp.rm(path.join(dataRoot(), 'shiller.csv'), { force: true });
  mainWindow.webContents.reloadIgnoringCache();
}

function buildMenu() {
  const isMac = process.platform === 'darwin';
  const template = [
    ...(isMac ? [{ role: 'appMenu' }] : []),
    {
      label: 'Data',
      submenu: [
        { label: 'Download French Data Library files…', click: () => downloadFrenchData() },
        { label: 'Download Shiller S&P Composite data…', click: () => downloadShillerData() },
        { type: 'separator' },
        { label: 'Macro board: set FRED API key…', click: () => openKeyWindow() },
        { label: 'Macro board: update data…', click: () => updateMacroData() },
        { label: 'Macro board: remove FRED API key…', click: () => removeFredKey() },
        { type: 'separator' },
        { label: 'Filings: look up a company…', click: () => openFilingsWindow() },
        { label: 'Filings: forget contact email…', click: () => forgetEdgarEmail() },
        { type: 'separator' },
        { label: 'Show data folder', click: async () => { await fsp.mkdir(dataRoot(), { recursive: true }); shell.openPath(dataRoot()); } },
        { label: 'Remove downloaded data…', click: () => removeFrenchData() },
        { type: 'separator' },
        isMac ? { role: 'close' } : { role: 'quit' },
      ],
    },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        { role: 'reload' }, { type: 'separator' },
        { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' },
        { role: 'togglefullscreen' },
        ...(app.isPackaged ? [] : [{ role: 'toggleDevTools' }]),
      ],
    },
    {
      label: 'Help',
      submenu: [
        { label: 'Disclaimer', click: () => mainWindow?.loadURL(`${SCHEME}://${HOST}/disclaimer.html`) },
        { label: 'Sources', click: () => mainWindow?.loadURL(`${SCHEME}://${HOST}/sources.html`) },
        { type: 'separator' },
        { label: 'Project on GitHub', click: () => shell.openExternal(REPO_URL) },
        { label: `Version ${app.getVersion()}`, enabled: false },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

app.on('second-instance', () => { if (mainWindow) { if (mainWindow.isMinimized()) mainWindow.restore(); mainWindow.focus(); } });
app.on('web-contents-created', (_e, contents) => {
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });

app.whenReady().then(() => {
  lockDownSession(session.defaultSession);
  protocol.handle(SCHEME, handleAppRequest);
  buildMenu();
  loadEdgarEmail();
  // v0.4.0 rename: copy data downloaded under the old app name, once (desktop/electron/migrate.mjs).
  const migration = migrateLegacyData({ appDataDir: app.getPath('appData'), userDataDir: app.getPath('userData') });
  createWindow();
  if (migration.status === 'migrated') {
    dialog.showMessageBox({ type: 'info', message: 'Your downloaded data was copied from the previous version.',
      detail: `Copied ${migration.files.length} file(s) from ${migration.from}. That folder was left untouched; you can delete it.` });
  } else if (migration.status === 'failed') {
    dialog.showMessageBox({ type: 'warning', message: 'Your downloaded data could not be copied from the previous version.',
      detail: `${migration.error}. Nothing was changed in ${migration.from}; you can download the data again from the Data menu.` });
  }
});
