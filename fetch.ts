// Fetches open jobs from public Greenhouse, Lever and Ashby boards,
// keeps the ones located in Canada, and tags AI roles.
// Usage: node --experimental-strip-types fetch.ts companies.json jobs.json
// (Node 22+; on older Node use: npx tsx fetch.ts companies.json jobs.json)

import { readFileSync, writeFileSync } from "node:fs";

type Ats = "greenhouse" | "lever" | "ashby";
type Company = { name: string; ats: Ats; slug: string };
type Category = "fde" | "ai-engineer" | "ai-dev";
type Job = {
  company: string;
  ats: Ats;
  id: string;
  title: string;
  location: string;
  url: string;
  postedAt: string | null;
  category: Category;
};

const DELAY_MS = 1100; // be polite: about 1 request per second
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const CANADA = /canada|\b(on|qc|bc|ab|mb|sk|ns|nb|nl|pe)\b,?\s*(ca|canada)?\b|toronto|montr[eé]al|vancouver|ottawa|calgary|edmonton|waterloo|kitchener|quebec|qu[eé]bec|halifax|winnipeg|victoria|mississauga/i;

const FDE = /forward[- ]deployed|deployment (engineer|strategist)|customer engineer.*(ai|ml)/i;
const AI_TITLE = /\b(ai|ml|llm|genai|machine learning|applied scientist|prompt|agent(ic)?|nlp|computer vision|data scientist)\b|generative|artificial intelligence/i;
const DEV_TITLE = /(software|developer|engineer|full[- ]?stack|backend|back-end|frontend|front-end)/i;
const AI_BODY = /\b(llm|llms|generative ai|genai|rag|retrieval[- ]augmented|prompt engineering|ai agents?|langchain|openai|anthropic)\b/i;

function classify(title: string, body: string): Category | null {
  if (FDE.test(title)) return "fde";
  if (AI_TITLE.test(title)) return "ai-engineer";
  if (DEV_TITLE.test(title) && AI_BODY.test(body)) return "ai-dev";
  return null;
}

async function getJson(url: string): Promise<any> {
  const res = await fetch(url, { headers: { "User-Agent": "ca-ai-jobs/0.1 (contact: dani@daniszwarc.com)" } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

async function fromGreenhouse(c: Company): Promise<Job[]> {
  const data = await getJson(`https://boards-api.greenhouse.io/v1/boards/${c.slug}/jobs?content=true`);
  const out: Job[] = [];
  for (const j of data.jobs ?? []) {
    const location = j.location?.name ?? "";
    if (!CANADA.test(location)) continue;
    const category = classify(j.title ?? "", String(j.content ?? ""));
    if (!category) continue;
    out.push({ company: c.name, ats: c.ats, id: String(j.id), title: j.title, location, url: j.absolute_url, postedAt: j.updated_at ?? null, category });
  }
  return out;
}

async function fromLever(c: Company): Promise<Job[]> {
  const data = await getJson(`https://api.lever.co/v0/postings/${c.slug}?mode=json`);
  const out: Job[] = [];
  for (const j of Array.isArray(data) ? data : []) {
    const location = [j.categories?.location, j.country].filter(Boolean).join(" | ");
    if (!CANADA.test(location)) continue;
    const category = classify(j.text ?? "", String(j.descriptionPlain ?? ""));
    if (!category) continue;
    out.push({ company: c.name, ats: c.ats, id: String(j.id), title: j.text, location, url: j.hostedUrl, postedAt: j.createdAt ? new Date(j.createdAt).toISOString() : null, category });
  }
  return out;
}

async function fromAshby(c: Company): Promise<Job[]> {
  const data = await getJson(`https://api.ashbyhq.com/posting-api/job-board/${c.slug}`);
  const out: Job[] = [];
  for (const j of data.jobs ?? []) {
    if (j.isListed === false) continue;
    const location = [j.location, ...(j.secondaryLocations ?? []).map((l: any) => l.location)].filter(Boolean).join(" | ");
    if (!CANADA.test(location)) continue;
    const category = classify(j.title ?? "", String(j.descriptionPlain ?? ""));
    if (!category) continue;
    out.push({ company: c.name, ats: c.ats, id: String(j.id), title: j.title, location, url: j.jobUrl, postedAt: j.publishedAt ?? null, category });
  }
  return out;
}

const fetchers: Record<Ats, (c: Company) => Promise<Job[]>> = {
  greenhouse: fromGreenhouse,
  lever: fromLever,
  ashby: fromAshby,
};

async function main() {
  const [companiesPath, outPath] = process.argv.slice(2);
  if (!companiesPath || !outPath) {
    console.error("Usage: fetch.ts companies.json jobs.json");
    process.exit(1);
  }
  const companies: Company[] = JSON.parse(readFileSync(companiesPath, "utf8"));
  const jobs: Job[] = [];
  const report: { company: string; ats: Ats; slug: string; status: string; matches: number }[] = [];

  for (const c of companies) {
    try {
      const found = await fetchers[c.ats](c);
      jobs.push(...found);
      report.push({ company: c.name, ats: c.ats, slug: c.slug, status: "ok", matches: found.length });
    } catch (e) {
      report.push({ company: c.name, ats: c.ats, slug: c.slug, status: String((e as Error).message), matches: 0 });
    }
    await sleep(DELAY_MS);
  }

  writeFileSync(outPath, JSON.stringify({ generatedAt: new Date().toISOString(), jobs }, null, 2));
  console.table(report);
  const ok = report.filter((r) => r.status === "ok").length;
  console.log(`${ok}/${report.length} boards responded, ${jobs.length} Canadian AI-related jobs saved to ${outPath}`);
}

main();
