/**
 * A minimal MCP Apps host, used to exercise the built bundle in a real browser.
 *
 * It does what a host does and nothing more: serves the built index.html into a
 * sandboxed iframe, answers `ui/initialize` with a dark palette, serves
 * `tools/list`, and replies to `tools/call` with recorded GA4 shapes taken from
 * the executions analysed in docs/n8n/execution-analysis.md.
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
      metrics: { type: 'string', description: 'JSON array of metric names' },
      dimensions: { type: 'string', description: 'JSON array of dimension names' },
      date_ranges: { type: 'string', description: 'JSON array of date ranges' },
      dimension_filter: { type: 'string', description: 'JSON FilterExpression' },
      metric_filter: { type: 'string', description: 'JSON FilterExpression' },
      order_bys: { type: 'string', description: 'JSON array of OrderBy' },
      limit: { type: 'string' },
      offset: { type: 'string' },
      currency_code: { type: 'string' },
      return_property_quota: { type: 'string' }
    },
    required: ['property_id', 'date_ranges', 'dimensions', 'metrics']
  }
}, { name: 'get_account_summaries', inputSchema: { type: 'object', properties: {} } },
   { name: 'get_custom_dimensions_and_metrics',
     inputSchema: { type: 'object', properties: { property_id: { type: 'string' } }, required: ['property_id'] } }];

const ACCOUNTS = {
  ok: true, tool: 'get_account_summaries', accounts: 3, properties: 14,
  accountSummaries: [
    { displayName: 'SVG.de', propertySummaries: [
      { property: 'properties/321804543', displayName: 'SVG Süd – GA4' }]},
    { displayName: 'SVG Süd', propertySummaries: [
      { property: 'properties/318993406', displayName: 'SVG GARAGE – GA4' },
      { property: 'properties/343326114', displayName: 'Seminarportal SimplyOrg' }]},
    { displayName: 'Online-Marketing Kampagnen', propertySummaries: [
      { property: 'properties/472591314', displayName: 'ihre-arbeitsmedizin.de' },
      { property: 'properties/457887995', displayName: 'Fördermittel Plus' },
      { property: 'properties/409029748', displayName: 'Maut-Kampagne' }]}
  ]
};

const CUSTOM = {
  ok: true, tool: 'get_custom_dimensions_and_metrics',
  customDimensions: [{ apiName: 'customUser:internal' }, { apiName: 'customUser:traffic_type' }],
  customMetrics: [],
  conversionActions: [{ conversionAction: 'conversionActions/6994594212',
                        displayName: 'SVG Süd – GA4 (web) purchase (All Websites)' }],
  counts: { customDimensions: 2, customMetrics: 0, conversionActions: 1 }
};

const REPORT = {
  ok: true, tool: 'run_report',
  applied_filters: { property_id: '321804543' },
  report: {
    dimensionHeaders: [{ name: 'sessionDefaultChannelGroup' }],
    metricHeaders: [{ name: 'sessions', type: 'TYPE_INTEGER' },
                    { name: 'totalUsers', type: 'TYPE_INTEGER' },
                    { name: 'engagementRate', type: 'TYPE_FLOAT' }],
    rows: [
      { dimensionValues: [{ value: 'Organic Search' }], metricValues: [{ value: '1965' }, { value: '1515' }, { value: '0.62' }] },
      { dimensionValues: [{ value: 'Direct' }],         metricValues: [{ value: '649'  }, { value: '475'  }, { value: '0.58' }] },
      { dimensionValues: [{ value: 'Referral' }],       metricValues: [{ value: '601'  }, { value: '388'  }, { value: '0.55' }] },
      { dimensionValues: [{ value: 'Email' }],          metricValues: [{ value: '78'   }, { value: '53'   }, { value: '0.49' }] }
    ],
    rowCount: 9,
    metadata: { currencyCode: 'EUR', timeZone: 'Europe/Berlin' }
  }
};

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
      const payload = name === 'get_account_summaries' ? ACCOUNTS
                    : name === 'get_custom_dimensions_and_metrics' ? CUSTOM
                    : name === 'run_report' ? REPORT
                    : null;
      if (!payload) { replyError(msg.id, -32602, 'Unknown tool: ' + name); break; }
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
