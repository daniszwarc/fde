// The in-memory snapshot the tools filter. It is loaded with ONE fixed statement against the site_jobs view
// (closed jobs, non-site families, `boards`, `board_runs` and `description_excerpt` are never selected), so no SQL is
// ever built from a request. The snapshot is reloaded when the public copy is replaced (inode, mtime or size change).

import { statSync } from "node:fs";
import { openDbReadOnly } from "../db.ts";
import { provincesOf, splitLocations, type ProvinceCode } from "../location.ts";
import { FIELD_MAX } from "./config.ts";
import { cleanOut, fold, safeHttpsUrl } from "./sanitize.ts";

export type McpJob = {
  jobId: string;
  company: string;
  title: string;
  locations: string[];
  provinces: ProvinceCode[];
  remote: boolean;
  internship: boolean;
  category: string;
  categoryReason: string | null;
  /** The date the list sorts by: posted_at when it is a real publish date, else first_seen_at (same rule as the site). */
  dateIso: string;
  dateKind: "posted" | "added";
  firstSeenAt: string;
  lastSeenAt: string;
  url: string;
  // matching keys, precomputed
  companyKey: string;
  titleKey: string;
  locationKeys: string[];
  /** Age at the data's own "updated" time, never the server clock. */
  ageSeconds: number;
  dupKey: string;
};

export type Snapshot = {
  jobs: McpJob[];
  byId: Map<string, McpJob>;
  categories: string[];
  companies: string[];
  /** Same company, title, location set and date: dupKey -> job ids. Only groups of 2 or more. */
  dupGroups: Map<string, string[]>;
  updatedAt: string;
  dropped: number;
};

type Row = {
  ats: string; board: string; id: string; company: string; title: string; location: string; url: string;
  category: string | null; category_reason: string | null; is_intern: number; remote: number;
  posted_at: string | null; posted_at_kind: string | null; first_seen_at: string; last_seen_at: string;
};

const validIso = (v: string | null): v is string => typeof v === "string" && !Number.isNaN(Date.parse(v));
const ATS_RE = /^[a-z]{2,20}$/;
const PART_RE = /^[A-Za-z0-9._-]{1,100}$/;
const CATEGORY_RE = /^[a-z][a-z-]{1,30}$/;
const REASON_RE = /^[a-z][a-z-]{1,40}$/;
const looseKey = (s: string) => fold(s).replace(/[^\p{L}\p{N}]+/gu, " ").trim();

export class StoreUnavailable extends Error {
  constructor() {
    super("job data is not available");
    this.name = "StoreUnavailable";
  }
}

export function loadSnapshot(path: string): Snapshot {
  const db = openDbReadOnly(path);
  try {
    const check = db.prepare("PRAGMA quick_check").get() as { quick_check: string };
    if (check.quick_check !== "ok") throw new Error("public copy failed quick_check");
    const rows = db
      .prepare(
        `SELECT ats, board, id, company, title, location, url, category, category_reason, is_intern, remote,
                posted_at, posted_at_kind, first_seen_at, last_seen_at
         FROM site_jobs`,
      )
      .all() as Row[];
    const updatedAt = (db.prepare("SELECT MAX(last_seen_at) AS m FROM jobs").get() as { m: string | null }).m;
    if (!validIso(updatedAt)) throw new Error("the public copy has no last_seen_at timestamp");
    return buildSnapshot(rows, new Date(updatedAt).toISOString());
  } finally {
    db.close();
  }
}

export function buildSnapshot(rows: Row[], updatedAt: string): Snapshot {
  const jobs: McpJob[] = [];
  let dropped = 0;
  for (const r of rows) {
    const url = safeHttpsUrl(r.url);
    const title = cleanOut(r.title, FIELD_MAX.title);
    const company = cleanOut(r.company, FIELD_MAX.company);
    const published = r.posted_at_kind === "published" && validIso(r.posted_at);
    if (
      !url || url.length > FIELD_MAX.url || !title || !company || !r.category || !CATEGORY_RE.test(r.category) ||
      !ATS_RE.test(r.ats) || !PART_RE.test(r.board) || !PART_RE.test(r.id) ||
      !validIso(r.first_seen_at) || !validIso(r.last_seen_at)
    ) {
      dropped++;
      continue;
    }
    const segments = splitLocations(r.location);
    const locations = segments.map((s) => cleanOut(s, FIELD_MAX.locationSegment)).filter(Boolean).slice(0, FIELD_MAX.locations);
    const dateIso = published ? r.posted_at! : r.first_seen_at;
    const locationKeys = [...new Set(locations.map(looseKey))].sort();
    const companyKey = looseKey(company);
    const titleKey = looseKey(title);
    jobs.push({
      jobId: `${r.ats}:${r.board}:${r.id}`,
      company,
      title,
      locations,
      provinces: provincesOf(segments),
      remote: r.remote === 1,
      internship: r.is_intern === 1,
      category: r.category,
      categoryReason: r.category_reason && REASON_RE.test(r.category_reason) ? r.category_reason : null,
      dateIso,
      dateKind: published ? "posted" : "added",
      firstSeenAt: r.first_seen_at,
      lastSeenAt: r.last_seen_at,
      url,
      companyKey,
      titleKey,
      locationKeys,
      ageSeconds: Math.max(0, Math.floor((Date.parse(updatedAt) - Date.parse(dateIso)) / 1000)),
      dupKey: `${companyKey}|${titleKey}|${locationKeys.join("|")}|${new Date(dateIso).toISOString().slice(0, 10)}`,
    });
  }
  const groups = new Map<string, string[]>();
  for (const j of jobs) groups.set(j.dupKey, [...(groups.get(j.dupKey) ?? []), j.jobId]);
  const dupGroups = new Map([...groups].filter(([, ids]) => ids.length > 1));
  return {
    jobs,
    byId: new Map(jobs.map((j) => [j.jobId, j])),
    categories: [...new Set(jobs.map((j) => j.category))].sort(),
    companies: [...new Set(jobs.map((j) => j.company))].sort((a, b) => a.localeCompare(b, "en")),
    dupGroups,
    updatedAt,
    dropped,
  };
}

/**
 * Holds the current snapshot and swaps it when the public copy is replaced. A new copy that fails to load is
 * ignored (the previous snapshot keeps serving) and is not retried until the file changes again.
 */
export class JobStore {
  readonly path: string;
  #snap: Snapshot | null = null;
  #sig: string | null = null;
  #failedSig: string | null = null;
  reloadFailures = 0;

  constructor(path: string) {
    this.path = path;
  }

  #signature(): string | null {
    try {
      const s = statSync(this.path);
      return `${s.ino}:${s.mtimeMs}:${s.size}`;
    } catch {
      return null;
    }
  }

  /** Call once at start-up: throws if the first load fails. */
  init(): void {
    this.#sig = this.#signature();
    this.#snap = loadSnapshot(this.path);
  }

  current(): Snapshot {
    const sig = this.#signature();
    if (sig !== null && sig !== this.#sig && sig !== this.#failedSig) {
      try {
        this.#snap = loadSnapshot(this.path);
        this.#sig = sig;
        this.#failedSig = null;
      } catch {
        this.#failedSig = sig;
        this.reloadFailures++;
      }
    }
    if (!this.#snap) throw new StoreUnavailable();
    return this.#snap;
  }
}
