"use client";

import { erc20Abi, TUSD8_ADDRESS } from "@aevum-kit/aevum";
import type { Address } from "viem";
import { useReadContract, useReadContracts } from "wagmi";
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
