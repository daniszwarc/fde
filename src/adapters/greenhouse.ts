import { htmlToText } from "../text.ts";
import { normalizeBoard, str, type ParsedBoard, type RawJob } from "../normalize.ts";
import type { Http } from "../http.ts";

type GhJob = {
  id?: number | string;
  title?: string;
  absolute_url?: string;
  updated_at?: string;
  first_published?: string;
  location?: { name?: string };
  content?: string;
};

/** Greenhouse: `first_published` is a real publish date when present; otherwise only `updated_at` exists. */
export function parseGreenhouse(data: unknown, opts: { aiNative: boolean }): ParsedBoard {
  const jobs = (data as { jobs?: unknown } | null)?.jobs;
  if (!Array.isArray(jobs)) throw new Error("unexpected Greenhouse response shape (no jobs array)");
  const raws: RawJob[] = (jobs as GhJob[]).map((j) => {
    const published = str(j.first_published) || null;
    return {
      id: String(j.id ?? ""),
      title: str(j.title),
      url: str(j.absolute_url),
      locations: [str(j.location?.name)],
      postedAt: published ?? (str(j.updated_at) || null),
      postedAtKind: published ? "published" : "updated",
      bodyText: htmlToText(str(j.content), { encoded: true }),
    };
  });
  return normalizeBoard(raws, opts);
}

export async function fetchGreenhouse(http: Http, slug: string, opts: { aiNative: boolean; withBody?: boolean }) {
  const q = opts.withBody === false ? "" : "?content=true";
  const raw = await http.getJson(`https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(slug)}/jobs${q}`);
  return { raw, parsed: parseGreenhouse(raw, opts) };
}

/** Greenhouse exposes the board's display name, which is the best way to confirm a slug is the right company. */
export async function greenhouseBoardName(http: Http, slug: string): Promise<string | null> {
  try {
    const data = (await http.getJson(`https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(slug)}`)) as { name?: unknown };
    return str(data?.name) || null;
  } catch {
    return null;
  }
}
