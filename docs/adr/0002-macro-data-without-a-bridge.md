# ADR 0002: Macro board data without a page bridge

- **Status:** Proposed. Accepted when the pull request that adds it is merged; until then nothing here ships.
- **Date:** 2026-12-23
- **Scope:** the Electron desktop app (`desktop/electron/`) and the macro board page (`docs/macro.html`). The website is
  unaffected: it shows synthetic data and makes no request beyond its own origin.
- **Relation to ADR 0001:** ADR 0001 (preload bridge, still Proposed) remains the plan for broker paper orders (G9).
  This ADR shows that G5 does not need it, so G5 adds no preload script and no IPC.

## Context

G5 adds a macro board: the U.S. Treasury par yield curve, a few FRED® series with their revision history, and their
release dates. Three facts shape it:

1. The page must not get network access, an API key or a place to keep one (project rules; ADR 0001 context).
2. FRED requires each user's own API key, and FRED's legal terms (read 2026-12-23) bar, without the Bank's written
   consent, storing, caching or archiving FRED content, for personal use too (`docs/MACRO_SPEC.md` §1).
3. The page only needs to **read** the data. It never needs to send anything back. (Orders, in G9, do.)

## Options considered

1. **Build ADR 0001's bridge now and add `getMacroSeries()`.** Works, but brings a preload script and IPC into the
   floor a gate early, for a read-only need. Rejected for G5.
2. **Main process downloads to a file under `<userData>/data/`, page reads it over `app://showdown/data/local/`**
   (the French and Shiller pattern). No bridge, but writes FRED content to disk, which FRED's terms bar. Rejected.
3. **Main process downloads on request and keeps the result in memory; the existing `app://` protocol handler serves
   it at one fixed path.** No bridge, no IPC, nothing written to disk. Chosen.

For the key the options were: a field in the page (rejected: the key would pass through the page); an environment
variable (rejected: unfriendly, and stored in shell profiles in plain text); a separate small window. Electron's
`dialog` has no text input, so the key is entered in a separate window.

## Decision

- **Data path.** **Data → Macro board: update data** asks the user to confirm (with the FRED notice and Terms of Use
  link), then the main process downloads, in a separate in-memory session, from exactly two hosts and the paths the
  board uses (`isMacroUrl` in `desktop/electron/macro.mjs`): `api.stlouisfed.org` (`/fred/series`,
  `/fred/series/observations`, `/fred/series/release`, `/fred/release/dates`) and `home.treasury.gov` (the yearly
  par-yield-curve CSV). Requests run one at a time, at least 500 ms apart, with a 20-second timeout and a 5 MB cap;
  a redirect off the allowlist fails the request. The parsed result is held in a variable in the main process and
  served by the `app://` handler at `app://showdown/data/session/macro.json` with the usual headers. It is never
  written to disk and disappears when the app quits or the key is removed.
- **The page** fetches that one same-origin path and, if it is absent, shows the synthetic board. Its CSP, sandbox,
  context isolation and the window's request filter are unchanged.
- **Key window.** **Data → Macro board: set FRED API key** opens a modal window with its own in-memory session
  (partition `macro-key`). That session's `app://` handler serves three bundled files from
  `desktop/electron/key-entry/` at `app://keyentry/` and accepts one `POST /save` carrying the key and a random
  per-window nonce (`desktop/electron/keyentry.mjs`). Its request filter allows only `app://keyentry/`. The main
  window's session does not route `app://keyentry/` at all, so the trading pages can neither read nor write the key.
- **Key storage.** The key is checked against FRED's format (32 lower-case letters and digits), encrypted with
  `safeStorage.encryptStringAsync` and written to `<userData>/fred-key.bin` (mode 0600). If asynchronous encryption is
  unavailable, or on Linux the backend is `basic_text` (a fixed, public key), the key is kept in memory for the session
  instead of being stored weakly. It is appended to FRED URLs only at request time, scrubbed from every error message,
  never logged, never sent to any other host and never returned to a page.
- **Copyrighted series.** The series metadata is read first; if FRED's notes carry a copyright notice, the user is
  asked, that session, to confirm personal use before any values are requested. The optional third-party series is
  off unless the user ticks it in the update dialog.
- **Tests:** `tests/js/macro.test.mjs` (parsers, board, Python cross-check, page rules), `tests/js/desktop-macro.test.mjs`
  (allowlist, key handling, copyright confirmation, failure scrubbing, no disk writes, no preload/IPC in `main.mjs`),
  and the desktop launch test (key window end to end; the main window cannot reach `app://keyentry/`; no bridge).

## Consequences

- SECURITY_MODEL §2.3b ("no preload script and no IPC channel") stays true. The outbound-request list gains the two
  macro hosts, and the app gains a second window and session (the key window).
- A second, writable route into the main process exists: `POST app://keyentry/save`. It is reachable only from the key
  window's session, accepts at most 1 KB, needs the nonce of the window that is open, and can only replace the stored
  key (never read it).
- Data are downloaded again after every restart. That is the cost of not storing FRED content.
- G7 must re-read FRED's terms before any FRED series is fed to a model (the terms bar use "in connection with the
  development or training of" machine learning).
- G9 (paper orders) still needs ADR 0001 or a successor; nothing here pre-approves it.

## References

- FRED® API Terms of Use <https://fred.stlouisfed.org/docs/api/terms_of_use.html> and legal terms
  <https://fred.stlouisfed.org/legal/>, read 2026-12-23 (summary in `docs/MACRO_SPEC.md` §1).
- Electron `safeStorage` asynchronous API (`isAsyncEncryptionAvailable`, `encryptStringAsync`, `decryptStringAsync`,
  `getSelectedStorageBackend`), as typed in the installed Electron 45.4.1 `electron.d.ts`.
- Electron security checklist <https://www.electronjs.org/docs/latest/tutorial/security> (context isolation, sandbox,
  no Node.js in remote or untrusted content, session permission handlers).
