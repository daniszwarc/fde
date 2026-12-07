import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { careerLinks, findAtsMatches, normalizeForScan, registrableDomain, summariseMatches } from "../src/signatures.ts";

const fx = (name: string) => readFileSync(new URL(`./fixtures/detect/${name}.html`, import.meta.url), "utf8");
const top = (text: string) => summariseMatches(findAtsMatches(text)).map((e) => `${e.vendor}:${e.slug ?? "-"}${e.note ? `(${e.note})` : ""}`);

// ---- recorded real pages ---------------------------------------------------------------------------------------

test("recorded pages with direct ATS links", () => {
  assert.deepEqual(top(fx("cohere-careers")), ["ashby:cohere"]);
  assert.deepEqual(top(fx("waabi-careers")), ["lever:waabi"]);
  assert.deepEqual(top(fx("baseten-careers")), ["ashby:baseten"]);
  assert.deepEqual(top(fx("wealthsimple-careers")), ["ashby:wealthsimple"]);
  assert.deepEqual(top(fx("camunda-all-jobs")), ["ashby:camunda"]);
});

test("recorded pages with no signature give no evidence (JS-rendered or custom-built lists)", () => {
  assert.deepEqual(top(fx("elastic-careers")), []);
  assert.deepEqual(top(fx("elastic-jobs-site")), []);
  assert.deepEqual(top(fx("eqbank-careers")), []);
});

test("recorded Elastic page: the jobs subdomain is the first link to follow; EQ Bank's /joint-account is not a careers link", () => {
  const el = careerLinks(fx("elastic-careers"), "https://www.elastic.co/careers");
  assert.equal(el[0], "https://jobs.elastic.co/");
  const eq = careerLinks(fx("eqbank-careers"), "https://www.eqbank.ca/careers");
  assert.ok(eq.every((u) => !u.includes("joint")), eq.join(", "));
  assert.ok(eq.some((u) => u.startsWith("https://join.eqbank.ca")), eq.join(", "));
});

// ---- the signature table, vendor by vendor ---------------------------------------------------------------------

const cases: [string, string, string[]][] = [
  ["greenhouse embed script", '<script src="https://boards.greenhouse.io/embed/job_board/js?for=acme"></script>', ["greenhouse:acme"]],
  ["greenhouse embed, extra params first", "https://boards.greenhouse.io/embed/job_board?utm=1&amp;for=acme&x=2", ["greenhouse:acme"]],
  ["greenhouse apply form", "https://boards.greenhouse.io/embed/job_app?for=acme&token=123", ["greenhouse:acme"]],
  ["greenhouse board page", '<a href="https://job-boards.greenhouse.io/acme/jobs/4001">x</a>', ["greenhouse:acme"]],
  ["greenhouse eu board", "https://job-boards.eu.greenhouse.io/acme", ["greenhouse:acme"]],
  ["greenhouse api", "https://boards-api.greenhouse.io/v1/boards/acme/jobs", ["greenhouse:acme"]],
  ["json-escaped slashes", '{"url":"https:\\/\\/boards.greenhouse.io\\/embed\\/job_board?for=acme"}', ["greenhouse:acme"]],
  ["lever", '<a href="https://jobs.lever.co/acme/1234-abcd">x</a>', ["lever:acme"]],
  ["lever api", "https://api.lever.co/v0/postings/acme?mode=json", ["lever:acme"]],
  ["lever EU is flagged unsupported", "https://jobs.eu.lever.co/acme", ["lever:acme(eu region (unsupported))"]],
  ["ashby", "https://jobs.ashbyhq.com/acme/6f1e0f0a-0000-4000-8000-000000000000", ["ashby:acme"]],
  ["ashby api", "https://api.ashbyhq.com/posting-api/job-board/acme", ["ashby:acme"]],
  ["ashby encoded slug", "https://jobs.ashbyhq.com/Acme%20Co", ["ashby:Acme Co"]],
  ["workable", "https://apply.workable.com/acme-inc/j/ABC123DEF4/", ["workable:acme-inc"]],
  ["workable widget api", "https://apply.workable.com/api/v1/widget/accounts/acme-inc", ["workable:acme-inc"]],
  ["workable legacy subdomain", "https://acme.workable.com/", ["workable:acme"]],
  ["teamtailor subdomain", "https://acme.teamtailor.com/jobs", ["teamtailor:acme"]],
  ["teamtailor custom domain", '<script src="https://scripts.teamtailor-cdn.com/widgets/x.js"></script>', ["teamtailor:-(custom domain)"]],
  ["workday", "https://acme.wd3.myworkdayjobs.com/en-US/External_Careers/job/Toronto/x", ["workday:acme/External_Careers(wd3)"]],
  ["smartrecruiters", "https://careers.smartrecruiters.com/AcmeInc", ["smartrecruiters:AcmeInc"]],
  ["recruitee", "https://acme.recruitee.com/o/engineer", ["recruitee:acme"]],
  ["bamboohr", "https://acme.bamboohr.com/careers/12", ["bamboohr:acme"]],
  ["personio", "https://acme.jobs.personio.de/job/1", ["personio:acme"]],
  ["breezy", "https://acme.breezy.hr/p/abc", ["breezy:acme"]],
  ["jobvite", "https://jobs.jobvite.com/acme/job/oX", ["jobvite:acme"]],
  ["icims", "https://careers-acme.icims.com/jobs", ["icims:careers-acme"]],
  ["rippling", "https://ats.rippling.com/acme/jobs", ["rippling:acme"]],
];
for (const [name, text, expected] of cases) test(`signature: ${name}`, () => assert.deepEqual(top(text), expected));

test("false-positive guards: vendor marketing pages and path words that are not slugs", () => {
  for (const text of [
    "https://www.greenhouse.io/", "https://www.greenhouse.io/pricing", "https://boards.greenhouse.io/embed/job_board/js",
    "https://boards-api.greenhouse.io/v1/", "https://jobs.lever.co/", "https://www.lever.co/pricing", "https://jobs.ashbyhq.com/",
    "https://www.ashbyhq.com/blog", "https://apply.workable.com/api/v3/", "https://www.workable.com/", "https://www.teamtailor.com/en/",
    "https://app.teamtailor.com/login", "plain text with no urls at all",
  ]) assert.deepEqual(top(text), [], text);
});

test("summariseMatches: counts, groups case-insensitively, ranks named slugs and frequent evidence first", () => {
  const text = "https://jobs.lever.co/acme/1 https://jobs.lever.co/ACME/2 https://jobs.ashbyhq.com/other https://scripts.teamtailor-cdn.com/a.js " +
    "https://jobs.lever.co/acme/3";
  const ev = summariseMatches(findAtsMatches(text));
  assert.deepEqual(ev.map((e) => [e.vendor, e.slug, e.count]), [["lever", "acme", 3], ["ashby", "other", 1], ["teamtailor", null, 1]]);
});

test("normalizeForScan undoes common escaping", () => {
  assert.equal(normalizeForScan("a\\/b\\u002Fc&amp;d%2Fe"), "a/b/c&d/e");
});

// ---- link following helpers ------------------------------------------------------------------------------------

test("registrableDomain", () => {
  assert.equal(registrableDomain("jobs.elastic.co"), "elastic.co");
  assert.equal(registrableDomain("www.eqbank.ca"), "eqbank.ca");
  assert.equal(registrableDomain("a.b.example.co.uk"), "example.co.uk");
  assert.equal(registrableDomain("example.com"), "example.com");
  assert.equal(registrableDomain("localhost"), "localhost");
});

test("careerLinks: same site only, careers-ish only, no assets, no self-link, capped, jobs host first", () => {
  const html = `
    <a href="/about">About</a>
    <a href="/careers/team">Team</a>
    <a href="https://jobs.example.com/">All jobs</a>
    <a href="https://other.com/careers">elsewhere</a>
    <a href="/careers/brochure.pdf">pdf</a>
    <a href="/careers">self</a>
    <a href="mailto:jobs@example.com">mail</a>
    <a href="/join-us">Join us</a>
    <a href="/joint-venture">not careers</a>
    <a href="/jobs/engineering">eng</a>
    <a href="https://www.example.com/careers/a/b/c/d/e">deep</a>`;
  const links = careerLinks(html, "https://www.example.com/careers", 3);
  assert.equal(links.length, 3);
  assert.equal(links[0], "https://jobs.example.com/");
  for (const l of links) {
    assert.ok(!l.includes("other.com") && !l.endsWith(".pdf") && !l.includes("joint") && l !== "https://www.example.com/careers", l);
  }
});
