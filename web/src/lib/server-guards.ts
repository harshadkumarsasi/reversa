import { createHash } from "node:crypto";
import type { Hex } from "viem";
import { appStore } from "./server-state";
import { TTL, type Store } from "./store";

/**
 * Rate limits, daily caps and idempotency, kept in the shared store so they hold across serverless instances and cold starts.
 * Every operation is atomic (Redis INCR / SET NX), so two parallel requests cannot both get through a guard.
 * Each takes the store lazily (`() => Store`) so tests can inject their own. If the store is down they throw StoreUnavailable:
 * callers that move money must treat that as "no".
 */
type StoreOf = () => Store;
const defaultStore: StoreOf = () => appStore;

/** Rate-limit buckets can contain an IP address. Only a hash is ever stored. */
const digest = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 24);

/** Fixed-window rate limiter: at most `max` hits per `windowMs` per bucket. */
export class RateLimiter {
  constructor(
    private now: () => number = Date.now,
    private store: StoreOf = defaultStore,
  ) {}

  /** Records a hit and returns true if `bucket` is now over `max` hits in the current window. */
  async limited(bucket: string, max: number, windowMs = 60_000): Promise<boolean> {
    const window = Math.floor(this.now() / windowMs);
    const n = await this.store().incr(`rl:${digest(bucket)}:${window}`, { ttlSeconds: Math.ceil(windowMs / 1000) + 5 });
    return n > max;
  }
}

/** Counts transactions sent per UTC day and refuses once the cap is reached. */
export class DailyCap {
  constructor(
    readonly name: string,
    readonly limit: number,
    private now: () => number = Date.now,
    private store: StoreOf = defaultStore,
  ) {}

  private key() {
    return `cap:${this.name}:${new Date(this.now()).toISOString().slice(0, 10)}`;
  }
  async count(): Promise<number> {
    return (await this.store().get<number>(this.key())) ?? 0;
  }
  async reached(): Promise<boolean> {
    return (await this.count()) >= this.limit;
  }
  /**
   * Reserves one transaction, atomically, BEFORE it is sent. True if there was room.
   * A refused attempt still counts (the counter only ever goes up), which is safe: it can only make the cap stricter.
   */
  async tryRecord(): Promise<boolean> {
    return (await this.store().incr(this.key(), { ttlSeconds: TTL.daily })) <= this.limit;
  }
}

export interface Submission {
  hash?: Hex;
  at: number;
}

/**
 * Remembers which orders were already handed to the chain, so a retry returns the first result and never causes a second
 * transaction. Keyed by the order key (payer + order id), the same key the contract uses. Kept for 24 hours.
 * `claim` is atomic (SET NX): of two parallel requests, exactly one gets it.
 */
export class Submissions {
  constructor(
    private now: () => number = Date.now,
    private store: StoreOf = defaultStore,
  ) {}
  private k = (key: string) => `sub:${key}`;

  async get(key: string): Promise<Submission | undefined> {
    return (await this.store().get<Submission>(this.k(key))) ?? undefined;
  }

  /**
   * Claims `key`. Returns false if somebody already holds it. A claim that never got a hash (the request died half way)
   * is given up after `staleClaimMs` so the order is not stuck forever; even then only one caller wins.
   */
  async claim(key: string, staleClaimMs = 120_000): Promise<boolean> {
    const s = this.store();
    const mine = { at: this.now() };
    const opts = { ttlSeconds: TTL.idempotency };
    if (await s.setIfAbsent(this.k(key), mine, opts)) return true;
    const held = await s.get<Submission>(this.k(key));
    if (held && (held.hash || this.now() - held.at < staleClaimMs)) return false;
    await s.del(this.k(key));
    return s.setIfAbsent(this.k(key), mine, opts);
  }
  async complete(key: string, hash: Hex): Promise<void> {
    await this.store().set(this.k(key), { hash, at: this.now() }, { ttlSeconds: TTL.idempotency });
  }
  async release(key: string): Promise<void> {
    await this.store().del(this.k(key));
  }
}
