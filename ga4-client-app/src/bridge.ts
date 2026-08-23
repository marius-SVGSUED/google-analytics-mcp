/**
 * JSON-RPC 2.0 bridge between this View and its MCP host.
 *
 * The View never touches the transport that carries messages to the GA4 server.
 * It hands JSON-RPC frames to the host over `postMessage`; whether the host then
 * speaks stdio (Claude Desktop, Claude Code) or Streamable HTTP (Blockbrain) is
 * none of our business. That is what keeps the same bundle working everywhere.
 *
 * Method names follow the MCP Apps extension (`io.modelcontextprotocol/ui`),
 * specification 2026-01-26.
 */

type JsonRpcId = number | string;

interface JsonRpcRequest {
  jsonrpc: '2.0';
  id: JsonRpcId;
  method: string;
  params?: unknown;
}

interface JsonRpcNotification {
  jsonrpc: '2.0';
  method: string;
  params?: unknown;
}

interface JsonRpcError {
  code: number;
  message: string;
  data?: unknown;
}

interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: JsonRpcId;
  result?: unknown;
  error?: JsonRpcError;
}

type Incoming = JsonRpcResponse | JsonRpcRequest | JsonRpcNotification;

export interface HostStyles {
  variables?: Record<string, string | undefined>;
  css?: { fonts?: string };
}

export interface HostContext {
  theme?: 'light' | 'dark';
  displayMode?: string;
  styles?: HostStyles;
  [key: string]: unknown;
}

export interface InitializeResult {
  protocolVersion?: string;
  hostInfo?: { name?: string; version?: string };
  hostCapabilities?: Record<string, unknown>;
  hostContext?: HostContext;
}

/** Thrown when the host answers a request with a JSON-RPC error object. */
export class HostError extends Error {
  readonly code: number;
  readonly data: unknown;
  constructor(err: JsonRpcError) {
    super(err.message);
    this.name = 'HostError';
    this.code = err.code;
    this.data = err.data;
  }
}

const PROTOCOL_VERSION = '2026-01-26';
const DEFAULT_TIMEOUT_MS = 120_000;

interface Pending {
  resolve: (value: unknown) => void;
  reject: (reason: unknown) => void;
  timer: ReturnType<typeof setTimeout>;
}

type NotificationHandler = (params: unknown) => void;
type RequestHandler = (params: unknown) => unknown | Promise<unknown>;

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null;
}

export class HostBridge {
  #nextId = 1;
  #pending = new Map<JsonRpcId, Pending>();
  #notificationHandlers = new Map<string, Set<NotificationHandler>>();
  #requestHandlers = new Map<string, RequestHandler>();
  #started = false;

  /**
   * The View runs in a sandboxed iframe whose parent origin is not knowable from
   * inside, and a sandboxed document has an opaque origin anyway — so a concrete
   * targetOrigin cannot be used here. This is the transport the spec defines; the
   * security boundary is the host's sandbox and CSP, not this string.
   */
  readonly #targetOrigin = '*';

  start(): void {
    if (this.#started) return;
    this.#started = true;
    window.addEventListener('message', this.#onMessage);
  }

  stop(): void {
    if (!this.#started) return;
    this.#started = false;
    window.removeEventListener('message', this.#onMessage);
    for (const [id, p] of this.#pending) {
      clearTimeout(p.timer);
      p.reject(new Error('Bridge stopped before the host answered'));
      this.#pending.delete(id);
    }
  }

  /** Register a handler for host → View notifications. Returns an unsubscribe fn. */
  on(method: string, handler: NotificationHandler): () => void {
    let set = this.#notificationHandlers.get(method);
    if (!set) {
      set = new Set();
      this.#notificationHandlers.set(method, set);
    }
    set.add(handler);
    return () => set.delete(handler);
  }

  /** Register a handler for host → View *requests*, which must be answered. */
  onRequest(method: string, handler: RequestHandler): void {
    this.#requestHandlers.set(method, handler);
  }

  notify(method: string, params?: unknown): void {
    const msg: JsonRpcNotification = { jsonrpc: '2.0', method };
    if (params !== undefined) msg.params = params;
    this.#post(msg);
  }

  request<T = unknown>(method: string, params?: unknown, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<T> {
    const id = this.#nextId++;
    const msg: JsonRpcRequest = { jsonrpc: '2.0', id, method };
    if (params !== undefined) msg.params = params;

    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new Error(`Host did not answer "${method}" within ${Math.round(timeoutMs / 1000)}s`));
      }, timeoutMs);

      this.#pending.set(id, {
        resolve: resolve as (v: unknown) => void,
        reject,
        timer,
      });
      this.#post(msg);
    });
  }

  /** `ui/initialize` followed by `ui/notifications/initialized`, per the spec. */
  async initialize(clientInfo: { name: string; version: string }): Promise<InitializeResult> {
    const result = await this.request<InitializeResult>('ui/initialize', {
      protocolVersion: PROTOCOL_VERSION,
      clientInfo,
      capabilities: {},
      appCapabilities: {
        availableDisplayModes: ['inline', 'fullscreen'],
      },
    }, 30_000);
    this.notify('ui/notifications/initialized');
    return result ?? {};
  }

  /**
   * Report our rendered height so the host can size the iframe. Cheap enough to
   * call on every layout change; we de-duplicate identical values.
   */
  #lastSize = { width: -1, height: -1 };
  reportSize(width: number, height: number): void {
    const w = Math.ceil(width);
    const h = Math.ceil(height);
    if (w === this.#lastSize.width && h === this.#lastSize.height) return;
    this.#lastSize = { width: w, height: h };
    this.notify('ui/notifications/size-changed', { width: w, height: h });
  }

  #post(msg: JsonRpcRequest | JsonRpcNotification | JsonRpcResponse): void {
    window.parent.postMessage(msg, this.#targetOrigin);
  }

  #onMessage = (event: MessageEvent): void => {
    const data = event.data as Incoming | undefined;
    if (!isObject(data) || data['jsonrpc'] !== '2.0') return;

    // Response to something we asked.
    if ('id' in data && !('method' in data)) {
      const res = data as JsonRpcResponse;
      const pending = this.#pending.get(res.id);
      if (!pending) return;
      clearTimeout(pending.timer);
      this.#pending.delete(res.id);
      if (res.error) pending.reject(new HostError(res.error));
      else pending.resolve(res.result);
      return;
    }

    if (!('method' in data) || typeof data.method !== 'string') return;

    // Request from the host — it expects an answer.
    if ('id' in data) {
      const req = data as JsonRpcRequest;
      void this.#handleRequest(req);
      return;
    }

    // Plain notification.
    const handlers = this.#notificationHandlers.get(data.method);
    if (!handlers) return;
    for (const h of handlers) {
      try {
        h((data as JsonRpcNotification).params);
      } catch {
        // A broken handler must not take down the message pump.
      }
    }
  };

  async #handleRequest(req: JsonRpcRequest): Promise<void> {
    const handler = this.#requestHandlers.get(req.method);
    if (!handler) {
      this.#post({
        jsonrpc: '2.0',
        id: req.id,
        error: { code: -32601, message: `Method not found: ${req.method}` },
      });
      return;
    }
    try {
      const result = await handler(req.params);
      this.#post({ jsonrpc: '2.0', id: req.id, result: result ?? {} });
    } catch (err) {
      this.#post({
        jsonrpc: '2.0',
        id: req.id,
        error: { code: -32603, message: err instanceof Error ? err.message : String(err) },
      });
    }
  }
}

/* ---------------------------------------------------------------- MCP calls */

export interface ToolDefinition {
  name: string;
  title?: string;
  description?: string;
  inputSchema?: JsonSchema;
}

export interface JsonSchema {
  type?: string;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
  enum?: unknown[];
  description?: string;
  default?: unknown;
  [key: string]: unknown;
}

interface ContentBlock {
  type: string;
  text?: string;
  [key: string]: unknown;
}

export interface CallToolResult {
  content?: ContentBlock[];
  structuredContent?: unknown;
  isError?: boolean;
}

/** `tools/list` — used to build the form at runtime. */
export async function listTools(bridge: HostBridge): Promise<ToolDefinition[]> {
  const res = await bridge.request<{ tools?: ToolDefinition[] }>('tools/list', {}, 30_000);
  return res?.tools ?? [];
}

/** `tools/call` — the only way this View ever reaches Google Analytics. */
export async function callTool(
  bridge: HostBridge,
  name: string,
  args: Record<string, unknown>,
): Promise<CallToolResult> {
  return bridge.request<CallToolResult>('tools/call', { name, arguments: args });
}

/**
 * Tool results arrive as content blocks. The GA4 server answers with a JSON
 * document in a text block, so parse that; `structuredContent` wins when present.
 */
export function unwrapResult(result: CallToolResult): unknown {
  if (result.structuredContent !== undefined) return result.structuredContent;
  const text = result.content?.find((c) => c.type === 'text')?.text;
  if (typeof text !== 'string') return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}
