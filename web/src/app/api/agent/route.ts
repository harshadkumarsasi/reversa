import { NextResponse } from "next/server";
import { createPublicClient, createWalletClient, http, recoverMessageAddress, type Address } from "viem";
import { processRefundRequest, type FlowDeps, type Outcome } from "@/lib/agent-flow";
import { agentAccount, agentCap } from "@/lib/agent-server";
import { auditLog } from "@/lib/audit";
import { defaultNetwork } from "@/lib/env";
import { explain } from "@/lib/errors";
import { makeClaudeJudge } from "@/lib/llm-judge";
import { parseRefundRequest, refundRequestMessage } from "@/lib/refund-request";
import { clientIp, limiter } from "@/lib/relayer-server";
import { failClosed } from "@/lib/store-guard";
import { getStore } from "@/lib/store";
import { reversaAbi } from "@/lib/reversa-abi";

/**
 * The refund assistant. A customer asks for a refund (signed with the wallet that paid); this route decides and,
 * if the answer is yes, sends Reversa.refund from the AGENT key.
 *
 * Safety, in the order it happens (details in lib/agent-flow.ts):
 *   signed by the payer -> written rules (lib/refund-policy.ts) -> optional Claude veto -> previewRefund must be 0 -> refund().
 * Reversa.refund has no recipient argument: the contract pays the order's payer, whoever sends the transaction.
 * The customer's note is untrusted. It only goes to the optional Claude call and the audit log.
 * The agent key is read from process.env only and is never logged or returned.
 *
 * SHARED STATE: the decision log, the "one final decision per order" memory, the atomic "being decided now" claim, the rate limits and
 * the daily cap are in the shared store (lib/store.ts: Upstash Redis on Vercel), so they hold across instances and cold starts. The claim
 * is taken BEFORE anything is sent; if the storage is down the route answers 503 and no refund goes out (fail closed). The contract's own
 * budgets (per refund, daily, lifetime) are what really bound the money.
 */
export const runtime = "nodejs";
/** Seconds a serverless host may let this route run (it waits on the chain, and for /api/agent also on Claude). */
export const maxDuration = 30;

const PER_IP_PER_MINUTE = 6;
const PER_ORDER_PER_MINUTE = 4;
const fail = (error: string, status = 400) => NextResponse.json({ error }, { status });

export async function GET() {
  // `store` says which storage is active ("redis" = shared, "memory" = this instance only). A word, never a value.
  return NextResponse.json({ enabled: Boolean(agentAccount() && defaultNetwork.reversa), claude: Boolean(process.env.ANTHROPIC_API_KEY?.trim()), store: getStore().kind });
}

function publicOutcome(o: Outcome, existing = false) {
  return { decision: o.decision, message: o.message, engine: o.engine, amount: o.amount?.toString(), hash: o.hash, existing };
}

export const POST = failClosed(async (req: Request) => {
  if (await limiter.limited(`agent-ip:${clientIp(req)}`, PER_IP_PER_MINUTE)) return fail("Too many requests. Wait a minute and try again.", 429);
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return fail("Invalid request.");
  }
  const parsed = parseRefundRequest(body, Math.floor(Date.now() / 1000));
  if (!parsed.ok) return fail(parsed.error);
  const r = parsed.request;

  // Who is asking? The signature must recover to an address, and the flow checks it is the order's payer.
  let signer: Address;
  try {
    signer = await recoverMessageAddress({ message: refundRequestMessage({ orderKey: r.orderKey, reason: r.reason, note: r.note, ts: r.ts }), signature: r.signature });
  } catch {
    return fail("Invalid signature.");
  }
  if (await limiter.limited(`agent-order:${r.orderKey}`, PER_ORDER_PER_MINUTE)) return fail("Too many attempts for this order. Wait a minute.", 429);

  // One final answer per order: asking again returns the same answer instead of re-rolling it.
  const earlier = await auditLog.final(r.orderKey);
  if (earlier) return NextResponse.json(publicOutcome(earlier, true));

  const net = defaultNetwork;
  const account = agentAccount();
  const reversa = net.reversa;
  if (!account || !reversa) return fail("The refund assistant isn't available right now. Please contact the shop.", 503);

  // Atomic guard: of any number of parallel requests for this order, exactly one gets to decide (and possibly send a refund).
  // It is recorded BEFORE anything can be sent. If the storage is down this throws and failClosed answers 503: no refund goes out.
  if (!(await auditLog.claim(r.orderKey))) return fail("A decision for this order is already being made. Please wait a few seconds and reload.", 409);

  const transport = http();
  const client = createPublicClient({ chain: net.chain, transport });
  const wallet = createWalletClient({ account, chain: net.chain, transport });
  const apiKey = process.env.ANTHROPIC_API_KEY?.trim();

  const deps: FlowDeps = {
    readOrder: (key) => client.readContract({ address: reversa, abi: reversaAbi, functionName: "orderOf", args: [key] }),
    chainNow: async () => Number((await client.getBlock()).timestamp),
    perRefundMax: () => client.readContract({ address: reversa, abi: reversaAbi, functionName: "perRefundMax" }),
    // The address the contract treats as the agent is OUR key's address. If the owner set a different agent, previewRefund says NotAuthorized.
    agentAddress: async () => account.address,
    preview: (agent, key, amount) => client.readContract({ address: reversa, abi: reversaAbi, functionName: "previewRefund", args: [agent, key, amount] }),
    send: async (key, amount, reason) => {
      const call = { account, address: reversa, abi: reversaAbi, functionName: "refund", args: [key, amount, reason] } as const;
      await client.simulateContract(call);
      // Reserve one refund under the daily cap BEFORE sending (atomic). If the storage is down this throws and nothing is sent.
      if (!(await agentCap.tryRecord())) throw new Error("The refund assistant has reached its daily limit.");
      return wallet.writeContract({ ...call, type: "legacy" });
    },
    judge: apiKey ? makeClaudeJudge(apiKey) : undefined,
    explainError: explain,
  };

  let outcome: Outcome;
  try {
    outcome = await processRefundRequest({ orderKey: r.orderKey, signer, reason: r.reason, note: r.note }, deps);
  } catch (e) {
    console.error("[agent] request failed", e instanceof Error ? e.name : "error");
    await auditLog.releaseClaim(r.orderKey).catch(() => undefined);
    return fail("The refund assistant could not be reached. Please try again in a moment.", 503);
  }

  // From here a refund may already be on chain, so a storage failure must NOT turn into "nothing was sent". Record what we can,
  // log what we cannot, and still answer with the real outcome. (The claim stays for 2 minutes; the contract refuses a second refund.)
  try {
    await auditLog.record({
      orderKey: r.orderKey,
      payer: signer,
      reason: r.reason,
      note: r.note,
      engine: outcome.engine,
      decision: outcome.decision,
      amount: outcome.amount?.toString(),
      code: outcome.code,
      message: outcome.message,
      detail: outcome.detail,
      hash: outcome.hash,
    });
    await auditLog.remember(r.orderKey, outcome);
    await auditLog.releaseClaim(r.orderKey);
  } catch (e) {
    console.error("[agent] could not record the decision", e instanceof Error ? e.name : "error", outcome.decision, r.orderKey);
  }
  // A transient failure ("blocked") decided nothing: let the customer try again straight away.
  if (outcome.decision === "blocked") await auditLog.releaseClaim(r.orderKey).catch(() => undefined);
  return NextResponse.json(publicOutcome(outcome));
});
