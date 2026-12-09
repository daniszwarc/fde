import { after, test } from "node:test";
import assert from "node:assert/strict";
import { request } from "node:http";
import { connect } from "node:net";
import { LIMITS } from "../src/mcp/config.ts";
import { workspace } from "./mcp-fixture.ts";
import { MODERN, legacyHeaders, modernBody, modernHeaders, post, start as startServer } from "./mcp-helpers.ts";

const w = workspace();
const OPEN = { clientBurst: 1e6, clientPerMinute: 1e6, globalBurst: 1e6, globalPerMinute: 1e6, maxInFlight: 1000 };
const start = (o: Parameters<typeof startServer>[1] = {}) => startServer(w.publicDb, { limits: OPEN, ...o });
const main = await start();
after(async () => {
  await main.close();
  w.cleanup();
});

const url = main.url;
const call = (name: string, args: Record<string, unknown> = {}) => post(url, modernBody("tools/call", { name, arguments: args }), modernHeaders("tools/call", name));

// ---- 2026-07-28: stateless, no initialize ---------------------------------------------------------------------------

test("server/discover: versions, capabilities, identity, instructions and cache hints", async () => {
  const r = await post(url, modernBody("server/discover"), modernHeaders("server/discover"));
  assert.equal(r.status, 200);
  assert.match(r.headers.get("content-type")!, /^application\/json/);
  const res = r.json.result;
  assert.equal(r.json.id, 1);
  assert.equal(res.resultType, "complete");
  assert.deepEqual(res.supportedVersions, [MODERN]);
  assert.deepEqual(res.capabilities, { tools: {} });
  assert.equal(res._meta["io.modelcontextprotocol/serverInfo"].name, "ca-ai-jobs-mcp");
  assert.match(res.instructions, /third-party/);
  assert.ok(Number.isInteger(res.ttlMs) && res.ttlMs >= 0);
  assert.equal(res.cacheScope, "public");
});

test("tools/list: fixed order, schemas, annotations, cache hints, deterministic", async () => {
  const a = await post(url, modernBody("tools/list"), modernHeaders("tools/list"));
  const b = await post(url, modernBody("tools/list", {}, 2), modernHeaders("tools/list"));
  const res = a.json.result;
  assert.equal(res.resultType, "complete");
  assert.deepEqual(res.tools.map((t: any) => t.name), ["search_jobs", "get_job", "list_companies", "get_stats"]);
  assert.deepEqual(res.tools, b.json.result.tools, "same order and content every time");
  assert.ok(Number.isInteger(res.ttlMs) && res.cacheScope === "public");
  assert.equal(res.nextCursor, undefined);
  for (const t of res.tools) {
    assert.equal(t.inputSchema.type, "object");
    assert.equal(t.inputSchema.additionalProperties, false);
    assert.deepEqual(t.annotations, { title: t.title, readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true });
  }
  const search = res.tools[0].inputSchema.properties;
  assert.deepEqual(search.category.enum, ["ai-company", "ai-dev", "ai-engineer", "fde"], "taken from the data");
  assert.equal(search.limit.maximum, LIMITS.maxLimit);
  assert.equal(res.tools[2].inputSchema.properties && Object.keys(res.tools[2].inputSchema.properties).length, 0);
});

test("tools/call: result shape, and no session id is ever issued", async () => {
  const r = await call("get_stats");
  assert.equal(r.status, 200);
  assert.equal(r.json.result.resultType, "complete");
  assert.equal(r.json.result.isError, false);
  assert.equal(r.json.result.content[0].type, "text");
  assert.ok(r.json.result.structuredContent);
  assert.equal(r.headers.get("mcp-session-id"), null);
  const withSession = await post(url, modernBody("tools/list"), { ...modernHeaders("tools/list"), "mcp-session-id": "abc", "last-event-id": "1" });
  assert.equal(withSession.status, 200, "session and resumption headers are ignored");
  assert.equal(withSession.headers.get("mcp-session-id"), null);
});

test("required request headers are validated against the body (-32020, HTTP 400)", async () => {
  const cases: [string, Record<string, string>, any][] = [
    ["missing MCP-Protocol-Version while _meta carries one", (() => { const h = modernHeaders("tools/list"); delete h["mcp-protocol-version"]; return h; })(), modernBody("tools/list")],
    ["MCP-Protocol-Version differs from _meta", { ...modernHeaders("tools/list"), "mcp-protocol-version": "2025-11-25" }, modernBody("tools/list")],
    ["missing Mcp-Method", (() => { const h = modernHeaders("tools/list"); delete h["mcp-method"]; return h; })(), modernBody("tools/list")],
    ["Mcp-Method differs from the body", modernHeaders("tools/call"), modernBody("tools/list")],
    ["missing Mcp-Name", modernHeaders("tools/call"), modernBody("tools/call", { name: "get_stats" })],
    ["Mcp-Name differs from params.name", modernHeaders("tools/call", "get_job"), modernBody("tools/call", { name: "get_stats" })],
  ];
  for (const [label, headers, body] of cases) {
    const r = await post(url, body, headers);
    assert.equal(r.status, 400, label);
    assert.equal(r.json.error.code, -32020, label);
    assert.equal(r.json.id, 1, label);
  }
  const noMeta = await post(url, { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }, modernHeaders("tools/list"));
  assert.equal(noMeta.status, 400);
  assert.equal(noMeta.json.error.code, -32020, "the header says 2026-07-28 but _meta does not");
});

test("Mcp-Name may be Base64-encoded with the sentinel", async () => {
  const encoded = `=?base64?${Buffer.from("get_stats").toString("base64")}?=`;
  const r = await post(url, modernBody("tools/call", { name: "get_stats" }), { ...modernHeaders("tools/call"), "mcp-name": encoded });
  assert.equal(r.status, 200);
  const wrong = await post(url, modernBody("tools/call", { name: "get_stats" }), { ...modernHeaders("tools/call"), "mcp-name": `=?base64?${Buffer.from("get_job").toString("base64")}?=` });
  assert.equal(wrong.status, 400);
});

test("an unsupported protocol version gets -32022 with the supported list (HTTP 400)", async () => {
  const r = await post(url, modernBody("tools/list", {}, 1, "1900-01-01"), modernHeaders("tools/list", undefined, "1900-01-01"));
  assert.equal(r.status, 400);
  assert.equal(r.json.error.code, -32022);
  assert.deepEqual(r.json.error.data.supported, ["2026-07-28", "2025-11-25", "2025-06-18", "2025-03-26"]);
  assert.equal(r.json.error.data.requested, "1900-01-01");
  const junk = await post(url, modernBody("tools/list"), { ...modernHeaders("tools/list"), "mcp-protocol-version": "<script>zzz</script>" });
  assert.equal(junk.json.error.code, -32022);
  assert.equal(junk.json.error.data.requested, null, "a malformed version is not echoed");
  assert.doesNotMatch(junk.text, /zzz/);
});

test("unknown methods are 404 with -32601; ping and initialize-era methods are gone in 2026-07-28", async () => {
  for (const m of ["ping", "resources/list", "prompts/list", "logging/setLevel", "nope"]) {
    const r = await post(url, modernBody(m), modernHeaders(m));
    assert.equal(r.status, 404, m);
    assert.equal(r.json.error.code, -32601, m);
  }
});

test("protocol errors: unknown tool, bad arguments type, cursor, bad ids", async () => {
  assert.equal((await post(url, modernBody("tools/call", { name: "nope" }), modernHeaders("tools/call", "nope"))).json.error.code, -32602);
  assert.equal((await post(url, modernBody("tools/call", { name: "get_stats", arguments: [] }), modernHeaders("tools/call", "get_stats"))).json.error.code, -32602);
  assert.equal((await post(url, modernBody("tools/call", { name: 5 }), modernHeaders("tools/call", "5"))).json.error.code, -32020, "a non-string name can never match the Mcp-Name header");
  assert.equal((await post(url, modernBody("tools/list", { cursor: "abc" }), modernHeaders("tools/list"))).json.error.code, -32602);
  assert.equal((await post(url, { ...modernBody("tools/list"), id: { a: 1 } }, modernHeaders("tools/list"))).json.error.code, -32600);
  assert.equal((await post(url, { ...modernBody("tools/list"), id: null }, modernHeaders("tools/list"))).json.error.code, -32600);
});

test("a notification is accepted with 202 and no body", async () => {
  const r = await post(url, { jsonrpc: "2.0", method: "notifications/initialized" }, modernHeaders("notifications/initialized"));
  assert.equal(r.status, 202);
  assert.equal(r.text, "");
});

// ---- the 2025 handshake revisions, served statelessly ---------------------------------------------------------------------

test("initialize negotiates a version we serve, and issues no session", async () => {
  for (const [asked, expected] of [["2025-11-25", "2025-11-25"], ["2025-06-18", "2025-06-18"], ["2025-03-26", "2025-03-26"], ["1999-01-01", "2025-11-25"], ["2026-07-28", "2025-11-25"]]) {
    const r = await post(url, { jsonrpc: "2.0", id: 7, method: "initialize", params: { protocolVersion: asked, capabilities: {}, clientInfo: { name: "t", version: "1" } } }, { "content-type": "application/json", accept: "application/json, text/event-stream" });
    assert.equal(r.status, 200, asked);
    assert.equal(r.json.id, 7);
    assert.equal(r.json.result.protocolVersion, expected, asked);
    assert.equal(r.json.result.resultType, undefined);
    assert.deepEqual(r.json.result.capabilities, { tools: { listChanged: false } });
    assert.equal(r.json.result.serverInfo.name, "ca-ai-jobs-mcp");
    assert.match(r.json.result.instructions, /third-party/);
    assert.equal(r.headers.get("mcp-session-id"), null);
  }
  const noVersion = await post(url, { jsonrpc: "2.0", id: 1, method: "initialize", params: {} }, { "content-type": "application/json", accept: "application/json" });
  assert.equal(noVersion.json.error.code, -32602);
});

test("legacy requests: initialized (202), ping, tools/list and tools/call, with and without the version header", async () => {
  assert.equal((await post(url, { jsonrpc: "2.0", method: "notifications/initialized" }, legacyHeaders())).status, 202);
  assert.deepEqual((await post(url, { jsonrpc: "2.0", id: 1, method: "ping" }, legacyHeaders())).json.result, {});
  for (const headers of [legacyHeaders("2025-11-25"), legacyHeaders("2025-06-18"), legacyHeaders("2025-03-26"), { "content-type": "application/json", accept: "application/json" }]) {
    const list = await post(url, { jsonrpc: "2.0", id: 2, method: "tools/list" }, headers);
    assert.equal(list.status, 200);
    assert.equal(list.json.result.tools.length, 4);
    assert.equal(list.json.result.resultType, undefined, "2025 results carry no resultType");
    assert.equal(list.json.result.ttlMs, undefined);
    const stats = await post(url, { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "get_stats", arguments: {} } }, headers);
    assert.equal(stats.json.result.isError, false);
    assert.equal(stats.json.result.structuredContent.total_jobs, 10);
  }
  const unknown = await post(url, { jsonrpc: "2.0", id: 4, method: "resources/list" }, legacyHeaders());
  assert.equal(unknown.json.error.code, -32601);
});

// ---- HTTP edges --------------------------------------------------------------------------------------------------------

test("only POST /mcp does anything; GET and DELETE are 405, other paths 404, /healthz is a fixed 200", async () => {
  for (const method of ["GET", "DELETE", "PUT", "PATCH"]) {
    const r = await fetch(url, { method });
    assert.equal(r.status, 405, method);
    assert.equal(r.headers.get("allow"), "POST");
  }
  for (const path of ["/", "/mcp/", "/.well-known/oauth-protected-resource", "/admin", "/mcp/../etc/passwd"]) {
    const r = await fetch(new URL(path, url), { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    assert.equal(r.status, 404, path);
    assert.equal(await r.text(), "");
  }
  const h = await fetch(new URL("/healthz", url));
  assert.equal(h.status, 200);
  assert.equal(await h.text(), "ok\n");
});

test("request validation: content type, accept, malformed JSON, batches, non-objects", async () => {
  assert.equal((await post(url, "{}", { "content-type": "text/plain" })).status, 415);
  assert.equal((await post(url, "{}", {})).status, 415);
  assert.equal((await post(url, "{}", { "content-type": "application/json", accept: "text/html" })).status, 406);
  const parse = await post(url, "{not json", modernHeaders("tools/list"));
  assert.equal(parse.status, 400);
  assert.equal(parse.json.error.code, -32700);
  const batch = await post(url, [modernBody("tools/list")], modernHeaders("tools/list"));
  assert.equal(batch.status, 400);
  assert.equal(batch.json.error.code, -32600);
  for (const body of ["null", "5", '"x"', "{}", '{"jsonrpc":"1.0","id":1,"method":"x"}', '{"jsonrpc":"2.0","id":1}', '{"jsonrpc":"2.0","id":1,"method":""}', '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":[]}']) {
    const r = await post(url, body, modernHeaders("tools/list"));
    assert.equal(r.status, 400, body);
    assert.equal(r.json.error.code, body.includes("params") ? -32602 : -32600, body);
  }
  const ok = await post(url, "{}", { "content-type": "application/json; charset=utf-8", accept: "application/json" });
  assert.equal(ok.status, 400, "a charset parameter is fine; the body is just not a request");
});

test("responses carry hardening headers, no CORS and no Server header", async () => {
  const r = await post(url, modernBody("tools/list"), modernHeaders("tools/list"));
  assert.equal(r.headers.get("x-content-type-options"), "nosniff");
  assert.equal(r.headers.get("cache-control"), "no-store");
  assert.equal(r.headers.get("referrer-policy"), "no-referrer");
  assert.match(r.headers.get("strict-transport-security")!, /max-age=/);
  assert.match(r.headers.get("content-security-policy")!, /default-src 'none'/);
  assert.equal(r.headers.get("access-control-allow-origin"), null);
  assert.equal(r.headers.get("server"), null);
  assert.equal(r.headers.get("x-powered-by"), null);
});

test("Origin: absent is fine; present must be on the allow-list (403 otherwise)", async () => {
  const strict = await start();
  const allowed = await start({ allowedOrigins: ["https://client.example"] });
  try {
    const h = modernHeaders("tools/list");
    assert.equal((await post(strict.url, modernBody("tools/list"), h)).status, 200);
    const evil = await post(strict.url, modernBody("tools/list"), { ...h, origin: "https://evil.example" });
    assert.equal(evil.status, 403);
    assert.equal(evil.json.id, null);
    assert.equal((await post(allowed.url, modernBody("tools/list"), { ...h, origin: "https://client.example" })).status, 200);
    assert.equal((await post(allowed.url, modernBody("tools/list"), { ...h, origin: "https://evil.example" })).status, 403);
  } finally {
    await strict.close();
    await allowed.close();
  }
});

test("a body over the cap is refused with 413, whether declared or streamed", async () => {
  const big = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: { pad: "x".repeat(LIMITS.maxBodyBytes) } });
  const declared = await post(url, big, modernHeaders("tools/list"));
  assert.equal(declared.status, 413);
  const status = await new Promise<number>((resolve, reject) => {
    const req = request(url, { method: "POST", headers: { ...modernHeaders("tools/list"), "transfer-encoding": "chunked" } }, (res) => { res.resume(); resolve(res.statusCode!); });
    req.on("error", reject);
    req.write("x".repeat(LIMITS.maxBodyBytes / 2));
    req.write("x".repeat(LIMITS.maxBodyBytes / 2 + 10));
    req.end();
  });
  assert.equal(status, 413);
  const atCap = await post(url, JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: { _meta: { "io.modelcontextprotocol/protocolVersion": MODERN }, pad: "x".repeat(LIMITS.maxBodyBytes - 200) } }), modernHeaders("tools/list"));
  assert.equal(atCap.status, 200, "a body just under the cap is accepted");
});

test("the response byte cap turns an oversized tool result into a clean tool error", async () => {
  const tiny = await start({ limits: { ...OPEN, maxResponseBytes: 300 } });
  try {
    const r = await post(tiny.url, modernBody("tools/call", { name: "get_stats" }), modernHeaders("tools/call", "get_stats"));
    assert.equal(r.status, 200);
    assert.equal(r.json.result.isError, true);
    assert.equal(r.json.result.structuredContent.error.code, "response_too_large");
  } finally {
    await tiny.close();
  }
});

// ---- limits ------------------------------------------------------------------------------------------------------------

test("per-client rate limit: refuses with 429 and Retry-After, then recovers as time passes (injected clock)", async () => {
  let t = 1_000_000;
  const s = await start({ now: () => t, limits: { clientPerMinute: 60, clientBurst: 2, globalPerMinute: 1e6, globalBurst: 1e6, maxInFlight: 100 } });
  try {
    const stats = () => post(s.url, modernBody("tools/call", { name: "get_stats" }), modernHeaders("tools/call", "get_stats"));
    assert.equal((await stats()).status, 200); // a tool call costs 1 in total
    assert.equal((await stats()).status, 200);
    const refused = await stats();
    assert.equal(refused.status, 429);
    assert.equal(refused.json.error, "rate_limited");
    assert.ok(Number(refused.headers.get("retry-after")) >= 1);
    assert.equal(refused.json.retry_after_seconds, Number(refused.headers.get("retry-after")));
    t += 1500;
    assert.equal((await stats()).status, 200, "tokens come back with time");
    t += 3_600_000;
    assert.equal((await stats()).status, 200);
    assert.equal((await stats()).status, 200);
    assert.equal((await stats()).status, 429, "the burst is capped, an hour of idling does not bank more");
  } finally {
    await s.close();
  }
});

test("a tool call costs more than a listing", async () => {
  let t = 1_000_000;
  const s = await start({ now: () => t, limits: { clientPerMinute: 60, clientBurst: 3, globalPerMinute: 1e6, globalBurst: 1e6, maxInFlight: 100 } });
  try {
    let lists = 0;
    while ((await post(s.url, modernBody("tools/list"), modernHeaders("tools/list"))).status === 200) lists++;
    assert.equal(lists, 15, "0.2 per listing: fifteen fit in a burst of 3");
    t += 60_000;
    let calls = 0;
    while ((await post(s.url, modernBody("tools/call", { name: "get_stats" }), modernHeaders("tools/call", "get_stats"))).status === 200) calls++;
    assert.equal(calls, 3, "a call costs 1.0 in total (0.2 up front, 0.8 before it runs): three fit in a burst of 3, a listing fits 15 times");
  } finally {
    await s.close();
  }
});

test("clients are told apart by the proxy-appended address, and forged forwarding headers do not help", async () => {
  let t = 1_000_000;
  const s = await start({ trustProxy: true, now: () => t, limits: { clientPerMinute: 60, clientBurst: 1, globalPerMinute: 1e6, globalBurst: 1e6, maxInFlight: 100 } });
  try {
    const as = (xff: string) => post(s.url, modernBody("tools/call", { name: "get_stats" }), { ...modernHeaders("tools/call", "get_stats"), "x-forwarded-for": xff });
    assert.equal((await as("10.0.0.1")).status, 200);
    assert.equal((await as("10.0.0.1")).status, 429);
    assert.equal((await as("10.0.0.2")).status, 200, "another client has its own bucket");
    assert.equal((await as("203.0.113.9, 10.0.0.1")).status, 429, "an invented leading entry does not make a new client");
    assert.equal((await as("198.51.100.1, 10.0.0.1")).status, 429);
  } finally {
    await s.close();
  }
});

test("a noisy client cannot use up the shared budget: its refused requests cost everyone else nothing", async () => {
  const s = await start({ trustProxy: true, limits: { ...OPEN, clientPerMinute: 1, clientBurst: 2, globalPerMinute: 1, globalBurst: 14 } });
  try {
    const as = (xff: string) => post(s.url, modernBody("tools/list"), { ...modernHeaders("tools/list"), "x-forwarded-for": xff });
    const codes: number[] = [];
    for (let i = 0; i < 200; i++) codes.push((await as("10.9.9.9")).status);
    assert.equal(codes.filter((c) => c === 200).length, 10, "the noisy client got its own burst (2 tokens at 0.2 each = 10 requests) and nothing more; the other 190 cost the shared budget nothing");
    for (const who of ["10.1.1.1", "10.1.1.2", "10.1.1.3"]) assert.equal((await as(who)).status, 200, who);
  } finally {
    await s.close();
  }
});

test("global limit and in-flight limit protect the whole service", async () => {
  const g = await start({ limits: { ...OPEN, globalBurst: 2, globalPerMinute: 1 } });
  try {
    const t = () => post(g.url, modernBody("tools/list"), modernHeaders("tools/list"));
    assert.equal((await t()).status, 200);
    assert.equal((await t()).status, 200);
    const r = await t();
    assert.equal(r.status, 429);
    assert.ok(Number(r.headers.get("retry-after")) >= 1);
  } finally {
    await g.close();
  }

  const f = await start({ limits: { ...OPEN, maxInFlight: 1 } });
  const held = connect(f.port, "127.0.0.1");
  try {
    // A request whose body never arrives holds its slot.
    held.write(`POST /mcp HTTP/1.1\r\nhost: x\r\ncontent-type: application/json\r\ncontent-length: 50\r\n\r\n{`);
    await new Promise((r) => setTimeout(r, 100));
    const r = await post(f.url, modernBody("tools/list"), modernHeaders("tools/list"));
    assert.equal(r.status, 503);
    assert.equal(r.headers.get("retry-after"), "1");
    held.destroy();
    await new Promise((r) => setTimeout(r, 100));
    assert.equal((await post(f.url, modernBody("tools/list"), modernHeaders("tools/list"))).status, 200, "the slot is released when the connection closes");
  } finally {
    held.destroy();
    await f.close();
  }
});

test("a client that never finishes its headers is cut off", async () => {
  const s = await start({ limits: { ...OPEN, headersTimeoutMs: 300, requestTimeoutMs: 600 } });
  const sock = connect(s.port, "127.0.0.1");
  try {
    sock.resume(); // read, so the close is seen
    sock.write("POST /mcp HTTP/1.1\r\nhost: x\r\n"); // never sends the blank line
    const closed = await new Promise<boolean>((resolve) => {
      sock.on("close", () => resolve(true));
      sock.on("error", () => resolve(true));
      setTimeout(() => resolve(false), 5000);
    });
    assert.equal(closed, true);
  } finally {
    sock.destroy();
    await s.close();
  }
});

test("oversized headers are refused", async () => {
  const r = await fetch(url, { method: "POST", headers: { ...modernHeaders("tools/list"), "x-big": "x".repeat(20000) }, body: "{}" }).then((x) => x.status, () => 0);
  assert.ok(r === 431 || r === 400 || r === 0, `status ${r}`);
});

// ---- logging: no personal data ------------------------------------------------------------------------------------------

test("log lines hold only counts, names and codes: no address, header, value or user agent", async () => {
  const s = await start({ trustProxy: true });
  try {
    const secret = { "user-agent": "zzz-agent/9.9 (private)", "x-forwarded-for": "198.51.100.77", authorization: "Bearer zzz-token", cookie: "zzz=1" };
    await post(s.url, modernBody("tools/call", { name: "search_jobs", arguments: { company: "Acme", title_contains: "zzz-needle", city: "zzzville" } }), { ...modernHeaders("tools/call", "search_jobs"), ...secret });
    await post(s.url, modernBody("tools/call", { name: "search_jobs", arguments: { company: "Beta Corp (Labs)", limit: 99 } }), { ...modernHeaders("tools/call", "search_jobs"), "user-agent": secret["user-agent"], "x-forwarded-for": secret["x-forwarded-for"] });
    await post(s.url, "{broken zzz", { ...modernHeaders("tools/list"), "user-agent": secret["user-agent"] });
    await fetch(new URL("/secret-zzz-path?token=zzz", s.url), { method: "POST", headers: { "user-agent": secret["user-agent"] } });
    await post(s.url, modernBody("server/discover"), { ...modernHeaders("server/discover"), "user-agent": secret["user-agent"] });
    await post(s.url, modernBody("tools/list"), { ...modernHeaders("tools/list"), origin: "https://evil.example" });
    await new Promise((r) => setTimeout(r, 50));
    assert.ok(s.logs.length >= 6);
    assert.ok(s.logs.some((l) => l.error === "origin"));
    const allowed = new Set(["ts", "status", "method", "tool", "filters", "count", "bytes", "ms", "error"]);
    for (const line of s.logs) for (const k of Object.keys(line)) assert.ok(allowed.has(k), `unexpected log field ${k}`);
    const text = JSON.stringify(s.logs);
    for (const needle of ["zzz", "198.51.100", "127.0.0.1", "::1", "evil.example", "Acme", "Beta", "needle", "Bearer", "private"]) {
      assert.ok(!text.includes(needle), `log contains ${needle}`);
    }
    const searches = s.logs.filter((l) => l.tool === "search_jobs");
    assert.deepEqual(searches[0]!.filters, ["company", "title_contains", "city"], "filter KEYS only");
    assert.equal(searches[0]!.count, 0);
    assert.equal(searches[1]!.error, "invalid_arguments");
  } finally {
    await s.close();
  }
});
