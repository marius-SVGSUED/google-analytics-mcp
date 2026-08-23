/**
 * View state across teardown and reopen.
 *
 * The MCP Apps specification (2026-01-26) has no state-persistence method. There
 * is no `ui/state`, no `ui/state/get`, no `ui/state/set` — `ui/resource-teardown`
 * announces the end without offering anywhere to put anything. So the host cannot
 * hold this for us and we fall back to browser storage.
 *
 * What that buys and what it does not:
 *   - survives teardown/reopen and reloads in the same browser profile   ✅
 *   - private to this View: each app is served from its own origin        ✅
 *   - does NOT follow the user to another device or browser               ❌
 *   - throws outright in some embeddings (blocked site data, previews)    ❌
 *
 * Every access is therefore wrapped; a storage failure must never break the UI.
 */

const KEY = 'ga4-query-builder/v1';

/**
 * `undefined` is spelled out on every field: under `exactOptionalPropertyTypes`
 * an optional marker alone would refuse a value that is present but undefined,
 * which is exactly what a partially-filled form produces.
 */
export interface PersistedState {
  propertyId?: string | undefined;
  metrics?: string[] | undefined;
  dimensions?: string[] | undefined;
  startDate?: string | undefined;
  endDate?: string | undefined;
  compare?: boolean | undefined;
  limit?: number | null | undefined;
  totalsOnly?: boolean | undefined;
  hostFilter?: string | undefined;
}

export function loadState(): PersistedState {
  try {
    const raw = window.localStorage.getItem(KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === 'object' && parsed !== null ? (parsed as PersistedState) : {};
  } catch {
    return {};
  }
}

export function saveState(state: PersistedState): void {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(state));
  } catch {
    // Storage unavailable or full — the UI carries on with in-memory state only.
  }
}

export function clearState(): void {
  try {
    window.localStorage.removeItem(KEY);
  } catch {
    /* no-op */
  }
}
