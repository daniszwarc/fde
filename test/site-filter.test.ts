import { test } from "node:test";
import assert from "node:assert/strict";
import { defaultState, formatShowing, hoursSince, matches, normalize, parseState, serializeState } from "../site/assets/filter.js";

const J = (o: Partial<{ category: string; remote: boolean; intern: boolean; company: string; q: string }> = {}) => ({
  category: "ai-engineer",
  remote: false,
  intern: false,
  company: "Acme",
  q: normalize("Applied AI Engineer Acme Toronto Montréal"),
  ...o,
});

test("defaults: internships hidden, everything else open", () => {
  const s = defaultState();
  assert.equal(matches(J(), s), true);
  assert.equal(matches(J({ intern: true }), s), false);
  assert.equal(matches(J({ intern: true }), { ...s, interns: true }), true);
});

test("search: every word must match, ignoring case and accents", () => {
  const s = { ...defaultState(), q: "montreal ENGINEER" };
  assert.equal(matches(J(), s), true);
  assert.equal(matches(J(), { ...s, q: "montreal designer" }), false);
  assert.equal(matches(J(), { ...s, q: "  acme  " }), true);
});

test("category, company and remote filters", () => {
  assert.equal(matches(J({ category: "fde" }), { ...defaultState(), cat: "ai-engineer" }), false);
  assert.equal(matches(J({ category: "fde" }), { ...defaultState(), cat: "fde" }), true);
  assert.equal(matches(J(), { ...defaultState(), company: "Other" }), false);
  assert.equal(matches(J(), { ...defaultState(), company: "Acme" }), true);
  assert.equal(matches(J(), { ...defaultState(), remote: true }), false);
  assert.equal(matches(J({ remote: true }), { ...defaultState(), remote: true }), true);
});

test("URL state round-trips and only stores differences from the defaults", () => {
  assert.equal(serializeState(defaultState()), "");
  const s = { q: "ml ops", cat: "fde", company: "Cohere", remote: true, interns: true };
  assert.deepEqual(parseState(serializeState(s)), s);
  assert.deepEqual(parseState("?q=a&cat=ai-dev"), { ...defaultState(), q: "a", cat: "ai-dev" });
});

test("parseState ignores unknown categories and caps long input", () => {
  assert.equal(parseState("?cat=<script>").cat, "");
  assert.equal(parseState("?cat=nope").cat, "");
  assert.equal(parseState("?q=" + "x".repeat(500)).q.length, 100);
  assert.equal(parseState("?remote=yes").remote, false);
});

test("hoursSince and formatShowing", () => {
  assert.equal(hoursSince("2026-12-08T00:00:00Z", Date.parse("2026-12-08T12:00:00Z")), 12);
  assert.equal(hoursSince("garbage", 0), Infinity);
  const words = { one: "job", many: "jobs" };
  assert.equal(formatShowing("Showing {n} of {total} {jobs}", 3, 107, words), "Showing 3 of 107 jobs");
  assert.equal(formatShowing("Showing {n} of {total} {jobs}", 1, 1, words), "Showing 1 of 1 job");
});
