import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { components } from "@/api/schema";
import { json } from "@/test/fakeFetch";
import { renderApp } from "@/test/renderApp";

type Summary = components["schemas"]["UsageSummaryResponse"];

const base = {
  cache_creation_tokens: 0,
  cache_read_tokens: 0,
};
const summary: Summary = {
  from_ms: 0,
  to_ms: 1,
  daily: [
    {
      ...base,
      date: "2026-12-10",
      input_tokens: 1000,
      output_tokens: 500,
      cost_usd: 1.5,
      requests: 4,
    },
    {
      ...base,
      date: "2026-12-11",
      input_tokens: 2000,
      output_tokens: 700,
      cost_usd: 2.25,
      requests: 6,
    },
  ],
  models: [
    {
      ...base,
      model: "cheap-big",
      provider: "zai",
      input_tokens: 900_000,
      output_tokens: 100_000,
      cost_usd: 0.5,
      requests: 3,
    },
    {
      ...base,
      model: "pricey-small",
      provider: "anthropic",
      input_tokens: 1000,
      output_tokens: 500,
      cost_usd: 9.99,
      requests: 7,
    },
  ],
};

function setup(body: Summary) {
  const queries: URLSearchParams[] = [];
  const view = renderApp("/app/admin/usage", {
    "GET /api/admin/users": () => json([]),
    "GET /api/admin/usage/summary": (req) => {
      queries.push(new URL(req.url).searchParams);
      return json<Summary>(body);
    },
  });
  return { queries, user: userEvent.setup(), ...view };
}

const modelOrder = () =>
  screen
    .getAllByRole("row")
    .slice(1)
    .map((r) => within(r).getAllByRole("cell")[0].textContent);

describe("Usage screen", () => {
  it("renders totals, the daily chart and the model table", async () => {
    const { queries } = setup(summary);
    expect(await screen.findByTestId("daily-chart")).toBeInTheDocument();
    expect(screen.getByText("$3.75")).toBeInTheDocument();
    expect(screen.getByText("10")).toBeInTheDocument();
    expect(queries[0].get("from")).toMatch(/^\d+$/);
    expect(queries[0].get("to")).toMatch(/^\d+$/);
  });

  it("leads to what the providers charge", async () => {
    setup(summary);
    await screen.findByTestId("daily-chart");
    const main = within(screen.getByRole("main"));
    expect(
      main.getByRole("link", { name: "Balances & limits" }),
    ).toHaveAttribute("href", "/app/admin/balances");
  });

  it("sorts models by cost (default) and by tokens", async () => {
    const { user } = setup(summary);
    await screen.findByText("pricey-small");
    expect(modelOrder()).toEqual(["pricey-small", "cheap-big"]);

    await user.click(screen.getByRole("button", { name: /Tokens/ }));
    expect(modelOrder()).toEqual(["cheap-big", "pricey-small"]);

    await user.click(screen.getByRole("button", { name: /Cost/ }));
    expect(modelOrder()).toEqual(["pricey-small", "cheap-big"]);
    await user.click(screen.getByRole("button", { name: /Cost/ }));
    expect(modelOrder()).toEqual(["cheap-big", "pricey-small"]);
  });

  it("refetches with a new window when the range changes", async () => {
    const { queries, user } = setup(summary);
    await screen.findByTestId("daily-chart");
    await user.click(screen.getByRole("radio", { name: "All" }));
    expect(screen.getByRole("radio", { name: "All" })).toBeChecked();
    await screen.findByTestId("daily-chart");
    expect(queries.at(-1)?.get("from")).toBe("0");
  });

  it("shows an empty state without usage", async () => {
    setup({ ...summary, daily: [], models: [] });
    expect(
      await screen.findByText(/No usage in this range/),
    ).toBeInTheDocument();
  });

  it("asks for whole local days", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 11, 23, 15, 30) });
    try {
      const { queries, user } = setup(summary);
      await screen.findByTestId("daily-chart");
      const window = () =>
        ["from", "to"].map((k) => Number(queries.at(-1)?.get(k)));
      const to = new Date(2026, 11, 24).getTime() - 1;
      expect(window()).toEqual([new Date(2026, 11, 23).getTime(), to]);
      await user.click(screen.getByRole("radio", { name: "7 days" }));
      await waitFor(() =>
        expect(window()).toEqual([new Date(2026, 11, 17).getTime(), to]),
      );
      await user.click(screen.getByRole("radio", { name: "30 days" }));
      await waitFor(() =>
        expect(window()).toEqual([new Date(2026, 10, 24).getTime(), to]),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("recovers from a failure and refreshes on demand", async () => {
    const user = userEvent.setup();
    let calls = 0;
    renderApp("/app/admin/usage", {
      "GET /api/admin/users": () => json([]),
      "GET /api/admin/usage/summary": () => {
        calls += 1;
        return calls === 1
          ? json(
              {
                error: {
                  type: "permission_error",
                  message: "needs usage.read",
                },
              },
              { status: 403 },
            )
          : json<Summary>({
              ...summary,
              daily: [{ ...summary.daily[0], cost_usd: calls }],
            });
      },
    });
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "needs usage.read",
    );
    expect(screen.queryByTestId("daily-chart")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect((await screen.findAllByText("$2.00"))[0]).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Refresh" }));
    expect((await screen.findAllByText("$3.00"))[0]).toBeInTheDocument();
  });

  it("labels the chart in dollars and shows a day's cost on hover", async () => {
    // Without it the chart draws at its initial size instead of jsdom's 0x0.
    vi.stubGlobal("ResizeObserver", undefined);
    setup(summary);
    const chart = await screen.findByTestId("daily-chart");
    expect(await within(chart).findByText("$2.40")).toBeInTheDocument();
    fireEvent.mouseMove(
      chart.querySelector(".recharts-wrapper") as HTMLElement,
      { clientX: 200, clientY: 100 },
    );
    const tip = await within(chart).findByText("$1.50", {
      selector: ".recharts-tooltip-item-value",
    });
    expect(tip.closest(".recharts-default-tooltip")).toHaveTextContent(
      "2026-12-10",
    );
  });

  it("asks for the new day when refreshed after midnight", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 11, 23, 23, 59) });
    try {
      const { queries, user } = setup(summary);
      await screen.findByTestId("daily-chart");
      vi.setSystemTime(new Date(2026, 11, 24, 0, 1));
      await user.click(screen.getByRole("button", { name: "Refresh" }));
      await waitFor(() =>
        expect(
          ["from", "to"].map((k) => Number(queries.at(-1)?.get(k))),
        ).toEqual([
          new Date(2026, 11, 24).getTime(),
          new Date(2026, 11, 25).getTime() - 1,
        ]),
      );
      const settled = queries.length;
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(queries).toHaveLength(settled);
    } finally {
      vi.useRealTimers();
    }
  });
});
