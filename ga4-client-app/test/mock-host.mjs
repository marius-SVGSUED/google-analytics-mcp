/**
 * A minimal MCP Apps host, used to exercise the built bundle in a real browser.
 *
 * It does what a host does and nothing more: serves the built index.html into a
 * sandboxed iframe, answers `ui/initialize` with a dark palette, serves
 * `tools/list`, and replies to `tools/call` with the shapes the real Python
 * server (`analytics_mcp/coordinator.py`) actually produces — verified live,
 * over real stdio, against a real subprocess of that server, not guessed from
 * the n8n port. Two things about that server matter here and are easy to get
 * wrong, because the n8n port (which this UI's earlier version was modeled on)
 * differs on both:
 *
 *   1. Every `run_report` parameter that isn't a plain scalar — `metrics`,
 *      `dimensions`, `date_ranges`, `dimension_filter`, `limit` — is a native
 *      JSON array/object/integer in this server's schema, never a JSON-encoded
 *      string. n8n's `mcpTrigger` forces the latter; this server's MCP SDK
 *      validation rejects it (`isError: true`, a plain-text message).
 *   2. Every tool response is the ADK tool's own return value, JSON-dumped
 *      as-is — there is no `{ok, tool, applied_filters, ...}` wrapper, and
 *      results that came from a proto (`run_report`, `get_account_summaries`)
 *      keep the proto's own snake_case field names
 *      (`analytics_mcp/tools/utils.py`'s `proto_to_dict(..., preserving_proto_field_name=True)`),
 *      not the camelCase the GA4 REST/JSON API would use.
 *
 * Every call the View makes is recorded on `window.__calls` so the test can
 * assert on the exact arguments that went over the wire.
 */

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

export function buildHostPage() {
  const viewHtml = readFileSync(resolve(here, '../dist/index.html'), 'utf8');

  return `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>Mock MCP Host</title></head>
<body style="margin:0;background:#0b0d10">
<iframe id="view" sandbox="allow-scripts" style="width:900px;height:1400px;border:0"
        srcdoc="${viewHtml.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"></iframe>
<script>
window.__calls = [];
const view = document.getElementById('view');

const TOOLS = [{
  name: 'run_report',
  description: 'Runs a Google Analytics report using the Data API.',
  inputSchema: {
    type: 'object',
    properties: {
      property_id: { type: 'string', description: 'GA4 property id' },
      metrics: { type: 'array', items: { type: 'string' }, description: 'Metric names' },
      dimensions: { type: 'array', items: { type: 'string' }, description: 'Dimension names' },
      date_ranges: { type: 'array', items: { type: 'object' }, description: 'Date ranges' },
      dimension_filter: { type: 'object', description: 'FilterExpression' },
      metric_filter: { type: 'object', description: 'FilterExpression' },
      order_bys: { type: 'array', items: { type: 'object' }, description: 'OrderBy list' },
      limit: { type: 'integer' },
      offset: { type: 'integer' },
      currency_code: { type: 'string' },
      return_property_quota: { type: 'boolean' }
    },
    required: ['property_id', 'date_ranges', 'dimensions', 'metrics']
  }
}, { name: 'get_account_summaries', inputSchema: { type: 'object', properties: {} } },
   { name: 'get_custom_dimensions_and_metrics',
     inputSchema: { type: 'object', properties: { property_id: { type: 'string' } }, required: ['property_id'] } }];

// get_account_summaries returns a bare array of proto_to_dict(page) dicts,
// snake_case, no wrapper (analytics_mcp/tools/admin/info.py).
const ACCOUNTS = [
  { account: 'accounts/1', display_name: 'SVG.de', property_summaries: [
    { property: 'properties/321804543', display_name: 'SVG Süd – GA4' }] },
  { account: 'accounts/2', display_name: 'SVG Süd', property_summaries: [
    { property: 'properties/318993406', display_name: 'SVG GARAGE – GA4' },
    { property: 'properties/343326114', display_name: 'Seminarportal SimplyOrg' }] },
  { account: 'accounts/3', display_name: 'Online-Marketing Kampagnen', property_summaries: [
    { property: 'properties/472591314', display_name: 'ihre-arbeitsmedizin.de' },
    { property: 'properties/457887995', display_name: 'Fördermittel Plus' },
    { property: 'properties/409029748', display_name: 'Maut-Kampagne' }] }
];

// get_custom_dimensions_and_metrics returns exactly these two keys
// (analytics_mcp/tools/reporting/metadata.py) — no conversion-action data,
// which is why the View's conversion warning is static (catalog.ts), not live.
const CUSTOM = {
  custom_dimensions: [{ api_name: 'customUser:internal' }, { api_name: 'customUser:traffic_type' }],
  custom_metrics: []
};

// run_report returns proto_to_dict(response) directly — the report IS the
// top-level object, snake_case, no {ok, report, applied_filters} wrapper.
const REPORT = {
  dimension_headers: [{ name: 'sessionDefaultChannelGroup' }],
  metric_headers: [{ name: 'sessions', type_: 'TYPE_INTEGER' },
                    { name: 'totalUsers', type_: 'TYPE_INTEGER' },
                    { name: 'engagementRate', type_: 'TYPE_FLOAT' }],
  rows: [
    { dimension_values: [{ value: 'Organic Search' }], metric_values: [{ value: '1965' }, { value: '1515' }, { value: '0.62' }] },
    { dimension_values: [{ value: 'Direct' }],          metric_values: [{ value: '649'  }, { value: '475'  }, { value: '0.58' }] },
    { dimension_values: [{ value: 'Referral' }],        metric_values: [{ value: '601'  }, { value: '388'  }, { value: '0.55' }] },
    { dimension_values: [{ value: 'Email' }],           metric_values: [{ value: '78'   }, { value: '53'   }, { value: '0.49' }] }
  ],
  row_count: 9,
  metadata: { currency_code: 'EUR', time_zone: 'Europe/Berlin' }
};

// A rough stand-in for the MCP SDK's own inputSchema validation, which runs
// before the real server's tool handler ever sees an argument. Kept here so a
// regression to string-encoded arguments fails the same way it would for
// real — isError:true, plain text — instead of just quietly matching a
// fixture that no longer represents the wire format.
function schemaTypeMismatch(schema, value) {
  if (!schema) return null;
  switch (schema.type) {
    case 'array': return Array.isArray(value) ? null : typeof value;
    case 'object': return (typeof value === 'object' && value !== null && !Array.isArray(value)) ? null : typeof value;
    case 'integer':
    case 'number': return typeof value === 'number' ? null : typeof value;
    case 'boolean': return typeof value === 'boolean' ? null : typeof value;
    case 'string': return typeof value === 'string' ? null : typeof value;
    default: return null;
  }
}

function reply(id, result) {
  view.contentWindow.postMessage({ jsonrpc: '2.0', id, result }, '*');
}
function replyError(id, code, message) {
  view.contentWindow.postMessage({ jsonrpc: '2.0', id, error: { code, message } }, '*');
}

window.addEventListener('message', (event) => {
  const msg = event.data;
  if (!msg || msg.jsonrpc !== '2.0' || !msg.method) return;
  window.__calls.push({ method: msg.method, params: msg.params });

  if (msg.id === undefined) return; // notification

  switch (msg.method) {
    case 'ui/initialize':
      reply(msg.id, {
        protocolVersion: '2026-01-26',
        hostInfo: { name: 'mock-host', version: '0.0.1' },
        hostCapabilities: {},
        hostContext: {
          theme: 'dark',
          styles: { variables: {
            '--color-background-primary': '#101317',
            '--color-text-primary': '#eef2f7',
            '--color-ring-primary': '#ff6b35'
          } }
        }
      });
      break;
    case 'tools/list':
      reply(msg.id, { tools: TOOLS });
      break;
    case 'tools/call': {
      const name = msg.params && msg.params.name;
      const args = (msg.params && msg.params.arguments) || {};
      const tool = TOOLS.find((t) => t.name === name);
      if (!tool) { replyError(msg.id, -32602, 'Unknown tool: ' + name); break; }

      const props = tool.inputSchema.properties || {};
      let mismatch = null;
      for (const [argName, argValue] of Object.entries(args)) {
        const badType = schemaTypeMismatch(props[argName], argValue);
        if (badType) { mismatch = { argName, badType, want: props[argName].type }; break; }
      }
      if (mismatch) {
        reply(msg.id, {
          isError: true,
          content: [{ type: 'text', text:
            "Input validation error: '" + JSON.stringify(args[mismatch.argName]) +
            "' is not of type '" + mismatch.want + "'" }]
        });
        break;
      }

      const payload = name === 'get_account_summaries' ? ACCOUNTS
                    : name === 'get_custom_dimensions_and_metrics' ? CUSTOM
                    : name === 'run_report' ? REPORT
                    : null;
      reply(msg.id, { content: [{ type: 'text', text: JSON.stringify(payload) }] });
      break;
    }
    default:
      replyError(msg.id, -32601, 'Method not found: ' + msg.method);
  }
});
</script>
</body></html>`;
}
