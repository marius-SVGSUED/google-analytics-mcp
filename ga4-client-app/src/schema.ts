/**
 * Runtime interpretation of the server's tool schemas.
 *
 * Nothing about GA4's parameters is hard-coded as a form. At startup the View
 * asks the host for `tools/list` and derives its inputs from the JSON Schema it
 * gets back. Add a parameter to the server and an input appears here; rename one
 * and the old input disappears — no rebuild of this bundle required.
 *
 * The wire encoding is schema-driven too, and this matters more than it looks.
 * An earlier version of this file assumed every parameter travels as a string —
 * true of the n8n port of this server (`docs/n8n/README.md` §3.4: n8n's
 * `mcpTrigger` rejects malformed `number` inputs at the protocol edge, so that
 * port types everything as `string` out of necessity), but false of the actual
 * Python server this View is wired to. Verified live against a real stdio
 * session with the real server (`analytics_mcp/coordinator.py`): `metrics`,
 * `dimensions`, `date_ranges`, `order_bys` are `array`; `dimension_filter` and
 * `metric_filter` are `object`; `limit` and `offset` are `integer`. Sending any
 * of those as a JSON-encoded string gets the call rejected by the MCP SDK's own
 * schema validation before it ever reaches the tool — `isError: true`,
 * `"[\"sessions\"]" is not of type 'array'` — which is a worse failure than the
 * one this app was built to avoid, because it never even reaches the server's
 * own structured error handling.
 *
 * So `toWireValue()` below asks the *live* schema what shape a value must take,
 * every time. That is what makes the same bundle correct against this server
 * and, unchanged, against a hypothetical string-typed one: a schema that says
 * `type: "array"` gets a real array; a schema that says `type: "string"` but is
 * clearly meant to carry a JSON document gets a JSON-encoded string.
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

/** The JSON Schema primitive a value must have when placed on the wire. */
export type WireType = 'string' | 'number' | 'integer' | 'boolean' | 'array' | 'object';

export interface Field {
  name: string;
  kind: FieldKind;
  required: boolean;
  description?: string;
  /** What `type` the live schema declared for this property. */
  wireType: WireType;
}

/** Parameter names that deserve a purpose-built widget, independent of wire type. */
const KNOWN_KIND: Record<string, FieldKind> = {
  property_id: 'property',
  metrics: 'metrics',
  dimensions: 'dimensions',
  date_ranges: 'dateRanges',
  limit: 'number',
  offset: 'number',
  return_property_quota: 'boolean',
  dimension_filter: 'json',
  metric_filter: 'json',
  order_bys: 'json',
  currency_code: 'text',
};

function resolveWireType(schema: JsonSchema | undefined): WireType | undefined {
  const t = schema?.type;
  if (t === 'array' || t === 'object' || t === 'boolean' || t === 'integer' || t === 'number') {
    return t;
  }
  if (t === 'string') return 'string';
  // property_id ships as `anyOf: [{type: integer}, {type: string}]` rather than
  // a plain `type`. A plain string is a valid member of that union, so
  // 'string' is the correct and simplest choice regardless of which anyOf
  // branch a host happens to render — but only once we know the schema truly
  // has no direct `type`; an absent schema entirely is handled by the caller.
  return schema ? 'string' : undefined;
}

/**
 * The wire type this app assumes for `run_report`'s handled fields before
 * `tools/list` has answered (the offline preview mode) — verified once,
 * live, against the real server; see the module doc for how.
 */
const FALLBACK_WIRE_TYPES: Record<string, WireType> = {
  property_id: 'string',
  metrics: 'array',
  dimensions: 'array',
  date_ranges: 'array',
  limit: 'integer',
  offset: 'integer',
  dimension_filter: 'object',
  metric_filter: 'object',
  order_bys: 'array',
  return_property_quota: 'boolean',
  currency_code: 'string',
};

/**
 * The wire type for one parameter of one tool — from the live schema when
 * available, falling back to the verified defaults above only when it is not
 * (nothing has answered `tools/list` yet). This is the single source of truth
 * `main.ts` uses to decide how to place a value on the wire.
 */
export function wireTypeFor(tool: ToolDefinition | undefined, name: string): WireType {
  const live = resolveWireType(tool ? fieldSchema(tool, name) : undefined);
  if (live) return live;
  return FALLBACK_WIRE_TYPES[name] ?? 'string';
}

function inferKind(name: string, wireType: WireType): FieldKind {
  const known = KNOWN_KIND[name];
  if (known) return known;
  if (wireType === 'boolean') return 'boolean';
  if (wireType === 'integer' || wireType === 'number') return 'number';
  if (wireType === 'array' || wireType === 'object') return 'json';
  return 'text';
}

/** Turn one tool's inputSchema into an ordered list of form fields. */
export function inferFields(tool: ToolDefinition): Field[] {
  const schema = tool.inputSchema;
  const props = schema?.properties ?? {};
  const required = new Set(Array.isArray(schema?.required) ? schema.required : []);

  const fields: Field[] = [];
  for (const [name, propSchema] of Object.entries(props)) {
    const wireType = resolveWireType(propSchema) ?? 'string';
    const field: Field = {
      name,
      kind: inferKind(name, wireType),
      required: required.has(name),
      wireType,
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

/** Look up one property's schema straight from a tool's live inputSchema. */
export function fieldSchema(tool: ToolDefinition | undefined, name: string): JsonSchema | undefined {
  return tool?.inputSchema?.properties?.[name];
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
 * Places one value on the wire in the shape its *live* wireType demands.
 *
 * `logical` is whatever this app naturally holds for the field — a real array
 * for `metrics`, a real object for a filter, a number for `limit`, or a plain
 * string typed into a generic textarea for an unhandled parameter. The result
 * goes straight into the `arguments` object of a `tools/call` — MCP arguments
 * are an ordinary JSON object, so an array-typed field becomes a real JSON
 * array on the wire, not a string containing one.
 *
 * Returns `undefined` when the field should be omitted entirely (an unset
 * optional array/object/number field) rather than sent as an empty or invalid
 * placeholder — sending `dimension_filter: ""` against a schema that demands
 * `type: "object"` fails exactly the same validation this function exists to
 * avoid.
 */
export function toWireValue(wireType: WireType, logical: unknown): unknown {
  if (logical === undefined || logical === null) return undefined;

  switch (wireType) {
    case 'array':
    case 'object': {
      if (typeof logical === 'string') {
        const trimmed = logical.trim();
        if (trimmed === '') return undefined;
        return JSON.parse(trimmed); // caller is expected to catch a malformed textarea
      }
      return logical;
    }
    case 'integer':
    case 'number': {
      if (typeof logical === 'number') return logical;
      const trimmed = String(logical).trim();
      if (trimmed === '') return undefined;
      const n = Number(trimmed);
      if (!Number.isFinite(n)) throw new Error(`"${trimmed}" ist keine Zahl`);
      return wireType === 'integer' ? Math.trunc(n) : n;
    }
    case 'boolean': {
      if (typeof logical === 'boolean') return logical;
      return logical === 'true' || logical === true;
    }
    case 'string':
    default: {
      if (typeof logical === 'string') return logical;
      // The live schema says string, but this app is holding a structured
      // value (e.g. the same UI talking to a string-typed server instead) —
      // JSON-encode it exactly once, the n8n convention, never twice.
      return JSON.stringify(logical);
    }
  }
}
