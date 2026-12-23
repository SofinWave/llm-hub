import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { components } from "@/api/schema";
import { json } from "@/test/fakeFetch";
import { renderApp } from "@/test/renderApp";

type Summary = components["schemas"]["CollectedUsageSummaryResponse"];
type Total = Summary["daily"][number];

const total = (key: string, messages: number, cost: number): Total => ({
  key,
  messages,
  input_tokens: 1000 * messages,
  output_tokens: 100 * messages,
  reasoning_tokens: 0,
  cache_read_tokens: 0,
  cache_write_tokens: 0,
  cost_usd: cost,
});

const summary: Summary = {
  from_ms: 0,
  to_ms: 1,
  total: total("", 5, 4),
  daily: [total("2026-12-10", 3, 1.5), total("2026-12-11", 2, 2.5)],
  models: [total("claude-opus-5-5", 4, 3), total("gpt-6", 1, 1)],
  machines: [
    {
      total: total("laptop", 4, 3),
      sources: [total("claude_code", 3, 2), total("codex", 1, 1)],
    },
    { total: total("desktop", 1, 1), sources: [total("codex", 1, 1)] },
  ],
  projects: Array.from({ length: 12 }, (_, i) => total(`/p/${i}`, 1, 0.1)),
  options: {
    machines: ["desktop", "laptop"],
    sources: ["claude_code", "codex"],
    models: ["claude-opus-5-5", "gpt-6"],
    projects: ["", "/p/1"],
  },
};

const empty: Summary = {
  ...summary,
  total: total("", 0, 0),
  daily: [],
  models: [],
  machines: [],
  projects: [],
};

function setup(body: Summary) {
  const queries: URLSearchParams[] = [];
  const view = renderApp("/admin/local-usage", {
    "GET /api/admin/collected-usage/summary": (req) => {
      queries.push(new URL(req.url).searchParams);
      return json<Summary>(body);
    },
  });
  return { queries, user: userEvent.setup(), ...view };
}

const firstCells = (table: HTMLElement) =>
  within(table)
    .getAllByRole("row")
    .slice(1)
    .map((r) => within(r).getAllByRole("cell")[0].textContent);

const cells = (row: HTMLElement) =>
  within(row)
    .getAllByRole("cell")
    .slice(0, 3)
    .map((c) => c.textContent);

describe("Local usage screen", () => {
  it("shows the total, then each machine's part of it", async () => {
    setup(summary);
    const stats = await screen.findByRole("region", { name: "Total" });
    expect(within(stats).getByText("$4.00")).toBeInTheDocument();
    const rows = within(screen.getByRole("table", { name: "By machine" }))
      .getAllByRole("row")
      .slice(1)
      .map(cells);
    expect(rows).toEqual([
      ["laptop", "$3.00", "75.0%"],
      ["Claude Code", "$2.00", "50.0%"],
      ["Codex", "$1.00", "25.0%"],
      ["desktop", "$1.00", "25.0%"],
      ["Codex", "$1.00", "25.0%"],
      ["Total", "$4.00", "100.0%"],
    ]);
    expect(firstCells(screen.getByRole("table", { name: "By day" }))).toEqual([
      "2026-12-11",
      "2026-12-10",
      "Total",
    ]);
  });

  it("shortens a long table until asked", async () => {
    const { user } = setup(summary);
    const table = await screen.findByRole("table", { name: "By project" });
    expect(firstCells(table)).toHaveLength(11);
    await user.click(screen.getByRole("button", { name: "Show all 12" }));
    expect(firstCells(table)).toHaveLength(13);
  });

  it("shows the end of a long project path", async () => {
    const path = "/Users/me/Documents/work/team/app";
    setup({ ...summary, projects: [total(path, 1, 1)] });
    const table = await screen.findByRole("table", { name: "By project" });
    expect(within(table).getByTitle(path)).toHaveTextContent("…/work/team/app");
  });

  it("filters combine, and clear together", async () => {
    const { queries, user } = setup(summary);
    await user.click(
      await screen.findByRole("combobox", { name: "Machine: All machines" }),
    );
    await user.click(screen.getByRole("option", { name: "laptop" }));
    await user.click(screen.getByRole("combobox", { name: "Tool: All tools" }));
    await user.click(screen.getByRole("option", { name: "Claude Code" }));
    await screen.findByRole("combobox", { name: "Tool: Claude Code" });
    await waitFor(() => {
      expect(queries.at(-1)?.get("machine")).toBe("laptop");
      expect(queries.at(-1)?.get("source")).toBe("claude_code");
    });
    expect(queries.at(-1)?.has("model")).toBe(false);
    await user.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(
      screen.getByRole("combobox", { name: "Machine: All machines" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Clear filters" }),
    ).not.toBeInTheDocument();
  });

  it("can filter to usage without a project", async () => {
    const { queries, user } = setup(summary);
    await user.click(
      await screen.findByRole("combobox", { name: "Project: All projects" }),
    );
    await user.click(screen.getByRole("option", { name: "(no project)" }));
    await waitFor(() => expect(queries.at(-1)?.get("project")).toBe(""));
  });

  it("keeps the filters on screen when nothing matches", async () => {
    const { user } = setup(empty);
    await user.click(
      await screen.findByRole("combobox", { name: "Model: All models" }),
    );
    await user.click(screen.getByRole("option", { name: "gpt-6" }));
    expect(
      await screen.findByText("No usage matches these filters."),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("combobox", { name: "Model: gpt-6" }),
    ).toBeInTheDocument();
  });

  it("shows the empty state", async () => {
    setup(empty);
    expect(
      await screen.findByText(/No collected usage in this range/),
    ).toBeInTheDocument();
    expect(screen.getByText(/docs\/collector\.md/)).toBeInTheDocument();
  });

  it("range picker refetches with from_ms", async () => {
    const { queries, user } = setup(summary);
    await screen.findByRole("table", { name: "By model" });
    const first = Number(queries[0].get("from_ms"));
    expect(Number(queries[0].get("to_ms"))).toBeGreaterThan(first);
    await user.click(screen.getByRole("radio", { name: "90 days" }));
    await screen.findByRole("table", { name: "By model" });
    expect(Number(queries.at(-1)?.get("from_ms"))).toBeLessThan(first);
  });

  it("asks for whole local days, or everything", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 11, 23, 15, 30) });
    try {
      const { queries, user } = setup(summary);
      await screen.findByRole("table", { name: "By model" });
      const window = () =>
        ["from_ms", "to_ms"].map((k) => Number(queries.at(-1)?.get(k)));
      const to = new Date(2026, 11, 24).getTime() - 1;
      expect(window()).toEqual([new Date(2026, 10, 24).getTime(), to]);
      await user.click(screen.getByRole("radio", { name: "Today" }));
      await waitFor(() =>
        expect(window()).toEqual([new Date(2026, 11, 23).getTime(), to]),
      );
      await user.click(screen.getByRole("radio", { name: "All time" }));
      await waitFor(() => expect(window()).toEqual([0, to]));
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows no share of a zero cost, and an unknown tool by its id", async () => {
    setup({
      ...summary,
      total: total("", 1, 0),
      machines: [
        { total: total("laptop", 1, 0), sources: [total("new_tool", 1, 0)] },
      ],
    });
    const table = await screen.findByRole("table", { name: "By machine" });
    expect(within(table).getAllByRole("row").slice(1).map(cells)).toEqual([
      ["laptop", "$0.00", "–"],
      ["new_tool", "$0.00", "–"],
      ["Total", "$0.00", "–"],
    ]);
  });

  it("keeps a chosen filter listed when the range no longer has it", async () => {
    const user = userEvent.setup();
    renderApp("/admin/local-usage", {
      "GET /api/admin/collected-usage/summary": (req) =>
        json<Summary>(
          new URL(req.url).searchParams.has("machine")
            ? { ...empty, options: { ...summary.options, machines: [] } }
            : summary,
        ),
    });
    await user.click(
      await screen.findByRole("combobox", { name: "Machine: All machines" }),
    );
    await user.click(screen.getByRole("option", { name: "laptop" }));
    await screen.findByText("No usage matches these filters.");
    await user.click(screen.getByRole("combobox", { name: "Machine: laptop" }));
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual([
      "All machines",
      "laptop",
    ]);
  });

  it("recovers from a failure and refreshes on demand", async () => {
    const user = userEvent.setup();
    let calls = 0;
    renderApp("/admin/local-usage", {
      "GET /api/admin/collected-usage/summary": () => {
        calls += 1;
        return calls === 1
          ? json({ error: "database is locked" }, { status: 500 })
          : json<Summary>({ ...summary, total: total("", 5, calls * 100) });
      },
    });
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "database is locked",
    );
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect((await screen.findAllByText("$200.00"))[0]).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Refresh" }));
    expect((await screen.findAllByText("$300.00"))[0]).toBeInTheDocument();
  });

  it("asks for the new day when refreshed after midnight", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 11, 23, 23, 59) });
    try {
      const { queries, user } = setup(summary);
      await screen.findByRole("table", { name: "By model" });
      vi.setSystemTime(new Date(2026, 11, 24, 0, 1));
      await user.click(screen.getByRole("button", { name: "Refresh" }));
      await waitFor(() =>
        expect(
          ["from_ms", "to_ms"].map((k) => Number(queries.at(-1)?.get(k))),
        ).toEqual([
          new Date(2026, 10, 25).getTime(),
          new Date(2026, 11, 25).getTime() - 1,
        ]),
      );
    } finally {
      vi.useRealTimers();
    }
  });
});
