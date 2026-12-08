import { AGE_OPTIONS, DEFAULT_AGE_DAYS, SITE, SITE_ORIGIN } from "./config.ts";
import { cleanText, escapeHtml, jsonForScript, normalizeForSearch, text } from "./escape.ts";
import { formatDate, formatDateTime } from "./format.ts";
import { strings as en, type Strings } from "./strings.en.ts";

export const CATEGORY_ORDER = ["fde", "ai-engineer", "ai-dev", "ai-company"] as const;
export type SiteCategory = (typeof CATEGORY_ORDER)[number];

/** One validated, display-ready row. Built by build.ts from the public copy; nothing else reaches the page. */
export type SiteJob = {
  key: string;
  company: string;
  title: string;
  location: string;
  /** Already validated: https only. */
  url: string;
  category: SiteCategory;
  remote: boolean;
  intern: boolean;
  /** ISO timestamp used for sorting and shown as the date. */
  dateIso: string;
  /** "posted" = a real publish date; "added" = the day we first saw it. */
  dateKind: "posted" | "added";
};

export type SiteData = { jobs: SiteJob[]; updatedAt: string };

/** Newest first; ties broken by company, title, key so the output is deterministic. */
export function sortJobs(jobs: SiteJob[]): SiteJob[] {
  return [...jobs].sort(
    (a, b) =>
      Date.parse(b.dateIso) - Date.parse(a.dateIso) ||
      a.company.localeCompare(b.company, "en") ||
      a.title.localeCompare(b.title, "en") ||
      (a.key < b.key ? -1 : a.key > b.key ? 1 : 0),
  );
}

const fill = (tpl: string, vars: Record<string, string | number>) =>
  tpl.replace(/\{(\w+)\}/g, (_, k: string) => String(vars[k] ?? ""));

const DAY_SECONDS = 86400;

/** Age in whole seconds of a job's date, measured against the data's "last updated" time. Never negative. */
export function ageSeconds(dateIso: string, updatedAt: string): number {
  return Math.max(0, Math.floor((Date.parse(updatedAt) - Date.parse(dateIso)) / 1000));
}

/** True when the page, in its default state, hides this row (an internship, or older than the default age). */
function hiddenByDefault(j: SiteJob, updatedAt: string): boolean {
  return j.intern || ageSeconds(j.dateIso, updatedAt) > DEFAULT_AGE_DAYS * DAY_SECONDS;
}

const plural = (n: number, w: { one: string; many: string }) => (n === 1 ? w.one : w.many);

function renderRow(j: SiteJob, s: Strings, updatedAt: string): string {
  const date = formatDate(j.dateIso);
  const when = j.dateKind === "posted" ? s.posted : s.added;
  const loc = cleanText(j.location).replace(/\s*\|\s*/g, " · ");
  const haystack = normalizeForSearch(cleanText(`${j.title} ${j.company} ${j.location}`));
  const badges = [
    `<span class="badge badge-cat">${escapeHtml(s.categories[j.category].label)}</span>`,
    j.remote ? `<span class="badge">${escapeHtml(s.remoteBadge)}</span>` : "",
    j.intern ? `<span class="badge">${escapeHtml(s.internBadge)}</span>` : "",
  ].join("");
  return (
    `<li class="job" data-category="${j.category}" data-remote="${j.remote ? 1 : 0}" data-intern="${j.intern ? 1 : 0}" data-age="${ageSeconds(j.dateIso, updatedAt)}"` +
    ` data-company="${text(j.company)}" data-q="${escapeHtml(haystack)}"${hiddenByDefault(j, updatedAt) ? " hidden" : ""}>` +
    `<p class="job-company">${text(j.company)}</p>` +
    `<div class="job-main">` +
    `<a class="job-title" href="${escapeHtml(j.url)}" target="_blank" rel="noopener noreferrer">${text(j.title)}` +
    `<span class="vh"> (${escapeHtml(s.opensInNewTab)})</span></a>` +
    `<p class="job-loc">${escapeHtml(loc)}</p></div>` +
    `<p class="badges">${badges}</p>` +
    `<time class="job-date" datetime="${escapeHtml(j.dateIso)}">${escapeHtml(when)} ${escapeHtml(date)}</time>` +
    `</li>`
  );
}

export function renderIndex(data: SiteData, s: Strings = en): string {
  const jobs = sortJobs(data.jobs);
  const total = jobs.length;
  const shown = jobs.filter((j) => !hiddenByDefault(j, data.updatedAt)).length;
  const companies = [...new Set(jobs.map((j) => cleanText(j.company)))].sort((a, b) => a.localeCompare(b, "en"));
  const updatedLabel = formatDateTime(data.updatedAt, s);
  const url = `${SITE_ORIGIN}/`;
  const image = `${SITE_ORIGIN}/assets/og.png`;
  const showingText = fill(s.showing, { n: shown, total, jobs: plural(total, s.jobsWord) });

  const i18n = jsonForScript({
    showing: s.showing,
    jobsWord: s.jobsWord,
    staleAfterHours: SITE.staleAfterHours,
    defaultAgeDays: DEFAULT_AGE_DAYS,
    ageOptions: [...AGE_OPTIONS],
  });

  const ageOptionsHtml = [
    ...AGE_OPTIONS.map(
      (n) => `<option value="${n}"${n === DEFAULT_AGE_DAYS ? " selected" : ""}>${escapeHtml(fill(s.ageOption, { n }))}</option>`,
    ),
    `<option value="all">${escapeHtml(s.ageAny)}</option>`,
  ].join("");

  const catButtons = [
    `<button type="button" class="pill" data-cat="" aria-pressed="true">${escapeHtml(s.categoryAll)}</button>`,
    ...CATEGORY_ORDER.map(
      (c) => `<button type="button" class="pill" data-cat="${c}" aria-pressed="false">${escapeHtml(s.categories[c].label)}</button>`,
    ),
  ].join("");

  const help = CATEGORY_ORDER.map(
    (c) => `<dt>${escapeHtml(s.categories[c].label)}</dt><dd>${escapeHtml(s.categories[c].help)}</dd>`,
  ).join("");

  const options = [
    `<option value="">${escapeHtml(s.allCompanies)}</option>`,
    ...companies.map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`),
  ].join("");

  return `<!doctype html>
<html lang="${SITE.language}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(s.documentTitle)}</title>
<meta name="description" content="${escapeHtml(s.metaDescription)}">
<meta name="color-scheme" content="light">
<meta name="theme-color" content="#FAFAF8">
<link rel="canonical" href="${url}">
<link rel="icon" href="/assets/favicon.svg" type="image/svg+xml">
<meta property="og:type" content="website">
<meta property="og:site_name" content="${escapeHtml(SITE.title)}">
<meta property="og:title" content="${escapeHtml(s.shareTitle)}">
<meta property="og:description" content="${escapeHtml(s.metaDescription)}">
<meta property="og:url" content="${url}">
<meta property="og:image" content="${image}">
<meta property="og:image:type" content="image/png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:locale" content="en_CA">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${escapeHtml(s.shareTitle)}">
<meta name="twitter:description" content="${escapeHtml(s.metaDescription)}">
<meta name="twitter:image" content="${image}">
<link rel="preload" href="/assets/fonts/newsreader-latin-wght-normal.woff2" as="font" type="font/woff2" crossorigin>
<link rel="preload" href="/assets/fonts/ibm-plex-sans-latin-wght-normal.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/assets/styles.css">
<script type="module" src="/assets/app.js"></script>
</head>
<body>
<a class="skip" href="#jobs">${escapeHtml(s.skipToJobs)}</a>
<header class="masthead wrap">
<h1>${escapeHtml(s.heading)}</h1>
<p class="tagline">${escapeHtml(s.tagline)}</p>
<p class="sub">${escapeHtml(s.sub)}</p>
<p class="stats"><span><b>${total}</b> ${escapeHtml(plural(total, s.jobsWord))}</span><span><b>${companies.length}</b> ${escapeHtml(plural(companies.length, s.companiesWord))}</span><span>${escapeHtml(s.updatedLabel)} <time datetime="${escapeHtml(data.updatedAt)}">${escapeHtml(updatedLabel)}</time></span></p>
<p id="stale" class="notice" role="status" data-updated="${escapeHtml(data.updatedAt)}" hidden>${escapeHtml(s.staleNotice)}</p>
</header>
<main class="wrap">
<form id="filters" class="filters" role="search" aria-label="${escapeHtml(s.filtersLabel)}" hidden>
<div class="field field-search"><label for="q">${escapeHtml(s.searchLabel)}</label><input id="q" type="search" autocomplete="off" spellcheck="false" placeholder="${escapeHtml(s.searchPlaceholder)}"></div>
<fieldset class="cats"><legend>${escapeHtml(s.categoryLabel)}</legend><div class="pills">${catButtons}</div></fieldset>
<div class="controls">
<div class="field"><label for="company">${escapeHtml(s.companyLabel)}</label><select id="company">${options}</select></div>
<div class="field"><label for="age">${escapeHtml(s.ageLabel)}</label><select id="age">${ageOptionsHtml}</select></div>
<label class="check"><input id="remote" type="checkbox"><span>${escapeHtml(s.remoteOnly)}</span></label>
<label class="check"><input id="hide-interns" type="checkbox" checked><span>${escapeHtml(s.hideInterns)}</span></label>
</div>
<p class="note">${escapeHtml(fill(s.ageNote, { n: DEFAULT_AGE_DAYS }))}</p>
<details class="help"><summary>${escapeHtml(s.helpSummary)}</summary><dl>${help}</dl></details>
</form>
<p id="count" class="count" aria-live="polite">${escapeHtml(showingText)}</p>
<ul id="jobs" class="jobs">
${jobs.map((j) => renderRow(j, s, data.updatedAt)).join("\n")}
</ul>
<div id="empty" class="empty" hidden><p>${escapeHtml(s.emptyTitle)}</p><button type="button" id="reset" class="pill">${escapeHtml(s.clearFilters)}</button></div>
</main>
<footer class="wrap footer">
<p>${escapeHtml(s.footerFetch)} ${escapeHtml(s.footerApply)}</p>
<p>${escapeHtml(s.footerPrivacy)}</p>
</footer>
<script type="application/json" id="i18n">${i18n}</script>
</body>
</html>
`;
}

export function renderRobots(): string {
  return `User-agent: *\nAllow: /\n\nSitemap: ${SITE_ORIGIN}/sitemap.xml\n`;
}

/** Minimal sitemap with the single URL. `lastmodDate` is YYYY-MM-DD from the data. */
export function renderSitemap(lastmodDate: string): string {
  return (
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
    `  <url>\n    <loc>${SITE_ORIGIN}/</loc>\n${lastmodDate ? `    <lastmod>${lastmodDate}</lastmod>\n` : ""}  </url>\n` +
    `</urlset>\n`
  );
}
