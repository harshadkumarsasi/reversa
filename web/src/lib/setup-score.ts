/** The setup page's score. Rows marked "na" (not needed here) are shown but never counted, so they can never be "an item to fix". */
export type CheckStatus = "ok" | "warn" | "bad" | "idle" | "na";

export function scoreChecks(statuses: CheckStatus[]): { passed: number; left: number; total: number } {
  const counted = statuses.filter((s) => s !== "na");
  const passed = counted.filter((s) => s === "ok").length;
  return { passed, left: counted.length - passed, total: counted.length };
}

/** What the Gas row says. Neutral, because checkout is gasless: a relayer pays the network fee. */
export const GAS_NOT_NEEDED = "Not needed for checkout (payments are gasless). Only needed for the standard method.";
