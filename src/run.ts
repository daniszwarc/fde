import type { DatabaseSync } from "node:sqlite";
import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { fetchBoard } from "./adapters/index.ts";
import { finishRun, startRun } from "./db.ts";
import type { Http } from "./http.ts";
import { publishCopy, type PublishResult } from "./publish.ts";
import { applyBoardResult, type SyncOutcome } from "./sync.ts";
import type { BoardRef, Company } from "./types.ts";

/** A board with no successful fetch for this long is "stale", even if nothing is flagged. */
export const STALE_AFTER_MS = 48 * 3600 * 1000;
/** If more than this share of boards error in one run, the run counts as failed. */
export const MAX_ERROR_SHARE = 0.25;

export type BoardReport = SyncOutcome & { ref: BoardRef; count: number | null };
export type ReviewItem = { ats: string; board: string; company: string; reason: string };

export type RunSummary = {
  runId: number;
  startedAt: string;
  boards: BoardReport[];
  /** Every board currently flagged, including ones flagged by earlier runs that nobody has acknowledged. */
  flagged: ReviewItem[];
  /** Boards with no successful fetch for STALE_AFTER_MS. */
  stale: (ReviewItem & { lastOkAt: string | null })[];
  errors: BoardReport[];
  openJobs: number;
  openByFamily: Record<string, number>;
  /** Result of writing the read-only copy; null when publishing is disabled. */
  publish: PublishResult | null;
  status: "ok" | "fail";
};

export type RawStore = { dir: string; keepDays: number };

function saveRaw(store: RawStore, now: string, ref: BoardRef, raw: unknown): void {
  if (store.keepDays <= 0) return;
  const day = join(store.dir, now.slice(0, 10));
  mkdirSync(day, { recursive: true });
  writeFileSync(join(day, `${ref.ats}-${ref.board}.json.gz`), gzipSync(JSON.stringify(raw)));
}

/** Delete raw day-folders older than keepDays. Only touches folders named exactly YYYY-MM-DD. */
export function pruneRaw(store: RawStore, now: string): string[] {
  if (store.keepDays <= 0) return [];
  const cutoff = new Date(now);
  cutoff.setUTCDate(cutoff.getUTCDate() - store.keepDays);
  const cutoffDay = cutoff.toISOString().slice(0, 10);
  let names: string[];
  try {
    names = readdirSync(store.dir);
  } catch {
    return [];
  }
  const removed: string[] = [];
  for (const n of names) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(n) && n < cutoffDay) {
      rmSync(join(store.dir, n), { recursive: true, force: true });
      removed.push(n);
    }
  }
  return removed;
}

export async function runAll(opts: {
  db: DatabaseSync;
  companies: Company[];
  http: Http;
  now?: () => string;
  raw?: RawStore;
  /** Where to write the standalone read-only copy after the run. Omit to skip. */
  publishTo?: string;
}): Promise<RunSummary> {
  const { db, http } = opts;
  const clock = opts.now ?? (() => new Date().toISOString());
  const startedAt = clock();

  // One entry per (ats, slug); first one wins.
  const seen = new Set<string>();
  const companies = opts.companies.filter((c) => {
    const k = `${c.ats}/${c.slug}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });

  const runId = startRun(db, startedAt);

  // Fetches overlap (the limiter spaces them per host); DB writes are synchronous so they never interleave.
  const boards: BoardReport[] = await Promise.all(
    companies.map(async (c) => {
      const ref: BoardRef = { ats: c.ats, board: c.slug, company: c.name };
      const { result, raw } = await fetchBoard(http, c);
      if (result.ok && raw !== undefined && opts.raw) {
        try {
          saveRaw(opts.raw, startedAt, ref, raw);
        } catch (e) {
          console.error(`warning: could not save raw response for ${c.ats}/${c.slug}: ${(e as Error).message}`);
        }
      }
      const outcome = applyBoardResult(db, { runId, now: startedAt }, ref, result);
      return { ...outcome, ref, count: result.ok ? result.jobs.length : null };
    }),
  );

  finishRun(db, runId, clock());
  if (opts.raw) pruneRaw(opts.raw, startedAt);

  const summary = summarise(db, runId, startedAt, companies, boards);
  if (opts.publishTo) {
    summary.publish = publishCopy(db, opts.publishTo);
    if (!summary.publish.ok) summary.status = "fail";
  }
  return summary;
}

function summarise(
  db: DatabaseSync,
  runId: number,
  startedAt: string,
  companies: Company[],
  boards: BoardReport[],
): RunSummary {
  const tracked = new Set(companies.map((c) => `${c.ats}/${c.slug}`));
  const rows = db
    .prepare("SELECT ats, board, company, needs_review, review_reason, last_ok_at FROM boards")
    .all() as { ats: string; board: string; company: string; needs_review: number; review_reason: string | null; last_ok_at: string | null }[];
  const live = rows.filter((r) => tracked.has(`${r.ats}/${r.board}`));

  const flagged: ReviewItem[] = live
    .filter((r) => r.needs_review === 1)
    .map((r) => ({ ats: r.ats, board: r.board, company: r.company, reason: r.review_reason ?? "flagged" }));

  const cutoff = Date.parse(startedAt) - STALE_AFTER_MS;
  const stale = live
    .filter((r) => r.last_ok_at === null || Date.parse(r.last_ok_at) < cutoff)
    .map((r) => ({
      ats: r.ats, board: r.board, company: r.company, lastOkAt: r.last_ok_at,
      reason: r.last_ok_at ? `no successful fetch since ${r.last_ok_at}` : "never fetched successfully",
    }));

  const errors = boards.filter((b) => b.outcome === "error");
  const byFamily = db
    .prepare("SELECT family, COUNT(*) AS n FROM jobs WHERE closed_at IS NULL GROUP BY family")
    .all() as { family: string; n: number }[];
  const openByFamily = Object.fromEntries(byFamily.map((r) => [r.family, Number(r.n)]));
  const openJobs = Object.values(openByFamily).reduce((a, b) => a + b, 0);

  const tooManyErrors = boards.length > 0 && errors.length / boards.length > MAX_ERROR_SHARE;
  const status = flagged.length > 0 || stale.length > 0 || tooManyErrors ? "fail" : "ok";
  return { runId, startedAt, boards, flagged, stale, errors, openJobs, openByFamily, publish: null, status };
}

/** Plain-text report. Anything needing attention comes first so it cannot be missed. */
export function formatSummary(s: RunSummary): string {
  const lines: string[] = [];

  if (s.publish && !s.publish.ok) {
    lines.push(`!! PUBLIC COPY FAILED: the read-only database was NOT refreshed (consumers still see the previous copy)`);
    lines.push(`   ${s.publish.error}`, "");
  }
  if (s.flagged.length > 0) {
    lines.push(`!! ${s.flagged.length} BOARD(S) FLAGGED FOR REVIEW: jobs on these boards are NOT being closed`);
    for (const f of s.flagged) {
      lines.push(`   - ${f.ats}/${f.board} (${f.company}): ${f.reason}`);
      lines.push(`     after checking the board, run: ack ${f.ats} ${f.board}`);
    }
    lines.push("");
  }
  if (s.stale.length > 0) {
    lines.push(`!! ${s.stale.length} BOARD(S) STALE (no successful fetch in 48h)`);
    for (const x of s.stale) lines.push(`   - ${x.ats}/${x.board} (${x.company}): ${x.reason}`);
    lines.push("");
  }
  if (s.errors.length > 0) {
    lines.push(`${s.errors.length} fetch error(s) this run:`);
    for (const e of s.errors) lines.push(`   - ${e.ref.ats}/${e.ref.board} (${e.ref.company}): ${e.detail}`);
    lines.push("");
  }

  const n = (o: string) => s.boards.filter((b) => b.outcome === o).length;
  const sum = (k: "inserted" | "reopened" | "closed") => s.boards.reduce((a, b) => a + b[k], 0);
  lines.push(
    `Run #${s.runId} at ${s.startedAt}: ${s.boards.length} boards (${n("ok")} ok, ${n("suspicious")} flagged, ${n("error")} error) => ${s.status.toUpperCase()}`,
    `  new ${sum("inserted")}, reopened ${sum("reopened")}, closed ${sum("closed")}; open now ${s.openJobs} ` +
      `(${Object.entries(s.openByFamily).map(([k, v]) => `${k} ${v}`).join(", ") || "none"})`,
  );
  if (s.publish?.ok) lines.push(`  public copy: ${s.publish.path} (${s.publish.jobs} jobs, ${Math.round(s.publish.bytes / 1024)} KB)`);
  return lines.join("\n");
}

/** Healthchecks-style ping: POST `body` to the URL, or to URL/fail when `failed`. Never throws; problems only warn. */
export async function pingWith(
  url: string,
  failed: boolean,
  body: string,
  userAgent: string,
  doFetch: typeof fetch = fetch,
): Promise<void> {
  const target = failed ? `${url.replace(/\/+$/, "")}/fail` : url;
  try {
    const res = await doFetch(target, {
      method: "POST",
      headers: { "User-Agent": userAgent, "Content-Type": "text/plain" },
      body: body.slice(0, 10_000),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) console.error(`warning: healthcheck ping returned HTTP ${res.status}`);
  } catch (e) {
    console.error(`warning: healthcheck ping failed: ${(e as Error).message}`);
  }
}

/** Healthchecks-style dead-man's switch: POST the summary to the URL, or to URL/fail when the run failed. */
export async function pingHealthcheck(
  url: string,
  s: RunSummary,
  userAgent: string,
  doFetch: typeof fetch = fetch,
): Promise<void> {
  await pingWith(url, s.status === "fail", formatSummary(s), userAgent, doFetch);
}
