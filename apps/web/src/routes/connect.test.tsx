import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { json } from "@/test/fakeFetch";
import { adminMe, renderApp } from "@/test/renderApp";
import { CONNECT_TOOLS } from "./connectTools";

const ORIGIN = window.location.origin;
const open = (path = "/app/connect") =>
  renderApp(path, {
    "GET /api/admin/my-models": () => json(["glm-*", "smart", "fast"]),
  });
const tool = (id: string) => {
  const found = CONNECT_TOOLS.find((c) => c.id === id);
  if (!found) throw new Error(id);
  return found;
};

describe("Connect screen", () => {
  it("fills in the address and the chosen model for each tool", async () => {
    const user = userEvent.setup();
    open();
    const command = await screen.findByLabelText("Command for Claude Code");
    expect(command).toHaveTextContent(`ANTHROPIC_BASE_URL=${ORIGIN} `);
    // The first name a tool can ask for as it is; `glm-*` is a pattern.
    await waitFor(() =>
      expect(command).toHaveTextContent("ANTHROPIC_MODEL=smart "),
    );

    await user.click(screen.getByLabelText("Model"));
    await user.click(await screen.findByRole("option", { name: "fast" }));
    await user.click(screen.getByRole("radio", { name: "Codex" }));
    expect(screen.getByLabelText("Config for Codex")).toHaveTextContent(
      `model = "fast"`,
    );
    expect(screen.getByLabelText("Config for Codex")).toHaveTextContent(
      `base_url = "${ORIGIN}/v1"`,
    );
    await user.click(screen.getByRole("radio", { name: "pi" }));
    expect(screen.getByText("~/.pi/agent/models.json")).toBeInTheDocument();
    expect(screen.getByLabelText("Command for pi")).toHaveTextContent(
      "pi --provider llm-hub --model fast",
    );
  });

  it("takes a typed name, and lets the shell keep it whole", async () => {
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByLabelText("Model"));
    await user.click(
      await screen.findByRole("option", { name: "Another name…" }),
    );
    await user.type(screen.getByLabelText("Model name"), "my$model");
    expect(screen.getByLabelText("Command for Claude Code")).toHaveTextContent(
      "ANTHROPIC_MODEL='my$model'",
    );
  });

  it("gives both addresses for another tool", async () => {
    const user = userEvent.setup();
    open();
    await user.click(
      await screen.findByRole("radio", { name: "Another tool" }),
    );
    expect(
      screen.getByLabelText("Address for Anthropic tools").textContent,
    ).toBe(ORIGIN);
    expect(screen.getByLabelText("Address for OpenAI tools").textContent).toBe(
      `${ORIGIN}/v1`,
    );
  });

  it("starts on the model a link names", async () => {
    open("/app/connect?model=fast");
    const command = await screen.findByLabelText("Command for Claude Code");
    await waitFor(() =>
      expect(command).toHaveTextContent("ANTHROPIC_MODEL=fast "),
    );
  });

  it("asks for a name when the user has no models", async () => {
    renderApp("/app/connect", {
      "GET /auth/me": () => json({ ...adminMe, permissions: [] }),
      "GET /api/admin/my-models": () => json([]),
    });
    expect(await screen.findByLabelText("Model name")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Manage keys" })).toBeNull();
  });

  it.each(["opencode", "pi"])("writes valid JSON for %s", (id) => {
    const text = tool(id).config?.("https://hub.test", 'odd"name') ?? "";
    expect(JSON.stringify(JSON.parse(text))).toContain('odd\\"name');
  });

  it("never puts a key in a config", () => {
    for (const c of CONNECT_TOOLS) {
      const text = `${c.config?.("https://h", "m") ?? ""}${c.run("https://h", "m")}`;
      expect(text).not.toContain("sk-hub");
    }
  });
});
