/**
 * What the receipt page shows for a refund request, from the assistant's decision.
 * One pure function so the three outcomes (green, amber, red) are tested and cannot drift apart.
 *
 * "escalated" is NOT a failure: the assistant was not allowed to send it and the shop owner will decide, so it is amber
 * and never labelled "not approved".
 */
export type RequestDecision = "approved" | "escalated" | "denied" | "blocked";

export interface RequestView {
  tone: "good" | "warn" | "bad";
  title: string;
  /** Plain-language line. */
  text: string;
  /** Show the request form again? Only for a transient failure the customer may retry. */
  retry: boolean;
}

export function describeRequest(decision: RequestDecision | null | undefined, message?: string): RequestView | null {
  switch (decision) {
    case "approved":
      return { tone: "good", title: "Refund approved", text: message || "Your refund has been approved.", retry: false };
    case "escalated":
      return {
        tone: "warn",
        title: "Sent to the shop owner for review",
        // The server's sentence starts with the title; don't say it twice.
        text: message?.replace(/^Sent to the shop owner for review\.\s*/, "") || "Your request is waiting for the shop owner. You will see the refund here as soon as it is approved.",
        retry: false,
      };
    case "denied":
      return { tone: "bad", title: "Refund not approved", text: message || "Your refund request was not approved.", retry: false };
    case "blocked":
      return { tone: "bad", title: "The refund could not be sent", text: message || "Something went wrong sending the refund. Please try again.", retry: true };
    default:
      return null;
  }
}
