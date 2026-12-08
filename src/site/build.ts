import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { openDbReadOnly } from "../db.ts";
import { BUILD } from "./config.ts";
import { cleanText, safeHttpsUrl } from "./escape.ts";
import { formatDateTime, isoDate } from "./format.ts";
import { CATEGORY_ORDER, renderIndex, renderRobots, renderSitemap, type SiteCategory, type SiteJob } from "./render.ts";
import { strings } from "./strings.en.ts";

// build-site: public copy (read-only) -> static release directory -> atomic switch of the `current` symlink.
// The live site is only ever replaced by a release that passed every check, so a bad day of data never
// takes the site down: the previous release keeps being served.

/** Why a build was refused. The live site is untouched. */
export class BuildRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BuildRefused";
  }
}

export type SiteData = { jobs: SiteJob[]; updatedAt: string; dropped: number };

type Row = {
  ats: string;
  board: string;
  id: string;
  company: string;
  title: string;
  location: string;
  url: string;
  category: string | null;
  is_intern: number;
  remote: number;
  posted_at: string | null;
  posted_at_kind: string | null;
  first_seen_at: string;
};

const isCategory = (c: string | null): c is SiteCategory => (CATEGORY_ORDER as readonly string[]).includes(c ?? "");
const validIso = (v: string | null): v is string => typeof v === "string" && !Number.isNaN(Date.parse(v));

/**
 * Reads ONLY the columns the site shows. `description_excerpt` and the tuning columns are never selected,
 * so third-party description text cannot reach the output. Rows that fail validation are dropped and counted.
 */
export function readSiteData(publicDbPath: string): SiteData {
  let db;
  try {
    db = openDbReadOnly(publicDbPath);
  } catch (e) {
    throw new BuildRefused(`cannot open the public copy at ${publicDbPath}: ${(e as Error).message}`);
  }
  try {
    const check = db.prepare("PRAGMA quick_check").get() as { quick_check: string };
    if (check.quick_check !== "ok") throw new BuildRefused(`public copy failed quick_check: ${check.quick_check}`);
    const rows = db
      .prepare(
        `SELECT ats, board, id, company, title, location, url, category, is_intern, remote,
                posted_at, posted_at_kind, first_seen_at
         FROM site_jobs`,
      )
      .all() as Row[];
    const seen = (db.prepare("SELECT MAX(last_seen_at) AS m FROM jobs").get() as { m: string | null }).m;
    if (!validIso(seen)) throw new BuildRefused("the public copy has no last_seen_at timestamp");

    const jobs: SiteJob[] = [];
    let dropped = 0;
    for (const r of rows) {
      const url = safeHttpsUrl(r.url);
      const title = cleanText(r.title);
      const company = cleanText(r.company);
      if (!url || !title || !company || !isCategory(r.category) || !validIso(r.first_seen_at)) {
        dropped++;
        continue;
      }
      const published = r.posted_at_kind === "published" && validIso(r.posted_at);
      jobs.push({
        key: `${r.ats}/${r.board}/${r.id}`,
        company,
        title,
        location: r.location,
        url,
        category: r.category,
        remote: r.remote === 1,
        intern: r.is_intern === 1,
        dateIso: published ? r.posted_at! : r.first_seen_at,
        dateKind: published ? "posted" : "added",
      });
    }
    return { jobs, updatedAt: seen, dropped };
  } finally {
    db.close();
  }
}

// ---- release directory -----------------------------------------------------------------------------------

const RELEASE_RE = /^\d{8}T\d{6}Z(?:-\d+)?$/;

// The web container runs as a different user from this one, so everything is made world-readable on purpose.
function writeFile(path: string, data: string): void {
  writeFileSync(path, data, { mode: 0o644 });
  chmodSync(path, 0o644);
}
function makeDir(path: string): void {
  mkdirSync(path, { recursive: true, mode: 0o755 });
  chmodSync(path, 0o755);
}
function copyTree(from: string, to: string): void {
  makeDir(to);
  for (const e of readdirSync(from, { withFileTypes: true })) {
    if (e.isDirectory()) copyTree(join(from, e.name), join(to, e.name));
    else if (e.isFile() && !e.name.endsWith(".d.ts")) {
      copyFileSync(join(from, e.name), join(to, e.name));
      chmodSync(join(to, e.name), 0o644);
    }
  }
}

function stamp(d: Date): string {
  return d.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
}

/** Job count of the release `current` points to, or null when there is none (or it cannot be read). */
function liveCount(siteDir: string): number | null {
  try {
    const j = JSON.parse(readFileSync(join(siteDir, "current", "jobs.json"), "utf8")) as { count?: unknown };
    return typeof j.count === "number" ? j.count : null;
  } catch {
    return null;
  }
}

export type BuildOptions = {
  publicDb: string;
  siteDir: string;
  assetsDir: string;
  /** Injected for tests. Only used to name the release, never shown on the page. */
  now?: Date;
  /** Skip the "fewer jobs than before" guard (a deliberate, reviewed drop). */
  force?: boolean;
};

export type BuildResult = {
  releaseId: string;
  jobCount: number;
  companyCount: number;
  updatedAt: string;
  dropped: number;
  previousCount: number | null;
};

export function buildSite(opts: BuildOptions): BuildResult {
  const data = readSiteData(opts.publicDb);
  const count = data.jobs.length;
  if (count === 0) throw new BuildRefused("the public copy has no jobs to show (refusing to publish an empty site)");

  const previous = liveCount(opts.siteDir);
  if (
    !opts.force &&
    previous !== null &&
    previous >= BUILD.minBaseline &&
    count < previous * BUILD.minShareOfPrevious
  ) {
    throw new BuildRefused(
      `the job count fell from ${previous} to ${count} (under ${BUILD.minShareOfPrevious * 100}%); ` +
        `the live site is unchanged. If this is real, rebuild with --force.`,
    );
  }
  if (!existsSync(join(opts.assetsDir, "styles.css")) || !existsSync(join(opts.assetsDir, "app.js"))) {
    throw new BuildRefused(`site assets not found in ${opts.assetsDir}`);
  }

  const companies = new Set(data.jobs.map((j) => j.company));
  const releases = join(opts.siteDir, "releases");
  makeDir(releases);
  makeDir(opts.siteDir);

  let releaseId = stamp(opts.now ?? new Date());
  for (let n = 1; existsSync(join(releases, releaseId)); n++) releaseId = `${stamp(opts.now ?? new Date())}-${n}`;

  // Build next to the final location, then rename: a half-written release is never visible.
  const work = join(releases, `.tmp-${releaseId}`);
  rmSync(work, { recursive: true, force: true });
  makeDir(work);
  try {
    writeFile(join(work, "index.html"), renderIndex({ jobs: data.jobs, updatedAt: data.updatedAt }));
    writeFile(join(work, "robots.txt"), renderRobots());
    writeFile(join(work, "sitemap.xml"), renderSitemap(isoDate(data.updatedAt)));
    const companies = new Set(data.jobs.map((j) => j.company));
    writeFile(
      join(work, "jobs.json"),
      JSON.stringify(
        {
          updatedAt: data.updatedAt,
          count,
          jobs: data.jobs.map((j) => ({
            company: j.company,
            title: j.title,
            location: cleanText(j.location),
            url: j.url,
            category: j.category,
            remote: j.remote,
            internship: j.intern,
            date: j.dateIso,
            dateKind: j.dateKind,
          })),
        },
        null,
        1,
      ) + "\n",
    );
    copyTree(opts.assetsDir, join(work, "assets"));
    renameSync(work, join(releases, releaseId));
  } catch (e) {
    rmSync(work, { recursive: true, force: true });
    throw e;
  }

  // Switch: build a new symlink beside `current`, then rename it over `current` (atomic on POSIX).
  const link = join(opts.siteDir, "current");
  if (existsSync(link) && !lstatSync(link).isSymbolicLink()) {
    throw new BuildRefused(`${link} exists and is not a symlink; refusing to replace it`);
  }
  const tmpLink = join(opts.siteDir, `.current-${releaseId}`);
  rmSync(tmpLink, { force: true });
  symlinkSync(join("releases", releaseId), tmpLink); // relative, so it resolves inside the container's mount
  renameSync(tmpLink, link);

  pruneReleases(opts.siteDir);
  return {
    releaseId,
    jobCount: count,
    companyCount: companies.size,
    updatedAt: data.updatedAt,
    dropped: data.dropped,
    previousCount: previous,
  };
}

/** Keep the newest BUILD.keepReleases releases (and always the live one); remove stale temp directories. */
export function pruneReleases(siteDir: string): void {
  const releases = join(siteDir, "releases");
  let live = "";
  try {
    live = readlinkSync(join(siteDir, "current")).split("/").pop() ?? "";
  } catch {
    /* no live release yet */
  }
  const names = readdirSync(releases);
  for (const n of names) if (n.startsWith(".tmp-")) rmSync(join(releases, n), { recursive: true, force: true });
  const ids = names.filter((n) => RELEASE_RE.test(n)).sort().reverse();
  for (const id of ids.slice(BUILD.keepReleases)) {
    if (id !== live) rmSync(join(releases, id), { recursive: true, force: true });
  }
}

export function formatBuildSummary(r: BuildResult): string {
  return (
    `Built site release ${r.releaseId}: ${r.jobCount} jobs, ${r.companyCount} companies, ` +
    `data updated ${formatDateTime(r.updatedAt, strings)}` +
    (r.previousCount !== null ? ` (previous release: ${r.previousCount} jobs)` : " (first release)") +
    (r.dropped > 0 ? `\n  warning: ${r.dropped} rows were not shown because they failed validation (bad URL or category)` : "")
  );
}
