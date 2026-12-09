// JSON-RPC and MCP message handling, with no HTTP server in it: a parsed body and the request headers go in, a status
// code and a JSON value come out. It follows MCP 2026-07-28 (stateless: no `initialize`, per-request `_meta`,
// `server/discover`, required `Mcp-Method`/`Mcp-Name` headers) and also serves the 2025-11-25, 2025-06-18 and
// 2025-03-26 handshake revisions, statelessly (no session id is ever issued).

import { LEGACY_VERSIONS, LIMITS, LIST_TTL_MS, MODERN_VERSIONS, NOTICE, SERVER_INFO, SUPPORTED_VERSIONS } from "./config.ts";
import { StoreUnavailable, type JobStore } from "./data.ts";
import { buildTools, describeTools, runTool } from "./tools.ts";

export type Headers = Record<string, string | string[] | undefined>;
export type LogInfo = { method: string; tool?: string; filterKeys?: string[]; count?: number; error?: string };
export type Out = { status: number; json?: unknown; headers?: Record<string, string>; log: LogInfo };
export type Deps = {
  store: JobStore;
  now: () => number;
  bulkUrl: string;
  /** Defaults to LIMITS.maxResponseBytes. */
  maxResponseBytes?: number;
  /** Called before a tool runs, so a tool call can cost more than a listing. */
  beforeToolCall?: () => { ok: true } | { ok: false; retryAfterSec: number };
};

// JSON-RPC and MCP error codes (the -3202x ones are allocated by the specification).
const PARSE_ERROR = -32700;
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;
const INTERNAL_ERROR = -32603;
const HEADER_MISMATCH = -32020;
const UNSUPPORTED_VERSION = -32022;

const META_VERSION = "io.modelcontextprotocol/protocolVersion";
const META_SERVER_INFO = "io.modelcontextprotocol/serverInfo";
const INSTRUCTIONS =
  "Read-only search over engineering and forward-deployed-engineer jobs at Canadian-hiring companies. " +
  "Call get_stats first to see the valid filter values and how fresh the data is. " + NOTICE;
const SERVER_INFO_OUT = { name: SERVER_INFO.name, title: SERVER_INFO.title, version: SERVER_INFO.version };

type Id = string | number;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const err = (id: Id | null, code: number, message: string, status: number, log: LogInfo, data?: unknown): Out => ({
  status,
  json: { jsonrpc: "2.0", id, error: data === undefined ? { code, message } : { code, message, data } },
  log: { ...log, error: String(code) },
});
const ok = (id: Id, result: unknown, log: LogInfo): Out => ({ status: 200, json: { jsonrpc: "2.0", id, result }, log });
const accepted = (log: LogInfo): Out => ({ status: 202, log });

/** `Mcp-Name` may carry a Base64 sentinel for names that are not plain ASCII (`=?base64?...?=`). */
function decodeHeaderValue(v: string): string | null {
  const m = /^=\?base64\?([A-Za-z0-9+/]*={0,2})\?=$/.exec(v);
  if (!m) return v;
  try {
    return Buffer.from(m[1]!, "base64").toString("utf8");
  } catch {
    return null;
  }
}

function header(h: Headers, name: string): string | null | undefined {
  const v = h[name];
  if (v === undefined) return undefined;
  return typeof v === "string" ? v : null; // a repeated header is treated as invalid
}

export function handleMessage(deps: Deps, headers: Headers, body: unknown): Out {
  if (Array.isArray(body)) return err(null, INVALID_REQUEST, "JSON-RPC batches are not supported.", 400, { method: "-" });
  if (!isObj(body) || body.jsonrpc !== "2.0") return err(null, INVALID_REQUEST, "Invalid JSON-RPC request.", 400, { method: "-" });

  // A response from the client (we never send requests, so there is nothing to match it to): accept and ignore.
  if (!("method" in body) && ("result" in body || "error" in body)) return accepted({ method: "-" });

  const method = body.method;
  if (typeof method !== "string" || method.length === 0 || method.length > 100) return err(null, INVALID_REQUEST, "Invalid JSON-RPC request.", 400, { method: "-" });
  const log: LogInfo = { method: method.length <= 64 && /^[A-Za-z0-9/_.-]+$/.test(method) ? method : "?" };
  const params = body.params;
  if (params !== undefined && !isObj(params)) return err(null, INVALID_PARAMS, "Params must be an object.", 400, log);
  const isNotification = !("id" in body);
  const id = body.id;
  if (!isNotification && typeof id !== "string" && typeof id !== "number") return err(null, INVALID_REQUEST, "Invalid JSON-RPC request id.", 400, log);

  // ---- era selection -------------------------------------------------------------------------------------------
  if (method === "initialize") return isNotification ? accepted(log) : initialize(id as Id, params, log);

  const hv = header(headers, "mcp-protocol-version");
  const meta = isObj(params?._meta) ? (params!._meta as Record<string, unknown>) : undefined;
  const metaVersion = meta?.[META_VERSION];

  if (hv === null) return err(isNotification ? null : (id as Id), HEADER_MISMATCH, "Header mismatch: invalid MCP-Protocol-Version header.", 400, log);
  // Whatever era the header names, a version in _meta that disagrees with it is a mismatch (the spec's rule for 2026-07-28).
  if (typeof hv === "string" && SUPPORTED_VERSIONS.includes(hv) && metaVersion !== undefined && metaVersion !== hv) {
    return err(isNotification ? null : (id as Id), HEADER_MISMATCH, "Header mismatch: MCP-Protocol-Version does not match the protocol version in _meta.", 400, log);
  }
  if (hv === undefined) {
    if (metaVersion !== undefined) return err(isNotification ? null : (id as Id), HEADER_MISMATCH, "Header mismatch: the MCP-Protocol-Version header is required.", 400, log);
    return legacy(deps, method, isNotification, id as Id, params, log); // pre-2025-06-18 clients sent no header
  }
  if ((LEGACY_VERSIONS as readonly string[]).includes(hv)) return legacy(deps, method, isNotification, id as Id, params, log);
  if (!(MODERN_VERSIONS as readonly string[]).includes(hv)) {
    const requested = /^\d{4}-\d{2}-\d{2}$/.test(hv) ? hv : null;
    return err(isNotification ? null : (id as Id), UNSUPPORTED_VERSION, "Unsupported protocol version", 400, log, { supported: SUPPORTED_VERSIONS, requested });
  }
  return modern(deps, headers, method, isNotification, id as Id, params, hv, metaVersion, log);
}

// ---- 2026-07-28 ---------------------------------------------------------------------------------------------------

function modern(deps: Deps, headers: Headers, method: string, isNotification: boolean, id: Id, params: Record<string, unknown> | undefined, version: string, metaVersion: unknown, log: LogInfo): Out {
  // This revision defines no client notifications over HTTP, and no header rules for them: accept and ignore.
  if (isNotification) return accepted(log);
  const eid = id;
  if (metaVersion !== version) return err(eid, HEADER_MISMATCH, "Header mismatch: MCP-Protocol-Version does not match the protocol version in _meta.", 400, log);
  const hm = header(headers, "mcp-method");
  if (hm !== method) return err(eid, HEADER_MISMATCH, "Header mismatch: the Mcp-Method header is missing or does not match the request method.", 400, log);
  if (method === "tools/call") {
    const raw = header(headers, "mcp-name");
    const decoded = typeof raw === "string" ? decodeHeaderValue(raw) : null;
    if (decoded === null || decoded !== params?.name) return err(eid, HEADER_MISMATCH, "Header mismatch: the Mcp-Name header is missing or does not match the tool name.", 400, log);
  }

  const withMeta = (result: Record<string, unknown>) => ({ resultType: "complete", ...result, _meta: { [META_SERVER_INFO]: SERVER_INFO_OUT } });
  switch (method) {
    case "server/discover":
      return ok(id, withMeta({ supportedVersions: MODERN_VERSIONS, capabilities: { tools: {} }, instructions: INSTRUCTIONS, ttlMs: LIST_TTL_MS, cacheScope: "public" }), log);
    case "tools/list": {
      const r = listTools(deps, params, id, log);
      return "result" in r ? ok(id, withMeta({ ...r.result, ttlMs: LIST_TTL_MS, cacheScope: "public" }), log) : r.out;
    }
    case "tools/call": {
      const r = callTool(deps, params, id, log);
      return "result" in r ? ok(id, withMeta(r.result), r.log) : r.out;
    }
    default:
      return err(id, METHOD_NOT_FOUND, "Method not found", 404, log);
  }
}

// ---- 2025-11-25, 2025-06-18, 2025-03-26 ------------------------------------------------------------------------------

function initialize(id: Id, params: Record<string, unknown> | undefined, log: LogInfo): Out {
  const requested = params?.protocolVersion;
  if (typeof requested !== "string") return err(id, INVALID_PARAMS, "Missing protocolVersion.", 200, log);
  // Echo a revision we serve; otherwise answer with the newest handshake revision and let the client decide.
  const chosen = (LEGACY_VERSIONS as readonly string[]).includes(requested) ? requested : LEGACY_VERSIONS[0];
  return ok(id, { protocolVersion: chosen, capabilities: { tools: { listChanged: false } }, serverInfo: SERVER_INFO_OUT, instructions: INSTRUCTIONS }, log);
}

function legacy(deps: Deps, method: string, isNotification: boolean, id: Id, params: Record<string, unknown> | undefined, log: LogInfo): Out {
  if (isNotification) return accepted(log); // notifications/initialized and any other notification
  switch (method) {
    case "ping":
      return ok(id, {}, log);
    case "tools/list": {
      const r = listTools(deps, params, id, log);
      return "result" in r ? ok(id, r.result, log) : r.out;
    }
    case "tools/call": {
      const r = callTool(deps, params, id, log);
      return "result" in r ? ok(id, r.result, r.log) : r.out;
    }
    default:
      return err(id, METHOD_NOT_FOUND, "Method not found", 200, log);
  }
}

// ---- shared tool plumbing --------------------------------------------------------------------------------------------

type Step = { result: Record<string, unknown>; log: LogInfo } | { out: Out };

function listTools(deps: Deps, params: Record<string, unknown> | undefined, id: Id, log: LogInfo): { result: Record<string, unknown> } | { out: Out } {
  const cursor = params?.cursor;
  if (cursor !== undefined && cursor !== null && cursor !== "") return { out: err(id, INVALID_PARAMS, "Invalid cursor: this server returns every tool in one page.", 200, log) };
  try {
    return { result: { tools: describeTools(buildTools(deps.store.current())) } };
  } catch (e) {
    return { out: unavailable(id, e, log) };
  }
}

function callTool(deps: Deps, params: Record<string, unknown> | undefined, id: Id, log: LogInfo): Step {
  const name = params?.name;
  if (typeof name !== "string") return { out: err(id, INVALID_PARAMS, "Missing tool name.", 200, log) };
  const args = params?.arguments;
  if (args !== undefined && !isObj(args)) return { out: err(id, INVALID_PARAMS, "Tool arguments must be an object.", 200, log) };
  let snap;
  try {
    snap = deps.store.current();
  } catch (e) {
    return { out: unavailable(id, e, log) };
  }
  const tool = buildTools(snap).find((t) => t.name === name);
  if (!tool) return { out: err(id, INVALID_PARAMS, "Unknown tool.", 200, log) };
  log.tool = tool.name;
  const charge = deps.beforeToolCall?.() ?? { ok: true as const };
  if (!charge.ok) return { out: { status: 429, json: { error: "rate_limited", retry_after_seconds: charge.retryAfterSec }, headers: { "retry-after": String(charge.retryAfterSec) }, log: { ...log, error: "rate_limited" } } };

  const maxBytes = deps.maxResponseBytes ?? LIMITS.maxResponseBytes;
  const out = runTool(tool, args, snap, { now: deps.now(), bulkUrl: deps.bulkUrl, maxResponseBytes: maxBytes });
  log.filterKeys = out.filterKeys;
  if (out.ok) {
    const text = JSON.stringify(out.data);
    if (Buffer.byteLength(text) <= maxBytes) {
      log.count = out.count;
      return { result: { content: [{ type: "text", text }], structuredContent: out.data, isError: false }, log };
    }
    return toolError("response_too_large", "The result is too large. Use a smaller limit or more filters.", log);
  }
  return toolError(out.code, out.message, log);
}

function toolError(code: string, message: string, log: LogInfo): Step {
  const data = { error: { code, message } };
  return { result: { content: [{ type: "text", text: JSON.stringify(data) }], structuredContent: data, isError: true }, log: { ...log, error: code } };
}

function unavailable(id: Id, e: unknown, log: LogInfo): Out {
  if (e instanceof StoreUnavailable) return err(id, INTERNAL_ERROR, "Job data is temporarily unavailable.", 503, log);
  return err(id, INTERNAL_ERROR, "Internal error.", 500, log);
}

export { PARSE_ERROR };
