export type Ats = "greenhouse" | "lever" | "ashby" | "workable";

/** "research" = Research Scientist titles. Stored and filterable; whether to show it by default is undecided. */
export type Family = "engineering" | "fde" | "research" | "data-science" | "product-or-program" | "other";

/** How AI-related the role is. null = Canadian job we store but do not consider AI-related. */
export type Category = "fde" | "ai-engineer" | "ai-dev" | "ai-company" | null;

/** Ashby gives a real publish date; Greenhouse gives last-updated. Never use postedAt to mean "new". */
export type PostedAtKind = "published" | "updated" | null;

export type BoardRef = { ats: Ats; board: string; company: string };

/** One entry in data/companies.json. `aiNative`: every description mentions LLMs, so skip the body-keyword check. */
export type Company = { name: string; ats: Ats; slug: string; aiNative?: boolean };

/** One Canadian job, normalised across ATSs. Identity is (ats, board, id). */
export type NormalizedJob = {
  id: string;
  title: string;
  location: string;
  url: string;
  family: Family;
  category: Category;
  isIntern: boolean;
  remote: boolean;
  postedAt: string | null;
  postedAtKind: PostedAtKind;
  /** Plain text, HTML stripped, capped at ingest. Never raw third-party HTML. */
  descriptionExcerpt: string | null;
  /** AI-term counts over the FULL description (the excerpt is capped), kept so the ai-dev rule can be tuned later. */
  aiMentions: number;
  aiDistinct: number;
  /** "llm:3,rag:1" or null. */
  aiTerms: string | null;
  /** Why the category is what it is: see Reason in classify.ts. */
  categoryReason: string;
};

export type BoardResult =
  | {
      ok: true;
      /** Canadian jobs only (what we store). */
      jobs: NormalizedJob[];
      /** Every job the board returned, any country. Lets us tell "API broken" from "no Canadian jobs". */
      boardTotal: number;
    }
  | { ok: false; error: string };
