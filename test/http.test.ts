import { test } from "node:test";
import assert from "node:assert/strict";
import { createHttp, HttpError, parseRetryAfter } from "../src/http.ts";

const json = (body: unknown, init?: ResponseInit) => new Response(JSON.stringify(body), init);
const UA = "ca-ai-jobs-test/0 (contact: test@example.invalid)";

test("sends the descriptive User-Agent", async () => {
  let seen: Headers | undefined;
  const http = createHttp({
    userAgent: UA,
    minIntervalMs: 0,
    fetchImpl: async (_u, init) => {
      seen = new Headers(init?.headers);
      return json({ ok: 1 });
    },
  });
  assert.deepEqual(await http.getJson("https://a.example/x"), { ok: 1 });
  assert.equal(seen?.get("user-agent"), UA);
});

test("per-host limiter: same-host requests are spaced, other hosts are not delayed", async () => {
  const stamps: Record<string, number[]> = {};
  const http = createHttp({
    userAgent: UA,
    minIntervalMs: 80,
    fetchImpl: async (u) => {
      const host = new URL(String(u)).host;
      (stamps[host] ??= []).push(performance.now());
      return json({});
    },
  });
  const t0 = performance.now();
  await Promise.all([
    http.getJson("https://a.example/1"), http.getJson("https://a.example/2"), http.getJson("https://a.example/3"),
    http.getJson("https://b.example/1"),
  ]);
  const a = stamps["a.example"]!;
  assert.equal(a.length, 3);
  assert.ok(a[1]! - a[0]! >= 70, `gap ${a[1]! - a[0]!}`);
  assert.ok(a[2]! - a[1]! >= 70, `gap ${a[2]! - a[1]!}`);
  assert.ok(stamps["b.example"]![0]! - t0 < 60, "other host must not wait for a.example's queue");
});

test("429 with Retry-After is retried and then succeeds", async () => {
  let calls = 0;
  const http = createHttp({
    userAgent: UA, minIntervalMs: 0,
    fetchImpl: async () => (++calls === 1 ? new Response("slow down", { status: 429, headers: { "retry-after": "0" } }) : json({ ok: true })),
  });
  assert.deepEqual(await http.getJson("https://a.example/x"), { ok: true });
  assert.equal(calls, 2);
});

test("404 is not retried and surfaces as HttpError(404)", async () => {
  let calls = 0;
  const http = createHttp({ userAgent: UA, minIntervalMs: 0, fetchImpl: async () => (calls++, new Response("", { status: 404 })) });
  await assert.rejects(http.getJson("https://a.example/x"), (e: unknown) => e instanceof HttpError && e.status === 404);
  assert.equal(calls, 1);
});

test("retries are bounded", async () => {
  let calls = 0;
  const http = createHttp({
    userAgent: UA, minIntervalMs: 0, maxRetries: 2, retryBaseMs: 1,
    fetchImpl: async () => (calls++, new Response("", { status: 503 })),
  });
  await assert.rejects(http.getJson("https://a.example/x"), (e: unknown) => e instanceof HttpError && e.status === 503);
  assert.equal(calls, 3);
});

test("network errors are retried, then reported", async () => {
  let calls = 0;
  const http = createHttp({
    userAgent: UA, minIntervalMs: 0, maxRetries: 1, retryBaseMs: 1,
    fetchImpl: async () => { calls++; throw new Error("ECONNRESET"); },
  });
  await assert.rejects(http.getJson("https://a.example/x"), /network error: ECONNRESET/);
  assert.equal(calls, 2);
});

test("parseRetryAfter: seconds, cap, HTTP date, junk", () => {
  assert.equal(parseRetryAfter("5", 0), 5000);
  assert.equal(parseRetryAfter("9999", 0), 60_000);
  assert.equal(parseRetryAfter(new Date(10_000).toUTCString(), 4000), 6000);
  assert.equal(parseRetryAfter("soon", 0), null);
  assert.equal(parseRetryAfter(null, 0), null);
});

// ---- getPage (used by `detect` on URLs we do not control) ------------------------------------------------------

const publicDns = async () => ["93.184.216.34"];
const html = (body: string, init: ResponseInit = {}) =>
  new Response(body, { ...init, headers: { "content-type": "text/html; charset=utf-8", ...(init.headers as object) } });
const redirect = (to: string, status = 302) => new Response(null, { status, headers: { location: to } });

test("getPage: returns the body, final URL and the whole redirect chain; relative redirects work", async () => {
  const seen: string[] = [];
  const http = createHttp({
    userAgent: UA, minIntervalMs: 0, resolver: publicDns,
    fetchImpl: async (u) => {
      const url = String(u);
      seen.push(url);
      if (url === "https://a.example/careers") return redirect("/careers/");
      if (url === "https://a.example/careers/") return redirect("https://jobs.b.example/x", 301);
      return html("<a href='https://jobs.lever.co/acme'>jobs</a>");
    },
  });
  const p = await http.getPage("https://a.example/careers");
  assert.equal(p.status, 200);
  assert.equal(p.url, "https://jobs.b.example/x");
  assert.deepEqual(p.chain, ["https://a.example/careers", "https://a.example/careers/", "https://jobs.b.example/x"]);
  assert.match(p.body, /lever\.co\/acme/);
});

test("getPage: a redirect into private space is refused (SSRF), the request is never made", async () => {
  const requested: string[] = [];
  const http = createHttp({
    userAgent: UA, minIntervalMs: 0,
    resolver: async (h) => (h === "internal.example" ? ["10.1.2.3"] : ["93.184.216.34"]),
    fetchImpl: async (u) => {
      requested.push(String(u));
      return String(u).includes("a.example") ? redirect("https://internal.example/admin") : html("secret");
    },
  });
  await assert.rejects(http.getPage("https://a.example/"), /blocked: internal\.example resolves to a non-public address/);
  assert.deepEqual(requested, ["https://a.example/"]);
});

test("getPage: redirect to the cloud metadata IP or a non-http scheme is refused", async () => {
  for (const target of ["http://169.254.169.254/latest/meta-data/", "file:///etc/passwd", "http://127.0.0.1:8080/"]) {
    const http = createHttp({ userAgent: UA, minIntervalMs: 0, resolver: publicDns, fetchImpl: async () => redirect(target) });
    await assert.rejects(http.getPage("https://a.example/"), /blocked|not a valid/, target);
  }
});

test("getPage: redirect loops stop", async () => {
  const http = createHttp({ userAgent: UA, minIntervalMs: 0, resolver: publicDns, maxRedirects: 3, fetchImpl: async () => redirect("https://a.example/loop") });
  await assert.rejects(http.getPage("https://a.example/loop"), /too many redirects/);
});

test("getPage: the body is capped and flagged as truncated", async () => {
  const http = createHttp({ userAgent: UA, minIntervalMs: 0, resolver: publicDns, maxPageBytes: 1000, fetchImpl: async () => html("x".repeat(50_000)) });
  const p = await http.getPage("https://a.example/");
  assert.equal(p.truncated, true);
  assert.equal(p.body.length, 1000);
});

test("getPage: non-text responses (PDF, images) are not read", async () => {
  const http = createHttp({
    userAgent: UA, minIntervalMs: 0, resolver: publicDns,
    fetchImpl: async () => new Response("%PDF-1.7 ...", { headers: { "content-type": "application/pdf" } }),
  });
  const p = await http.getPage("https://a.example/file.pdf");
  assert.equal(p.body, "");
});

test("getPage: error statuses are returned, not thrown (a 404 page can still be scanned), and the UA is sent", async () => {
  let ua: string | null = null;
  const http = createHttp({
    userAgent: UA, minIntervalMs: 0, resolver: publicDns,
    fetchImpl: async (_u, init) => { ua = new Headers(init?.headers).get("user-agent"); return html("not here", { status: 404 }); },
  });
  const p = await http.getPage("https://a.example/gone");
  assert.equal(p.status, 404);
  assert.equal(ua, UA);
});

test("getPage shares the per-host rate limit with getJson", async () => {
  const stamps: number[] = [];
  const http = createHttp({
    userAgent: UA, minIntervalMs: 80, resolver: publicDns,
    fetchImpl: async (u) => { stamps.push(performance.now()); return String(u).endsWith("/j") ? json({}) : html("ok"); },
  });
  await Promise.all([http.getPage("https://a.example/p"), http.getJson("https://a.example/j"), http.getPage("https://a.example/q")]);
  assert.equal(stamps.length, 3);
  assert.ok(stamps[1]! - stamps[0]! >= 70 && stamps[2]! - stamps[1]! >= 70, `gaps ${stamps[1]! - stamps[0]!}, ${stamps[2]! - stamps[1]!}`);
});
