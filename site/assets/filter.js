// Pure filter logic for the job list. No DOM access here, so it can be unit tested with node:test.

export const CATEGORIES = ["fde", "ai-engineer", "ai-dev", "ai-company"];

const MAX_TEXT = 100;

const DAY_SECONDS = 86400;

/** cfg: { defaultAge: number (days), ageOptions: number[] (days) }. state.age is a number of days, or null for "any time". */
export function defaultState(cfg) {
  return { q: "", cat: "", company: "", remote: false, interns: false, age: cfg.defaultAge };
}

/** Lower-case, accent-free text for searching. Must match normalizeForSearch() in src/site/escape.ts. */
export function normalize(s) {
  return String(s).normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

/** State from a URL query string. Unknown or malformed values fall back to the defaults. */
export function parseState(search, cfg) {
  const p = new URLSearchParams(search);
  const s = defaultState(cfg);
  s.q = (p.get("q") ?? "").slice(0, MAX_TEXT);
  const cat = p.get("cat") ?? "";
  s.cat = CATEGORIES.includes(cat) ? cat : "";
  s.company = (p.get("company") ?? "").slice(0, MAX_TEXT);
  s.remote = p.get("remote") === "1";
  s.interns = p.get("interns") === "1"; // true = show internships (the default hides them)
  const age = p.get("age");
  if (age === "all") s.age = null;
  else if (age !== null && /^\d+$/.test(age) && cfg.ageOptions.includes(Number(age))) s.age = Number(age);
  return s;
}

/** Query string (without "?") holding only what differs from the defaults. */
export function serializeState(state, cfg) {
  const p = new URLSearchParams();
  if (state.q) p.set("q", state.q);
  if (state.cat) p.set("cat", state.cat);
  if (state.company) p.set("company", state.company);
  if (state.remote) p.set("remote", "1");
  if (state.interns) p.set("interns", "1");
  if (state.age !== cfg.defaultAge) p.set("age", state.age === null ? "all" : String(state.age));
  return p.toString();
}

/**
 * job: { category, remote, intern, company, q, age } where q is the pre-normalised "title company location" and age
 * is the job's age in whole seconds, measured by the generator against the data's "last updated" time (never the
 * visitor's clock). A job exactly N days old is still inside "Last N days".
 */
export function matches(job, state) {
  if (job.intern && !state.interns) return false;
  if (state.age !== null && job.age > state.age * DAY_SECONDS) return false;
  if (state.remote && !job.remote) return false;
  if (state.cat && job.category !== state.cat) return false;
  if (state.company && job.company !== state.company) return false;
  const terms = normalize(state.q).split(/\s+/).filter(Boolean);
  return terms.every((t) => job.q.includes(t));
}

/** Hours between an ISO timestamp and `nowMs`; Infinity when the timestamp cannot be read. */
export function hoursSince(iso, nowMs) {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? Infinity : (nowMs - t) / 3_600_000;
}

/** "Showing {n} of {total} {jobs}" with the right singular or plural word for the total. */
export function formatShowing(template, n, total, words) {
  return template
    .replace("{n}", String(n))
    .replace("{total}", String(total))
    .replace("{jobs}", total === 1 ? words.one : words.many);
}
