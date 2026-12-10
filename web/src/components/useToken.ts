"use client";

import { erc20Abi, TUSD8_ADDRESS } from "@aevum-kit/aevum";
import type { Address } from "viem";
import { useAccount, useReadContract, useReadContracts, useWatchAsset } from "wagmi";
import { useNetwork } from "@/lib/network";
import { reversaAbi } from "@/lib/reversa-abi";

/**
 * The payment token. Read from Reversa.token() when a contract is configured (works for the
 * local MockUSD8 too); otherwise tUSD8 on Aevum.
 */
export function useToken() {
  const { net } = useNetwork();
  const fromContract = useReadContract({
    address: net.reversa,
    abi: reversaAbi,
    functionName: "token",
    chainId: net.chain.id,
    query: { enabled: Boolean(net.reversa) },
  });
  const address: Address | undefined = fromContract.data ?? (net.key === "local" ? undefined : TUSD8_ADDRESS);
  const meta = useReadContracts({
    contracts: address
      ? [
          { address, abi: erc20Abi, functionName: "decimals", chainId: net.chain.id },
          { address, abi: erc20Abi, functionName: "symbol", chainId: net.chain.id },
        ]
      : [],
    query: { enabled: Boolean(address) },
  });
  const decimals = (meta.data?.[0]?.result as number | undefined) ?? 6;
  const symbol = (meta.data?.[1]?.result as string | undefined) ?? "tUSD8";
  return { address, decimals, symbol, isLoading: fromContract.isLoading || meta.isLoading };
}

/**
 * The connected wallet's tUSD8 balance, read from the chain. The one helper the checkout, the receipt and the setup page share.
 * Only reads when a wallet is connected on the app's network. `account` defaults to the connected wallet.
 */
export function useTokenBalance(account?: Address, opts?: { refetchMs?: number }) {
  const { net } = useNetwork();
  const token = useToken();
  const { address, isConnected, chainId } = useAccount();
  const who = account ?? address;
  const onChain = isConnected && chainId === net.chain.id;
  return useReadContract({
    address: token.address,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: who ? [who] : undefined,
    chainId: net.chain.id,
    query: { enabled: onChain && Boolean(token.address) && Boolean(who), refetchInterval: opts?.refetchMs },
  });
}

/**
 * Wallets do not list tokens on custom networks by themselves. This asks the connected wallet to show tUSD8 on the network it is on
 * now. Returns undefined unless a wallet is connected on the app's network. Used by the setup page and the receipt.
 */
export function useAddTokenAction() {
  const { net } = useNetwork();
  const token = useToken();
  const { isConnected, chainId } = useAccount();
  const { watchAsset } = useWatchAsset();
  const onChain = isConnected && chainId === net.chain.id;
  if (!onChain || !token.address) return undefined;
  return {
    label: `Add ${token.symbol} to wallet`,
    onClick: () => watchAsset({ type: "ERC20", options: { address: token.address!, symbol: token.symbol, decimals: token.decimals } }),
  };
}
