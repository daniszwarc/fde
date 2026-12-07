import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb, openDbReadOnly, startRun } from "../src/db.ts";
import { applyBoardResult } from "../src/sync.ts";
import type { NormalizedJob } from "../src/types.ts";

const job: NormalizedJob = {
  id: "1", title: "Engineer", location: "Toronto", url: "u", family: "engineering", category: null,
  isIntern: false, remote: false, postedAt: null, postedAtKind: null, descriptionExcerpt: null,
  aiMentions: 0, aiDistinct: 0, aiTerms: null, categoryReason: "below-threshold",
};
const REF = { ats: "ashby", board: "acme", company: "Acme" } as const;

function withTmpDb(fn: (path: string) => void) {
  const dir = mkdtempSync(join(tmpdir(), "db-"));
  try {
    fn(join(dir, "jobs.db"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("read-only connection can read (including lastSeenAt) but every write throws", () => {
  withTmpDb((path) => {
    const w = openDb(path);
    const runId = startRun(w, "2026-12-01T06:00:00.000Z");
    applyBoardResult(w, { runId, now: "2026-12-01T06:00:00.000Z" }, REF, { ok: true, jobs: [job], boardTotal: 1 });
    w.close();

    const r = openDbReadOnly(path);
    const row = r.prepare("SELECT title, first_seen_at, last_seen_at, closed_at FROM jobs").get() as any;
    assert.equal(row.title, "Engineer");
    assert.equal(row.first_seen_at, "2026-12-01T06:00:00.000Z");
    assert.equal(row.last_seen_at, "2026-12-01T06:00:00.000Z");

    const readonly = /readonly|read-only|query_only/i;
    assert.throws(() => r.exec("DELETE FROM jobs"), readonly);
    assert.throws(() => r.exec("UPDATE jobs SET title = 'x'"), readonly);
    assert.throws(() => r.exec("INSERT INTO runs (started_at) VALUES ('x')"), readonly);
    // Turning the pragma off must not make it writable: the connection itself is read-only.
    r.exec("PRAGMA query_only = OFF");
    assert.throws(() => r.exec("DELETE FROM jobs"), /readonly|read-only/i);
    r.close();
  });
});

test("read-only connection works while the writer is still open (a run in progress), and sees new data", () => {
  withTmpDb((path) => {
    const w = openDb(path);
    const run1 = startRun(w, "2026-12-01T06:00:00.000Z");
    applyBoardResult(w, { runId: run1, now: "2026-12-01T06:00:00.000Z" }, REF, { ok: true, jobs: [job], boardTotal: 1 });
    const r = openDbReadOnly(path);
    assert.equal((r.prepare("SELECT COUNT(*) AS n FROM jobs").get() as any).n, 1);

    const run2 = startRun(w, "2026-12-02T06:00:00.000Z");
    applyBoardResult(w, { runId: run2, now: "2026-12-02T06:00:00.000Z" }, REF, {
      ok: true, jobs: [job, { ...job, id: "2" }], boardTotal: 2,
    });
    assert.equal((r.prepare("SELECT COUNT(*) AS n FROM jobs").get() as any).n, 2);
    r.close();
    w.close();
  });
});

test("read-only open fails on a missing file instead of creating one", () => {
  withTmpDb((path) => {
    assert.throws(() => openDbReadOnly(path));
  });
});
