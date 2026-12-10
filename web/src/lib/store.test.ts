import { afterEach, describe, expect, it, vi } from "vitest";
import { FakeRedis } from "./store-test-utils";
import { getStore, MemoryStore, prefixed, redisCredentials, RedisStore, setStoreForTests, StoreUnavailable, storePrefix, type Store } from "./store";

/** The SAME suite runs against both implementations: they must be indistinguishable to the app. */
const makers: [string, (now: () => number) => { store: Store; redis?: FakeRedis }][] = [
  ["MemoryStore", (now) => ({ store: new MemoryStore(now) })],
  ["RedisStore (fake Upstash client)", (now) => { const redis = new FakeRedis(now); return { store: new RedisStore(redis as never), redis }; }],
];

describe.each(makers)("%s", (_name, make) => {
  const clock = () => { let t = 1_000_000; return { now: () => t, advance: (s: number) => { t += s * 1000; } }; };

  it("stores and returns JSON values, and null for a missing key", async () => {
    const { store } = make(Date.now);
    expect(await store.get("nope")).toBeNull();
    await store.set("k", { a: 1, b: ["x", "y"], c: { d: true } });
    expect(await store.get("k")).toEqual({ a: 1, b: ["x", "y"], c: { d: true } });
    await store.set("k", "plain string");
    expect(await store.get("k")).toBe("plain string");
    await store.del("k");
    expect(await store.get("k")).toBeNull();
  });

  it("expires keys after their TTL", async () => {
    const c = clock(); const { store } = make(c.now);
    await store.set("k", 1, { ttlSeconds: 10 });
    c.advance(9); expect(await store.get("k")).toBe(1);
    c.advance(2); expect(await store.get("k")).toBeNull();
  });

  it("setIfAbsent is create-only: the first caller wins and the value is not overwritten", async () => {
    const { store } = make(Date.now);
    expect(await store.setIfAbsent("g", "first")).toBe(true);
    expect(await store.setIfAbsent("g", "second")).toBe(false);
    expect(await store.get("g")).toBe("first");
  });

  it("setIfAbsent can be claimed again once the TTL has passed", async () => {
    const c = clock(); const { store } = make(c.now);
    expect(await store.setIfAbsent("g", 1, { ttlSeconds: 5 })).toBe(true);
    c.advance(6);
    expect(await store.setIfAbsent("g", 2, { ttlSeconds: 5 })).toBe(true);
    expect(await store.get("g")).toBe(2);
  });

  it("is atomic: of 100 parallel setIfAbsent calls exactly one wins", async () => {
    const { store } = make(Date.now);
    const results = await Promise.all(Array.from({ length: 100 }, (_, i) => store.setIfAbsent("race", i)));
    expect(results.filter(Boolean)).toHaveLength(1);
  });

  it("incr is atomic: 100 parallel increments count exactly 100, with an expiry", async () => {
    const c = clock(); const { store } = make(c.now);
    const results = await Promise.all(Array.from({ length: 100 }, () => store.incr("n", { ttlSeconds: 60 })));
    expect(new Set(results).size).toBe(100);
    expect(Math.max(...results)).toBe(100);
    expect(await store.get("n")).toBe(100);
    c.advance(61);
    expect(await store.incr("n", { ttlSeconds: 60 })).toBe(1);
  });

  it("push keeps the newest first and never more than max entries", async () => {
    const { store } = make(Date.now);
    for (let i = 1; i <= 7; i++) await store.push("log", { i }, { max: 5, ttlSeconds: 100 });
    expect((await store.list<{ i: number }>("log")).map((x) => x.i)).toEqual([7, 6, 5, 4, 3]);
    expect((await store.list<{ i: number }>("log", 2)).map((x) => x.i)).toEqual([7, 6]);
    expect(await store.list("empty")).toEqual([]);
  });

  it("a pushed list expires with its TTL", async () => {
    const c = clock(); const { store } = make(c.now);
    await store.push("log", "a", { max: 5, ttlSeconds: 10 });
    c.advance(11);
    expect(await store.list("log")).toEqual([]);
  });

  it("refuses values that are not JSON-safe (a bigint), the same way on both", async () => {
    const { store } = make(Date.now);
    vi.spyOn(console, "error").mockImplementation(() => {}); // the Redis store logs the failure class
    await expect(store.set("k", { amount: 1n })).rejects.toThrow();
    vi.restoreAllMocks();
  });
});

describe("RedisStore failure handling", () => {
  it("every operation reports StoreUnavailable when the connection fails, without leaking the endpoint", async () => {
    const redis = new FakeRedis(); const store = new RedisStore(redis as never);
    redis.fail = true;
    vi.spyOn(console, "error").mockImplementation(() => {});
    const ops: (() => Promise<unknown>)[] = [() => store.get("k"), () => store.set("k", 1), () => store.setIfAbsent("k", 1), () => store.del("k"), () => store.push("k", 1, { max: 3 }), () => store.list("k"), () => store.incr("k", { ttlSeconds: 5 })];
    for (const op of ops) {
      const err = await op().catch((e) => e);
      expect(err).toBeInstanceOf(StoreUnavailable);
      expect(String((err as Error).message)).not.toMatch(/upstash|ECONNRESET|https?:/i);
    }
    vi.restoreAllMocks();
  });
});

describe("namespacing by chain and contract", () => {
  const A = "0x33648b39DB3Ed349d05337aeFFD40866DDD0f80D";
  it("builds reversa:<chain>:<lowercase address>", () => {
    expect(storePrefix(44005, A)).toBe("reversa:44005:0x33648b39db3ed349d05337aeffd40866ddd0f80d");
    expect(storePrefix(44005, undefined)).toBe("reversa:44005:unconfigured");
  });
  it("two deployments (or chains) never see each other's data: a redeploy starts clean", async () => {
    const base = new MemoryStore();
    const oldDeploy = prefixed(() => base, storePrefix(44005, A));
    const newDeploy = prefixed(() => base, storePrefix(44005, "0x1111111111111111111111111111111111111111"));
    const otherChain = prefixed(() => base, storePrefix(440050, A));
    await oldDeploy.set("decided:0xabc", "approved");
    await oldDeploy.push("log", "entry", { max: 5 });
    expect(await newDeploy.get("decided:0xabc")).toBeNull();
    expect(await newDeploy.list("log")).toEqual([]);
    expect(await otherChain.get("decided:0xabc")).toBeNull();
    expect(await oldDeploy.get("decided:0xabc")).toBe("approved");
  });
  it("prefixes every kind of key on the way to the real store", async () => {
    const redis = new FakeRedis(); const store = prefixed(() => new RedisStore(redis as never), "reversa:44005:0xabc");
    await store.set("a", 1); await store.setIfAbsent("b", 1); await store.incr("c", { ttlSeconds: 5 }); await store.push("d", 1, { max: 2 });
    expect([...redis.data.keys()].sort()).toEqual(["reversa:44005:0xabc:a", "reversa:44005:0xabc:b", "reversa:44005:0xabc:c", "reversa:44005:0xabc:d"]);
  });
});

describe("choosing the store from the environment", () => {
  afterEach(() => { vi.unstubAllEnvs(); setStoreForTests(undefined); vi.restoreAllMocks(); });

  it("accepts both pairs of variable names Vercel's Upstash integration can use", () => {
    expect(redisCredentials({ KV_REST_API_URL: "https://a", KV_REST_API_TOKEN: "t1" })).toEqual({ url: "https://a", token: "t1" });
    expect(redisCredentials({ UPSTASH_REDIS_REST_URL: "https://b", UPSTASH_REDIS_REST_TOKEN: "t2" })).toEqual({ url: "https://b", token: "t2" });
    expect(redisCredentials({ KV_REST_API_URL: "https://a", KV_REST_API_TOKEN: "t1", UPSTASH_REDIS_REST_URL: "https://b", UPSTASH_REDIS_REST_TOKEN: "t2" })?.url).toBe("https://a");
  });
  it("needs both a URL and a token", () => {
    expect(redisCredentials({})).toBeNull();
    expect(redisCredentials({ KV_REST_API_URL: "https://a" })).toBeNull();
    expect(redisCredentials({ UPSTASH_REDIS_REST_TOKEN: "t" })).toBeNull();
    expect(redisCredentials({ KV_REST_API_URL: "  ", KV_REST_API_TOKEN: "  " })).toBeNull();
  });
  it("uses Redis when the variables are present, and memory when they are not", () => {
    for (const k of ["KV_REST_API_URL", "KV_REST_API_TOKEN", "UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN"]) vi.stubEnv(k, "");
    setStoreForTests(undefined);
    expect(getStore().kind).toBe("memory");
    vi.stubEnv("UPSTASH_REDIS_REST_URL", "https://example.upstash.io"); vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "x");
    setStoreForTests(undefined);
    expect(getStore().kind).toBe("redis");
  });
  it("warns once, in production only, when running without Redis", () => {
    for (const k of ["KV_REST_API_URL", "KV_REST_API_TOKEN", "UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN"]) vi.stubEnv(k, "");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubEnv("NODE_ENV", "development"); setStoreForTests(undefined); getStore();
    expect(warn).not.toHaveBeenCalled();
    vi.stubEnv("NODE_ENV", "production"); setStoreForTests(undefined); getStore();
    setStoreForTests(undefined); // simulates a second instance in the same process: still only one warning
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toMatch(/No Redis configured/);
    expect(String(warn.mock.calls[0][0])).not.toMatch(/https?:\/\//);
  });
});
