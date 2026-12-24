import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { components } from "@/api/schema";
import { type FakeRoutes, json } from "@/test/fakeFetch";
import { adminMe, renderApp } from "@/test/renderApp";
import { MCP_CLIENTS } from "./mcpClients";

const URL = "http://127.0.0.1:8787/mcp";
const ADMIN = "/app/admin/integrations";
const BEARER = "Authorization: Bearer sk-hub-YOUR-KEY";

type Schemas = components["schemas"];

const tools = (enabled = true): Schemas["McpToolList"] => ({
  tools: [
    { name: "muse_list_videos", title: "List", enabled },
    { name: "brand_new", title: "Something new", enabled: true },
  ],
});

const calls: Schemas["McpCallList"] = {
  calls: [
    {
      id: 2,
      username: "ann",
      key_name: "laptop",
      tool: "muse_get_video",
      error: "unknown job",
      duration_ms: 1_250,
      called_at_ms: 1_797_240_600_000,
    },
    {
      id: 1,
      username: null,
      key_name: null,
      tool: "muse_list_videos",
      error: null,
      duration_ms: 20,
      called_at_ms: 1_797_240_000_000,
    },
  ],
};

const open = (over: FakeRoutes = {}, path = "/app/mcp") =>
  renderApp(path, {
    "GET /api/admin/extension": () => json({}, { status: 500 }),
    "GET /api/admin/mcp/tools": () => json(tools()),
    "GET /api/admin/mcp/calls": () => json(calls),
    ...over,
  });

describe("MCP screen", () => {
  it("shows how to connect the chosen app", async () => {
    const user = userEvent.setup();
    open();
    expect(
      await screen.findByLabelText("Config for Claude Code"),
    ).toHaveTextContent(`claude mcp add --transport http llm-hub`);
    await user.click(screen.getByRole("radio", { name: "Cursor" }));
    expect(screen.getByLabelText("Config for Cursor")).toHaveTextContent(
      `${window.location.origin}/mcp`,
    );
    expect(screen.getByText(/mcp\.json/)).toBeInTheDocument();
  });

  it("leads to the page where keys are made", async () => {
    open();
    expect(
      await screen.findByRole("link", { name: "Manage keys" }),
    ).toHaveAttribute("href", "/app/keys");
  });

  it("writes configs the apps can read", () => {
    const [code, desktop, cursor] = MCP_CLIENTS.map((c) => c.config(URL));
    expect(code).toContain(`${URL} --header "${BEARER}"`);
    expect(JSON.parse(desktop).mcpServers["llm-hub"].args).toEqual([
      "-y",
      "mcp-remote",
      URL,
      "--header",
      BEARER,
    ]);
    expect(JSON.parse(cursor).mcpServers["llm-hub"]).toEqual({
      url: URL,
      headers: { Authorization: "Bearer sk-hub-YOUR-KEY" },
    });
  });

  it("turns a tool off", async () => {
    const user = userEvent.setup();
    const sent: unknown[] = [];
    open(
      {
        "PUT /api/admin/mcp/tools/muse_list_videos": async (req) => {
          sent.push(await req.json());
          return json(tools(false));
        },
      },
      ADMIN,
    );
    const tool = await screen.findByRole("switch", {
      name: "List recent videos",
    });
    expect(tool).toBeChecked();
    expect(screen.getByRole("switch", { name: "Something new" })).toBeEnabled();
    await user.click(tool);
    await waitFor(() => expect(tool).not.toBeChecked());
    expect(sent).toEqual([{ enabled: false }]);
  });

  it("says why a tool could not be turned off", async () => {
    const user = userEvent.setup();
    open(
      {
        "PUT /api/admin/mcp/tools/muse_list_videos": () =>
          json({ error: "database is down" }, { status: 503 }),
      },
      ADMIN,
    );
    const tool = await screen.findByRole("switch", {
      name: "List recent videos",
    });
    await user.click(tool);
    expect(await screen.findByText(/database is down/)).toBeInTheDocument();
    expect(tool).toBeChecked();
  });

  it("lists who called what and how it went", async () => {
    open({}, ADMIN);
    const failed = within(await screen.findByRole("row", { name: /ann/ }));
    expect(failed.getByText("laptop")).toBeInTheDocument();
    expect(failed.getByText("Failed")).toBeInTheDocument();
    expect(failed.getByText("unknown job")).toBeInTheDocument();
    expect(failed.getByText("1.3s")).toBeInTheDocument();
    expect(
      within(screen.getByRole("table")).getByText("OK"),
    ).toBeInTheDocument();
  });

  it("shows the user their own calls, and which tools are on", async () => {
    let asked: string | null = null;
    open({
      "GET /api/admin/mcp/calls": (req) => {
        asked = new globalThis.URL(req.url).searchParams.get("user");
        return json({ calls: [] });
      },
      "GET /api/admin/mcp/tools": () => json(tools(false)),
    });
    expect(await screen.findByText("No calls yet.")).toBeInTheDocument();
    expect(asked).toBe(String(adminMe.id));
    expect(await screen.findByText("Off")).toBeInTheDocument();
    expect(screen.getByText("On")).toBeInTheDocument();
    expect(screen.queryByRole("switch")).toBeNull();
  });
});
