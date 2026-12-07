import { DatabaseSync } from "node:sqlite";
import { chmodSync, mkdirSync, renameSync, rmSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";

export type PublishResult =
  | { ok: true; path: string; bytes: number; jobs: number }
  | { ok: false; error: string };

/**
 * Write a standalone, consistent copy of the live DB for read-only consumers (the future MCP server).
 *
 * - VACUUM INTO produces a compacted copy in rollback-journal mode (not WAL), so a reader needs no -wal/-shm
 *   files and can sit on a genuinely read-only mount.
 * - It is written to a temp file in the same directory, verified, made 0444, then renamed over the old copy.
 *   Rename is atomic: a reader sees the previous complete copy or the new complete copy, never a partial one.
 * - On any failure the previous copy is left untouched and the error is returned for the run summary.
 *
 * Consumers must mount the DIRECTORY holding the copy, not the file: a bind-mounted single file keeps pointing
 * at the old inode after a rename.
 */
export function publishCopy(db: DatabaseSync, dest: string): PublishResult {
  const tmp = join(dirname(dest), `.${basename(dest)}.tmp`);
  try {
    mkdirSync(dirname(dest), { recursive: true });
    rmSync(tmp, { force: true });
    db.prepare("VACUUM INTO ?").run(tmp);

    const copy = new DatabaseSync(tmp, { readOnly: true });
    let jobs: number;
    try {
      const check = (copy.prepare("PRAGMA integrity_check").get() as { integrity_check: string }).integrity_check;
      if (check !== "ok") throw new Error(`integrity_check failed: ${check}`);
      const mode = (copy.prepare("PRAGMA journal_mode").get() as { journal_mode: string }).journal_mode;
      if (mode === "wal") throw new Error("copy is in WAL mode; it would not work on a read-only mount");
      jobs = Number((copy.prepare("SELECT COUNT(*) AS n FROM jobs").get() as { n: number }).n);
      const src = Number((db.prepare("SELECT COUNT(*) AS n FROM jobs").get() as { n: number }).n);
      if (jobs !== src) throw new Error(`copy has ${jobs} jobs but the source has ${src}`);
    } finally {
      copy.close();
    }

    chmodSync(tmp, 0o444);
    renameSync(tmp, dest);
    return { ok: true, path: dest, bytes: statSync(dest).size, jobs };
  } catch (e) {
    try {
      rmSync(tmp, { force: true });
    } catch {
      // cleanup is best effort; the original error is the one worth reporting
    }
    return { ok: false, error: (e as Error).message };
  }
}
