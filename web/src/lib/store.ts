import { Redis } from "@upstash/redis";

/**
 * One small storage interface for everything the server must remember between requests: rate-limit counters, daily caps,
 * "already sent" idempotency guards, the refund decision log and the per-order decisions.
 *
 *  - RedisStore: Upstash Redis over HTTPS. Used when the Vercel/Upstash variables are present
 *    (KV_REST_API_URL + KV_REST_API_TOKEN, or UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN).
 *    This is what makes the state survive cold starts and be shared between serverless instances.
 *  - MemoryStore: in this process only. For local development and tests. In production without Redis it still works
 *    but warns once, because each serverless instance would then have its own copy.
 *
 * Both implement the same contract and run through the same test suite (store.test.ts).
 * Values must be JSON-safe (no bigint): the memory store serialises them like Redis does, so a mistake shows up in tests.
 *
 * Any failure of the real backend is reported as StoreUnavailable, so each caller can decide:
 * fail CLOSED for anything that moves money (no refund, payment or release goes out if its guard could not be recorded),
 * fail OPEN only for read-only views.
 */
export class StoreUnavailable extends Error {
  constructor(message = "The shared storage is unavailable.") {
    super(message);
    this.name = "StoreUnavailable";
  }
}

export interface SetOptions {
  /** Time to live, in seconds. */
  ttlSeconds?: number;
}

export interface Store {
  readonly kind: "redis" | "memory";
  get<T>(key: string): Promise<T | null>;
  set(key: string, value: unknown, opts?: SetOptions): Promise<void>;
  /** Atomic "set if not exists" (Redis SET NX). Returns true only for the single caller that created it. */
  setIfAbsent(key: string, value: unknown, opts?: SetOptions): Promise<boolean>;
  del(key: string): Promise<void>;
  /** Adds to the front of a list and keeps at most `max` entries, so a spammer cannot grow it without limit. */
  push(key: string, value: unknown, opts: { max: number; ttlSeconds?: number }): Promise<void>;
  /** Newest first. */
  list<T>(key: string, limit?: number): Promise<T[]>;
  /** Atomic counter. Returns the new value. The key expires `ttlSeconds` after the last increment. */
  incr(key: string, opts: { ttlSeconds: number }): Promise<number>;
}

// ---------------------------------------------------------------------------
// Memory
// ---------------------------------------------------------------------------
export class MemoryStore implements Store {
  readonly kind = "memory" as const;
  private values = new Map<string, { json: string; exp?: number }>();
  private lists = new Map<string, { items: string[]; exp?: number }>();
  constructor(private now: () => number = Date.now) {}

  private live<T extends { exp?: number }>(m: Map<string, T>, key: string): T | undefined {
    const e = m.get(key);
    if (e && e.exp !== undefined && e.exp <= this.now()) {
      m.delete(key);
      return undefined;
    }
    return e;
  }
  private exp(ttl?: number) {
    return ttl && ttl > 0 ? this.now() + ttl * 1000 : undefined;
  }

  async get<T>(key: string): Promise<T | null> {
    const e = this.live(this.values, key);
    return e ? (JSON.parse(e.json) as T) : null;
  }
  async set(key: string, value: unknown, opts?: SetOptions) {
    this.values.set(key, { json: JSON.stringify(value), exp: this.exp(opts?.ttlSeconds) });
  }
  async setIfAbsent(key: string, value: unknown, opts?: SetOptions) {
    if (this.live(this.values, key)) return false;
    this.values.set(key, { json: JSON.stringify(value), exp: this.exp(opts?.ttlSeconds) });
    return true;
  }
  async del(key: string) {
    this.values.delete(key);
    this.lists.delete(key);
  }
  async push(key: string, value: unknown, opts: { max: number; ttlSeconds?: number }) {
    const e = this.live(this.lists, key) ?? { items: [] as string[] };
    e.items.unshift(JSON.stringify(value));
    if (e.items.length > opts.max) e.items.length = opts.max;
    this.lists.set(key, { items: e.items, exp: this.exp(opts.ttlSeconds) });
  }
  async list<T>(key: string, limit = 100): Promise<T[]> {
    const e = this.live(this.lists, key);
    return e ? e.items.slice(0, limit).map((j) => JSON.parse(j) as T) : [];
  }
  async incr(key: string, opts: { ttlSeconds: number }) {
    const e = this.live(this.values, key);
    const n = (e ? Number(JSON.parse(e.json)) : 0) + 1;
    this.values.set(key, { json: JSON.stringify(n), exp: this.exp(opts.ttlSeconds) });
    return n;
  }
}

// ---------------------------------------------------------------------------
// Redis (Upstash, over HTTPS)
// ---------------------------------------------------------------------------
export class RedisStore implements Store {
  readonly kind = "redis" as const;
  constructor(private redis: Pick<Redis, "get" | "set" | "del" | "lrange" | "pipeline">) {}

  private async run<T>(op: () => Promise<T>): Promise<T> {
    try {
      return await op();
    } catch (e) {
      // Never put the error text in a message shown to people: it can contain the endpoint. Log the class only.
      console.error("[store] Redis request failed:", e instanceof Error ? e.name : "error");
      throw new StoreUnavailable();
    }
  }

  get<T>(key: string) {
    return this.run(async () => ((await this.redis.get<T>(key)) ?? null) as T | null);
  }
  async set(key: string, value: unknown, opts?: SetOptions) {
    await this.run(() => (opts?.ttlSeconds ? this.redis.set(key, value, { ex: opts.ttlSeconds }) : this.redis.set(key, value)));
  }
  async setIfAbsent(key: string, value: unknown, opts?: SetOptions) {
    const res = await this.run(() => this.redis.set(key, value, opts?.ttlSeconds ? { nx: true, ex: opts.ttlSeconds } : { nx: true }));
    return res === "OK";
  }
  async del(key: string) {
    await this.run(() => this.redis.del(key));
  }
  async push(key: string, value: unknown, opts: { max: number; ttlSeconds?: number }) {
    await this.run(async () => {
      const p = this.redis.pipeline().lpush(key, value as string).ltrim(key, 0, opts.max - 1);
      if (opts.ttlSeconds) p.expire(key, opts.ttlSeconds);
      await p.exec();
    });
  }
  list<T>(key: string, limit = 100) {
    return this.run(async () => (await this.redis.lrange<T>(key, 0, limit - 1)) ?? []);
  }
  incr(key: string, opts: { ttlSeconds: number }) {
    return this.run(async () => {
      const [n] = await this.redis.pipeline().incr(key).expire(key, opts.ttlSeconds).exec<[number, number]>();
      return Number(n);
    });
  }
}

// ---------------------------------------------------------------------------
// Choosing the store, and namespacing
// ---------------------------------------------------------------------------
/** The REST URL and token, under either name Vercel's Upstash integration may use. Only the variable NAMES are read here. */
export function redisCredentials(env: Record<string, string | undefined> = process.env): { url: string; token: string } | null {
  const url = (env.KV_REST_API_URL || env.UPSTASH_REDIS_REST_URL || "").trim();
  const token = (env.KV_REST_API_TOKEN || env.UPSTASH_REDIS_REST_TOKEN || "").trim();
  return url && token ? { url, token } : null;
}

let current: Store | undefined;
let warned = false;

/** The shared store for this process. Created on first use (not at import, so `next build` stays quiet). */
export function getStore(): Store {
  if (current) return current;
  const creds = redisCredentials();
  if (creds) {
    current = new RedisStore(new Redis({ url: creds.url, token: creds.token }));
  } else {
    current = new MemoryStore();
    if (process.env.NODE_ENV === "production" && !warned) {
      warned = true;
      console.warn("[store] No Redis configured (KV_REST_API_URL/KV_REST_API_TOKEN or UPSTASH_REDIS_REST_URL/UPSTASH_REDIS_REST_TOKEN). Server state is kept in memory and will NOT be shared between serverless instances or survive a cold start.");
    }
  }
  return current;
}

/** For tests: replace (or clear, with undefined) the process-wide store. */
export function setStoreForTests(store: Store | undefined) {
  current = store;
  warned = false;
}

/**
 * A view of `base` whose keys all start with `prefix`. Used to namespace everything by chain id and contract address
 * (reversa:44005:0x3364…:…), so a redeploy of the contract starts with clean state.
 */
export function prefixed(base: () => Store, prefix: string): Store {
  const k = (key: string) => `${prefix}:${key}`;
  return {
    get kind() {
      return base().kind;
    },
    get: (key) => base().get(k(key)),
    set: (key, v, o) => base().set(k(key), v, o),
    setIfAbsent: (key, v, o) => base().setIfAbsent(k(key), v, o),
    del: (key) => base().del(k(key)),
    push: (key, v, o) => base().push(k(key), v, o),
    list: (key, limit) => base().list(k(key), limit),
    incr: (key, o) => base().incr(k(key), o),
  };
}

export const storePrefix = (chainId: number, contract: string | undefined) => `reversa:${chainId}:${(contract ?? "unconfigured").toLowerCase()}`;

/** Time-to-live and size limits, in one place. */
export const TTL = {
  /** Decision log, per-order decisions, review queue entries: 30 days. */
  decisions: 30 * 24 * 3600,
  /** Idempotency keys (payments and releases already sent): 24 hours. */
  idempotency: 24 * 3600,
  /** The in-progress marker while one refund request is being decided. */
  claim: 120,
  /** Daily counters live a little past their day. */
  daily: 2 * 24 * 3600,
} as const;
export const LIMITS = {
  /** Entries kept in the decision log. */
  logEntries: 200,
} as const;
