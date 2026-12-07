import { normalizeBoard, str, type ParsedBoard, type RawJob } from "../normalize.ts";
import type { Http } from "../http.ts";

type LeverJob = {
  id?: string;
  text?: string;
  hostedUrl?: string;
  createdAt?: number;
  country?: string;
  workplaceType?: string;
  descriptionPlain?: string;
  categories?: { location?: string; allLocations?: string[] };
};

export function parseLever(data: unknown, opts: { aiNative: boolean }): ParsedBoard {
  if (!Array.isArray(data)) throw new Error("unexpected Lever response shape (not an array)");
  const raws: RawJob[] = (data as LeverJob[]).map((j) => {
    const locs = j.categories?.allLocations?.length ? j.categories.allLocations : [str(j.categories?.location)];
    return {
      id: str(j.id),
      title: str(j.text),
      url: str(j.hostedUrl),
      locations: locs.map(str),
      countryHint: j.country ?? null,
      remoteHint: j.workplaceType === "remote",
      postedAt: typeof j.createdAt === "number" ? new Date(j.createdAt).toISOString() : null,
      postedAtKind: "published",
      bodyText: str(j.descriptionPlain),
    };
  });
  return normalizeBoard(raws, opts);
}

export async function fetchLever(http: Http, slug: string, opts: { aiNative: boolean }) {
  const raw = await http.getJson(`https://api.lever.co/v0/postings/${encodeURIComponent(slug)}?mode=json`);
  return { raw, parsed: parseLever(raw, opts) };
}
