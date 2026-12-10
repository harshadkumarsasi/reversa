import { receiptLabel } from "@/lib/format";

/** The one way to show an order's short ID: #F96C-38E1, with the full receipt ID on hover. */
export function ReceiptId({ orderKey, className = "" }: { orderKey: string; className?: string }) {
  return (
    <span className={`mono ${className}`.trim()} title={`Receipt ID ${orderKey}`}>
      {receiptLabel(orderKey)}
    </span>
  );
}
