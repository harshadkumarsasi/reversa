import { describe, expect, it } from "vitest";
import { AuditLog } from "./audit";
import { DailyCap, RateLimiter, Submissions } from "./server-guards";
import { MemoryStore, RedisStore, StoreUnavailable, type Store } from "./store";
import { failingStore, FakeRedis } from "./store-test-utils";

const HASH = `0x${"cd".repeat(32)}` as const;
const stores: [string, () => { store: Store; redis?: FakeRedis }][] = [
  ["memory", () => ({ store: new MemoryStore() })],
  ["redis", () => { const redis = new FakeRedis(); return { store: new RedisStore(redis as never), redis }; }],
];

describe.each(stores)("guards on the %s store", (_n, make) => {
  describe("rate limiter", () => {
    it("allows up to max hits per window, then refuses", async () => {
      const { store } = make(); const l = new RateLimiter(() => 0, () => store);
      expect(await Promise.all([1, 2, 3].map(() => l.limited("ip:1", 3)))).toEqual([false, false, false]);
      expect(await l.limited("ip:1", 3)).toBe(true);
    });
    it("keeps buckets apart and starts a fresh window after 60 seconds", async () => {
      const { store } = make(); let t = 0; const l = new RateLimiter(() => t, () => store);
      for (let i = 0; i < 4; i++) await l.limited("payer:a", 3);
      expect(await l.limited("payer:b", 3)).toBe(false);
      t = 60_001;
      expect(await l.limited("payer:a", 3)).toBe(false);
    });
    it("counts correctly under parallel requests", async () => {
      const { store } = make(); const l = new RateLimiter(() => 0, () => store);
      const r = await Promise.all(Array.from({ length: 20 }, () => l.limited("ip:x", 10)));
      expect(r.filter((x) => !x)).toHaveLength(10);
    });
    it("is shared between instances: a second instance sees the first one's hits", async () => {
      const { store } = make();
      const a = new RateLimiter(() => 0, () => store); const b = new RateLimiter(() => 0, () => store);
      for (let i = 0; i < 3; i++) await a.limited("ip:1", 3);
      expect(await b.limited("ip:1", 3)).toBe(true);
    });
  });

  describe("daily cap", () => {
    it("lets exactly `limit` through, atomically, then refuses", async () => {
      const { store } = make(); const cap = new DailyCap("relayer", 5, () => Date.UTC(2026, 11, 10, 12), () => store);
      const r = await Promise.all(Array.from({ length: 12 }, () => cap.tryRecord()));
      expect(r.filter(Boolean)).toHaveLength(5);
      expect(await cap.reached()).toBe(true);
    });
    it("starts over on a new UTC day, keeps its own count per name, and is shared between instances", async () => {
      const { store } = make(); let t = Date.UTC(2026, 11, 10, 12);
      const cap = new DailyCap("relayer", 1, () => t, () => store);
      expect(await cap.tryRecord()).toBe(true);
      expect(await new DailyCap("relayer", 1, () => t, () => store).tryRecord()).toBe(false); // another instance, same store
      expect(await new DailyCap("agent", 1, () => t, () => store).tryRecord()).toBe(true); // separate name
      t = Date.UTC(2026, 11, 11, 0, 0, 1);
      expect(await cap.tryRecord()).toBe(true);
    });
  });

  describe("idempotency (same order twice never means a second transaction)", () => {
    it("of 50 parallel requests for one order, exactly one claims it", async () => {
      const { store } = make(); const s = new Submissions(() => 0, () => store);
      const r = await Promise.all(Array.from({ length: 50 }, () => s.claim("44005:k1")));
      expect(r.filter(Boolean)).toHaveLength(1);
    });
    it("remembers the first result, for another instance too", async () => {
      const { store } = make(); const a = new Submissions(() => 0, () => store); const b = new Submissions(() => 0, () => store);
      expect(await a.claim("k")).toBe(true);
      await a.complete("k", HASH);
      expect((await b.get("k"))?.hash).toBe(HASH);
      expect(await b.claim("k")).toBe(false);
    });
    it("keeps different orders apart, and can be released after a failure so the customer can retry", async () => {
      const { store } = make(); const s = new Submissions(() => 0, () => store);
      expect(await s.claim("a")).toBe(true);
      expect(await s.claim("b")).toBe(true);
      await s.release("a");
      expect(await s.claim("a")).toBe(true);
    });
    it("gives up a claim that never got a hash, but never one that has a hash, and only ONE caller wins the stale claim", async () => {
      const { store } = make(); let t = 0; const s = new Submissions(() => t, () => store);
      await s.claim("stuck"); await s.claim("sent"); await s.complete("sent", HASH);
      t = 119_000;
      expect(await s.claim("stuck")).toBe(false);
      t = 121_000;
      const r = await Promise.all(Array.from({ length: 20 }, () => s.claim("stuck")));
      expect(r.filter(Boolean)).toHaveLength(1);
      expect(await s.claim("sent")).toBe(false);
    });
  });
});

describe("what is stored", () => {
  it("never holds a raw IP address: rate-limit keys are hashes", async () => {
    const redis = new FakeRedis(); const l = new RateLimiter(() => 0, () => new RedisStore(redis as never));
    await l.limited("ip:203.0.113.77", 5); await l.limited("settle-ip:198.51.100.4", 5);
    const keys = [...redis.data.keys()].join(" ");
    expect(keys).not.toMatch(/203\.0\.113\.77|198\.51\.100\.4/);
    expect(keys).toMatch(/^rl:[0-9a-f]{24}:\d+/);
  });
  it("gives idempotency keys 24 hours and the daily counter two days, so storage cannot grow without limit", async () => {
    const redis = new FakeRedis(() => 0); const store = new RedisStore(redis as never);
    await new Submissions(() => 0, () => store).claim("k");
    await new DailyCap("relayer", 5, () => 0, () => store).tryRecord();
    expect(redis.data.get("sub:k")?.exp).toBe(24 * 3600 * 1000);
    expect(redis.data.get("cap:relayer:1970-01-01")?.exp).toBe(2 * 24 * 3600 * 1000);
  });
});

describe("when the storage is down, every guard fails closed (it throws, it never says 'yes')", () => {
  it("rate limiter, cap and idempotency all throw StoreUnavailable", async () => {
    const f = () => failingStore();
    await expect(new RateLimiter(Date.now, f).limited("b", 3)).rejects.toBeInstanceOf(StoreUnavailable);
    await expect(new DailyCap("x", 3, Date.now, f).tryRecord()).rejects.toBeInstanceOf(StoreUnavailable);
    await expect(new DailyCap("x", 3, Date.now, f).reached()).rejects.toBeInstanceOf(StoreUnavailable);
    await expect(new Submissions(Date.now, f).claim("k")).rejects.toBeInstanceOf(StoreUnavailable);
    await expect(new Submissions(Date.now, f).get("k")).rejects.toBeInstanceOf(StoreUnavailable);
    await expect(new AuditLog(Date.now, f).claim("0xabc")).rejects.toBeInstanceOf(StoreUnavailable);
  });
});

describe("the refund-decision guards (AuditLog)", () => {
  const KEY = `0x${"ab".repeat(32)}`;
  it("of 50 parallel requests for one order, exactly one may decide it (the 'already decided' guard is atomic)", async () => {
    const store = new MemoryStore(); const log = new AuditLog(() => 0, () => store);
    const r = await Promise.all(Array.from({ length: 50 }, () => log.claim(KEY)));
    expect(r.filter(Boolean)).toHaveLength(1);
  });
  it("is case-insensitive on the order key, can be released, and expires after 2 minutes", async () => {
    let t = 0; const store = new MemoryStore(() => t); const log = new AuditLog(() => t, () => store);
    expect(await log.claim(KEY)).toBe(true);
    expect(await log.claim(KEY.toUpperCase().replace("0X", "0x"))).toBe(false);
    await log.releaseClaim(KEY);
    expect(await log.claim(KEY)).toBe(true);
    t = 121_000;
    expect(await log.claim(KEY)).toBe(true);
  });
  it("the log and the decisions are shared between instances and expire after 30 days", async () => {
    let t = 0; const redis = new FakeRedis(() => t); const store = new RedisStore(redis as never);
    const a = new AuditLog(() => t, () => store); const b = new AuditLog(() => t, () => store);
    await a.record({ orderKey: KEY as `0x${string}`, payer: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8", reason: 1, note: "n", engine: "rules", decision: "escalated", message: "m" });
    await a.remember(KEY, { decision: "escalated", engine: "rules", message: "Sent to the shop owner for review." });
    expect((await b.list())).toHaveLength(1);
    expect((await b.status(KEY)).decision).toBe("escalated");
    t = 30 * 24 * 3600 * 1000 + 1000;
    expect(await b.list()).toEqual([]);
    expect((await b.status(KEY)).decision).toBeNull();
  });
});
