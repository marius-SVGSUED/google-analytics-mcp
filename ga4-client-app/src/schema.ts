/**
 * Runtime interpretation of the server's tool schemas.
 *
 * Nothing about GA4's parameters is hard-coded as a form. At startup the View
 * asks the host for `tools/list` and derives its inputs from the JSON Schema it
 * gets back. Add a parameter to the server and an input appears here; rename one
 * and the old input disappears — no rebuild of this bundle required.
 *
 * A wrinkle worth knowing: the n8n port declares *every* parameter as `string`,
 * including numbers and JSON structures (see `docs/n8n/README.md` §3.4 — n8n
 * rejects malformed `number` inputs at the protocol edge, where the server's own
 * structured error can no longer be reached). A schema alone therefore cannot
 * tell a row limit from a filter expression, so parameter names are used to pick
 * a richer widget where one is warranted, and anything unrecognised degrades to
 * a plain text field rather than being dropped.
 */

import type { JsonSchema, ToolDefinition } from './bridge';

export type FieldKind =
  | 'property'
  | 'metrics'
  | 'dimensions'
  | 'dateRanges'
  | 'number'
  | 'boolean'
  | 'json'
  | 'text';

export interface Field {
  name: string;
  kind: FieldKind;
  required: boolean;
  description?: string;
  /** True when the wire format is a JSON document carried inside a string. */
  jsonEncoded: boolean;
}

/** Parameter names that deserve a purpose-built control. */
const KNOWN: Record<string, { kind: FieldKind; jsonEncoded: boolean }> = {
  property_id: { kind: 'property', jsonEncoded: false },
  metrics: { kind: 'metrics', jsonEncoded: true },
  dimensions: { kind: 'dimensions', jsonEncoded: true },
  date_ranges: { kind: 'dateRanges', jsonEncoded: true },
  limit: { kind: 'number', jsonEncoded: false },
  offset: { kind: 'number', jsonEncoded: false },
  return_property_quota: { kind: 'boolean', jsonEncoded: false },
  dimension_filter: { kind: 'json', jsonEncoded: true },
  metric_filter: { kind: 'json', jsonEncoded: true },
  order_bys: { kind: 'json', jsonEncoded: true },
  currency_code: { kind: 'text', jsonEncoded: false },
};

function looksJsonEncoded(schema: JsonSchema | undefined): boolean {
  if (!schema) return false;
  if (schema.type === 'array' || schema.type === 'object') return true;
  const d = typeof schema.description === 'string' ? schema.description : '';
  return /\bJSON\b/i.test(d) && /\[|\{/.test(d);
}

function inferKind(name: string, schema: JsonSchema | undefined): FieldKind {
  const known = KNOWN[name];
  if (known) return known.kind;
  if (schema?.type === 'boolean') return 'boolean';
  if (schema?.type === 'number' || schema?.type === 'integer') return 'number';
  if (schema?.type === 'array' || schema?.type === 'object') return 'json';
  if (looksJsonEncoded(schema)) return 'json';
  return 'text';
}

/** Turn one tool's inputSchema into an ordered list of form fields. */
export function inferFields(tool: ToolDefinition): Field[] {
  const schema = tool.inputSchema;
  const props = schema?.properties ?? {};
  const required = new Set(Array.isArray(schema?.required) ? schema.required : []);

  const fields: Field[] = [];
  for (const [name, propSchema] of Object.entries(props)) {
    const known = KNOWN[name];
    const field: Field = {
      name,
      kind: inferKind(name, propSchema),
      required: required.has(name),
      jsonEncoded: known ? known.jsonEncoded : looksJsonEncoded(propSchema),
    };
    if (typeof propSchema?.description === 'string') {
      field.description = propSchema.description;
    }
    fields.push(field);
  }

  // Required first, then the order the server declared them in.
  return fields.sort((a, b) => Number(b.required) - Number(a.required));
}

export function findTool(tools: ToolDefinition[], name: string): ToolDefinition | undefined {
  return tools.find((t) => t.name === name);
}

/**
 * Fields the purpose-built form already covers. Anything else the server exposes
 * is rendered generically underneath, so a new parameter is never silently lost.
 */
export const HANDLED_FIELDS = new Set([
  'property_id',
  'metrics',
  'dimensions',
  'date_ranges',
  'limit',
  'dimension_filter',
]);

/**
 * Encode one argument for the wire. JSON-carrying parameters are stringified
 * exactly once — the double encoding that produced `"\"25\""` in five of the
 * analysed executions is structurally impossible here, because numbers never
 * pass through `JSON.stringify` on their way into a string field.
 */
export function encodeArgument(field: Field, value: unknown): string {
  if (value === undefined || value === null) return '';
  if (field.jsonEncoded) {
    return typeof value === 'string' ? value : JSON.stringify(value);
  }
  if (typeof value === 'number') return String(value);
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  return String(value);
}
