import { StoreUnavailable, type Store } from "./store";

/**
 * Test helpers only (never imported by the app). A fake of the slice of the Upstash client that RedisStore uses, with the same
 * behaviour that matters: values are JSON-serialised on write and parsed on read, SET NX is "only if absent", EXPIRE works with
 * a controllable clock, and every command can be made to fail like a dropped connection.
 */
export class FakeRedis {
  data = new Map<string, { v: unknown; exp?: number }>();
  fail = false;
  commands: string[] = [];
  constructor(public now: () => number = Date.now) {}

  private check(cmd: string) {
    this.commands.push(cmd);
    if (this.fail) throw new Error("fetch failed: ECONNRESET https://example-1234.upstash.io");
  }
  private alive(key: string) {
    const e = this.data.get(key);
    if (e && e.exp !== undefined && e.exp <= this.now()) { this.data.delete(key); return undefined; }
    return e;
  }
  private ser(v: unknown) { return typeof v === "string" ? v : JSON.stringify(v); }
  private de<T>(raw: unknown): T { if (typeof raw !== "string") return raw as T; try { return JSON.parse(raw) as T; } catch { return raw as T; } }

  async get<T>(key: string): Promise<T | null> { this.check("get"); const e = this.alive(key); return e ? this.de<T>(e.v) : null; }
  async set(key: string, value: unknown, opts?: { nx?: boolean; ex?: number }) {
    this.check("set");
    if (opts?.nx && this.alive(key)) return null;
    this.data.set(key, { v: this.ser(value), exp: opts?.ex ? this.now() + opts.ex * 1000 : undefined });
    return "OK";
  }
  async del(key: string) { this.check("del"); return this.data.delete(key) ? 1 : 0; }
  async lrange<T>(key: string, start: number, stop: number): Promise<T[]> {
    this.check("lrange"); const e = this.alive(key); const arr = (e?.v as string[] | undefined) ?? [];
    return arr.slice(start, stop === -1 ? undefined : stop + 1).map((x) => this.de<T>(x));
  }
  pipeline() {
    const ops: (() => unknown)[] = [];
    const self = this;
    const p = {
      lpush(key: string, value: unknown) { ops.push(() => { const e = self.alive(key); const arr = ((e?.v as string[]) ?? []).slice(); arr.unshift(self.ser(value)); self.data.set(key, { v: arr, exp: e?.exp }); return arr.length; }); return p; },
      ltrim(key: string, start: number, stop: number) { ops.push(() => { const e = self.alive(key); if (e) self.data.set(key, { v: (e.v as string[]).slice(start, stop + 1), exp: e.exp }); return "OK"; }); return p; },
      expire(key: string, sec: number) { ops.push(() => { const e = self.alive(key); if (e) e.exp = self.now() + sec * 1000; return e ? 1 : 0; }); return p; },
      incr(key: string) { ops.push(() => { const e = self.alive(key); const n = (e ? Number(e.v) : 0) + 1; self.data.set(key, { v: String(n), exp: e?.exp }); return n; }); return p; },
      async exec<T>(): Promise<T> { self.check("exec"); return ops.map((o) => o()) as T; },
    };
    return p as never;
  }
}

/** A store whose every operation fails, as if the storage were down. */
export function failingStore(): Store {
  const down = async (): Promise<never> => { throw new StoreUnavailable(); };
  return { kind: "redis", get: down, set: down, setIfAbsent: down, del: down, push: down, list: down, incr: down };
}
