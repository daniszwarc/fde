import { htmlToText } from "../text.ts";
import { normalizeBoard, str, type ParsedBoard, type RawJob } from "../normalize.ts";
import type { Http } from "../http.ts";

type WkLocation = { country?: string; city?: string; region?: string; hidden?: boolean };
type WkJob = {
  title?: string;
  shortcode?: string;
  url?: string;
  telecommuting?: boolean;
  published_on?: string;
  created_at?: string;
  country?: string;
  city?: string;
  state?: string;
  locations?: WkLocation[];
  description?: string;
};

const place = (l: WkLocation): string => [l.city, l.region, l.country].map(str).filter(Boolean).join(", ");

/**
 * Workable's public widget endpoint with ?details=true returns every posting with its full HTML description
 * in a single request (no per-job calls, no POST). Country is spelled out in each location, so Canada is
 * "named explicitly" and no structured country hint is needed.
 */
export function parseWorkable(data: unknown, opts: { aiNative: boolean }): ParsedBoard {
  const jobs = (data as { jobs?: unknown } | null)?.jobs;
  if (!Array.isArray(jobs)) throw new Error("unexpected Workable response shape (no jobs array)");
  const raws: RawJob[] = (jobs as WkJob[]).map((j) => {
    const locs = (j.locations ?? []).filter((l) => !l.hidden).map(place).filter(Boolean);
    if (locs.length === 0) locs.push(place({ city: j.city, region: j.state, country: j.country }));
    const posted = str(j.published_on) || str(j.created_at) || null;
    return {
      id: str(j.shortcode),
      title: str(j.title),
      url: str(j.url),
      locations: locs,
      remoteHint: j.telecommuting === true,
      postedAt: posted,
      postedAtKind: posted ? "published" : null,
      bodyText: htmlToText(str(j.description)),
    };
  });
  return normalizeBoard(raws, opts);
}

export async function fetchWorkable(http: Http, slug: string, opts: { aiNative: boolean; withBody?: boolean }) {
  const q = opts.withBody === false ? "" : "?details=true";
  const raw = await http.getJson(`https://apply.workable.com/api/v1/widget/accounts/${encodeURIComponent(slug)}${q}`);
  return { raw, parsed: parseWorkable(raw, opts) };
}
