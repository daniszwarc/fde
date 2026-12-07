import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { openDb } from "../src/db.ts";
import { HttpError, type Http } from "../src/http.ts";
import { formatSummary, pingHealthcheck, pruneRaw, runAll } from "../src/run.ts";
import { acknowledgeBoard } from "../src/sync.ts";
import type { Company } from "../src/types.ts";

const ashbyJob = (id: string, location = "Toronto") =>
  ({ id, title: "Backend Engineer", jobUrl: `https://a/${id}`, isListed: true, location, descriptionPlain: "" });
/** An Ashby board with `n` Canadian jobs and `total` jobs overall. */
const board = (n: number, total = n) => ({
  jobs: [
    ...Array.from({ length: n }, (_, i) => ashbyJob(`c${i}`)),
    ...Array.from({ length: Math.max(0, total - n) }, (_, i) => ashbyJob(`us${i}`, "Austin, TX")),
  ],
});

/** Fake network: URL fragment -> body, or an HTTP status number to fail with. */
function fakeHttp(routes: Record<string, unknown>): Http {
  return {
    async getJson(url) {
      const hit = Object.entries(routes).find(([k]) => url.includes(k));
      if (!hit) throw new HttpError(404);
      if (typeof hit[1] === "number") throw new HttpError(hit[1]);
      return hit[1];
    },
  };
}
const A: Company = { name: "Acme", ats: "ashby", slug: "acme" };
const B: Company = { name: "Beta", ats: "ashby", slug: "beta" };
const day = (d: number) => () => `2026-12-0${d}T06:00:00.000Z`;

test("healthy run: status ok, nothing flagged", async () => {
  const db = openDb(":memory:");
  const s = await runAll({ db, companies: [A, B], http: fakeHttp({ acme: board(2), beta: board(1) }), now: day(1) });
  assert.equal(s.status, "ok");
  assert.deepEqual(s.flagged, []);
  assert.equal(s.openJobs, 3);
  assert.match(formatSummary(s), /2 boards \(2 ok, 0 flagged, 0 error\) => OK/);
});

test("a flagged board is listed prominently at the top, with the ack command", async () => {
  const db = openDb(":memory:");
  await runAll({ db, companies: [A], http: fakeHttp({ acme: board(10, 100) }), now: day(1) });
  const s = await runAll({ db, companies: [A], http: fakeHttp({ acme: board(2, 100) }), now: day(2) });
  assert.equal(s.status, "fail");
  assert.equal(s.flagged.length, 1);
  const text = formatSummary(s);
  assert.ok(text.startsWith("!! 1 BOARD(S) FLAGGED FOR REVIEW"), text);
  assert.match(text, /ashby\/acme \(Acme\): Canadian jobs fell from 10 to 2/);
  assert.match(text, /run: ack ashby acme/);
  assert.equal(s.openJobs, 10); // nothing was closed
});

test("a flag from an earlier run stays in later summaries until acknowledged (never goes stale unnoticed)", async () => {
  const db = openDb(":memory:");
  await runAll({ db, companies: [A], http: fakeHttp({ acme: board(10, 100) }), now: day(1) });
  await runAll({ db, companies: [A], http: fakeHttp({ acme: board(2, 100) }), now: day(2) });
  const day3 = await runAll({ db, companies: [A], http: fakeHttp({ acme: board(2, 100) }), now: day(3) });
  assert.equal(day3.flagged.length, 1);
  assert.equal(day3.status, "fail");

  acknowledgeBoard(db, "ashby", "acme");
  const day4 = await runAll({ db, companies: [A], http: fakeHttp({ acme: board(2, 100) }), now: day(4) });
  assert.equal(day4.status, "ok");
  assert.equal(day4.openJobs, 2);
});

test("a board that keeps erroring becomes stale after 48h and fails the run", async () => {
  const db = openDb(":memory:");
  const fleet: Company[] = ["acme", "beta", "gamma", "delta"].map((slug) => ({ name: slug, ats: "ashby", slug }));
  const healthy = { acme: board(1), gamma: board(1), delta: board(1) };
  await runAll({ db, companies: fleet, http: fakeHttp({ ...healthy, beta: board(1) }), now: day(1) });
  const day2 = await runAll({ db, companies: fleet, http: fakeHttp({ ...healthy, beta: 500 }), now: day(2) });
  assert.equal(day2.errors.length, 1);
  assert.equal(day2.stale.length, 0); // 24h: one transient error out of four boards is only a warning
  assert.equal(day2.status, "ok");
  const day4 = await runAll({ db, companies: fleet, http: fakeHttp({ ...healthy, beta: 500 }), now: day(4) });
  assert.equal(day4.stale.length, 1);
  assert.equal(day4.status, "fail");
  assert.match(formatSummary(day4), /STALE/);
});

test("more than 25% of boards erroring in one run fails the run", async () => {
  const db = openDb(":memory:");
  await runAll({ db, companies: [A, B], http: fakeHttp({ acme: board(1), beta: board(1) }), now: day(1) });
  const s = await runAll({ db, companies: [A, B], http: fakeHttp({ acme: board(1), beta: 500 }), now: day(2) });
  assert.equal(s.status, "fail");
});

test("a board that has never worked is reported (e.g. a wrong slug)", async () => {
  const db = openDb(":memory:");
  const s = await runAll({ db, companies: [A], http: fakeHttp({}), now: day(1) });
  assert.equal(s.status, "fail");
  assert.match(formatSummary(s), /never fetched successfully/);
});

test("errors never close jobs", async () => {
  const db = openDb(":memory:");
  await runAll({ db, companies: [A], http: fakeHttp({ acme: board(3) }), now: day(1) });
  const s = await runAll({ db, companies: [A], http: fakeHttp({ acme: 500 }), now: day(2) });
  assert.equal(s.openJobs, 3);
});

test("duplicate company entries are fetched once", async () => {
  const db = openDb(":memory:");
  let calls = 0;
  const http: Http = { getJson: async () => (calls++, board(1)) };
  const s = await runAll({ db, companies: [A, { ...A, name: "Acme again" }], http, now: day(1) });
  assert.equal(calls, 1);
  assert.equal(s.boards.length, 1);
});

test("raw snapshots: written gzipped for ok boards, pruned after keepDays, other folders untouched", async () => {
  const dir = mkdtempSync(join(tmpdir(), "raw-"));
  try {
    for (const d of ["2026-11-20", "2026-12-04", "2026-12-06"]) mkdirSync(join(dir, d));
    mkdirSync(join(dir, "keep-me"));
    const db = openDb(":memory:");
    await runAll({
      db, companies: [A, B], http: fakeHttp({ acme: board(2), beta: 500 }),
      now: () => "2026-12-07T06:00:00.000Z", raw: { dir, keepDays: 3 },
    });
    assert.deepEqual(readdirSync(join(dir, "2026-12-07")), ["ashby-acme.json.gz"]); // beta errored: no file
    const saved = JSON.parse(gunzipSync(readFileSync(join(dir, "2026-12-07", "ashby-acme.json.gz"))).toString());
    assert.equal(saved.jobs.length, 2);
    assert.equal(existsSync(join(dir, "2026-11-20")), false); // older than 3 days
    assert.equal(existsSync(join(dir, "2026-12-04")), true); // exactly 3 days old: kept
    assert.equal(existsSync(join(dir, "keep-me")), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("raw snapshots: keepDays 0 disables writing and pruning", async () => {
  const dir = mkdtempSync(join(tmpdir(), "raw-"));
  try {
    mkdirSync(join(dir, "2020-01-01"));
    const db = openDb(":memory:");
    await runAll({ db, companies: [A], http: fakeHttp({ acme: board(1) }), now: day(1), raw: { dir, keepDays: 0 } });
    assert.deepEqual(readdirSync(dir), ["2020-01-01"]);
    assert.deepEqual(pruneRaw({ dir, keepDays: 0 }, "2026-12-07T00:00:00Z"), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("failure ping: flagged boards go to <url>/fail and the body names them", async () => {
  const db = openDb(":memory:");
  await runAll({ db, companies: [A], http: fakeHttp({ acme: board(10, 100) }), now: day(1) });
  const s = await runAll({ db, companies: [A], http: fakeHttp({ acme: board(2, 100) }), now: day(2) });
  const calls: { url: string; body: string; method: string }[] = [];
  const fakeFetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, body: String(init.body), method: String(init.method) });
    return new Response("ok");
  }) as unknown as typeof fetch;
  await pingHealthcheck("https://hc.example/ping/abc/", s, "ua", fakeFetch);
  assert.equal(calls[0]!.url, "https://hc.example/ping/abc/fail");
  assert.equal(calls[0]!.method, "POST");
  assert.match(calls[0]!.body, /FLAGGED FOR REVIEW/);
  assert.match(calls[0]!.body, /ashby\/acme/);
});

test("success ping goes to the plain URL; a failing ping endpoint does not throw", async () => {
  const db = openDb(":memory:");
  const s = await runAll({ db, companies: [A], http: fakeHttp({ acme: board(1) }), now: day(1) });
  const urls: string[] = [];
  await pingHealthcheck("https://hc.example/ping/abc", s, "ua", (async (u: string) => (urls.push(u), new Response("ok"))) as unknown as typeof fetch);
  assert.deepEqual(urls, ["https://hc.example/ping/abc"]);
  await pingHealthcheck("https://hc.example/x", s, "ua", (async () => { throw new Error("down"); }) as unknown as typeof fetch);
});
