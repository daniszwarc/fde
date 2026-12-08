// Usage:
//   node src/cli.ts run                       fetch every board in data/companies.json, update the DB
//   node src/cli.ts discover <name|ats:slug>...  find which ATS a company uses, with sample job titles
//   node src/cli.ts detect [Name=]<careers-url>...  read which ATS a company's own careers page uses
//   node src/cli.ts ack <ats> <board>         accept a flagged board's smaller size as the new normal
//   node src/cli.ts build-site [--force]      build the static website from the public copy (see README, "Website")
//   node src/cli.ts sample [--n 60] [--family engineering,fde|all] [--format md|jsonl] [--out file]
//                                             export real descriptions with their tags, to review/tune the ai-dev rule
//
// Env: DB_PATH, COMPANIES_PATH, RAW_DIR, RAW_KEEP_DAYS (default 3, 0 = don't keep), HEALTHCHECK_URL, USER_AGENT,
//      PUBLIC_DB_PATH (read-only copy for the site and MCP server; default data/public/jobs.public.db, empty string = off)
//      build-site: PUBLIC_DB_PATH, SITE_DIR (default data/site), SITE_ASSETS_DIR (default site/assets), HEALTHCHECK_URL

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { parseArgs } from "node:util";
import { openDb, openDbReadOnly } from "./db.ts";
import { detect, formatDetect } from "./detect.ts";
import { discover, formatDiscovery } from "./discover.ts";
import { createHttp } from "./http.ts";
import { formatSummary, pingHealthcheck, pingWith, runAll } from "./run.ts";
import { buildSite, formatBuildSummary } from "./site/build.ts";
import { formatSampleJsonl, formatSampleMarkdown, buildSample } from "./sample.ts";
import { acknowledgeBoard } from "./sync.ts";
import type { Company } from "./types.ts";

const USER_AGENT = process.env.USER_AGENT ?? "ca-ai-jobs/0.1 (contact: dani@daniszwarc.com)";
// Dots are real (Ashby board "mistral.ai"), but a slug may not START with one, so "." and ".." can never reach a URL.
const SLUG_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;
const ATS = new Set(["greenhouse", "lever", "ashby", "workable"]);

export function loadCompanies(path: string): Company[] {
  const data: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (!Array.isArray(data)) throw new Error(`${path}: expected an array`);
  return data.map((c, i) => {
    const bad = (m: string) => new Error(`${path}[${i}]: ${m}`);
    if (typeof c?.name !== "string" || !c.name) throw bad("name must be a non-empty string");
    if (!ATS.has(c.ats)) throw bad(`ats must be one of ${[...ATS].join(", ")}`);
    // Slugs end up inside URLs, so only accept URL-safe characters.
    if (typeof c.slug !== "string" || !SLUG_RE.test(c.slug)) throw bad("slug must match [A-Za-z0-9][A-Za-z0-9_.-]*");
    return { name: c.name, ats: c.ats, slug: c.slug, aiNative: c.aiNative === true };
  });
}

async function main(): Promise<number> {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      samples: { type: "string", default: "5" },
      n: { type: "string", default: "60" },
      family: { type: "string", default: "engineering,fde" },
      format: { type: "string", default: "md" },
      out: { type: "string" },
      "no-guess": { type: "boolean", default: false },
      force: { type: "boolean", default: false },
    },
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
      publishTo: (process.env.PUBLIC_DB_PATH ?? "data/public/jobs.public.db") || undefined,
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

  if (cmd === "detect") {
    if (rest.length === 0) {
      console.error('Usage: detect [Name=]<careers-url> [...]   (e.g. detect "Cohere=https://cohere.com/careers")');
      return 1;
    }
    const results: Parameters<typeof formatDetect>[0] = [];
    for (const arg of rest) {
      const m = /^([^=:/]+)=(.+)$/.exec(arg);
      const label = m ? m[1]!.trim() : null;
      const url = m ? m[2]! : arg;
      results.push({ label, result: await detect(http, url, { guess: values["no-guess"] !== true }) });
    }
    console.log(formatDetect(results));
    return 0;
  }

  if (cmd === "build-site") {
    const ping = process.env.HEALTHCHECK_URL;
    try {
      const result = buildSite({
        publicDb: process.env.PUBLIC_DB_PATH || "data/public/jobs.public.db",
        siteDir: process.env.SITE_DIR ?? "data/site",
        assetsDir: process.env.SITE_ASSETS_DIR ?? "site/assets",
        force: values.force === true,
      });
      const summary = formatBuildSummary(result);
      console.log(summary);
      if (ping) await pingWith(ping, false, summary, USER_AGENT);
      return 0;
    } catch (e) {
      const message = `build-site failed, the live site is unchanged: ${e instanceof Error ? e.message : String(e)}`;
      console.error(message);
      if (ping) await pingWith(ping, true, message, USER_AGENT);
      return 1;
    }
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

  if (cmd === "sample") {
    const format = values.format;
    if (format !== "md" && format !== "jsonl") {
      console.error("--format must be md or jsonl");
      return 1;
    }
    const families = values.family === "all" ? "all" : values.family!.split(",").map((f) => f.trim()).filter(Boolean);
    const db = openDbReadOnly(process.env.DB_PATH ?? "data/jobs.db"); // throws a clear error if the DB needs `run` first
    const res = buildSample(db, { n: Math.max(4, Number(values.n) || 60), families });
    db.close();
    const text =
      format === "md"
        ? formatSampleMarkdown(res, { generatedAt: new Date().toISOString(), families: families === "all" ? "all" : families.join(", ") })
        : formatSampleJsonl(res);
    if (values.out) {
      writeFileSync(values.out, text);
      console.log(`Wrote ${res.rows.length} jobs to ${values.out}`);
      for (const [k, v] of Object.entries(res.counts)) console.log(`  ${k}: ${v.taken}/${v.available}`);
    } else {
      process.stdout.write(text);
    }
    return 0;
  }

  console.error("Usage: cli.ts run | build-site [--force] | discover <names...> | detect <url...> | ack <ats> <board> | sample [--n N] [--family f1,f2|all] [--format md|jsonl] [--out file]");
  return 1;
}

main().then(
  (code) => process.exit(code),
  (e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  },
);
