import { formatUnits, type Address, type Hex } from "viem";
import { receiptLabel } from "./format";
import type { OrderStatus } from "./reversa-abi";

/** The merchant's books, rebuilt from the contract's Paid, Refunded and Settled events. Pure functions, no network. */

export interface PaidLog {
  orderKey: Hex;
  orderId: Hex;
  payer: Address;
  amount: bigint;
  hash: Hex;
  block: bigint;
}
export interface RefundLog {
  orderKey: Hex;
  amount: bigint;
  reason: number;
  by: Address;
  hash: Hex;
  block: bigint;
}
export interface SettledLog {
  orderKey: Hex;
  toMerchant: bigint;
  fee: bigint;
  hash: Hex;
  block: bigint;
}

export interface LedgerOrder {
  orderKey: Hex;
  orderId: Hex;
  payer: Address;
  amount: bigint;
  refunded: bigint;
  status: OrderStatus;
  paidTx: Hex;
  paidBlock: bigint;
  refunds: RefundLog[];
  settle?: SettledLog;
}

/** Status as the contract's `statusOf` defines it, from the events alone. */
export function statusFromEvents(amount: bigint, refunded: bigint, settled: boolean): OrderStatus {
  if (settled) return "Settled";
  if (refunded === amount) return "Refunded";
  if (refunded > 0n) return "PartiallyRefunded";
  return "Held";
}

/** Newest first. Events for an order we never saw paid (before the scan started) are ignored. */
export function buildLedger(paid: PaidLog[], refunded: RefundLog[], settled: SettledLog[]): LedgerOrder[] {
  const byKey = new Map<string, LedgerOrder>();
  for (const p of paid) {
    byKey.set(p.orderKey.toLowerCase(), { orderKey: p.orderKey, orderId: p.orderId, payer: p.payer, amount: p.amount, refunded: 0n, status: "Held", paidTx: p.hash, paidBlock: p.block, refunds: [] });
  }
  for (const r of refunded) {
    const o = byKey.get(r.orderKey.toLowerCase());
    if (!o) continue;
    o.refunds.push(r);
    o.refunded += r.amount;
  }
  for (const s of settled) {
    const o = byKey.get(s.orderKey.toLowerCase());
    if (o) o.settle = s;
  }
  for (const o of byKey.values()) o.status = statusFromEvents(o.amount, o.refunded, Boolean(o.settle));
  return [...byKey.values()].sort((a, b) => (a.paidBlock === b.paidBlock ? 0 : a.paidBlock < b.paidBlock ? 1 : -1));
}

export interface Kpis {
  orders: number;
  gross: bigint;
  refunded: bigint;
  /** Money still sitting in the contract: paid minus refunded, for orders not yet settled. */
  pending: bigint;
  /** What has been paid out to the merchant (after fees). */
  settled: bigint;
  fees: bigint;
}

export function computeKpis(orders: LedgerOrder[]): Kpis {
  const k: Kpis = { orders: orders.length, gross: 0n, refunded: 0n, pending: 0n, settled: 0n, fees: 0n };
  for (const o of orders) {
    k.gross += o.amount;
    k.refunded += o.refunded;
    if (o.settle) {
      k.settled += o.settle.toMerchant;
      k.fees += o.settle.fee;
    } else {
      k.pending += o.amount - o.refunded;
    }
  }
  return k;
}

/** An order the merchant can release now: still holding money and past its hold window. */
export function isMatured(o: Pick<LedgerOrder, "status" | "amount" | "refunded">, releaseAt: bigint | undefined, chainNow: number): boolean {
  if (releaseAt === undefined) return false;
  if (o.status !== "Held" && o.status !== "PartiallyRefunded") return false;
  return BigInt(chainNow) >= releaseAt && o.amount - o.refunded > 0n;
}

/** Only the contract's owner gets write controls. The contract enforces it too; this just hides buttons that would fail. */
export function isOwnerWallet(connected: string | undefined, owner: string | undefined): boolean {
  return Boolean(connected && owner && connected.toLowerCase() === owner.toLowerCase());
}

// ---------------------------------------------------------------------------
// CSV
// ---------------------------------------------------------------------------

/** Escapes one CSV cell. Cells that start like a spreadsheet formula get a leading apostrophe so they can't run. */
export function csvCell(value: string): string {
  let v = value;
  if (/^[=+\-@\t\r]/.test(v)) v = `'${v}`;
  return /[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

export const CSV_HEADER = ["receipt_id", "receipt_short", "order_id", "payer", "paid_at_utc", "status", "paid", "refunded", "settled_to_merchant", "fee", "paid_tx", "refund_txs", "settle_tx"];

/** Builds the export from the chain events. `blockTimes` maps a block number to its unix time, when known. */
export function toCsv(orders: LedgerOrder[], blockTimes: Map<bigint, number>, decimals = 6): string {
  const money = (v: bigint) => formatUnits(v, decimals);
  const rows = orders.map((o) => {
    const t = blockTimes.get(o.paidBlock);
    return [
      o.orderKey,
      receiptLabel(o.orderKey),
      o.orderId,
      o.payer,
      t !== undefined ? new Date(t * 1000).toISOString() : "",
      o.status,
      money(o.amount),
      money(o.refunded),
      o.settle ? money(o.settle.toMerchant) : "",
      o.settle ? money(o.settle.fee) : "",
      o.paidTx,
      o.refunds.map((r) => r.hash).join(" "),
      o.settle?.hash ?? "",
    ];
  });
  return [CSV_HEADER, ...rows].map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
}
