# Backtest lab specification (G7)

The lab (`docs/lab.html`, engine `docs/engine/lab.js`, Python twin `tests/python/reference.py → lab_run`) answers one
question: *after trying these settings, is the best one distinguishable from luck?* It never shows a best setting
without its overfitting checks unless the user switches them off, and then it says so.

## 1. Inputs
- **Strategy:** any card in `docs/engine/strategies/index.js`.
- **Grid:** at most two of the strategy's parameters, each `from`, `to`, `step` inside the card's `min`/`max`; whole
  numbers for whole-number parameters; values rounded to 1e-9 so decimal steps are exact. Every other parameter keeps
  its default. At most **120** settings per run (`MAX_VARIANTS`). No axis = one run at the defaults.
- **Costs:** the engine presets (realistic 10 bp per trade and 50 bp a year to borrow, or none).
- **Date range:** optional `start`/`end` months.

## 2. Runs
All settings run through `sweep` (`docs/engine/overfit.js`) → `compare` (`runner.js`): identical months for every
setting, set by the slowest warm-up, the same costs and T-bill rate. The **best** setting is the one with the highest
full-period Sharpe ratio of monthly excess returns after costs (first one on ties).

## 3. Probability of backtest overfitting (on by default)
CSCV exactly as `docs/ENGINE_SPEC.md` §8, on the grid's excess-return columns. Block count: the largest even
S ≤ 16 (≤ 20) with at least **6 months per block** (`chooseS`); with fewer than 12 months PBO is "too short"; with one
setting it does not apply.

## 4. Deflated Sharpe ratio (on by default)
`deflatedSharpe` (`docs/engine/metrics.js`, Bailey & López de Prado 2014) of the best setting, with **N and V taken
from every distinct configuration tried in this page session on the same dataset and requested date range** (the
"family"), not only the current grid:

- a configuration is (strategy, parameters, trade cost, borrow cost); running it again does not add to N;
- another grid, another strategy or other costs on the same family do add to N;
- another date range or dataset starts another family;
- trials in one family can have slightly different evaluation windows (warm-ups differ); their Sharpe ratios are
  pooled anyway, which errs towards a higher luck bar;
- the ledger lives in memory; reloading the page or pressing *Forget tried settings* clears it. The lab cannot know
  what was tried elsewhere, so N is a lower bound.

## 5. Verdict (frozen)
- **Survives** only if DSR > 0.95 **and** PBO < 0.5 (the G3 timing-test bars).
- **Does not survive** if both checks ran and either bar is missed.
- **Not enough to check** if either check could not run (one setting, too few months).
- **Unchecked** if the user switched a check off. Never "survives".

Each verdict lists its reasons in plain words. The verdict panel ends with "History is a base rate, not a forecast."

## 6. Tests
`tests/js/lab.test.mjs`: grid rules, block choice, the ledger's counting, the verdict rule, and a cross-check of
T, N, best, every Sharpe ratio, S, PBO, probability of loss, the degradation fit, every λ, DSR, SR0, V and the verdict
against `tests/fixtures/expected-lab.json` (written by the Python reference) to 1e-9 relative.

## 7. Forecast skill card
Shows the TimesFM record the desktop app saved (`<userData>/data/timesfm-summary.json`, ADR 0004), validated by
`docs/engine/forecast-skill.js`: per window (A after release, B after the stated cutoffs, C full history with
"possible pretraining overlap"), months, directional accuracy with its Wilson interval, MASE, 80% band coverage, the
frozen returns and calibration tests, the power notes, and the timing test (deflated Sharpe with N = 12 and PBO). On
the website, and on a computer that has not run it, the card says there is no record. TimesFM never appears as a
price prediction.
