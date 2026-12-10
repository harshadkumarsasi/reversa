"use client";

import { txUrl } from "@aevum-kit/aevum";
import Link from "next/link";
import { useRef, useState } from "react";
import type { Hex } from "viem";
import { useAccount, useConfig } from "wagmi";
import { signMessage } from "wagmi/actions";
import { useToast } from "@/components/Toast";
import { useToken } from "@/components/useToken";
import type { AuditEntry } from "@/lib/audit";
import { explain } from "@/lib/errors";
import { money, orderLabel } from "@/lib/format";
import { useNetwork } from "@/lib/network";
import { auditReadMessage, REQUEST_MAX_AGE_SECONDS, REQUEST_REASONS } from "@/lib/refund-request";

const TONE = { approved: "good", denied: "neutral", blocked: "warn" } as const;
const ENGINE = { rules: "Policy rules", claude: "Claude", contract: "Contract check" } as const;

/** The refund assistant's decision log. Owner only: the log holds customers' notes. */
export function AuditPanel() {
  const { net } = useNetwork();
  const config = useConfig();
  const toast = useToast();
  const token = useToken();
  const { address } = useAccount();
  const [entries, setEntries] = useState<AuditEntry[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const proof = useRef<{ ts: number; signature: Hex } | null>(null);

  async function load() {
    if (!address) return;
    setBusy(true);
    setError(null);
    try {
      const now = Math.floor(Date.now() / 1000);
      // One signature is reused for a few minutes, so Refresh does not ask the wallet every time.
      if (!proof.current || now - proof.current.ts > REQUEST_MAX_AGE_SECONDS - 30) {
        const ts = now;
        proof.current = { ts, signature: await signMessage(config, { account: address, message: auditReadMessage(ts) }) };
      }
      const res = await fetch("/api/agent/audit", { headers: { "x-audit-ts": String(proof.current.ts), "x-audit-signature": proof.current.signature } });
      const data = (await res.json().catch(() => ({}))) as { entries?: AuditEntry[]; error?: string };
      if (!res.ok || !data.entries) {
        proof.current = null;
        throw new Error(data.error ?? "Could not read the decision log.");
      }
      setEntries(data.entries);
    } catch (e) {
      const message = explain(e);
      setError(message);
      toast.show({ kind: "error", title: "Could not load the decision log", body: message });
    } finally {
      setBusy(false);
    }
  }

  const reasonLabel = (c: number) => REQUEST_REASONS.find((r) => r.code === c)?.label ?? "Other";

  return (
    <section className="card stack" aria-label="Refund decisions">
      <div className="row-between">
        <h2>Refund decisions</h2>
        <button type="button" className="btn secondary small" onClick={load} disabled={busy} aria-busy={busy}>
          {busy && <span className="spinner" aria-hidden="true" />}
          {entries ? "Refresh" : "Load decision log"}
        </button>
      </div>
      <p className="fine">Every request the refund assistant handled, with who decided and why. Customer notes are shown as plain text. This log is kept in the server&apos;s memory only; the refunds themselves are permanent on chain.</p>
      {error && (
        <div className="notice bad" role="alert">
          <strong>Could not load</strong>
          <span>{error}</span>
        </div>
      )}
      {entries && entries.length === 0 && (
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
                <th scope="col">Order</th>
                <th scope="col">Reason</th>
                <th scope="col">Decision</th>
                <th scope="col">Decided by</th>
                <th scope="col" className="right">Amount</th>
                <th scope="col">Explanation</th>
                <th scope="col">Customer note</th>
              </tr>
            </thead>
            <tbody>
              {entries.map((e) => (
                <tr key={e.id}>
                  <td>{new Date(e.at * 1000).toLocaleString()}</td>
                  <td>
                    <Link className="mono" href={`/receipt/${e.orderKey}`}>
                      {orderLabel(e.orderKey)}
                    </Link>
                  </td>
                  <td>{reasonLabel(e.reason)}</td>
                  <td>
                    <span className={`status-pill ${TONE[e.decision]}`}>{e.decision === "approved" ? "Approved" : e.decision === "denied" ? "Denied" : "Blocked"}</span>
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
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
