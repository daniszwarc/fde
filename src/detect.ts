import { ATS_LIST, discover, probeBoard, type Hit } from "./discover.ts";
import type { Http, Page, PageHttp } from "./http.ts";
import { careerLinks, findAtsMatches, registrableDomain, summariseMatches, type Evidence, type Match } from "./signatures.ts";
import type { Ats } from "./types.ts";

// `detect <careers-url>`: which ATS does a company's own careers page use?
//
// Evidence order: (1) ATS URLs in the redirect chain and the page, (2) the same in up to 3 same-site careers links
// when the page shows nothing, (3) as a clearly labelled GUESS only, discovery on the domain's name.
// Output contains only URLs and slugs extracted from the page, never page text, so a hostile page cannot
// smuggle instructions into the report.

export type DetectResult = {
  input: string;
  /** Pages actually fetched, in order. */
  pages: { url: string; status: number }[];
  evidence: Evidence[];
  /** Supported boards found in the evidence and fetched to confirm them. */
  confirmed: Hit[];
  /** Domain-name guesses (NOT evidence): shown only when the page had no ATS signature. */
  guesses: Hit[];
  notes: string[];
};

export type DetectOptions = { follow?: number; guess?: boolean; samples?: number };

export function normalizeUrl(input: string): string {
  const t = input.trim();
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(t) ? t : `https://${t}`;
}

const isSupported = (v: string): v is Ats => (ATS_LIST as string[]).includes(v);

export async function detect(http: Http & PageHttp, input: string, opts: DetectOptions = {}): Promise<DetectResult> {
  const follow = opts.follow ?? 3;
  const samples = opts.samples ?? 3;
  const res: DetectResult = { input, pages: [], evidence: [], confirmed: [], guesses: [], notes: [] };
  const matches: Match[] = [];

  const fetchPage = async (url: string): Promise<Page | null> => {
    try {
      const page = await http.getPage(url);
      res.pages.push({ url: page.url, status: page.status });
      if (page.status >= 400) res.notes.push(`HTTP ${page.status} for ${page.url}`);
      if (page.truncated) res.notes.push(`page was larger than the size cap; only the first part was scanned (${page.url})`);
      if (page.body === "" && page.status < 400) res.notes.push(`${page.url} is not a text page; nothing to scan`);
      // The redirect chain counts as evidence too: "careers.example.com" may simply redirect to the ATS.
      matches.push(...findAtsMatches(`${page.chain.join("\n")}\n${page.body}`));
      return page;
    } catch (e) {
      res.notes.push(`could not fetch ${url}: ${(e as Error).message}`);
      return null;
    }
  };

  const hasNamed = () => summariseMatches(matches).some((e) => e.slug !== null);

  const first = await fetchPage(normalizeUrl(input));
  if (first && !hasNamed()) {
    for (const link of careerLinks(first.body, first.url, follow)) {
      const page = await fetchPage(link);
      if (page && hasNamed()) break;
    }
  }

  res.evidence = summariseMatches(matches);

  // Confirm what we can: fetch the supported boards named in the evidence (at most 3).
  const seen = new Set<string>();
  for (const e of res.evidence) {
    if (res.confirmed.length >= 3) break;
    if (!e.slug || !isSupported(e.vendor) || e.note?.includes("unsupported")) continue;
    const key = `${e.vendor}/${e.slug.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    try {
      res.confirmed.push(await probeBoard(http, e.vendor, e.slug, samples));
    } catch (err) {
      res.notes.push(`found ${e.vendor}:${e.slug} in the page, but fetching that board failed: ${(err as Error).message}`);
    }
  }

  // Last resort, labelled as a guess: the domain's own name as a slug.
  if (opts.guess !== false && !hasNamed() && first) {
    const label = registrableDomain(new URL(first.url).hostname).split(".")[0]!;
    if (label.length >= 3) {
      const [d] = await discover(http, [label], { samples });
      res.guesses = d!.hits;
    }
  }
  return res;
}

export function formatDetect(results: { label: string | null; result: DetectResult }[]): string {
  const out: string[] = [];
  for (const { label, result: r } of results) {
    out.push(`== ${label ? `${label} · ` : ""}${r.input}`);
    out.push(`   fetched: ${r.pages.map((p) => `${p.url} (${p.status})`).join(" → ") || "nothing"}`);

    const named = r.evidence.filter((e) => e.slug !== null);
    const hints = r.evidence.filter((e) => e.slug === null);
    if (named.length === 0 && hints.length === 0) {
      out.push("   no ATS signature found in the page or its careers links.");
      out.push("   The page may build its job list with JavaScript. Open it in a browser, find a job's link, and paste that URL here.");
    }
    for (const e of named.slice(0, 4)) {
      const unsupported = !isSupported(e.vendor) || e.note?.includes("unsupported");
      out.push(
        `   ATS: ${e.vendor}${e.note ? ` (${e.note})` : ""} · slug "${e.slug}" · seen ${e.count}× e.g. ${e.example}` +
          (unsupported ? "   ← no adapter for this ATS yet" : ""),
      );
    }
    for (const e of hints) out.push(`   hint: ${e.vendor} scripts or links present (${e.note ?? "slug not visible"}); ${e.example}`);

    for (const h of r.confirmed) {
      out.push(
        `   confirmed ${h.ats}:${h.slug}${h.boardName ? ` · board name "${h.boardName}"` : ""} · ${h.totalJobs} jobs, ` +
          `${h.canadianJobs} Canadian (${h.canadianEngineeringOrFde} eng/FDE by title)`,
      );
      for (const s of h.samples) out.push(`        - ${s.title}${s.location ? `  [${s.location}]` : ""}`);
      if (h.totalJobs === 0) out.push("        responded but empty: check this is the right company");
      out.push(`   companies.json: { "name": ${JSON.stringify(label ?? "<company>")}, "ats": "${h.ats}", "slug": "${h.slug}" }`);
    }
    if (r.guesses.length > 0) {
      out.push("   NO page evidence. Guesses from the domain name only (unconfirmed, check the sample titles are this company):");
      for (const h of r.guesses) {
        out.push(`   guess ${h.ats}:${h.slug} · ${h.totalJobs} jobs, ${h.canadianJobs} Canadian`);
        for (const s of h.samples) out.push(`        - ${s.title}${s.location ? `  [${s.location}]` : ""}`);
      }
    }
    for (const n of r.notes) out.push(`   note: ${n}`);
    out.push("");
  }
  return out.join("\n");
}
