// The series on the macro board. Ids are FRED series ids; the desktop app reads each series' own metadata (title,
// units, copyright notice) from FRED at download time, so nothing here is shown as a fact about the series except the
// transform the board applies. `optional` series are off until the user asks for them; `budgetDays` is the board's
// own staleness rule (how old the newest observation may be before the tile says "stale"), not a claim about FRED.

export const FRED_SERIES = [
  { id: 'DFF', label: 'Effective federal funds rate', transform: 'level', unit: '%', budgetDays: 7 },
  { id: 'CPIAUCSL', label: 'Consumer prices (CPI), change over 12 months', transform: 'yoy', unit: '%', budgetDays: 75 },
  { id: 'UNRATE', label: 'Unemployment rate', transform: 'level', unit: '%', budgetDays: 75 },
  { id: 'PAYEMS', label: 'Nonfarm payrolls, change over the month', transform: 'diff', unit: 'thousand jobs', budgetDays: 75 },
  { id: 'INDPRO', label: 'Industrial production, change over 12 months', transform: 'yoy', unit: '%', budgetDays: 75 },
  // Expected to be a third-party series (ICE Data Indices); the app does not rely on this comment: it reads FRED's own
  // notes for EVERY series at download time and asks the user to confirm personal use before downloading any series
  // whose notes carry a copyright notice. `optional`: off unless the user turns it on.
  { id: 'BAMLH0A0HYM2', label: 'US high-yield bond spread (option-adjusted)', transform: 'level', unit: '%', budgetDays: 7, optional: true },
];

/** Months of history downloaded (with every vintage) for each series: enough for 12-month changes and revisions. */
export const HISTORY_MONTHS = 40;

/** The Treasury curve's freshness budget in days (weekends and holidays included). */
export const TREASURY_BUDGET_DAYS = 7;

/** Calendar look-ahead in days. */
export const CALENDAR_DAYS = 45;

export const findSeries = id => FRED_SERIES.find(s => s.id === id) || null;
