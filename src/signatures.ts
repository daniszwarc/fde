// Finds applicant-tracking-system URLs in a page (or a redirect chain). Pure and data-driven: add a row to support
// another ATS. Only structured facts leave this module (vendor, slug, the matching URL), never page text.

export type Vendor =
  | "greenhouse" | "lever" | "ashby" | "workable" | "teamtailor" | "workday" | "smartrecruiters"
  | "recruitee" | "bamboohr" | "personio" | "breezy" | "jobvite" | "icims" | "rippling";

export type Match = {
  vendor: Vendor;
  /** Board identifier as it would appear in companies.json; null when the vendor is visible but the slug is not. */
  slug: string | null;
  /** Extra qualifier worth showing, e.g. "eu" region or a Workday site name. */
  note?: string;
  /** The URL (or URL-like text) that matched. */
  url: string;
};

const SLUG = "([A-Za-z0-9_-]+)";
// Path segments that are never a board slug.
const NOT_A_SLUG = new Set([
  "embed", "js", "v1", "v0", "api", "static", "assets", "images", "img", "www", "jobs", "j", "careers", "career",
  "support", "help", "docs", "app", "blog", "about", "home", "login", "signin", "privacy", "terms", "en", "fr",
  "apply", "resources", "partners", "marketplace",
]);

type Rule = { vendor: Vendor; re: RegExp; build: (m: RegExpExecArray) => { slug: string | null; note?: string } };

const RULES: Rule[] = [
  // Greenhouse: embed (?for=slug), board pages, and the public API
  { vendor: "greenhouse", re: /(?:job-)?boards(?:\.eu)?\.greenhouse\.io\/embed\/job_(?:board|app)(?:\/js)?\?(?:[^"'\s<>]*?&)?for=([A-Za-z0-9_-]+)/gi, build: (m) => ({ slug: m[1]! }) },
  { vendor: "greenhouse", re: new RegExp(`(?:job-)?boards(?:\\.eu)?\\.greenhouse\\.io\\/${SLUG}`, "gi"), build: (m) => ({ slug: m[1]! }) },
  { vendor: "greenhouse", re: new RegExp(`boards-api\\.greenhouse\\.io\\/v1\\/boards\\/${SLUG}`, "gi"), build: (m) => ({ slug: m[1]! }) },
  // Lever (the EU host is a separate API; we do not support it, so flag it)
  { vendor: "lever", re: new RegExp(`jobs\\.(eu\\.)?lever\\.co\\/${SLUG}`, "gi"), build: (m) => ({ slug: m[2]!, note: m[1] ? "eu region (unsupported)" : undefined }) },
  { vendor: "lever", re: new RegExp(`api\\.(eu\\.)?lever\\.co\\/v0\\/postings\\/${SLUG}`, "gi"), build: (m) => ({ slug: m[2]!, note: m[1] ? "eu region (unsupported)" : undefined }) },
  // Ashby
  { vendor: "ashby", re: /jobs\.ashbyhq\.com\/([A-Za-z0-9_.%-]+)/gi, build: (m) => ({ slug: decodeURIComponent(m[1]!) }) },
  { vendor: "ashby", re: /api\.ashbyhq\.com\/posting-api\/job-board\/([A-Za-z0-9_.%-]+)/gi, build: (m) => ({ slug: decodeURIComponent(m[1]!) }) },
  // Workable: apply.workable.com/<slug> and the older <slug>.workable.com
  { vendor: "workable", re: new RegExp(`apply\\.workable\\.com\\/(?:api\\/v[0-9]\\/(?:widget\\/)?accounts\\/)?${SLUG}`, "gi"), build: (m) => ({ slug: m[1]! }) },
  { vendor: "workable", re: /\/\/([a-z0-9-]+)\.workable\.com\b/gi, build: (m) => ({ slug: m[1]! }) },
  // Teamtailor: <company>.teamtailor.com, or a custom domain that loads Teamtailor's scripts (slug not visible)
  { vendor: "teamtailor", re: /\/\/([a-z0-9-]+)\.teamtailor\.com\b/gi, build: (m) => ({ slug: m[1]! }) },
  { vendor: "teamtailor", re: /scripts\.teamtailor-cdn\.com|teamtailor-cdn\.com/gi, build: () => ({ slug: null, note: "custom domain" }) },
  // Workday: tenant.wdN.myworkdayjobs.com/<site>
  { vendor: "workday", re: /\/\/([a-z0-9-]+)\.(wd\d+)\.myworkdayjobs\.com\/(?:[a-z]{2}-[A-Za-z]{2}\/)?([A-Za-z0-9_-]+)/gi, build: (m) => ({ slug: `${m[1]}/${m[3]}`, note: m[2] }) },
  { vendor: "smartrecruiters", re: new RegExp(`(?:careers|jobs)\\.smartrecruiters\\.com\\/${SLUG}`, "gi"), build: (m) => ({ slug: m[1]! }) },
  { vendor: "recruitee", re: /\/\/([a-z0-9-]+)\.recruitee\.com\b/gi, build: (m) => ({ slug: m[1]! }) },
  { vendor: "bamboohr", re: /\/\/([a-z0-9-]+)\.bamboohr\.com\/(?:careers|jobs|hr\/jobs)/gi, build: (m) => ({ slug: m[1]! }) },
  { vendor: "personio", re: /\/\/([a-z0-9-]+)\.jobs\.personio\.(?:de|com)/gi, build: (m) => ({ slug: m[1]! }) },
  { vendor: "breezy", re: /\/\/([a-z0-9-]+)\.breezy\.hr\b/gi, build: (m) => ({ slug: m[1]! }) },
  { vendor: "jobvite", re: new RegExp(`jobs\\.jobvite\\.com\\/${SLUG}`, "gi"), build: (m) => ({ slug: m[1]! }) },
  { vendor: "icims", re: /\/\/([a-z0-9-]+)\.icims\.com\b/gi, build: (m) => ({ slug: m[1]! }) },
  { vendor: "rippling", re: new RegExp(`ats\\.rippling\\.com\\/${SLUG}`, "gi"), build: (m) => ({ slug: m[1]! }) },
];

/** Undo the escaping pages use for URLs inside HTML attributes and inline JSON, so one regex set covers both. */
export function normalizeForScan(text: string): string {
  return text
    .replace(/\\u002[fF]|\\\/|&#x2[fF];|&#47;|%2[fF]/g, "/")
    .replace(/\\u0026|&amp;|&#38;/g, "&")
    .replace(/\\u003[dD]|%3[dD]/g, "=")
    .replace(/\\u003[fF]|%3[fF]/g, "?");
}

/** Every ATS URL in `text`. Duplicates are kept so callers can count how often each appears. */
export function findAtsMatches(text: string): Match[] {
  const t = normalizeForScan(text);
  const out: Match[] = [];
  for (const rule of RULES) {
    rule.re.lastIndex = 0;
    for (let m = rule.re.exec(t); m; m = rule.re.exec(t)) {
      const built = rule.build(m);
      if (built.slug !== null && NOT_A_SLUG.has(built.slug.toLowerCase())) continue;
      out.push({ vendor: rule.vendor, slug: built.slug, note: built.note, url: m[0] });
      if (m[0].length === 0) rule.re.lastIndex++; // guard against zero-width matches
    }
  }
  return out;
}

export type Evidence = { vendor: Vendor; slug: string | null; note?: string; count: number; example: string };

/** Group matches by (vendor, slug) and rank: more occurrences first, named slugs before slug-less hints. */
export function summariseMatches(matches: Match[]): Evidence[] {
  const by = new Map<string, Evidence>();
  for (const m of matches) {
    // Vendors treat slugs case-insensitively; group on the lowercase form but show the first spelling seen.
    const key = `${m.vendor}/${(m.slug ?? "").toLowerCase()}`;
    const e = by.get(key);
    if (e) e.count++;
    else by.set(key, { vendor: m.vendor, slug: m.slug, note: m.note, count: 1, example: m.url });
  }
  return [...by.values()].sort((a, b) => Number(b.slug !== null) - Number(a.slug !== null) || b.count - a.count);
}

/** Links worth following when a page itself shows no ATS: same-site careers/jobs pages. */
// \bjoin\b so that "/joint-account" does not count; "join-us" and "join.example.com" do.
const CAREERISH = /career|\bjobs?\b|\bjoin\b|hiring|openings|opportunit|work-with-us|work-at|open-roles|\bpositions\b/i;
const ASSET = /\.(png|jpe?g|gif|svg|webp|ico|css|js|mjs|pdf|zip|xml|json|woff2?|ttf|mp4|webm)(\?|#|$)/i;

const TWO_LEVEL_TLDS = new Set(["co.uk", "org.uk", "com.au", "co.nz", "com.br", "co.jp", "co.in", "com.sg", "co.za"]);

/** Approximation of the registrable domain (no public-suffix list): "jobs.elastic.co" -> "elastic.co". */
export function registrableDomain(host: string): string {
  const parts = host.toLowerCase().replace(/\.$/, "").split(".");
  if (parts.length <= 2) return parts.join(".");
  const last2 = parts.slice(-2).join(".");
  return TWO_LEVEL_TLDS.has(last2) ? parts.slice(-3).join(".") : last2;
}

export function careerLinks(html: string, baseUrl: string, max = 3): string[] {
  const base = new URL(baseUrl);
  const site = registrableDomain(base.hostname);
  const scored = new Map<string, number>();
  for (const m of normalizeForScan(html).matchAll(/\bhref\s*=\s*["']([^"'#][^"']*)["']/gi)) {
    let u: URL;
    try {
      u = new URL(m[1]!.replace(/&amp;/g, "&"), base);
    } catch {
      continue;
    }
    if (u.protocol !== "http:" && u.protocol !== "https:") continue;
    if (registrableDomain(u.hostname) !== site) continue;
    if (ASSET.test(u.pathname)) continue;
    u.hash = "";
    const href = u.toString();
    if (href === base.toString()) continue;
    if (!CAREERISH.test(u.hostname.replace(site, "") + u.pathname)) continue;
    // Prefer a dedicated jobs host (jobs.example.com), then short career paths over deep article paths.
    const segments = u.pathname.split("/").filter(Boolean);
    const last = segments[segments.length - 1] ?? "";
    const score =
      (/^(jobs|careers?|apply)\./i.test(u.hostname) ? 100 : 0) + // a dedicated jobs host
      (/jobs?|openings|positions|open-roles|vacanc/i.test(last) ? 20 : 0) + // looks like a job LIST, not "benefits"
      -segments.length; // shorter paths over deep article paths
    scored.set(href, Math.max(scored.get(href) ?? -Infinity, score));
  }
  return [...scored.entries()].sort((a, b) => b[1] - a[1]).slice(0, max).map(([href]) => href);
}
