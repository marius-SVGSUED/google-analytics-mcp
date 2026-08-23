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
  CONVERSION_METRICS,
  defaultRange,
  previousRange,
  isValidIsoDate,
  type CatalogEntry,
  type DateRange,
} from './catalog';
import { HANDLED_FIELDS, encodeArgument, findTool, inferFields, type Field } from './schema';
import {
  el,
  renderChart,
  renderReportTable,
  renderRowCountNote,
  renderServerErrors,
  type Report,
  type ToolEnvelope,
} from './render';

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
let conversionActions: string[] | null = null;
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
    conversionActions = null;
    void loadConversionActions();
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

function buildConversionWarning(): HTMLElement | null {
  const selectedConversion = state.metrics.filter((m) => CONVERSION_METRICS.has(m));
  if (selectedConversion.length === 0 || conversionActions === null) return null;

  const onlyPurchase =
    conversionActions.length === 0 ||
    conversionActions.every((name) => /purchase/i.test(name));
  if (!onlyPurchase) return null;

  const detail =
    conversionActions.length === 0
      ? 'Für diese Property ist keine Conversion-Action definiert.'
      : `Einzige Conversion-Action: „${conversionActions[0]}".`;

  return el(
    'p',
    { class: 'note warn' },
    `${selectedConversion.join(' und ')} wird voraussichtlich 0 liefern. ${detail}`,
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

function buildDateRanges(): DateRange[] {
  const current: DateRange = { startDate: state.startDate, endDate: state.endDate, name: 'current' };
  if (!state.compare) return [current];
  const prev = previousRange(current);
  return [current, { ...prev, name: 'previous' }];
}

function buildDimensionFilter(): unknown {
  const host = (state.hostFilter ?? '').trim();
  if (!host) return null;
  return {
    filter: {
      fieldName: 'hostName',
      stringFilter: { matchType: 'EXACT', value: host },
    },
  };
}

function buildArguments(): Record<string, string> {
  const dimensions = state.totalsOnly ? ['dateRange'] : state.dimensions;
  const args: Record<string, string> = {
    property_id: state.propertyId ?? '',
    metrics: JSON.stringify(state.metrics),
    dimensions: JSON.stringify(dimensions),
    date_ranges: JSON.stringify(buildDateRanges()),
  };

  // A number goes onto the wire as digits. It is never JSON-stringified into a
  // string field, which is exactly how `"25"` reached the server in the logs.
  args['limit'] = state.limit === null ? '' : String(state.limit);

  const filter = buildDimensionFilter();
  args['dimension_filter'] = filter ? JSON.stringify(filter) : '';

  for (const field of extraFields) {
    const raw = extraValues.get(field.name);
    args[field.name] = raw === undefined ? '' : encodeArgument(field, raw);
  }

  // The n8n mcpTrigger declares every $fromAI parameter as required, so optional
  // ones must still be present — as empty strings, which `Normalize Args` reads
  // as "not set". Fill in anything the schema knows about that we have not set.
  if (reportTool) {
    for (const field of inferFields(reportTool)) {
      if (!(field.name in args)) args[field.name] = '';
    }
  }
  return args;
}

function showArguments(): void {
  const args = buildArguments();
  resultHost.replaceChildren();
  const box = el('section');
  box.append(el('h2', {}, `tools/call · ${REPORT_TOOL}`));
  const pre = el('pre', { class: 'mono scroll-x' });
  pre.textContent = JSON.stringify(args, null, 2);
  box.append(pre);
  resultHost.append(box);
  reportSize();
}

/* ------------------------------------------------------------------ actions */

async function runReport(): Promise<void> {
  busy = true;
  renderForm();
  resultHost.replaceChildren();
  setStatus(null);

  const args = buildArguments();
  try {
    const result = await callTool(bridge, REPORT_TOOL, args);
    const envelope = unwrapResult(result) as ToolEnvelope | undefined;

    if (!envelope || typeof envelope !== 'object') {
      setStatus(el('p', { class: 'note error' }, 'Unerwartete Antwort vom Server.'));
      return;
    }
    if (envelope.ok === false) {
      resultHost.append(renderServerErrors(envelope));
      return;
    }

    const report = envelope.report as Report | undefined;
    if (!report) {
      setStatus(el('p', { class: 'note error' }, 'Antwort enthält keinen Report.'));
      return;
    }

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
      structuredContent: { tool: REPORT_TOOL, applied_filters: envelope.applied_filters, report },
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

async function loadProperties(): Promise<void> {
  try {
    const result = await callTool(bridge, 'get_account_summaries', {});
    const envelope = unwrapResult(result) as
      | {
          accountSummaries?: {
            displayName?: string;
            propertySummaries?: { property?: string; displayName?: string }[];
          }[];
        }
      | undefined;

    const list: PropertyOption[] = [];
    for (const account of envelope?.accountSummaries ?? []) {
      for (const p of account.propertySummaries ?? []) {
        const id = (p.property ?? '').replace(/^properties\//, '');
        if (!id) continue;
        list.push({
          id,
          displayName: p.displayName ?? id,
          account: account.displayName ?? 'Unbekanntes Konto',
        });
      }
    }
    properties = list;
    if (!state.propertyId && list[0]) {
      state.propertyId = list[0].id;
      persist();
    }
    renderForm();
    void loadConversionActions();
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

/** Establishes whether conversion metrics can return anything but zero. */
async function loadConversionActions(): Promise<void> {
  if (!state.propertyId) return;
  const forProperty = state.propertyId;
  try {
    const result = await callTool(bridge, 'get_custom_dimensions_and_metrics', {
      property_id: forProperty,
    });
    const envelope = unwrapResult(result) as
      | { conversionActions?: { displayName?: string }[] }
      | undefined;
    if (state.propertyId !== forProperty) return; // user moved on
    conversionActions = (envelope?.conversionActions ?? []).map(
      (a) => a.displayName ?? 'unbenannt',
    );
    renderForm();
  } catch {
    conversionActions = null;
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
