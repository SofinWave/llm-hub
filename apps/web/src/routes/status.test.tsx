import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { components } from "@/api/schema";
import { json } from "@/test/fakeFetch";
import { renderApp } from "@/test/renderApp";

type StatusResponse = components["schemas"]["StatusResponse"];
type UsageSummaryResponse = components["schemas"]["UsageSummaryResponse"];
type RecentRequestsResponse = components["schemas"]["RecentRequestsResponse"];

const status: StatusResponse = {
  started_at_ms: 1_765_000_000_000,
  uptime_seconds: 3725,
  total_requests: 42,
  requests_by_status: { completed: 40, errored: 2 },
  requests_by_provider: { anthropic: 30, zai: 12 },
  translations_completed: 3,
  translations_failed: 1,
  translation_directions: { "anthropic→openai": 4 },
  affinity: { enabled: true, headers: ["x-session-id"] },
};

const emptyUsage: UsageSummaryResponse = {
  from_ms: 0,
  to_ms: 0,
  daily: [],
  models: [],
};

const populatedUsage: UsageSummaryResponse = {
  from_ms: 0,
  to_ms: 0,
  daily: [
    {
      date: "2026-12-20",
      requests: 15,
      input_tokens: 1000,
      output_tokens: 500,
      cache_read_tokens: 0,
      cache_creation_tokens: 0,
      cost_usd: 1.25,
    },
    {
      date: "2026-12-21",
      requests: 27,
      input_tokens: 2000,
      output_tokens: 1000,
      cache_read_tokens: 0,
      cache_creation_tokens: 0,
      cost_usd: 2.5,
    },
  ],
  models: [],
};

const emptyRecent: RecentRequestsResponse = {
  items: [],
  total_count: 0,
};

const populatedRecent: RecentRequestsResponse = {
  total_count: 2,
  items: [
    {
      id: "req-1",
      started_at_ms: 1_765_000_010_000,
      provider: "anthropic",
      model: "claude-sonnet",
      upstream_model: "claude-3-7-sonnet",
      status: "completed",
      input_tokens: 1200,
      output_tokens: 300,
      cost_usd: 0.04,
    },
    {
      id: "req-2",
      started_at_ms: 1_765_000_005_000,
      provider: "zai",
      model: "glm-4",
      status: "errored",
      error_message: "upstream timeout",
    },
  ],
};

function baseRoutes(overrides: Partial<Record<string, () => Response>> = {}) {
  return {
    "GET /api/admin/status": () => json<StatusResponse>(status),
    "GET /api/admin/usage/summary": () =>
      json<UsageSummaryResponse>(emptyUsage),
    "GET /api/admin/requests/recent": () =>
      json<RecentRequestsResponse>(emptyRecent),
    ...overrides,
  };
}

describe("Status screen", () => {
  it("renders uptime and total requests", async () => {
    renderApp("/app/admin/status", baseRoutes());

    expect(await screen.findByText("1h 2m")).toBeInTheDocument();
    expect(screen.getAllByText("42").length).toBeGreaterThanOrEqual(1);
  });

  it("shows operational health, derived rates, shares, and affinity details", async () => {
    renderApp(
      "/app/admin/status",
      baseRoutes({
        "GET /api/admin/status": () =>
          json<StatusResponse>({ ...status, managed_by_container: true }),
      }),
    );

    expect(await screen.findByText("Operational")).toBeInTheDocument();
    expect(screen.getAllByText("95.2%").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText("71.4%")).toBeInTheDocument();
    expect(screen.getByText("28.6%")).toBeInTheDocument();
    expect(screen.getByText("1 failed (25.0%)")).toBeInTheDocument();
    expect(screen.getByText("Docker container")).toBeInTheDocument();
    expect(screen.getByText("x-session-id")).toBeInTheDocument();
    expect(screen.getByText("openai")).toBeInTheDocument();
  });

  it("marks status as degraded when error rate is high", async () => {
    renderApp(
      "/app/admin/status",
      baseRoutes({
        "GET /api/admin/status": () =>
          json<StatusResponse>({
            ...status,
            total_requests: 20,
            requests_by_status: { completed: 15, errored: 5 },
          }),
      }),
    );

    expect(await screen.findByText("Degraded")).toBeInTheDocument();
    expect(screen.getByText("25.0% request error rate")).toBeInTheDocument();
  });

  it("renders 7-day traffic chart and recent activity rows", async () => {
    const user = userEvent.setup();
    renderApp(
      "/app/admin/status",
      baseRoutes({
        "GET /api/admin/usage/summary": () =>
          json<UsageSummaryResponse>(populatedUsage),
        "GET /api/admin/requests/recent": () =>
          json<RecentRequestsResponse>(populatedRecent),
      }),
    );

    expect(
      await screen.findByTestId("status-traffic-chart"),
    ).toBeInTheDocument();
    expect(
      screen.getByText("42 requests · 4.5K tokens · $3.75"),
    ).toBeInTheDocument();

    const costToggle = screen.getByRole("radio", { name: "Cost" });
    await user.click(costToggle);
    expect(costToggle).toHaveAttribute("data-state", "on");

    expect(
      screen.getByText("claude-sonnet → claude-3-7-sonnet"),
    ).toBeInTheDocument();
    expect(screen.getByText("1.5K")).toBeInTheDocument();
    expect(screen.getByText("$0.04")).toBeInTheDocument();
    expect(screen.getByText("upstream timeout")).toBeInTheDocument();
  });

  it("renders clean empty states when no requests exist yet", async () => {
    renderApp(
      "/app/admin/status",
      baseRoutes({
        "GET /api/admin/status": () =>
          json<StatusResponse>({
            ...status,
            total_requests: 0,
            requests_by_status: {},
            requests_by_provider: {},
            translations_completed: 0,
            translations_failed: 0,
            translation_directions: {},
            affinity: { enabled: false, headers: [] },
          }),
      }),
    );

    expect(await screen.findByText("—")).toBeInTheDocument();
    expect(screen.getByText("No requests recorded yet.")).toBeInTheDocument();
    expect(
      screen.getByText("No provider traffic recorded yet."),
    ).toBeInTheDocument();
    expect(
      screen.getByText("No cross-format translations yet."),
    ).toBeInTheDocument();
    expect(
      screen.getByText("No usage recorded in the last 7 days."),
    ).toBeInTheDocument();
    expect(screen.getByText("No recent requests yet.")).toBeInTheDocument();
    expect(screen.getByText("Disabled")).toBeInTheDocument();
  });

  it("toggles live polling and supports manual refresh across panels", async () => {
    const user = userEvent.setup();
    const statusHandler = vi.fn(() => json<StatusResponse>(status));
    const usageHandler = vi.fn(() => json<UsageSummaryResponse>(emptyUsage));
    const recentHandler = vi.fn(() =>
      json<RecentRequestsResponse>(emptyRecent),
    );
    renderApp("/app/admin/status", {
      "GET /api/admin/status": statusHandler,
      "GET /api/admin/usage/summary": usageHandler,
      "GET /api/admin/requests/recent": recentHandler,
    });

    expect(await screen.findByText("1h 2m")).toBeInTheDocument();
    const statusCalls = statusHandler.mock.calls.length;
    const usageCalls = usageHandler.mock.calls.length;
    const recentCalls = recentHandler.mock.calls.length;

    const liveButton = screen.getByRole("button", { name: /Live/i });
    expect(liveButton).toHaveAttribute("aria-pressed", "true");
    await user.click(liveButton);
    expect(liveButton).toHaveAttribute("aria-pressed", "false");
    expect(liveButton).toHaveTextContent("Paused");

    await user.click(screen.getByRole("button", { name: "Refresh status" }));
    expect(statusHandler.mock.calls.length).toBe(statusCalls + 1);
    expect(usageHandler.mock.calls.length).toBe(usageCalls + 1);
    expect(recentHandler.mock.calls.length).toBe(recentCalls + 1);
  });

  it("shows an error banner when the status request fails", async () => {
    renderApp(
      "/app/admin/status",
      baseRoutes({
        "GET /api/admin/status": () =>
          json<components["schemas"]["ErrorEnvelope"]>(
            { error: { type: "internal", message: "database is locked" } },
            { status: 500 },
          ),
      }),
    );

    const banner = await screen.findByRole("alert");
    expect(banner).toHaveTextContent("database is locked");
  });

  it("redirects /admin to /admin/status", async () => {
    const { router } = renderApp("/admin", baseRoutes());

    expect(await screen.findByText("1h 2m")).toBeInTheDocument();
    expect(router.history.location.pathname).toBe("/app/admin/status");
  });

  it("explains a mostly failing translation layer and unknown labels", async () => {
    renderApp(
      "/app/admin/status",
      baseRoutes({
        "GET /api/admin/status": () =>
          json<StatusResponse>({
            ...status,
            managed_by_container: false,
            requests_by_status: { completed: 10, started: 3, archived: 0 },
            translations_completed: 1,
            translations_failed: 3,
            translation_directions: { passthrough: 4 },
          }),
      }),
    );
    expect(await screen.findByText("Degraded")).toBeInTheDocument();
    expect(screen.getByText("3 of 4 translations failed")).toBeInTheDocument();
    expect(screen.getByText("3 in progress")).toBeInTheDocument();
    expect(screen.getByText("passthrough")).toBeInTheDocument();
    expect(screen.getByText("Local process")).toBeInTheDocument();
    const archived = screen.getByText("archived").closest("div");
    expect(archived).toHaveTextContent("archived0%0");
  });

  it("keeps the last snapshot, marked stale, when a refresh fails", async () => {
    const user = userEvent.setup();
    let up = true;
    renderApp(
      "/app/admin/status",
      baseRoutes({
        "GET /api/admin/status": () =>
          up
            ? json<StatusResponse>(status)
            : json({ error: "database is locked" }, { status: 500 }),
      }),
    );
    expect(await screen.findByText("Operational")).toBeInTheDocument();
    up = false;
    await user.click(screen.getByRole("button", { name: "Refresh status" }));
    expect(await screen.findByText("Stale data")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("Refresh failed");
    expect(screen.getByText("1h 2m")).toBeInTheDocument();

    up = true;
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("Operational")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("does not ask for usage without usage.read", async () => {
    const user = userEvent.setup();
    let reads = 0;
    // No usage or request routes: asking for them would fail the test.
    renderApp("/app/admin/status", {
      "GET /auth/me": () =>
        json({ id: 2, username: "ops", permissions: ["usage.read_all"] }),
      "GET /api/admin/status": () => {
        reads += 1;
        return json<StatusResponse>(status);
      },
    });
    expect(await screen.findByText("1h 2m")).toBeInTheDocument();
    expect(screen.queryByText("Recent activity")).not.toBeInTheDocument();
    const before = reads;
    await user.click(screen.getByRole("button", { name: "Refresh status" }));
    await waitFor(() => expect(reads).toBe(before + 1));
  });

  it("retries the traffic and activity cards on their own", async () => {
    const user = userEvent.setup();
    let up = false;
    renderApp("/app/admin/status", {
      "GET /api/admin/status": () => json<StatusResponse>(status),
      "GET /api/admin/usage/summary": () =>
        up
          ? json<UsageSummaryResponse>(populatedUsage)
          : json({ error: "usage is down" }, { status: 500 }),
      "GET /api/admin/requests/recent": () =>
        up
          ? json<RecentRequestsResponse>({
              total_count: 1,
              items: [
                {
                  id: "r",
                  started_at_ms: 1,
                  provider: "zai",
                  model: "glm-4",
                  status: "archived",
                  cache_read_tokens: 40,
                },
              ],
            })
          : json({ error: "requests are down" }, { status: 500 }),
    });
    expect(await screen.findByText("usage is down")).toBeInTheDocument();
    expect(await screen.findByText("requests are down")).toBeInTheDocument();
    up = true;
    const [usageRetry, recentRetry] = screen.getAllByRole("button", {
      name: "Retry",
    });
    await user.click(usageRetry);
    expect(
      await screen.findByText("42 requests · 4.5K tokens · $3.75"),
    ).toBeInTheDocument();
    expect(screen.getByText("requests are down")).toBeInTheDocument();
    await user.click(recentRetry);
    const row = (await screen.findByText("glm-4")).closest("tr");
    expect(row).toHaveTextContent("archived");
    expect(within(row as HTMLElement).getByText("40")).toBeInTheDocument();
  });

  it("keeps the chart metric when it is pressed again", async () => {
    const user = userEvent.setup();
    renderApp("/app/admin/status", baseRoutes());
    const requests = await screen.findByRole("radio", { name: "Requests" });
    await user.click(requests);
    expect(requests).toBeChecked();
  });

  it("shows a day's requests or cost on hover, by the chosen metric", async () => {
    // Without it the chart draws at its initial size instead of jsdom's 0x0.
    vi.stubGlobal("ResizeObserver", undefined);
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 11, 21, 15) });
    try {
      const user = userEvent.setup();
      renderApp(
        "/app/admin/status",
        baseRoutes({
          "GET /api/admin/usage/summary": () =>
            json<UsageSummaryResponse>(populatedUsage),
        }),
      );
      const chart = await screen.findByTestId("status-traffic-chart");
      const hoverToday = () =>
        fireEvent.mouseMove(
          chart.querySelector(".recharts-wrapper") as HTMLElement,
          { clientX: 600, clientY: 100 },
        );
      const value = { selector: ".recharts-tooltip-item-value" };
      hoverToday();
      const tip = await within(chart).findByText("27", value);
      expect(tip.closest(".recharts-default-tooltip")).toHaveTextContent(
        "Dec 21",
      );
      await user.click(screen.getByRole("radio", { name: "Cost" }));
      hoverToday();
      expect(await within(chart).findByText("$2.50", value)).toBeVisible();
      expect(within(chart).getByText("$2.60")).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("moves the traffic window to the new day while polling", async () => {
    vi.useFakeTimers({
      shouldAdvanceTime: true,
      now: new Date(2026, 11, 21, 23, 59, 50),
    });
    try {
      const windows: number[][] = [];
      renderApp("/app/admin/status", {
        ...baseRoutes(),
        "GET /api/admin/usage/summary": (req: Request) => {
          const query = new URL(req.url).searchParams;
          windows.push(["from", "to"].map((k) => Number(query.get(k))));
          return json<UsageSummaryResponse>(emptyUsage);
        },
      });
      expect(await screen.findByText("1h 2m")).toBeInTheDocument();
      await waitFor(() =>
        expect(windows).toEqual([
          [
            new Date(2026, 11, 15).getTime(),
            new Date(2026, 11, 22).getTime() - 1,
          ],
        ]),
      );
      await act(() => vi.advanceTimersByTimeAsync(20_000));
      await waitFor(() =>
        expect(windows.slice(1)).toEqual([
          [
            new Date(2026, 11, 16).getTime(),
            new Date(2026, 11, 23).getTime() - 1,
          ],
        ]),
      );
    } finally {
      vi.useRealTimers();
    }
  });
});
