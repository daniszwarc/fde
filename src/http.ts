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
export function createHttp(opts: HttpOptions): Http {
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

  return {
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
