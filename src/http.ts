import { assertPublicUrl, type Resolver } from "./netguard.ts";

export class HttpError extends Error {
  status: number;
  constructor(status: number) {
    super(`HTTP ${status}`);
    this.name = "HttpError";
    this.status = status;
  }
}

export type Clock = { now(): number; sleep(ms: number): Promise<void> };
export const realClock: Clock = {
  now: () => Date.now(),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
};

export type Http = { getJson(url: string): Promise<unknown> };

export type Page = {
  /** URL of the last response, after redirects. */
  url: string;
  /** Every URL requested, in order (the first is the input). */
  chain: string[];
  status: number;
  /** Decoded text; empty when the response was not text. */
  body: string;
  /** True when the body hit the size cap. */
  truncated: boolean;
};

/** Fetching arbitrary pages (for `detect`). Every hop is checked with assertPublicUrl first. */
export type PageHttp = { getPage(url: string): Promise<Page> };

export type HttpOptions = {
  userAgent: string;
  /** Minimum gap between requests to the same host. Hosts are independent of each other. */
  minIntervalMs?: number;
  timeoutMs?: number;
  maxRetries?: number;
  /** Base for exponential back-off when the server gives no Retry-After. */
  retryBaseMs?: number;
  fetchImpl?: typeof fetch;
  clock?: Clock;
  /** Host -> addresses, used to refuse non-public targets in getPage. Defaults to real DNS. */
  resolver?: Resolver;
  maxPageBytes?: number;
  maxRedirects?: number;
};

const RETRYABLE = new Set([429, 502, 503, 504]);
const MAX_RETRY_WAIT_MS = 60_000;

export function parseRetryAfter(value: string | null, nowMs: number): number | null {
  if (!value) return null;
  const secs = Number(value);
  if (Number.isFinite(secs)) return Math.min(Math.max(secs, 0) * 1000, MAX_RETRY_WAIT_MS);
  const at = Date.parse(value);
  return Number.isNaN(at) ? null : Math.min(Math.max(at - nowMs, 0), MAX_RETRY_WAIT_MS);
}

/** JSON GETs with a per-host rate limit, a descriptive User-Agent, timeouts and bounded retries. */
export function createHttp(opts: HttpOptions): Http & PageHttp {
  const interval = opts.minIntervalMs ?? 1000;
  const timeoutMs = opts.timeoutMs ?? 20_000;
  const maxRetries = opts.maxRetries ?? 2;
  const retryBase = opts.retryBaseMs ?? 2000;
  const doFetch = opts.fetchImpl ?? fetch;
  const clock = opts.clock ?? realClock;
  const nextSlot = new Map<string, number>();

  // Reserve the next free slot for this host synchronously, then wait for it.
  // Reservation is atomic because JS is single-threaded between awaits.
  async function acquire(host: string): Promise<void> {
    const now = clock.now();
    const slot = Math.max(now, nextSlot.get(host) ?? 0);
    nextSlot.set(host, slot + interval);
    if (slot > now) await clock.sleep(slot - now);
  }

  function backOff(host: string, ms: number): Promise<void> {
    // Push the whole host back, so concurrent callers also wait.
    nextSlot.set(host, Math.max(nextSlot.get(host) ?? 0, clock.now() + ms));
    return clock.sleep(ms);
  }

  const maxPageBytes = opts.maxPageBytes ?? 2_000_000;
  const maxRedirects = opts.maxRedirects ?? 5;

  async function readCapped(res: Response): Promise<{ text: string; truncated: boolean }> {
    if (!res.body) return { text: "", truncated: false };
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    let truncated = false;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      chunks.push(value);
      if (size > maxPageBytes) {
        truncated = true;
        await reader.cancel().catch(() => {});
        break;
      }
    }
    const buf = Buffer.concat(chunks).subarray(0, maxPageBytes);
    return { text: new TextDecoder("utf-8").decode(buf), truncated };
  }

  return {
    async getPage(url) {
      const chain: string[] = [];
      let current = url;
      for (let hop = 0; hop <= maxRedirects; hop++) {
        const u = await assertPublicUrl(current, opts.resolver);
        chain.push(u.toString());
        await acquire(u.host);
        const res = await doFetch(u, {
          redirect: "manual",
          headers: { "User-Agent": opts.userAgent, Accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.5" },
          signal: AbortSignal.timeout(timeoutMs),
        });
        const loc = res.headers.get("location");
        if (res.status >= 300 && res.status < 400 && loc) {
          await res.body?.cancel().catch(() => {});
          current = new URL(loc, u).toString();
          continue;
        }
        const type = res.headers.get("content-type") ?? "";
        if (!/^(text\/|application\/(xhtml|json))/i.test(type)) {
          await res.body?.cancel().catch(() => {});
          return { url: u.toString(), chain, status: res.status, body: "", truncated: false };
        }
        const { text, truncated } = await readCapped(res);
        return { url: u.toString(), chain, status: res.status, body: text, truncated };
      }
      throw new Error(`too many redirects (more than ${maxRedirects})`);
    },
    async getJson(url) {
      const host = new URL(url).host;
      for (let attempt = 0; ; attempt++) {
        await acquire(host);
        let res: Response;
        try {
          res = await doFetch(url, {
            headers: { "User-Agent": opts.userAgent, Accept: "application/json" },
            signal: AbortSignal.timeout(timeoutMs),
          });
        } catch (e) {
          if (attempt < maxRetries) {
            await backOff(host, retryBase * 2 ** attempt);
            continue;
          }
          throw new Error(`network error: ${(e as Error).message}`);
        }
        if (res.ok) return res.json();
        await res.body?.cancel().catch(() => {});
        if (RETRYABLE.has(res.status) && attempt < maxRetries) {
          const wait = parseRetryAfter(res.headers.get("retry-after"), clock.now()) ?? retryBase * 2 ** attempt;
          await backOff(host, wait);
          continue;
        }
        throw new HttpError(res.status);
      }
    },
  };
}
