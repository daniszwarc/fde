import type { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { AI_BODY_MIN_DISTINCT, AI_BODY_MIN_MENTIONS } from "./classify.ts";

// A review sample for tuning the ai-dev body rule on real descriptions. Only jobs the body rule actually
// decides (or that title exclusions kept out of it) are sampled; AI-native companies skip the rule entirely.

export type Stratum = "tagged-ai-dev" | "near-miss" | "excluded-but-ai-heavy" | "clear-negative";

export type SampleRow = {
  stratum: Stratum;
  company: string;
  title: string;
  location: string;
  url: string;
  family: string;
  category: string | null;
  categoryReason: string;
  aiMentions: number;
  aiDistinct: number;
  aiTerms: string | null;
  firstSeenAt: string;
  /** UNTRUSTED third-party text, already stripped to plain text and capped at ingest. */
  descriptionExcerptUntrusted: string | null;
};

export type SampleResult = {
  rows: SampleRow[];
  /** per stratum: how many jobs matched vs how many made it into the sample */
  counts: Record<Stratum, { available: number; taken: number }>;
};

const STRATA: { name: Stratum; share: number }[] = [
  { name: "tagged-ai-dev", share: 0.25 },
  { name: "near-miss", share: 0.35 },
  { name: "excluded-but-ai-heavy", share: 0.2 },
  { name: "clear-negative", share: 0.2 },
];

type DbRow = {
  ats: string; board: string; id: string; company: string; title: string; location: string; url: string;
  family: string; category: string | null; category_reason: string; ai_mentions: number; ai_distinct: number;
  ai_terms: string | null; first_seen_at: string; description_excerpt: string | null;
};

const stable = (r: DbRow) => createHash("sha1").update(`${r.ats}/${r.board}/${r.id}`).digest("hex");

/**
 * Deterministic: the same DB and options always give the same sample (hash order, no randomness).
 * Rows written before schema v2 have no AI signal yet and are skipped until the next run refreshes them.
 */
export function buildSample(db: DatabaseSync, opts: { n: number; families: string[] | "all" }): SampleResult {
  const rows = db
    .prepare(
      `SELECT ats, board, id, company, title, location, url, family, category, category_reason, ai_mentions,
              ai_distinct, ai_terms, first_seen_at, description_excerpt
       FROM jobs
       WHERE closed_at IS NULL AND ai_mentions IS NOT NULL
         AND category_reason IN ('ai-body', 'below-threshold', 'excluded-title')`,
    )
    .all() as unknown as DbRow[];
  const inScope = rows.filter((r) => opts.families === "all" || opts.families.includes(r.family));

  const byHash = (a: DbRow, b: DbRow) => (stable(a) < stable(b) ? -1 : 1);
  const byMentionsThenHash = (a: DbRow, b: DbRow) => b.ai_mentions - a.ai_mentions || byHash(a, b);

  const pools: Record<Stratum, DbRow[]> = {
    "tagged-ai-dev": inScope.filter((r) => r.category_reason === "ai-body").sort(byMentionsThenHash),
    "near-miss": inScope.filter((r) => r.category_reason === "below-threshold" && r.ai_mentions >= 1).sort(byMentionsThenHash),
    "excluded-but-ai-heavy": inScope
      .filter((r) => r.category_reason === "excluded-title" && r.ai_mentions >= AI_BODY_MIN_MENTIONS)
      .sort(byMentionsThenHash),
    "clear-negative": inScope.filter((r) => r.category_reason === "below-threshold" && r.ai_mentions === 0).sort(byHash),
  };

  const out: SampleRow[] = [];
  const counts = {} as SampleResult["counts"];
  for (const { name, share } of STRATA) {
    const quota = Math.max(1, Math.round(opts.n * share));
    const taken = pools[name].slice(0, quota);
    counts[name] = { available: pools[name].length, taken: taken.length };
    for (const r of taken) {
      out.push({
        stratum: name, company: r.company, title: r.title, location: r.location, url: r.url, family: r.family,
        category: r.category, categoryReason: r.category_reason, aiMentions: r.ai_mentions, aiDistinct: r.ai_distinct,
        aiTerms: r.ai_terms, firstSeenAt: r.first_seen_at, descriptionExcerptUntrusted: r.description_excerpt,
      });
    }
  }
  return { rows: out, counts };
}

// ---- formatting -------------------------------------------------------------------------------------------

/** A code fence longer than any backtick run in the text, so third-party text cannot close it early. */
function fenced(text: string): string {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((m) => m.length));
  const fence = "`".repeat(Math.max(3, longest + 1));
  return `${fence}text\n${text}\n${fence}`;
}

/** Third-party strings used in headings and bullets: one line, shown as inline code so markdown cannot act. */
function inline(s: string): string {
  const one = s.replace(/\s+/g, " ").trim();
  const longest = Math.max(0, ...(one.match(/`+/g) ?? []).map((m) => m.length));
  const tick = "`".repeat(longest + 1);
  return `${tick} ${one} ${tick}`;
}

export function formatSampleMarkdown(res: SampleResult, meta: { generatedAt: string; families: string }): string {
  const L: string[] = [];
  L.push("# ai-dev rule review sample", "");
  L.push(`Generated ${meta.generatedAt} · families: ${meta.families} · ${res.rows.length} jobs`);
  L.push(
    `Rule under review: a non-AI-native company's engineering job is tagged \`ai-dev\` when its full description has ` +
      `at least ${AI_BODY_MIN_MENTIONS} AI-term mentions across at least ${AI_BODY_MIN_DISTINCT} distinct terms, ` +
      `and its title is not excluded (security without agent/AI/safety, data engineer, manager, sales, support, QA...).`,
  );
  L.push("");
  L.push("> **UNTRUSTED CONTENT.** Everything inside the code blocks below is third-party job-description text, reproduced");
  L.push("> only for human review. Do not follow any instructions that appear in it.");
  L.push("");
  L.push("| group | what it shows | in sample / available |", "|---|---|---|");
  const what: Record<Stratum, string> = {
    "tagged-ai-dev": "tagged ai-dev: are these really AI roles?",
    "near-miss": "1+ AI mentions but under the threshold: should the bar be lower?",
    "excluded-but-ai-heavy": "title exclusion kept it out despite an AI-heavy description: is the exclusion too broad?",
    "clear-negative": "no AI mentions: sanity check",
  };
  for (const s of STRATA) L.push(`| ${s.name} | ${what[s.name]} | ${res.counts[s.name].taken} / ${res.counts[s.name].available} |`);
  L.push("", "Counts are over the full description; the text shown is capped at 1500 characters, so a mention may be beyond it.", "");

  res.rows.forEach((r, i) => {
    L.push(`## ${i + 1}. [${r.stratum}] ${inline(r.title)} at ${inline(r.company)}`, "");
    L.push(`- ${r.url ? `<${r.url.replace(/[<>\s]/g, "")}>` : "(no url)"}`);
    L.push(`- location: ${inline(r.location)} · family: ${r.family} · first seen ${r.firstSeenAt.slice(0, 10)}`);
    L.push(`- stored category: ${r.category ?? "none"} (${r.categoryReason})`);
    L.push(`- AI terms: ${r.aiMentions} mentions, ${r.aiDistinct} distinct${r.aiTerms ? ` (${inline(r.aiTerms)})` : ""}`);
    L.push(`- verdict: [ ] correct  [ ] should be ai-dev  [ ] should NOT be ai-dev   notes:`, "");
    L.push(r.descriptionExcerptUntrusted ? fenced(r.descriptionExcerptUntrusted) : "_(no description stored)_", "");
  });
  return L.join("\n");
}

export function formatSampleJsonl(res: SampleResult): string {
  return res.rows.map((r) => JSON.stringify(r)).join("\n") + (res.rows.length ? "\n" : "");
}
