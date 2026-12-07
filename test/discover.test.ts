import { test } from "node:test";
import assert from "node:assert/strict";
import { discover, formatDiscovery, slugVariants } from "../src/discover.ts";
import { HttpError, type Http } from "../src/http.ts";

test("slugVariants: spaces, punctuation, accents, dedupe, cap", () => {
  assert.deepEqual(slugVariants("Wealth Simple"), ["wealthsimple", "wealth-simple", "wealth_simple"]);
  assert.deepEqual(slugVariants("cohere"), ["cohere"]);
  assert.deepEqual(slugVariants("Élan & Co."), ["elanandco", "elan-and-co", "elan_and_co"]);
  assert.deepEqual(slugVariants("  "), []);
  assert.deepEqual(slugVariants("../etc/passwd"), ["etcpasswd", "etc-passwd", "etc_passwd"]);
});

function routedHttp(routes: Record<string, unknown>, log: string[] = []): Http {
  return {
    async getJson(url) {
      log.push(url);
      const hit = Object.entries(routes).find(([k]) => url === k);
      if (!hit) throw new HttpError(404);
      return hit[1];
    },
  };
}

const GH = "https://boards-api.greenhouse.io/v1/boards";
const ghJobs = {
  jobs: [
    { id: 1, title: "Staff Engineer, Payments", absolute_url: "u1", location: { name: "Toronto, ON" } },
    { id: 2, title: "Account Executive", absolute_url: "u2", location: { name: "Toronto, ON" } },
    { id: 3, title: "Engineer, Search", absolute_url: "u3", location: { name: "Austin, TX" } },
  ],
};

test("discover: reports which ATS responds, with board name and sample titles", async () => {
  const log: string[] = [];
  const http = routedHttp({
    [`${GH}/clio/jobs`]: ghJobs,
    [`${GH}/clio`]: { name: "Clio - Legal Technology" },
  }, log);
  const [r] = await discover(http, ["Clio"], { samples: 5 });
  assert.equal(r!.hits.length, 1);
  const h = r!.hits[0]!;
  assert.equal(h.ats, "greenhouse");
  assert.equal(h.boardName, "Clio - Legal Technology");
  assert.equal(h.totalJobs, 3);
  assert.equal(h.canadianJobs, 2);
  assert.equal(h.canadianEngineeringOrFde, 1);
  assert.deepEqual(h.samples.map((s) => s.title), ["Staff Engineer, Payments", "Account Executive"]);
  assert.equal(h.sampleSource, "canadian");
  assert.deepEqual(r!.misses.map((m) => m.ats).sort(), ["ashby", "lever", "workable"]);

  const text = formatDiscovery([r!]);
  assert.match(text, /\[greenhouse\] slug "clio" · board name: "Clio - Legal Technology"/);
  assert.match(text, /Staff Engineer, Payments {2}\[Toronto, ON\]/);
  assert.match(text, /"ats": "greenhouse", "slug": "clio"/);
});

test("discover: samples put engineering/FDE titles first, even when the API lists them last", async () => {
  const http = routedHttp({
    "https://api.ashbyhq.com/posting-api/job-board/acme": { jobs: [
      { id: "1", title: "Office Manager", jobUrl: "u", location: "Toronto" },
      { id: "2", title: "Account Executive", jobUrl: "u", location: "Toronto" },
      { id: "3", title: "Forward Deployed Engineer", jobUrl: "u", location: "Toronto" },
    ] },
  });
  const [r] = await discover(http, ["acme"], { samples: 2 });
  assert.equal(r!.hits[0]!.samples[0]!.title, "Forward Deployed Engineer");
  assert.equal(r!.hits[0]!.samples.length, 2);
});

test("discover: when a board has no Canadian jobs it still shows sample titles, labelled as any location", async () => {
  const http = routedHttp({
    "https://api.lever.co/v0/postings/acme?mode=json": [{ id: "a", text: "Engineer", hostedUrl: "u", categories: { location: "Berlin" } }],
  });
  const [r] = await discover(http, ["acme"]);
  assert.equal(r!.hits[0]!.canadianJobs, 0);
  assert.equal(r!.hits[0]!.sampleSource, "any");
  assert.match(formatDiscovery([r!]), /no Canadian jobs; any location/);
});

test("discover: tries slug variants in order and stops after the first that responds", async () => {
  const log: string[] = [];
  const http = routedHttp({
    "https://api.ashbyhq.com/posting-api/job-board/wealth-simple": { jobs: [] },
  }, log);
  const [r] = await discover(http, ["Wealth Simple"]);
  assert.equal(r!.hits[0]!.slug, "wealth-simple");
  assert.equal(log.filter((u) => u.includes("ashbyhq.com")).length, 2); // wealthsimple (404), wealth-simple (hit); wealth_simple never tried
  assert.match(formatDiscovery([r!]), /responded but empty/);
});

test("discover: no match anywhere says so, and non-404 failures are shown", async () => {
  const http: Http = {
    async getJson(url) {
      if (url.includes("lever")) throw new HttpError(500);
      throw new HttpError(404);
    },
  };
  const [r] = await discover(http, ["Nowhere Inc"]);
  assert.equal(r!.hits.length, 0);
  const text = formatDiscovery([r!]);
  assert.match(text, /no match on Greenhouse, Lever or Ashby/);
  assert.match(text, /\[lever\] "nowhereinc": HTTP 500/);
});

test("discover: a malformed 200 response is a miss, not a hit", async () => {
  const http = routedHttp({ "https://api.ashbyhq.com/posting-api/job-board/odd": { error: "x" } });
  const [r] = await discover(http, ["odd"]);
  assert.equal(r!.hits.length, 0);
  assert.match(r!.misses.find((m) => m.ats === "ashby")!.reason, /unexpected/);
});

test("parseExplicit: ats:slug, dotted slugs allowed, path tricks and unknown ATSs refused", async () => {
  const { parseExplicit } = await import("../src/discover.ts");
  assert.deepEqual(parseExplicit("ashby:mistral.ai"), { ats: "ashby", slug: "mistral.ai" });
  assert.deepEqual(parseExplicit("workable:wisedocs-ai"), { ats: "workable", slug: "wisedocs-ai" });
  assert.equal(parseExplicit("ashby:.."), null);
  assert.equal(parseExplicit("ashby:.hidden"), null);
  assert.equal(parseExplicit("ashby:a/b"), null);
  assert.equal(parseExplicit("teamtailor:multiversecomputing"), null);
});
