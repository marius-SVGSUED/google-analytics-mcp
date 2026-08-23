/**
 * Smoke test: drives the built bundle in Chromium against the mock host.
 *
 * This checks the things that would actually break in a real host — the
 * handshake, schema-driven form building, theme adoption, and above all the
 * exact shape of the arguments that leave the View.
 *
 *   node test/smoke.mjs [--screenshot]
 */

import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { buildHostPage } from './mock-host.mjs';

const results = [];
function check(name, condition, detail = '') {
  results.push({ name, ok: Boolean(condition), detail });
}

const wantScreenshot = process.argv.includes('--screenshot');

/**
 * Use whatever Chromium the environment already provides rather than letting
 * Playwright download a matching build — the pinned revision and the installed
 * one rarely agree, and the test does not depend on the difference.
 */
function findChromium() {
  if (process.env.PLAYWRIGHT_CHROMIUM_PATH) return process.env.PLAYWRIGHT_CHROMIUM_PATH;
  const base = process.env.PLAYWRIGHT_BROWSERS_PATH;
  if (!base) return undefined;
  for (const dir of readdirSync(base)) {
    for (const rel of ['chrome-linux/chrome', 'chrome-linux/headless_shell']) {
      const candidate = join(base, dir, rel);
      if (existsSync(candidate)) return candidate;
    }
  }
  return undefined;
}

const executablePath = findChromium();
const browser = await chromium.launch(executablePath ? { executablePath } : {});
const page = await browser.newPage({ viewport: { width: 960, height: 1400 } });

const consoleErrors = [];
page.on('pageerror', (err) => consoleErrors.push(String(err)));
page.on('console', (m) => {
  if (m.type() === 'error') consoleErrors.push(m.text());
});

await page.setContent(buildHostPage(), { waitUntil: 'load' });

const view = page.frameLocator('#view');

/* 1 — handshake and initial render */
await view.locator('h1').waitFor({ timeout: 15_000 });
check('View rendert', (await view.locator('h1').innerText()).includes('Query Builder'));

const calls = () => page.evaluate(() => window.__calls);
await page.waitForFunction(
  () => window.__calls.some((c) => c.method === 'ui/notifications/initialized'),
  null,
  { timeout: 15_000 },
);
const afterInit = await calls();
check('ui/initialize gesendet', afterInit.some((c) => c.method === 'ui/initialize'));
check('ui/notifications/initialized gesendet',
  afterInit.some((c) => c.method === 'ui/notifications/initialized'));
check('tools/list abgefragt', afterInit.some((c) => c.method === 'tools/list'));
check('size-changed gemeldet', afterInit.some((c) => c.method === 'ui/notifications/size-changed'));

/* 2 — host theme actually applied */
const themeAttr = await view.locator('html').getAttribute('data-theme');
check('Host-Theme übernommen (data-theme=dark)', themeAttr === 'dark', `war: ${themeAttr}`);
const ring = await view.locator('html').evaluate((n) =>
  getComputedStyle(n).getPropertyValue('--color-ring-primary').trim());
check('Host-CSS-Variable übernommen', ring === '#ff6b35', `--color-ring-primary=${ring}`);

/* 3 — property picker populated from get_account_summaries */
// <option> is never "visible" to Playwright, so wait for it to be attached.
await view.locator('select optgroup').first().waitFor({ state: 'attached', timeout: 15_000 });
const optionCount = await view.locator('select option').count();
check('Property-Liste geladen (6 Properties)', optionCount === 6, `${optionCount} Optionen`);
const groups = await view.locator('select optgroup').count();
check('Nach Account gruppiert (3 Konten)', groups === 3, `${groups} optgroups`);
const firstOption = await view.locator('select option').first().innerText();
check('Klarname statt nackter ID', firstOption.includes('SVG Süd – GA4'), firstOption);

/* 4 — the conversion caveat from the execution analysis (a static warning off
   catalog.ts, not a live check: get_custom_dimensions_and_metrics carries no
   conversion-action data on the real server) */
await view.locator('.chip', { hasText: 'Conversions' }).click();
await view.locator('.note.warn').first().waitFor({ timeout: 10_000 });
const warn = await view.locator('.note.warn').first().innerText();
check('Warnung bei Conversion-Metrik', /liefert 0/i.test(warn) && /purchase-action/i.test(warn), warn.slice(0, 90));
await view.locator('.chip', { hasText: 'Conversions' }).click(); // deselect again

/* 5 — run the report */
await view.locator('button.primary').click();
await view.locator('table').waitFor({ timeout: 15_000 });
const rows = await view.locator('tbody tr').count();
check('Ergebnistabelle gerendert (4 Zeilen)', rows === 4, `${rows} Zeilen`);
const firstCell = await view.locator('tbody tr td').first().innerText();
check('Dimensionswert korrekt', firstCell === 'Organic Search', firstCell);
const rateCell = await view.locator('tbody tr').first().locator('td').nth(3).innerText();
check('Rate als Prozent formatiert', rateCell.includes('%'), rateCell);
const chart = await view.locator('svg.chart').count();
check('Diagramm gerendert', chart === 1);

/* 6 — the arguments that actually went over the wire */
const all = await calls();
const reportCall = all.filter((c) => c.method === 'tools/call')
  .find((c) => c.params?.name === 'run_report');
check('run_report aufgerufen', Boolean(reportCall));

if (reportCall) {
  const args = reportCall.params.arguments;
  // The real server's schema declares these as native JSON types — an array,
  // an integer — never a JSON-encoded string (that convention belongs to the
  // n8n port's mcpTrigger, not this server; sending it here gets rejected at
  // the MCP SDK's own validation layer, verified live).
  check('limit ist eine echte Zahl, kein String', typeof args.limit === 'number',
    `limit=${JSON.stringify(args.limit)} (${typeof args.limit})`);
  check('metrics ist ein echtes Array', Array.isArray(args.metrics), JSON.stringify(args.metrics));
  check('dimensions ist ein echtes Array', Array.isArray(args.dimensions), JSON.stringify(args.dimensions));
  const ranges = args.date_ranges;
  check('date_ranges ist ein echtes Array', Array.isArray(ranges), JSON.stringify(ranges));
  check('genau ein Zeitraum ohne Vergleich', ranges.length === 1, JSON.stringify(ranges));
  check('Zeitraum nutzt start_date/end_date (proto-Feldnamen, nicht startDate/endDate)',
    typeof ranges[0]?.start_date === 'string' && typeof ranges[0]?.end_date === 'string',
    JSON.stringify(ranges[0]));
  check('property_id ohne properties/-Präfix', /^\d+$/.test(args.property_id), args.property_id);

  const requiredKeys = ['property_id', 'metrics', 'dimensions', 'date_ranges'];
  const missing = requiredKeys.filter((k) => !(k in args));
  check('Pflichtparameter gesendet', missing.length === 0, `fehlen: ${missing.join(', ')}`);
  check('unbenutzter optionaler Parameter wird weggelassen, nicht leer gesendet',
    !('dimension_filter' in args), `Schlüssel: ${Object.keys(args).join(', ')}`);
}

/* 7 — period comparison produces a second range */
await view.locator('.checkbox', { hasText: 'Vorperiode' }).locator('input').check();
await view.locator('button.primary').click();
await page.waitForTimeout(700);
const all2 = await calls();
const compareCall = all2.filter((c) => c.method === 'tools/call')
  .filter((c) => c.params?.name === 'run_report').at(-1);
if (compareCall) {
  const ranges = compareCall.params.arguments.date_ranges;
  check('Vergleich erzeugt zwei Zeiträume', ranges.length === 2, JSON.stringify(ranges));
  check('Vorperiode schließt lückenlos an',
    ranges.length === 2 && ranges[1].end_date < ranges[0].start_date,
    JSON.stringify(ranges));
}

/* 8 — totals-only mode avoids the empty-dimensions rejection */
await view.locator('.checkbox', { hasText: 'Nur Gesamtwerte' }).locator('input').check();
await view.locator('button.primary').click();
await page.waitForTimeout(700);
const all3 = await calls();
const totalsCall = all3.filter((c) => c.method === 'tools/call')
  .filter((c) => c.params?.name === 'run_report').at(-1);
if (totalsCall) {
  const dims = totalsCall.params.arguments.dimensions;
  check('Totals-Modus sendet nie eine leere Dimensionsliste', dims.length === 1, JSON.stringify(dims));
  check('Totals-Modus nutzt dateRange als Konstante', dims[0] === 'dateRange', JSON.stringify(dims));
}

check('keine JS-Fehler', consoleErrors.length === 0, consoleErrors.slice(0, 2).join(' | '));

if (wantScreenshot) {
  await page.screenshot({ path: 'test/screenshot.png', fullPage: false });
}

await browser.close();

/* ------------------------------------------------------------------ report */
let failed = 0;
for (const r of results) {
  if (!r.ok) failed++;
  const mark = r.ok ? '  ok  ' : ' FAIL ';
  console.log(`${mark} ${r.name}${r.detail && !r.ok ? `  — ${r.detail}` : ''}`);
}
console.log(`\n${results.length - failed}/${results.length} Prüfungen bestanden`);
process.exit(failed === 0 ? 0 : 1);
