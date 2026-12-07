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
