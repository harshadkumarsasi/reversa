import type { Address } from "viem";

/** The refund agent's state and budgets, worked out from the contract's public values. Pure, so it can be tested. */

export const BUDGET_WINDOW_SECONDS = 24 * 60 * 60;
const ZERO = "0x0000000000000000000000000000000000000000";

export interface AgentRaw {
  agent: Address;
  active: boolean;
  expiry: bigint;
  perRefundMax: bigint;
  dailyBudget: bigint;
  totalBudget: bigint;
  totalSpent: bigint;
  windowStart: bigint;
  windowSpent: bigint;
}

export type AgentState = "Active" | "Expired" | "Revoked" | "Not set";

export interface AgentView extends AgentRaw {
  state: AgentState;
  /** What is left in today's window (the full daily budget once the window has ended). */
  dailyRemaining: bigint;
  dailyUsed: bigint;
  /** What is left of the lifetime budget. */
  lifetimeRemaining: bigint;
  /** What the agent can refund right now in total: the smaller of the two. Same rule as Reversa.agentBudgetRemaining(). */
  remaining: bigint;
}

const sub = (a: bigint, b: bigint) => (a > b ? a - b : 0n);

/** `now` is unix seconds. The contract's own check (an agent counts as expired once now >= expiry) is the authority. */
export function describeAgent(raw: AgentRaw, now: number): AgentView {
  const windowOver = BigInt(now) >= raw.windowStart + BigInt(BUDGET_WINDOW_SECONDS);
  const dailyUsed = windowOver ? 0n : raw.windowSpent;
  const dailyRemaining = sub(raw.dailyBudget, dailyUsed);
  const lifetimeRemaining = sub(raw.totalBudget, raw.totalSpent);
  const remaining = dailyRemaining < lifetimeRemaining ? dailyRemaining : lifetimeRemaining;
  let state: AgentState;
  if (raw.agent === ZERO) state = "Not set";
  else if (!raw.active) state = "Revoked";
  else if (BigInt(now) >= raw.expiry) state = "Expired";
  else state = "Active";
  return { ...raw, state, dailyRemaining, dailyUsed, lifetimeRemaining, remaining };
}

/** Whole-percent shares of the lifetime budget for the gauge (used, left). Never NaN. */
export function gaugeShares(v: Pick<AgentView, "totalBudget" | "totalSpent">): { used: number; left: number } {
  if (v.totalBudget === 0n) return { used: 0, left: 0 };
  const used = Math.min(100, Number((v.totalSpent * 10_000n) / v.totalBudget) / 100);
  return { used, left: 100 - used };
}
