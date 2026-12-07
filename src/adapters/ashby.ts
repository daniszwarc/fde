import { normalizeBoard, str, type ParsedBoard, type RawJob } from "../normalize.ts";
import type { Http } from "../http.ts";

type AshbyJob = {
  id?: string;
  title?: string;
  jobUrl?: string;
  isListed?: boolean;
  isRemote?: boolean;
  publishedAt?: string;
  location?: string;
  secondaryLocations?: { location?: string }[];
  address?: { postalAddress?: { addressCountry?: string } };
  descriptionPlain?: string;
};

export function parseAshby(data: unknown, opts: { aiNative: boolean }): ParsedBoard {
  const jobs = (data as { jobs?: unknown } | null)?.jobs;
  if (!Array.isArray(jobs)) throw new Error("unexpected Ashby response shape (no jobs array)");
  const raws: RawJob[] = (jobs as AshbyJob[])
    .filter((j) => j.isListed !== false)
    .map((j) => ({
      id: str(j.id),
      title: str(j.title),
      url: str(j.jobUrl),
      locations: [str(j.location), ...(j.secondaryLocations ?? []).map((l) => str(l.location))].filter(Boolean),
      countryHint: j.address?.postalAddress?.addressCountry ?? null,
      remoteHint: j.isRemote === true,
      postedAt: str(j.publishedAt) || null,
      postedAtKind: "published" as const,
      bodyText: str(j.descriptionPlain),
    }));
  return normalizeBoard(raws, opts);
}

export async function fetchAshby(http: Http, slug: string, opts: { aiNative: boolean }) {
  const raw = await http.getJson(`https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(slug)}`);
  return { raw, parsed: parseAshby(raw, opts) };
}
