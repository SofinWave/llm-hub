import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { components } from "@/api/schema";
import { json } from "@/test/fakeFetch";
import { renderApp } from "@/test/renderApp";

type Schemas = components["schemas"];
type Account = Schemas["AccountUsageResponse"];

const account: Account = {
  providers: [
    {
      provider: "claude-main",
      status: "available",
      plan: "max",
      monthly_cost_usd: 42.5,
      windows: [
        {
          label: "5h",
          used_pct: 63.5,
          used: 635,
          limit: 1000,
          resets_at_ms: Date.now() + 9_030_000,
          sub_items: [],
        },
        {
          label: "Balance",
          used_pct: 0,
          is_balance_info: true,
          sub_items: [{ label: "CNY 12.00", used: 0 }],
        },
      ],
      model_usage: {
        period_start_ms: 0,
        period_end_ms: 1,
        total_calls: 12,
        total_tokens: 34_000,
        model_breakdown: [
          { model: "claude-opus", calls: 5, tokens: 20_000, cost_usd: 3.1 },
          { model: "claude-haiku", calls: 7, tokens: 14_000, cost_usd: 0.4 },
        ],
      },
    },
    {
      provider: "zai-broken",
      status: "error",
      error_message: "401 from upstream",
      windows: [],
    },
    { provider: "plain", status: "not_supported", windows: [] },
  ],
};

function setup(a: Account) {
  return renderApp("/admin/balances", {
    "GET /api/admin/account/usage": () => json<Account>(a),
  });
}

describe("Balances & limits screen", () => {
  it("renders one card per provider with windows and model breakdown", async () => {
    setup(account);
    const card = await screen.findByRole("article", { name: "claude-main" });
    expect(within(card).getByText("Max")).toBeInTheDocument();
    expect(within(card).getByText("5h")).toBeInTheDocument();
    expect(within(card).getByText("63.5%")).toBeInTheDocument();
    expect(within(card).getByText(/resets in 2h 30m/)).toBeInTheDocument();
    expect(within(card).getByText("$42.50")).toBeInTheDocument();
    expect(within(card).getByText("CNY 12.00")).toBeInTheDocument();
    expect(within(card).getByText("claude-opus")).toBeInTheDocument();
    expect(within(card).getByText("20.0K")).toBeInTheDocument();
    expect(within(card).getByText("$3.10")).toBeInTheDocument();
    expect(screen.getAllByRole("article")).toHaveLength(3);
  });

  it("shows a provider's error and unsupported state", async () => {
    setup(account);
    const broken = await screen.findByRole("article", { name: "zai-broken" });
    expect(within(broken).getByText(/401 from upstream/)).toBeInTheDocument();
    const plain = screen.getByRole("article", { name: "plain" });
    expect(within(plain).getByText(/No account usage/)).toBeInTheDocument();
  });

  it("shows empty states", async () => {
    setup({ providers: [] });
    expect(
      await screen.findByText(/No providers with account usage/),
    ).toBeInTheDocument();
  });

  it("shows sparse data without inventing numbers", async () => {
    setup({
      providers: [
        {
          provider: "sparse",
          status: "available",
          windows: [
            {
              label: "Weekly",
              used_pct: 130,
              sub_items: [{ label: "Opus", used: 12_300 }],
            },
          ],
          model_usage: {
            period_start_ms: 0,
            period_end_ms: 1,
            total_calls: 2,
            total_tokens: 50,
            model_breakdown: [{ model: "m-1", calls: 2, tokens: 50 }],
          },
        },
        {
          provider: "idle",
          status: "available",
          windows: [],
          model_usage: {
            period_start_ms: 0,
            period_end_ms: 1,
            total_calls: 0,
            total_tokens: 0,
          },
        },
        { provider: "mute", status: "error", windows: [] },
      ],
    });
    const sparse = within(
      await screen.findByRole("article", { name: "sparse" }),
    );
    expect(sparse.getByText("130.0%")).toBeInTheDocument();
    expect(
      sparse.getByRole("progressbar", { name: "Weekly usage" }),
    ).toHaveAttribute("aria-valuenow", "100");
    expect(sparse.queryByText(/resets in/)).not.toBeInTheDocument();
    expect(sparse.getByText("Opus: 12.3K")).toBeInTheDocument();
    expect(sparse.getByText("$0.00")).toBeInTheDocument();

    const idle = within(screen.getByRole("article", { name: "idle" }));
    expect(idle.queryByText("Proxy log (estimated)")).not.toBeInTheDocument();
    expect(screen.getByRole("article", { name: "mute" })).toHaveTextContent(
      "Failed to fetch usage data: no details",
    );
  });

  it("says why it failed, retries and refreshes", async () => {
    const user = userEvent.setup();
    let up = false;
    let calls = 0;
    renderApp("/admin/balances", {
      "GET /api/admin/account/usage": () => {
        calls += 1;
        return up
          ? json(account)
          : json(
              {
                error: {
                  type: "permission_error",
                  message: "needs usage.read_all",
                },
              },
              { status: 403 },
            );
      },
    });
    expect(await screen.findByText("needs usage.read_all")).toBeVisible();
    up = true;
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(
      await screen.findByRole("article", { name: "claude-main" }),
    ).toBeInTheDocument();
    const before = calls;
    await user.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(calls).toBe(before + 1));
  });

  const withBilling = (billing: Schemas["AccountBillingDto"]): Account => ({
    providers: [{ provider: "di", status: "available", windows: [], billing }],
  });

  it("sets the provider's bill against what went through the hub", async () => {
    setup(
      withBilling({
        balance_usd: 4.74,
        spend_limit_usd: 100,
        period: {
          from_ms: 0,
          billed_usd: 6.25,
          hub_usd: 6.5,
          models: [
            { model: "Qwen/Qwen3", billed_usd: 4.1, hub_usd: 4.05 },
            { model: "elsewhere", billed_usd: 2.15 },
          ],
        },
      }),
    );
    const card = within(await screen.findByRole("article", { name: "di" }));
    for (const text of ["$4.74", "$100.00", "$6.25", "$6.50", "-$0.25"])
      expect(card.getByText(text)).toBeInTheDocument();
    expect(
      card.getByRole("row", { name: "Qwen/Qwen3 $4.10 $4.05" }),
    ).toBeInTheDocument();
    expect(
      card.getByRole("row", { name: "elsewhere $2.15 -" }),
    ).toBeInTheDocument();
  });

  it("says which permission the key lacks and still shows the balance", async () => {
    setup(
      withBilling({
        balance_usd: -1.5,
        missing_permission: "billing:read",
        suspend_reason: "balance",
      }),
    );
    const card = within(await screen.findByRole("article", { name: "di" }));
    expect(card.getByText("-$1.50")).toBeInTheDocument();
    expect(card.getByText("billing:read")).toBeInTheDocument();
    expect(card.getByRole("alert")).toHaveTextContent("balance");
    expect(card.queryByText("Billed this month")).toBeNull();
  });
});
