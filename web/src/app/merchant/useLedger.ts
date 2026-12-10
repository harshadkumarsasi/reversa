"use client";

import { getLogsChunked } from "@aevum-kit/aevum";
import { useQuery } from "@tanstack/react-query";
import { useRef } from "react";
import type { PublicClient } from "viem";
import { usePublicClient } from "wagmi";
import { buildLedger, computeKpis, type PaidLog, type RefundLog, type SettledLog } from "@/lib/ledger";
import { useNetwork } from "@/lib/network";
import { paidEvent, refundedEvent, reversaAbi, settledEvent } from "@/lib/reversa-abi";

const POLL_MS = 10_000;
const ZERO = "0x0000000000000000000000000000000000000000";

/**
 * The orders table's data. The first load reads every Paid, Refunded and Settled event from the deploy block
 * with getLogsChunked (Aevum allows 1,000 blocks per eth_getLogs). Later polls only read new blocks.
 */
export function useLedger() {
  const { net } = useNetwork();
  const client = usePublicClient({ chainId: net.chain.id }) as PublicClient | undefined;
  const reversa = net.reversa;
  const store = useRef({
    paid: [] as PaidLog[],
    refunded: [] as RefundLog[],
    settled: [] as SettledLog[],
    scanned: undefined as bigint | undefined,
    releaseAt: new Map<string, bigint>(),
    blockTimes: new Map<bigint, number>(),
  });

  return useQuery({
    queryKey: ["ledger", net.chain.id, reversa],
    enabled: Boolean(client && reversa),
    refetchInterval: POLL_MS,
    refetchIntervalInBackground: false,
    retry: 2,
    queryFn: async () => {
      if (!client || !reversa) throw new Error("not ready");
      const s = store.current;
      const head = await client.getBlock();
      const latest = head.number;
      const from = s.scanned !== undefined ? s.scanned + 1n : (net.deployBlock ?? (latest > 5000n ? latest - 5000n : 0n));
      if (from <= latest) {
        const [paid, refunded, settled] = await Promise.all([
          getLogsChunked(client, { address: reversa, event: paidEvent, fromBlock: from, toBlock: latest }),
          getLogsChunked(client, { address: reversa, event: refundedEvent, fromBlock: from, toBlock: latest }),
          getLogsChunked(client, { address: reversa, event: settledEvent, fromBlock: from, toBlock: latest }),
        ]);
        s.paid.push(...paid.map((l) => ({ orderKey: l.args.orderKey!, orderId: l.args.orderId!, payer: l.args.payer!, amount: l.args.amount!, hash: l.transactionHash, block: l.blockNumber })));
        s.refunded.push(...refunded.map((l) => ({ orderKey: l.args.orderKey!, amount: l.args.amount!, reason: Number(l.args.reason), by: l.args.by!, hash: l.transactionHash, block: l.blockNumber })));
        s.settled.push(...settled.map((l) => ({ orderKey: l.args.orderKey!, toMerchant: l.args.toMerchant!, fee: l.args.fee!, hash: l.transactionHash, block: l.blockNumber })));
        s.scanned = latest;
      }
      const orders = buildLedger(s.paid, s.refunded, s.settled);

      // When each order's hold window ends is not in the events: read it once per open order (it never changes).
      const open = orders.filter((o) => (o.status === "Held" || o.status === "PartiallyRefunded") && !s.releaseAt.has(o.orderKey));
      await Promise.all(
        open.map(async (o) => {
          const order = await client.readContract({ address: reversa, abi: reversaAbi, functionName: "orderOf", args: [o.orderKey] });
          if (order.payer !== ZERO) s.releaseAt.set(o.orderKey, order.releaseAt);
        }),
      );
      // Dates for the table and the CSV: one lookup per distinct block, cached.
      const blocks = [...new Set(orders.map((o) => o.paidBlock))].filter((b) => !s.blockTimes.has(b));
      for (let i = 0; i < blocks.length; i += 8) {
        await Promise.all(blocks.slice(i, i + 8).map(async (b) => s.blockTimes.set(b, Number((await client.getBlock({ blockNumber: b })).timestamp))));
      }
      return {
        orders,
        kpis: computeKpis(orders),
        releaseAt: new Map(s.releaseAt),
        blockTimes: new Map(s.blockTimes),
        chainTime: Number(head.timestamp),
        fetchedAt: Date.now(),
        scannedTo: latest,
      };
    },
  });
}
