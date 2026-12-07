import { test } from "node:test";
import assert from "node:assert/strict";
import { excerpt, htmlToText } from "../src/text.ts";

test("strips tags and keeps paragraph breaks", () => {
  assert.equal(htmlToText("<p>Hello</p><p>World &amp; co</p>"), "Hello\n\nWorld & co");
});

test("Greenhouse-style entity-encoded HTML is decoded then stripped", () => {
  const enc = "&lt;p&gt;Build &lt;strong&gt;LLM&lt;/strong&gt; apps&lt;/p&gt;&lt;ul&gt;&lt;li&gt;Python&lt;/li&gt;&lt;/ul&gt;";
  assert.equal(htmlToText(enc, { encoded: true }), "Build LLM apps\n\nPython");
});

test("script/style blocks are removed with their contents", () => {
  assert.equal(htmlToText("a<script>alert('x')</script>b<style>p{}</style>c"), "a b c");
});

test("no markup survives, even when it only appears after decoding", () => {
  const out = htmlToText("&amp;lt;img src=x onerror=alert(1)&amp;gt; hi <b>there</b>");
  assert.ok(!/[<>]/.test(out), out);
  const out2 = htmlToText("&lt;script&gt;alert(1)&lt;/script&gt;ok", { encoded: true });
  assert.ok(!/[<>]/.test(out2), out2);
  assert.ok(out2.includes("ok"));
});

test("numeric entities and bad code points", () => {
  assert.equal(htmlToText("caf&#233; &#x1F600; &#0; &#xD800;"), "café 😀");
});

test("control characters are removed", () => {
  assert.equal(htmlToText("a\u0000b\u0007c\u001bd"), "abcd");
});

test("excerpt caps length on a word boundary and marks truncation", () => {
  const text = "word ".repeat(1000).trim();
  const e = excerpt(text, 100);
  assert.ok(e.length <= 101);
  assert.ok(e.endsWith("…"));
  assert.ok(!e.slice(0, -1).endsWith("wor"));
  assert.equal(excerpt("short", 100), "short");
});
