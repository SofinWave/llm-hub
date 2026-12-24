import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { renderApp } from "@/test/renderApp";
import { MCP_CLIENTS } from "./mcpClients";

const URL = "http://127.0.0.1:8787/mcp";
const BEARER = "Authorization: Bearer sk-hub-YOUR-KEY";

describe("MCP screen", () => {
  it("shows how to connect the chosen app", async () => {
    const user = userEvent.setup();
    renderApp("/admin/mcp", {});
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
    renderApp("/admin/mcp", {});
    expect(
      await screen.findByRole("link", { name: "Manage keys" }),
    ).toHaveAttribute("href", "/admin/settings/keys");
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
});
