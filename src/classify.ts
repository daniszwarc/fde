import type { Category, Family } from "./types.ts";

// All rules are title-first. Body text is only consulted for the weakest signal (ai-dev) and
// never for AI-native companies, where every description mentions LLMs.
//
// Scope today is engineering + fde; `family` is stored for every job so other families can be
// switched on later at read time. `category` (how AI-related) is only set for engineering and fde.

const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

const FDE = /forward[- ]deployed|\bfde\b|deployment (engineer|strategist)|customer engineer.*\b(ai|ml)\b/;
const PRODUCT_PROGRAM =
  /\bproduct (manager|owner|lead|director|operations|marketing)\b|\bprogram manager\b|\bproject manager\b|\btechnical program\b|\bhead of product\b|\bchief of staff\b/;
const CUSTOMER_FACING = /\b(sales|solutions?|support|customer(?: success| support)?|pre-?sales|field|implementation)\s+(engineer|developer)/;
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

const AI_TITLE =
  /\b(ai|ia|ml|mlops|llms?|genai|machine learning|deep learning|nlp|computer vision|prompt|agentic|ai agents?|generative|artificial intelligence)\b|applied scientist/;

// Titles that never qualify for the weak AI signals (ai-company / ai-dev).
const WEAK_EXCLUDED =
  /\b(data engineer\w*|analytics engineer\w*|marketing|qa|quality|test(er|ing)?|sdet|support|sales|solutions?|customer|devops|sre|site reliability|manager|director|head|vp|recruit\w*|network|helpdesk)\b/;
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
  ["langchain", /\blangchain\b/g], ["openai", /\bopenai\b/g], ["anthropic", /\banthropic\b/g],
  ["foundation-model", /\bfoundation models?\b/g], ["machine-learning", /\bmachine learning\b/g],
];
export const AI_BODY_MIN_MENTIONS = 4;
export const AI_BODY_MIN_DISTINCT = 2;

export type AiSignal = { mentions: number; distinct: number; terms: Record<string, number> };

export function aiBodySignal(body: string): AiSignal {
  const text = fold(body);
  const terms: Record<string, number> = {};
  let mentions = 0;
  for (const [name, re] of AI_BODY_TERMS) {
    const n = text.match(re)?.length ?? 0;
    if (n > 0) terms[name] = n;
    mentions += n;
  }
  return { mentions, distinct: Object.keys(terms).length, terms };
}

export function familyOf(rawTitle: string): Family {
  const t = fold(rawTitle);
  if (FDE.test(t)) return "fde";
  if (PRODUCT_PROGRAM.test(t)) return "product-or-program";
  if (CUSTOMER_FACING.test(t)) return "other";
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
  | "excluded-title"
  | "ai-native-company"
  | "ai-body"
  | "below-threshold";

export type Detailed = Classification & { reason: Reason; signal: AiSignal };

export function classifyDetailed(input: { title: string; body: string; aiNative: boolean }): Detailed {
  const t = fold(input.title);
  const family = familyOf(input.title);
  const isIntern = INTERN.test(t);
  const signal = aiBodySignal(input.body);
  const out = (category: Category, reason: Reason): Detailed => ({ family, category, isIntern, reason, signal });

  if (family === "fde") return out("fde", "fde-title");
  if (family !== "engineering") return out(null, "family-not-in-scope");

  if (AI_TITLE.test(t) || APPLIED_SCIENTIST.test(t)) return out("ai-engineer", "ai-title");
  if (weakExcluded(t)) return out(null, "excluded-title");
  if (input.aiNative) return out("ai-company", "ai-native-company");

  if (signal.mentions >= AI_BODY_MIN_MENTIONS && signal.distinct >= AI_BODY_MIN_DISTINCT) return out("ai-dev", "ai-body");
  return out(null, "below-threshold");
}

export function classify(input: { title: string; body: string; aiNative: boolean }): Classification {
  const { family, category, isIntern } = classifyDetailed(input);
  return { family, category, isIntern };
}
