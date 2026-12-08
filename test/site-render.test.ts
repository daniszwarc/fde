import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { AGE_OPTIONS, DEFAULT_AGE_DAYS, SITE, SITE_ORIGIN } from "../src/site/config.ts";
import { cleanText, escapeHtml, jsonForScript, normalizeForSearch, safeHttpsUrl, text } from "../src/site/escape.ts";
import { formatDate, formatDateTime, isoDate } from "../src/site/format.ts";
import { ageSeconds, renderIndex, renderRobots, renderSitemap, sortJobs, type SiteJob } from "../src/site/render.ts";
import { strings } from "../src/site/strings.en.ts";
import { normalize as clientNormalize } from "../site/assets/filter.js";

const job = (o: Partial<SiteJob> = {}): SiteJob => ({
  key: "ashby/acme/1",
  company: "Acme",
  title: "Applied AI Engineer",
  location: "Toronto | Montreal",
  url: "https://jobs.example.com/acme/1",
  category: "ai-engineer",
  remote: false,
  intern: false,
  dateIso: "2026-12-01T15:00:00.000Z",
  dateKind: "posted",
  ...o,
});
const UPDATED = "2026-12-08T11:15:00.000Z"; // 6:15 a.m. in Toronto (EST, UTC-5)

// ---- escaping -----------------------------------------------------------------------------------------------

test("escapeHtml covers the five HTML-special characters", () => {
  assert.equal(escapeHtml(`<a href="x" onclick='y'>&</a>`), "&lt;a href=&quot;x&quot; onclick=&#39;y&#39;&gt;&amp;&lt;/a&gt;");
});

test("cleanText strips control and bidi-override characters but keeps accents and dashes", () => {
  assert.equal(cleanText("Ing\u0000\u0007énieur ‮logiciel‬ – Montréal"), "Ingénieur logiciel – Montréal");
  assert.equal(cleanText("  a \n\t b  "), "a b");
});

test("safeHttpsUrl accepts https only, with no credentials", () => {
  assert.equal(safeHttpsUrl("https://jobs.example.com/a?b=1"), "https://jobs.example.com/a?b=1");
  for (const bad of ["javascript:alert(1)", "http://example.com", "data:text/html,x", "//example.com", "https://user:pw@example.com", "not a url", "", "https://"]) {
    assert.equal(safeHttpsUrl(bad), null, bad);
  }
});

test("jsonForScript cannot close the script element or smuggle markup", () => {
  const out = jsonForScript({ a: "</script><img src=x onerror=alert(1)>", b: "&" });
  assert.ok(!out.includes("<"));
  assert.ok(!out.includes(">"));
  assert.deepEqual(JSON.parse(out), { a: "</script><img src=x onerror=alert(1)>", b: "&" });
});

test("normalizeForSearch matches the browser's normalize()", () => {
  for (const s of ["Montréal", "ÉCOLE Polytechnique", "Zürich Ünïcode", "plain"]) {
    assert.equal(normalizeForSearch(s), clientNormalize(s));
  }
});

// ---- dates ----------------------------------------------------------------------------------------------------

test("dates are formatted in America/Toronto from the data value", () => {
  assert.equal(formatDateTime(UPDATED, strings), "8 Dec 2026, 6:15 a.m. ET");
  assert.equal(formatDateTime("2026-12-07T20:36:58.495Z", strings), "7 Dec 2026, 3:36 p.m. ET");
  assert.equal(formatDateTime("2026-07-01T04:05:00Z", strings), "1 Jul 2026, 12:05 a.m. ET"); // EDT, midnight hour
  assert.equal(formatDateTime("2026-12-08T17:00:00Z", strings), "8 Dec 2026, 12:00 p.m. ET"); // noon
  assert.equal(formatDate("2026-12-01T03:00:00Z"), "30 Nov 2026"); // still the 30th in Toronto
  assert.equal(isoDate("2026-12-08T11:15:00Z"), "2026-12-08");
  assert.equal(formatDate("garbage"), "");
  assert.equal(SITE.timeZone, "America/Toronto");
});

// ---- rendering ------------------------------------------------------------------------------------------------

test("hostile titles, companies and locations are rendered as text, never as markup", () => {
  const html = renderIndex({
    jobs: [
      job({
        key: "k1",
        title: `<img src=x onerror=alert(1)>"><script>alert(2)</script>`,
        company: `Evil" onmouseover="alert(3)`,
        location: `<svg onload=alert(4)> | Toronto`,
      }),
    ],
    updatedAt: UPDATED,
  });
  assert.ok(!html.includes("<img src=x"));
  assert.ok(!html.includes("<script>alert"));
  assert.ok(!html.includes("<svg onload"));
  assert.ok(html.includes("&lt;img src=x onerror=alert(1)&gt;"));
  // The quote that would break out of the attribute is escaped, so the payload stays inside the value as plain text.
  assert.ok(html.includes('data-company="Evil&quot; onmouseover=&quot;alert(3)"'), "attribute injection through the company name");
  assert.ok(!html.includes('data-company="Evil" onmouseover'));
  // The only <script> tags are our two: the module and the JSON block.
  assert.equal((html.match(/<script\b/g) ?? []).length, 2);
});

test("every job link opens in a new tab with noopener noreferrer, and uses the original URL", () => {
  const html = renderIndex({ jobs: [job(), job({ key: "k2", url: "https://boards.example.org/x?id=9&b=2" })], updatedAt: UPDATED });
  const anchors = html.match(/<a class="job-title"[^>]*>/g) ?? [];
  assert.equal(anchors.length, 2);
  for (const a of anchors) {
    assert.match(a, /target="_blank"/);
    assert.match(a, /rel="noopener noreferrer"/);
  }
  assert.ok(html.includes(`href="https://boards.example.org/x?id=9&amp;b=2"`));
});

test("titles are shown exactly as written (dashes included), only escaped", () => {
  const html = renderIndex({ jobs: [job({ title: "Staff Engineer — Platform & Tools" })], updatedAt: UPDATED });
  assert.ok(html.includes("Staff Engineer — Platform &amp; Tools"));
});

test("default state is pre-rendered: internships are hidden, the count says so", () => {
  const html = renderIndex({
    jobs: [job({ key: "a" }), job({ key: "b", intern: true, title: "ML Intern" }), job({ key: "c" })],
    updatedAt: UPDATED,
  });
  assert.match(html, /<li class="job"[^>]*data-intern="1"[^>]* hidden>/);
  assert.equal((html.match(/data-intern="0"[^>]*>/g) ?? []).filter((m) => !m.includes("hidden")).length, 2);
  assert.ok(html.includes("Showing 2 of 3 jobs"));
  assert.ok(html.includes("<b>3</b> jobs"));
  assert.ok(html.includes("Internship"));
});

test("masthead facts come from the data: counts, companies, updated time in ET", () => {
  const html = renderIndex({ jobs: [job({ key: "a" }), job({ key: "b", company: "Beta" })], updatedAt: UPDATED }, strings);
  assert.ok(html.includes("<b>2</b> companies"));
  assert.ok(html.includes(`<time datetime="${UPDATED}">8 Dec 2026, 6:15 a.m. ET</time>`));
  assert.ok(html.includes("<h1>Canada AI Jobs</h1>"));
});

test("sorting: newest first, deterministic ties", () => {
  const a = job({ key: "a", company: "Zed", dateIso: "2026-12-02T00:00:00Z" });
  const b = job({ key: "b", company: "Alpha", dateIso: "2026-12-05T00:00:00Z" });
  const c = job({ key: "c", company: "Alpha", title: "A role", dateIso: "2026-12-02T00:00:00Z" });
  assert.deepEqual(sortJobs([a, b, c]).map((j) => j.key), ["b", "c", "a"]);
  assert.deepEqual(sortJobs([c, a, b]).map((j) => j.key), ["b", "c", "a"]);
});

test("output is byte-identical for the same input", () => {
  const data = { jobs: [job({ key: "a" }), job({ key: "b", company: "Beta" })], updatedAt: UPDATED };
  assert.equal(renderIndex(data), renderIndex({ jobs: [...data.jobs].reverse(), updatedAt: UPDATED }));
});

test("share and SEO tags: canonical, Open Graph, Twitter card, description, preview image on our own host", () => {
  const html = renderIndex({ jobs: [job()], updatedAt: UPDATED });
  assert.ok(html.includes(`<link rel="canonical" href="${SITE_ORIGIN}/">`));
  for (const tag of [
    `property="og:title"`, `property="og:description"`, `property="og:url" content="${SITE_ORIGIN}/"`,
    `property="og:image" content="${SITE_ORIGIN}/assets/og.png"`, `property="og:image:width" content="1200"`,
    `property="og:image:height" content="630"`, `name="twitter:card" content="summary_large_image"`,
    `name="twitter:image" content="${SITE_ORIGIN}/assets/og.png"`, `name="description"`,
  ]) {
    assert.ok(html.includes(tag), tag);
  }
  assert.ok(!html.includes('name="robots" content="noindex'));
  assert.match(renderRobots(), /User-agent: \*\nAllow: \/\n/);
  assert.ok(!/Disallow/.test(renderRobots()));
  assert.ok(renderRobots().includes(`Sitemap: ${SITE_ORIGIN}/sitemap.xml`));
  assert.ok(renderSitemap("2026-12-08").includes(`<loc>${SITE_ORIGIN}/</loc>`));
  assert.equal((renderSitemap("2026-12-08").match(/<url>/g) ?? []).length, 1);
});

test("the page needs nothing the CSP forbids: no inline script, style or handlers, no external hosts", () => {
  const html = renderIndex({ jobs: [job()], updatedAt: UPDATED });
  assert.ok(!/<style\b/i.test(html), "inline <style>");
  assert.ok(!/\sstyle=/i.test(html), "style attribute");
  assert.ok(!/\son[a-z]+\s*=/i.test(html.replace(/data-[a-z-]+="[^"]*"/g, "")), "inline event handler");
  for (const m of html.matchAll(/<script\b([^>]*)>/g)) {
    assert.match(m[1]!, /type="module" src="\/assets\/app\.js"|type="application\/json"/);
  }
  // Every absolute URL on the page is either our own origin or a job link (job links are validated https).
  const urls = [...html.matchAll(/(?:href|src|content)="(https?:\/\/[^"]+)"/g)].map((m) => m[1]!);
  for (const u of urls) assert.ok(u.startsWith(SITE_ORIGIN) || u === "https://jobs.example.com/acme/1" || u.startsWith("https://jobs.example.com"), u);
});

test("copy has no em dashes (site strings, templates, styles, scripts, generator, docs)", () => {
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(ts|js|css|html|conf|md|svg)$/.test(name) && !/OFL/.test(name)) files.push(p);
    }
  };
  for (const d of ["src/site", "site"]) walk(d);
  files.push("README.md", "compose.yaml", "Dockerfile");
  for (const f of files) assert.ok(!readFileSync(f, "utf8").includes("—"), `em dash in ${f}`);
});

// ---- age filter (pre-rendered default state) ---------------------------------------------------------------

const DAY_MS = 86400_000;
const ago = (days: number, extraSeconds = 0) => new Date(Date.parse(UPDATED) - days * DAY_MS - extraSeconds * 1000).toISOString();
const rowFor = (html: string, key: string) => new RegExp(`<li class="job"[^>]*data-q="[^"]*${key}[^"]*"[^>]*>`).exec(html)![0];

test("ageSeconds is measured against the data's last-updated time, never the clock, and is never negative", () => {
  assert.equal(ageSeconds(ago(30), UPDATED), 30 * 86400);
  assert.equal(ageSeconds(ago(0, 1), UPDATED), 1);
  assert.equal(ageSeconds("2027-01-01T00:00:00Z", UPDATED), 0, "a date after the data time clamps to 0");
});

test("default-state HTML hides rows older than the default age, exactly on the boundary", () => {
  const html = renderIndex({
    jobs: [
      job({ key: "fresh", title: "Fresh role", dateIso: ago(3) }),
      job({ key: "edge", title: "Edge role", dateIso: ago(DEFAULT_AGE_DAYS) }), // exactly N days: still shown
      job({ key: "late", title: "Late role", dateIso: ago(DEFAULT_AGE_DAYS, 1) }), // one second older: hidden
      job({ key: "old", title: "Old role", dateIso: ago(400) }),
    ],
    updatedAt: UPDATED,
  });
  assert.ok(!/ hidden>/.test(rowFor(html, "fresh")));
  assert.ok(!/ hidden>/.test(rowFor(html, "edge")));
  assert.match(rowFor(html, "late"), / hidden>/);
  assert.match(rowFor(html, "old"), / hidden>/);
  assert.ok(rowFor(html, "edge").includes(`data-age="${DEFAULT_AGE_DAYS * 86400}"`));
  // "Showing N of M": M stays the total, N is what the default state shows.
  assert.ok(html.includes("Showing 2 of 4 jobs"));
  assert.ok(html.includes("<b>4</b> jobs"));
});

test("jobs dated by first_seen_at (dateKind 'added') are aged the same way", () => {
  const html = renderIndex({
    jobs: [
      job({ key: "seenold", title: "Seen long ago", dateKind: "added", dateIso: ago(200) }),
      job({ key: "seennew", title: "Seen lately", dateKind: "added", dateIso: ago(2) }),
    ],
    updatedAt: UPDATED,
  });
  assert.match(rowFor(html, "long ago"), / hidden>/);
  assert.ok(!/ hidden>/.test(rowFor(html, "lately")));
  assert.ok(html.includes("Added "), "labelled Added");
});

test("an internship that is also too old is hidden once, and the count adds up", () => {
  const html = renderIndex({
    jobs: [job({ key: "a" }), job({ key: "b", title: "ML Intern", intern: true }), job({ key: "c", title: "Ancient", dateIso: ago(500) })],
    updatedAt: UPDATED,
  });
  assert.ok(html.includes("Showing 1 of 3 jobs"));
});

test("the Posted select offers 30, 60, 90 days and Any time, with the configured default selected", () => {
  const html = renderIndex({ jobs: [job()], updatedAt: UPDATED });
  const select = /<select id="age">(.*?)<\/select>/.exec(html)![1]!;
  const options = [...select.matchAll(/<option value="([^"]+)"( selected)?>([^<]+)<\/option>/g)].map((m) => [m[1], !!m[2], m[3]]);
  assert.deepEqual(
    options,
    [...AGE_OPTIONS.map((n) => [String(n), n === DEFAULT_AGE_DAYS, `Last ${n} days`]), ["all", false, "Any time"]],
  );
  assert.deepEqual(AGE_OPTIONS, [30, 60, 90]);
  assert.match(html, /<label for="age">Posted<\/label>/);
});

test("the note and the script settings use the configured default, not a hardcoded number", () => {
  const html = renderIndex({ jobs: [job()], updatedAt: UPDATED });
  assert.ok(html.includes(`<p class="note">A job older than ${DEFAULT_AGE_DAYS} days may be an evergreen posting.</p>`));
  assert.equal(strings.ageNote.replace("{n}", "45"), "A job older than 45 days may be an evergreen posting.");
  const json = JSON.parse(/<script type="application\/json" id="i18n">(.*?)<\/script>/.exec(html)![1]!);
  assert.equal(json.defaultAgeDays, DEFAULT_AGE_DAYS);
  assert.deepEqual(json.ageOptions, [...AGE_OPTIONS]);
});

// ---- the client script and styles ---------------------------------------------------------------------------

test("the client script never builds markup from data", () => {
  for (const f of ["site/assets/app.js", "site/assets/filter.js"]) {
    const src = readFileSync(f, "utf8");
    assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function|localStorage|sessionStorage|document\.cookie|fetch\(|XMLHttpRequest/.test(src), f);
  }
});

test("stylesheet makes no external requests", () => {
  const css = readFileSync("site/assets/styles.css", "utf8");
  assert.ok(!/@import/.test(css));
  for (const m of css.matchAll(/url\(([^)]+)\)/g)) assert.ok(!/^["']?(https?:)?\/\//.test(m[1]!), m[1]);
});

// ---- accessibility: contrast of the palette -----------------------------------------------------------------

function luminance(hex: string): number {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
}
const ratio = (a: string, b: string) => {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x! + 0.05) / (y! + 0.05);
};

test("palette meets WCAG AA (4.5:1 for text, 3:1 for the focus ring) as written in the stylesheet", () => {
  const css = readFileSync("site/assets/styles.css", "utf8");
  const v = (name: string) => new RegExp(`--${name}:\\s*(#[0-9a-f]{6})`, "i").exec(css)![1]!;
  const [bg, surface, ink, muted, accent] = [v("bg"), v("surface"), v("ink"), v("muted"), v("accent")];
  assert.ok(ratio(ink, bg) >= 4.5, "ink on bg");
  assert.ok(ratio(muted, bg) >= 4.5, "muted on bg");
  assert.ok(ratio(muted, surface) >= 4.5, "muted on surface");
  assert.ok(ratio(accent, bg) >= 4.5, "accent on bg");
  assert.ok(ratio(bg, ink) >= 4.5, "active pill text");
  assert.ok(ratio(ink, "#efeee8") >= 4.5, "badge text on badge background");
  assert.ok(ratio(muted, "#efeee8") >= 3, "muted on badge background");
});
