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
const APPLIED_SCIENTIST = /\b(applied|research)\b[^,]*\bscientist/;
// Role nouns. "engineering" alone is not enough ("Recruiter, Engineering"), see ENGINEERING_LEADERSHIP.
const ENGINEER_NOUN = /\b(engineers?|developers?|programmers?|member of technical staff|mts|swe|sre)\b|\bsoftware (engineering|development)\b/;
const ENGINEERING_LEADERSHIP = /\bengineering\b.*\b(manager|director|head|vp|vice president|lead)\b|\b(manager|director|head|vp|vice president)\b.*\bengineering\b/;
const ENGINEERING_INTERN = /\b(machine learning|ml|ai|software|backend|back-end|frontend|front-end|full[- ]?stack|developer|engineering)\s+(intern|internship|co-?op)\b/;
const NON_TECH_ORG = /\b(recruit\w*|talent|sourc\w*|people|hr|legal|counsel|finance|accounting|payroll|sales|account (executive|manager))\b/;

const INTERN = /\b(intern|internship|co-?op|stagiaire|student|apprentice)\b/;

const AI_TITLE =
  /\b(ai|ia|ml|mlops|llms?|genai|machine learning|deep learning|nlp|computer vision|prompt|agentic|ai agents?|generative|artificial intelligence)\b|applied scientist/;

// Titles that never qualify for the weak AI signals (ai-company / ai-dev).
const AI_WEAK_EXCLUDED =
  /\b(security|secops|incident|data engineer\w*|analytics engineer\w*|marketing|qa|quality|test(er|ing)?|sdet|support|sales|solutions?|customer|devops|sre|site reliability|manager|director|head|vp|recruit\w*|network|helpdesk)\b/;

// Specific terms only: bare "AI" is in every company's description.
const AI_BODY_TERMS: RegExp[] = [
  /\bllms?\b/g, /\blarge language models?\b/g, /\bgenerative ai\b/g, /\bgenai\b/g, /\brag\b/g,
  /\bretrieval[- ]augmented\b/g, /\bprompt engineering\b/g, /\bai agents?\b/g, /\bagentic\b/g,
  /\blangchain\b/g, /\bopenai\b/g, /\banthropic\b/g, /\bfoundation models?\b/g, /\bmachine learning\b/g,
];
export const AI_BODY_MIN_MENTIONS = 4;
export const AI_BODY_MIN_DISTINCT = 2;

export function aiBodySignal(body: string): { mentions: number; distinct: number } {
  const text = fold(body);
  let mentions = 0;
  let distinct = 0;
  for (const re of AI_BODY_TERMS) {
    const n = text.match(re)?.length ?? 0;
    mentions += n;
    if (n > 0) distinct++;
  }
  return { mentions, distinct };
}

export function familyOf(rawTitle: string): Family {
  const t = fold(rawTitle);
  if (FDE.test(t)) return "fde";
  if (PRODUCT_PROGRAM.test(t)) return "product-or-program";
  if (CUSTOMER_FACING.test(t)) return "other";
  if (DATA_SCIENCE.test(t)) return "data-science";
  if (APPLIED_SCIENTIST.test(t)) return "engineering";
  if (ENGINEER_NOUN.test(t) || ENGINEERING_INTERN.test(t)) return "engineering";
  if (ENGINEERING_LEADERSHIP.test(t) && !NON_TECH_ORG.test(t)) return "engineering";
  return "other";
}

export type Classification = { family: Family; category: Category; isIntern: boolean };

export function classify(input: { title: string; body: string; aiNative: boolean }): Classification {
  const t = fold(input.title);
  const family = familyOf(input.title);
  const isIntern = INTERN.test(t);

  if (family === "fde") return { family, category: "fde", isIntern };
  if (family !== "engineering") return { family, category: null, isIntern };

  if (AI_TITLE.test(t) || APPLIED_SCIENTIST.test(t)) return { family, category: "ai-engineer", isIntern };
  if (AI_WEAK_EXCLUDED.test(t)) return { family, category: null, isIntern };
  if (input.aiNative) return { family, category: "ai-company", isIntern };

  const { mentions, distinct } = aiBodySignal(input.body);
  if (mentions >= AI_BODY_MIN_MENTIONS && distinct >= AI_BODY_MIN_DISTINCT) {
    return { family, category: "ai-dev", isIntern };
  }
  return { family, category: null, isIntern };
}
