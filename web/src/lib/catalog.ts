import { parseUnits } from "viem";
import { TUSD8_DECIMALS } from "@aevum-kit/aevum";

/**
 * The price list. This is the only place prices are decided.
 *
 * The browser may show these prices, but it never decides them: /api/relay looks the price up here
 * by sku and refuses to sponsor a payment for any other amount. Do not import this file into a
 * "use client" component. Server components read it and pass what the page needs down as props.
 *
 * Prices are written as decimal tUSD8 strings so there is no floating-point maths.
 */
export interface Product {
  sku: string;
  name: string;
  blurb: string;
  /** tUSD8, as a decimal string. */
  price: string;
}

export const PRODUCTS: readonly Product[] = [
  { sku: "sticker-pack", name: "Sticker pack", blurb: "Six die-cut vinyl stickers. Waterproof, laptop-safe.", price: "0.05" },
  { sku: "enamel-pin", name: "Enamel pin", blurb: "Hard enamel, gold plating, a butterfly clutch.", price: "0.10" },
  { sku: "canvas-tote", name: "Canvas tote", blurb: "Heavy cotton canvas with an inner pocket.", price: "0.25" },
];

export function productBySku(sku: unknown): Product | undefined {
  return typeof sku === "string" ? PRODUCTS.find((p) => p.sku === sku) : undefined;
}

/** The price of a sku in tUSD8 base units (6 decimals), or undefined for an unknown sku. */
export function priceUnits(sku: unknown): bigint | undefined {
  const product = productBySku(sku);
  return product ? parseUnits(product.price, TUSD8_DECIMALS) : undefined;
}

/** True only if `sku` exists and `amount` is exactly its price. */
export function amountMatchesPrice(sku: unknown, amount: bigint): boolean {
  const price = priceUnits(sku);
  return price !== undefined && price === amount;
}
