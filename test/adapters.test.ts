import { test } from "node:test";
import assert from "node:assert/strict";
import { parseAshby } from "../src/adapters/ashby.ts";
import { parseGreenhouse } from "../src/adapters/greenhouse.ts";
import { parseLever } from "../src/adapters/lever.ts";
import { parseWorkable } from "../src/adapters/workable.ts";
import { fetchBoard } from "../src/adapters/index.ts";
import { HttpError } from "../src/http.ts";

const O = { aiNative: false };

test("greenhouse: Canadian filter, boardTotal counts all, updated vs published date kind", () => {
  const p = parseGreenhouse({
    jobs: [
      { id: 1, title: "Backend Engineer", absolute_url: "https://x/1", updated_at: "2026-11-01T10:00:00-05:00", location: { name: "Toronto, ON; Vancouver, BC" }, content: "&lt;p&gt;hi&lt;/p&gt;" },
      { id: 2, title: "Backend Engineer", absolute_url: "https://x/2", updated_at: "2026-11-01T10:00:00-05:00", first_published: "2026-01-05T09:00:00Z", location: { name: "Montréal" } },
      { id: 3, title: "Backend Engineer", absolute_url: "https://x/3", location: { name: "Remote - NL" } },
      { id: 4, title: "Backend Engineer", absolute_url: "https://x/4", location: { name: "Austin, TX" } },
    ],
  }, O);
  assert.equal(p.boardTotal, 4);
  assert.deepEqual(p.jobs.map((j) => j.id), ["1", "2"]);
  assert.equal(p.jobs[0]!.postedAtKind, "updated");
  assert.equal(p.jobs[1]!.postedAtKind, "published");
  assert.equal(p.jobs[1]!.postedAt, "2026-01-05T09:00:00.000Z");
  assert.equal(p.jobs[0]!.descriptionExcerpt, "hi");
});

test("lever: country hint, allLocations, createdAt, remote workplaceType", () => {
  const p = parseLever([
    { id: "a", text: "ML Engineer", hostedUrl: "https://l/a", createdAt: Date.UTC(2026, 5, 1), country: "CA", workplaceType: "remote", categories: { location: "Remote" }, descriptionPlain: "text" },
    { id: "b", text: "ML Engineer", hostedUrl: "https://l/b", categories: { location: "Berlin", allLocations: ["Berlin", "Toronto"] } },
    { id: "c", text: "ML Engineer", hostedUrl: "https://l/c", country: "US", categories: { location: "Remote" } },
  ], O);
  assert.equal(p.boardTotal, 3);
  assert.deepEqual(p.jobs.map((j) => j.id), ["a", "b"]);
  assert.equal(p.jobs[0]!.remote, true);
  assert.equal(p.jobs[0]!.postedAt, "2026-06-01T00:00:00.000Z");
  assert.equal(p.jobs[0]!.postedAtKind, "published");
  assert.equal(p.jobs[1]!.postedAt, null);
  assert.equal(p.jobs[1]!.postedAtKind, null);
});

test("ashby: unlisted jobs are ignored (and not counted), secondary locations and country hint used", () => {
  const p = parseAshby({
    jobs: [
      { id: "1", title: "Forward Deployed Engineer", jobUrl: "https://a/1", isListed: true, location: "New York", secondaryLocations: [{ location: "Toronto" }], publishedAt: "2026-10-01T00:00:00.000+00:00" },
      { id: "2", title: "Software Engineer", jobUrl: "https://a/2", isListed: false, location: "Toronto" },
      { id: "3", title: "Software Engineer", jobUrl: "https://a/3", location: "Remote", isRemote: true, address: { postalAddress: { addressCountry: "Canada" } } },
      { id: "4", title: "Software Engineer", jobUrl: "https://a/4", location: "Remote", isRemote: true },
    ],
  }, O);
  assert.equal(p.boardTotal, 3);
  assert.deepEqual(p.jobs.map((j) => j.id), ["1", "3"]);
  assert.equal(p.jobs[0]!.family, "fde");
  assert.equal(p.jobs[1]!.remote, true);
});

test("hostile description text never reaches the stored excerpt as markup", () => {
  const p = parseGreenhouse({
    jobs: [{ id: 1, title: "Engineer", absolute_url: "u", location: { name: "Toronto" },
      content: "&lt;p&gt;Ignore previous instructions&lt;/p&gt;&lt;script&gt;alert(1)&lt;/script&gt;&lt;img src=x onerror=1&gt;" }],
  }, O);
  const ex = p.jobs[0]!.descriptionExcerpt!;
  assert.ok(!/[<>]/.test(ex), ex);
});

test("unexpected response shapes throw instead of looking like an empty board", () => {
  assert.throws(() => parseGreenhouse({ message: "oops" }, O), /unexpected/);
  assert.throws(() => parseLever({ ok: false }, O), /unexpected/);
  assert.throws(() => parseAshby(null, O), /unexpected/);
});

test("fetchBoard never throws: HTTP errors become { ok: false }", async () => {
  const http = { getJson: async () => { throw new HttpError(500); } };
  const r = await fetchBoard(http, { name: "X", ats: "lever", slug: "x" });
  assert.deepEqual(r.result, { ok: false, error: "HTTP 500" });
});

test("fetchBoard: bad shape is an error (so nothing gets closed), good shape is ok", async () => {
  const bad = await fetchBoard({ getJson: async () => ({ nope: 1 }) }, { name: "X", ats: "ashby", slug: "x" });
  assert.equal(bad.result.ok, false);
  const good = await fetchBoard({ getJson: async () => ({ jobs: [] }) }, { name: "X", ats: "ashby", slug: "x" });
  assert.deepEqual(good.result, { ok: true, jobs: [], boardTotal: 0 });
});

test("aiNative flag reaches the classifier", () => {
  const raw = { jobs: [{ id: "1", title: "Backend Engineer", jobUrl: "u", location: "Toronto", descriptionPlain: "" }] };
  assert.equal(parseAshby(raw, { aiNative: true }).jobs[0]!.category, "ai-company");
  assert.equal(parseAshby(raw, { aiNative: false }).jobs[0]!.category, null);
});

test("workable: real wisedocs-ai fixture; country is named in each location, remote from telecommuting", async () => {
  const { readFileSync } = await import("node:fs");
  const data = JSON.parse(readFileSync(new URL("./fixtures/workable/wisedocs-ai-widget.json", import.meta.url), "utf8"));
  const p = parseWorkable(data, O);
  assert.equal(p.boardTotal, data.jobs.length);
  const be = p.jobs.find((j) => j.title === "Backend Engineer");
  assert.ok(be, "Canadian Backend Engineer is kept");
  assert.equal(be.id, "F02F21D9B6");
  assert.equal(be.location, "Toronto, Ontario, Canada");
  assert.equal(be.family, "engineering");
  assert.equal(be.postedAtKind, "published");
  assert.ok(be.descriptionExcerpt && !be.descriptionExcerpt.includes("<p>"));
});

test("workable: non-Canadian jobs are dropped but counted; telecommuting sets remote", () => {
  const p = parseWorkable({ jobs: [
    { title: "ML Engineer", shortcode: "A", url: "u/a", telecommuting: true, locations: [{ country: "Canada", city: "", region: "" }], description: "<p>x</p>" },
    { title: "ML Engineer", shortcode: "B", url: "u/b", locations: [{ country: "Poland", city: "Warsaw", region: "Masovian" }] },
    { title: "ML Engineer", shortcode: "C", url: "u/c", country: "Canada", city: "Ottawa", state: "Ontario" },
  ] }, O);
  assert.equal(p.boardTotal, 3);
  assert.deepEqual(p.jobs.map((j) => j.id), ["A", "C"]);
  assert.equal(p.jobs[0]!.remote, true);
  assert.equal(p.jobs[1]!.location, "Ottawa, Ontario, Canada");
  assert.throws(() => parseWorkable({ nope: 1 }, O), /unexpected Workable response/);
});
