// HTTP helpers for the MCP tests: a server on an ephemeral port and message builders for both protocol eras.

import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { JobStore } from "../src/mcp/data.ts";
import { createMcpServer, type LogLine, type ServerOptions } from "../src/mcp/server.ts";

export type Running = { url: string; port: number; store: JobStore; logs: LogLine[]; close: () => Promise<void>; server: Server };

export async function start(publicDb: string, o: Partial<ServerOptions> = {}): Promise<Running> {
  const store = new JobStore(publicDb);
  store.init();
  const logs: LogLine[] = [];
  const server = createMcpServer({ store, bulkUrl: "https://example.test/jobs.json", allowedOrigins: [], trustProxy: false, log: (l) => logs.push(l), ...o });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  return { url: `http://127.0.0.1:${port}/mcp`, port, store, logs, server, close: () => new Promise((r) => { server.closeAllConnections(); server.close(() => r()); }) };
}

export const MODERN = "2026-07-28";
const META = (v = MODERN) => ({ "io.modelcontextprotocol/protocolVersion": v, "io.modelcontextprotocol/clientCapabilities": {} });

export function modernBody(method: string, params: Record<string, unknown> = {}, id: number | string = 1, v = MODERN) {
  return { jsonrpc: "2.0", id, method, params: { ...params, _meta: META(v) } };
}
export function modernHeaders(method: string, name?: string, v = MODERN): Record<string, string> {
  return { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": v, "mcp-method": method, ...(name ? { "mcp-name": name } : {}) };
}
export const legacyHeaders = (v = "2025-11-25"): Record<string, string> => ({ "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": v });

export async function post(url: string, body: unknown, headers: Record<string, string>) {
  const res = await fetch(url, { method: "POST", headers, body: typeof body === "string" ? body : JSON.stringify(body) });
  const text = await res.text();
  let json: any;
  try { json = text ? JSON.parse(text) : undefined; } catch { json = undefined; }
  return { status: res.status, headers: res.headers, text, json };
}

/** tools/call in the modern era; returns the tool result's structuredContent plus the raw reply. */
export async function callModern(url: string, name: string, args: Record<string, unknown> = {}) {
  const r = await post(url, modernBody("tools/call", { name, arguments: args }), modernHeaders("tools/call", name));
  return { ...r, result: r.json?.result, data: r.json?.result?.structuredContent as any };
}
