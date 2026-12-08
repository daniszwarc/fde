import type { Category, Family } from "./types.ts";

// All rules are title-first. Body text is only consulted for the weakest signal (ai-dev) and
// never for AI-native companies, where every description mentions LLMs.
//
// Scope today is engineering + fde; `family` is stored for every job so other families can be
// switched on later at read time. `category` (how AI-related) is only set for engineering and fde.

const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

// "deployed engineer" without "forward" is the same role at some companies (Turbopuffer). Checked against every title
// on the 54 boards: it adds no other match.
const FDE = /forward[- ]deployed|\bfde\b|deployment (engineer|strategist)|\bdeployed engineer|customer engineer.*\b(ai|ml)\b/;
const PRODUCT_PROGRAM =
  /\bproduct (manager|owner|lead|director|operations|marketing)\b|\bprogram manager\b|\bproject manager\b|\btechnical program\b|\bhead of product\b|\bchief of staff\b/;
const CUSTOMER_FACING = /\b(sales|solutions?|support|customer(?: success| support)?|pre-?sales|field|implementation)\s+(engineer|developer)/;
// Developer relations is marketing/community work even though the title says "developer".
const DEVREL = /\b(advocates?|evangelists?|devrel)\b|\bdeveloper relations\b/;
const DATA_SCIENCE = /\bdata scientist|\bdecision scientist|\bstatistician/;
// "Applied Scientist" is an engineering role; "Research Scientist" is its own family (decided by the owner).
// If a title says both ("Applied Research Scientist"), applied wins.
const APPLIED_SCIENTIST = /\bapplied\b[^,]*\bscientist/;
const RESEARCH_SCIENTIST = /\bresearch\b[^,]*\bscientist/;
// Role nouns. "engineering" alone is not enough ("Recruiter, Engineering"), see ENGINEERING_LEADERSHIP.
const ENGINEER_NOUN = /\b(engineers?|developers?|programmers?|member of technical staff|mts|swe|sre)\b|\bsoftware (engineering|development)\b/;
const ENGINEERING_LEADERSHIP = /\bengineering\b.*\b(manager|director|head|vp|vice president|lead)\b|\b(manager|director|head|vp|vice president)\b.*\bengineering\b/;
const ENGINEERING_INTERN = /\b(machine learning|ml|ai|software|backend|back-end|frontend|front-end|full[- ]?stack|developer|engineering)\s+(intern|internship|co-?op)\b/;
const NON_TECH_ORG = /\b(recruit\w*|talent|sourc\w*|people|hr|legal|counsel|finance|accounting|payroll|sales|account (executive|manager))\b/;

const INTERN = /\b(intern|internship|co-?op|stagiaire|student|apprentice)\b/;

// Bare "AI"/"IA" is the weakest title signal: on a chip company it names the kind of chip ("AI Accelerator IP").
const AI_BARE = /\b(ai|ia)\b/;
// Every other title signal. A title with any of these is AI work whatever else it says.
const AI_OTHER =
  /\b(ml|mlops|llms?|genai|machine learning|deep learning|nlp|computer vision|prompt|agentic|ai agents?|generative|artificial intelligence|inference)\b|applied scientist/;
const AI_TITLE = new RegExp(`${AI_BARE.source}|${AI_OTHER.source}`);

// Chip and hardware words. With bare "AI" as the only AI signal they mean hardware engineering, not AI engineering.
// Whole words/phrases only. Deliberately not here: "soc" (security operations centre), "firmware", "datacenter".
const HARDWARE_TITLE =
  /\b(chips?|silicon|asics?|fpgas?|rtl|hw|hardware|accelerators?|semiconductors?|vlsi|thermal|physical design|design verification)\b/;
// Words that show the software side of AI hardware (compilers, kernels, runtimes, models). They keep the title tagged.
// ML, LLM and inference are already in AI_OTHER, so they never reach this check.
const AI_SOFTWARE_TITLE = /\b(models?|compilers?|kernels?|runtimes?)\b/;

/** "AI" is the only AI signal in the title, and the title is about chips or hardware. */
const isAiHardwareTitle = (t: string) =>
  AI_BARE.test(t) && !AI_OTHER.test(t) && !AI_SOFTWARE_TITLE.test(t) && HARDWARE_TITLE.test(t);

// Titles that never qualify for the weak AI signals (ai-company / ai-dev).
const WEAK_EXCLUDED =
  /\b(data engineer\w*|analytics engineer\w*|marketing|qa|quality|test(er|ing)?|sdet|support|sales|solutions?|customer|devops|sre|site reliability|systems? reliability|manager|director|head|vp|recruit\w*|network|helpdesk)\b/;
// Security titles are excluded too, unless they are also about agents, AI or safety
// ("Safety and Security for Agents" is AI work; "Security Engineer" is not).
const SECURITY = /\b(security|secops|incident)\b/;
const SECURITY_EXEMPT = /\b(agents?|agentic|ai|ia|safety)\b/;

function weakExcluded(t: string): boolean {
  return WEAK_EXCLUDED.test(t) || (SECURITY.test(t) && !SECURITY_EXEMPT.test(t));
}

// Specific terms only: bare "AI" is in every company's description.
const AI_BODY_TERMS: [name: string, re: RegExp][] = [
  ["llm", /\bllms?\b/g], ["large-language-model", /\blarge language models?\b/g], ["generative-ai", /\bgenerative ai\b/g],
  ["genai", /\bgenai\b/g], ["rag", /\brag\b/g], ["retrieval-augmented", /\bretrieval[- ]augmented\b/g],
  ["prompt-engineering", /\bprompt engineering\b/g], ["ai-agent", /\bai agents?\b/g], ["agentic", /\bagentic\b/g],
  ["langchain", /\blangchain\b/g], ["langgraph", /\blanggraph\b/g], ["llamaindex", /\bllama-?index\b/g], ["openai", /\bopenai\b/g], ["anthropic", /\banthropic\b/g],
  ["foundation-model", /\bfoundation models?\b/g], ["machine-learning", /\bmachine learning\b/g],
];
export const AI_BODY_MIN_MENTIONS = 3;
export const AI_BODY_MIN_DISTINCT = 2;
// "agentic" and "ai agent" also describe how a team WORKS (AI coding agents, agent-driven delivery) or what a
// product secures, so on their own they do not show that the role is AI work. They still count toward the totals,
// but real technology terms (an LLM, RAG, machine learning...) must back them up: either at least
// AI_BODY_MIN_STRONG mentions of them, or at least AI_BODY_ALT_MIN_STRONG mention plus AI_BODY_ALT_MIN_WEAK agent-term
// mentions (a product about AI agents that names one technology, e.g. Okta "Secures AI", an agent framework on LangGraph).
export const AI_BODY_WEAK_TERMS: ReadonlySet<string> = new Set(["agentic", "ai-agent"]);
export const AI_BODY_MIN_STRONG = 2;
export const AI_BODY_ALT_MIN_STRONG = 1;
export const AI_BODY_ALT_MIN_WEAK = 2;

export type AiSignal = {
  /** Counted toward the ai-dev rule. */
  mentions: number;
  distinct: number;
  /** Of `mentions`, those that are not AI_BODY_WEAK_TERMS. */
  strong: number;
  terms: Record<string, number>;
};

/** A board needs at least this many postings before boilerplate can be detected. */
export const MIN_POSTINGS_FOR_BOILERPLATE = 5;
// Sentences shorter than this (after folding) are never treated as boilerplate: short lines repeat by accident.
const MIN_BOILERPLATE_SENTENCE = 40;

const termCounts = (body: string): Record<string, number> => {
  const text = fold(body);
  const out: Record<string, number> = {};
  for (const [name, re] of AI_BODY_TERMS) {
    const n = text.match(re)?.length ?? 0;
    if (n > 0) out[name] = n;
  }
  return out;
};

/** The title-independent body rule: enough mentions, enough distinct terms, and enough real technology terms. */
export function bodyPasses(sig: AiSignal): boolean {
  if (sig.mentions < AI_BODY_MIN_MENTIONS || sig.distinct < AI_BODY_MIN_DISTINCT) return false;
  return sig.strong >= AI_BODY_MIN_STRONG || (sig.strong >= AI_BODY_ALT_MIN_STRONG && sig.mentions - sig.strong >= AI_BODY_ALT_MIN_WEAK);
}

/**
 * The strict form of the body rule (2+ strong mentions, no agent-wording alternative). A title on the weak-exclusion
 * list (data, security, SRE, QA, manager...) only gives way to this, never to the alternative.
 */
export function bodyIsStronglyAi(sig: AiSignal): boolean {
  return sig.mentions >= AI_BODY_MIN_MENTIONS && sig.distinct >= AI_BODY_MIN_DISTINCT && sig.strong >= AI_BODY_MIN_STRONG;
}

export function aiBodySignal(body: string): AiSignal {
  const terms = termCounts(body);
  let mentions = 0;
  let strong = 0;
  for (const [name, n] of Object.entries(terms)) {
    mentions += n;
    if (!AI_BODY_WEAK_TERMS.has(name)) strong += n;
  }
  return { mentions, distinct: Object.keys(terms).length, strong, terms };
}

const sentences = (body: string): string[] => body.split(/(?<=[.!?])\s+|\n+/).map((x) => x.trim()).filter(Boolean);
/** Case, accents, punctuation and spacing do not matter when comparing sentences. */
const sentenceKey = (x: string): string => fold(x).replace(/[^a-z0-9]+/g, " ").trim();

/**
 * Sentences that appear word for word in MORE THAN HALF of a company's current postings ("About us" blurbs, hiring
 * notices) are boilerplate, not evidence about one role. Needs at least MIN_POSTINGS_FOR_BOILERPLATE non-empty
 * postings, otherwise nothing is detected. Compare with stripRepeated.
 */
export function repeatedSentences(bodies: string[]): Set<string> {
  const docs = bodies.filter((b) => b.trim().length > 0);
  if (docs.length < MIN_POSTINGS_FOR_BOILERPLATE) return new Set();
  const seen = new Map<string, number>();
  for (const d of docs) {
    for (const key of new Set(sentences(d).map(sentenceKey).filter((k) => k.length >= MIN_BOILERPLATE_SENTENCE))) {
      seen.set(key, (seen.get(key) ?? 0) + 1);
    }
  }
  return new Set([...seen].filter(([, n]) => n > docs.length / 2).map(([key]) => key));
}

/** The description without its repeated sentences, one sentence per line. Used for the AI-term counts only. */
export function stripRepeated(body: string, repeated: ReadonlySet<string>): string {
  return sentences(body).filter((x) => !repeated.has(sentenceKey(x))).join("\n");
}

export function familyOf(rawTitle: string): Family {
  const t = fold(rawTitle);
  // Program/product management wins over the FDE words: "Technical Program Manager, Forward Deployed Engineering"
  // manages the FDE team, it is not an FDE role.
  if (PRODUCT_PROGRAM.test(t)) return "product-or-program";
  if (FDE.test(t)) return "fde";
  if (CUSTOMER_FACING.test(t) || DEVREL.test(t)) return "other";
  if (DATA_SCIENCE.test(t)) return "data-science";
  if (APPLIED_SCIENTIST.test(t)) return "engineering";
  if (RESEARCH_SCIENTIST.test(t)) return "research";
  if (ENGINEER_NOUN.test(t) || ENGINEERING_INTERN.test(t)) return "engineering";
  if (ENGINEERING_LEADERSHIP.test(t) && !NON_TECH_ORG.test(t)) return "engineering";
  return "other";
}

export type Classification = { family: Family; category: Category; isIntern: boolean };

/** Why a job got its category. Stored with the job so rules can be reviewed and tuned on real data. */
export type Reason =
  | "fde-title"
  | "family-not-in-scope"
  | "ai-title"
  | "ai-hardware-title"
  | "excluded-title"
  | "ai-native-company"
  | "ai-body"
  | "below-threshold";

export type Detailed = Classification & { reason: Reason; signal: AiSignal };

export function classifyDetailed(input: {
  title: string;
  body: string;
  aiNative: boolean;
}): Detailed {
  const t = fold(input.title);
  const family = familyOf(input.title);
  const isIntern = INTERN.test(t);
  const signal = aiBodySignal(input.body);
  const out = (category: Category, reason: Reason): Detailed => ({ family, category, isIntern, reason, signal });

  if (family === "fde") return out("fde", "fde-title");
  if (family !== "engineering") return out(null, "family-not-in-scope");

  if (isAiHardwareTitle(t)) return out(null, "ai-hardware-title");
  if (AI_TITLE.test(t) || APPLIED_SCIENTIST.test(t)) return out("ai-engineer", "ai-title");
  if (weakExcluded(t) && !bodyIsStronglyAi(signal)) return out(null, "excluded-title");
  if (input.aiNative) return out("ai-company", "ai-native-company");

  if (bodyPasses(signal)) return out("ai-dev", "ai-body");
  return out(null, "below-threshold");
}

export function classify(input: { title: string; body: string; aiNative: boolean }): Classification {
  const { family, category, isIntern } = classifyDetailed(input);
  return { family, category, isIntern };
}
