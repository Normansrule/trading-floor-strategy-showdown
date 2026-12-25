# Changelog

Release notes for every version. Versions up to v0.3.0 were published as "Strategy Showdown"
(github.com/Normansrule/strategy-showdown).

## Unreleased (v0.4.0)
- Renamed to **Trading Floor Strategy Showdown** (repository `Normansrule/trading-floor-strategy-showdown`; website
  `normansrule.github.io/trading-floor-strategy-showdown/`). Old repository and clone URLs redirect; GitHub Pages does
  not redirect, so `normansrule.github.io/strategy-showdown/` stops working.
- Desktop app: installers, window title and data folder use the new name. On first launch the app copies the data you
  downloaded with an earlier version from the old "Strategy Showdown" data folder, checks every file by SHA-256, and
  leaves the old folder untouched. The light/dark theme choice is not carried over.
- Added a test that fails on any stray use of the old name outside this file.
- New **Trading floor** page (`floor.html`, also in the desktop app): watchlist, candlestick chart with volume and VWAP,
  depth ladder, time and sales, paper orders and P&L on a simulated market (eight invented `.SIM` instruments, GARCH
  volatility). Command line: `buy 100 alfa`, `sell 200 brvo @ 213.10`, `cancel all`, `flatten`, `max chart`, `help`.
  Nothing is fetched or stored.
- ADR 0001 proposes the narrow preload bridge the floor will need for real delayed data and broker paper orders
  (not built; the desktop app still has no preload script and no IPC).
- New **Macro board** page (`macro.html`): Treasury par yield curve (latest, a month and a year earlier), 10Y−2Y and
  10Y−3M spreads, five FRED® series with their value as first published and their revisions, and a 45-day release
  calendar. Synthetic data on the website. In the desktop app, **Data → Macro board** downloads real data with your
  own FRED API key (kept with the asynchronous `safeStorage` API), held in memory only because FRED's terms bar storing
  its data; copyrighted series need your confirmation of personal use. No preload script or IPC (ADR 0002). Numbers
  cross-checked against an independent Python reference to 1e-9.
- New **SEC filings** page (`filings.html`): one company's recent filings, newest first, filterable by kind of form,
  with counts for the last 365 days and links to each document on sec.gov. Synthetic company on the website. In the
  desktop app, **Data → Filings: look up a company** asks SEC EDGAR with your own contact email in the User-Agent, at
  most 10 requests per second, and holds the result in memory only. No preload script or IPC (ADR 0003).
- The site now really serves KaTeX 0.19.1. The October Dependabot bump changed package.json but left KaTeX 0.18.10 in
  `docs/vendor/`; CI now runs `node scripts/vendor.mjs --check`, which fails when a vendored file differs from the
  installed package.

## v0.3.0 (2026-10-05)
How markets move, market timing, algorithm atlas, terminal and open-source survey pages.

## v0.2.0 (2026-10-02)
See the v0.2.0 release on GitHub.

## v0.1.0
Strategy Showdown v0.1.0: published trading algorithms side by side, web and desktop.
