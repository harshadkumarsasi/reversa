"use client";

import { txUrl } from "@aevum-kit/aevum";
import { useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useMemo, useRef, useState } from "react";
import type { Hex } from "viem";
import { useAccount, useConfig } from "wagmi";
import { readContract, signMessage, simulateContract, waitForTransactionReceipt, writeContract } from "wagmi/actions";
import { ReceiptId } from "@/components/ReceiptId";
import { useToast } from "@/components/Toast";
import { useToken } from "@/components/useToken";
import type { AuditEntry } from "@/lib/audit";
import { describeRefundCode, explain } from "@/lib/errors";
import { money } from "@/lib/format";
import { useNetwork } from "@/lib/network";
import { auditReadMessage, REQUEST_MAX_AGE_SECONDS, REQUEST_REASONS, reviewMessage } from "@/lib/refund-request";
import { logView, pendingReviews } from "@/lib/review";
import { reversaAbi } from "@/lib/reversa-abi";

const ENGINE = { rules: "Policy rules", claude: "Claude", contract: "Contract check", owner: "Shop owner" } as const;
const reasonLabel = (c: number) => REQUEST_REASONS.find((r) => r.code === c)?.label ?? "Other";

/**
 * Owner-only. Two things in one place, from one signed read of the server's decision log:
 *  - the review queue: escalated requests, with Approve (a refund sent from THIS browser's owner wallet) and Decline;
 *  - the decision log: Approved (green), Escalated (amber), Denied (red).
 * The log holds customers' notes, shown as plain text. It is in the server's memory only; refunds are permanent on chain.
 */
export function AuditPanel() {
  const { net } = useNetwork();
  const config = useConfig();
  const toast = useToast();
  const token = useToken();
  const queryClient = useQueryClient();
  const { address, chainId: walletChain } = useAccount();
  const [entries, setEntries] = useState<AuditEntry[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [working, setWorking] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [rowError, setRowError] = useState<Record<string, string>>({});
  const proof = useRef<{ ts: number; signature: Hex } | null>(null);
  const reversa = net.reversa;
  const chainId = net.chain.id;

  const queue = useMemo(() => (entries ? pendingReviews(entries) : []), [entries]);
  const m = (v: bigint) => money(v, token.decimals);

  async function load(silent = false) {
    if (!address) return;
    if (!silent) setBusy(true);
    setError(null);
    try {
      const now = Math.floor(Date.now() / 1000);
      // One signature is reused for a few minutes, so Refresh does not ask the wallet every time.
      if (!proof.current || now - proof.current.ts > REQUEST_MAX_AGE_SECONDS - 30) {
        proof.current = { ts: now, signature: await signMessage(config, { account: address, message: auditReadMessage(now) }) };
      }
      const res = await fetch("/api/agent/audit", { headers: { "x-audit-ts": String(proof.current.ts), "x-audit-signature": proof.current.signature } });
      const data = (await res.json().catch(() => ({}))) as { entries?: AuditEntry[]; error?: string; unavailable?: boolean };
      if (!res.ok || !data.entries) {
        proof.current = null;
        throw new Error(data.error ?? "Could not read the decision log.");
      }
      setEntries(data.entries);
      setUnavailable(Boolean(data.unavailable));
    } catch (e) {
      const message = explain(e);
      setError(message);
      if (!silent) toast.show({ kind: "error", title: "Could not load the decision log", body: message });
    } finally {
      setBusy(false);
    }
  }

  /** Approve: the owner's own wallet sends Reversa.refund(orderKey, amount, reason). No relayer and no agent key are involved. */
  async function approve(e: AuditEntry) {
    if (!reversa || !address || !e.amount) return;
    const key = e.orderKey;
    setWorking(key);
    setRowError((r) => ({ ...r, [key]: "" }));
    const amount = BigInt(e.amount);
    const t = toast.show({ kind: "pending", title: "Checking the refund", body: "Asking the contract whether it will go through." });
    try {
      // The contract's own dry run, as the owner. Owner refunds ignore the agent's limits, but not the hold window or the amount paid.
      const code = await readContract(config, { address: reversa, abi: reversaAbi, functionName: "previewRefund", args: [address, key, amount], chainId });
      if (code !== 0) throw new Error(describeRefundCode(code).message);
      const { request } = await simulateContract(config, { account: address, address: reversa, abi: reversaAbi, functionName: "refund", args: [key, amount, e.reason], chainId });
      toast.update(t, { kind: "pending", title: "Waiting for your wallet", body: "Confirm the refund in your wallet." });
      const hash = await writeContract(config, request);
      toast.update(t, { kind: "pending", title: "Refund sent", body: "Waiting for it to confirm on Aevum.", href: net.hasExplorer ? txUrl(hash) : undefined });
      const receipt = await waitForTransactionReceipt(config, { hash, chainId });
      if (receipt.status !== "success") throw new Error("The refund did not go through on the network.");
      // Record it in the decision log (the server re-checks the transaction on chain first).
      const res = await fetch("/api/agent/review", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "approve", orderKey: key, hash }) });
      if (!res.ok) toast.show({ kind: "warning", title: "Refund sent, but not logged", body: "The refund is on chain. The decision log could not be updated." });
      toast.update(t, { kind: "success", title: "Refund approved and sent", body: `${m(amount)} ${token.symbol} returned to the customer.`, href: net.hasExplorer ? txUrl(hash) : undefined });
      await load(true);
      void queryClient.invalidateQueries({ queryKey: ["ledger"] });
    } catch (err) {
      const message = explain(err);
      setRowError((r) => ({ ...r, [key]: message }));
      toast.update(t, { kind: "error", title: "Could not send the refund", body: message });
    } finally {
      setWorking(null);
    }
  }

  async function decline(e: AuditEntry) {
    if (!address) return;
    setWorking(e.orderKey);
    setRowError((r) => ({ ...r, [e.orderKey]: "" }));
    try {
      const ts = Math.floor(Date.now() / 1000);
      const signature = await signMessage(config, { account: address, message: reviewMessage({ orderKey: e.orderKey, action: "decline", ts }) });
      const res = await fetch("/api/agent/review", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "decline", orderKey: e.orderKey, ts, signature }) });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(data.error ?? "Could not record the decision.");
      toast.show({ kind: "success", title: "Request declined", body: "Recorded in the decision log. The customer will see it on their receipt." });
      await load(true);
    } catch (err) {
      const message = explain(err);
      setRowError((r) => ({ ...r, [e.orderKey]: message }));
      toast.show({ kind: "error", title: "Could not decline", body: message });
    } finally {
      setWorking(null);
    }
  }

  return (
    <>
      <section className="card stack" aria-label="Review queue">
        <div className="row-between">
          <h2>
            Review queue{queue.length > 0 && <span className="status-pill warn" style={{ marginLeft: 8 }}>{queue.length} waiting</span>}
          </h2>
          {!entries && (
            <button type="button" className="btn secondary small" onClick={() => void load()} disabled={busy} aria-busy={busy}>
              {busy && <span className="spinner" aria-hidden="true" />}
              Load review queue
            </button>
          )}
        </div>
        <p className="fine">Refunds the assistant was not allowed to send on its own (above its limits). You decide. Approving sends the refund from your own wallet, and it can only go back to the customer who paid.</p>
        {error && (
          <div className="notice bad" role="alert">
            <strong>Could not load</strong>
            <span>{error}</span>
          </div>
        )}
        {unavailable && (
          <div className="notice warn" role="status">
            <strong>The decision log is temporarily unavailable</strong>
            <span>The shared storage did not answer, so nothing can be shown right now. Refunds already sent are safe on chain. Try Refresh in a minute.</span>
          </div>
        )}
        {entries && !unavailable && queue.length === 0 && (
          <div className="empty">
            <h2>Nothing to review</h2>
            <p>When a refund request is above what the assistant may send, it appears here.</p>
          </div>
        )}
        {queue.map((e) => {
          const amount = e.amount ? BigInt(e.amount) : null;
          const wrongChain = walletChain !== chainId;
          return (
            <article key={e.orderKey} className="notice warn" aria-label={`Escalated request for order ${e.orderKey.slice(2, 6)}`}>
              <div className="row-between">
                <strong>
                  <Link href={`/receipt/${e.orderKey}`}>
                    <ReceiptId orderKey={e.orderKey} />
                  </Link>{" "}
                  · {amount !== null ? `${m(amount)} ${token.symbol}` : "amount unknown"} · {reasonLabel(e.reason)}
                </strong>
                <span className="fine">{new Date(e.at * 1000).toLocaleString()}</span>
              </div>
              <span>{e.message}</span>
              <span>
                <strong>Customer note:</strong> {e.note || "none"}
              </span>
              {rowError[e.orderKey] && (
                <span role="alert" style={{ color: "var(--bad)" }}>
                  <strong>Could not approve:</strong> {rowError[e.orderKey]}
                </span>
              )}
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 4 }}>
                <button type="button" className="btn small" onClick={() => void approve(e)} disabled={working !== null || amount === null || wrongChain} aria-busy={working === e.orderKey}>
                  {working === e.orderKey && <span className="spinner" aria-hidden="true" />}
                  Approve refund
                </button>
                <button type="button" className="btn ghost small" onClick={() => void decline(e)} disabled={working !== null}>
                  Decline
                </button>
              </div>
              {wrongChain && <span className="fine">Switch your wallet to {net.chain.name} to approve.</span>}
            </article>
          );
        })}
      </section>

      <section className="card stack" aria-label="Refund decisions">
        <div className="row-between">
          <h2>Refund decisions</h2>
          <button type="button" className="btn secondary small" onClick={() => void load()} disabled={busy} aria-busy={busy}>
            {busy && <span className="spinner" aria-hidden="true" />}
            {entries ? "Refresh" : "Load decision log"}
          </button>
        </div>
        <p className="fine">Every request the refund assistant handled, with who decided and why. Customer notes are shown as plain text. This log is kept in the server&apos;s memory only; the refunds themselves are permanent on chain.</p>
        {entries && !unavailable && entries.length === 0 && (
          <div className="empty">
            <h2>No decisions yet</h2>
            <p>When a customer requests a refund, the decision appears here.</p>
          </div>
        )}
        {entries && entries.length > 0 && (
          <div className="table-wrap">
            <table className="data">
              <thead>
                <tr>
                  <th scope="col">When</th>
                  <th scope="col">Receipt</th>
                  <th scope="col">Reason</th>
                  <th scope="col">Decision</th>
                  <th scope="col">Decided by</th>
                  <th scope="col" className="right">Amount</th>
                  <th scope="col">Explanation</th>
                  <th scope="col">Customer note</th>
                </tr>
              </thead>
              <tbody>
                {entries.map((e, i) => {
                  const v = logView(e, entries.slice(0, i));
                  return (
                    <tr key={e.id}>
                      <td>{new Date(e.at * 1000).toLocaleString()}</td>
                      <td>
                        <Link href={`/receipt/${e.orderKey}`}>
                          <ReceiptId orderKey={e.orderKey} />
                        </Link>
                      </td>
                      <td>{e.reason ? reasonLabel(e.reason) : "–"}</td>
                      <td>
                        <span className={`status-pill ${v.tone}`}>{v.label}</span>
                        {v.sub && <div className="fine">{v.sub}</div>}
                      </td>
                      <td>{ENGINE[e.engine]}</td>
                      <td className="right num">{e.amount ? money(BigInt(e.amount), token.decimals) : "–"}</td>
                      <td className="wrap">
                        {e.message}
                        {e.detail && <div className="fine">{e.detail}</div>}
                        {e.hash && net.hasExplorer && (
                          <div>
                            <a href={txUrl(e.hash)} target="_blank" rel="noreferrer">
                              Refund transaction<span className="sr-only"> (opens in a new tab)</span>
                            </a>
                          </div>
                        )}
                      </td>
                      <td className="wrap">{e.note || "–"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}
