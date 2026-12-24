import { describe, expect, it } from "vitest";
import {
  type Balance,
  daysLeft,
  level,
  type ProviderUsage,
} from "./balancesModel";

const account = (
  balances: Balance[],
  patch: Partial<ProviderUsage> = {},
): ProviderUsage => ({
  provider: "p",
  status: "available",
  windows: [],
  billing: { balances },
  ...patch,
});
const usd = (amount: number) => ({ currency: "USD", amount });
const cny = (amount: number) => ({ currency: "CNY", amount });
const used = (used_pct: number) =>
  account([], { windows: [{ label: "5h", used_pct, sub_items: [] }] });

describe("level", () => {
  it.each([
    [used(79.9), "ok"],
    [used(80), "low"],
    [used(100), "empty"],
    [account([usd(5)]), "ok"],
    [account([usd(4.99)]), "low"],
    [account([usd(0)]), "empty"],
    [account([cny(20)]), "low"],
    [account([cny(35)]), "ok"],
    [account([cny(0), usd(50)]), "ok"],
    [account([{ currency: "EUR", amount: 1 }]), "ok"],
    [account([usd(60)], { monthly_cost_usd: 300 }), "low"],
    [account([usd(70)], { monthly_cost_usd: 300 }), "ok"],
    [account([usd(50)], { status: "error" }), "error"],
    [
      account([], {
        billing: { balances: [usd(50)], suspend_reason: "limit" },
      }),
      "suspended",
    ],
  ] as const)("%o is %s", (p, expected) => {
    expect(level(p)).toBe(expected);
  });
});

describe("daysLeft", () => {
  it("divides the balance by the last 30 days' pace", () => {
    expect(daysLeft(account([usd(4.74)], { monthly_cost_usd: 15 }))).toBe(9);
  });

  it("does not guess", () => {
    expect(daysLeft(account([usd(5)]))).toBeNull();
    expect(daysLeft(account([usd(500)], { monthly_cost_usd: 1 }))).toBeNull();
    expect(daysLeft(account([cny(50)], { monthly_cost_usd: 15 }))).toBeNull();
    expect(
      daysLeft(account([usd(5), cny(5)], { monthly_cost_usd: 15 })),
    ).toBeNull();
  });
});
