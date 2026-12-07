import { test } from "node:test";
import assert from "node:assert/strict";
import type { DatabaseSync } from "node:sqlite";
import { openDb, startRun } from "../src/db.ts";
import { acknowledgeBoard, applyBoardResult } from "../src/sync.ts";
import type { BoardRef, NormalizedJob } from "../src/types.ts";

const A: BoardRef = { ats: "ashby", board: "acme", company: "Acme" };
const B: BoardRef = { ats: "ashby", board: "other", company: "Other" };

const job = (id: string, over: Partial<NormalizedJob> = {}): NormalizedJob => ({
  id, title: `Engineer ${id}`, location: "Toronto, ON", url: `https://x/${id}`,
  family: "engineering", category: null, isIntern: false, remote: false,
  postedAt: null, postedAtKind: null, descriptionExcerpt: null,
  aiMentions: 0, aiDistinct: 0, aiTerms: null, categoryReason: "below-threshold", ...over,
});
const ids = (n: number, prefix = "j") => Array.from({ length: n }, (_, i) => job(`${prefix}${i}`));

/** Run one fake daily run for the given boards. `total` defaults to jobs.length. */
function run(db: DatabaseSync, now: string, ref: BoardRef, jobs: NormalizedJob[], total = jobs.length) {
  const runId = startRun(db, now);
  return applyBoardResult(db, { runId, now }, ref, { ok: true, jobs, boardTotal: total });
}
const row = (db: DatabaseSync, id: string, ref = A) =>
  db.prepare("SELECT * FROM jobs WHERE ats = ? AND board = ? AND id = ?").get(ref.ats, ref.board, id) as any;
const board = (db: DatabaseSync, ref = A) =>
  db.prepare("SELECT * FROM boards WHERE ats = ? AND board = ?").get(ref.ats, ref.board) as any;

const D1 = "2026-12-01T06:00:00.000Z";
const D2 = "2026-12-02T06:00:00.000Z";
const D3 = "2026-12-03T06:00:00.000Z";
const D4 = "2026-12-04T06:00:00.000Z";

test("first run inserts jobs with firstSeenAt = lastSeenAt = run time, open", () => {
  const db = openDb(":memory:");
  const o = run(db, D1, A, [job("1")]);
  assert.equal(o.outcome, "ok");
  assert.equal(o.inserted, 1);
  const r = row(db, "1");
  assert.equal(r.first_seen_at, D1);
  assert.equal(r.last_seen_at, D1);
  assert.equal(r.closed_at, null);
});

test("second run keeps firstSeenAt, advances lastSeenAt, refreshes fields", () => {
  const db = openDb(":memory:");
  run(db, D1, A, [job("1")]);
  const o = run(db, D2, A, [job("1", { title: "Renamed" })]);
  assert.equal(o.updated, 1);
  assert.equal(o.inserted, 0);
  const r = row(db, "1");
  assert.equal(r.first_seen_at, D1);
  assert.equal(r.last_seen_at, D2);
  assert.equal(r.title, "Renamed");
});

test("a job missing from an ok run is closed at that run's time", () => {
  const db = openDb(":memory:");
  run(db, D1, A, [job("1"), job("2")]);
  const o = run(db, D2, A, [job("1")]);
  assert.equal(o.closed, 1);
  assert.equal(row(db, "2").closed_at, D2);
  assert.equal(row(db, "2").last_seen_at, D1);
  assert.equal(row(db, "1").closed_at, null);
});

test("an already closed job is not re-closed (closed_at stays the original time)", () => {
  const db = openDb(":memory:");
  run(db, D1, A, [job("1"), job("2")]);
  run(db, D2, A, [job("1")]);
  const o = run(db, D3, A, [job("1")]);
  assert.equal(o.closed, 0);
  assert.equal(row(db, "2").closed_at, D2);
});

test("a closed job that reappears is reopened and keeps its original firstSeenAt", () => {
  const db = openDb(":memory:");
  run(db, D1, A, [job("1"), job("2")]);
  run(db, D2, A, [job("1")]);
  const o = run(db, D3, A, [job("1"), job("2")]);
  assert.equal(o.reopened, 1);
  const r = row(db, "2");
  assert.equal(r.closed_at, null);
  assert.equal(r.first_seen_at, D1);
  assert.equal(r.last_seen_at, D3);
  assert.equal(r.reopen_count, 1);
});

test("a failed fetch records the error and never closes anything", () => {
  const db = openDb(":memory:");
  run(db, D1, A, [job("1")]);
  const runId = startRun(db, D2);
  const o = applyBoardResult(db, { runId, now: D2 }, A, { ok: false, error: "HTTP 500" });
  assert.equal(o.outcome, "error");
  assert.equal(row(db, "1").closed_at, null);
  assert.equal(row(db, "1").last_seen_at, D1);
  const br = db.prepare("SELECT outcome, detail FROM board_runs WHERE run_id = ?").get(runId) as any;
  assert.deepEqual({ ...br }, { outcome: "error", detail: "HTTP 500" });
  assert.equal(board(db).last_ok_at, D1); // baseline untouched
});

test("guard: an empty board response does not close jobs and flags the board", () => {
  const db = openDb(":memory:");
  run(db, D1, A, ids(3));
  const o = run(db, D2, A, [], 0);
  assert.equal(o.outcome, "suspicious");
  assert.equal(o.closed, 0);
  assert.equal(row(db, "j0").closed_at, null);
  assert.equal(board(db).needs_review, 1);
  assert.match(board(db).review_reason, /0 jobs/);
});

test("guard: Canadian jobs dropping under 50% of a >=5 baseline does not close", () => {
  const db = openDb(":memory:");
  run(db, D1, A, ids(10), 100);
  const o = run(db, D2, A, ids(4), 100); // total steady, Canadian 10 -> 4
  assert.equal(o.outcome, "suspicious");
  assert.equal(o.closed, 0);
  assert.equal(row(db, "j9").closed_at, null);
  assert.match(board(db).review_reason, /Canadian jobs fell from 10 to 4/);
});

test("guard: board total dropping under 50% does not close, even if Canadian count looks fine", () => {
  const db = openDb(":memory:");
  run(db, D1, A, ids(2), 200);
  const o = run(db, D2, A, [job("j0")], 50); // total 200 -> 50
  assert.equal(o.outcome, "suspicious");
  assert.equal(row(db, "j1").closed_at, null);
});

test("guard: exactly 50% is accepted (rule is strictly under 50%)", () => {
  const db = openDb(":memory:");
  run(db, D1, A, ids(10));
  const o = run(db, D2, A, ids(5));
  assert.equal(o.outcome, "ok");
  assert.equal(o.closed, 5);
});

test("guard: a suspicious run still records new and surviving jobs, only closing is withheld", () => {
  const db = openDb(":memory:");
  run(db, D1, A, ids(10));
  const o = run(db, D2, A, [...ids(2), job("new")]);
  assert.equal(o.outcome, "suspicious");
  assert.equal(o.inserted, 1);
  assert.equal(row(db, "new").first_seen_at, D2);
  assert.equal(row(db, "j0").last_seen_at, D2);
  assert.equal(row(db, "j9").closed_at, null);
});

test("guard: small boards (<5 baseline) may legitimately shrink, so closing proceeds", () => {
  const db = openDb(":memory:");
  run(db, D1, A, ids(3), 40);
  const o = run(db, D2, A, ids(1), 40);
  assert.equal(o.outcome, "ok");
  assert.equal(o.closed, 2);
});

test("guard: healthy board whose last Canadian job is removed does close it (total > 0)", () => {
  const db = openDb(":memory:");
  run(db, D1, A, ids(1), 40);
  const o = run(db, D2, A, [], 40);
  assert.equal(o.outcome, "ok");
  assert.equal(o.closed, 1);
});

test("guard: first run for a board has no baseline, so it is never suspicious", () => {
  const db = openDb(":memory:");
  assert.equal(run(db, D1, A, [], 0).outcome, "ok");
});

test("guard: the baseline is not lowered by a suspicious run, so it stays flagged until it recovers", () => {
  const db = openDb(":memory:");
  run(db, D1, A, ids(10));
  run(db, D2, A, ids(2));
  const o = run(db, D3, A, ids(2));
  assert.equal(o.outcome, "suspicious");
  assert.equal(board(db).last_ok_count, 10);
  const back = run(db, D4, A, ids(9));
  assert.equal(back.outcome, "ok");
  assert.equal(board(db).needs_review, 0);
  assert.equal(board(db).review_reason, null);
  assert.equal(row(db, "j9").closed_at, D4); // only j9 is actually missing now
});

test("acknowledge: accepts the smaller board, next run closes what is gone", () => {
  const db = openDb(":memory:");
  run(db, D1, A, ids(10));
  run(db, D2, A, ids(2)); // flagged
  acknowledgeBoard(db, A.ats, A.board);
  assert.equal(board(db).needs_review, 0);
  const o = run(db, D3, A, ids(2));
  assert.equal(o.outcome, "ok");
  assert.equal(o.closed, 8);
});

test("boards are isolated: same job id on another board is a different job, closing is per board", () => {
  const db = openDb(":memory:");
  run(db, D1, A, [job("1")]);
  run(db, D1, B, [job("1")]);
  run(db, D2, A, [], 40); // healthy board (total > 0) with no Canadian jobs left
  assert.equal(row(db, "1", A).closed_at, D2);
  assert.equal(row(db, "1", B).closed_at, null);
});

test("duplicate ids in one result collapse to one job", () => {
  const db = openDb(":memory:");
  const o = run(db, D1, A, [job("1", { title: "first" }), job("1", { title: "second" })]);
  assert.equal(o.inserted, 1);
  assert.equal(row(db, "1").title, "second");
});

test("a failure inside the transaction rolls the whole board back", () => {
  const db = openDb(":memory:");
  run(db, D1, A, [job("1")]);
  const runId = startRun(db, D2);
  const bad = { ...job("2"), family: null } as unknown as NormalizedJob; // violates NOT NULL
  assert.throws(() => applyBoardResult(db, { runId, now: D2 }, A, { ok: true, jobs: [job("1"), bad], boardTotal: 2 }));
  assert.equal(row(db, "1").last_seen_at, D1); // the partial update was undone
  assert.equal(row(db, "2"), undefined);
});

test("is_intern, remote and category round-trip", () => {
  const db = openDb(":memory:");
  run(db, D1, A, [job("1", { isIntern: true, remote: true, category: "ai-company", family: "fde" })]);
  const r = row(db, "1");
  assert.equal(r.is_intern, 1);
  assert.equal(r.remote, 1);
  assert.equal(r.category, "ai-company");
  assert.equal(r.family, "fde");
});

test("site_jobs view: open + (engineering or fde) + has a category; ai-company counts; closed and untagged are hidden", () => {
  const db = openDb(":memory:");
  run(db, D1, A, [
    job("tagged", { category: "ai-engineer" }),
    job("company", { category: "ai-company" }),
    job("fde", { family: "fde", category: "fde" }),
    job("untagged", { category: null }),
    job("research", { family: "research", category: "ai-engineer" }),
    job("data", { family: "data-science", category: "ai-engineer" }),
    job("gone", { category: "ai-engineer" }),
  ]);
  run(db, D2, A, [
    job("tagged", { category: "ai-engineer" }), job("company", { category: "ai-company" }),
    job("fde", { family: "fde", category: "fde" }), job("untagged", { category: null }),
    job("research", { family: "research", category: "ai-engineer" }), job("data", { family: "data-science", category: "ai-engineer" }),
  ]);
  const ids = (db.prepare("SELECT id FROM site_jobs ORDER BY id").all() as any[]).map((r) => r.id);
  assert.deepEqual(ids, ["company", "fde", "tagged"]);
});
