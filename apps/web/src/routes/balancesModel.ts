import type { components } from "@/api/schema";

type Schemas = components["schemas"];
export type ProviderUsage = Schemas["ProviderAccountUsageDto"];
export type Balance = Schemas["AccountBalanceDto"];

/** When an account counts as running low. */
export const LOW_WINDOW_PCT = 80;
export const LOW_DAYS = 7;
/** About 5 USD, in each currency a provider answers in. */
const LOW_BALANCE: Record<string, number> = { USD: 5, CNY: 35 };

/** Most urgent first; the page is sorted in this order. */
export const LEVELS = ["error", "suspended", "empty", "low", "ok"] as const;
export type Level = (typeof LEVELS)[number];

/**
 * Days the balance lasts at the pace of the last 30 days through the hub.
 * Null without a USD balance or spending, or beyond a year, where the pace
 * says little.
 */
export function daysLeft(p: ProviderUsage): number | null {
  const [balance, ...others] = p.billing?.balances ?? [];
  const perDay = (p.monthly_cost_usd ?? 0) / 30;
  if (others.length > 0 || balance?.currency !== "USD") return null;
  if (balance.amount <= 0 || perDay <= 0) return null;
  const days = Math.floor(balance.amount / perDay);
  return days > 365 ? null : days;
}

export function level(p: ProviderUsage): Level {
  if (p.status === "error") return "error";
  if (p.billing?.suspend_reason) return "suspended";
  const used = Math.max(0, ...p.windows.map((w) => w.used_pct));
  const balances = p.billing?.balances ?? [];
  // Any currency with money left keeps the account going.
  const every = (test: (b: Balance) => boolean) =>
    balances.length > 0 && balances.every(test);
  if (used >= 100 || every((b) => b.amount <= 0)) return "empty";
  const days = daysLeft(p);
  if (
    used >= LOW_WINDOW_PCT ||
    every((b) => b.amount < (LOW_BALANCE[b.currency] ?? 0)) ||
    (days != null && days < LOW_DAYS)
  )
    return "low";
  return "ok";
}

/** Whether the provider itself told us anything worth a card. */
export function hasData(p: ProviderUsage): boolean {
  if (p.status === "error") return true;
  const b = p.billing;
  return (
    p.status === "available" &&
    (p.windows.length > 0 ||
      (b != null &&
        (b.balances.length > 0 ||
          b.period != null ||
          b.suspend_reason != null)))
  );
}

export function byUrgency(a: ProviderUsage, b: ProviderUsage): number {
  return (
    LEVELS.indexOf(level(a)) - LEVELS.indexOf(level(b)) ||
    a.provider.localeCompare(b.provider)
  );
}
