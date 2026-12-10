"use client";

import { txUrl } from "@aevum-kit/aevum";
import Link from "next/link";
import { useState } from "react";
import type { Hex } from "viem";
import { useAccount, useReadContract } from "wagmi";
import { useToast } from "@/components/Toast";
import { useToken } from "@/components/useToken";
import { ReceiptId } from "@/components/ReceiptId";
import { money, short } from "@/lib/format";
import { isMatured, isOwnerWallet, toCsv, type Kpis, type LedgerOrder } from "@/lib/ledger";
import { useNetwork } from "@/lib/network";
import { reversaAbi, type OrderStatus } from "@/lib/reversa-abi";
import { AgentPanel } from "./AgentPanel";
import { AuditPanel } from "./AuditPanel";
import { useLedger } from "./useLedger";

const TONE: Record<OrderStatus, "good" | "warn" | "info" | "neutral"> = { None: "neutral", Held: "good", PartiallyRefunded: "info", Refunded: "info", Settled: "neutral" };
const LABEL: Record<OrderStatus, string> = { None: "Unknown", Held: "Held", PartiallyRefunded: "Partly refunded", Refunded: "Refunded", Settled: "Settled" };

export function MerchantClient() {
  const { net } = useNetwork();
  const toast = useToast();
  const token = useToken();
  const { address, isConnected } = useAccount();
  const owner = useReadContract({ address: net.reversa, abi: reversaAbi, functionName: "owner", chainId: net.chain.id, query: { enabled: Boolean(net.reversa) } });
  const isOwner = isOwnerWallet(address, owner.data);
  const ledger = useLedger();
  const [releasing, setReleasing] = useState(false);
  const data = ledger.data;
  const m = (v: bigint) => money(v, token.decimals);

  const chainNow = data ? data.chainTime + Math.max(0, Math.floor((Date.now() - data.fetchedAt) / 1000)) : 0;
  const matured = data ? data.orders.filter((o) => isMatured(o, data.releaseAt.get(o.orderKey), chainNow)) : [];

  function exportCsv() {
    if (!data) return;
    const blob = new Blob([toCsv(data.orders, data.blockTimes, token.decimals)], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `reversa-orders-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    toast.show({ kind: "success", title: "CSV downloaded", body: `${data.orders.length} orders, built from on-chain events.` });
  }

  async function releaseMatured() {
    if (matured.length === 0) return;
    setReleasing(true);
    let sent = 0;
    let failed = 0;
    try {
      for (let i = 0; i < matured.length; i += 10) {
        const keys: Hex[] = matured.slice(i, i + 10).map((o) => o.orderKey);
        const res = await fetch("/api/settle", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ orderKeys: keys }) });
        const body = (await res.json().catch(() => ({}))) as { error?: string; results?: { ok: boolean }[] };
        if (!res.ok || !body.results) {
          toast.show({ kind: "error", title: "Could not release funds", body: body.error ?? "Please try again in a moment." });
          failed += keys.length;
          break;
        }
        for (const r of body.results) r.ok ? sent++ : failed++;
      }
      toast.show({ kind: failed ? "error" : "success", title: `Release sent for ${sent} order${sent === 1 ? "" : "s"}`, body: failed ? `${failed} could not be released. Try again in a minute.` : "The shop is being paid. The table updates by itself." });
      void ledger.refetch();
    } catch {
      toast.show({ kind: "error", title: "Could not reach the server", body: "Check your connection and try again." });
    } finally {
      setReleasing(false);
    }
  }

  if (!net.reversa) {
    return (
      <main className="shell" id="main">
        <div className="card empty" role="alert">
          <h2>The dashboard is not available</h2>
          <p>The store has not been connected to its payment contract yet.</p>
        </div>
      </main>
    );
  }

  return (
    <main className="shell wide" id="main">
      <div className="page-head">
        <div>
          <p className="eyebrow">Merchant</p>
          <h1>Dashboard</h1>
          <p className="lede">Every number here is rebuilt from the contract&apos;s on-chain events.</p>
        </div>
        <div className="role-banner" aria-live="polite">
          {isOwner ? (
            <span className="status-pill good">
              <span className="dot" aria-hidden="true" /> Owner wallet connected
            </span>
          ) : (
            <span className="status-pill neutral">Read-only view</span>
          )}
        </div>
      </div>

      {!isOwner && (
        <div className="notice info" role="status">
          <strong>{isConnected ? "This wallet is not the shop owner" : "Connect the owner wallet for controls"}</strong>
          <span>
            Anyone can look at the numbers below. Only the owner wallet{owner.data ? ` (${short(owner.data, 6, 4)})` : ""} gets controls to release funds, revoke the refund assistant and read the decision log.
          </span>
        </div>
      )}

      <section aria-label="Key numbers">{!data ? <KpiSkeleton /> : <KpiGrid k={data.kpis} m={m} symbol={token.symbol} />}</section>

      <AgentPanel isOwner={isOwner} />

      {isOwner && <AuditPanel />}

      <section className="card stack" aria-label="Orders">
        <div className="row-between">
          <h2>Orders</h2>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button type="button" className="btn secondary small" onClick={exportCsv} disabled={!data || data.orders.length === 0}>
              Export CSV
            </button>
            {isOwner && (
              <button type="button" className="btn small" onClick={releaseMatured} disabled={releasing || matured.length === 0} aria-busy={releasing}>
                {releasing && <span className="spinner" aria-hidden="true" />}
                Release matured{matured.length ? ` (${matured.length})` : ""}
              </button>
            )}
          </div>
        </div>

        {ledger.isError && !data ? (
          <div className="empty" role="alert">
            <h2>We could not read the orders</h2>
            <p>The network did not answer. Nothing is lost.</p>
            <button type="button" className="btn" onClick={() => void ledger.refetch()}>
              Try again
            </button>
          </div>
        ) : !data ? (
          <div className="stack-sm" aria-busy="true" aria-label="Loading orders">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="skeleton" style={{ height: 44 }} />
            ))}
          </div>
        ) : data.orders.length === 0 ? (
          <div className="empty">
            <h2>No orders yet</h2>
            <p>When a customer pays, the order appears here within seconds.</p>
            <Link className="btn secondary" href="/">
              Open the shop
            </Link>
          </div>
        ) : (
          <div className="table-wrap">
            <table className="data">
              <thead>
                <tr>
                  <th scope="col">Order</th>
                  <th scope="col">Paid</th>
                  <th scope="col">Customer</th>
                  <th scope="col" className="right">Amount</th>
                  <th scope="col" className="right">Refunded</th>
                  <th scope="col">Status</th>
                  <th scope="col">Transactions</th>
                </tr>
              </thead>
              <tbody>
                {data.orders.map((o) => (
                  <OrderRow key={o.orderKey} o={o} when={data.blockTimes.get(o.paidBlock)} ready={isMatured(o, data.releaseAt.get(o.orderKey), chainNow)} m={m} explorer={net.hasExplorer} />
                ))}
              </tbody>
            </table>
          </div>
        )}
        {data && (
          <p className="fine">
            Read up to block {data.scannedTo.toLocaleString("en-US")}. Updates every 10 seconds.
          </p>
        )}
      </section>
    </main>
  );
}

function OrderRow({ o, when, ready, m, explorer }: { o: LedgerOrder; when?: number; ready: boolean; m: (v: bigint) => string; explorer: boolean }) {
  const link = (hash: Hex, label: string) =>
    explorer ? (
      <a key={hash} href={txUrl(hash)} target="_blank" rel="noreferrer">
        {label}
        <span className="sr-only"> transaction (opens in a new tab)</span>
      </a>
    ) : (
      <span key={hash} className="mono">{label}</span>
    );
  return (
    <tr>
      <td>
        <Link href={`/receipt/${o.orderKey}?b=${o.paidBlock}`} title={`Receipt ID ${o.orderKey}`}>
          <ReceiptId orderKey={o.orderKey} />
        </Link>
      </td>
      <td>{when !== undefined ? new Date(when * 1000).toLocaleString() : "…"}</td>
      <td className="mono">{short(o.payer, 6, 4)}</td>
      <td className="right num">{m(o.amount)}</td>
      <td className="right num">{m(o.refunded)}</td>
      <td>
        <span className={`status-pill ${ready ? "warn" : TONE[o.status]}`}>{ready ? "Ready to release" : LABEL[o.status]}</span>
      </td>
      <td>
        <span className="tx-links">
          {link(o.paidTx, "Paid")}
          {o.refunds.map((r, i) => link(r.hash, o.refunds.length > 1 ? `Refund ${i + 1}` : "Refund"))}
          {o.settle && link(o.settle.hash, "Settled")}
        </span>
      </td>
    </tr>
  );
}

function KpiGrid({ k, m, symbol }: { k: Kpis; m: (v: bigint) => string; symbol: string }) {
  const items = [
    { label: "Gross paid", value: k.gross, note: `${k.orders} order${k.orders === 1 ? "" : "s"}` },
    { label: "Refunded", value: k.refunded, note: "Returned to customers" },
    { label: "Net pending", value: k.pending, note: "Still held in the contract" },
    { label: "Settled", value: k.settled, note: "Paid to the shop, after fees" },
    { label: "Fees", value: k.fees, note: "Service fees on settled orders" },
  ];
  return (
    <div className="kpis">
      {items.map((i) => (
        <div className="kpi" key={i.label}>
          <span className="kpi-label">{i.label}</span>
          <span className="kpi-value">
            {m(i.value)} <small style={{ fontSize: "var(--fs-sm)", color: "var(--text-muted)" }}>{symbol}</small>
          </span>
          <span className="kpi-note">{i.note}</span>
        </div>
      ))}
    </div>
  );
}

function KpiSkeleton() {
  return (
    <div className="kpis" aria-busy="true" aria-label="Loading key numbers">
      {[0, 1, 2, 3, 4].map((i) => (
        <div className="kpi" key={i}>
          <span className="skeleton sk-line" style={{ width: 80 }}>.</span>
          <span className="skeleton sk-title" style={{ width: 110 }}>.</span>
          <span className="skeleton sk-line" style={{ width: 130 }}>.</span>
        </div>
      ))}
    </div>
  );
}
