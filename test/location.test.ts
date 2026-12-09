import { test } from "node:test";
import assert from "node:assert/strict";
import { matchLocation } from "../src/location.ts";

const ca = (loc: string | string[], country?: string | null) => matchLocation(Array.isArray(loc) ? loc : [loc], country).canadian;

test("Canada named explicitly: country, province, city", () => {
  for (const l of [
    "Canada", "Remote (Canada)", "Toronto Headquarters", "Toronto, ON", "Montréal, QC", "Montreal",
    "Vancouver, BC", "Vancouver, British Columbia", "Ottawa | Paris", "Kitchener-Waterloo, ON; Toronto, ON",
    "Victoria, BC", "London, ON", "Quebec City, Québec", "Calgary, AB, Canada", "St. John's, NL",
  ]) assert.equal(ca(l), true, l);
});

test("multi-location strings: one Canadian entry is enough", () => {
  assert.equal(ca("San Francisco | New York | Paris | Toronto | Montreal"), true);
  assert.equal(ca("London | Europe | New York"), false);
});

test("false positives from the first run's regex are gone", () => {
  for (const l of [
    "Remote - NL", // Netherlands, not Newfoundland
    "Lima, PE", // Peru
    "Bratislava, SK", // Slovakia
    "Victoria, Australia", // not Victoria, BC
    "Vancouver, WA", // Washington State
    "Ottawa, IL",
    "Remote on the east coast", // the English word "on"
    "Work on site, US",
    "Austin, TX",
  ]) assert.equal(ca(l), false, l);
});

test("'Remote' without Canada does not count (decision: Canada must be named)", () => {
  for (const l of ["Remote", "Remote, North America", "Remote - Americas", "Remote (US time zones)"]) {
    assert.equal(ca(l), false, l);
  }
});

test("structured country wins when the free text is vague", () => {
  assert.equal(ca("Remote", "CA"), true);
  assert.equal(ca("Remote", "Canada"), true);
  assert.equal(ca("Remote", "US"), false);
  assert.equal(ca("Remote", null), false);
});

test("ambiguous codes need a Canadian city or province next to them", () => {
  assert.equal(ca("Halifax, NS"), true);
  assert.equal(ca("Regina, SK"), true);
  assert.equal(ca("Charlottetown, PE"), true);
  assert.equal(ca("Amsterdam, NL"), false);
});

test("remote flag", () => {
  assert.deepEqual(matchLocation(["Remote (Canada)"]), { canadian: true, remote: true });
  assert.deepEqual(matchLocation(["Toronto, ON"]), { canadian: true, remote: false });
  assert.equal(matchLocation(["Montréal | Télétravail"]).remote, true);
});

test("empty input", () => {
  assert.deepEqual(matchLocation([]), { canadian: false, remote: false });
  assert.deepEqual(matchLocation([""]), { canadian: false, remote: false });
});

// ---- provincesOf (used by the MCP server's province filter) ----------------------------------------------------

import { provincesOf } from "../src/location.ts";

test("provincesOf: names, codes and cities, across several places", () => {
  assert.deepEqual(provincesOf(["Toronto"]), ["ON"]);
  assert.deepEqual(provincesOf(["Toronto, ON"]), ["ON"]);
  assert.deepEqual(provincesOf(["Kitchener-Waterloo, ON; Toronto, ON"]), ["ON"]);
  assert.deepEqual(provincesOf(["London | New York | Paris | Toronto | Montreal"]), ["ON", "QC"]);
  assert.deepEqual(provincesOf(["Montréal"]), ["QC"]);
  assert.deepEqual(provincesOf(["Quebec City, Québec"]), ["QC"]);
  assert.deepEqual(provincesOf(["Vancouver, British Columbia", "Calgary, AB"]), ["AB", "BC"]);
  assert.deepEqual(provincesOf(["St. John's, NL"]), ["NL"]);
  assert.deepEqual(provincesOf(["Halifax"]), ["NS"]);
});

test("provincesOf: Canada-wide and remote text names no province", () => {
  for (const l of ["Canada", "Remote (Canada)", "Remote US & Canada", "Europe", "United States | Canada"]) {
    assert.deepEqual(provincesOf([l]), [], l);
  }
});

test("provincesOf: other countries' codes and look-alikes are not provinces", () => {
  for (const l of ["Vancouver, WA", "Ottawa, IL", "Lima, PE", "Bratislava, SK", "Remote - NL", "Victoria, Australia", "Austin, TX"]) {
    assert.deepEqual(provincesOf([l]), [], l);
  }
});
