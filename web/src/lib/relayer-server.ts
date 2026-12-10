import { nonceManager, privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { isHex, type Hex } from "viem";
import { aevumFork, localAnvil } from "@aevum-kit/aevum";
import { defaultNetwork } from "./env";
import { relayerKeyProblem } from "./relay-guard";
import { DailyCap, RateLimiter, Submissions } from "./server-guards";

/**
 * Server-only pieces shared by every route that spends the relayer's gas (/api/relay and /api/settle).
 * One daily cap and one idempotency memory cover both, so the total gas spend is bounded in one place.
 *
 * The limits, the cap and the idempotency memory live in the shared store (lib/store.ts: Upstash Redis on Vercel), so they
 * hold across instances and cold starts. If the store is down, the routes refuse to send anything (fail closed).
 */
const LOCAL_CHAINS = [localAnvil.id, aevumFork.id];
const dailyLimit = Number.parseInt(process.env.RELAYER_DAILY_TX_LIMIT ?? "", 10);

export const limiter = new RateLimiter();
export const cap = new DailyCap("relayer", Number.isFinite(dailyLimit) && dailyLimit > 0 ? dailyLimit : 100);
export const submissions = new Submissions();

// One account for the whole process, so viem's nonce manager can hand out nonces to concurrent requests.
let cachedAccount: PrivateKeyAccount | null | undefined;
export function relayer(): PrivateKeyAccount | undefined {
  if (cachedAccount !== undefined) return cachedAccount ?? undefined;
  const raw = process.env.RELAYER_PRIVATE_KEY?.trim();
  const key = (raw?.startsWith("0x") ? raw : `0x${raw ?? ""}`) as Hex;
  cachedAccount = raw && isHex(key) && key.length === 66 ? privateKeyToAccount(key, { nonceManager }) : null;
  if (cachedAccount) {
    const problem = relayerKeyProblem(cachedAccount.address, defaultNetwork.chain.id, LOCAL_CHAINS);
    if (problem) {
      console.error(`[relay] ${problem}`);
      cachedAccount = null;
    }
  }
  return cachedAccount ?? undefined;
}

/**
 * The caller's IP. Clients can write any X-Forwarded-For they like, so never trust its first entry.
 * Set TRUSTED_IP_HEADER to the header your host sets itself. Otherwise this uses the entry your own proxy appended last.
 */
export function clientIp(req: Request): string {
  const trusted = process.env.TRUSTED_IP_HEADER?.trim().toLowerCase();
  if (trusted) return req.headers.get(trusted)?.split(",")[0]?.trim() || "unknown";
  const xff = req.headers.get("x-forwarded-for");
  if (xff) return xff.split(",").at(-1)?.trim() || "unknown";
  return req.headers.get("x-real-ip")?.trim() || "unknown";
}
