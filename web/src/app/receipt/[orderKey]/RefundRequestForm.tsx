"use client";

import { ConnectButton } from "@rainbow-me/rainbowkit";
import { txUrl } from "@aevum-kit/aevum";
import { useState } from "react";
import type { Hex } from "viem";
import { useAccount, useConfig } from "wagmi";
import { signMessage } from "wagmi/actions";
import { useToast } from "@/components/Toast";
import { explain } from "@/lib/errors";
import { useNetwork } from "@/lib/network";
import { NOTE_MAX, REQUEST_REASONS, refundRequestMessage, sanitizeNote } from "@/lib/refund-request";

interface Reply {
  decision?: "approved" | "denied" | "blocked";
  message?: string;
  hash?: Hex;
  escalate?: boolean;
  error?: string;
}

/**
 * "Request a refund". The customer picks a reason and may add a short note. They sign the request with the wallet
 * that paid (so nobody else can ask on their behalf), and the server's refund assistant decides.
 * The money can only ever go back to the wallet that paid; nothing typed here chooses an address or an amount.
 */
export function RefundRequestForm({ orderKey, payer, onDecided }: { orderKey: Hex; payer: string; onDecided: () => void }) {
  const { net } = useNetwork();
  const config = useConfig();
  const toast = useToast();
  const { address, isConnected } = useAccount();
  const [reason, setReason] = useState<number>(REQUEST_REASONS[0].code);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [reply, setReply] = useState<Reply | null>(null);

  const isPayer = isConnected && address?.toLowerCase() === payer.toLowerCase();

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
      if (data.decision === "approved") {
        toast.show({ kind: "success", title: "Refund approved", body: data.message, href: data.hash && net.hasExplorer ? txUrl(data.hash) : undefined });
        onDecided();
      } else {
        toast.show({ kind: "error", title: data.decision === "blocked" ? "Refund could not be sent" : "Refund not approved", body: data.message });
      }
    } catch (err) {
      const message = explain(err);
      setReply({ error: message });
      toast.show({ kind: "error", title: "Refund request not sent", body: message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card stack" aria-label="Request a refund">
      <h2>Request a refund</h2>
      {!isConnected ? (
        <div className="stack-sm">
          <p className="fine">Connect the wallet that paid for this order. Refunds can only go back to that wallet.</p>
          <ConnectButton label="Connect wallet" />
        </div>
      ) : !isPayer ? (
        <div className="notice info" role="status">
          <strong>This is not the wallet that paid</strong>
          <span>Only the paying wallet can request a refund. Switch accounts in your wallet to continue.</span>
        </div>
      ) : reply?.decision === "approved" ? (
        <div className="notice good" role="status">
          <strong>Refund approved</strong>
          <span>{reply.message}</span>
          {reply.hash && net.hasExplorer && (
            <a href={txUrl(reply.hash)} target="_blank" rel="noreferrer">
              View on explorer<span className="sr-only"> (opens in a new tab)</span>
            </a>
          )}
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
          {reply && (reply.decision || reply.error) && (
            <div className="notice bad" role="alert">
              <strong>{reply.decision === "blocked" ? "The refund could not be sent" : reply.decision ? "Refund not approved" : "Request not sent"}</strong>
              <span>{reply.message ?? reply.error}</span>
              {reply.escalate && <span>The shop owner can still refund you directly.</span>}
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
