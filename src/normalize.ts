import { classifyDetailed, repeatedSentences, stripRepeated } from "./classify.ts";
import { matchLocation } from "./location.ts";
import { excerpt } from "./text.ts";
import type { NormalizedJob, PostedAtKind } from "./types.ts";

/** What an adapter extracts from one ATS posting, before Canada filtering and classification. */
export type RawJob = {
  id: string;
  title: string;
  url: string;
  locations: string[];
  countryHint?: string | null;
  remoteHint?: boolean;
  postedAt: string | null;
  postedAtKind: PostedAtKind;
  /** Plain text (HTML already stripped). */
  bodyText: string;
};

export type ParsedBoard = {
  /** Canadian jobs only. */
  jobs: NormalizedJob[];
  /** Everything the board listed, any country. */
  boardTotal: number;
  /** Title + location of every listed job (capped); used by discovery to show samples. */
  all: { title: string; location: string }[];
};

const ALL_CAP = 200;

function isoOrNull(v: unknown): string | null {
  if (typeof v !== "string" && typeof v !== "number") return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

export function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

/** "llm:3,rag:1,anthropic:5", or null when no AI term was counted. */
function formatTerms(terms: Record<string, number>): string | null {
  const parts = Object.entries(terms).map(([k, v]) => `${k}:${v}`);
  return parts.length > 0 ? parts.join(",") : null;
}

export function normalizeBoard(raws: RawJob[], opts: { aiNative: boolean }): ParsedBoard {
  const jobs: NormalizedJob[] = [];
  // Computed over every posting on the board (any country), so a blurb repeated in most of them is spotted.
  // The repeated sentences are left out of the AI-term counts only; the excerpt keeps the full text.
  const repeated = repeatedSentences(raws.map((r) => r.bodyText));
  for (const r of raws) {
    if (!r.id || !r.title) continue;
    const loc = matchLocation(r.locations, r.countryHint);
    if (!loc.canadian) continue;
    const c = classifyDetailed({ title: r.title, body: stripRepeated(r.bodyText, repeated), aiNative: opts.aiNative });
    jobs.push({
      id: r.id,
      title: r.title.trim(),
      location: r.locations.filter(Boolean).join(" | "),
      url: r.url,
      family: c.family,
      category: c.category,
      isIntern: c.isIntern,
      remote: loc.remote || r.remoteHint === true,
      postedAt: isoOrNull(r.postedAt),
      postedAtKind: r.postedAt ? r.postedAtKind : null,
      descriptionExcerpt: r.bodyText ? excerpt(r.bodyText) : null,
      aiMentions: c.signal.mentions,
      aiDistinct: c.signal.distinct,
      aiTerms: formatTerms(c.signal.terms),
      categoryReason: c.reason,
    });
  }
  return {
    jobs,
    boardTotal: raws.length,
    all: raws.slice(0, ALL_CAP).map((r) => ({ title: r.title, location: r.locations.join(" | ") })),
  };
}
