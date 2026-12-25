# Macro board specification (G5)

The macro board (`docs/macro.html`) shows United States interest rates, a few monthly economic series, how much those
series were revised after first publication, and the upcoming release dates. It states numbers and dates. It makes no
forecast, gives no signal and says nothing about what any value implies for any security or person.

- **Website:** synthetic data only (`docs/engine/macro/synthetic.js`), labelled SYNTHETIC on every panel.
- **Desktop app:** real data, downloaded by the main process when the user asks (**Data → Macro board: update data**),
  kept **in memory only** for the running session and served to the page at `app://showdown/data/session/macro.json`.
  Nothing from FRED is ever written to disk, bundled, committed or uploaded. See [ADR 0002](adr/0002-macro-data-without-a-bridge.md).

Evidence labels follow [EVIDENCE_POLICY.md](EVIDENCE_POLICY.md).

## 1. Terms checked (2026-12-23, publisher pages)

FRED® API Terms of Use (<https://fred.stlouisfed.org/docs/api/terms_of_use.html>) and the FRED legal page
(<https://fred.stlouisfed.org/legal/>), read 2026-12-23 *(publisher)*:

| Term | What the app does |
|---|---|
| Applications must show: "This product uses the FRED® API but is not endorsed or certified by the Federal Reserve Bank of St. Louis." and show users the link to the Terms of Use | The notice and the link are on the board, in the key window and in the update dialog (`FRED_NOTICE` in `docs/engine/macro/fred.js`). |
| The API key is "uniquely associated with you" | Each user enters their own key. The project ships no key. The key is encrypted with Electron's asynchronous `safeStorage` API, never sent to the page and never logged. |
| "Copyrighted series contain the word 'Copyright' in their notes." Third-party series may be used for "your own personal use"; other uses need the owner's permission | Every series' notes are read before its values. A series whose notes carry a copyright notice is downloaded only after the user confirms, in that session, that the use is personal. |
| The legal page's prohibitions apply to "all use of FRED data—including non-commercial, educational, and personal use" and include: "Store, cache, or archive any portion of the FRED® Services or FRED® Content" (without the Bank's prior written consent) | FRED values live only in the main process's memory and vanish when the app quits. Tests use synthetic data in FRED's response shape, never recorded FRED responses. |
| The same list bars use "in connection with the development or training of any software program or system or machine learning" | The board does no model training. G7 (backtest lab, TimesFM sidecar) must re-read this before any FRED series reaches a model. |
| No published numeric rate limit; FRED may limit bandwidth or transactions | The app makes at most about 30 requests per update, one at a time, at least 500 ms apart. |

Treasury: the par yield curve CSV is the "Download CSV" file for one year
(`/resource-center/data-chart-center/interest-rates/daily-treasury-rates.csv/<year>/all?type=daily_treasury_yield_curve…`),
fetched successfully 2026-12-23. That URL is not described on Treasury's XML feed page, and no Treasury page read on
2026-12-23 states a licence for the data *(unverified)*; works of the United States Government are not subject to
copyright in the United States under 17 U.S.C. § 105 *(secondary for this dataset)*. The app treats Treasury data like
FRED data anyway: in memory only, never redistributed.

## 2. FRED requests (`docs/engine/macro/fred.js`)

| Purpose | Endpoint | Parameters (besides `api_key`, added by the main process, and `file_type=json`) |
|---|---|---|
| Title, units, frequency, copyright notice | `fred/series` | `series_id` |
| Every vintage of recent observations | `fred/series/observations` | `series_id`, `observation_start` = `realtime_start` = 40 months ago, `realtime_end=9999-12-31` |
| Which release a series belongs to | `fred/series/release` | `series_id` |
| Scheduled release dates | `fred/release/dates` | `release_id`, `realtime_start` = today, `realtime_end=9999-12-31`, `include_release_dates_with_no_data=true`, `sort_order=asc` |

Response shapes *(publisher, API documentation pages read 2026-12-23)*: `observations[]` entries carry
`realtime_start`, `realtime_end`, `date` and `value` (a string); `seriess[]` entries carry `id`, `title`, `units`,
`frequency`, `seasonal_adjustment_short`, `last_updated` and an optional `notes`; `releases[]` entries carry `id` and
`name`; `release_dates[]` entries carry `release_id` and `date`. A value of `"."` is treated as missing and dropped
(the documentation page read does not describe missing values, so any other non-numeric value is an error rather than
a guess). An `error_code` body is reported as a failed read. FRED's documentation notes that release dates "do not
necessarily represent when data will be available on the FRED or ALFRED websites"; the board says so.

## 3. Treasury CSV (`docs/engine/macro/treasury.js`)

Header `Date` then one column per tenor (`1 Mo`, `1.5 Month`, `2 Mo`, `3 Mo`, `4 Mo`, `6 Mo`, `1 Yr`, `2 Yr`, `3 Yr`,
`5 Yr`, `7 Yr`, `10 Yr`, `20 Yr`, `30 Yr` on 2026-12-23), newest day first, dates `MM/DD/YYYY`, yields in percent.
Columns are matched by name; unknown columns are ignored; `3 Mo`, `2 Yr` and `10 Yr` are required. Empty cells are
missing (null), never zero. A duplicated date, a wrong field count or a yield outside −5…30 % rejects the file. The app
downloads the current and the previous calendar year.

## 4. Board computations (`docs/engine/macro/board.js`)

All series are oldest first. `latest`, `first` and `asOf(day)` are as in `docs/engine/data/vintage.js` (ALFRED
real-time periods).

- **Transforms** on a series of (date, value):
  - `level`: the value.
  - `diff`: value minus the previous observation's value (the first observation has none).
  - `yoy`: 100 × (value / value at the same date one year earlier − 1); observations without an observation dated
    exactly one year earlier are left out; a zero base is an error.
- **Tile** for one series: apply the transform to the latest-release series. Value = last transformed observation;
  previous = the one before; change = value − previous. **First published:** let *d* be the day the last observation's
  first value appeared (`knownFrom` of its first release); transform `asOf(d)` and take the same observation.
  **Revised since first publication** = value − first-published value. **Revision statistics** over the last 36
  observations of the raw (untransformed) series: count, number revised, mean and largest absolute difference between
  first and latest release (from `revisionStats`).
- **Yield curve:** the latest Treasury row; the last row on or before (latest − 30 days); the last row on or before
  (latest − 365 days). Points are the non-missing tenors, sorted by maturity in years (`1 Mo` = 1/12, `1.5 Month` =
  1.5/12, …).
- **Spreads** (percentage points), for each row in the 365 days after (latest − 365 days) that has both legs:
  10Y−2Y = `10 Yr` − `2 Yr`, 10Y−3M = `10 Yr` − `3 Mo`. Report the latest value, the minimum, the maximum, the number
  of days below zero and the number of days. The board defines an inverted curve as a negative spread and makes no
  claim about what inversion predicts *(the related literature is unverified in this project; see G1)*.
- **Calendar:** release dates from today to today + 45 days inclusive, sorted by date then release name.
- **Freshness** (`contentAge`): each source's newest observation against its budget (7 days for daily series and the
  Treasury curve, 75 days for monthly series). The combined status is stale if any source is stale.
- **Failures:** a failed read is listed by source and shown as failed, never as an empty or zero value.

The independent Python reference (`tests/python/macro_reference.py`) implements this section from the text above;
`tests/js/macro.test.mjs` checks the engine against it to 1e-9 on the synthetic fixture.
