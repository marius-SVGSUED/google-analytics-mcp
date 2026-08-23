/**
 * Result rendering: report table plus a small bar chart.
 *
 * The chart is hand-drawn SVG rather than Chart.js or D3. Two reasons: the bundle
 * must inline every byte it uses, and a charting library costs more than the one
 * chart type this View needs; and an inline SVG inherits the host's CSS variables
 * directly, so a theme switch recolours the axes for free.
 *
 * Everything here builds DOM nodes. No `innerHTML` touches server data — GA4
 * dimension values are strings from the open web (page paths, referrer hosts,
 * campaign names) and are treated as text, never as markup.
 */

import { LIMITS } from './catalog';

export interface ReportHeader {
  name: string;
  type?: string;
}

export interface ReportRow {
  dimensionValues?: { value?: string }[];
  metricValues?: { value?: string }[];
}

export interface Report {
  dimensionHeaders?: ReportHeader[];
  metricHeaders?: ReportHeader[];
  rows?: ReportRow[];
  rowCount?: number;
  totals?: ReportRow[];
  metadata?: { currencyCode?: string; timeZone?: string };
}

/** The server's envelope: `{ ok, tool, applied_filters, report }` or an error. */
export interface ToolEnvelope {
  ok?: boolean;
  tool?: string;
  report?: Report;
  applied_filters?: Record<string, unknown>;
  errors?: {
    error?: string;
    parameter?: string;
    received?: unknown;
    allowed?: unknown;
    hint?: string;
  }[];
  [key: string]: unknown;
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, string> = {},
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  for (const c of children) node.append(c);
  return node;
}

function svgEl(tag: string, attrs: Record<string, string> = {}): SVGElement {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  return node;
}

/**
 * Every value in a GA4 response is a string, including integers and floats —
 * `metricHeaders[].type` says how to read it. Formatting follows that type.
 */
function formatMetric(raw: string | undefined, type: string | undefined, currency?: string): string {
  if (raw === undefined || raw === '') return '–';
  const n = Number(raw);
  if (!Number.isFinite(n)) return raw;

  switch (type) {
    case 'TYPE_INTEGER':
      return n.toLocaleString('de-DE');
    case 'TYPE_FLOAT':
      return n.toLocaleString('de-DE', { maximumFractionDigits: 2 });
    case 'TYPE_SECONDS': {
      const total = Math.round(n);
      const m = Math.floor(total / 60);
      const s = total % 60;
      return `${m}:${String(s).padStart(2, '0')} min`;
    }
    case 'TYPE_CURRENCY':
      return n.toLocaleString('de-DE', {
        style: 'currency',
        currency: currency && /^[A-Z]{3}$/.test(currency) ? currency : 'EUR',
      });
    default:
      // Rates arrive as TYPE_FLOAT in a 0..1 range; show them as percentages.
      return n.toLocaleString('de-DE', { maximumFractionDigits: 2 });
  }
}

function isRateMetric(name: string): boolean {
  return /rate$/i.test(name);
}

function formatCell(
  raw: string | undefined,
  header: ReportHeader | undefined,
  currency?: string,
): string {
  if (header && isRateMetric(header.name)) {
    const n = Number(raw);
    if (Number.isFinite(n)) {
      return `${(n * 100).toLocaleString('de-DE', { maximumFractionDigits: 1 })} %`;
    }
  }
  return formatMetric(raw, header?.type, currency);
}

export function renderReportTable(report: Report): HTMLElement {
  const dimHeaders = report.dimensionHeaders ?? [];
  const metHeaders = report.metricHeaders ?? [];
  const rows = report.rows ?? [];
  const currency = report.metadata?.currencyCode;

  if (rows.length === 0) {
    return el('p', { class: 'note' }, 'Keine Zeilen im gewählten Zeitraum.');
  }

  const table = el('table');
  const thead = el('thead');
  const headRow = el('tr');
  for (const h of dimHeaders) headRow.append(el('th', {}, h.name));
  for (const h of metHeaders) headRow.append(el('th', { class: 'num' }, h.name));
  thead.append(headRow);
  table.append(thead);

  const tbody = el('tbody');
  for (const row of rows) {
    const tr = el('tr');
    for (let i = 0; i < dimHeaders.length; i++) {
      tr.append(el('td', {}, row.dimensionValues?.[i]?.value ?? '–'));
    }
    for (let i = 0; i < metHeaders.length; i++) {
      tr.append(
        el('td', { class: 'num' }, formatCell(row.metricValues?.[i]?.value, metHeaders[i], currency)),
      );
    }
    tbody.append(tr);
  }
  table.append(tbody);

  const wrap = el('div', { class: 'scroll-x' });
  wrap.append(table);
  return wrap;
}

/**
 * Horizontal bars for the first metric, one per row. Capped at 12 bars — beyond
 * that the table is the better read and the chart is just noise.
 */
export function renderChart(report: Report): HTMLElement | null {
  const rows = report.rows ?? [];
  const metHeaders = report.metricHeaders ?? [];
  const dimHeaders = report.dimensionHeaders ?? [];
  const firstMetric = metHeaders[0];
  if (rows.length === 0 || !firstMetric || dimHeaders.length === 0) return null;

  const data = rows.slice(0, 12).map((row) => ({
    label: row.dimensionValues?.[0]?.value ?? '–',
    value: Number(row.metricValues?.[0]?.value ?? '0'),
  }));
  const max = Math.max(...data.map((d) => d.value), 0);
  if (!Number.isFinite(max) || max <= 0) return null;

  const barH = 18;
  const gap = 6;
  const labelW = 150;
  const chartW = 520;
  const height = data.length * (barH + gap) + 8;

  const svg = svgEl('svg', {
    class: 'chart',
    viewBox: `0 0 ${chartW} ${height}`,
    role: 'img',
    'aria-label': `${firstMetric.name} nach ${dimHeaders[0]?.name ?? 'Dimension'}`,
    preserveAspectRatio: 'xMinYMin meet',
  });

  data.forEach((d, i) => {
    const y = i * (barH + gap);
    const w = Math.max(1, ((chartW - labelW - 70) * d.value) / max);

    const label = svgEl('text', {
      x: String(labelW - 8),
      y: String(y + barH / 2 + 4),
      'text-anchor': 'end',
    });
    // Truncate visually; the full value stays in the table.
    label.textContent = d.label.length > 26 ? `${d.label.slice(0, 25)}…` : d.label;
    svg.append(label);

    svg.append(
      svgEl('rect', {
        class: 'bar',
        x: String(labelW),
        y: String(y),
        width: String(w),
        height: String(barH),
        rx: '2',
      }),
    );

    const value = svgEl('text', {
      x: String(labelW + w + 6),
      y: String(y + barH / 2 + 4),
    });
    value.textContent = d.value.toLocaleString('de-DE');
    svg.append(value);
  });

  const wrap = el('div', { class: 'scroll-x' });
  wrap.append(svg);
  return wrap;
}

/** The server's structured rejection, rendered as-is rather than paraphrased. */
export function renderServerErrors(envelope: ToolEnvelope): HTMLElement {
  const box = el('div', { class: 'note error' });
  const errors = envelope.errors ?? [];
  if (errors.length === 0) {
    box.append(el('strong', {}, 'Der Server hat die Abfrage abgelehnt.'));
    return box;
  }
  for (const e of errors) {
    const line = el('div');
    line.append(el('strong', {}, `${e.parameter ?? e.error ?? 'Fehler'}: `));
    if (e.hint) line.append(e.hint);
    else if (e.allowed !== undefined) line.append(`erlaubt: ${String(e.allowed)}`);
    box.append(line);
  }
  return box;
}

/** Row-count context, including the `limit`/`offset` paging the API leaves to us. */
export function renderRowCountNote(report: Report, limit: number | null): HTMLElement | null {
  const total = report.rowCount;
  const shown = report.rows?.length ?? 0;
  if (typeof total !== 'number' || total <= shown) return null;

  const note = el(
    'p',
    { class: 'muted' },
    `${shown.toLocaleString('de-DE')} von ${total.toLocaleString('de-DE')} Zeilen. `,
  );
  if (limit !== null && limit < LIMITS.maxRowLimit) {
    note.append('Limit erhöhen oder mit offset blättern, um mehr zu sehen.');
  }
  return note;
}

export { el };
