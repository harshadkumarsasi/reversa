"use client";

import { useAccount } from "wagmi";
import { useAddTokenAction, useToken, useTokenBalance } from "@/components/useToken";
import { money } from "@/lib/format";

/**
 * Shown on a receipt that has a refund, to the wallet that paid (nobody else): "Your balance is now X tUSD8", read from the chain
 * with the same helper the checkout uses, and a button to add tUSD8 to the wallet (the same action as the setup page), since wallets
 * do not list a token on a custom network by themselves.
 */
export function RefundedBalance({ payer }: { payer: string }) {
  const { address, isConnected } = useAccount();
  const token = useToken();
  const balance = useTokenBalance(undefined, { refetchMs: 8000 });
  const add = useAddTokenAction();
  if (!isConnected || address?.toLowerCase() !== payer.toLowerCase()) return null;

  return (
    <div className="notice good" role="status" aria-label="Your balance">
      <strong>
        Your balance is now{" "}
        {balance.data !== undefined ? (
          <span className="num">
            {money(balance.data, token.decimals)} {token.symbol}
          </span>
        ) : (
          <span className="skeleton" style={{ display: "inline-block", minWidth: 96 }}>
            0.00 {token.symbol}
          </span>
        )}
      </strong>
      <span>Refunded money goes straight back to your wallet.</span>
      {add && (
        <button type="button" className="btn secondary small" style={{ alignSelf: "flex-start", marginTop: 4 }} onClick={add.onClick}>
          {add.label}
        </button>
      )}
    </div>
  );
}
