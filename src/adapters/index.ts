import type { Http } from "../http.ts";
import type { BoardResult, Company } from "../types.ts";
import { fetchAshby } from "./ashby.ts";
import { fetchGreenhouse } from "./greenhouse.ts";
import { fetchLever } from "./lever.ts";
import { fetchWorkable } from "./workable.ts";

/** Fetch one board. Never throws: failures come back as { ok: false } so a bad board cannot close jobs. */
export async function fetchBoard(http: Http, c: Company): Promise<{ result: BoardResult; raw?: unknown }> {
  const opts = { aiNative: c.aiNative === true };
  try {
    const { raw, parsed } =
      c.ats === "greenhouse" ? await fetchGreenhouse(http, c.slug, opts)
      : c.ats === "lever" ? await fetchLever(http, c.slug, opts)
      : c.ats === "workable" ? await fetchWorkable(http, c.slug, opts)
      : await fetchAshby(http, c.slug, opts);
    return { result: { ok: true, jobs: parsed.jobs, boardTotal: parsed.boardTotal }, raw };
  } catch (e) {
    return { result: { ok: false, error: (e as Error).message } };
  }
}
