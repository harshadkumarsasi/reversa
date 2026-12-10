import { BaseError, ContractFunctionRevertedError, UserRejectedRequestError } from "viem";

/**
 * Every Reversa custom error and every previewRefund code, in plain language, in this one file.
 * Anything the customer, the merchant or the refund agent is told about a refusal comes from here.
 *
 * Keep it in step with contracts/src/Reversa.sol: lib/errors.test.ts fails if an error in the ABI has no
 * message here, or if a previewRefund code points at the wrong error.
 */

/** One sentence for each custom error in Reversa.sol, keyed by the error's name. */
export const REVERSA_ERRORS: Record<string, string> = {
  // The refund errors. Each one is also a previewRefund code (REFUND_CODES below).
  NotAuthorized: "Only the shop owner, or the shop's refund assistant, can do this.",
  AgentNotSet: "The refund assistant is switched off. The shop owner has removed its access.",
  AgentExpired: "The refund assistant's permission has run out. The shop owner has to renew it.",
  Paused: "The shop has paused payments and assistant refunds. The owner can still refund directly.",
  OrderNotFound: "We can't find that order.",
  AlreadySettled: "This order is already settled and the shop has been paid, so it can no longer be refunded.",
  HoldWindowClosed: "The hold window has ended, so this order can no longer be refunded.",
  ZeroAmount: "The amount must be more than zero.",
  RefundExceedsPaid: "That is more than is left to refund on this order. A refund can never be larger than what was paid.",
  PerRefundCapExceeded: "That is above the refund assistant's limit for a single refund.",
  DailyBudgetExceeded: "The refund assistant has used up today's refund budget.",
  TotalBudgetExceeded: "The refund assistant has used its whole refund allowance.",
  // The other errors.
  ZeroAddress: "An address is missing. A zero address is not allowed here.",
  FeeTooHigh: "The service fee can't be higher than 5%.",
  InvalidHoldSeconds: "The hold window must be between 1 minute and 30 days.",
  AlreadyPaid: "This order is already paid. Start a new order.",
  HoldWindowOpen: "The hold window is still open, so the payment can't be released to the shop yet.",
  NothingToSettle: "There is nothing left to pay out for this order. It may have been refunded in full.",
  SelfRecipient: "The payout and fee address can't be the payment contract itself.",
};

/** previewRefund return codes (SPEC.md §10 and §11), in order. Each names the custom error `refund` reverts with. */
export const REFUND_CODE_ERRORS = [
  null, // 0 OK
  "NotAuthorized",
  "AgentNotSet",
  "AgentExpired",
  "Paused",
  "OrderNotFound",
  "AlreadySettled",
  "HoldWindowClosed",
  "ZeroAmount",
  "RefundExceedsPaid",
  "PerRefundCapExceeded",
  "DailyBudgetExceeded",
  "TotalBudgetExceeded",
] as const;

export interface RefundCodeInfo {
  code: number;
  /** "OK", or the name of the custom error. */
  name: string;
  /** Plain-language message. */
  message: string;
  ok: boolean;
}

/** What a previewRefund code means. Unknown codes get a safe generic message (a newer contract could add codes). */
export function describeRefundCode(code: number): RefundCodeInfo {
  if (code === 0) return { code, name: "OK", message: "This refund is allowed.", ok: true };
  const name = REFUND_CODE_ERRORS[code];
  if (!name) return { code, name: "Unknown", message: "The contract refused this refund for a reason this app doesn't recognise.", ok: false };
  return { code, name, message: REVERSA_ERRORS[name], ok: false };
}

export function refundCodeMessage(code: number): string {
  return describeRefundCode(code).message;
}

/** The message for a custom error name, if it is one of ours. */
export function reversaErrorMessage(name: string | undefined): string | undefined {
  return name !== undefined && Object.hasOwn(REVERSA_ERRORS, name) ? REVERSA_ERRORS[name] : undefined;
}

/** Revert strings from the tUSD8 token (a USDC-style token), matched loosely. */
const TOKEN_REASONS: [RegExp, string][] = [
  [/authorization is used or canceled|authorization is used/i, "This payment authorization was already used. Start a new order and sign again."],
  [/authorization is not yet valid/i, "This payment authorization isn't valid yet. Check your device clock and sign again."],
  [/authorization is expired|expired/i, "Your signature expired before it was submitted. Nothing was charged. Sign again."],
  [/invalid signature/i, "The signature doesn't match this order or amount. Sign again."],
  [/caller must be the payee/i, "This payment authorization can only be used by the shop's payment contract."],
  [/blacklisted/i, "This wallet is blocked by the token's issuer, so it can't send or receive tUSD8."],
  [/exceeds balance|insufficient balance/i, "Not enough tUSD8 in your wallet for this order."],
  [/allowance/i, "The approval is lower than the order total. Approve again."],
  [/paused/i, "tUSD8 transfers are paused by the token's issuer right now. Try again later."],
];

/** Turns wallet / RPC / revert errors into one sentence a person can act on. */
export function explain(error: unknown): string {
  if (typeof error === "string" && error) return error;
  if (!(error instanceof Error)) return "Something went wrong. Try again.";
  // MetaMask won't add a network whose RPC URL another saved network already uses.
  const dup = /same RPC endpoint as existing network for chain \w+ \('([^']*)'\)/.exec(fullMessage(error));
  if (dup) return `Your wallet already has a network ("${dup[1]}") using the same RPC address. Edit or remove that network in your wallet, then try again.`;
  if (error instanceof BaseError) {
    if (error.walk((e) => e instanceof UserRejectedRequestError)) return "You cancelled the request in your wallet. Nothing was sent.";
    const revert = error.walk((e) => e instanceof ContractFunctionRevertedError);
    if (revert instanceof ContractFunctionRevertedError) {
      const known = reversaErrorMessage(revert.data?.errorName);
      if (known) return known;
      const reason = revert.reason ?? "";
      for (const [pattern, message] of TOKEN_REASONS) if (pattern.test(reason)) return message;
      if (reason) return reason;
    }
    if (/insufficient funds/i.test(error.message)) return "Not enough tQDAY for the network fee. Use gasless checkout, or get some from the faucet.";
    return error.shortMessage;
  }
  for (const [pattern, message] of TOKEN_REASONS) if (pattern.test(error.message)) return message;
  return error.message;
}

/** Wallet errors often hide the real reason in `cause` or `data.cause`. */
function fullMessage(error: unknown, depth = 0): string {
  if (!error || typeof error !== "object" || depth > 5) return "";
  const e = error as { message?: unknown; details?: unknown; cause?: unknown; data?: { cause?: unknown; message?: unknown } };
  return [e.message, e.details, e.data?.message, fullMessage(e.cause, depth + 1), fullMessage(e.data?.cause, depth + 1)]
    .filter((m) => typeof m === "string" && m)
    .join(" | ");
}
