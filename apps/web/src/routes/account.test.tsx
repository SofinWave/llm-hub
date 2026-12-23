import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { components } from "@/api/schema";
import { json } from "@/test/fakeFetch";
import { renderApp } from "@/test/renderApp";

type Schemas = components["schemas"];
type Account = Schemas["AccountUsageResponse"];
type Quotas = Schemas["QuotaStatusListDto"];

const metric = (
  over: Partial<Schemas["QuotaMetricDto"]> = {},
): Schemas["QuotaMetricDto"] => ({
  used: 0,
  pct: 0,
  state: "unconfigured",
  ...over,
});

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

const quotas: Quotas = {
  quotas: [
    {
      provider: "claude-main",
      window: "rolling:5h",
      window_resets_in_ms: 3_600_000,
      requests: metric({ used: 90, max: 100, pct: 90, state: "warn" }),
      input_tokens: metric({ used: 10, max: 100, pct: 10, state: "ok" }),
      output_tokens: metric({
        used: 120,
        max: 100,
        pct: 120,
        state: "rejecting",
      }),
    },
  ],
};

function setup(a: Account, q: Quotas) {
  return renderApp("/admin/account", {
    "GET /api/admin/account/usage": () => json<Account>(a),
    "GET /api/admin/quota/status": () => json<Quotas>(q),
  });
}

describe("Account screen", () => {
  it("renders one card per provider with windows and model breakdown", async () => {
    setup(account, quotas);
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
    setup(account, quotas);
    const broken = await screen.findByRole("article", { name: "zai-broken" });
    expect(within(broken).getByText(/401 from upstream/)).toBeInTheDocument();
    const plain = screen.getByRole("article", { name: "plain" });
    expect(within(plain).getByText(/No account usage/)).toBeInTheDocument();
  });

  it("shows quota metrics with warn and exceeded states", async () => {
    setup(account, quotas);
    const row = await screen.findByRole("group", {
      name: "claude-main rolling:5h",
    });
    expect(within(row).getByText("Warning")).toBeInTheDocument();
    expect(within(row).getByText("Exceeded")).toBeInTheDocument();
    expect(within(row).getByText("OK")).toBeInTheDocument();
    expect(within(row).getByText("90 / 100")).toBeInTheDocument();
    expect(within(row).getByText(/resets in 1h 0m/)).toBeInTheDocument();
  });

  it("shows empty states", async () => {
    setup({ providers: [] }, { quotas: [] });
    expect(
      await screen.findByText(/No providers with account usage/),
    ).toBeInTheDocument();
    expect(screen.getByText(/No quota rules configured/)).toBeInTheDocument();
  });

  it("shows sparse data without inventing numbers", async () => {
    setup(
      {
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
      },
      {
        quotas: [
          {
            ...quotas.quotas[0],
            requests: metric(),
            input_tokens: metric({ used: 7, state: "ok" }),
          },
        ],
      },
    );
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
    const quota = within(
      await screen.findByRole("group", { name: "claude-main rolling:5h" }),
    );
    expect(quota.getByText("No limit")).toBeInTheDocument();
    expect(quota.getByText("7 / -")).toBeInTheDocument();
  });

  it("retries each part on its own and refreshes both", async () => {
    const user = userEvent.setup();
    let up = false;
    const calls = { usage: 0, quota: 0 };
    const forbidden = (message: string) =>
      json({ error: { type: "permission_error", message } }, { status: 403 });
    renderApp("/admin/account", {
      "GET /api/admin/account/usage": () => {
        calls.usage += 1;
        return up ? json(account) : forbidden("needs usage.read_all");
      },
      "GET /api/admin/quota/status": () => {
        calls.quota += 1;
        return up ? json(quotas) : forbidden("no quota for you");
      },
    });
    expect(await screen.findByText("needs usage.read_all")).toBeVisible();
    expect(await screen.findByText("no quota for you")).toBeVisible();
    up = true;
    const [usageRetry, quotaRetry] = screen.getAllByRole("button", {
      name: "Retry",
    });
    await user.click(usageRetry);
    expect(
      await screen.findByRole("article", { name: "claude-main" }),
    ).toBeInTheDocument();
    expect(screen.getByText("no quota for you")).toBeInTheDocument();
    await user.click(quotaRetry);
    expect(
      await screen.findByRole("group", { name: "claude-main rolling:5h" }),
    ).toBeInTheDocument();

    const before = { ...calls };
    await user.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() =>
      expect(calls).toEqual({
        usage: before.usage + 1,
        quota: before.quota + 1,
      }),
    );
  });
});
