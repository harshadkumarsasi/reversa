import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { productBySku } from "@/lib/catalog";
import { CheckoutClient } from "./CheckoutClient";

type Props = { params: Promise<{ sku: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const product = productBySku((await params).sku);
  return { title: product ? `Buy ${product.name}` : "Not found" };
}

export default async function CheckoutPage({ params }: Props) {
  const product = productBySku((await params).sku);
  if (!product) notFound();
  // Only plain data crosses into the client component. The price list itself stays on the server.
  return <CheckoutClient product={{ sku: product.sku, name: product.name, blurb: product.blurb, price: product.price }} />;
}
