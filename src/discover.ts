import { fetchAshby } from "./adapters/ashby.ts";
import { fetchGreenhouse, greenhouseBoardName } from "./adapters/greenhouse.ts";
import { fetchLever } from "./adapters/lever.ts";
import { fetchWorkable } from "./adapters/workable.ts";
import { HttpError, type Http } from "./http.ts";
import type { ParsedBoard } from "./normalize.ts";
import type { Ats } from "./types.ts";

export const ATS_LIST: Ats[] = ["greenhouse", "lever", "ashby", "workable"];

/** Slug guesses from a company name or slug. At most 3, all URL-safe. */
export function slugVariants(input: string): string[] {
  const base = input
    .normalize("NFD").replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  if (!base) return [];
  const words = base.split(" ");
  const out = [words.join(""), words.join("-"), words.join("_")];
  return [...new Set(out)].slice(0, 3);
}

export type Sample = { title: string; location: string };
export type Hit = {
  ats: Ats;
  slug: string;
  /** Greenhouse only: the board's own display name. Compare it to the company you meant. */
  boardName: string | null;
  totalJobs: number;
  canadianJobs: number;
  /** Canadian jobs whose title looks like engineering/FDE (title-only, so a rough guide). */
  canadianEngineeringOrFde: number;
  samples: Sample[];
  sampleSource: "canadian" | "any";
};
export type Miss = { ats: Ats; slug: string; reason: string };
export type DiscoverResult = { query: string; hits: Hit[]; misses: Miss[] };

/** Fetch one specific board and summarise it (counts, sample titles). Throws HttpError(404) when it does not exist. */
export async function probeBoard(http: Http, ats: Ats, slug: string, samples: number): Promise<Hit> {
  const opts = { aiNative: false, withBody: false };
  const { parsed }: { parsed: ParsedBoard } =
    ats === "greenhouse" ? await fetchGreenhouse(http, slug, opts)
    : ats === "lever" ? await fetchLever(http, slug, opts)
    : ats === "workable" ? await fetchWorkable(http, slug, opts)
    : await fetchAshby(http, slug, opts);

  const canadian = parsed.jobs;
  // Engineering/FDE titles first: those are the roles you will be judging the slug by.
  const rank = (j: { family: string }) => (j.family === "engineering" || j.family === "fde" ? 0 : 1);
  const pool = canadian.length > 0
    ? [...canadian].sort((a, b) => rank(a) - rank(b)).map((j) => ({ title: j.title, location: j.location }))
    : parsed.all;
  return {
    ats,
    slug,
    boardName: ats === "greenhouse" ? await greenhouseBoardName(http, slug) : null,
    totalJobs: parsed.boardTotal,
    canadianJobs: canadian.length,
    canadianEngineeringOrFde: canadian.filter((j) => j.family === "engineering" || j.family === "fde").length,
    samples: pool.slice(0, samples),
    sampleSource: canadian.length > 0 ? "canadian" : "any",
  };
}

/** "greenhouse:ada18": an explicit ATS and slug, so no guessing and no variants. */
export function parseExplicit(query: string): { ats: Ats; slug: string } | null {
  const m = /^([a-z]+):([A-Za-z0-9][A-Za-z0-9_.-]*)$/.exec(query.trim());
  return m && (ATS_LIST as string[]).includes(m[1]!) ? { ats: m[1] as Ats, slug: m[2]! } : null;
}

/**
 * Names are tried as slug variants on every ATS, stopping at the first variant that responds per ATS.
 * An explicit "ats:slug" query tries exactly that one board.
 */
export async function discover(http: Http, queries: string[], opts: { samples?: number } = {}): Promise<DiscoverResult[]> {
  const samples = opts.samples ?? 5;
  return Promise.all(
    queries.map(async (query) => {
      const hits: Hit[] = [];
      const misses: Miss[] = [];
      const attempt = async (ats: Ats, slug: string): Promise<boolean> => {
        try {
          hits.push(await probeBoard(http, ats, slug, samples));
          return true;
        } catch (e) {
          const reason = e instanceof HttpError && e.status === 404 ? "not found" : (e as Error).message;
          misses.push({ ats, slug, reason });
          return false;
        }
      };
      const explicit = parseExplicit(query);
      if (explicit) {
        await attempt(explicit.ats, explicit.slug);
      } else {
        await Promise.all(
          ATS_LIST.map(async (ats) => {
            for (const slug of slugVariants(query)) if (await attempt(ats, slug)) return;
          }),
        );
      }
      return { query, hits, misses };
    }),
  );
}

export function formatDiscovery(results: DiscoverResult[]): string {
  const out: string[] = [];
  for (const r of results) {
    out.push(`== ${r.query}`);
    if (r.hits.length === 0) {
      out.push("   no match on Greenhouse, Lever or Ashby (may use Workday, SmartRecruiters or its own site)");
    }
    for (const h of r.hits) {
      out.push(
        `   [${h.ats}] slug "${h.slug}"${h.boardName ? ` · board name: "${h.boardName}"` : ""}` +
          ` · ${h.totalJobs} jobs, ${h.canadianJobs} Canadian (${h.canadianEngineeringOrFde} engineering/FDE by title)`,
      );
      if (h.totalJobs === 0) out.push("      responded but empty: check the slug really is this company");
      else {
        out.push(`      sample titles (${h.sampleSource === "canadian" ? "Canadian jobs" : "no Canadian jobs; any location"}):`);
        for (const s of h.samples) out.push(`        - ${s.title}${s.location ? `  [${s.location}]` : ""}`);
      }
    }
    const errs = r.misses.filter((m) => m.reason !== "not found");
    for (const m of errs) out.push(`   [${m.ats}] "${m.slug}": ${m.reason}`);
    out.push("");
  }
  const entries = results.flatMap((r) =>
    r.hits.filter((h) => h.totalJobs > 0).map((h) => `  { "name": ${JSON.stringify(r.query)}, "ats": "${h.ats}", "slug": "${h.slug}" }`),
  );
  if (entries.length > 0) {
    out.push("Candidate companies.json entries (verify the sample titles above first; add \"aiNative\": true where it applies):");
    out.push(entries.join(",\n"));
  }
  return out.join("\n");
}
