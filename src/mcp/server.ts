// The HTTP layer: one endpoint (POST /mcp), a health check, hard limits, and a log line per request that holds no
// personal data (no address, no headers, no argument values). Everything about MCP itself is in protocol.ts.

import { createHmac, randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { LIMITS } from "./config.ts";
import type { JobStore } from "./data.ts";
import { handleMessage, type LogInfo } from "./protocol.ts";
import { TokenBuckets } from "./ratelimit.ts";

export type LogLine = { ts: string; status: number; method: string; tool?: string; filters?: string[]; count?: number; bytes: number; ms: number; error?: string };
export type ServerOptions = {
  store: JobStore;
  bulkUrl: string;
  allowedOrigins: string[];
  trustProxy: boolean;
  /** Injected for tests. */
  now?: () => number;
  log?: (line: LogLine) => void;
  limits?: Partial<{ clientPerMinute: number; clientBurst: number; globalPerMinute: number; globalBurst: number; maxInFlight: number; headersTimeoutMs: number; requestTimeoutMs: number; maxResponseBytes: number }>;
};

// The same headers nginx sends for the site, minus what makes no sense for an API.
const COMMON_HEADERS: Record<string, string> = {
  "x-content-type-options": "nosniff",
  "cache-control": "no-store",
  "referrer-policy": "no-referrer",
  "strict-transport-security": "max-age=15552000",
  "content-security-policy": "default-src 'none'; frame-ancestors 'none'",
};

export function createMcpServer(o: ServerOptions): Server {
  const now = o.now ?? Date.now;
  const log = o.log ?? (() => {});
  const lim = { ...LIMITS, ...o.limits };
  const secret = randomBytes(32); // per process, memory only: client keys cannot be reversed or correlated across restarts
  const clients = new TokenBuckets({ perMinute: lim.clientPerMinute, burst: lim.clientBurst, maxKeys: LIMITS.maxClientKeys, now });
  const everyone = new TokenBuckets({ perMinute: lim.globalPerMinute, burst: lim.globalBurst, maxKeys: 1, now });
  let inFlight = 0;

  const clientKey = (req: IncomingMessage): string => {
    let addr = req.socket.remoteAddress ?? "unknown";
    if (o.trustProxy) {
      // Traefik appends the address it saw as the LAST entry; earlier entries can be forged by the client.
      const xff = req.headers["x-forwarded-for"];
      const last = (Array.isArray(xff) ? xff.join(",") : xff)?.split(",").at(-1)?.trim();
      if (last && last.length <= 64) addr = last;
    }
    return createHmac("sha256", secret).update(addr).digest("hex").slice(0, 16);
  };

  function send(res: ServerResponse, status: number, body: string | undefined, extra: Record<string, string> = {}): number {
    const payload = body ?? "";
    res.writeHead(status, {
      ...COMMON_HEADERS,
      ...(body === undefined ? {} : { "content-type": extra["content-type"] ?? "application/json; charset=utf-8" }),
      ...extra,
      "content-length": String(Buffer.byteLength(payload)),
    });
    res.end(payload);
    return Buffer.byteLength(payload);
  }

  const server = createServer(
    {
      maxHeaderSize: LIMITS.maxHeaderBytes,
      requestTimeout: lim.requestTimeoutMs,
      headersTimeout: lim.headersTimeoutMs,
      keepAliveTimeout: LIMITS.keepAliveTimeoutMs,
      // Node checks the two timeouts above only this often (default 30 s): check promptly so slow clients are cut off.
      connectionsCheckingInterval: 1000,
    },
    (req, res) => {
      const t0 = performance.now();
      const info: LogInfo = { method: "-" };
      let status = 0;
      let bytes = 0;
      let counted = false;
      const reply = (s: number, body?: string, extra?: Record<string, string>) => {
        status = s;
        bytes = send(res, s, body, extra);
      };
      res.on("close", () => {
        if (counted) inFlight--;
        log({
          ts: new Date(now()).toISOString().slice(0, 19) + "Z", status, method: info.method, bytes, ms: Math.round(performance.now() - t0),
          ...(info.tool ? { tool: info.tool } : {}), ...(info.filterKeys?.length ? { filters: info.filterKeys } : {}),
          ...(info.count !== undefined ? { count: info.count } : {}), ...(info.error ? { error: info.error } : {}),
        });
      });

      const path = (req.url ?? "").split("?")[0];
      if (path === "/healthz" && (req.method === "GET" || req.method === "HEAD")) return reply(200, "ok\n", { "content-type": "text/plain; charset=utf-8" });
      if (path !== "/mcp") return reply(404);
      if (req.method !== "POST") return reply(405, undefined, { allow: "POST" });

      const origin = req.headers.origin;
      if (origin !== undefined && !o.allowedOrigins.includes(origin)) {
        info.error = "origin";
        return reply(403, JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Origin not allowed." } }));
      }

      if (inFlight >= lim.maxInFlight) { info.error = "busy"; return reply(503, JSON.stringify({ error: "busy", retry_after_seconds: 1 }), { "retry-after": "1" }); }
      inFlight++;
      counted = true;

      const key = clientKey(req);
      // The client's own limit is checked first, and only a request it passes is charged to the shared budget. Otherwise
      // one noisy client could use up the global allowance with requests that were refused anyway, and lock everyone out.
      const c = clients.take(key, 0.2);
      const g = c.ok ? everyone.take("all", 1) : c;
      if (!c.ok || !g.ok) {
        const wait = !c.ok ? c.retryAfterSec : (g as { retryAfterSec: number }).retryAfterSec;
        info.error = "rate_limited";
        return reply(429, JSON.stringify({ error: "rate_limited", retry_after_seconds: wait }), { "retry-after": String(wait) });
      }

      const ctype = req.headers["content-type"];
      if (typeof ctype !== "string" || !/^application\/json\s*(;|$)/i.test(ctype)) { info.error = "content_type"; return reply(415); }
      const accept = req.headers.accept;
      if (typeof accept === "string" && !/application\/json|\*\/\*|application\/\*/i.test(accept)) { info.error = "accept"; return reply(406); }
      const declared = Number(req.headers["content-length"] ?? "0");
      if (declared > LIMITS.maxBodyBytes) { info.error = "too_large"; res.setHeader("connection", "close"); return reply(413); }

      const chunks: Buffer[] = [];
      let size = 0;
      let over = false;
      req.on("data", (chunk: Buffer) => {
        if (over) return;
        size += chunk.length;
        if (size > LIMITS.maxBodyBytes) {
          over = true;
          info.error = "too_large";
          res.setHeader("connection", "close");
          reply(413);
          return;
        }
        chunks.push(chunk);
      });
      req.on("error", () => {});
      req.on("end", () => {
        if (over) return;
        let body: unknown;
        try {
          body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        } catch {
          info.error = "-32700";
          return reply(400, JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }));
        }
        try {
          const out = handleMessage(
            {
              store: o.store, now, bulkUrl: o.bulkUrl, maxResponseBytes: lim.maxResponseBytes,
              beforeToolCall: () => { const r = clients.take(key, 0.8); return r.ok ? { ok: true } : { ok: false, retryAfterSec: r.retryAfterSec }; },
            },
            req.headers,
            body,
          );
          Object.assign(info, out.log);
          reply(out.status, out.json === undefined ? undefined : JSON.stringify(out.json), out.headers);
        } catch {
          info.error = "internal";
          reply(500, JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32603, message: "Internal error." } }));
        }
      });
    },
  );
  server.maxConnections = LIMITS.maxConnections;
  server.on("clientError", (_e, socket) => {
    if (socket.writable) socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
    else socket.destroy();
  });
  return server;
}
