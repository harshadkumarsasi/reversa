import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { isBytes32 } from "@/lib/reversa";
import { ReceiptClient } from "./ReceiptClient";

type Props = { params: Promise<{ orderKey: string }> };

export const metadata: Metadata = { title: "Your receipt", description: "Live status of a Reversa payment, read straight from the blockchain." };

export default async function ReceiptPage({ params }: Props) {
  const { orderKey } = await params;
  if (!isBytes32(orderKey)) notFound();
  return <ReceiptClient orderKey={orderKey} />;
}
