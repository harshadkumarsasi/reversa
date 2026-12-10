"use client";

import { ConnectButton } from "@rainbow-me/rainbowkit";
import { authorizationWindow, checkoutTypedData, erc20Abi, txUrl } from "@aevum-kit/aevum";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useEffect, useState } from "react";
import { parseUnits, type Hash, type Hex } from "viem";
import { useAccount, useConfig, useReadContract } from "wagmi";
import { readContract, signTypedData, simulateContract, waitForTransactionReceipt, writeContract } from "wagmi/actions";
import { CheckIcon } from "@/components/Icons";
import { ProductArt } from "@/components/ProductArt";
import { useToast } from "@/components/Toast";
import { useToken } from "@/components/useToken";
import { explain } from "@/lib/errors";
import { ReceiptId } from "@/components/ReceiptId";
import { money, newOrderId, short } from "@/lib/format";
import { useNetwork } from "@/lib/network";
import { computeAuthNonce, computeOrderKey, SIGNATURE_SECONDS } from "@/lib/reversa";
import { reversaAbi } from "@/lib/reversa-abi";

type Mode = "gasless" | "standard";
type Phase = "idle" | "working" | "done" | "error";

interface RelayReply {
  hash?: Hash;
  orderKey?: Hex;
  existing?: boolean;
  status?: "submitted" | "pending" | "onchain";
  error?: string;
}

const STEPS: Record<Mode, { title: string; who: string }[]> = {
  gasless: [
    { title: "Approve in your wallet", who: "You sign a one-time payment authorization. No gas." },
    { title: "We send it for you", who: "Our relayer submits it and pays the network fee." },
    { title: "Confirmed on Aevum", who: "Your receipt is created from the on-chain record." },
  ],
  standard: [
    { title: "Allow this exact amount", who: "A wallet approval for this order only. You pay gas." },
    { title: "Pay", who: "A second wallet transaction sends the payment. You pay gas." },
    { title: "Confirmed on Aevum", who: "Your receipt is created from the on-chain record." },
  ],
};

export function CheckoutClient({ product }: { product: { sku: string; name: string; blurb: string; price: string } }) {
  const { net, select } = useNetwork();
  const chainId = net.chain.id;
  const reversa = net.reversa;
  const config = useConfig();
  const toast = useToast();
  const { address, isConnected, chainId: walletChain } = useAccount();
  const onChain = isConnected && walletChain === chainId;
  const token = useToken();

  const [mode, setMode] = useState<Mode>("gasless");
  const [orderId, setOrderId] = useState<Hex | null>(null);
  const [step, setStep] = useState(0);
  const [phase, setPhase] = useState<Phase>("idle");
  const [error, setError] = useState<string | null>(null);
  const [txHash, setTxHash] = useState<Hash | null>(null);
  const [receiptUrl, setReceiptUrl] = useState<string | null>(null);

  useEffect(() => setOrderId(newOrderId()), []);

  const relay = useQuery({
    queryKey: ["relay-status", chainId],
    queryFn: async () => {
      const res = await fetch(`/api/relay?chainId=${chainId}`);
      if (!res.ok) throw new Error("status");
      return (await res.json()) as { enabled: boolean };
    },
    retry: 1,
  });
  const gaslessAvailable = relay.data?.enabled ?? false;
  useEffect(() => {
    if (relay.data) setMode(relay.data.enabled ? "gasless" : "standard");
  }, [relay.data]);

  const balance = useReadContract({
    address: token.address,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    chainId,
    query: { enabled: onChain && Boolean(token.address) },
  });
  const hold = useReadContract({ address: reversa, abi: reversaAbi, functionName: "holdSeconds", chainId, query: { enabled: Boolean(reversa) } });

  const amount = parseUnits(product.price, token.decimals);
  const enoughBalance = balance.data === undefined || balance.data >= amount;
  const busy = phase === "working";
  const holdMinutes = hold.data !== undefined ? Math.max(1, Math.round(Number(hold.data) / 60)) : null;

  function reset(nextMode = mode) {
    if (phase === "done") setOrderId(newOrderId());
    setMode(nextMode);
    setStep(0);
    setPhase("idle");
    setError(null);
    setTxHash(null);
    setReceiptUrl(null);
  }

  async function orderExists(key: Hex): Promise<boolean> {
    if (!reversa) return false;
    const order = await readContract(config, { address: reversa, abi: reversaAbi, functionName: "orderOf", args: [key], chainId });
    return order.payer !== "0x0000000000000000000000000000000000000000";
  }

  /** Stop before any signature or gas is spent if this order was already paid. */
  async function assertUnpaid(payer: Hex, id: Hex) {
    if (await orderExists(computeOrderKey(payer, id))) throw new Error("This order is already paid. Start a new order.");
  }

  async function payGasless(payer: Hex, id: Hex): Promise<{ hash?: Hash; orderKey: Hex }> {
    if (!reversa || !token.address) throw new Error("The store is not connected to a payment contract yet.");
    await assertUnpaid(payer, id);

    // 1. Sign. The nonce comes from the contract and ties this signature to this payer and order.
    const nonce = await readContract(config, { address: reversa, abi: reversaAbi, functionName: "authNonce", args: [payer, id], chainId });
    if (nonce !== computeAuthNonce(reversa, payer, id)) throw new Error("The payment contract returned an unexpected value. Nothing was signed.");
    const { validAfter, validBefore } = authorizationWindow(SIGNATURE_SECONDS);
    const toastId = toast.show({ kind: "pending", title: "Waiting for your signature", body: "Approve the request in your wallet. It costs nothing." });
    let signature: Hex;
    try {
      signature = await signTypedData(config, {
        account: payer,
        ...checkoutTypedData(chainId, token.address, { from: payer, to: reversa, value: amount, validAfter, validBefore, nonce }),
      });
    } catch (e) {
      toast.dismiss(toastId);
      throw e;
    }
    setStep(1);
    toast.update(toastId, { kind: "pending", title: "Sending your payment", body: "The relayer is submitting it to Aevum." });

    // 2. Hand it to the relayer (app/api/relay/route.ts). Retrying with the same order id is safe:
    //    the relayer never sends a second transaction for the same order.
    let res: Response;
    try {
      res = await fetch("/api/relay", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chainId,
          sku: product.sku,
          orderId: id,
          payer,
          amount: amount.toString(),
          validAfter: validAfter.toString(),
          validBefore: validBefore.toString(),
          signature,
        }),
      });
    } catch {
      toast.dismiss(toastId);
      throw new Error("Could not reach the payment relay. Check your connection and try again. You will not be charged twice.");
    }
    const data = (await res.json().catch(() => ({}))) as RelayReply;
    toast.dismiss(toastId);
    if (!res.ok) throw new Error(data.error ?? "The relayer didn't accept the payment.");
    return { hash: data.hash, orderKey: data.orderKey ?? computeOrderKey(payer, id) };
  }

  async function payStandard(payer: Hex, id: Hex): Promise<{ hash: Hash; orderKey: Hex }> {
    if (!reversa || !token.address) throw new Error("The store is not connected to a payment contract yet.");
    await assertUnpaid(payer, id);
    // 1. Approve exactly this order's price, never an unlimited amount.
    const allowance = await readContract(config, { address: token.address, abi: erc20Abi, functionName: "allowance", args: [payer, reversa], chainId });
    if (allowance < amount) {
      const t = toast.show({ kind: "pending", title: "Waiting for your approval", body: "Allow exactly this amount in your wallet." });
      try {
        const approveHash = await writeContract(config, { address: token.address, abi: erc20Abi, functionName: "approve", args: [reversa, amount], chainId });
        toast.update(t, { kind: "pending", title: "Approval sent", body: "Waiting for it to confirm." });
        await waitForTransactionReceipt(config, { hash: approveHash, chainId });
      } finally {
        toast.dismiss(t);
      }
    }
    setStep(1);
    // 2. Pay. Simulate first so a revert shows its reason before the wallet asks for gas.
    const { request } = await simulateContract(config, { account: payer, address: reversa, abi: reversaAbi, functionName: "pay", args: [id, amount], chainId });
    const hash = await writeContract(config, request);
    return { hash, orderKey: computeOrderKey(payer, id) };
  }

  /** The relayer answered "already known" without a hash: wait until the order shows up on chain. */
  async function waitForOrder(key: Hex) {
    for (let i = 0; i < 30; i++) {
      if (await orderExists(key)) return;
      await new Promise((r) => setTimeout(r, 3000));
    }
    throw new Error("The payment is taking longer than expected. Check your receipt in a minute before paying again.");
  }

  async function onPay() {
    if (phase === "done") {
      reset();
      return;
    }
    if (!address || !orderId) return;
    setError(null);
    setPhase("working");
    setStep(0);
    try {
      const sent = mode === "gasless" ? await payGasless(address, orderId) : await payStandard(address, orderId);
      setStep(2);
      let block: bigint | undefined;
      if (sent.hash) {
        setTxHash(sent.hash);
        const waiting = toast.show({ kind: "pending", title: "Confirming on Aevum", body: "This usually takes a few seconds." });
        const receipt = await waitForTransactionReceipt(config, { hash: sent.hash, chainId });
        if (receipt.status !== "success") {
          toast.dismiss(waiting);
          throw new Error("The transaction did not go through on the network. You were not charged.");
        }
        block = receipt.blockNumber;
        toast.update(waiting, { kind: "success", title: "Payment confirmed", body: `${product.price} ${token.symbol} is now held for you.`, href: net.hasExplorer ? txUrl(sent.hash) : undefined });
      } else {
        await waitForOrder(sent.orderKey);
        toast.show({ kind: "success", title: "Payment confirmed", body: "This order was already submitted. Showing your receipt." });
      }
      setReceiptUrl(`/receipt/${sent.orderKey}${block !== undefined ? `?b=${block}` : ""}`);
      setStep(3);
      setPhase("done");
      void balance.refetch();
    } catch (e) {
      const message = explain(e);
      setError(message);
      setPhase("error");
      toast.show({ kind: "error", title: "Payment did not go through", body: message });
    }
  }

  const cta = (() => {
    if (phase === "done") return "Buy again";
    if (phase === "error") return mode === "gasless" ? "Try again" : "Try again";
    if (busy) return ["Check your wallet…", mode === "gasless" ? "Sending your payment…" : "Check your wallet…", "Confirming…"][step] ?? "Working…";
    return mode === "gasless" ? `Pay ${product.price} ${token.symbol}` : `Approve and pay ${product.price} ${token.symbol}`;
  })();
  const ctaDisabled = busy || !reversa || !orderId || (!enoughBalance && phase !== "done");

  return (
    <main className="shell" id="main">
      <div>
        <Link href="/" className="back-link">
          ← Back to the shop
        </Link>
      </div>
      <div className="page-head">
        <div>
          <p className="eyebrow">Checkout</p>
          <h1>{product.name}</h1>
        </div>
      </div>

      <div className="checkout">
        <section className="card stack" aria-label="Order summary">
          <div className="summary-art">
            <ProductArt sku={product.sku} />
          </div>
          <div className="row-between">
            <h2>{product.name}</h2>
            <span style={{ color: "var(--text-muted)" }} aria-label="Receipt ID">
              {address && orderId ? <ReceiptId orderKey={computeOrderKey(address, orderId)} /> : <span className="skeleton mono" style={{ display: "inline-block", width: 90 }} title="Your receipt ID appears once you connect your wallet">#0000-0000</span>}
            </span>
          </div>
          <p className="fine">{product.blurb}</p>
          <div className="lines">
            <div className="line muted">
              <span>Price</span>
              <span className="num">
                {product.price} {token.symbol}
              </span>
            </div>
            <div className="line muted">
              <span>Network fee</span>
              <span>{mode === "gasless" ? "Free (we pay it)" : "Paid by you"}</span>
            </div>
            <div className="rule" />
            <div className="line" style={{ alignItems: "baseline" }}>
              <strong>Total</strong>
              <span className="total">
                {product.price} <small>{token.symbol}</small>
              </span>
            </div>
          </div>
          <dl className="kv">
            <dt>Held for</dt>
            <dd>{holdMinutes !== null ? `${holdMinutes} minute${holdMinutes === 1 ? "" : "s"} before the shop is paid` : <span className="skeleton">00 minutes</span>}</dd>
            <dt>Your balance</dt>
            <dd className="num">
              {balance.data !== undefined ? `${money(balance.data, token.decimals)} ${token.symbol}` : onChain ? <span className="skeleton">0.00 tUSD8</span> : "Connect to see"}
            </dd>
          </dl>
        </section>

        <section className="card stack" aria-label="Payment">
          {!reversa ? (
            <div className="notice warn" role="alert">
              <strong>Checkout is not available</strong>
              <span>The store has not been connected to its payment contract yet. Please come back soon.</span>
            </div>
          ) : (
            <>
              <div className="modes" role="radiogroup" aria-label="Payment method">
                {relay.isLoading ? (
                  <>
                    <div className="skeleton sk-block" aria-hidden="true" />
                    <div className="skeleton sk-block" aria-hidden="true" />
                  </>
                ) : (
                  (
                    [
                      { id: "gasless", title: "Gasless", tag: "Recommended", desc: gaslessAvailable ? "Sign once. We pay the network fee, so you need no gas." : "Not available right now. Use the standard method." },
                      { id: "standard", title: "Standard", tag: "2 steps", desc: "Approve, then pay. You pay a small gas fee in tQDAY." },
                    ] as const
                  ).map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      role="radio"
                      className="mode"
                      aria-checked={mode === m.id}
                      disabled={busy || (m.id === "gasless" && !gaslessAvailable)}
                      onClick={() => reset(m.id)}
                    >
                      <span className="mode-top">
                        {m.title}
                        <span className="tag">{m.tag}</span>
                      </span>
                      <span className="mode-desc">{m.desc}</span>
                    </button>
                  ))
                )}
              </div>

              <ol className="steps" aria-label="Payment steps">
                {STEPS[mode].map((s, i) => {
                  const done = step > i;
                  const active = busy && step === i;
                  return (
                    <li key={s.title} className={`step ${done ? "done" : active ? "active" : ""}`}>
                      <div className="step-dot">{done ? <CheckIcon /> : i + 1}</div>
                      <div className="step-body">
                        <div className="step-top">
                          <span className="step-title">{s.title}</span>
                          <span className="step-state">{done ? "Done" : active ? "In progress…" : "Waiting"}</span>
                        </div>
                        <p className="step-who">{s.who}</p>
                      </div>
                    </li>
                  );
                })}
              </ol>

              {isConnected && onChain && !enoughBalance && phase !== "done" && (
                <div className="notice warn" role="status">
                  <strong>Not enough {token.symbol}</strong>
                  <span>
                    This order needs {product.price} {token.symbol}, and your wallet has {balance.data !== undefined ? money(balance.data, token.decimals) : "less"}.
                  </span>
                </div>
              )}

              {error && (
                <div className="notice bad" role="alert">
                  <strong>Payment did not go through</strong>
                  <span>{error}</span>
                </div>
              )}

              {phase === "done" && receiptUrl && (
                <div className="notice good" role="status">
                  <strong>
                    Paid {product.price} {token.symbol}. Your money is held for you.
                  </strong>
                  <span style={{ display: "flex", flexWrap: "wrap", gap: 16 }}>
                    <Link href={receiptUrl}>View your receipt</Link>
                    {txHash && net.hasExplorer && (
                      <a href={txUrl(txHash)} target="_blank" rel="noreferrer">
                        View on explorer
                      </a>
                    )}
                  </span>
                </div>
              )}

              {!isConnected ? (
                <div className="stack-sm">
                  <ConnectButton label="Connect wallet to pay" />
                  <p className="fine">Use MetaMask, Rabby or any wallet that works in your browser.</p>
                </div>
              ) : !onChain ? (
                <button type="button" className="btn big block" onClick={() => select(net.key)}>
                  Switch to {net.chain.name}
                </button>
              ) : phase === "done" && receiptUrl ? (
                <div className="stack-sm">
                  <Link className="btn big block" href={receiptUrl}>
                    View your receipt
                  </Link>
                  <button type="button" className="btn secondary block" onClick={onPay}>
                    Buy again
                  </button>
                </div>
              ) : (
                <button type="button" className="btn big block" disabled={ctaDisabled} onClick={onPay} aria-busy={busy}>
                  {busy && <span className="spinner" aria-hidden="true" />}
                  {cta}
                </button>
              )}
              <p className="fine">
                {mode === "gasless"
                  ? `Your signature is valid for ${SIGNATURE_SECONDS / 60} minutes, for exactly ${product.price} ${token.symbol}, and only for this order.`
                  : "The approval is for this order's exact price, never unlimited."}
                {reversa && <> Contract {short(reversa)}.</>}
              </p>
            </>
          )}
        </section>
      </div>
    </main>
  );
}
