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
- The site now really serves KaTeX 0.19.1. The October Dependabot bump changed package.json but left KaTeX 0.18.10 in
  `docs/vendor/`; CI now runs `node scripts/vendor.mjs --check`, which fails when a vendored file differs from the
  installed package.

- New **Backtest lab** (`lab.html`, also in the desktop app, Lab menu): try up to 120 settings of any published
  strategy (one or two parameters) and see the best one only next to the **probability of backtest overfitting** and
  the **deflated Sharpe ratio**, both on by default. The deflated Sharpe ratio counts every distinct setting tried on
  the same data and dates in the session, not just the current grid. Frozen verdict: survives only with DSR > 0.95 and
  PBO < 0.5. Matches the Python reference to 1e-9 (`tests/js/lab.test.mjs`). Spec: `docs/LAB_SPEC.md`.
- **TimesFM sidecar** (desktop only, ADR 0004): the Lab menu downloads the TimesFM 2.5 weights (Apache-2.0, pinned
  commit and SHA-256), runs the G3 walk-forward evaluation offline in your own Python, and shows the record on the
  lab's Forecast skill card. TimesFM 3.0 is refused. The first real run has not been made yet.

## v0.3.0 (2026-10-05)
How markets move, market timing, algorithm atlas, terminal and open-source survey pages.

## v0.2.0 (2026-10-02)
See the v0.2.0 release on GitHub.

## v0.1.0
Strategy Showdown v0.1.0: published trading algorithms side by side, web and desktop.
