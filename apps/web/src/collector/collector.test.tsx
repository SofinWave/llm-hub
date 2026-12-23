import { createMemoryHistory } from "@tanstack/react-router";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setTheme } from "@/lib/theme";
import { type FakeRoutes, fakeFetch, json } from "@/test/fakeFetch";
import { type CollectorStatus, keepToken, type SyncReport } from "./api";
import { createCollectorApp } from "./app";

const connected: CollectorStatus = {
  config: { server_url: "https://hub.test", machine_name: "laptop" },
  config_path: "/home/me/.config/llm-hub/collector.toml",
  config_error: null,
  warnings: [],
  hostname: null,
  scheduled: false,
  sources: [
    { source: "opencode", path: "/o.db", found: false, last_sent_ms: null },
    { source: "claude_code", path: "/claude", found: true, last_sent_ms: null },
    { source: "codex", path: "/codex", found: true, last_sent_ms: 1000 },
  ],
};
const fresh: CollectorStatus = {
  ...connected,
  config: null,
  hostname: "my-mac",
};

function renderPage(path: "/" | "/settings", routes: FakeRoutes) {
  window.location.hash = "#run-token";
  keepToken();
  vi.stubGlobal("fetch", fakeFetch(routes));
  render(createCollectorApp(createMemoryHistory({ initialEntries: [path] })));
  return userEvent.setup();
}

const noContent = () => new Response(null, { status: 204 });

afterEach(() => {
  sessionStorage.clear();
  localStorage.clear();
});

describe("collector UI", () => {
  it("sends the link's token and removes it from the address bar", async () => {
    const tokens: (string | null)[] = [];
    renderPage("/", {
      "GET /api/status": (req) => {
        tokens.push(req.headers.get("x-collector-token"));
        return json(connected);
      },
    });
    await screen.findByText("Claude Code");
    expect(tokens).toEqual(["run-token"]);
    expect(window.location.hash).toBe("");
  });

  it("connects a new machine", async () => {
    let status = fresh;
    let sent: unknown;
    const user = renderPage("/", {
      "GET /api/status": () => json(status),
      "PUT /api/config": async (req) => {
        sent = await req.json();
        status = connected;
        return noContent();
      },
    });
    expect(
      await screen.findByRole("button", { name: "Sync now" }),
    ).toBeDisabled();
    expect(screen.getByRole("switch")).toBeDisabled();
    await user.click(screen.getByRole("link", { name: "Connect to a hub" }));
    expect(await screen.findByLabelText("Machine name")).toHaveValue("my-mac");

    await user.type(screen.getByLabelText("Hub URL"), "https://hub.test");
    await user.type(screen.getByLabelText("Virtual key"), "sk-hub-1");
    await user.click(screen.getByRole("button", { name: "Test and save" }));

    expect(
      await screen.findByText("Connected. Settings saved."),
    ).toBeInTheDocument();
    expect(sent).toEqual({
      server_url: "https://hub.test",
      api_key: "sk-hub-1",
      machine_name: "my-mac",
    });
    expect(screen.getByLabelText("Virtual key")).toHaveValue("");
    await user.click(screen.getByRole("link", { name: "Status" }));
    expect(
      await screen.findByRole("button", { name: "Sync now" }),
    ).toBeEnabled();
  });

  it("shows why a connection was refused", async () => {
    const user = renderPage("/settings", {
      "GET /api/status": () => json(connected),
      "PUT /api/config": () =>
        json({ error: "the hub refused the key" }, { status: 400 }),
    });
    await user.click(
      await screen.findByRole("button", { name: "Test and save" }),
    );
    expect(
      await screen.findByText("the hub refused the key"),
    ).toBeInTheDocument();
  });

  it("reports each source after a sync", async () => {
    const user = renderPage("/", {
      "GET /api/status": () => json(connected),
      "POST /api/sync": () =>
        json<SyncReport[]>([
          { source: "opencode", sent: 0, error: null },
          { source: "claude_code", sent: 1234, error: null },
          { source: "codex", sent: 5, error: "hub went away" },
        ]),
    });
    expect(
      await screen.findByText("Not found on this machine"),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Sync now" }));
    expect(await screen.findByText("1,234 rows sent")).toBeInTheDocument();
    expect(screen.queryByText("0 rows sent")).not.toBeInTheDocument();
    expect(
      screen.getByText("5 rows sent, then stopped: hub went away"),
    ).toBeInTheDocument();
  });

  it("turns the schedule on", async () => {
    let scheduled = false;
    const user = renderPage("/", {
      "GET /api/status": () => json({ ...connected, scheduled }),
      "PUT /api/schedule": async (req) => {
        scheduled = ((await req.json()) as { enabled: boolean }).enabled;
        return noContent();
      },
    });
    await user.click(await screen.findByRole("switch"));
    expect(scheduled).toBe(true);
    expect(await screen.findByRole("switch")).toBeChecked();
  });

  it("sets the theme in Settings", async () => {
    const user = renderPage("/", { "GET /api/status": () => json(connected) });
    await user.click(await screen.findByRole("link", { name: "Settings" }));
    await user.click(await screen.findByRole("radio", { name: "Dark" }));
    expect(document.documentElement).toHaveClass("dark");
    expect(
      screen.getByRole("radiogroup", { name: "Language" }),
    ).toBeInTheDocument();
    setTheme("system");
  });

  it("says how to recover when the collector is not running", async () => {
    let up = false;
    const user = renderPage("/", {
      "GET /api/status": () => {
        if (!up) throw new TypeError("fetch failed");
        return json(connected);
      },
    });
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Cannot reach the collector. Is llm-hub-collector ui still running?",
    );
    expect(screen.queryByText("Sources")).not.toBeInTheDocument();
    up = true;
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("Claude Code")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("keeps the token when the page is reloaded without one", async () => {
    window.location.hash = "#first-token";
    keepToken();
    keepToken();
    const tokens: (string | null)[] = [];
    vi.stubGlobal(
      "fetch",
      fakeFetch({
        "GET /api/status": (req) => {
          tokens.push(req.headers.get("x-collector-token"));
          return json(connected);
        },
      }),
    );
    render(createCollectorApp(createMemoryHistory({ initialEntries: ["/"] })));
    await screen.findByText("Claude Code");
    expect(tokens).toEqual(["first-token"]);
  });

  it("blocks a second sync while one runs, then shows why it failed", async () => {
    let finish: (r: Response) => void = () => {};
    const user = renderPage("/", {
      "GET /api/status": () => json(connected),
      "POST /api/sync": () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    });
    await user.click(await screen.findByRole("button", { name: "Sync now" }));
    expect(
      await screen.findByRole("button", { name: "Syncing…" }),
    ).toBeDisabled();
    finish(new Response("hub unreachable", { status: 502 }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Sync failed");
    expect(alert).toHaveTextContent("hub unreachable");
    expect(screen.getByRole("button", { name: "Sync now" })).toBeEnabled();
  });

  it("puts the schedule switch back when the change fails", async () => {
    let finish: (r: Response) => void = () => {};
    const user = renderPage("/", {
      "GET /api/status": () => json(connected),
      "PUT /api/schedule": () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    });
    const toggle = await screen.findByRole("switch");
    await user.click(toggle);
    await waitFor(() => expect(toggle).toBeChecked());
    expect(toggle).toBeDisabled();
    finish(json({ error: "launchctl failed" }, { status: 500 }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Schedule not changed");
    expect(alert).toHaveTextContent("launchctl failed");
    expect(toggle).not.toBeChecked();
  });

  it("shows a broken config file and its warnings", async () => {
    renderPage("/settings", {
      "GET /api/status": () =>
        json<CollectorStatus>({
          ...connected,
          config: null,
          config_error: "expected `=` at line 2",
          warnings: ["collector.toml is readable by other users"],
        }),
    });
    expect(await screen.findByText("expected `=` at line 2")).toBeVisible();
    expect(
      screen.getByText("collector.toml is readable by other users"),
    ).toBeVisible();
    expect(screen.getByLabelText("Machine name")).toHaveValue("");
    expect(screen.getByLabelText("Virtual key")).toBeRequired();
  });

  it("saves without a new key and blocks the button meanwhile", async () => {
    let finish: (r: Response) => void = () => {};
    let sent: unknown;
    const user = renderPage("/settings", {
      "GET /api/status": () => json(connected),
      "PUT /api/config": async (req) => {
        sent = await req.json();
        return new Promise((resolve) => {
          finish = resolve;
        });
      },
    });
    expect(await screen.findByLabelText("Virtual key")).not.toBeRequired();
    await user.click(screen.getByRole("button", { name: "Test and save" }));
    expect(
      await screen.findByRole("button", { name: "Checking the hub…" }),
    ).toBeDisabled();
    await waitFor(() =>
      expect(sent).toEqual({
        server_url: "https://hub.test",
        api_key: "",
        machine_name: "laptop",
      }),
    );
    finish(noContent());
    expect(
      await screen.findByText("Connected. Settings saved."),
    ).toBeInTheDocument();
  });
});
