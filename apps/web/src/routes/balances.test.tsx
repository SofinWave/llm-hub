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
  return renderApp("/app/admin/balances", {
    "GET /api/admin/account/usage": () => json<Account>(a),
  });
}

const openDetails = async (name: string) => {
  await userEvent.click(
    await screen.findByRole("button", { name: `Details of ${name}` }),
  );
  return within(await screen.findByRole("dialog", { name }));
};

describe("Balances & limits screen", () => {
  it("renders one card per provider with windows and model breakdown", async () => {
    setup(account);
    const card = await screen.findByRole("article", { name: "claude-main" });
    expect(within(card).getByText("Max")).toBeInTheDocument();
    expect(
      within(card).getByText(/used of 5h, resets in 2h 30m/),
    ).toBeVisible();
    expect(within(card).getByText("63.5%")).toBeInTheDocument();
    expect(within(card).getByText("$42.50")).toBeInTheDocument();
    expect(screen.getAllByRole("article")).toHaveLength(2);
    const details = await openDetails("claude-main");
    expect(
      details.getByRole("row", { name: "claude-opus 20.0K 5 $3.10" }),
    ).toBeInTheDocument();
    expect(details.getByText("635 / 1.0K")).toBeInTheDocument();
  });

  it("shows a provider's error and unsupported state", async () => {
    setup(account);
    const broken = await screen.findByRole("article", { name: "zai-broken" });
    expect(within(broken).getByText(/401 from upstream/)).toBeInTheDocument();
    expect(screen.getByText("No figures from: plain")).toBeInTheDocument();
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
    expect(sparse.getByText("130%")).toBeInTheDocument();
    expect(
      sparse.getByRole("progressbar", { name: "Weekly usage" }),
    ).toHaveAttribute("aria-valuenow", "100");
    expect(sparse.queryByText(/resets in/)).not.toBeInTheDocument();

    expect(screen.getByText("No figures from: idle")).toBeInTheDocument();
    expect(screen.getByRole("article", { name: "mute" })).toHaveTextContent(
      "Failed to fetch usage data: no details",
    );

    const details = await openDetails("sparse");
    expect(details.getByText("Opus")).toBeInTheDocument();
    expect(details.getByText("12.3K")).toBeInTheDocument();
    expect(details.getByText("$0.00")).toBeInTheDocument();
  });

  it("says why it failed, retries and refreshes", async () => {
    const user = userEvent.setup();
    let up = false;
    let calls = 0;
    renderApp("/app/admin/balances", {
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

  const usd = (amount: number) => ({ currency: "USD", amount });

  const withBilling = (billing: Schemas["AccountBillingDto"]): Account => ({
    providers: [
      {
        provider: "di",
        status: "available",
        windows: [],
        billing,
        monthly_cost_usd: 15,
      },
    ],
  });

  it("sets the provider's bill against what went through the hub", async () => {
    setup(
      withBilling({
        balances: [usd(4.74)],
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
    expect(card.getByText("$4.74")).toBeInTheDocument();
    expect(card.getByText("$6.25")).toBeInTheDocument();
    expect(card.getByText("Billed this month")).toBeInTheDocument();
    expect(card.getByText(/Lasts about 9 days/)).toBeInTheDocument();
    expect(card.queryByText("Through hub, 30 days")).toBeNull();
    const details = await openDetails("di");
    for (const text of ["$100.00", "$6.50", "-$0.25"])
      expect(details.getByText(text)).toBeInTheDocument();
    expect(
      details.getByRole("row", { name: "Qwen/Qwen3 $4.10 $4.05" }),
    ).toBeInTheDocument();
    expect(
      details.getByRole("row", { name: "elsewhere $2.15 -" }),
    ).toBeInTheDocument();
  });

  it("says which permission the key lacks and still shows the balance", async () => {
    setup(
      withBilling({
        balances: [usd(-1.5)],
        missing_permission: "billing:read",
        suspend_reason: "balance",
      }),
    );
    const card = within(await screen.findByRole("article", { name: "di" }));
    expect(card.getByText("-$1.50")).toBeInTheDocument();
    expect(card.getByRole("alert")).toHaveTextContent("balance");
    expect(card.queryByText("Billed this month")).toBeNull();
    const details = await openDetails("di");
    expect(details.getByText("billing:read")).toBeInTheDocument();
  });

  it("puts accounts that need attention first and names them", async () => {
    const plan = (provider: string, used_pct: number) => ({
      provider,
      status: "available" as const,
      windows: [{ label: "5h", used_pct, sub_items: [] }],
    });
    setup({
      providers: [
        plan("a-fine", 10),
        plan("b-low", 85),
        { provider: "c-broken", status: "error", windows: [] },
      ],
    });
    expect(
      await screen.findByText("Needs attention: c-broken, b-low"),
    ).toBeInTheDocument();
    expect(
      screen.getAllByRole("article").map((a) => a.getAttribute("aria-label")),
    ).toEqual(["c-broken", "b-low", "a-fine"]);
    expect(
      within(screen.getByRole("article", { name: "b-low" })).getByText(
        "Running low",
      ),
    ).toBeInTheDocument();
  });

  it("shows a balance in its own currency", async () => {
    setup(
      withBilling({
        balances: [{ currency: "CNY", amount: 110, granted: 10 }],
      }),
    );
    const card = within(await screen.findByRole("article", { name: "di" }));
    expect(card.getByText("CN¥110.00")).toBeInTheDocument();
    expect(card.getByText(/CN¥10.00 of it granted/)).toBeInTheDocument();
    expect(card.queryByText(/Lasts about/)).toBeNull();
  });
});
