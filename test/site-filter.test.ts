import { test } from "node:test";
import assert from "node:assert/strict";
import { AGE_OPTIONS, DEFAULT_AGE_DAYS } from "../src/site/config.ts";
import { defaultState, formatShowing, hoursSince, matches, normalize, parseState, serializeState } from "../site/assets/filter.js";

const DAY = 86400;
// The same numbers the page hands to the script (see the JSON block in render.ts).
const CFG = { defaultAge: DEFAULT_AGE_DAYS, ageOptions: [...AGE_OPTIONS] };
const D = () => defaultState(CFG);

const J = (o: Partial<{ category: string; remote: boolean; intern: boolean; company: string; q: string; age: number }> = {}) => ({
  category: "ai-engineer",
  remote: false,
  intern: false,
  company: "Acme",
  q: normalize("Applied AI Engineer Acme Toronto Montréal"),
  age: 5 * DAY,
  ...o,
});

test("config: the default age is one of the offered options", () => {
  assert.ok((AGE_OPTIONS as readonly number[]).includes(DEFAULT_AGE_DAYS));
  assert.equal(D().age, DEFAULT_AGE_DAYS);
});

test("defaults: internships hidden, everything else open", () => {
  const s = D();
  assert.equal(matches(J(), s), true);
  assert.equal(matches(J({ intern: true }), s), false);
  assert.equal(matches(J({ intern: true }), { ...s, interns: true }), true);
});

test("search: every word must match, ignoring case and accents", () => {
  const s = { ...D(), q: "montreal ENGINEER" };
  assert.equal(matches(J(), s), true);
  assert.equal(matches(J(), { ...s, q: "montreal designer" }), false);
  assert.equal(matches(J(), { ...s, q: "  acme  " }), true);
});

test("category, company and remote filters", () => {
  assert.equal(matches(J({ category: "fde" }), { ...D(), cat: "ai-engineer" }), false);
  assert.equal(matches(J({ category: "fde" }), { ...D(), cat: "fde" }), true);
  assert.equal(matches(J(), { ...D(), company: "Other" }), false);
  assert.equal(matches(J(), { ...D(), company: "Acme" }), true);
  assert.equal(matches(J(), { ...D(), remote: true }), false);
  assert.equal(matches(J({ remote: true }), { ...D(), remote: true }), true);
});

// ---- age ------------------------------------------------------------------------------------------------------

for (const days of [30, 60, 90]) {
  test(`age boundary: a job exactly ${days} days old is inside "Last ${days} days", one second older is not`, () => {
    const s = { ...D(), age: days };
    assert.equal(matches(J({ age: days * DAY }), s), true, "exactly on the line");
    assert.equal(matches(J({ age: days * DAY - 1 }), s), true);
    assert.equal(matches(J({ age: days * DAY + 1 }), s), false, "one second past the line");
    assert.equal(matches(J({ age: 0 }), s), true, "brand new");
  });
}

test("each shorter window is stricter than the next", () => {
  const job = J({ age: 45 * DAY });
  assert.equal(matches(job, { ...D(), age: 30 }), false);
  assert.equal(matches(job, { ...D(), age: 60 }), true);
  assert.equal(matches(job, { ...D(), age: 90 }), true);
});

test('"Any time" (age = null) shows even very old jobs', () => {
  assert.equal(matches(J({ age: 900 * DAY }), { ...D(), age: null }), true);
  assert.equal(matches(J({ age: 900 * DAY }), D()), false);
});

test("age combines with the other filters", () => {
  const old = J({ age: 200 * DAY, category: "fde", remote: true });
  assert.equal(matches(old, { ...D(), cat: "fde", remote: true }), false);
  assert.equal(matches(old, { ...D(), cat: "fde", remote: true, age: null }), true);
  assert.equal(matches(J({ age: 10 * DAY, intern: true }), { ...D(), age: null }), false, "interns stay hidden");
});

// ---- URL state ------------------------------------------------------------------------------------------------

test("URL state round-trips and only stores differences from the defaults", () => {
  assert.equal(serializeState(D(), CFG), "");
  const s = { q: "ml ops", cat: "fde", company: "Cohere", remote: true, interns: true, age: 60 };
  assert.deepEqual(parseState(serializeState(s, CFG), CFG), s);
  assert.deepEqual(parseState("?q=a&cat=ai-dev", CFG), { ...D(), q: "a", cat: "ai-dev" });
});

test("age in the URL: ?age=60, ?age=all, the default is not written, junk falls back to the default", () => {
  assert.equal(parseState("?age=60", CFG).age, 60);
  assert.equal(parseState("?age=30", CFG).age, 30);
  assert.equal(parseState("?age=all", CFG).age, null);
  assert.equal(parseState("", CFG).age, DEFAULT_AGE_DAYS);
  assert.equal(serializeState({ ...D(), age: 60 }, CFG), "age=60");
  assert.equal(serializeState({ ...D(), age: null }, CFG), "age=all");
  assert.equal(serializeState({ ...D(), age: DEFAULT_AGE_DAYS }, CFG), "", "default does not clutter the URL");
  assert.equal(serializeState(parseState(`?age=${DEFAULT_AGE_DAYS}`, CFG), CFG), "", "an explicit default is normalised away");
  for (const junk of ["45", "0", "-30", "abc", "30days", "1e2", "", "ALL", " 60"]) {
    assert.equal(parseState(`?age=${encodeURIComponent(junk)}`, CFG).age, DEFAULT_AGE_DAYS, JSON.stringify(junk));
  }
});

test("a shared link reproduces the whole view", () => {
  const s = { q: "forward", cat: "fde", company: "Camunda", remote: true, interns: false, age: null };
  const link = "?" + serializeState(s, CFG);
  assert.equal(link, "?q=forward&cat=fde&company=Camunda&remote=1&age=all");
  assert.deepEqual(parseState(link, CFG), s);
});

test("parseState ignores unknown categories and caps long input", () => {
  assert.equal(parseState("?cat=<script>", CFG).cat, "");
  assert.equal(parseState("?cat=nope", CFG).cat, "");
  assert.equal(parseState("?q=" + "x".repeat(500), CFG).q.length, 100);
  assert.equal(parseState("?remote=yes", CFG).remote, false);
});

test("hoursSince and formatShowing", () => {
  assert.equal(hoursSince("2026-12-08T00:00:00Z", Date.parse("2026-12-08T12:00:00Z")), 12);
  assert.equal(hoursSince("garbage", 0), Infinity);
  const words = { one: "job", many: "jobs" };
  assert.equal(formatShowing("Showing {n} of {total} {jobs}", 3, 107, words), "Showing 3 of 107 jobs");
  assert.equal(formatShowing("Showing {n} of {total} {jobs}", 1, 1, words), "Showing 1 of 1 job");
});
