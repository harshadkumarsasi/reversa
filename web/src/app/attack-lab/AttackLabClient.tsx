"use client";

import { addressUrl, txUrl } from "@aevum-kit/aevum";
import { erc20Abi } from "@aevum-kit/aevum";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useMemo } from "react";
import { parseEventLogs, type Address, type Hex, type PublicClient } from "viem";
import { useAccount, usePublicClient, useReadContract, useReadContracts } from "wagmi";
import { Hash } from "@/components/Hash";
import { ReceiptId } from "@/components/ReceiptId";
import { useToken } from "@/components/useToken";
import { describeAgent, gaugeShares, type AgentRaw } from "@/lib/agent";
import { ATTACKS, buildScenarios, hasFunds, hasRecipient, judge, PIN_PRICE_UNITS, signatureOf, type EvidenceRow } from "@/lib/attacks";
import { describeRefundCode } from "@/lib/errors";
import { erc20Abi as tokenAbi } from "@aevum-kit/aevum";
import { money, short } from "@/lib/format";
import { useNetwork } from "@/lib/network";
import { refundedEvent, reversaAbi } from "@/lib/reversa-abi";
import { useLedger } from "../merchant/useLedger";

/** The refund transaction from the first real order (docs/DEPLOYMENTS.md, "Evidence: first order lifecycle"). */
const REAL_REFUND_TX: Hex = "0x16faa328bac3ff2224b2ba8780feaa5108eb3024e8d426640f6849b7d40149be";
/** Nobody in particular. Not the owner, not the agent. */
const STRANGER: Address = "0x000000000000000000000000000000000000dEaD";

const FIELDS = ["agent", "agentActive", "agentExpiry", "perRefundMax", "dailyBudget", "totalBudget", "totalSpent", "windowStart", "windowSpent", "agentBudgetRemaining"] as const;
const refundItem = reversaAbi.find((x) => x.type === "function" && x.name === "refund")!;

export function AttackLabClient({ evidence }: { evidence: EvidenceRow[] }) {
  const { net } = useNetwork();
  return (
    <main className="shell wide" id="main">
      <div className="page-head">
        <div>
          <p className="eyebrow">Attack Lab</p>
          <h1>Try to break it.</h1>
          <p className="lede">
            Reversa&apos;s central claim: a hijacked refund agent cannot send money anywhere except back to the person who paid, cannot return more than they paid, and cannot go
            beyond its budget. Everything below is live or recorded on Aevum testnet. No wallet, no funds.
          </p>
        </div>
      </div>
      {!net.reversa ? (
        <div className="card empty" role="alert">
          <h2>The Attack Lab is not available</h2>
          <p>The site has not been connected to its contract yet.</p>
        </div>
      ) : (
        <>
          <Containment />
          <Recorded evidence={evidence} />
          <LiveChecks />
          <WhereRefundsGo />
        </>
      )}
    </main>
  );
}

// ---------------------------------------------------------------------------
// a. Why a stolen agent key is contained
// ---------------------------------------------------------------------------
function Containment() {
  const { net } = useNetwork();
  const token = useToken();
  const read = useReadContracts({
    contracts: net.reversa ? FIELDS.map((functionName) => ({ address: net.reversa!, abi: reversaAbi, functionName, chainId: net.chain.id })) : [],
    query: { enabled: Boolean(net.reversa), refetchInterval: 15_000 },
  });
  const r = read.data?.map((x) => x.result);
  const m = (v: bigint) => `${money(v, token.decimals)} ${token.symbol}`;
  const noRecipient = !hasRecipient(refundItem);

  let limits: React.ReactNode;
  if (read.isError || read.data?.some((x) => x.status === "failure")) {
    limits = (
      <div className="notice warn" role="alert">
        <strong>Could not read the live limits</strong>
        <span>The network did not answer. Reload to try again.</span>
      </div>
    );
  } else if (!r) {
    limits = <div className="skeleton sk-block" aria-busy="true" aria-label="Loading live limits" />;
  } else {
    const raw: AgentRaw = {
      agent: r[0] as Address,
      active: r[1] as boolean,
      expiry: r[2] as bigint,
      perRefundMax: r[3] as bigint,
      dailyBudget: r[4] as bigint,
      totalBudget: r[5] as bigint,
      totalSpent: r[6] as bigint,
      windowStart: r[7] as bigint,
      windowSpent: r[8] as bigint,
    };
    const v = describeAgent(raw, Math.floor(Date.now() / 1000));
    const g = gaugeShares(v);
    limits = (
      <>
        <dl className="kv">
          <dt>Agent</dt>
          <dd>
            <Hash value={raw.agent} label="agent address" head={10} tail={8} />{" "}
            <span className={`status-pill ${v.state === "Active" ? "good" : "neutral"}`}>{v.state}</span>
          </dd>
          <dt>Per refund, at most</dt>
          <dd className="num">{m(raw.perRefundMax)}</dd>
          <dt>Daily budget</dt>
          <dd className="num">
            {m(raw.dailyBudget)} <span className="fine">({m(v.dailyRemaining)} left today)</span>
          </dd>
          <dt>Lifetime budget</dt>
          <dd className="num">
            {m(raw.totalBudget)} <span className="fine">({m(v.lifetimeRemaining)} left)</span>
          </dd>
          <dt>Can refund right now</dt>
          <dd className="num">
            <strong>{m(r[9] as bigint)}</strong> <span className="fine">(the contract&apos;s own agentBudgetRemaining)</span>
          </dd>
        </dl>
        <div className="gauge" role="img" aria-label={`Lifetime budget ${g.used.toFixed(0)} percent used`}>
          <span className="used" style={{ width: `${g.used}%` }} />
        </div>
        <div className="notice warn">
          <strong>Worst case if this agent key is stolen</strong>
          <span>
            It can refund at most the lifetime budget ({m(raw.totalBudget)}), and only back to the customers who paid. That is the whole blast radius. Revoking it is one owner transaction.
          </span>
        </div>
      </>
    );
  }

  return (
    <section className="card stack" aria-labelledby="contain-title">
      <h2 id="contain-title">Why a stolen agent key is contained</h2>
      <div className="stack-sm">
        <p>
          <strong>1. The refund function has no recipient.</strong> This is the function the agent calls, taken from the contract&apos;s ABI:
        </p>
        <pre className="code" aria-label="refund function signature" style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
          <code>function {signatureOf(refundItem)} external</code>
        </pre>
        <p className={`status-pill ${noRecipient ? "good" : "bad"}`} style={{ alignSelf: "flex-start" }}>
          {noRecipient ? "✓ No address parameter. The contract pays the order's original payer, whoever sends the transaction." : "✗ This function takes an address"}
        </p>
      </div>
      <div className="stack-sm">
        <p>
          <strong>2. The agent has hard limits that only the owner can change.</strong> Live from the contract:
        </p>
        {limits}
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// b. Live checks
// ---------------------------------------------------------------------------
function LiveChecks() {
  const { net } = useNetwork();
  const token = useToken();
  const client = usePublicClient({ chainId: net.chain.id }) as PublicClient | undefined;
  const ledger = useLedger();
  const meta = useReadContracts({
    contracts: net.reversa
      ? [
          { address: net.reversa, abi: reversaAbi, functionName: "agent", chainId: net.chain.id },
          { address: net.reversa, abi: reversaAbi, functionName: "perRefundMax", chainId: net.chain.id },
        ]
      : [],
    query: { enabled: Boolean(net.reversa) },
  });
  const agent = meta.data?.[0]?.result as Address | undefined;
  const perRefundMax = meta.data?.[1]?.result as bigint | undefined;
  const data = ledger.data;

  const scenarios = useMemo(() => {
    if (!data || !agent || perRefundMax === undefined) return null;
    const chainNow = data.chainTime + Math.max(0, Math.floor((Date.now() - data.fetchedAt) / 1000));
    return buildScenarios({ orders: data.orders.map((order) => ({ order, releaseAt: data.releaseAt.get(order.orderKey) })), chainNow, agent, stranger: STRANGER, perRefundMax });
  }, [data, agent, perRefundMax]);

  // One dry run per scenario against the live contract. previewRefund runs the same checks as refund, in the same order, and changes nothing.
  const codes = useQuery({
    queryKey: ["attack-checks", net.reversa, scenarios?.map((s) => `${s.order?.orderKey}:${s.amount}:${s.caller}`)],
    enabled: Boolean(client && net.reversa && scenarios),
    refetchInterval: 20_000,
    queryFn: async () =>
      Promise.all(
        (scenarios ?? []).map(async (s) =>
          s.order ? Number(await client!.readContract({ address: net.reversa!, abi: reversaAbi, functionName: "previewRefund", args: [s.caller, s.order.orderKey, s.amount] })) : null,
        ),
      ),
  });

  return (
    <section className="stack-sm" aria-labelledby="live-title">
      <div className="row-between">
        <h2 id="live-title">Live checks</h2>
        <span className="pill">
          <span className="dot" aria-hidden="true" /> Asked of the live contract just now
        </span>
      </div>
      <p className="fine">
        Each card asks the real contract (<code>previewRefund</code>, a free dry run of the same checks <code>refund</code> makes, in the same order) whether an attack on a real order would be
        allowed. Nothing is sent. The first three need an order still inside its 5 minute hold window.
      </p>
      <TryItYourself />
      {ledger.isError || codes.isError || meta.isError ? (
        <div className="card empty" role="alert">
          <h2>We could not reach the network</h2>
          <p>The live checks need to read the contract. Try again in a moment.</p>
          <button type="button" className="btn" onClick={() => { void ledger.refetch(); void codes.refetch(); }}>
            Try again
          </button>
        </div>
      ) : !scenarios || !codes.data ? (
        <div className="products" aria-busy="true" aria-label="Running live checks">
          {ATTACKS.map((a) => (
            <div key={a.id} className="card stack-sm">
              <div className="skeleton sk-title">.</div>
              <div className="skeleton sk-block" />
            </div>
          ))}
        </div>
      ) : (
        <div className="products">
          {scenarios.map((s, i) => {
            const code = codes.data?.[i] ?? null;
            const info = code !== null ? describeRefundCode(code) : null;
            const v = code !== null ? judge(code, s.spec) : null;
            return (
              <article key={s.spec.id} className="card stack-sm" aria-label={s.spec.title}>
                <div className="row-between">
                  <h3 style={{ fontSize: "var(--fs-base)" }}>{s.spec.title}</h3>
                  {v ? <span className={`status-pill ${v.blocked ? "good" : "bad"}`}>{v.blocked ? "✓ Blocked" : "✗ Would be allowed"}</span> : <span className="status-pill neutral">{s.needsLive ? "No live order" : "No order yet"}</span>}
                </div>
                <p className="fine">{s.spec.plain}</p>
                {s.order && info ? (
                  <>
                    <dl className="kv">
                      <dt>Real order</dt>
                      <dd>
                        <Link href={`/receipt/${s.order.orderKey}?b=${s.order.paidBlock}`}>
                          <ReceiptId orderKey={s.order.orderKey} />
                        </Link>{" "}
                        <span className="fine">({s.role})</span>
                      </dd>
                      <dt>Caller</dt>
                      <dd className="mono">
                        {s.spec.caller === "agent" ? "Agent " : "Stranger "}
                        {short(s.caller, 6, 4)}
                      </dd>
                      <dt>Amount tried</dt>
                      <dd className="num">
                        {money(s.amount, token.decimals)} {token.symbol}
                      </dd>
                      <dt>Contract says</dt>
                      <dd>
                        <strong className="mono">
                          {info.code} · {info.name}
                        </strong>
                      </dd>
                    </dl>
                    <p className="fine">{info.message}</p>
                    {v?.earlierCheck && <p className="fine">A stricter check fired first: the contract checks in a fixed order, so this order is stopped before it reaches this attack&apos;s own check. That check is shown in the recorded attacks below.</p>}
                  </>
                ) : s.needsLive ? (
                  <p className="fine" role="status">
                    No live held order right now. See the recorded attacks above for the real error.
                  </p>
                ) : (
                  <p className="fine">No real order is in this state yet. See the recorded attacks above.</p>
                )}
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Try it yourself (only for a connected wallet that can pay for a pin)
// ---------------------------------------------------------------------------
function TryItYourself() {
  const { net } = useNetwork();
  const token = useToken();
  const { address, isConnected, chainId } = useAccount();
  const onChain = isConnected && chainId === net.chain.id;
  const balance = useReadContract({
    address: token.address,
    abi: tokenAbi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    chainId: net.chain.id,
    query: { enabled: onChain && Boolean(token.address) },
  });
  // Shown only when it can actually be done: a connected wallet, on this network, holding enough tUSD8.
  if (!onChain || !hasFunds(balance.data as bigint | undefined)) return null;
  return (
    <aside className="notice info" aria-label="Try it yourself">
      <strong>Try it yourself</strong>
      <span>
        The first three checks need an order that is still inside its 5 minute hold window. Buying the <strong>0.05 {token.symbol} sticker pack</strong> creates one: for the next 5 minutes this page uses it for those cards
        (it refreshes every 20 seconds). Afterwards you can request a refund on its receipt to get your {money(PIN_PRICE_UNITS, token.decimals)} {token.symbol} back. A refund can only come back to your wallet.
      </span>
      <Link className="btn small" style={{ alignSelf: "flex-start", marginTop: 4 }} href="/checkout/sticker-pack">
        Open the shop and buy it
      </Link>
    </aside>
  );
}

// ---------------------------------------------------------------------------
// c. Recorded on-chain
// ---------------------------------------------------------------------------
function Recorded({ evidence }: { evidence: EvidenceRow[] }) {
  const { net } = useNetwork();
  return (
    <section className="card stack-sm" aria-labelledby="rec-title">
      <h2 id="rec-title">Recorded on-chain</h2>
      <p className="fine">
        Real attacks sent to the live contract on Aevum testnet with a forced gas limit, so each failed attempt was mined and is public. Written by <code>script/evidence/attacks.sh</code> into{" "}
        <code>docs/evidence/attacks.json</code>.
      </p>
      {evidence.length === 0 ? (
        <div className="empty">
          <h2>No recorded attacks yet</h2>
          <p>The evidence file has not been generated for this deployment.</p>
        </div>
      ) : (
        <div className="table-wrap">
          <table className="data">
            <thead>
              <tr>
                <th scope="col">Attack</th>
                <th scope="col">Transaction</th>
                <th scope="col">Status</th>
                <th scope="col">Decoded error</th>
                <th scope="col">Explorer</th>
              </tr>
            </thead>
            <tbody>
              {evidence.map((e) => (
                <tr key={e.id + e.tx}>
                  <td className="wrap">{e.attack}</td>
                  <td>
                    <Hash value={e.tx} label="transaction hash" head={10} tail={8} />
                  </td>
                  <td>
                    <span className={`status-pill ${e.status === "reverted" ? "good" : "neutral"}`}>{e.status}</span>
                  </td>
                  <td className="mono">{e.error || "–"}</td>
                  <td>
                    {net.hasExplorer || e.explorer ? (
                      <a href={e.explorer ?? txUrl(e.tx)} target="_blank" rel="noreferrer">
                        View<span className="sr-only"> transaction (opens in a new tab)</span>
                      </a>
                    ) : (
                      "–"
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// d. Where refunds go
// ---------------------------------------------------------------------------
function WhereRefundsGo() {
  const { net } = useNetwork();
  const token = useToken();
  const client = usePublicClient({ chainId: net.chain.id }) as PublicClient | undefined;

  const q = useQuery({
    queryKey: ["refund-decode", net.reversa, REAL_REFUND_TX],
    enabled: Boolean(client && net.reversa),
    retry: 1,
    queryFn: async () => {
      const receipt = await client!.getTransactionReceipt({ hash: REAL_REFUND_TX });
      const refunded = parseEventLogs({ abi: [refundedEvent], logs: receipt.logs })[0];
      const transfers = parseEventLogs({ abi: erc20Abi, eventName: "Transfer", logs: receipt.logs });
      if (!refunded || transfers.length === 0) throw new Error("no refund in this transaction");
      const order = await client!.readContract({ address: net.reversa!, abi: reversaAbi, functionName: "orderOf", args: [refunded.args.orderKey] });
      return { refunded: refunded.args, transfer: transfers[0].args, orderPayer: order.payer as Address, from: receipt.from };
    },
  });
  const d = q.data;
  const same = d ? d.transfer.to?.toLowerCase() === d.orderPayer.toLowerCase() && d.refunded.payer?.toLowerCase() === d.orderPayer.toLowerCase() : false;

  return (
    <section className="card stack-sm" aria-labelledby="where-title">
      <h2 id="where-title">Where refunds go</h2>
      <p className="fine">
        The real refund from the first order (<span className="mono">{short(REAL_REFUND_TX, 10, 8)}</span>), decoded live from the chain right now:
      </p>
      {q.isLoading ? (
        <div className="skeleton sk-block" aria-busy="true" aria-label="Decoding the transaction" />
      ) : q.isError || !d ? (
        <div className="notice warn" role="status">
          <strong>This transaction is not on the network the site is pointed at</strong>
          <span>It lives on Aevum testnet. When the site runs there, the decoded result appears here.</span>
          {net.hasExplorer && (
            <a href={txUrl(REAL_REFUND_TX)} target="_blank" rel="noreferrer">
              Open it on the explorer<span className="sr-only"> (opens in a new tab)</span>
            </a>
          )}
        </div>
      ) : (
        <>
          <dl className="kv">
            <dt>Sent by</dt>
            <dd><Hash value={d.from} label="sender address" head={10} tail={8} /> <span className="fine">(whoever sends it)</span></dd>
            <dt>Refunded event</dt>
            <dd>
              {money(d.refunded.amount ?? 0n, token.decimals)} {token.symbol} to payer <Hash value={d.refunded.payer ?? ""} label="payer address" head={10} tail={8} />
            </dd>
            <dt>tUSD8 Transfer</dt>
            <dd>
              {money(d.transfer.value ?? 0n, token.decimals)} {token.symbol} to <Hash value={d.transfer.to ?? ""} label="recipient address" head={10} tail={8} />
            </dd>
            <dt>The order&apos;s payer</dt>
            <dd><Hash value={d.orderPayer} label="payer address" head={10} tail={8} /></dd>
          </dl>
          <p className={`status-pill ${same ? "good" : "bad"}`} style={{ alignSelf: "flex-start" }}>
            {same ? "✓ The token transfer went to the order's payer, not to the sender" : "✗ The transfer did not go to the payer"}
          </p>
          {net.hasExplorer && (
            <a href={txUrl(REAL_REFUND_TX)} target="_blank" rel="noreferrer">
              View on the explorer<span className="sr-only"> (opens in a new tab)</span>
            </a>
          )}
        </>
      )}
    </section>
  );
}
