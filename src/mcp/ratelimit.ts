// Token buckets with an injected clock, so tests assert exact behaviour without sleeping.
// Client identities are kept in memory only, as keyed hashes (see server.ts), and are never logged or persisted.

export type Take = { ok: true } | { ok: false; retryAfterSec: number };

export class TokenBuckets {
  readonly #perMs: number;
  readonly #burst: number;
  readonly #maxKeys: number;
  readonly #now: () => number;
  readonly #buckets = new Map<string, { tokens: number; at: number }>();

  constructor(o: { perMinute: number; burst: number; maxKeys: number; now: () => number }) {
    this.#perMs = o.perMinute / 60_000;
    this.#burst = o.burst;
    this.#maxKeys = o.maxKeys;
    this.#now = o.now;
  }

  /** Spend `cost` tokens for `key`. A refused request spends nothing. */
  take(key: string, cost: number): Take {
    const now = this.#now();
    let b = this.#buckets.get(key);
    if (b) {
      b.tokens = Math.min(this.#burst, b.tokens + (now - b.at) * this.#perMs);
      b.at = now;
      this.#buckets.delete(key); // re-insert so the oldest-touched key is always first
    } else {
      if (this.#buckets.size >= this.#maxKeys) this.#buckets.delete(this.#buckets.keys().next().value as string);
      b = { tokens: this.#burst, at: now };
    }
    this.#buckets.set(key, b);
    if (b.tokens + 1e-9 >= cost) { // tolerance: 15 x 0.2 must equal 3 despite floating-point drift
      b.tokens -= cost;
      return { ok: true };
    }
    return { ok: false, retryAfterSec: Math.max(1, Math.ceil((cost - b.tokens) / this.#perMs / 1000)) };
  }

  get size(): number {
    return this.#buckets.size;
  }
}
