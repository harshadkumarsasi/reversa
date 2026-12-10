import { isHex, type Hex } from "viem";
import { nonceManager, privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { aevumFork, localAnvil } from "@aevum-kit/aevum";
import { defaultNetwork } from "./env";
import { relayerKeyProblem } from "./relay-guard";
import { DailyCap } from "./server-guards";

/**
 * The refund agent's key. Server only. Read from process.env.AGENT_PRIVATE_KEY, never logged, never sent anywhere.
 * It must be a different key from the relayer's and the owner's. If it is one of anvil's public keys it is refused
 * on a real network.
 */
let cached: PrivateKeyAccount | null | undefined;
export function agentAccount(): PrivateKeyAccount | undefined {
  if (cached !== undefined) return cached ?? undefined;
  const raw = process.env.AGENT_PRIVATE_KEY?.trim();
  const key = (raw?.startsWith("0x") ? raw : `0x${raw ?? ""}`) as Hex;
  cached = raw && isHex(key) && key.length === 66 ? privateKeyToAccount(key, { nonceManager }) : null;
  if (cached) {
    const problem = relayerKeyProblem(cached.address, defaultNetwork.chain.id, [localAnvil.id, aevumFork.id]);
    if (problem) {
      console.error("[agent] AGENT_PRIVATE_KEY is one of anvil's public keys. It is refused on a real network.");
      cached = null;
    }
  }
  return cached ?? undefined;
}

const limit = Number.parseInt(process.env.AGENT_DAILY_TX_LIMIT ?? "", 10);
/** A cap on how many refund transactions the agent sends per day (gas and abuse). The contract's money budgets apply on top. */
export const agentCap = new DailyCap("agent", Number.isFinite(limit) && limit > 0 ? limit : 50);
