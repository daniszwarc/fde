import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb, startRun } from "../src/db.ts";
import { publishCopy } from "../src/publish.ts";
import { applyBoardResult } from "../src/sync.ts";
import { BuildRefused, buildSite, readSiteData } from "../src/site/build.ts";
import type { Category, Family, NormalizedJob } from "../src/types.ts";

const ASSETS = "site/assets";
const CANARY = "SECRET-DESCRIPTION-CANARY-7741";

function mk(id: string, o: Partial<NormalizedJob> = {}): NormalizedJob {
  return {
    id, title: `Applied AI Engineer ${id}`, location: "Toronto", url: `https://jobs.example.com/acme/${id}`,
    family: "engineering" as Family, category: "ai-engineer" as Category, isIntern: false, remote: false,
    postedAt: "2026-12-01T10:00:00.000Z", postedAtKind: "published",
    descriptionExcerpt: `Description with ${CANARY}`, aiMentions: 9, aiDistinct: 3, aiTerms: "llm:9", categoryReason: "ai-title",
    ...o,
  };
}

/** A temp workspace with a public copy built through the real fetcher code paths. */
function workspace(jobs: NormalizedJob[], when = "2026-12-07T20:36:58.000Z") {
  const dir = mkdtempSync(join(tmpdir(), "site-"));
  const dbPath = join(dir, "jobs.db");
  const db = openDb(dbPath);
  const runId = startRun(db, when);
  applyBoardResult(db, { runId, now: when }, { ats: "ashby", board: "acme", company: "Acme" }, { ok: true, jobs, boardTotal: jobs.length });
  const publicDb = join(dir, "public", "jobs.public.db");
  publishCopy(db, publicDb);
  db.close();
  return { dir, publicDb, siteDir: join(dir, "site"), cleanup: () => { chmodSync(dir, 0o755); rmSync(dir, { recursive: true, force: true }); } };
}
const many = (n: number, o: Partial<NormalizedJob> = {}) => Array.from({ length: n }, (_, i) => mk(String(i + 1), o));
const at = (s: string) => new Date(s);

test("readSiteData reads only site_jobs rows and only displayable columns", () => {
  const w = workspace([
    mk("1"),
    mk("2", { category: null, categoryReason: "below-threshold" }), // not on the site
    mk("3", { family: "other" as Family, category: null }), // not on the site
  ]);
  try {
    const d = readSiteData(w.publicDb);
    assert.deepEqual(d.jobs.map((j) => j.key), ["ashby/acme/1"]);
    assert.equal(d.updatedAt, "2026-12-07T20:36:58.000Z");
    assert.deepEqual(Object.keys(d.jobs[0]!).sort(), ["category", "company", "dateIso", "dateKind", "intern", "key", "location", "remote", "title", "url"]);
  } finally {
    w.cleanup();
  }
});

test("rows with unsafe URLs are dropped and counted, never rendered", () => {
  const w = workspace([mk("1"), mk("2", { url: "javascript:alert(1)" }), mk("3", { url: "http://insecure.example.com/x" })]);
  try {
    const d = readSiteData(w.publicDb);
    assert.equal(d.jobs.length, 1);
    assert.equal(d.dropped, 2);
  } finally {
    w.cleanup();
  }
});

test("date: a real publish date is used; otherwise the day we first saw the job (labelled Added)", () => {
  const w = workspace([mk("1"), mk("2", { postedAt: "2026-12-05T10:00:00.000Z", postedAtKind: "updated" }), mk("3", { postedAt: null, postedAtKind: null })]);
  try {
    const by = Object.fromEntries(readSiteData(w.publicDb).jobs.map((j) => [j.key.split("/")[2], j]));
    assert.deepEqual([by["1"]!.dateKind, by["1"]!.dateIso], ["posted", "2026-12-01T10:00:00.000Z"]);
    assert.equal(by["2"]!.dateKind, "added");
    assert.equal(by["2"]!.dateIso, "2026-12-07T20:36:58.000Z");
    assert.equal(by["3"]!.dateKind, "added");
  } finally {
    w.cleanup();
  }
});

test("a release contains the page, data, assets and no description text anywhere", () => {
  const w = workspace(many(6));
  try {
    const r = buildSite({ publicDb: w.publicDb, siteDir: w.siteDir, assetsDir: ASSETS, now: at("2026-12-08T11:20:00Z") });
    assert.equal(r.jobCount, 6);
    assert.equal(r.releaseId, "20261208T112000Z");
    const cur = join(w.siteDir, "current");
    assert.equal(readlinkSync(cur), join("releases", "20261208T112000Z"), "relative symlink, resolvable inside a container mount");
    for (const f of ["index.html", "jobs.json", "robots.txt", "sitemap.xml", "assets/styles.css", "assets/app.js", "assets/filter.js", "assets/og.png", "assets/favicon.svg", "assets/fonts/newsreader-latin-wght-normal.woff2"]) {
      assert.ok(existsSync(join(cur, f)), f);
    }
    assert.ok(!existsSync(join(cur, "assets", "filter.d.ts")), "type declarations are not shipped");
    // Updated time comes from the data (3:36 p.m. ET on 7 Dec), not from the build clock (8 Dec).
    assert.ok(readFileSync(join(cur, "index.html"), "utf8").includes("7 Dec 2026, 3:36 p.m. ET"));
    const walk = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]));
    for (const f of walk(join(cur))) {
      if (/\.(html|json|txt|xml|css|js|svg)$/.test(f)) assert.ok(!readFileSync(f, "utf8").includes(CANARY), `description text leaked into ${f}`);
    }
    const jobs = JSON.parse(readFileSync(join(cur, "jobs.json"), "utf8"));
    assert.equal(jobs.count, 6);
    assert.deepEqual(Object.keys(jobs.jobs[0]).sort(), ["category", "company", "date", "dateKind", "internship", "location", "remote", "title", "url"]);
  } finally {
    w.cleanup();
  }
});

test("files are world-readable (the web container runs as a different user)", () => {
  const w = workspace(many(6));
  try {
    const old = process.umask(0o077);
    try {
      buildSite({ publicDb: w.publicDb, siteDir: w.siteDir, assetsDir: ASSETS, now: at("2026-12-08T11:20:00Z") });
    } finally {
      process.umask(old);
    }
    const cur = join(w.siteDir, "current");
    assert.equal(statSync(join(cur, "index.html")).mode & 0o777, 0o644);
    assert.equal(statSync(join(cur, "assets")).mode & 0o777, 0o755);
    assert.equal(statSync(join(cur, "assets", "fonts", "newsreader-latin-wght-normal.woff2")).mode & 0o777, 0o644);
    assert.equal(statSync(join(w.siteDir, "releases", "20261208T112000Z")).mode & 0o777, 0o755);
  } finally {
    w.cleanup();
  }
});

test("rebuilding switches `current` atomically and keeps only the newest 8 releases (and the live one)", () => {
  const w = workspace(many(6));
  try {
    for (let i = 0; i < 10; i++) buildSite({ publicDb: w.publicDb, siteDir: w.siteDir, assetsDir: ASSETS, now: at(`2026-12-${String(i + 1).padStart(2, "0")}T06:00:00Z`) });
    assert.deepEqual(
      readdirSync(join(w.siteDir, "releases")).sort(),
      [3, 4, 5, 6, 7, 8, 9, 10].map((d) => `202612${String(d).padStart(2, "0")}T060000Z`),
    );
    assert.equal(readlinkSync(join(w.siteDir, "current")), join("releases", "20261210T060000Z"));
    // Two builds in the same second do not collide.
    const r = buildSite({ publicDb: w.publicDb, siteDir: w.siteDir, assetsDir: ASSETS, now: at("2026-12-10T06:00:00Z") });
    assert.equal(r.releaseId, "20261210T060000Z-1");
  } finally {
    w.cleanup();
  }
});

test("a refused build leaves the live site exactly as it was", () => {
  const good = workspace(many(10));
  const bad = workspace(many(2));
  try {
    buildSite({ publicDb: good.publicDb, siteDir: good.siteDir, assetsDir: ASSETS, now: at("2026-12-08T06:00:00Z") });
    const before = readlinkSync(join(good.siteDir, "current"));
    const html = readFileSync(join(good.siteDir, "current", "index.html"), "utf8");
    // 10 -> 2 jobs is under 50%: refused.
    assert.throws(() => buildSite({ publicDb: bad.publicDb, siteDir: good.siteDir, assetsDir: ASSETS, now: at("2026-12-09T06:00:00Z") }), BuildRefused);
    assert.equal(readlinkSync(join(good.siteDir, "current")), before);
    assert.equal(readFileSync(join(good.siteDir, "current", "index.html"), "utf8"), html);
    assert.deepEqual(readdirSync(join(good.siteDir, "releases")), ["20261208T060000Z"]);
    // The same drop is accepted when deliberately forced.
    const r = buildSite({ publicDb: bad.publicDb, siteDir: good.siteDir, assetsDir: ASSETS, now: at("2026-12-09T06:00:00Z"), force: true });
    assert.equal(r.jobCount, 2);
  } finally {
    good.cleanup();
    bad.cleanup();
  }
});

test("refuses an empty site, a missing or corrupt copy, and missing assets", () => {
  const empty = workspace([mk("1", { category: null })]);
  const w = workspace(many(6));
  try {
    assert.throws(() => buildSite({ publicDb: empty.publicDb, siteDir: empty.siteDir, assetsDir: ASSETS }), /no jobs to show/);
    assert.throws(() => buildSite({ publicDb: join(w.dir, "nope.db"), siteDir: w.siteDir, assetsDir: ASSETS }), BuildRefused);
    writeFileSync(join(w.dir, "garbage.db"), "this is not a database");
    assert.throws(() => buildSite({ publicDb: join(w.dir, "garbage.db"), siteDir: w.siteDir, assetsDir: ASSETS }), BuildRefused);
    assert.throws(() => buildSite({ publicDb: w.publicDb, siteDir: w.siteDir, assetsDir: join(w.dir, "no-assets") }), /assets not found/);
    assert.ok(!existsSync(join(w.siteDir, "current")), "nothing was published");
    const rel = join(w.siteDir, "releases");
    assert.deepEqual(existsSync(rel) ? readdirSync(rel).filter((n) => n.startsWith(".tmp-")) : [], []);
  } finally {
    empty.cleanup();
    w.cleanup();
  }
});

test("refuses to replace a real directory named `current`", () => {
  const w = workspace(many(6));
  try {
    mkdirSync(join(w.siteDir, "current"), { recursive: true });
    assert.throws(() => buildSite({ publicDb: w.publicDb, siteDir: w.siteDir, assetsDir: ASSETS }), /not a symlink/);
    assert.ok(!lstatSync(join(w.siteDir, "current")).isSymbolicLink());
  } finally {
    w.cleanup();
  }
});

test("the build opens the public copy read-only: it cannot modify it", () => {
  const w = workspace(many(6));
  try {
    const before = readFileSync(w.publicDb);
    buildSite({ publicDb: w.publicDb, siteDir: w.siteDir, assetsDir: ASSETS });
    assert.ok(Buffer.compare(before, readFileSync(w.publicDb)) === 0);
    assert.deepEqual(readdirSync(join(w.dir, "public")).sort(), ["jobs.public.db"], "no -journal or -wal files created beside it");
  } finally {
    w.cleanup();
  }
});
