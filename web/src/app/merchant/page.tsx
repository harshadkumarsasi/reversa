import type { Metadata } from "next";
import { MerchantClient } from "./MerchantClient";

export const metadata: Metadata = { title: "Merchant dashboard", robots: { index: false, follow: false } };

export default function MerchantPage() {
  return <MerchantClient />;
}
