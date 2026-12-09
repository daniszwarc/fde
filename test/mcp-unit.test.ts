import { test } from "node:test";
import assert from "node:assert/strict";
import { SITE } from "../src/site/config.ts";
import { STALE_AFTER_HOURS, readEnv } from "../src/mcp/config.ts";
import { TokenBuckets } from "../src/mcp/ratelimit.ts";
import { cleanOut, fold, safeHttpsUrl } from "../src/mcp/sanitize.ts";
import { toJsonSchema, validate, type Spec } from "../src/mcp/validate.ts";

// ---- sanitising -------------------------------------------------------------------------------------------------

test("cleanOut removes control, bidi, zero-width and tag characters and collapses whitespace", () => {
  const dirty = "A\u0000B‮C​D⁦E﻿F\u{E0041}G\t\n  H I";
  assert.equal(cleanOut(dirty, 100), "ABCDEFG H I");
});

test("cleanOut truncates by code point with an ellipsis and never splits a pair", () => {
  assert.equal(cleanOut("abcdef", 10), "abcdef");
  assert.equal(cleanOut("abcdef", 4), "abc…");
  const emoji = "😀".repeat(10);
  const out = cleanOut(emoji, 4);
  assert.equal(Array.from(out).length, 4);
  assert.ok(out.endsWith("…"));
});

test("cleanOut keeps legitimate non-ASCII text and normalises to NFC", () => {
  assert.equal(cleanOut("Montréal – Québec", 50), "Montréal – Québec");
  assert.equal(cleanOut("é", 5), "é");
});

test("safeHttpsUrl accepts only https without credentials", () => {
  assert.equal(safeHttpsUrl("https://jobs.example.com/a"), "https://jobs.example.com/a");
  for (const bad of ["javascript:alert(1)", "http://x.example.com", "data:text/html,x", "https://u:p@x.example.com", "not a url", "ftp://x.example.com", ""]) {
    assert.equal(safeHttpsUrl(bad), null, bad);
  }
});

test("fold drops accents and case", () => {
  assert.equal(fold("Montréal"), "montreal");
});

// ---- validation -------------------------------------------------------------------------------------------------

const SPEC: Spec = {
  mode: { kind: "enum", values: ["a", "b"], description: "m" },
  name: { kind: "string", min: 2, max: 10, pattern: /^[a-z ]+$/, description: "n" },
  limit: { kind: "int", min: 1, max: 25, description: "l" },
  flag: { kind: "bool", description: "f" },
};
const bad = (input: unknown) => {
  const r = validate(SPEC, input);
  assert.equal(r.ok, false, JSON.stringify(input));
  return (r as { message: string }).message;
};

test("validate: accepts valid values, bounds included, and absent input", () => {
  assert.deepEqual(validate(SPEC, {}), { ok: true, value: {} });
  assert.deepEqual(validate(SPEC, undefined), { ok: true, value: {} });
  assert.deepEqual(validate(SPEC, null), { ok: true, value: {} });
  assert.deepEqual(validate(SPEC, { mode: "a", name: "ab", limit: 25, flag: false }), { ok: true, value: { mode: "a", name: "ab", limit: 25, flag: false } });
  assert.deepEqual(validate(SPEC, { name: "  ab  " }), { ok: true, value: { name: "ab" } }, "trimmed");
  assert.deepEqual(validate(SPEC, { limit: 1 }), { ok: true, value: { limit: 1 } });
});

test("validate: rejects one past each bound, wrong types and odd numbers", () => {
  bad({ limit: 0 });
  bad({ limit: 26 });
  bad({ limit: 1000 });
  bad({ limit: -1 });
  bad({ limit: 1.5 });
  bad({ limit: "10" });
  bad({ limit: null });
  bad({ limit: [10] });
  bad({ limit: Number.NaN });
  bad({ limit: 1e999 });
  bad({ mode: "c" });
  bad({ mode: ["a"] });
  bad({ mode: 1 });
  bad({ name: "a" });
  bad({ name: "a".repeat(11) });
  bad({ name: "UPPER" });
  bad({ name: 5 });
  bad({ flag: "true" });
  bad({ flag: 1 });
});

test("validate: rejects non-objects, arrays, unknown and prototype keys", () => {
  bad([]);
  bad("limit=5");
  bad(5);
  bad({ extra: 1 });
  bad(JSON.parse('{"__proto__": {"limit": 1}}'));
  bad(JSON.parse('{"constructor": 1}'));
  bad(JSON.parse('{"toString": 1}'));
});

test("validate: hostile strings are refused by the character allow-list", () => {
  for (const s of ["x' OR '1'='1", "ab\u0000cd", "ab\ncd", "<script>", "ab‮cd", "x".repeat(100000)]) bad({ name: s });
});

test("validate: messages name the parameter and never echo supplied values or keys", () => {
  assert.match(bad({ limit: "zzzSECRETzzz" }), /'limit' must be an integer from 1 to 25/);
  for (const m of [bad({ limit: "zzzSECRETzzz" }), bad({ name: "zzzSECRETzzz!!" }), bad({ zzzKEYzzz: 1 }), bad({ mode: "zzzSECRETzzz" })]) {
    assert.doesNotMatch(m, /zzz/);
  }
});

test("toJsonSchema comes from the same spec and forbids extra properties", () => {
  const s = toJsonSchema(SPEC) as any;
  assert.equal(s.type, "object");
  assert.equal(s.additionalProperties, false);
  assert.deepEqual(s.properties.limit, { type: "integer", minimum: 1, maximum: 25, description: "l" });
  assert.deepEqual(s.properties.mode.enum, ["a", "b"]);
  assert.equal(s.properties.name.maxLength, 10);
});

// ---- rate limiter (injected clock, no sleeping) -----------------------------------------------------------------------

function limiter(over: Partial<{ perMinute: number; burst: number; maxKeys: number }> = {}) {
  let t = 1_000_000;
  const l = new TokenBuckets({ perMinute: 60, burst: 3, maxKeys: 100, now: () => t, ...over });
  return { l, advance: (ms: number) => { t += ms; } };
}

test("rate limiter: burst allowed, then refused with a Retry-After, then refills", () => {
  const { l, advance } = limiter();
  for (let i = 0; i < 3; i++) assert.deepEqual(l.take("a", 1), { ok: true });
  const r = l.take("a", 1);
  assert.deepEqual(r, { ok: false, retryAfterSec: 1 });
  advance(1000);
  assert.deepEqual(l.take("a", 1), { ok: true });
  assert.equal(l.take("a", 1).ok, false);
  advance(60_000);
  for (let i = 0; i < 3; i++) assert.deepEqual(l.take("a", 1), { ok: true }, "refilled to the burst, not beyond");
  assert.equal(l.take("a", 1).ok, false);
});

test("rate limiter: clients are independent, and a refused request spends nothing", () => {
  const { l, advance } = limiter({ burst: 1 });
  assert.equal(l.take("a", 1).ok, true);
  assert.equal(l.take("a", 1).ok, false);
  assert.equal(l.take("b", 1).ok, true);
  advance(500);
  assert.equal(l.take("a", 1).ok, false, "half a token is not enough");
  advance(500);
  assert.equal(l.take("a", 1).ok, true);
});

test("rate limiter: fractional costs and the retry hint", () => {
  const { l } = limiter({ perMinute: 6, burst: 1 }); // 0.1 token per second
  assert.equal(l.take("a", 1).ok, true);
  const r = l.take("a", 0.5);
  assert.deepEqual(r, { ok: false, retryAfterSec: 5 });
});

test("rate limiter: the key table is capped under a flood of distinct keys", () => {
  const { l } = limiter({ maxKeys: 50 });
  for (let i = 0; i < 10_000; i++) l.take(`k${i}`, 1);
  assert.equal(l.size, 50);
});

// ---- configuration ------------------------------------------------------------------------------------------------

test("the stale threshold equals the website's", () => {
  assert.equal(STALE_AFTER_HOURS, SITE.staleAfterHours);
});

test("readEnv: requires the database path, validates the port, defaults to no origins", () => {
  assert.throws(() => readEnv({}), /PUBLIC_DB_PATH/);
  assert.throws(() => readEnv({ PUBLIC_DB_PATH: "/x", PORT: "0" }), /PORT/);
  assert.throws(() => readEnv({ PUBLIC_DB_PATH: "/x", PORT: "abc" }), /PORT/);
  const e = readEnv({ PUBLIC_DB_PATH: "/x" });
  assert.deepEqual([e.port, e.allowedOrigins, e.trustProxy], [8080, [], false]);
  assert.equal(readEnv({ PUBLIC_DB_PATH: "/x", TRUST_PROXY: "1", ALLOWED_ORIGINS: "https://a.example, https://b.example" }).allowedOrigins.length, 2);
});
