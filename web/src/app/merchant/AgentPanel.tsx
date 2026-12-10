"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useAccount, useConfig, useReadContracts } from "wagmi";
import { simulateContract, waitForTransactionReceipt, writeContract } from "wagmi/actions";
import { Hash } from "@/components/Hash";
import { useToast } from "@/components/Toast";
import { useToken } from "@/components/useToken";
import { describeAgent, gaugeShares, type AgentRaw } from "@/lib/agent";
import { explain } from "@/lib/errors";
import { money, short } from "@/lib/format";
import { useNetwork } from "@/lib/network";
import { reversaAbi } from "@/lib/reversa-abi";

const FIELDS = ["agent", "agentActive", "agentExpiry", "perRefundMax", "dailyBudget", "totalBudget", "totalSpent", "windowStart", "windowSpent", "agentBudgetRemaining"] as const;

export function AgentPanel({ isOwner }: { isOwner: boolean }) {
  const { net } = useNetwork();
  const config = useConfig();
  const toast = useToast();
  const token = useToken();
  const { chainId: walletChain } = useAccount();
  const queryClient = useQueryClient();
  const reversa = net.reversa;
  const chainId = net.chain.id;
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const cancelRef = useRef<HTMLButtonElement>(null);

  const read = useReadContracts({
    contracts: reversa ? FIELDS.map((functionName) => ({ address: reversa, abi: reversaAbi, functionName, chainId })) : [],
    query: { enabled: Boolean(reversa), refetchInterval: 10_000 },
  });

  useEffect(() => {
    if (confirming) cancelRef.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !busy && setConfirming(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [confirming, busy]);

  const m = (v: bigint) => `${money(v, token.decimals)} ${token.symbol}`;
  const r = read.data?.map((x) => x.result);
  const failed = read.data?.some((x) => x.status === "failure");

  if (read.isError || failed) {
    return (
      <section className="card empty" role="alert" aria-label="Refund assistant">
        <h2>We could not read the refund assistant</h2>
        <p>The network did not answer. Nothing has changed.</p>
        <button type="button" className="btn" onClick={() => void read.refetch()}>
          Try again
        </button>
      </section>
    );
  }
  if (!r) {
    return (
      <section className="card stack" aria-busy="true" aria-label="Loading refund assistant">
        <div className="skeleton sk-line" style={{ width: 180 }}>.</div>
        <div className="skeleton sk-block" />
      </section>
    );
  }

  const raw: AgentRaw = {
    agent: r[0] as AgentRaw["agent"],
    active: r[1] as boolean,
    expiry: r[2] as bigint,
    perRefundMax: r[3] as bigint,
    dailyBudget: r[4] as bigint,
    totalBudget: r[5] as bigint,
    totalSpent: r[6] as bigint,
    windowStart: r[7] as bigint,
    windowSpent: r[8] as bigint,
  };
  const onChainRemaining = r[9] as bigint;
  const v = describeAgent(raw, Math.floor(Date.now() / 1000));
  const g = gaugeShares(v);
  const canRevoke = isOwner && v.state !== "Revoked" && v.state !== "Not set";
  const tone = v.state === "Active" ? "good" : v.state === "Expired" ? "warn" : "neutral";

  async function revoke() {
    if (!reversa) return;
    setBusy(true);
    const t = toast.show({ kind: "pending", title: "Waiting for your wallet", body: "Confirm the revoke in your wallet." });
    try {
      const { request } = await simulateContract(config, { address: reversa, abi: reversaAbi, functionName: "revokeAgent", chainId });
      const hash = await writeContract(config, request);
      toast.update(t, { kind: "pending", title: "Revoke sent", body: "Waiting for it to confirm." });
      const receipt = await waitForTransactionReceipt(config, { hash, chainId });
      if (receipt.status !== "success") throw new Error("The revoke did not go through on the network.");
      toast.update(t, { kind: "success", title: "Refund assistant revoked", body: "It can no longer send refunds." });
      setConfirming(false);
      await read.refetch();
      void queryClient.invalidateQueries({ queryKey: ["ledger"] });
    } catch (e) {
      toast.update(t, { kind: "error", title: "Could not revoke", body: explain(e) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card stack" aria-label="Refund assistant">
      <div className="row-between">
        <h2>Refund assistant</h2>
        <span className={`status-pill ${tone}`}>
          <span className="dot" aria-hidden="true" /> {v.state}
        </span>
      </div>

      {v.state === "Not set" ? (
        <p className="fine">No refund assistant is set. Only the owner can send refunds.</p>
      ) : (
        <>
          <dl className="kv">
            <dt>Agent address</dt>
            <dd><Hash value={raw.agent} label="agent address" head={6} tail={4} /></dd>
            <dt>Permission ends</dt>
            <dd>{new Date(Number(raw.expiry) * 1000).toLocaleString()}</dd>
            <dt>Per refund, at most</dt>
            <dd className="num">{m(raw.perRefundMax)}</dd>
            <dt>Daily budget</dt>
            <dd className="num">
              {m(raw.dailyBudget)} <span className="fine">({m(v.dailyRemaining)} left in this 24 hour window)</span>
            </dd>
            <dt>Lifetime budget</dt>
            <dd className="num">
              {m(raw.totalBudget)} <span className="fine">({m(v.lifetimeRemaining)} left)</span>
            </dd>
            <dt>Can refund right now</dt>
            <dd className="num">
              <strong>{m(onChainRemaining)}</strong> <span className="fine">(the smaller of the daily and lifetime amounts left)</span>
            </dd>
          </dl>

          <div className="stack-sm">
            <div className="gauge" role="img" aria-label={`Lifetime budget: ${g.used.toFixed(0)} percent used, ${m(raw.totalSpent)} of ${m(raw.totalBudget)}`}>
              <span className="used" style={{ width: `${g.used}%` }} />
            </div>
            <div className="gauge-legend">
              <span>
                <span className="swatch used" aria-hidden="true" />
                Refunded by the assistant: {m(raw.totalSpent)}
              </span>
              <span>
                <span className="swatch free" aria-hidden="true" />
                Left: {m(v.lifetimeRemaining)}
              </span>
            </div>
          </div>

          <div className="notice warn">
            <strong>Worst case if this agent key is stolen</strong>
            <span>
              It can refund at most the lifetime budget ({m(raw.totalBudget)}), and every refund can only go back to the customer who paid. It cannot send money anywhere else. Revoke
              it at once if you suspect a leak.
            </span>
          </div>
        </>
      )}

      {isOwner ? (
        canRevoke && (
          <div>
            <button type="button" className="btn danger" onClick={() => setConfirming(true)} disabled={walletChain !== chainId}>
              Revoke refund assistant
            </button>
            {walletChain !== chainId && <p className="fine">Switch your wallet to {net.chain.name} to revoke.</p>}
          </div>
        )
      ) : (
        <p className="fine">Only the owner wallet can revoke the refund assistant.</p>
      )}

      {confirming && (
        <div className="dialog-backdrop" role="presentation" onClick={() => !busy && setConfirming(false)}>
          <div className="dialog" role="alertdialog" aria-modal="true" aria-labelledby="revoke-title" aria-describedby="revoke-desc" onClick={(e) => e.stopPropagation()}>
            <h2 id="revoke-title">Revoke the refund assistant?</h2>
            <p id="revoke-desc">
              The assistant ({short(raw.agent, 6, 4)}) will stop working at once and cannot send any refund. Customers can still be refunded by you, the owner. To use an assistant
              again you would set one up with a new <code>setAgent</code> transaction, which also resets its budgets.
            </p>
            <div style={{ display: "flex", gap: 12, justifyContent: "flex-end", flexWrap: "wrap" }}>
              <button ref={cancelRef} type="button" className="btn secondary" onClick={() => setConfirming(false)} disabled={busy}>
                Keep it
              </button>
              <button type="button" className="btn danger" onClick={revoke} disabled={busy} aria-busy={busy}>
                {busy && <span className="spinner" aria-hidden="true" />}
                Yes, revoke
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
