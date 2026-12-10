"use client";

import { ConnectButton } from "@rainbow-me/rainbowkit";
import { txUrl } from "@aevum-kit/aevum";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import type { Hex } from "viem";
import { useAccount, useConfig } from "wagmi";
import { signMessage } from "wagmi/actions";
import { useToast } from "@/components/Toast";
import { explain } from "@/lib/errors";
import { useNetwork } from "@/lib/network";
import { describeRequest, type RequestDecision } from "@/lib/refund-status";
import { NOTE_MAX, REQUEST_REASONS, refundRequestMessage, sanitizeNote } from "@/lib/refund-request";

interface Reply {
  decision?: RequestDecision;
  message?: string;
  hash?: Hex;
  error?: string;
}

/**
 * "Request a refund". The customer picks a reason and may add a short note, and signs the request with the wallet that paid
 * (so nobody else can ask on their behalf). The server's refund assistant decides, and one of three things shows here:
 *   green  = approved and sent,
 *   amber  = sent to the shop owner for review (the assistant is not allowed to send it; this is NOT a refusal),
 *   red    = not approved.
 * The state is read back from the server (GET /api/agent/status) so it survives a reload. It comes from the shared decision log
 * (Upstash Redis, 30 days); if that storage is unavailable the form simply shows again, and the chain stays the source of truth.
 * The money can only go back to the wallet that paid; nothing typed here chooses an address or an amount.
 */
export function RefundRequestForm({ orderKey, payer, windowOpen, onDecided }: { orderKey: Hex; payer: string; windowOpen: boolean; onDecided: () => void }) {
  const { net } = useNetwork();
  const config = useConfig();
  const toast = useToast();
  const { address, isConnected } = useAccount();
  const [reason, setReason] = useState<number>(REQUEST_REASONS[0].code);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [reply, setReply] = useState<Reply | null>(null);

  const status = useQuery({
    queryKey: ["refund-status", orderKey],
    queryFn: async () => {
      const res = await fetch(`/api/agent/status?orderKey=${orderKey}`, { cache: "no-store" });
      if (!res.ok) throw new Error("status");
      return (await res.json()) as { decision: RequestDecision | null; message: string };
    },
    // While it waits for the owner, check back so the receipt updates when they decide.
    refetchInterval: (q) => (q.state.data?.decision === "escalated" ? 5000 : false),
    retry: 1,
  });

  const isPayer = isConnected && address?.toLowerCase() === payer.toLowerCase();
  // A fresh reply from this session wins; otherwise what the server remembers.
  const decision = reply?.decision ?? status.data?.decision ?? null;
  const view = describeRequest(decision, reply?.message ?? status.data?.message);
  const showStatus = view !== null && !view.retry;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!address) return;
    setBusy(true);
    setReply(null);
    try {
      const clean = sanitizeNote(note);
      const ts = Math.floor(Date.now() / 1000);
      const signature = await signMessage(config, { account: address, message: refundRequestMessage({ orderKey, reason, note: clean, ts }) });
      const res = await fetch("/api/agent", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ orderKey, reason, note: clean, ts, signature }) });
      const data = (await res.json().catch(() => ({}))) as Reply;
      if (!res.ok && !data.decision) {
        const message = data.error ?? "The refund assistant could not be reached. Please try again.";
        setReply({ error: message });
        toast.show({ kind: "error", title: "Refund request not sent", body: message });
        return;
      }
      setReply(data);
      void status.refetch();
      const v = describeRequest(data.decision, data.message);
      if (data.decision === "approved") {
        toast.show({ kind: "success", title: "Refund approved", body: data.message, href: data.hash && net.hasExplorer ? txUrl(data.hash) : undefined });
        onDecided();
      } else if (data.decision === "escalated") {
        toast.show({ kind: "warning", title: v?.title ?? "Sent to the shop owner", body: "You'll see the refund on this page once it is approved." });
      } else if (v) {
        toast.show({ kind: "error", title: v.title, body: data.message });
      }
    } catch (err) {
      const message = explain(err);
      setReply({ error: message });
      toast.show({ kind: "error", title: "Refund request not sent", body: message });
    } finally {
      setBusy(false);
    }
  }

  // Once the hold window is over there is nothing to request. Keep showing an earlier answer, but not an empty form.
  if (!windowOpen && !status.isLoading && !showStatus) return null;

  return (
    <section className="card stack" aria-label="Request a refund">
      <h2>Request a refund</h2>
      {status.isLoading ? (
        <div className="skeleton sk-block" aria-busy="true" aria-label="Checking your refund request" />
      ) : showStatus && view ? (
        <div className={`notice ${view.tone}`} role={view.tone === "bad" ? "alert" : "status"} data-state={decision}>
          <strong>{view.title}</strong>
          <span>{view.text}</span>
          {decision === "escalated" && <span>We will update this page by itself. Nothing more is needed from you.</span>}
          {decision === "approved" && reply?.hash && net.hasExplorer && (
            <a href={txUrl(reply.hash)} target="_blank" rel="noreferrer">
              View on explorer<span className="sr-only"> (opens in a new tab)</span>
            </a>
          )}
        </div>
      ) : !isConnected ? (
        <div className="stack-sm">
          <p className="fine">Connect the wallet that paid for this order. Refunds can only go back to that wallet.</p>
          <ConnectButton label="Connect wallet" />
        </div>
      ) : !isPayer ? (
        <div className="notice info" role="status">
          <strong>This is not the wallet that paid</strong>
          <span>Only the paying wallet can request a refund. Switch accounts in your wallet to continue.</span>
        </div>
      ) : (
        <form className="stack" onSubmit={submit}>
          <p className="fine">While the hold window is open, our refund assistant can send your money back. It decides using the shop&apos;s written policy.</p>
          <label className="field-label">
            Reason
            <select className="select" value={reason} onChange={(e) => setReason(Number(e.target.value))} disabled={busy}>
              {REQUEST_REASONS.map((r) => (
                <option key={r.code} value={r.code}>
                  {r.label}
                </option>
              ))}
            </select>
          </label>
          <label className="field-label">
            <span>
              Note <span className="hint">(optional)</span>
            </span>
            <textarea className="textarea" value={note} maxLength={NOTE_MAX} onChange={(e) => setNote(e.target.value)} disabled={busy} aria-describedby="note-count" />
            <span id="note-count" className="hint">
              {note.length} / {NOTE_MAX}. The note is for the shop&apos;s records. It cannot change who is paid or how much.
            </span>
          </label>
          {(view?.retry || reply?.error) && (
            <div className="notice bad" role="alert">
              <strong>{view?.retry ? view.title : "Request not sent"}</strong>
              <span>{view?.retry ? view.text : reply?.error}</span>
            </div>
          )}
          <button type="submit" className="btn" disabled={busy} aria-busy={busy}>
            {busy && <span className="spinner" aria-hidden="true" />}
            {busy ? "Asking the assistant…" : "Request refund"}
          </button>
          <p className="fine">Your wallet will ask you to sign a message. It is free and sends no transaction.</p>
        </form>
      )}
    </section>
  );
}
