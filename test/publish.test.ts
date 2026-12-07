import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb, openDbReadOnly, startRun } from "../src/db.ts";
import { publishCopy } from "../src/publish.ts";
import { formatSummary, runAll } from "../src/run.ts";
import { HttpError, type Http } from "../src/http.ts";
import { applyBoardResult } from "../src/sync.ts";
import type { NormalizedJob } from "../src/types.ts";

const job = (id: string): NormalizedJob => ({
  id, title: `Engineer ${id}`, location: "Toronto", url: "u", family: "engineering", category: null, isIntern: false,
  remote: false, postedAt: null, postedAtKind: null, descriptionExcerpt: null,
  aiMentions: 0, aiDistinct: 0, aiTerms: null, categoryReason: "below-threshold",
});
const REF = { ats: "ashby", board: "acme", company: "Acme" } as const;

function tmp<T>(fn: (dir: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), "pub-"));
  try {
    return fn(dir);
  } finally {
    chmodSync(dir, 0o755);
    rmSync(dir, { recursive: true, force: true });
  }
}
async function tmpAsync<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), "pub-"));
  try {
    return await fn(dir);
  } finally {
    chmodSync(dir, 0o755);
    rmSync(dir, { recursive: true, force: true });
  }
}
function seed(path: string, ids: string[]) {
  const db = openDb(path);
  const runId = startRun(db, "2026-12-01T06:00:00.000Z");
  applyBoardResult(db, { runId, now: "2026-12-01T06:00:00.000Z" }, REF, { ok: true, jobs: ids.map(job), boardTotal: ids.length });
  return db;
}

test("publishCopy: standalone copy, not WAL, read-only file, same data, no temp file left", () => {
  tmp((dir) => {
    const db = seed(join(dir, "jobs.db"), ["1", "2", "3"]);
    const dest = join(dir, "public", "jobs.public.db");
    const r = publishCopy(db, dest);
    assert.equal(r.ok, true);
    assert.equal(r.ok && r.jobs, 3);
    assert.deepEqual(readdirSync(join(dir, "public")), ["jobs.public.db"]);
    assert.equal(statSync(dest).mode & 0o222, 0, "copy must not be writable");

    const c = openDbReadOnly(dest);
    assert.equal((c.prepare("PRAGMA journal_mode").get() as any).journal_mode, "delete");
    assert.equal((c.prepare("SELECT COUNT(*) n FROM jobs").get() as any).n, 3);
    c.close();
    db.close();
  });
});

test("publishCopy: replaces the previous copy; a reader holding the old copy keeps a consistent view", () => {
  tmp((dir) => {
    const db = seed(join(dir, "jobs.db"), ["1"]);
    const dest = join(dir, "public", "jobs.public.db");
    publishCopy(db, dest);
    const reader = openDbReadOnly(dest);

    const run2 = startRun(db, "2026-12-02T06:00:00.000Z");
    applyBoardResult(db, { runId: run2, now: "2026-12-02T06:00:00.000Z" }, REF, { ok: true, jobs: [job("1"), job("2")], boardTotal: 2 });
    const r = publishCopy(db, dest);
    assert.equal(r.ok, true);

    assert.equal((reader.prepare("SELECT COUNT(*) n FROM jobs").get() as any).n, 1); // old inode, still intact
    reader.close();
    const fresh = openDbReadOnly(dest);
    assert.equal((fresh.prepare("SELECT COUNT(*) n FROM jobs").get() as any).n, 2);
    fresh.close();
    db.close();
  });
});

test("the copy opens and reads from a directory with no write permission at all (a real read-only mount)", { skip: process.getuid?.() === 0 }, () => {
  tmp((dir) => {
    const db = seed(join(dir, "jobs.db"), ["1", "2"]);
    const pub = join(dir, "public");
    publishCopy(db, join(pub, "jobs.public.db"));
    db.close();
    chmodSync(pub, 0o555); // no one can create -shm/-journal files here
    try {
      const r = openDbReadOnly(join(pub, "jobs.public.db"));
      assert.equal((r.prepare("SELECT COUNT(*) n FROM jobs").get() as any).n, 2);
      assert.throws(() => r.exec("DELETE FROM jobs"), /readonly|read-only|query_only/i);
      r.close();
    } finally {
      chmodSync(pub, 0o755); // so the temp dir can be cleaned up
    }
  });
});

test("publishCopy failure leaves the previous copy untouched and reports the error", () => {
  tmp((dir) => {
    const db = seed(join(dir, "jobs.db"), ["1"]);
    const dest = join(dir, "public", "jobs.public.db");
    assert.equal(publishCopy(db, dest).ok, true);
    const before = statSync(dest).mtimeMs;

    // make the target directory unwritable: the temp file cannot be created
    chmodSync(join(dir, "public"), 0o555);
    const r = publishCopy(db, dest);
    chmodSync(join(dir, "public"), 0o755);
    if (process.getuid?.() !== 0) {
      assert.equal(r.ok, false);
      assert.equal(statSync(dest).mtimeMs, before);
    }
    assert.deepEqual(readdirSync(join(dir, "public")), ["jobs.public.db"]);
    db.close();
  });
});

test("publishCopy: destination parent that is a file is an error, not a crash", () => {
  tmp((dir) => {
    const db = seed(join(dir, "jobs.db"), ["1"]);
    writeFileSync(join(dir, "blocker"), "x");
    const r = publishCopy(db, join(dir, "blocker", "jobs.public.db"));
    assert.equal(r.ok, false);
    db.close();
  });
});

const board = (n: number) => ({ jobs: Array.from({ length: n }, (_, i) => ({ id: `c${i}`, title: "Backend Engineer", jobUrl: "u", isListed: true, location: "Toronto" })) });
const okHttp: Http = { getJson: async () => board(2) };

test("runAll publishes the copy and mentions it in the summary", async () => {
  await tmpAsync(async (dir) => {
    const db = openDb(":memory:");
    const dest = join(dir, "public", "jobs.public.db");
    const s = await runAll({ db, companies: [{ name: "A", ats: "ashby", slug: "a" }], http: okHttp, now: () => "2026-12-01T06:00:00.000Z", publishTo: dest });
    assert.equal(s.publish?.ok, true);
    assert.equal(existsSync(dest), true);
    assert.match(formatSummary(s), /public copy: .*jobs\.public\.db \(2 jobs/);
  });
});

test("a failed publish makes the run fail and is shown at the top of the summary", async () => {
  await tmpAsync(async (dir) => {
    writeFileSync(join(dir, "blocker"), "x");
    const db = openDb(":memory:");
    const s = await runAll({
      db, companies: [{ name: "A", ats: "ashby", slug: "a" }], http: okHttp,
      now: () => "2026-12-01T06:00:00.000Z", publishTo: join(dir, "blocker", "x.db"),
    });
    assert.equal(s.status, "fail");
    assert.ok(formatSummary(s).startsWith("!! PUBLIC COPY FAILED"));
  });
});

test("publishTo omitted: nothing is written and the run is unaffected", async () => {
  const db = openDb(":memory:");
  const s = await runAll({ db, companies: [{ name: "A", ats: "ashby", slug: "a" }], http: okHttp, now: () => "2026-12-01T06:00:00.000Z" });
  assert.equal(s.publish, null);
  assert.equal(s.status, "ok");
});

test("migration: a v1 database is upgraded in place, keeping its rows", () => {
  tmp((dir) => {
    const path = join(dir, "old.db");
    const { MIGRATIONS } = require_migrations();
    const old = new DatabaseSync(path);
    old.exec(MIGRATIONS[0]!);
    old.exec("PRAGMA user_version = 1");
    old.exec(`INSERT INTO jobs (ats, board, id, company, title, location, url, family, category, is_intern, remote,
      first_seen_at, last_seen_at, last_seen_run) VALUES ('ashby','acme','1','Acme','Old row','Toronto','u','engineering',NULL,0,0,'2026-11-01','2026-11-01',1)`);
    old.close();

    const db = openDb(path);
    assert.equal((db.prepare("PRAGMA user_version").get() as any).user_version, MIGRATIONS.length);
    const row = db.prepare("SELECT title, ai_mentions, category_reason FROM jobs").get() as any;
    assert.equal(row.title, "Old row");
    assert.equal(row.ai_mentions, null); // unknown until the next run refreshes it
    assert.equal(row.category_reason, null);
    db.close();
  });
});

test("a database from a newer version of the code is refused rather than corrupted", () => {
  tmp((dir) => {
    const path = join(dir, "future.db");
    const d = new DatabaseSync(path);
    d.exec("PRAGMA user_version = 99");
    d.close();
    assert.throws(() => openDb(path), /newer than this code/);
  });
});

function require_migrations() {
  // imported lazily so the test above reads top-down
  return { MIGRATIONS: migrations };
}
import { MIGRATIONS as migrations } from "../src/db.ts";
