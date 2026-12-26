# Desk Brief v1: specification

The Desk Brief is a short text, written by rules, that places one market series against its own history in four
sections: valuation, trend, momentum and volatility. It lives on `docs/brief.html` (website and desktop app).
JavaScript: `docs/engine/brief.js`. Independent Python reference: `tests/python/reference.py` (`brief_numbers`),
written from this file. Fixtures: `tests/fixtures/brief-dataset.json` (synthetic), `expected-brief.json`.

## 1. What the brief may and may not say

These rules come from the project's non-negotiable rules and are enforced by `tests/js/brief.test.mjs`.

1. **Impersonal and identical for every reader.** The text is a pure function of the data series. No account,
   position, order, preference, watchlist or stored setting reaches it. Two readers of the same data get the same
   words. (Test: the same series gives byte-identical output, and `buildBrief` takes no user argument.)
2. **Every sentence links to its numbers and a citation.** Each sentence carries the ids of the numbers it states
   (rendered as links to rows of the numbers table, which give the value and how it was computed) and at least one
   citation key from `docs/data/citations.json`. Caveat sentences that state no number still carry a citation.
   Every sentence in the four topic sections that is not a caveat states at least one number.
3. **No advice, no prediction.** No sentence tells anyone to act or says what will happen. A list of banned words
   (`BANNED_WORDS`: buy, sell, should, recommend, will, expect, likely, overvalued, cheap, forecast, …) is checked
   on every sentence of every brief the tests build; the page also refuses to render a brief that fails it.
4. **Every section ends with** "History is a base rate, not a forecast."
5. **No price prediction from TimesFM** (or any model) appears in the brief. TimesFM stays in the Backtest lab.
6. Every number comes from tested code: `briefNumbers` (JavaScript) matches `brief_numbers` (Python) to 1e-9.

Not legal advice: the wording rules are engineering guards, not a legal review. A lawyer checks before any public
"advice" feature.

## 2. Input

`series = { dates, ret, cash, cape? }`, monthly, aligned, oldest first. `ret[t]` is the total return from month
t−1 to t; `cash[t]` the cash return over the same month (0 where the data have no short rate, as in Shiller's
data); `cape[t]` is the published PE10 value or null. At least 240 months. T is the last index. Sources:
synthetic (labelled), the user's own French copy (no CAPE), Shiller's S&P Composite (user-fetched, pinned commit,
SHA-256 checked; monthly average prices; cash 0%).

Quantiles are Hyndman–Fan type 7 (linear interpolation; numpy's default): sorted x, h = (n−1)p, value
x[⌊h⌋] + (h−⌊h⌋)(x[⌊h⌋+1] − x[⌊h⌋]). "Fifth" = number of quintile cuts (type-7 quantiles at 0.2, 0.4, 0.6, 0.8 of
the reference set) strictly below the value: 0 (lowest) to 4 (highest). Standard deviations use n − 1.

## 3. Numbers

**Trend** (Faber's 10-month rule; citation `faber2007tactical`). Index I_t = Π_{s≤t}(1 + ret_s).
SMA_t = mean(I_{t−9..t}) for t ≥ 9; above_t = I_t > SMA_t.
`trend.gap` = I_T/SMA_T − 1; `trend.above`; `trend.nMonths` = T − 8; `trend.shareAbove`.
For t = 9..T−1, x_{t+1} = ret_{t+1} − cash_{t+1}, grouped by whether above_t equals above_T:
`trend.nSame`, `trend.meanSame`, `trend.posSame` (share > 0), and the same for the other group.

**Momentum** (12-month look-back of time-series momentum; `moskowitz2012tsmom`).
m_t = Π_{s=t−11..t}(1 + ret_s)/(1 + cash_s) − 1 for t ≥ 11. `mom.r12` = m_T; `mom.positive` = m_T > 0.
For t = 11..T−12: f_t = Π_{s=t+1..t+12}(1 + ret_s)/(1 + cash_s) − 1, grouped by (m_t > 0) = (m_T > 0):
`mom.nSame`, `mom.medSame`, `mom.posSame`, `mom.indepSame` = ⌊nSame/12⌋; `mom.nOther`, `mom.medOther`, `mom.posOther`.

**Volatility** (clustering: `cont2001stylized`, `bollerslev1986garch`).
v_t = sd(ret_{t−11..t})·√12 for t ≥ 11. Reference set V = {v_t : t = 11..T}.
`vol.now` = v_T; `vol.pct` = share of V ≤ v_T; `vol.nReadings` = |V|; `vol.bucket` = fifth of v_T within V.
For t = 11..T−12 the pair (v_t, v_{t+12}): `vol.nPairs`, `vol.corr` (Pearson), `vol.medAll` = median v_{t+12};
for pairs with fifth(v_t) = `vol.bucket`: `vol.nSame`, `vol.medSame`, `vol.p10Same`, `vol.p90Same`.

**Valuation** (`campbell1998valuation`, data `shiller_data`; only when the series has CAPE).
c = last index with CAPE > 0 (its month is `valuationAsOf`). Reference set C = {cape_t > 0, t ≤ T}.
`val.cape`, `val.pct` = share of C ≤ cape_c, `val.nValid` = |C|, `val.bucket` = fifth of cape_c within C.
For each t with a CAPE and t + 120 ≤ T: a_t = (Π_{s=t+1..t+120}(1 + ret_s))^(1/10) − 1 (nominal total return,
not over cash). All such t: `val.nAll`, `val.medAll`, `val.p10All`, `val.p90All`. Those with fifth(cape_t) =
`val.bucket`: `val.nSame`, `val.medSame`, `val.p10Same`, `val.p90Same`, `val.indepSame` = ⌊nSame/120⌋.
Empty groups give null (the text then says there is no comparable history).

## 4. Honesty notes printed with the brief

- The fifths for valuation and volatility are cut from the **whole sample, later months included**: the brief
  describes the record; it is not a rule anyone could have followed in real time (look-ahead). The timing page's
  CAPE rule, which is tradeable, uses an expanding median and a 6-month lag instead.
- Overlapping windows: the count of non-overlapping periods is printed next to every forward-looking range.
- Shiller prices are monthly averages (Working 1960): the trend section says so when that data set is used.
- Earnings for the latest months are interpolated, and CPI is published with a delay: the latest CAPE may move.
- Synthetic data are labelled on the page and in the brief header.

## 5. Choices that are ours (adaptation)

The 12-month volatility window, the ten-year valuation horizon, quintiles as the grouping, nominal (not real)
returns for valuation, and returns over cash for trend and momentum. Labelled "adaptation" on the page.
