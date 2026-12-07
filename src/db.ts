import { DatabaseSync } from "node:sqlite";

/**
 * Ordered migrations; a database's PRAGMA user_version is how many have been applied.
 * Never edit an existing entry, only append.
 */
export const MIGRATIONS: string[] = [
  // v1
  `
CREATE TABLE runs (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  started_at  TEXT NOT NULL,
  finished_at TEXT
);

-- One row per board we track; holds the baseline used by the closing safety guard.
CREATE TABLE boards (
  ats            TEXT NOT NULL,
  board          TEXT NOT NULL,
  company        TEXT NOT NULL,
  last_ok_count  INTEGER,          -- Canadian jobs at last accepted run (null = no baseline)
  last_ok_total  INTEGER,          -- all jobs on the board at last accepted run
  last_ok_at     TEXT,
  needs_review   INTEGER NOT NULL DEFAULT 0,
  review_reason  TEXT,
  PRIMARY KEY (ats, board)
);

CREATE TABLE jobs (
  ats                 TEXT NOT NULL,
  board               TEXT NOT NULL,
  id                  TEXT NOT NULL,
  company             TEXT NOT NULL,
  title               TEXT NOT NULL,
  location            TEXT NOT NULL,
  url                 TEXT NOT NULL,
  family              TEXT NOT NULL,
  category            TEXT,
  is_intern           INTEGER NOT NULL,
  remote              INTEGER NOT NULL,
  posted_at           TEXT,
  posted_at_kind      TEXT,
  description_excerpt TEXT,
  first_seen_at       TEXT NOT NULL,
  last_seen_at        TEXT NOT NULL,
  last_seen_run       INTEGER NOT NULL,
  closed_at           TEXT,             -- null = open
  reopen_count        INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (ats, board, id)
);
CREATE INDEX jobs_open ON jobs (closed_at, family);

CREATE TABLE board_runs (
  run_id       INTEGER NOT NULL REFERENCES runs(id),
  ats          TEXT NOT NULL,
  board        TEXT NOT NULL,
  outcome      TEXT NOT NULL,          -- ok | suspicious | error
  detail       TEXT,
  job_count    INTEGER,
  board_total  INTEGER,
  inserted     INTEGER NOT NULL DEFAULT 0,
  updated      INTEGER NOT NULL DEFAULT 0,
  reopened     INTEGER NOT NULL DEFAULT 0,
  closed       INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (run_id, ats, board)
);
`,
  // v2: keep the AI-term signal and the reason behind each category, so the ai-dev rule can be tuned on real data
  `
ALTER TABLE jobs ADD COLUMN ai_mentions INTEGER;
ALTER TABLE jobs ADD COLUMN ai_distinct INTEGER;
ALTER TABLE jobs ADD COLUMN ai_terms TEXT;
ALTER TABLE jobs ADD COLUMN category_reason TEXT;
`,
  // v3: the default site/MCP rule in one place: open, engineering or FDE, and carrying an AI category
  // (ai-company counts). Interns are included here; consumers hide is_intern = 1 by default.
  `
CREATE VIEW site_jobs AS
  SELECT * FROM jobs
  WHERE closed_at IS NULL AND family IN ('engineering', 'fde') AND category IS NOT NULL;
`,
];

export const SCHEMA_VERSION = MIGRATIONS.length;

export function openDb(path: string): DatabaseSync {
  const db = new DatabaseSync(path);
  db.exec("PRAGMA foreign_keys = ON");
  if (path !== ":memory:") db.exec("PRAGMA journal_mode = WAL");
  const row = db.prepare("PRAGMA user_version").get() as { user_version: number };
  if (row.user_version > SCHEMA_VERSION) {
    throw new Error(`DB schema version ${row.user_version} is newer than this code (${SCHEMA_VERSION})`);
  }
  for (let v = row.user_version; v < SCHEMA_VERSION; v++) {
    db.exec("BEGIN");
    try {
      db.exec(MIGRATIONS[v]!);
      db.exec(`PRAGMA user_version = ${v + 1}`);
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  }
  return db;
}

export function startRun(db: DatabaseSync, now: string): number {
  const r = db.prepare("INSERT INTO runs (started_at) VALUES (?)").run(now);
  return Number(r.lastInsertRowid);
}

export function finishRun(db: DatabaseSync, runId: number, now: string): void {
  db.prepare("UPDATE runs SET finished_at = ? WHERE id = ?").run(now, runId);
}

/**
 * Read-only connection for the future MCP server. Writes throw. Note for deployment: in WAL mode a
 * reader still needs to create the -shm file, so mount the data *directory* writable at the
 * filesystem level and rely on this flag (and query_only) for read-only behaviour.
 */
export function openDbReadOnly(path: string): DatabaseSync {
  const db = new DatabaseSync(path, { readOnly: true });
  db.exec("PRAGMA query_only = ON");
  const row = db.prepare("PRAGMA user_version").get() as { user_version: number };
  if (row.user_version !== SCHEMA_VERSION) {
    db.close();
    throw new Error(`Unsupported DB schema version ${row.user_version} (expected ${SCHEMA_VERSION})`);
  }
  return db;
}
