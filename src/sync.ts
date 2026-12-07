import type { DatabaseSync } from "node:sqlite";
import type { BoardRef, BoardResult, NormalizedJob } from "./types.ts";

/** The percent rule only applies once a board has at least this many jobs; below it, small swings are normal. */
export const MIN_BASELINE_FOR_RATIO = 5;
/** Close nothing if a board's job count falls below this fraction of its last accepted count. */
export const MIN_RATIO = 0.5;

export type SyncOutcome = {
  outcome: "ok" | "suspicious" | "error";
  detail: string | null;
  inserted: number;
  updated: number;
  reopened: number;
  closed: number;
};

type BoardRow = {
  last_ok_count: number | null;
  last_ok_total: number | null;
  needs_review: number;
};

/**
 * Decide whether a "successful" response looks too small to trust for closing jobs.
 * Returns a reason string if suspicious, null if fine.
 */
function suspicion(base: BoardRow | undefined, count: number, total: number): string | null {
  if (!base || base.last_ok_count === null || base.last_ok_total === null) return null; // no baseline yet

  if (total === 0 && base.last_ok_total > 0) {
    return `board returned 0 jobs (was ${base.last_ok_total})`;
  }
  if (base.last_ok_total >= MIN_BASELINE_FOR_RATIO && total < base.last_ok_total * MIN_RATIO) {
    return `board total fell from ${base.last_ok_total} to ${total} (< ${MIN_RATIO * 100}%)`;
  }
  if (base.last_ok_count >= MIN_BASELINE_FOR_RATIO && count < base.last_ok_count * MIN_RATIO) {
    return `Canadian jobs fell from ${base.last_ok_count} to ${count} (< ${MIN_RATIO * 100}%)`;
  }
  return null;
}

function inTransaction<T>(db: DatabaseSync, fn: () => T): T {
  db.exec("BEGIN");
  try {
    const out = fn();
    db.exec("COMMIT");
    return out;
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}

/**
 * Apply one board's fetch result for a run. All writes for the board happen in one transaction.
 *
 * - error:       record it, touch no jobs (a failed fetch never closes anything).
 * - ok:          upsert seen jobs (first_seen_at is never overwritten), reopen returning jobs,
 *                close open jobs not seen this run.
 * - suspicious:  like ok, but closing is skipped and the board is flagged for review.
 *                New and still-present jobs are still recorded; only closing is withheld.
 */
export function applyBoardResult(
  db: DatabaseSync,
  ctx: { runId: number; now: string },
  ref: BoardRef,
  result: BoardResult,
): SyncOutcome {
  const { runId, now } = ctx;

  return inTransaction(db, () => {
    db.prepare(
      `INSERT INTO boards (ats, board, company) VALUES (?, ?, ?)
       ON CONFLICT (ats, board) DO UPDATE SET company = excluded.company`,
    ).run(ref.ats, ref.board, ref.company);

    const logRun = (o: SyncOutcome, count: number | null, total: number | null) =>
      db
        .prepare(
          `INSERT INTO board_runs (run_id, ats, board, outcome, detail, job_count, board_total, inserted, updated, reopened, closed)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(runId, ref.ats, ref.board, o.outcome, o.detail, count, total, o.inserted, o.updated, o.reopened, o.closed);

    if (!result.ok) {
      const o: SyncOutcome = { outcome: "error", detail: result.error, inserted: 0, updated: 0, reopened: 0, closed: 0 };
      logRun(o, null, null);
      return o;
    }

    // De-duplicate by id (last one wins) so counts and upserts are consistent.
    const byId = new Map<string, NormalizedJob>();
    for (const j of result.jobs) byId.set(j.id, j);
    const jobs = [...byId.values()];
    const count = jobs.length;
    const total = Math.max(result.boardTotal, count);

    const base = db
      .prepare("SELECT last_ok_count, last_ok_total, needs_review FROM boards WHERE ats = ? AND board = ?")
      .get(ref.ats, ref.board) as BoardRow | undefined;

    const reason = suspicion(base, count, total);

    const find = db.prepare("SELECT closed_at FROM jobs WHERE ats = ? AND board = ? AND id = ?");
    const insert = db.prepare(
      `INSERT INTO jobs (ats, board, id, company, title, location, url, family, category, is_intern, remote,
                         posted_at, posted_at_kind, description_excerpt, ai_mentions, ai_distinct, ai_terms, category_reason,
                         first_seen_at, last_seen_at, last_seen_run)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const update = db.prepare(
      `UPDATE jobs SET company = ?, title = ?, location = ?, url = ?, family = ?, category = ?, is_intern = ?, remote = ?,
                       posted_at = ?, posted_at_kind = ?, description_excerpt = ?,
                       ai_mentions = ?, ai_distinct = ?, ai_terms = ?, category_reason = ?,
                       last_seen_at = ?, last_seen_run = ?,
                       closed_at = NULL, reopen_count = reopen_count + ?
       WHERE ats = ? AND board = ? AND id = ?`,
    );

    let inserted = 0;
    let updated = 0;
    let reopened = 0;
    for (const j of jobs) {
      const existing = find.get(ref.ats, ref.board, j.id) as { closed_at: string | null } | undefined;
      if (!existing) {
        insert.run(
          ref.ats, ref.board, j.id, ref.company, j.title, j.location, j.url, j.family, j.category,
          j.isIntern ? 1 : 0, j.remote ? 1 : 0, j.postedAt, j.postedAtKind, j.descriptionExcerpt,
          j.aiMentions, j.aiDistinct, j.aiTerms, j.categoryReason,
          now, now, runId,
        );
        inserted++;
      } else {
        const wasClosed = existing.closed_at !== null;
        update.run(
          ref.company, j.title, j.location, j.url, j.family, j.category, j.isIntern ? 1 : 0, j.remote ? 1 : 0,
          j.postedAt, j.postedAtKind, j.descriptionExcerpt,
          j.aiMentions, j.aiDistinct, j.aiTerms, j.categoryReason,
          now, runId, wasClosed ? 1 : 0,
          ref.ats, ref.board, j.id,
        );
        if (wasClosed) reopened++;
        else updated++;
      }
    }

    let closed = 0;
    if (reason === null) {
      const r = db
        .prepare(
          `UPDATE jobs SET closed_at = ?
           WHERE ats = ? AND board = ? AND closed_at IS NULL AND last_seen_run != ?`,
        )
        .run(now, ref.ats, ref.board, runId);
      closed = Number(r.changes);
      db.prepare(
        `UPDATE boards SET last_ok_count = ?, last_ok_total = ?, last_ok_at = ?, needs_review = 0, review_reason = NULL
         WHERE ats = ? AND board = ?`,
      ).run(count, total, now, ref.ats, ref.board);
    } else {
      db.prepare("UPDATE boards SET needs_review = 1, review_reason = ? WHERE ats = ? AND board = ?").run(
        reason, ref.ats, ref.board,
      );
    }

    const o: SyncOutcome = {
      outcome: reason === null ? "ok" : "suspicious",
      detail: reason,
      inserted, updated, reopened, closed,
    };
    logRun(o, count, total);
    return o;
  });
}

/**
 * Accept a flagged board's current state as the new normal. Clears the baseline, so the next
 * run closes whatever is genuinely gone. Use after a human has checked the board is really smaller.
 */
export function acknowledgeBoard(db: DatabaseSync, ats: string, board: string): void {
  db.prepare(
    `UPDATE boards SET last_ok_count = NULL, last_ok_total = NULL, needs_review = 0, review_reason = NULL
     WHERE ats = ? AND board = ?`,
  ).run(ats, board);
}
