# ADR 0003: SEC filings without a page bridge

- **Status:** Proposed. Accepted when the pull request that adds it is merged.
- **Date:** 2026-12-25
- **Scope:** the Electron desktop app (`desktop/electron/`) and the filings page (`docs/filings.html`). The website
  shows a synthetic company and makes no request beyond its own origin.
- **Builds on:** [ADR 0002](0002-macro-data-without-a-bridge.md) (in-memory session file, separate input window).
  ADR 0001 (preload bridge) stays Proposed for G9 paper orders.

## Context

G6 adds an SEC filings panel. Unlike the macro board, the user must choose **what** to download (a company), and
EDGAR requires each program to declare a User-Agent with a contact email and to stay at or under 10 requests per
second (`docs/FILINGS_SPEC.md` §1). The trading pages still must not get network access or a channel into the main
process.

## Options considered

1. **Build ADR 0001's bridge and add `lookupFilings(ticker)`.** Gives the page a way to start network requests. Not
   needed for a read-only panel. Rejected for G6.
2. **Let the page navigate to `app://showdown/filings.html?ticker=X` and have the main process download on that
   navigation.** No bridge, but any page (or injected script) could make the app hit EDGAR. Rejected.
3. **A separate lookup window, as for the FRED key; the main process downloads; the page reads one same-origin
   path.** Chosen.

## Decision

- **Lookup window.** **Data → Filings: look up a company** opens a modal window in its own in-memory session
  (partition `edgar-entry`), serving three bundled files from `desktop/electron/filings-entry/` at
  `app://edgarentry/` and accepting one `POST /lookup` (email, ticker or CIK, "remember" box, per-window nonce, 1 KB
  cap, one lookup at a time) (`desktop/electron/filingsentry.mjs`). Its request filter allows only `app://edgarentry/`.
  The main window's session does not route that origin.
- **Downloads** (`desktop/electron/edgar.mjs`): main process, separate in-memory session (`edgar-downloads`), exact
  URLs (`isEdgarUrl`), the User-Agent `Trading Floor Strategy Showdown/<version> <email>`, one app-wide limiter of at
  most 10 requests in any second, 20 s timeout, 20 MB cap, no automatic retry, a 403/429 stops with the SEC's
  10-minute advice. The ticker file is cached in memory for the app session.
- **Data path.** The result (company and filings, never the email) is held in memory and served at
  `app://showdown/data/session/filings.json`. Nothing EDGAR returns is written to disk.
- **Contact email.** Not a secret, but personal: kept in memory, and written to `<userData>/edgar-contact.json`
  (0600) only if the user ticks "remember". **Data → Filings: forget contact email** deletes it and clears the list.
  It is sent only to the two EDGAR hosts, scrubbed from error messages and never logged. The repository holds no
  contact email.
- **Links** in the page point only to `https://www.sec.gov/Archives/edgar/data/…`, are built by the engine from
  checked accession numbers, and open in the system browser (existing `will-navigate` rule).

## Consequences

- SECURITY_MODEL §2.3b stays true: no preload script, no IPC. The outbound list gains `data.sec.gov` and
  `www.sec.gov` (two exact URL shapes), and the app gains a third window and session.
- A third writable route into the main process exists, `POST app://edgarentry/lookup`, reachable only from the lookup
  window's session. Its worst case is one EDGAR lookup, rate-limited.
- The 10-per-second limit is per app process. Two copies of the app cannot run (single-instance lock), but other
  programs on the same network share the SEC's per-user budget; the app cannot see them.

## References

`docs/FILINGS_SPEC.md` §1 (SEC pages read 2026-12-25); Electron `session.fetch` and `ses.setUserAgent` (Electron
session API documentation).
