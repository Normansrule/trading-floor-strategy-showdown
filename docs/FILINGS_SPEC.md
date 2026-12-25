# SEC filings panel specification (G6)

The filings page (`docs/filings.html`) lists one company's recent filings with the U.S. Securities and Exchange
Commission (SEC): what was filed, when, for which period, with links to the documents on sec.gov. It counts filings by
kind of form. It does not read, summarise or rate the documents, and says nothing about what any filing implies for
any security or person.

- **Website:** a synthetic, invented company (`docs/engine/filings/synthetic.js`), labelled SYNTHETIC, with no links.
- **Desktop app:** **Data → Filings: look up a company** opens a small window where the user enters a contact email
  and a ticker or CIK (Central Index Key). The main process asks SEC EDGAR (Electronic Data Gathering, Analysis, and
  Retrieval) and serves the result to the page from memory at `app://showdown/data/session/filings.json`.
  See [ADR 0003](adr/0003-filings-without-a-bridge.md).

Evidence labels follow [EVIDENCE_POLICY.md](EVIDENCE_POLICY.md).

## 1. Terms checked (2026-12-25, publisher pages)

Read on 2026-12-25: "Accessing EDGAR Data"
(<https://www.sec.gov/search-filings/edgar-search-assistance/accessing-edgar-data>, last updated 2026-11-20), the SEC
Web Site Privacy and Security Policy (<https://www.sec.gov/files/privacy.htm>), Developer Resources
(<https://www.sec.gov/about/developer-resources>) and "EDGAR Application Programming Interfaces"
(<https://www.sec.gov/search-filings/edgar-application-programming-interfaces>) *(publisher)*.

| Term | What the app does |
|---|---|
| "Current max request rate: 10 requests/second"; the policy limits "a total of no more than 10 requests per second, regardless of the number of machines" | One sliding-window limiter per app process (`createRateLimiter` in `desktop/electron/edgar.mjs`): at most 10 request starts in any 1,000 ms. A lookup makes one or two requests; the ticker file is fetched once per app session. Tested with a fake clock (35 concurrent callers) and the real clock. |
| "Please declare your user agent in request headers", example `Sample Company Name AdminContact@<sample company domain>.com` | Every request sends `Trading Floor Strategy Showdown/<version> <contact email>`. The email is the user's own, typed in the lookup window; no request is made without a valid one. The repository contains no contact email. |
| Over the limit, "further requests … may be limited for a brief period. Once the rate of requests has dropped below the threshold for 10 minutes, the user may resume"; SEC may block excessive IPs | A 403 or 429 ends the lookup with that advice. Nothing retries automatically. |
| The APIs "do not require any authentication or API keys"; "data.sec.gov does not support Cross Origin Resource Scripting (CORS)" | No key. Requests come from the desktop main process only; the website never calls EDGAR. |
| "Information presented on www.sec.gov is considered public information and may be copied or further distributed"; do not use the SEC seal or logos; "SEC" and EDGAR names are trademarks not to be used "in connection with an SEC- or EDGAR-related business without a license" | No SEC artwork. The page names the source and says the app is not affiliated with or endorsed by the SEC. The policy covers www.sec.gov and does not name data.sec.gov *(unverified for data.sec.gov)*, so the app keeps lookups in memory and the tests use hand-written fixtures, not recorded responses. |

## 2. Requests and formats (`docs/engine/filings/edgar.js`)

| Purpose | URL |
|---|---|
| Ticker → CIK | `https://www.sec.gov/files/company_tickers.json` (linked from "Accessing EDGAR Data" as the "data file for ticker, CIK, EDGAR conformed company name associations"; SEC says these files "do not guarantee accuracy or scope") |
| Company and recent filings | `https://data.sec.gov/submissions/CIK##########.json` (10 digits with leading zeros) |

Nothing else is reachable (`isEdgarUrl`): https only, exact host and path, no query string, no credentials, no port.
20 s timeout, 20 MB cap, a redirect off the allowlist fails the request.

The SEC pages state that the submissions JSON holds the filer's current name, former names, exchanges and tickers, and
"at least one year's of filing or to 1,000 (whichever is more) of the most recent filings in a compact columnar data
array", with older filings in further files listed under `files`. They do **not** name the fields. The field names
used here (`cik`, `name`, `tickers`, `exchanges`, `sicDescription`, `fiscalYearEnd`, `filings.recent.accessionNumber`,
`filingDate`, `reportDate`, `form`, `primaryDocument`, `primaryDocDescription`, `filings.files[].filingCount`) and
the ticker file's `cik_str`, `ticker`, `title` are from the files as served *(unverified: not documented on the pages
read; to be confirmed against a live response before v1.0)*. The parser refuses rather than guesses: parallel arrays of
different lengths, a missing column, a filing date not in `YYYY-MM-DD`, an accession number not in
`##########-##-######` or a CIK that is not 1–10 digits rejects the response. An empty `reportDate` is shown as missing.

Links are built, not copied from the response: `https://www.sec.gov/Archives/edgar/data/<CIK without zeros>/<accession
without dashes>/<accession>-index.htm`, and the primary document in the same folder when its name contains only
letters, digits, `.`, `_`, `-` and `/` and no `..` (otherwise only the index link is shown). The archive folder layout
is EDGAR's public convention *(secondary)*.

## 3. Panel computations

- **Filings newest first** (filing date, then accession number).
- **Form groups** (`FORM_GROUPS`): annual (10-K, 20-F, 40-F and amendments), quarterly (10-Q), current (8-K, 6-K),
  insider (Forms 3, 4, 5, 144), ownership (Schedules 13D/13G, 13F-HR), proxy (DEF 14A …), registrations and
  prospectuses (S-1, S-3, S-4, S-8, F-1, F-3, 424B*); everything else is "other". Each form is in one group only.
- **Counts:** filings with `now − 365 days < filingDate ≤ now`, per group and in total; `now` is the retrieval date
  (UTC). Only the recent list is counted; when the recent list covers less than a year this undercounts, and the page
  shows how many older filings EDGAR lists elsewhere.
- **Latest annual and quarterly report:** the newest filing of that group filed on or before `now`, with its period.

No Python twin: the panel computes counts and dates, no statistics. `tests/js/filings.test.mjs` checks each rule
against a hand-written fixture with known answers.
