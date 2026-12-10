import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { receiptLabel } from "./format";
import { buildLedger, toCsv } from "./ledger";
import { computeOrderKey } from "./reversa";

const SRC = fileURLToPath(new URL("..", import.meta.url));
const walk = (dir: string): string[] => readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? walk(join(dir, f)) : [join(dir, f)]));
const files = walk(SRC).filter((f) => /\.(ts|tsx)$/.test(f) && !f.endsWith(".test.ts"));
const read = (f: string) => readFileSync(f, "utf8");

describe("one receipt ID everywhere", () => {
  const KEY = "0xf96c" + "00".repeat(28) + "38e1";
  it("is the first 4 and last 4 hex characters of the receipt ID (the orderKey)", () => {
    expect(receiptLabel(KEY)).toBe("#F96C-38E1");
  });

  it("depends only on the orderKey, so the same order has the same short ID on every page", () => {
    const payer = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
    const orderId = ("0x" + "12".repeat(32)) as `0x${string}`;
    const key = computeOrderKey(payer, orderId);
    // The checkout, the receipt header, the orders table, the review queue and the decision log all call receiptLabel(orderKey).
    expect(receiptLabel(key)).toBe(receiptLabel(key.toUpperCase().replace("0X", "0x")));
    // The orderId must NOT matter: a different orderId inside the same ledger row cannot change the label.
    const [row] = buildLedger([{ orderKey: key, orderId, payer, amount: 1n, hash: key, block: 1n }], [], []);
    expect(receiptLabel(row.orderKey)).toBe(receiptLabel(key));
    expect(receiptLabel(key)).not.toBe(receiptLabel(orderId));
  });

  it("the CSV carries the full receipt ID and the same short ID", () => {
    const payer = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
    const orderId = ("0x" + "12".repeat(32)) as `0x${string}`;
    const key = computeOrderKey(payer, orderId);
    const orders = buildLedger([{ orderKey: key, orderId, payer, amount: 1n, hash: key, block: 1n }], [], []);
    const row = toCsv(orders, new Map()).trim().split("\r\n")[1].split(",");
    expect(row[0]).toBe(key);
    expect(row[1]).toBe(receiptLabel(key));
  });

  it("every page shows the short ID through <ReceiptId> / receiptLabel with an orderKey, and nothing derives it from an orderId", () => {
    expect(files.some((f) => read(f).includes("orderLabel"))).toBe(false); // the old orderId-based helper is gone
    const users = files.filter((f) => /<ReceiptId\b/.test(read(f))).map((f) => f.replace(SRC, ""));
    // checkout, receipt, merchant orders table, review queue + decision log
    expect(users.sort()).toEqual(
      expect.arrayContaining(["app/checkout/[sku]/CheckoutClient.tsx", "app/merchant/AuditPanel.tsx", "app/merchant/MerchantClient.tsx", "app/receipt/[orderKey]/ReceiptClient.tsx"]),
    );
    for (const f of files) {
      for (const m of read(f).matchAll(/<ReceiptId orderKey=\{([^}]+)\}/g)) {
        expect(m[1], `${f}: ReceiptId must be given an order key`).toMatch(/orderKey|computeOrderKey\(/);
        expect(m[1], `${f}: never an orderId`).not.toMatch(/orderId\b(?!\))/);
      }
    }
  });

  it("the full receipt ID is on hover", () => {
    expect(read(join(SRC, "components/ReceiptId.tsx"))).toMatch(/title=\{`Receipt ID \$\{orderKey\}`\}/);
  });
});
