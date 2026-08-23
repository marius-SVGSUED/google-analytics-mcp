/**
 * GA4 Visual Query Builder — an MCP Apps View for the GA4 MCP server.
 *
 * Boot order:
 *   1. open the JSON-RPC bridge to the host and run `ui/initialize`
 *   2. apply the host's design tokens, then announce readiness
 *   3. read `tools/list` and derive the form from the returned JSON Schema
 *   4. fetch the property list through `tools/call get_account_summaries`
 *
 * Google credentials never enter this file. The View builds arguments and hands
 * them to the host; authentication stays inside the MCP server, where the OAuth
 * credential lives.
 */

import './styles.css';

import {
  HostBridge,
  HostError,
  callTool,
  listTools,
  unwrapResult,
  type HostContext,
  type ToolDefinition,
} from './bridge';
import { applyHostContext } from './theme';
import { loadState, saveState, type PersistedState } from './state';
import {
  DIMENSIONS,
  LIMITS,
  METRICS,
  defaultRange,
  previousRange,
  isValidIsoDate,
  type CatalogEntry,
  type DateRange,
} from './catalog';
import {
  HANDLED_FIELDS,
  findTool,
  inferFields,
  toWireValue,
  wireTypeFor,
  type Field,
} from './schema';
import { el, renderChart, renderReportTable, renderRowCountNote, type Report } from './render';

const CLIENT_INFO = { name: 'ga4-query-builder', version: '1.0.0' };
const REPORT_TOOL = 'run_report';

interface PropertyOption {
  id: string;
  displayName: string;
  account: string;
}

interface AppState extends PersistedState {
  metrics: string[];
  dimensions: string[];
  startDate: string;
  endDate: string;
  compare: boolean;
  limit: number | null;
  totalsOnly: boolean;
}

const bridge = new HostBridge();

/* ------------------------------------------------------------------- state */

const persisted = loadState();
const initialRange = defaultRange();

const state: AppState = {
  propertyId: persisted.propertyId ?? '',
  metrics: persisted.metrics?.length ? persisted.metrics : ['sessions', 'totalUsers'],
  dimensions: persisted.dimensions?.length ? persisted.dimensions : ['sessionDefaultChannelGroup'],
  startDate: persisted.startDate ?? initialRange.startDate,
  endDate: persisted.endDate ?? initialRange.endDate,
  compare: persisted.compare ?? false,
  limit: persisted.limit ?? 15,
  totalsOnly: persisted.totalsOnly ?? false,
  hostFilter: persisted.hostFilter ?? '',
};

let properties: PropertyOption[] = [];
let tools: ToolDefinition[] = [];
let reportTool: ToolDefinition | undefined;
let extraFields: Field[] = [];
const extraValues = new Map<string, string>();
let busy = false;

function persist(): void {
  saveState({
    propertyId: state.propertyId,
    metrics: state.metrics,
    dimensions: state.dimensions,
    startDate: state.startDate,
    endDate: state.endDate,
    compare: state.compare,
    limit: state.limit,
    totalsOnly: state.totalsOnly,
    hostFilter: state.hostFilter,
  });
}

/* ------------------------------------------------------------------ layout */

const app = document.getElementById('app');
if (!app) throw new Error('#app missing from index.html');

const formHost = el('div');
const resultHost = el('div');
const statusHost = el('div');

function mountShell(): void {
  app!.replaceChildren();
  const header = el('header');
  header.append(el('h1', {}, 'Google Analytics 4 — Query Builder'));
  header.append(el('p', {}, 'Verbunden mit dem GA4-MCP-Server über den Host'));
  app!.append(header, statusHost, formHost, resultHost);
}

function setStatus(node: HTMLElement | null): void {
  statusHost.replaceChildren();
  if (node) statusHost.append(node);
}

/* ------------------------------------------------------------------ widgets */

function chipRow(
  entries: CatalogEntry[],
  selected: string[],
  max: number,
  onToggle: (name: string) => void,
): HTMLElement {
  const wrap = el('div', { class: 'chips' });
  for (const entry of entries) {
    const active = selected.includes(entry.name);
    const atCap = !active && selected.length >= max;
    const chip = el('button', {
      type: 'button',
      class: 'chip',
      'aria-pressed': String(active),
      title: `${entry.name} — in ${entry.uses} von 127 analysierten Reports verwendet`,
    });
    chip.append(entry.label);
    chip.append(el('span', { class: 'uses' }, String(entry.uses)));
    if (atCap) chip.setAttribute('disabled', 'disabled');
    chip.addEventListener('click', () => onToggle(entry.name));
    wrap.append(chip);
  }
  return wrap;
}

function labelledField(label: string, control: HTMLElement, grow = false): HTMLElement {
  const field = el('div', { class: grow ? 'field grow' : 'field' });
  const id = `f-${Math.random().toString(36).slice(2, 9)}`;
  control.setAttribute('id', id);
  const lab = el('label', { for: id }, label);
  field.append(lab, control);
  return field;
}

/* -------------------------------------------------------------------- form */

function renderForm(): void {
  formHost.replaceChildren();

  /* Property picker — grouped by account, display names not raw IDs. Ten of the
     account's fourteen properties never appeared in any report; making them
     visible is the point. */
  const propSelect = el('select');
  if (properties.length === 0) {
    propSelect.append(el('option', { value: '' }, 'Properties werden geladen …'));
    propSelect.setAttribute('disabled', 'disabled');
  } else {
    const byAccount = new Map<string, PropertyOption[]>();
    for (const p of properties) {
      const list = byAccount.get(p.account) ?? [];
      list.push(p);
      byAccount.set(p.account, list);
    }
    for (const [account, list] of byAccount) {
      const group = el('optgroup');
      group.setAttribute('label', account);
      for (const p of list) {
        const opt = el('option', { value: p.id }, `${p.displayName} · ${p.id}`);
        if (p.id === state.propertyId) opt.setAttribute('selected', 'selected');
        group.append(opt);
      }
      propSelect.append(group);
    }
  }
  propSelect.addEventListener('change', () => {
    state.propertyId = propSelect.value;
    persist();
    renderForm();
  });

  const propSection = el('section');
  propSection.append(el('h2', {}, 'Property'));
  const propRow = el('div', { class: 'row' });
  propRow.append(labelledField('GA4-Property', propSelect, true));
  propSection.append(propRow);
  formHost.append(propSection);

  /* Metrics. */
  const metricSection = el('section');
  metricSection.append(el('h2', {}, `Metriken (max. ${LIMITS.maxMetrics})`));
  metricSection.append(
    chipRow(METRICS, state.metrics, LIMITS.maxMetrics, (name) => {
      const i = state.metrics.indexOf(name);
      if (i >= 0) state.metrics.splice(i, 1);
      else if (state.metrics.length < LIMITS.maxMetrics) state.metrics.push(name);
      persist();
      renderForm();
    }),
  );
  const conversionWarning = buildConversionWarning();
  if (conversionWarning) metricSection.append(conversionWarning);
  formHost.append(metricSection);

  /* Dimensions, plus the totals-only escape hatch. */
  const dimSection = el('section');
  dimSection.append(el('h2', {}, `Dimensionen (max. ${LIMITS.maxDimensions})`));

  const totalsToggle = el('label', { class: 'checkbox' });
  const totalsBox = el('input', { type: 'checkbox' });
  if (state.totalsOnly) totalsBox.setAttribute('checked', 'checked');
  totalsBox.addEventListener('change', () => {
    state.totalsOnly = totalsBox.checked;
    persist();
    renderForm();
  });
  totalsToggle.append(totalsBox, 'Nur Gesamtwerte (ohne Aufschlüsselung)');
  dimSection.append(totalsToggle);

  if (state.totalsOnly) {
    dimSection.append(
      el(
        'p',
        { class: 'note' },
        'Die Abfrage nutzt die Konstant-Dimension "dateRange". Die GA4 Data API ' +
          'erlaubt zwar Reports ganz ohne Dimension, der n8n-Server lehnt eine leere ' +
          'Liste aber ab — diese Variante kommt am selben Ergebnis an, ohne dafür ' +
          'Fehlversuche zu verbrauchen.',
      ),
    );
  } else {
    dimSection.append(
      chipRow(DIMENSIONS, state.dimensions, LIMITS.maxDimensions, (name) => {
        const i = state.dimensions.indexOf(name);
        if (i >= 0) state.dimensions.splice(i, 1);
        else if (state.dimensions.length < LIMITS.maxDimensions) state.dimensions.push(name);
        persist();
        renderForm();
      }),
    );
  }
  formHost.append(dimSection);

  /* Timeframe with a one-click period comparison. */
  const dateSection = el('section');
  dateSection.append(el('h2', {}, 'Zeitraum'));
  const dateRow = el('div', { class: 'row' });

  const startInput = el('input', { type: 'date', value: state.startDate });
  startInput.addEventListener('change', () => {
    state.startDate = startInput.value;
    persist();
    renderForm();
  });
  const endInput = el('input', { type: 'date', value: state.endDate });
  endInput.addEventListener('change', () => {
    state.endDate = endInput.value;
    persist();
    renderForm();
  });
  dateRow.append(labelledField('Von', startInput), labelledField('Bis', endInput));

  const compareToggle = el('label', { class: 'checkbox' });
  const compareBox = el('input', { type: 'checkbox' });
  if (state.compare) compareBox.setAttribute('checked', 'checked');
  compareBox.addEventListener('change', () => {
    state.compare = compareBox.checked;
    persist();
    renderForm();
  });
  compareToggle.append(compareBox, 'Mit Vorperiode vergleichen');
  dateRow.append(compareToggle);
  dateSection.append(dateRow);

  if (state.compare) {
    const prev = previousRange({ startDate: state.startDate, endDate: state.endDate });
    dateSection.append(
      el('p', { class: 'muted' }, `Vorperiode: ${prev.startDate} bis ${prev.endDate}`),
    );
  }
  formHost.append(dateSection);

  /* Options: row limit as a real number input, and the host filter. */
  const optSection = el('section');
  optSection.append(el('h2', {}, 'Optionen'));
  const optRow = el('div', { class: 'row' });

  const limitInput = el('input', {
    type: 'number',
    min: '1',
    max: String(LIMITS.maxRowLimit),
    step: '1',
    value: state.limit === null ? '' : String(state.limit),
  });
  limitInput.addEventListener('change', () => {
    const raw = limitInput.value.trim();
    state.limit = raw === '' ? null : Math.min(Math.max(1, Math.trunc(Number(raw))), LIMITS.maxRowLimit);
    persist();
    renderForm();
  });
  optRow.append(labelledField('Zeilen-Limit', limitInput));

  const hostInput = el('input', {
    type: 'text',
    placeholder: 'z. B. www.ihre-arbeitsmedizin.de',
    value: state.hostFilter ?? '',
  });
  hostInput.addEventListener('change', () => {
    state.hostFilter = hostInput.value.trim();
    persist();
  });
  optRow.append(labelledField('Nur Hostname (optional)', hostInput, true));
  optSection.append(optRow);

  /* Any server parameter the purpose-built form does not cover shows up here, so
     adding one to the tool never means silently losing it. */
  if (extraFields.length > 0) {
    optSection.append(el('h2', { style: 'margin-top:12px' }, 'Weitere Server-Parameter'));
    const extraRow = el('div', { class: 'row' });
    for (const field of extraFields) {
      const input =
        field.kind === 'json'
          ? el('textarea', { placeholder: '{ }' })
          : el('input', { type: field.kind === 'number' ? 'number' : 'text' });
      const existing = extraValues.get(field.name);
      if (existing !== undefined) input.value = existing;
      if (field.description) input.setAttribute('title', field.description);
      input.addEventListener('change', () => {
        extraValues.set(field.name, input.value);
      });
      extraRow.append(labelledField(field.name + (field.required ? ' *' : ''), input, true));
    }
    optSection.append(extraRow);
  }
  formHost.append(optSection);

  /* Run. */
  const actions = el('div', { class: 'row' });
  const runBtn = el('button', { type: 'button', class: 'primary' }, 'Report ausführen');
  const problems = validate();
  if (busy || problems.length > 0) runBtn.setAttribute('disabled', 'disabled');
  runBtn.addEventListener('click', () => void runReport());
  actions.append(runBtn);

  const previewBtn = el('button', { type: 'button', class: 'ghost' }, 'Argumente anzeigen');
  previewBtn.addEventListener('click', () => showArguments());
  actions.append(previewBtn);

  if (busy) actions.append(el('span', { class: 'spinner' }));
  formHost.append(actions);

  if (problems.length > 0) {
    formHost.append(el('p', { class: 'note warn' }, problems.join(' · ')));
  }

  reportSize();
}

/**
 * Warns about metrics the execution analysis found unreliable — every
 * analysed property had only a "purchase" conversion action configured, so
 * `conversions`/`keyEvents` came back 0 for anything else. This is `catalog.ts`'s
 * static `caveat` field, not a live per-property check: `get_custom_dimensions_and_metrics`,
 * the only tool that could tell us a property's actual configured conversion
 * actions, does not return them (`analytics_mcp/tools/reporting/metadata.py`
 * returns only `custom_dimensions`/`custom_metrics`) — there is no live data
 * source for a more specific warning than this.
 */
function buildConversionWarning(): HTMLElement | null {
  const flagged = state.metrics
    .map((name) => METRICS.find((entry) => entry.name === name))
    .filter((entry): entry is CatalogEntry => Boolean(entry?.caveat));
  if (flagged.length === 0) return null;

  return el(
    'p',
    { class: 'note warn' },
    flagged.map((entry) => `${entry.label}: ${entry.caveat}`).join(' · '),
  );
}

function validate(): string[] {
  const problems: string[] = [];
  if (!state.propertyId) problems.push('Property wählen');
  if (state.metrics.length === 0) problems.push('Mindestens eine Metrik wählen');
  if (!state.totalsOnly && state.dimensions.length === 0) {
    problems.push('Mindestens eine Dimension wählen oder „Nur Gesamtwerte" aktivieren');
  }
  if (!isValidIsoDate(state.startDate) || !isValidIsoDate(state.endDate)) {
    problems.push('Zeitraum unvollständig');
  } else if (state.startDate > state.endDate) {
    problems.push('Startdatum liegt nach dem Enddatum');
  }
  return problems;
}

/* --------------------------------------------------------------- arguments */

/**
 * `date_ranges` and `dimension_filter` are structured values, not scalars, so
 * `toWireValue()`'s array/object handling only gets them onto the wire as a
 * real JSON array/object — it says nothing about the field *names* inside
 * them. Those matter too: the server hands `date_ranges` elements straight to
 * `data_v1beta.DateRange(dr)` and `dimension_filter` to
 * `data_v1beta.FilterExpression(...)` (`analytics_mcp/tools/reporting/core.py`),
 * proto-plus constructors that only recognize the protobuf's own field names —
 * `start_date`, `field_name`, `string_filter`, `match_type` — and reject
 * anything else outright. Verified live: `DateRange({"startDate": ...})`
 * raises `ValueError: Unknown field for DateRange: startDate`, not a silent
 * no-op. Internally this app keeps the camelCase `DateRange` from `catalog.ts`
 * (it is only ever a local JS value, e.g. for the period-comparison maths);
 * the two functions below are the one place that shape crosses onto the wire,
 * so they are the one place that translates it.
 */
interface WireDateRange {
  start_date: string;
  end_date: string;
  name?: string;
}

function toWireDateRange(range: DateRange): WireDateRange {
  const wire: WireDateRange = { start_date: range.startDate, end_date: range.endDate };
  if (range.name) wire.name = range.name;
  return wire;
}

function buildDateRanges(): WireDateRange[] {
  const current: DateRange = { startDate: state.startDate, endDate: state.endDate, name: 'current' };
  if (!state.compare) return [toWireDateRange(current)];
  const prev = previousRange(current);
  return [toWireDateRange(current), toWireDateRange({ ...prev, name: 'previous' })];
}

function buildDimensionFilter(): unknown {
  const host = (state.hostFilter ?? '').trim();
  if (!host) return null;
  return {
    filter: {
      field_name: 'hostName',
      string_filter: { match_type: 'EXACT', value: host },
    },
  };
}

/**
 * Every value here is placed on the wire in the shape the *live* schema for
 * `run_report` actually demands — see `schema.ts` for why that is not the same
 * as "always a string". Only `property_id` is genuinely string-shaped; the
 * rest travel as real arrays, objects, and numbers.
 *
 * Optional fields the user has not touched are omitted, not sent empty: an
 * unset `dimension_filter` is simply absent from the object, matching the
 * server's own `= None` default. Sending `""` against a schema that demands
 * `type: "object"` fails the exact same validation this rewrite exists to fix.
 */
function buildArguments(): Record<string, unknown> {
  const dimensions = state.totalsOnly ? ['dateRange'] : state.dimensions;
  const wire = (name: string) => wireTypeFor(reportTool, name);

  const args: Record<string, unknown> = {
    property_id: state.propertyId ?? '',
    metrics: toWireValue(wire('metrics'), state.metrics),
    dimensions: toWireValue(wire('dimensions'), dimensions),
    date_ranges: toWireValue(wire('date_ranges'), buildDateRanges()),
  };

  const limitWire = toWireValue(wire('limit'), state.limit);
  if (limitWire !== undefined) args['limit'] = limitWire;

  const filter = buildDimensionFilter();
  const filterWire = filter ? toWireValue(wire('dimension_filter'), filter) : undefined;
  if (filterWire !== undefined) args['dimension_filter'] = filterWire;

  for (const field of extraFields) {
    const raw = extraValues.get(field.name);
    if (raw === undefined || raw === '') continue; // omit, don't send a placeholder
    const value = toWireValue(field.wireType, raw);
    if (value !== undefined) args[field.name] = value;
  }

  return args;
}

function showArguments(): void {
  resultHost.replaceChildren();
  const box = el('section');
  box.append(el('h2', {}, `tools/call · ${REPORT_TOOL}`));
  try {
    const args = buildArguments();
    const pre = el('pre', { class: 'mono scroll-x' });
    pre.textContent = JSON.stringify(args, null, 2);
    box.append(pre);
  } catch (err) {
    box.append(
      el(
        'p',
        { class: 'note error' },
        err instanceof Error ? err.message : String(err),
      ),
    );
  }
  resultHost.append(box);
  reportSize();
}

/**
 * The server's own error shape (`coordinator.py`'s `call_mcp_tool`, which
 * catches every exception from the tool itself — e.g. missing Google
 * credentials — and returns it this way): a lone `{"error": "<message>"}`.
 * Verified live, and just as importantly: NOT the `{ok, errors: [...],
 * applied_filters}` envelope the n8n port invents in its own `Shape` step
 * (`docs/n8n/README.md` §3.2) — this server has no such wrapper, on success
 * or failure. A successful `run_report` call resolves with the report proto
 * itself at the top level (see `Report` in `render.ts`), nothing wrapping it.
 */
function isServerError(value: unknown): value is { error: string } {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as Record<string, unknown>).error === 'string'
  );
}

/* ------------------------------------------------------------------ actions */

async function runReport(): Promise<void> {
  busy = true;
  renderForm();
  resultHost.replaceChildren();
  setStatus(null);

  try {
    const args = buildArguments();
    const result = await callTool(bridge, REPORT_TOOL, args);

    if (result.isError) {
      // The MCP SDK rejects malformed arguments against the tool's own
      // inputSchema before the server's handler ever runs — a plain-text
      // message (e.g. "Input validation error: ... is not of type 'array'"),
      // not the server's usual JSON error envelope. Show it verbatim: it names
      // exactly which argument was wrong, and burying it behind the generic
      // "unexpected response" message would hide the one useful line.
      const text = result.content?.find((c) => c.type === 'text')?.text;
      setStatus(el('p', { class: 'note error' }, text || 'Server hat den Aufruf abgelehnt.'));
      return;
    }

    const parsed = unwrapResult(result);

    if (isServerError(parsed)) {
      setStatus(el('p', { class: 'note error' }, parsed.error));
      return;
    }
    if (!parsed || typeof parsed !== 'object') {
      setStatus(el('p', { class: 'note error' }, 'Unerwartete Antwort vom Server.'));
      return;
    }

    const report = parsed as Report;
    const section = el('section');
    section.append(el('h2', {}, 'Ergebnis'));
    const chart = renderChart(report);
    if (chart) section.append(chart);
    section.append(renderReportTable(report));
    const note = renderRowCountNote(report, state.limit);
    if (note) section.append(note);
    resultHost.append(section);

    // Hand the numbers to the model as well, so the conversation can reason about
    // what the user is looking at.
    bridge.notify('ui/update-model-context', {
      structuredContent: { tool: REPORT_TOOL, report },
    });
  } catch (err) {
    const message =
      err instanceof HostError
        ? `Host meldet Fehler ${err.code}: ${err.message}`
        : err instanceof Error
          ? err.message
          : String(err);
    setStatus(el('p', { class: 'note error' }, message));
  } finally {
    busy = false;
    renderForm();
  }
}

interface AccountSummary {
  display_name?: string;
  property_summaries?: { property?: string; display_name?: string }[];
}

/**
 * `get_account_summaries` hands back `[proto_to_dict(page) for page in ...]`
 * (`analytics_mcp/tools/admin/info.py`) — a bare array of `AccountSummary`
 * dicts at the top level, snake_case throughout. No `{accountSummaries: [...]}`
 * wrapper exists on this server.
 */
async function loadProperties(): Promise<void> {
  try {
    const result = await callTool(bridge, 'get_account_summaries', {});
    const parsed = unwrapResult(result);

    if (isServerError(parsed)) {
      properties = [];
      setStatus(el('p', { class: 'note warn' }, parsed.error));
      renderForm();
      return;
    }

    const accounts = Array.isArray(parsed) ? (parsed as AccountSummary[]) : [];
    const list: PropertyOption[] = [];
    for (const account of accounts) {
      for (const p of account.property_summaries ?? []) {
        const id = (p.property ?? '').replace(/^properties\//, '');
        if (!id) continue;
        list.push({
          id,
          displayName: p.display_name ?? id,
          account: account.display_name ?? 'Unbekanntes Konto',
        });
      }
    }
    properties = list;
    if (!state.propertyId && list[0]) {
      state.propertyId = list[0].id;
      persist();
    }
    renderForm();
  } catch {
    properties = [];
    setStatus(
      el(
        'p',
        { class: 'note warn' },
        'Property-Liste konnte nicht geladen werden. Die Abfrage lässt sich trotzdem ' +
          'ausführen, sobald eine Property-ID bekannt ist.',
      ),
    );
    renderForm();
  }
}

/* -------------------------------------------------------------------- size */

let resizeScheduled = false;
function reportSize(): void {
  if (resizeScheduled) return;
  resizeScheduled = true;
  requestAnimationFrame(() => {
    resizeScheduled = false;
    const rect = document.documentElement.getBoundingClientRect();
    bridge.reportSize(rect.width, document.documentElement.scrollHeight || rect.height);
  });
}

/* -------------------------------------------------------------------- boot */

async function boot(): Promise<void> {
  mountShell();
  renderForm();

  bridge.start();

  bridge.on('ui/notifications/host-context-changed', (params) => {
    applyHostContext(params as HostContext);
  });
  bridge.on('ui/notifications/tool-result', () => {
    // The host echoes results of tool calls it made itself; ours are handled
    // inline by runReport(), so there is nothing to do here yet.
  });
  bridge.onRequest('ui/resource-teardown', () => {
    persist();
    return {};
  });

  window.addEventListener('resize', reportSize);

  try {
    const init = await bridge.initialize(CLIENT_INFO);
    applyHostContext(init.hostContext);
  } catch {
    // No host answered — the page is being viewed standalone. Say so plainly
    // instead of hanging on a spinner forever.
    setStatus(
      el(
        'p',
        { class: 'note warn' },
        'Kein MCP-Host erreichbar. Die Oberfläche läuft im Vorschaumodus: ' +
          'Auswahl und Validierung funktionieren, „Argumente anzeigen" liefert den ' +
          'fertigen tools/call — ausgeführt wird nichts.',
      ),
    );
    renderForm();
    return;
  }

  try {
    tools = await listTools(bridge);
    reportTool = findTool(tools, REPORT_TOOL);
    if (reportTool) {
      extraFields = inferFields(reportTool).filter((f) => !HANDLED_FIELDS.has(f.name));
    }
  } catch {
    // Without tools/list the purpose-built form still works; only the generic
    // extra-parameter section is unavailable.
    extraFields = [];
  }

  await loadProperties();
  reportSize();
}

void boot();
