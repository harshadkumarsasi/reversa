"use client";

import { addressUrl, getLogsChunked, txUrl } from "@aevum-kit/aevum";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import type { Address, Hex, PublicClient } from "viem";
import { usePublicClient } from "wagmi";
import { CheckIcon } from "@/components/Icons";
import { useToast } from "@/components/Toast";
import { useToken } from "@/components/useToken";
import { ReceiptId } from "@/components/ReceiptId";
import { clock, money, short } from "@/lib/format";
import { useNetwork } from "@/lib/network";
import { deriveReceipt, type PaidEvent, type ReceiptOrder, type RefundEvent, type SettledEvent } from "@/lib/receipt";
import { RefundRequestForm } from "./RefundRequestForm";
import { paidEvent, refundedEvent, reversaAbi, settledEvent, statusName, type OrderStatus } from "@/lib/reversa-abi";

const POLL_MS = 3000;
const ZERO = "0x0000000000000000000000000000000000000000";

interface Snapshot {
  order: ReceiptOrder;
  status: OrderStatus;
  chainTime: number;
  fetchedAt: number;
  owner?: Address;
  orderId?: Hex;
  paid?: PaidEvent;
  refunds: RefundEvent[];
  settled?: SettledEvent;
}

/** What we have already learned about this order, so each poll only asks the network what changed. */
interface Cache {
  owner?: Address;
  orderId?: Hex;
  paid?: PaidEvent;
  refunds: RefundEvent[];
  settled?: SettledEvent;
  /** The `refunded` amount and `settled` flag the logs were last read for. */
  seenRefunded?: bigint;
  seenSettled?: boolean;
  blockTimes: Map<bigint, number>;
}

/**
 * Reads one order from the chain. Every 3 seconds it reads the order and the latest block (HTTPS only, the
 * network has no WebSocket). Event logs are only fetched when the order's numbers change, using getLogsChunked
 * because Aevum allows at most 1,000 blocks per eth_getLogs call.
 */
function useOrder(orderKey: Hex, hintBlock: bigint | undefined) {
  const { net } = useNetwork();
  const client = usePublicClient({ chainId: net.chain.id }) as PublicClient | undefined;
  const cache = useRef<Cache>({ refunds: [], blockTimes: new Map() });
  const reversa = net.reversa;

  return useQuery({
    queryKey: ["receipt", net.chain.id, reversa, orderKey],
    enabled: Boolean(client && reversa),
    refetchInterval: (q) => (q.state.data?.status === "Settled" || q.state.data?.status === "Refunded" ? false : POLL_MS),
    refetchIntervalInBackground: false,
    retry: 2,
    queryFn: async (): Promise<Snapshot> => {
      if (!client || !reversa) throw new Error("not ready");
      const c = cache.current;
      const [order, statusCode, block] = await Promise.all([
        client.readContract({ address: reversa, abi: reversaAbi, functionName: "orderOf", args: [orderKey] }),
        client.readContract({ address: reversa, abi: reversaAbi, functionName: "statusOf", args: [orderKey] }),
        client.getBlock(),
      ]);
      const fetchedAt = Date.now();
      const chainTime = Number(block.timestamp);
      if (order.payer === ZERO) return { order, status: "None", chainTime, fetchedAt, refunds: [] };

      if (!c.owner) c.owner = await client.readContract({ address: reversa, abi: reversaAbi, functionName: "owner" });
      const latest = block.number;
      const floor = net.deployBlock ?? (latest > 5000n ? latest - 5000n : 0n);

      const timeOf = async (n: bigint) => {
        const known = c.blockTimes.get(n);
        if (known !== undefined) return known;
        const t = Number((await client.getBlock({ blockNumber: n })).timestamp);
        c.blockTimes.set(n, t);
        return t;
      };

      // Paid event: read once. The URL may carry the block it was paid in (?b=), which saves scanning from the deploy block.
      if (!c.paid) {
        const find = (from: bigint) => getLogsChunked(client, { address: reversa, event: paidEvent, args: { orderKey }, fromBlock: from, toBlock: latest });
        let logs = await find(hintBlock !== undefined && hintBlock >= floor ? hintBlock : floor);
        if (logs.length === 0 && hintBlock !== undefined && hintBlock > floor) logs = await find(floor);
        const log = logs[0];
        if (log) {
          c.paid = { hash: log.transactionHash, block: log.blockNumber };
          c.orderId = log.args.orderId;
        }
      }

      // Refunded / Settled events: only when the order's numbers say something new happened.
      const from = c.paid?.block ?? floor;
      if (c.seenRefunded !== order.refunded) {
        const logs = await getLogsChunked(client, { address: reversa, event: refundedEvent, args: { orderKey }, fromBlock: from, toBlock: latest });
        c.refunds = await Promise.all(
          logs.map(async (l) => ({ hash: l.transactionHash, block: l.blockNumber, amount: l.args.amount!, reason: Number(l.args.reason), by: l.args.by!, at: await timeOf(l.blockNumber) })),
        );
        c.seenRefunded = order.refunded;
      }
      if (c.seenSettled !== order.settled) {
        if (order.settled) {
          const [l] = await getLogsChunked(client, { address: reversa, event: settledEvent, args: { orderKey }, fromBlock: from, toBlock: latest });
          if (l) c.settled = { hash: l.transactionHash, block: l.blockNumber, toMerchant: l.args.toMerchant!, fee: l.args.fee!, at: await timeOf(l.blockNumber) };
        }
        c.seenSettled = order.settled;
      }

      return { order, status: statusName(statusCode), chainTime, fetchedAt, owner: c.owner, orderId: c.orderId, paid: c.paid, refunds: c.refunds, settled: c.settled };
    },
  });
}

/** A clock that ticks once a second, for the countdown. */
function useTick() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  return now;
}

export function ReceiptClient({ orderKey }: { orderKey: Hex }) {
  const { net } = useNetwork();
  const toast = useToast();
  const token = useToken();
  const hintRaw = useSearchParams().get("b") ?? "";
  const hint = /^\d{1,12}$/.test(hintRaw) ? BigInt(hintRaw) : undefined;

  const q = useOrder(orderKey, hint);
  const tick = useTick();
  const snap = q.data;

  const [releasing, setReleasing] = useState(false);
  /** Asks the relayer to send Reversa.settle. Anyone may do this once the hold window is over. */
  async function releaseFunds() {
    setReleasing(true);
    try {
      const res = await fetch("/api/settle", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ orderKey }) });
      const data = (await res.json().catch(() => ({}))) as { error?: string; results?: { ok: boolean; error?: string; hash?: Hex; status?: string }[] };
      const r = data.results?.[0];
      if (!res.ok || !r || !r.ok) {
        toast.show({ kind: "error", title: "Could not release the funds", body: r?.error ?? data.error ?? "Please try again in a moment." });
      } else {
        toast.show({ kind: "success", title: r.status === "settled" ? "Already released" : "Release sent", body: "The shop is being paid. This page updates by itself.", href: r.hash && net.hasExplorer ? txUrl(r.hash) : undefined });
        void q.refetch();
      }
    } catch {
      toast.show({ kind: "error", title: "Could not reach the server", body: "Check your connection and try again." });
    } finally {
      setReleasing(false);
    }
  }

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(window.location.href);
      toast.show({ kind: "success", title: "Link copied", body: "Anyone with this link can see this receipt." });
    } catch {
      toast.show({ kind: "error", title: "Could not copy", body: "Copy the address from your browser's address bar instead." });
    }
  }

  if (!net.reversa) {
    return (
      <Shell>
        <div className="card empty" role="alert">
          <h2>Receipts are not available</h2>
          <p>The store has not been connected to its payment contract yet.</p>
        </div>
      </Shell>
    );
  }

  if (q.isLoading) return <Shell><ReceiptSkeleton /></Shell>;

  if (q.isError && !snap) {
    return (
      <Shell>
        <div className="card empty" role="alert">
          <h2>We could not reach the network</h2>
          <p>Your payment is safe. This page could not read it right now.</p>
          <button type="button" className="btn" onClick={() => void q.refetch()}>
            Try again
          </button>
        </div>
      </Shell>
    );
  }

  if (!snap || snap.status === "None") {
    return (
      <Shell>
        <div className="card empty" role="status">
          <h2>We can&apos;t find this order yet</h2>
          <p>If you just paid, it can take a few seconds to appear. This page keeps checking. Otherwise, the link may be incomplete.</p>
          <span className="pill">
            <span className="dot" aria-hidden="true" /> Checking every {POLL_MS / 1000} seconds
          </span>
          <Link className="btn secondary" href="/">
            Back to the shop
          </Link>
        </div>
      </Shell>
    );
  }

  // Chain time now ≈ the latest block's time plus the seconds that have passed since we read it.
  const now = snap.chainTime + Math.max(0, Math.floor((tick - snap.fetchedAt) / 1000));
  const view = deriveReceipt({ order: snap.order, status: snap.status, now, owner: snap.owner, symbol: token.symbol, decimals: token.decimals, paid: snap.paid, refunds: snap.refunds, settled: snap.settled });
  const m = (v: bigint) => money(v, token.decimals);
  const stillHeld = snap.order.amount - snap.order.refunded;
  const live = !view.terminal;
  const canRelease = (snap.status === "Held" || snap.status === "PartiallyRefunded") && view.remaining === 0;

  return (
    <Shell>
      <section className="card stack" aria-label="Receipt summary">
        <div className="receipt-head">
          <div className="row-between">
            <span className={`status-pill ${view.tone}`}>
              <span className={`dot ${live ? "live" : ""}`} aria-hidden="true" /> {view.label}
            </span>
            <ReceiptId orderKey={orderKey} className="fine" />
          </div>
          <div className="receipt-amount num">
            {m(snap.order.amount)} <small>{token.symbol}</small>
          </div>
          <p aria-live="polite">{view.explanation}</p>
          {snap.status === "Held" || snap.status === "PartiallyRefunded" ? (
            view.remaining > 0 ? (
              <p className="fine" aria-live="off">
                Hold window ends in <span className="countdown">{clock(view.remaining)}</span>
              </p>
            ) : null
          ) : null}
        </div>
        {canRelease && (
          <div className="notice info">
            <strong>The hold window is over</strong>
            <span>Anyone can release the payment to the shop now. It costs you nothing.</span>
            <button type="button" className="btn small" style={{ alignSelf: "flex-start", marginTop: 8 }} onClick={releaseFunds} disabled={releasing} aria-busy={releasing}>
              {releasing && <span className="spinner" aria-hidden="true" />}
              {releasing ? "Releasing…" : "Release funds"}
            </button>
          </div>
        )}
        <dl className="amounts">
          <div className="amount-box">
            <dt>Paid</dt>
            <dd className="num">{m(snap.order.amount)}</dd>
          </div>
          <div className="amount-box">
            <dt>Refunded</dt>
            <dd className="num">{m(snap.order.refunded)}</dd>
          </div>
          <div className="amount-box">
            <dt>{snap.status === "Settled" ? "Paid to shop" : snap.status === "Refunded" ? "Shop receives" : "Still held"}</dt>
            <dd className="num">{snap.status === "Settled" && snap.settled ? m(snap.settled.toMerchant) : snap.status === "Refunded" ? "0.00" : m(stillHeld)}</dd>
          </div>
        </dl>
      </section>

      {(snap.status === "Held" || snap.status === "PartiallyRefunded") && (
        <RefundRequestForm orderKey={orderKey} payer={snap.order.payer} windowOpen={view.remaining > 0} onDecided={() => void q.refetch()} />
      )}

      <section className="card stack" aria-label="Timeline">
        <div className="row-between">
          <h2>What happened</h2>
          <span className="pill" aria-live="polite">
            <span className="dot" aria-hidden="true" />
            {live ? `Live, updating every ${POLL_MS / 1000}s` : "Final"}
          </span>
        </div>
        <ol className="timeline">
          {view.items.map((it, idx) => (
            <li key={it.id} className={`tl-item ${it.state === "done" ? "done" : it.state === "active" ? "active" : "pending"} ${it.tone ?? ""}`}>
              <span className="tl-dot" aria-hidden="true">
                {it.state === "done" ? <CheckIcon /> : idx + 1}
              </span>
              <div>
                <div className="tl-title">
                  {it.title} <span className="sr-only">{it.state === "done" ? "(done)" : it.state === "active" ? "(in progress)" : "(waiting)"}</span>
                </div>
                <p className="tl-detail">{it.detail}</p>
                {it.hash && (
                  <div className="tl-links">
                    <span className="mono">{short(it.hash, 8, 6)}</span>
                    {net.hasExplorer && (
                      <a href={txUrl(it.hash)} target="_blank" rel="noreferrer">
                        View on explorer<span className="sr-only"> (opens in a new tab)</span>
                      </a>
                    )}
                  </div>
                )}
              </div>
            </li>
          ))}
        </ol>
        {q.isError && (
          <div className="notice warn" role="status">
            <strong>Having trouble reaching the network</strong>
            <span>Showing the last information we read. We will keep trying.</span>
          </div>
        )}
      </section>

      <section className="card stack-sm" aria-label="Details">
        <h2>Details</h2>
        <dl className="kv">
          <dt>Paid by</dt>
          <dd className="mono">{net.hasExplorer ? <a href={addressUrl(snap.order.payer)} target="_blank" rel="noreferrer">{short(snap.order.payer, 8, 6)}</a> : short(snap.order.payer, 8, 6)}</dd>
          <dt>Receipt ID</dt>
          <dd className="mono">{short(orderKey, 10, 8)}</dd>
          <dt>Contract</dt>
          <dd className="mono">{net.hasExplorer ? <a href={addressUrl(net.reversa)} target="_blank" rel="noreferrer">{short(net.reversa, 8, 6)}</a> : short(net.reversa, 8, 6)}</dd>
          <dt>Network</dt>
          <dd>{net.chain.name}</dd>
        </dl>
        <div className="row-between" style={{ marginTop: 8 }}>
          <button type="button" className="btn secondary small" onClick={copyLink}>
            Copy receipt link
          </button>
          <Link className="btn ghost small" href="/">
            Back to the shop
          </Link>
        </div>
      </section>
    </Shell>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <main className="shell narrow" id="main">
      <div className="page-head">
        <div>
          <p className="eyebrow">Receipt</p>
          <h1>Your payment</h1>
        </div>
      </div>
      {children}
    </main>
  );
}

function ReceiptSkeleton() {
  return (
    <div className="stack" aria-busy="true" aria-label="Loading your receipt">
      <div className="card stack">
        <div className="skeleton sk-line" style={{ width: 120 }}>.</div>
        <div className="skeleton sk-title">.</div>
        <div className="skeleton sk-line" style={{ width: "80%" }}>.</div>
        <div className="skeleton sk-block" />
      </div>
      <div className="card stack">
        <div className="skeleton sk-line" style={{ width: 160 }}>.</div>
        <div className="skeleton sk-block" />
      </div>
    </div>
  );
}
