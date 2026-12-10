// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PAYER = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC";
const state = vi.hoisted(() => ({ account: { address: undefined as string | undefined, isConnected: false }, balance: undefined as bigint | undefined, add: undefined as undefined | { label: string; onClick: () => void } }));
vi.mock("wagmi", () => ({ useAccount: () => state.account }));
vi.mock("@/components/useToken", () => ({
  useToken: () => ({ symbol: "tUSD8", decimals: 6 }),
  useTokenBalance: () => ({ data: state.balance }),
  useAddTokenAction: () => state.add,
}));

import { RefundedBalance } from "./RefundedBalance";

let container: HTMLDivElement; let root: Root;
const render = async () => act(async () => { root.render(<RefundedBalance payer={PAYER} />); });
beforeEach(() => { container = document.createElement("div"); document.body.appendChild(container); root = createRoot(container); state.account = { address: PAYER, isConnected: true }; state.balance = 10_450_000n; state.add = { label: "Add tUSD8 to wallet", onClick: vi.fn() }; });
afterEach(() => { act(() => root.unmount()); document.body.innerHTML = ""; });

describe("receipt: balance after a refund", () => {
  it("shows 'Your balance is now X tUSD8' to the wallet that paid", async () => {
    await render();
    expect(container.textContent).toContain("Your balance is now 10.45 tUSD8");
  });

  it("offers 'Add tUSD8 to wallet' and runs the shared add-token action when pressed", async () => {
    await render();
    const btn = Array.from(container.querySelectorAll("button")).find((b) => b.textContent === "Add tUSD8 to wallet")!;
    expect(btn).toBeTruthy();
    await act(async () => { btn.click(); });
    expect(state.add!.onClick).toHaveBeenCalledTimes(1);
  });

  it("shows nothing to a different wallet (even in another letter case it matches only the payer)", async () => {
    state.account = { address: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8", isConnected: true };
    await render();
    expect(container.textContent).toBe("");
    state.account = { address: PAYER.toLowerCase(), isConnected: true };
    await render();
    expect(container.textContent).toContain("Your balance is now");
  });

  it("shows nothing when no wallet is connected", async () => {
    state.account = { address: undefined, isConnected: false };
    await render();
    expect(container.textContent).toBe("");
  });

  it("while the balance loads it keeps a placeholder instead of a wrong number", async () => {
    state.balance = undefined;
    await render();
    expect(container.querySelector(".skeleton")).toBeTruthy();
    expect(container.textContent).not.toMatch(/\d+\.\d\d tUSD8 tUSD8/);
  });

  it("hides the add button when the wallet is not on the app's network (the action is not available)", async () => {
    state.add = undefined;
    await render();
    expect(Array.from(container.querySelectorAll("button"))).toHaveLength(0);
    expect(container.textContent).toContain("Your balance is now");
  });
});
