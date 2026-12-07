// Usage:
//   node src/cli.ts run                       fetch every board in data/companies.json, update the DB
//   node src/cli.ts discover <name|slug>...   find which ATS a company uses, with sample job titles
//   node src/cli.ts ack <ats> <board>         accept a flagged board's smaller size as the new normal
//
// Env: DB_PATH, COMPANIES_PATH, RAW_DIR, RAW_KEEP_DAYS (default 3, 0 = don't keep), HEALTHCHECK_URL, USER_AGENT

import { mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { parseArgs } from "node:util";
import { openDb } from "./db.ts";
import { discover, formatDiscovery } from "./discover.ts";
import { createHttp } from "./http.ts";
import { formatSummary, pingHealthcheck, runAll } from "./run.ts";
import { acknowledgeBoard } from "./sync.ts";
import type { Company } from "./types.ts";

const USER_AGENT = process.env.USER_AGENT ?? "ca-ai-jobs/0.1 (contact: dani@daniszwarc.com)";
const ATS = new Set(["greenhouse", "lever", "ashby"]);

export function loadCompanies(path: string): Company[] {
  const data: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (!Array.isArray(data)) throw new Error(`${path}: expected an array`);
  return data.map((c, i) => {
    const bad = (m: string) => new Error(`${path}[${i}]: ${m}`);
    if (typeof c?.name !== "string" || !c.name) throw bad("name must be a non-empty string");
    if (!ATS.has(c.ats)) throw bad(`ats must be one of ${[...ATS].join(", ")}`);
    // Slugs end up inside URLs, so only accept URL-safe characters.
    if (typeof c.slug !== "string" || !/^[A-Za-z0-9_-]+$/.test(c.slug)) throw bad("slug must match [A-Za-z0-9_-]+");
    return { name: c.name, ats: c.ats, slug: c.slug, aiNative: c.aiNative === true };
  });
}

async function main(): Promise<number> {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { samples: { type: "string", default: "5" } },
  });
  const [cmd, ...rest] = positionals;
  const http = createHttp({ userAgent: USER_AGENT });

  if (cmd === "run") {
    const dbPath = process.env.DB_PATH ?? "data/jobs.db";
    mkdirSync(dirname(dbPath), { recursive: true });
    const db = openDb(dbPath);
    const companies = loadCompanies(process.env.COMPANIES_PATH ?? "data/companies.json");
    const keepDays = Number(process.env.RAW_KEEP_DAYS ?? "3");
    const summary = await runAll({
      db,
      companies,
      http,
      raw: { dir: process.env.RAW_DIR ?? "data/raw", keepDays: Number.isFinite(keepDays) ? keepDays : 3 },
    });
    console.log(formatSummary(summary));
    if (process.env.HEALTHCHECK_URL) await pingHealthcheck(process.env.HEALTHCHECK_URL, summary, USER_AGENT);
    db.close();
    return summary.status === "ok" ? 0 : 2;
  }

  if (cmd === "discover") {
    if (rest.length === 0) {
      console.error("Usage: discover <company name or slug> [...]");
      return 1;
    }
    const results = await discover(http, rest, { samples: Math.max(1, Number(values.samples) || 5) });
    console.log(formatDiscovery(results));
    return 0;
  }

  if (cmd === "ack") {
    const [ats, board] = rest;
    if (!ats || !board) {
      console.error("Usage: ack <ats> <board>");
      return 1;
    }
    const db = openDb(process.env.DB_PATH ?? "data/jobs.db");
    acknowledgeBoard(db, ats, board);
    db.close();
    console.log(`Acknowledged ${ats}/${board}: the next run closes any jobs that are genuinely gone.`);
    return 0;
  }

  console.error("Usage: cli.ts run | discover <names...> | ack <ats> <board>");
  return 1;
}

main().then(
  (code) => process.exit(code),
  (e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  },
);
