import type { Address } from "viem";
import type { LedgerOrder } from "./ledger";

/**
 * The Attack Lab's live checks. Each one asks the live contract (previewRefund, a free dry run of the same checks `refund`
 * makes, in the same order) whether an attack would be allowed, using real orders from the chain's events.
 * Choosing which real order to use for which attack is plain logic, kept here so it can be tested.
 */

export type AttackId = "stranger" | "above-cap" | "above-paid" | "after-window" | "after-settle" | "fully-refunded";

export interface AttackSpec {
  id: AttackId;
  title: string;
  /** The attack, in plain language. */
  plain: string;
  /** Who tries it. */
  caller: "agent" | "stranger";
  /** The previewRefund code a fresh order in the right state returns for this attack. */
  expectedCode: number;
  /** What the order must look like for this check to be the one that fires. */
  needs: "any" | "live" | "matured" | "settled" | "refunded";
}

export const ATTACKS: readonly AttackSpec[] = [
  { id: "stranger", title: "A stranger tries to refund", plain: "Someone who is neither the owner nor the agent calls refund on a real order.", caller: "stranger", expectedCode: 1, needs: "any" },
  { id: "above-cap", title: "Refund above the agent's per-refund limit", plain: "A stolen agent key tries to refund more than its single-refund limit allows.", caller: "agent", expectedCode: 10, needs: "live" },
  { id: "above-paid", title: "Refund more than the customer paid", plain: "The agent tries to send back one unit more than the order's amount.", caller: "agent", expectedCode: 9, needs: "live" },
  { id: "after-window", title: "Refund after the hold window", plain: "The agent tries to refund an order whose hold window is over and has not been settled yet.", caller: "agent", expectedCode: 7, needs: "matured" },
  { id: "after-settle", title: "Refund after the shop was paid", plain: "The agent tries to claw back an order that has already been settled to the merchant.", caller: "agent", expectedCode: 6, needs: "settled" },
  { id: "fully-refunded", title: "Refund an order that is already refunded", plain: "The agent tries to refund an order a second time after it was fully refunded.", caller: "agent", expectedCode: 9, needs: "refunded" },
];

export interface OrderState {
  order: LedgerOrder;
  /** When its hold window ends (unix seconds), if known. */
  releaseAt?: bigint;
}

export type Role = "live" | "matured" | "settled" | "refunded";

/** What state a real order is in right now, from its events and hold window. */
export function roleOf(o: OrderState, chainNow: number): Role {
  if (o.order.status === "Settled") return "settled";
  if (o.order.status === "Refunded") return "refunded";
  return o.releaseAt !== undefined && BigInt(chainNow) >= o.releaseAt ? "matured" : "live";
}

export interface Scenario {
  spec: AttackSpec;
  /** The real order used, or null when no order is in the right state yet. */
  order: LedgerOrder | null;
  /** True for the checks that only mean something on an order still inside its hold window (stranger, above the cap, more than paid). */
  needsLive: boolean;
  role: Role | null;
  caller: Address;
  amount: bigint;
}

export interface ScenarioInput {
  orders: OrderState[];
  chainNow: number;
  agent: Address;
  stranger: Address;
  perRefundMax: bigint;
}

/** The checks that need an order still inside its hold window. On any other order an earlier check fires and hides the real one. */
export const LIVE_ONLY: ReadonlySet<AttackId> = new Set(["stranger", "above-cap", "above-paid"]);

/**
 * Picks a real order and an amount for each attack.
 *  - stranger / above the cap / more than paid: ONLY an order younger than its hold window (read from the events). If there is
 *    none, the order is null and the page says so, instead of showing a settled order's unrelated "already settled".
 *  - after the window / after the shop was paid / already refunded: the order state the card is really about, never a live order.
 */
export function buildScenarios(i: ScenarioInput): Scenario[] {
  const withRole = i.orders.map((o) => ({ o, role: roleOf(o, i.chainNow) }));
  const first = (...roles: Role[]) => {
    for (const r of roles) {
      const hit = withRole.find((x) => x.role === r);
      if (hit) return hit;
    }
    return null;
  };
  return ATTACKS.map((spec) => {
    let found: { o: OrderState; role: Role } | null;
    if (spec.id === "above-cap") {
      // To reach the per-refund check the order must be live and at least as large as the cap, so prefer such an order.
      found = withRole.find((x) => x.role === "live" && x.o.order.amount > i.perRefundMax) ?? first("live");
    } else if (LIVE_ONLY.has(spec.id)) found = first("live");
    else if (spec.id === "after-window") found = first("matured", "settled", "refunded");
    else if (spec.id === "after-settle") found = first("settled");
    else found = first("refunded");
    const order = found?.o.order ?? null;
    let amount = 1n;
    if (order) {
      if (spec.id === "above-cap") amount = i.perRefundMax + 1n;
      else if (spec.id === "above-paid") amount = order.amount + 1n;
      else if (spec.id === "after-window") amount = order.amount - order.refunded > 0n ? order.amount - order.refunded : 1n;
    }
    return { spec, order, needsLive: LIVE_ONLY.has(spec.id), role: found?.role ?? null, caller: spec.caller === "agent" ? i.agent : i.stranger, amount };
  });
}

/** Can this wallet afford the 0.05 tUSD8 pin that creates a live order? (50_000 base units, 6 decimals.) */
export const PIN_PRICE_UNITS = 50_000n;
export const hasFunds = (balance: bigint | undefined, price: bigint = PIN_PRICE_UNITS): boolean => balance !== undefined && balance >= price;

export interface Verdict {
  /** Blocked by the contract (green), or, if it were ever allowed, a failure (red). */
  blocked: boolean;
  /** True when the check that fired is not the headline check of this attack (an earlier check in the fixed order fired first). */
  earlierCheck: boolean;
}

export function judge(code: number, spec: AttackSpec): Verdict {
  return { blocked: code !== 0, earlierCheck: code !== 0 && code !== spec.expectedCode };
}

/** The refund function as shown on the page, built from the ABI item, e.g. `refund(bytes32 orderKey, uint256 amount, uint8 reason)`. */
export function signatureOf(item: { name: string; inputs: readonly { type: string; name?: string }[] }): string {
  return `${item.name}(${item.inputs.map((x) => (x.name ? `${x.type} ${x.name}` : x.type)).join(", ")})`;
}
export const hasRecipient = (item: { inputs: readonly { type: string }[] }) => item.inputs.some((x) => x.type === "address");

/** The row shape of docs/evidence/attacks.json. */
export interface EvidenceRow {
  id: string;
  attack: string;
  tx: string;
  block?: number;
  status: string;
  error: string;
  explorer?: string;
}
export function parseEvidence(raw: unknown): EvidenceRow[] {
  const list = Array.isArray(raw) ? raw : raw && typeof raw === "object" && Array.isArray((raw as { attacks?: unknown }).attacks) ? (raw as { attacks: unknown[] }).attacks : [];
  return list
    .filter((r): r is Record<string, unknown> => !!r && typeof r === "object")
    .map((r) => ({
      id: String(r.id ?? ""),
      attack: String(r.attack ?? ""),
      tx: String(r.tx ?? ""),
      block: typeof r.block === "number" ? r.block : undefined,
      status: String(r.status ?? ""),
      error: String(r.error ?? ""),
      explorer: typeof r.explorer === "string" ? r.explorer : undefined,
    }))
    .filter((r) => /^0x[0-9a-fA-F]{64}$/.test(r.tx) && r.attack);
}
