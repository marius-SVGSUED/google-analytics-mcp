/**
 * GA4 quick-select catalog.
 *
 * Ordering is not alphabetical and not the API's — it is measured. Every entry
 * carries how often it actually appeared across the 127 `run_report` calls
 * analysed in `docs/n8n/execution-analysis.md`, so the fields people really use
 * sit at the top of the list. The full 89 metrics / 375 dimensions stay reachable
 * through the free-text field; this is the shortcut, not the boundary.
 */

export interface CatalogEntry {
  /** GA4 API name, e.g. `screenPageViews`. */
  name: string;
  /** Short German label for the UI. */
  label: string;
  /** Times requested across the analysed executions. */
  uses: number;
  /** Shown as a warning when the field is selected. */
  caveat?: string;
}

/** Metrics, most-used first. */
export const METRICS: CatalogEntry[] = [
  { name: 'totalUsers', label: 'Nutzer', uses: 97 },
  { name: 'sessions', label: 'Sitzungen', uses: 81 },
  { name: 'screenPageViews', label: 'Seitenaufrufe', uses: 69 },
  { name: 'averageSessionDuration', label: 'Ø Sitzungsdauer', uses: 38 },
  { name: 'engagementRate', label: 'Interaktionsrate', uses: 33 },
  { name: 'newUsers', label: 'Neue Nutzer', uses: 28 },
  { name: 'bounceRate', label: 'Absprungrate', uses: 17 },
  {
    name: 'conversions',
    label: 'Conversions',
    uses: 15,
    caveat: 'Liefert 0, solange die Property nur die Purchase-Action definiert.',
  },
  {
    name: 'keyEvents',
    label: 'Key-Events',
    uses: 7,
    caveat: 'Liefert 0, solange die Property nur die Purchase-Action definiert.',
  },
  { name: 'engagedSessions', label: 'Aktive Sitzungen', uses: 4 },
];

/** Dimensions, most-used first. */
export const DIMENSIONS: CatalogEntry[] = [
  { name: 'pagePath', label: 'Seitenpfad', uses: 25 },
  { name: 'date', label: 'Datum', uses: 24 },
  { name: 'sessionDefaultChannelGroup', label: 'Kanalgruppe', uses: 21 },
  { name: 'sessionSource', label: 'Quelle', uses: 17 },
  { name: 'sessionMedium', label: 'Medium', uses: 17 },
  { name: 'deviceCategory', label: 'Gerätetyp', uses: 16 },
  { name: 'newVsReturning', label: 'Neu / Wiederkehrend', uses: 8 },
  { name: 'country', label: 'Land', uses: 8 },
  { name: 'platform', label: 'Plattform', uses: 6 },
  { name: 'hostName', label: 'Hostname', uses: 4 },
  { name: 'landingPage', label: 'Einstiegsseite', uses: 1 },
  { name: 'yearMonth', label: 'Jahr/Monat', uses: 1 },
];

/**
 * The GA4 Data API caps these per request; the n8n gate checks them before
 * spending a round trip. Mirroring the limits here means the UI can refuse to
 * build an impossible request in the first place.
 */
export const LIMITS = {
  maxDimensions: 9,
  maxMetrics: 10,
  maxDateRanges: 4,
  maxRowLimit: 250_000,
} as const;

/** Metric names whose value is meaningless without configured key events. */
export const CONVERSION_METRICS = new Set(['conversions', 'keyEvents']);

export function metricLabel(name: string): string {
  return METRICS.find((m) => m.name === name)?.label ?? name;
}

export function dimensionLabel(name: string): string {
  return DIMENSIONS.find((d) => d.name === name)?.label ?? name;
}

/* ------------------------------------------------------------- date helpers */

function iso(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function addDays(d: Date, days: number): Date {
  const copy = new Date(d.getTime());
  copy.setUTCDate(copy.getUTCDate() + days);
  return copy;
}

export interface DateRange {
  startDate: string;
  endDate: string;
  name?: string;
}

/**
 * The rolling 28-day window ending yesterday — the shape 89 of 127 analysed
 * calls used. Offered as the default so the common case needs no clicks.
 */
export function defaultRange(today = new Date()): DateRange {
  const end = addDays(today, -1);
  const start = addDays(end, -27);
  return { startDate: iso(start), endDate: iso(end) };
}

/**
 * The immediately preceding window of equal length. Only 12 of 127 calls did a
 * period comparison, and every one of them built it by hand — hence the toggle.
 */
export function previousRange(range: DateRange): DateRange {
  const start = new Date(`${range.startDate}T00:00:00Z`);
  const end = new Date(`${range.endDate}T00:00:00Z`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
    return { startDate: range.startDate, endDate: range.endDate };
  }
  const lengthDays = Math.round((end.getTime() - start.getTime()) / 86_400_000) + 1;
  const prevEnd = addDays(start, -1);
  const prevStart = addDays(prevEnd, -(lengthDays - 1));
  return { startDate: iso(prevStart), endDate: iso(prevEnd) };
}

export function isValidIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && iso(d) === value;
}
