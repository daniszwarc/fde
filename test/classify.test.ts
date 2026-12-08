import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { AI_BODY_ALT_MIN_STRONG, AI_BODY_ALT_MIN_WEAK, AI_BODY_MIN_MENTIONS, AI_BODY_MIN_STRONG, aiBodySignal, boilerplateTerms, classify, classifyDetailed, familyOf } from "../src/classify.ts";
import { normalizeBoard, type RawJob } from "../src/normalize.ts";
import { matchLocation } from "../src/location.ts";
import type { Category, Family } from "../src/types.ts";

type Fixture = { company: string; title: string; location: string; category: string };
const fixtures: Fixture[] = JSON.parse(readFileSync(new URL("./fixtures/jobs.json", import.meta.url), "utf8")).jobs;

// Expected result for every one of the 29 real jobs from the first run, keyed by "company|trimmed title".
// Fixtures carry no description text, so body-dependent rules are tested separately below with synthetic bodies.
// [family, category, isIntern]
const E: Record<string, [Family, Category, boolean]> = {
  // Cohere (aiNative)
  "Cohere|Member of Technical Staff, Multimodal AI": ["engineering", "ai-engineer", false],
  "Cohere|Member of Technical Staff, Integration/RL Team (Research Engineer)": ["engineering", "ai-company", false],
  "Cohere|Forward Deployed Engineer, Infrastructure Specialist (North America)": ["fde", "fde", false],
  "Cohere|Member of Technical Staff, Agent Code": ["engineering", "ai-company", false],
  "Cohere|Member of Technical Staff - Sovereign AI": ["engineering", "ai-engineer", false],
  "Cohere|Forward Deployed Engineer, Sovereign AI": ["fde", "fde", false],
  "Cohere|Product Manager, Agent Harness & Modelling": ["product-or-program", null, false],
  "Cohere|Staff Software Engineer, Agentic Analytics": ["engineering", "ai-engineer", false],
  "Cohere|Machine Learning Intern/Co-op  (Winter 2027)": ["engineering", "ai-engineer", true],
  "Cohere|Technical Program Manager, AI Delivery for Public Sector & Defence, Canada": ["product-or-program", null, false],
  "Cohere|Staff/Senior Staff Software Engineer, Agent Infrastructure": ["engineering", "ai-company", false],
  "Cohere|Member of Technical Staff, Agentic Environments": ["engineering", "ai-engineer", false],
  "Cohere|Adoption Specialist - Infrastructure & Agentic": ["other", null, false],
  "Cohere|Technical Program Manager, AI Delivery": ["product-or-program", null, false],
  "Cohere|Software Engineer, Security": ["engineering", null, false], // false positive found in run 1
  "Cohere|Senior Staff Data Engineer": ["engineering", null, false], // false positive found in run 1
  "Cohere|Forward Deployed Engineer, Inference": ["fde", "fde", false],
  "Cohere|Software Engineer, ML Workload Platform": ["engineering", "ai-engineer", false],
  // Wealthsimple
  "Wealthsimple|Agent(e), Opérations de l'expérience client – Télétravail (CDD)": ["other", null, false], // customer service, run 1 bug
  "Wealthsimple|Agent(e), Opérations de l'expérience client - Toronto - Hybride (Contrat à durée déterminée)": ["other", null, false],
  "Wealthsimple|Staff Software Engineer, ML Platform": ["engineering", "ai-engineer", false],
  "Wealthsimple|Sr Data Scientist, Finance, Brokerage & Market Risk": ["data-science", null, false],
  "Wealthsimple|Marketing Automation Developer (18-month contract)": ["engineering", null, false], // false positive found in run 1
  "Wealthsimple|Senior Data Scientist, Growth Data": ["data-science", null, false],
  "Wealthsimple|Senior Security Incident Response Developer": ["engineering", null, false], // false positive found in run 1
  "Wealthsimple|Senior Data Scientist, Banking Data": ["data-science", null, false],
  "Wealthsimple|Senior Software Developer, Agentic Acceleration": ["engineering", "ai-engineer", false],
  // Faire
  "Faire (control, big Greenhouse board)|Senior Applied ML/AI Scientist - Search": ["engineering", "ai-engineer", false],
  "Faire (control, big Greenhouse board)|Senior Engineering Manager - Analytics Platform": ["engineering", null, false], // false positive found in run 1
};

const key = (f: Fixture) => `${f.company}|${f.title.trim()}`;

test("fixtures: every real job from the first run has an explicit expectation", () => {
  assert.equal(fixtures.length, 29);
  const missing = fixtures.filter((f) => !(key(f) in E)).map(key);
  assert.deepEqual(missing, [], "add expectations for new fixture rows");
  assert.equal(Object.keys(E).length, fixtures.length, "expectation table has entries not in the fixtures");
});

for (const f of fixtures) {
  test(`fixtures: ${f.company.split(" ")[0]} · ${f.title.trim()}`, () => {
    const [family, category, isIntern] = E[key(f)]!;
    const aiNative = f.company === "Cohere";
    assert.deepEqual(classify({ title: f.title, body: "", aiNative }), { family, category, isIntern });
  });
}

test("fixtures: every real job is still recognised as Canadian by the stricter location matcher", () => {
  for (const f of fixtures) {
    assert.equal(matchLocation([f.location]).canadian, true, `${f.title.trim()} @ ${f.location}`);
  }
});

test("fixtures: the Wealthsimple 'Remote (Canada)' roles are tagged remote", () => {
  const ws = fixtures.find((f) => f.title.startsWith("Staff Software Engineer, ML Platform"))!;
  assert.equal(matchLocation([ws.location]).remote, true);
});

// ---- body-dependent rules (ai-dev), non-AI-native company -----------------------------------------------

const heavyAi =
  "We build with LLMs and generative AI. You will design RAG pipelines, write prompt engineering guides, " +
  "evaluate OpenAI and Anthropic models, and ship AI agents with LangChain. Machine learning experience is a plus.";
const oneMention = "Our company is exploring how an LLM might help support staff someday.";

test("ai-dev: needs several AI mentions, not just one", () => {
  assert.equal(aiBodySignal(oneMention).mentions < AI_BODY_MIN_MENTIONS, true);
  assert.equal(classify({ title: "Backend Developer", body: oneMention, aiNative: false }).category, null);
  assert.equal(classify({ title: "Backend Developer", body: heavyAi, aiNative: false }).category, "ai-dev");
});

test("ai-dev: many mentions of one single term is not enough (needs distinct terms)", () => {
  const body = "llm llm llm llm llm llm llm";
  assert.equal(classify({ title: "Backend Developer", body, aiNative: false }).category, null);
});

for (const title of [
  "Security Engineer",
  "Senior Security Incident Response Developer",
  "Senior Data Engineer",
  "Marketing Automation Developer (18-month contract)",
  "Senior Engineering Manager - Analytics Platform",
  "Customer Support Engineer",
  "QA Engineer",
  "DevOps Engineer",
]) {
  test(`ai-dev: "${title}" stays untagged with a weak AI description (one mention)`, () => {
    assert.equal(classify({ title, body: oneMention, aiNative: false }).category, null);
  });
}

test("ai-company: AI-native companies skip the body check but keep title exclusions", () => {
  const c = (title: string) => classify({ title, body: "", aiNative: true }).category;
  assert.equal(c("Backend Engineer"), "ai-company");
  assert.equal(c("Member of Technical Staff"), "ai-company");
  assert.equal(c("Security Engineer"), null);
  assert.equal(c("Data Engineer"), null);
  assert.equal(c("Engineering Manager, Platform"), null);
  assert.equal(c("Engineering Manager, Inference"), "ai-engineer"); // an AI title wins over the exclusion list
});

// ---- family rules ---------------------------------------------------------------------------------------

const families: [string, Family][] = [
  ["Member of Technical Staff", "engineering"], // explicitly requested
  ["Member of Technical Staff, Inference", "engineering"],
  ["Software Engineering Intern", "engineering"],
  ["Director of Engineering", "engineering"],
  ["Forward Deployed Engineer", "fde"],
  ["Deployment Strategist", "fde"],
  ["Customer Engineer, AI", "fde"],
  ["Sales Engineer", "other"],
  ["Solutions Engineer, AI", "other"],
  ["Customer Success Engineer", "other"],
  ["Sales Engineering Manager", "other"],
  ["Recruiter, Engineering", "other"],
  ["Engineering Program Manager", "product-or-program"],
  ["Principal Product Manager, Platform", "product-or-program"],
  ["Data Product Manager", "product-or-program"],
  ["Data Scientist, Product Analytics", "data-science"],
  ["Research Scientist, Language Models", "research"],
  ["Senior Research Scientist, Model Evaluation", "research"],
  ["Research Scientist Intern", "research"],
  ["Applied Scientist, Search", "engineering"],
  ["Applied Research Scientist", "engineering"], // applied wins when a title says both
  ["Research Engineer, Pretraining", "engineering"],
  ["Customer Service Agent", "other"],
  ["Senior Developer Advocate", "other"],
  ["Developer Relations Engineer", "other"],
  ["Technical Evangelist", "other"],
  ["Developer Experience Engineer", "engineering"], // not devrel: still an engineering job
  ["Agent(e) du service à la clientèle", "other"],
  ["Technical Program Manager, Forward Deployed Engineering", "product-or-program"], // program manager beats FDE words
  ["Product Manager, Forward Deployed Engineering", "product-or-program"],
  ["Forward Deployed Engineer", "fde"],
  ["Senior Software Engineer - Forward Deployed Engineering", "fde"],
];
for (const [title, family] of families) {
  test(`family: "${title}" -> ${family}`, () => assert.equal(familyOf(title), family));
}

test("AI title: bare 'agent' no longer matches, but agentic / AI agent do", () => {
  const cat = (title: string) => classify({ title, body: "", aiNative: false }).category;
  assert.equal(cat("Software Engineer, Agent Infrastructure"), null);
  assert.equal(cat("Software Engineer, Agentic Workflows"), "ai-engineer");
  assert.equal(cat("Software Engineer, AI Agents"), "ai-engineer");
});

test("AI title: word boundaries (no match inside other words)", () => {
  const cat = (title: string) => classify({ title, body: "", aiNative: false }).category;
  assert.equal(cat("Software Engineer, HTML Email"), null); // "ml" inside HTML
  assert.equal(cat("Software Engineer, Maintenance"), null); // "ai" inside Maintenance
  assert.equal(cat("Software Engineer, ML"), "ai-engineer");
});

test("isIntern: intern, internship, co-op, stagiaire; not 'internal' or 'international'", () => {
  const intern = (title: string) => classify({ title, body: "", aiNative: false }).isIntern;
  assert.equal(intern("Software Engineering Intern"), true);
  assert.equal(intern("Software Developer Co-op"), true);
  assert.equal(intern("Stagiaire en développement logiciel"), true);
  assert.equal(intern("Internal Tools Engineer"), false);
  assert.equal(intern("International Payments Engineer"), false);
});

test("non-engineering families never get an AI category (they are stored, filtered at read time)", () => {
  assert.deepEqual(classify({ title: "Senior Data Scientist, AI", body: heavyAi, aiNative: true }), {
    family: "data-science", category: null, isIntern: false,
  });
});

test("research family: stored and filterable, never given an AI category, intern flag still works", () => {
  assert.deepEqual(classify({ title: "Research Scientist, Language Models", body: heavyAi, aiNative: true }), {
    family: "research", category: null, isIntern: false,
  });
  assert.deepEqual(classify({ title: "Research Scientist Intern", body: "", aiNative: false }), {
    family: "research", category: null, isIntern: true,
  });
  // Applied scientists stay engineering and count as AI work
  assert.equal(classify({ title: "Applied Scientist, Ads", body: "", aiNative: false }).category, "ai-engineer");
});

test("security exemption: a security title is kept when it also names agents, AI or safety", () => {
  const cat = (title: string, aiNative = true, body = "") => classify({ title, body, aiNative }).category;
  assert.equal(cat("Senior Member of Technical Staff, Safety and Security for Agents"), "ai-company");
  assert.equal(cat("Software Engineer, Agent Security"), "ai-company");
  assert.equal(cat("Security Engineer, AI"), "ai-engineer");
  // ...but plain security titles are still excluded
  assert.equal(cat("Security Engineer"), null);
  assert.equal(cat("Software Engineer, Security"), null);
  assert.equal(cat("Senior Security Incident Response Developer"), null);
  assert.equal(cat("Application Security Engineer"), null);
  // For non-AI-native companies the exemption only removes the title block: the body rule still decides
  assert.equal(cat("Security Engineer, Agent Platform", false, heavyAi), "ai-dev");
  assert.equal(cat("Security Engineer, Agent Platform", false, "nothing about it"), null);
  assert.equal(cat("Security Engineer", false, oneMention), null);
  assert.equal(cat("Security Engineer", false, heavyAi), "ai-dev"); // a strongly-AI description overrides the exclusion
});

// ---- boilerplate discount (decision: terms in most of a company's postings, when it has 5+) -------------------

const boiler = "About us: we build LLM and generative AI products with OpenAI and Anthropic agents. ";
const raw = (id: string, title: string, bodyText: string): RawJob => ({
  id, title, url: `https://x/${id}`, locations: ["Toronto, ON"], postedAt: null, postedAtKind: null, bodyText,
});

test("boilerplateTerms: needs 5+ postings, and a term must be in MORE than half of them", () => {
  assert.deepEqual([...boilerplateTerms([boiler, boiler, boiler, boiler])], [], "4 postings: nothing is discounted");
  const five = [boiler, boiler, boiler, "plain", "plain"]; // 3 of 5 is more than half
  assert.ok(boilerplateTerms(five).has("llm"));
  const half = [boiler, boiler, "plain", "plain", "plain", "plain"]; // 2 of 6 is not
  assert.equal(boilerplateTerms(half).size, 0);
  const exactlyHalf = [boiler, boiler, boiler, "plain", "plain", "plain"]; // 3 of 6 is exactly half: not more than half
  assert.equal(boilerplateTerms(exactlyHalf).size, 0);
  assert.equal(boilerplateTerms(["", "", "", "", "", boiler]).size, 0, "empty bodies do not count as postings");
});

test("boilerplate is discounted from the signal but still recorded, so the review can see it", () => {
  const sig = aiBodySignal(boiler + "Also uses RAG.", new Set(["llm", "openai"]));
  assert.deepEqual(sig.discounted, { llm: 1, openai: 1 });
  assert.equal(sig.mentions < aiBodySignal(boiler + "Also uses RAG.").mentions, true);
  assert.ok(sig.terms.rag === 1 && !("llm" in sig.terms));
});

test("a Greenlight-style board: the company blurb repeated in most postings no longer makes ai-dev", () => {
  const roleText = "You will automate invoice workflows with UiPath."; // nothing AI about the role itself
  const raws = [
    raw("1", "Automation Engineer (RPA)", boiler + roleText),
    raw("2", "Account Executive", boiler),
    raw("3", "Customer Success Manager", boiler),
    raw("4", "Recruiter", boiler),
    raw("5", "Office Manager", "plain"),
  ];
  const { jobs } = normalizeBoard(raws, { aiNative: false });
  const rpa = jobs.find((j) => j.id === "1")!;
  assert.equal(rpa.category, null);
  assert.equal(rpa.categoryReason, "below-threshold");
  assert.equal(rpa.aiMentions, 0);
  assert.match(rpa.aiTerms!, /llm:1~/); // discounted terms are kept, marked with ~
});

test("...but a role whose own text is AI-heavy still qualifies when the boilerplate is discounted", () => {
  const roleText = "You will build RAG pipelines with LangChain, evaluate prompt engineering strategies and ship ai agents.";
  const raws = [
    raw("1", "Backend Developer", boiler + roleText),
    raw("2", "Account Executive", boiler),
    raw("3", "Customer Success Manager", boiler),
    raw("4", "Recruiter", boiler),
    raw("5", "Office Manager", "plain"),
  ];
  const { jobs } = normalizeBoard(raws, { aiNative: false });
  assert.equal(jobs.find((j) => j.id === "1")!.category, "ai-dev");
});

test("small boards (under 5 postings) are not discounted", () => {
  const raws = [raw("1", "Backend Developer", boiler + "x"), raw("2", "Account Executive", boiler), raw("3", "Recruiter", boiler)];
  const { jobs } = normalizeBoard(raws, { aiNative: false });
  assert.equal(jobs.find((j) => j.id === "1")!.category, "ai-dev"); // blurb alone clears 4 mentions / 2 terms
});

test("the discount never changes title-based decisions", () => {
  const d = classifyDetailed({ title: "ML Engineer", body: "", aiNative: false, ignoreTerms: new Set(["llm"]) });
  assert.equal(d.reason, "ai-title");
});

// ---- round-2 tightening: weak terms, system reliability, deployed engineer ------------------------------

// Real wording from the false positives: AI agents as a way of working, or as something to secure.
const weakOnly =
  "The team works in an agentic way. You will lead a squad of AI agents, review agentic code, and run agentic workflows. " +
  "Production delivery using AI agents is expected.";
// Okta "Secures AI": one LLM mention plus a lot of agent wording, on a product that is about AI agents.
const oneStrongPlusAgents =
  "Work with agent frameworks and AI-facing APIs in the LLM space. The Okta for AI Agents team defines agentic identity " +
  "for AI agents, and agentic access policies for every agentic workflow.";

test("ai-dev: 'agentic' and 'ai agent' alone no longer qualify, however often they appear", () => {
  const sig = aiBodySignal(weakOnly);
  assert.ok(sig.mentions >= AI_BODY_MIN_MENTIONS && sig.distinct >= 2, "would have passed the old rule");
  assert.equal(sig.strong, 0);
  const d = classifyDetailed({ title: "Principal Software Engineer, Money Movement", body: weakOnly, aiNative: false });
  assert.equal(d.category, null);
  assert.equal(d.reason, "below-threshold");
});

test("ai-dev: weak terms still count toward the totals once one real AI term is present (Okta pattern)", () => {
  const sig = aiBodySignal(oneStrongPlusAgents);
  assert.equal(sig.strong, 1);
  assert.ok(sig.mentions - sig.strong >= AI_BODY_ALT_MIN_WEAK);
  const d = classifyDetailed({ title: "Staff Frontend Engineer", body: oneStrongPlusAgents, aiNative: false });
  assert.equal(d.category, "ai-dev");
  assert.equal(d.reason, "ai-body");
});

test("ai-dev: one strong mention plus agent wording needs at least 2 agent-term mentions", () => {
  assert.equal(AI_BODY_ALT_MIN_STRONG, 1);
  assert.equal(AI_BODY_ALT_MIN_WEAK, 2);
  const run = (body: string) => classifyDetailed({ title: "Backend Developer", body, aiNative: false });
  assert.equal(run("We use an LLM, agentic workflows, and AI agents.").category, "ai-dev"); // 1 strong + 2 weak
  assert.equal(run("We use an LLM and agentic workflows.").category, null); // 1 strong + 1 weak: only 2 mentions
  assert.equal(run("We use an LLM, agentic workflows, and agentic delivery.").category, "ai-dev"); // same term twice counts
  assert.equal(run("We use agentic workflows, AI agents, and agentic delivery.").category, null); // 0 strong
  assert.equal(run("We use an LLM. LLM LLM.").category, null); // 3 mentions but one distinct term
});

test("ai-dev: the Miovision and Money Movement wording (agent terms only, coding tools) stays out", () => {
  const body = "AI-First Execution & Agentic Workflows. Utilize AI tools and agentic workflows as a primary part of delivery. " +
    "Break initiatives into work that both engineers and AI agents can execute. Production delivery using agentic coding tools, ideally Claude CLI.";
  assert.equal(aiBodySignal(body).strong, 0);
  assert.equal(classify({ title: "Principal Software Engineer, Money Movement", body, aiNative: false }).category, null);
});

test("ai-dev: a body with strong terms only is unchanged (Epic Developer Assistant style)", () => {
  const body = "Build tools on LLMs. " + "llm ".repeat(8) + "Evaluate RAG pipelines.";
  assert.equal(classify({ title: "Senior Research Programmer", body, aiNative: false }).category, "ai-dev");
});

test("ai-dev: LangGraph and LlamaIndex name the technology, so they are strong terms (like LangChain)", () => {
  const body = "An AI-powered product. The AI agent layer uses LangGraph. Agentic workflows, agentic delivery, AI agents.";
  const sig = aiBodySignal(body);
  assert.ok(sig.terms.langgraph === 1 && sig.strong === 1);
  assert.equal(classify({ title: "Engineering Team Lead", body, aiNative: false }).category, "ai-dev"); // LangGraph + 4 agent mentions
  assert.equal(classify({ title: "Engineering Team Lead", body: body + " It also uses LlamaIndex.", aiNative: false }).category, "ai-dev");
  assert.equal(aiBodySignal("We use LlamaIndex and llama-index for retrieval.").terms.llamaindex, 2);
});

test("weak terms never change title-based or AI-native decisions", () => {
  assert.equal(classify({ title: "Senior Agentic AI Developer", body: "", aiNative: false }).category, "ai-engineer");
  assert.equal(classify({ title: "Backend Developer", body: "", aiNative: true }).category, "ai-company");
  assert.equal(classify({ title: "Forward Deployed Engineer", body: "", aiNative: false }).category, "fde");
});

for (const title of ["Senior System Reliability Engineer", "Systems Reliability Engineer", "Staff Site Reliability Engineer", "SRE"]) {
  test(`ai-dev: "${title}" is excluded like SRE unless the description is strongly AI`, () => {
    const d = classifyDetailed({ title, body: oneMention, aiNative: false });
    assert.equal(d.category, null);
    assert.equal(d.reason, "excluded-title");
  });
}

test("system reliability exclusion does not touch AI titles or other reliability words", () => {
  assert.equal(classify({ title: "AI System Reliability Engineer", body: "", aiNative: false }).category, "ai-engineer");
  assert.equal(classify({ title: "Software Engineer, Reliability of Models", body: heavyAi, aiNative: false }).category, "ai-dev");
});

for (const title of ["deployed engineer", "Deployed Engineer, Search", "Head of Deployed Engineering", "Senior Deployed Engineer (Canada)"]) {
  test(`"${title}" is an FDE role`, () => {
    assert.equal(familyOf(title), "fde");
    assert.equal(classify({ title, body: "", aiNative: false }).category, "fde");
  });
}

// Real titles that contain "deploy" but are not the deployed-engineer role. Their families must not change.
const notDeployedEngineer: [title: string, family: Family][] = [
  ["Software Engineer, Cluster Deployment", "engineering"],
  ["Deployment Network Manager - Global Data Center Build and Deploy", "other"],
  ["Senior / Staff Research Engineer, Generative AI Deployment", "engineering"],
  ["Product Manager, Deployment", "product-or-program"],
  ["Technical Program Manager, Forward Deployed Engineering", "product-or-program"],
  ["Engineer, Deployed Systems", "engineering"],
];
for (const [title, family] of notDeployedEngineer) {
  test(`"${title}" is not matched by the deployed-engineer rule (stays ${family})`, () => {
    assert.equal(familyOf(title), family);
  });
}

// ---- "AI" next to chip or hardware words is not AI-engineering work -------------------------------------
// Real titles from Tenstorrent: "AI" only names the kind of chip.

for (const title of [
  "Physical Design Engineer, AI Accelerator IP",
  "Physical Design Methodology Engineer, AI HW IP",
  "Staff Design Verification Engineer, AI HW",
  "Senior ASIC Engineer, AI Silicon",
  "FPGA Engineer - AI Chips",
  "RTL Design Engineer, AI",
  "AI Hardware Engineer",
  "Semiconductor Test Engineer, AI Accelerators",
  "Sr. Staff Engineer, AI Datacenter Thermal Management & Control Plane",
  "Thermal Design Engineer, AI Servers",
]) {
  test(`AI + hardware words: "${title}" gets no category`, () => {
    const d = classifyDetailed({ title, body: heavyAi, aiNative: false });
    assert.equal(d.family, "engineering");
    assert.equal(d.category, null);
    assert.equal(d.reason, "ai-hardware-title");
  });
}

test("AI + hardware words: AI-native flag and AI-heavy body do not bring it back", () => {
  assert.equal(classify({ title: "Staff Design Verification Engineer, AI HW", body: heavyAi, aiNative: true }).category, null);
});

for (const title of [
  "ML Compiler Engineer, AI Accelerator",
  "Kernel Engineer, AI Hardware",
  "AI Inference Runtime Engineer, Silicon",
  "Software Engineer, AI Chip Runtime",
  "Model Performance Engineer, AI Accelerators",
  "LLM Inference Engineer, AI Hardware",
  "AI Compiler Engineer, FPGA",
  "Machine Learning Engineer, Hardware",
  "Applied Scientist, Chip Design",
  "Generative AI Engineer, Hardware Design",
  "ML Engineer, Thermal Modeling",
  "Thermal Model Engineer, AI Systems",
]) {
  test(`AI + hardware words with an ML/LLM/model/inference/compiler/kernel/runtime word stays tagged: "${title}"`, () => {
    assert.equal(classify({ title, body: "", aiNative: false }).category, "ai-engineer");
  });
}

test("hardware words alone do not make a title AI, and AI titles without hardware words are unchanged", () => {
  assert.equal(classify({ title: "ASIC Design Engineer", body: "", aiNative: false }).category, null);
  assert.equal(classify({ title: "Staff Engineer, Thermal Design", body: "", aiNative: false }).category, null);
  for (const title of ["Staff Applied AI Engineer, Operations", "AI Inference Core - Software Integration Engineer", "Senior AI Engineer", "Software Engineer - Voice AI (Inference Runtime)"]) {
    assert.equal(classify({ title, body: "", aiNative: false }).category, "ai-engineer", title);
  }
});

test("'hw' and 'chip' match whole words only", () => {
  assert.equal(classify({ title: "AI Engineer, Chipotle Loyalty", body: "", aiNative: false }).category, "ai-engineer");
  assert.equal(classify({ title: "AI Engineer, Whwhw", body: "", aiNative: false }).category, "ai-engineer");
});

// ---- "Deployment Strategist" is an FDE role (Mistral titles, as written on the board) -------------------

for (const title of [
  "AI Deployment Strategist",
  "AI Deployment Strategist, Science - EMEA",
  "AI Deployment Strategist, Defense - UK",
  "Senior AI Deployment Strategist",
  "Associate AI Deployment Strategist",
  "Founding Program Lead AI Deployment Strategist, South Korea",
]) {
  test(`"${title}" is an FDE role, with or without the AI-native flag`, () => {
    for (const aiNative of [false, true]) {
      const d = classifyDetailed({ title, body: "", aiNative });
      assert.equal(d.family, "fde");
      assert.equal(d.category, "fde");
      assert.equal(d.reason, "fde-title");
    }
  });
}

test("other 'strategist' titles are not FDE roles", () => {
  for (const title of ["SEO/AEO Content Strategist", "Contract Operations Strategist", "Global B2B Website Strategist", "Senior Business Strategist (Consulting)", "Sr. MarTech Platform Strategist, Integrated Programs"]) {
    assert.equal(familyOf(title), "other", title);
    assert.equal(classify({ title, body: heavyAi, aiNative: true }).category, null, title);
  }
});

test("'deployment' in other titles does not make an FDE role", () => {
  assert.equal(familyOf("Product Manager, Deployment"), "product-or-program");
  assert.notEqual(familyOf("Software Engineer, Cluster Deployment"), "fde");
  assert.notEqual(familyOf("Deployment Network Manager – Global Data Center Build and Deploy"), "fde");
});

// ---- "inference" is an AI title word; the ai-dev body rule needs 3 mentions and 2 strong ones --------------

for (const title of [
  "Software Engineer, GPU Inference",
  "Staff Software Engineer, Inference Platform",
  "Senior Backend Engineer, Inference Cloud",
  "Engineering Manager, Inference Router",
  "Senior Software Engineer - Node - Search Inference - Platform",
  "Software Engineer - Dedicated Inference",
]) {
  test(`"inference" in the title: "${title}" is ai-engineer`, () => {
    const d = classifyDetailed({ title, body: "", aiNative: false });
    assert.equal(d.category, "ai-engineer");
    assert.equal(d.reason, "ai-title");
  });
}

test("'inference' only counts as a whole word, and only in engineering titles", () => {
  assert.equal(classify({ title: "Product Manager, Inference Platform", body: heavyAi, aiNative: false }).category, null);
  assert.equal(classify({ title: "Inferences Engineer", body: "", aiNative: false }).category, null);
  assert.equal(classify({ title: "Software Engineer, Cluster Deployment", body: "", aiNative: false }).category, null);
});

test("'inference' keeps an AI + hardware title tagged", () => {
  assert.equal(classify({ title: "AI Chip Inference Engineer", body: "", aiNative: false }).category, "ai-engineer");
});

test("ai-dev thresholds: 3 mentions, 2 distinct terms, 2 strong mentions", () => {
  assert.equal(AI_BODY_MIN_MENTIONS, 3);
  assert.equal(AI_BODY_MIN_STRONG, 2);
  const run = (body: string) => classifyDetailed({ title: "Backend Developer", body, aiNative: false });
  // exactly at the thresholds: 2 strong + 1 weak = 3 mentions, 3 distinct terms
  assert.equal(run("We use an LLM, machine learning, and agentic workflows.").category, "ai-dev");
  // 2 strong mentions, no third mention
  assert.equal(run("We use an LLM and machine learning.").category, null);
  // 3 mentions, 2 distinct, 1 strong and only 1 agent mention: 2 mentions in all is below the minimum
  const oneStrong = run("We use an LLM and agentic workflows.");
  assert.equal(oneStrong.category, null);
  assert.equal(oneStrong.signal.strong, 1);
  // 3 strong mentions of one term is not enough: needs 2 distinct terms
  assert.equal(run("LLM LLM LLM").category, null);
});

test("ai-dev: the same term twice plus another strong term qualifies", () => {
  assert.equal(classify({ title: "Backend Developer", body: "Build on LLM APIs. The LLM layer uses RAG.", aiNative: false }).category, "ai-dev");
});

// ---- title exclusions give way to a strong AI description ------------------------------------------------

for (const title of [
  "Staff Product Security Engineer, Reviews",
  "Senior System Reliability Engineer",
  "Senior Software Development Engineer in Test (SDET)",
  "Senior Data Engineer - Palantir Foundry (Hybrid, Canada)",
  "Senior Engineering Manager - Analytics Platform",
  "DevOps Engineer",
]) {
  test(`excluded title "${title}" is ai-dev when the description has 2+ strong AI mentions`, () => {
    const d = classifyDetailed({ title, body: heavyAi, aiNative: false });
    assert.equal(d.category, "ai-dev");
    assert.equal(d.reason, "ai-body");
  });
}

test("excluded titles stay excluded on weaker evidence", () => {
  const run = (body: string) => classifyDetailed({ title: "Senior Data Engineer", body, aiNative: false });
  for (const [what, body] of [
    ["nothing", ""],
    ["one strong mention", "We use an LLM in one place."],
    ["two strong mentions, nothing else", "We use an LLM and machine learning."], // only 2 mentions
    ["one strong mention plus agent wording (the Okta pattern)", oneStrongPlusAgents],
    ["agent wording only", weakOnly],
    ["coding-tool wording", "Use Claude Code and Cursor daily. AI-assisted development is expected."],
  ] as const) {
    const d = run(body);
    assert.equal(d.category, null, what);
    assert.equal(d.reason, "excluded-title", what);
  }
});

test("a non-engineering family never reaches the body rule, whatever the description says", () => {
  assert.equal(classify({ title: "Customer Support Engineer", body: heavyAi, aiNative: false }).category, null);
  assert.equal(classify({ title: "Product Manager, Data", body: heavyAi, aiNative: false }).category, null);
});

test("AI-native company: an excluded title is ai-company only when its own description is strongly AI", () => {
  assert.equal(classify({ title: "Data Engineer", body: "", aiNative: true }).category, null);
  assert.equal(classify({ title: "Data Engineer", body: heavyAi, aiNative: true }).category, "ai-company");
});
