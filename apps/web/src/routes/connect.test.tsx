import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { json } from "@/test/fakeFetch";
import { adminMe, renderApp } from "@/test/renderApp";
import { CONNECT_TOOLS, miseConfig } from "./connectTools";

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
    const command = await screen.findByLabelText("Variables for Claude Code");
    expect(command).toHaveTextContent(`ANTHROPIC_BASE_URL=${ORIGIN} `);
    // The first name a tool can ask for as it is; `glm-*` is a pattern.
    await waitFor(() =>
      expect(command).toHaveTextContent("ANTHROPIC_MODEL=smart "),
    );

    await user.click(screen.getByLabelText("Model"));
    await user.click(await screen.findByRole("option", { name: "fast" }));
    await user.click(screen.getByRole("tab", { name: "Codex" }));
    expect(screen.getByLabelText("Config for Codex")).toHaveTextContent(
      `model = "fast"`,
    );
    expect(screen.getByLabelText("Config for Codex")).toHaveTextContent(
      `base_url = "${ORIGIN}/v1"`,
    );
    await user.click(screen.getByRole("tab", { name: "Pi.dev" }));
    expect(screen.getByText("~/.pi/agent/models.json")).toBeInTheDocument();
    expect(screen.getByLabelText("Variables for Pi.dev")).toHaveTextContent(
      "export LLM_HUB_API_KEY=",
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
    expect(
      screen.getByLabelText("Variables for Claude Code"),
    ).toHaveTextContent("ANTHROPIC_MODEL='my$model'");
  });

  it("points Antigravity at the hub in the OpenAI format", async () => {
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByRole("tab", { name: "Antigravity" }));
    const command = screen.getByLabelText("Variables for Antigravity");
    expect(command).toHaveTextContent(`AGY_LLM_GATEWAY_URL=${ORIGIN} `);
    expect(command).toHaveTextContent("AGY_LLM_GATEWAY_WIRE_PROTOCOL=openai ");
    expect(command).toHaveTextContent(
      "AGY_LLM_GATEWAY_API_KEY=$LLM_HUB_API_KEY",
    );
  });

  it("sets a tool up with mise", async () => {
    const user = userEvent.setup();
    open();
    await user.click(
      await screen.findByRole("tab", { name: "Set up with mise.dev" }),
    );
    const config = screen.getByLabelText("mise.toml for Claude Code");
    expect(config).toHaveTextContent('claude = "latest"');
    expect(config).toHaveTextContent(`ANTHROPIC_BASE_URL = "${ORIGIN}"`);
    expect(config).toHaveTextContent(
      'ANTHROPIC_AUTH_TOKEN = "{{env.LLM_HUB_API_KEY}}"',
    );
    expect(screen.getByLabelText("Command for Claude Code")).toHaveTextContent(
      "mise exec -- claude",
    );

    // Codex still needs its own file; mise only installs it.
    await user.click(screen.getByRole("tab", { name: "Codex" }));
    expect(screen.getByLabelText("Config for Codex")).toBeInTheDocument();
    expect(
      screen.getByLabelText("mise.toml for Codex").textContent,
    ).not.toContain("[env]");

    await user.click(screen.getByRole("tab", { name: "Another tool" }));
    expect(
      screen.queryByRole("tab", { name: "Set up with mise.dev" }),
    ).toBeNull();
  });

  it("gives both addresses for another tool", async () => {
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByRole("tab", { name: "Another tool" }));
    expect(
      screen.getByLabelText("Address for Anthropic tools").textContent,
    ).toBe(ORIGIN);
    expect(screen.getByLabelText("Address for OpenAI tools").textContent).toBe(
      `${ORIGIN}/v1`,
    );
  });

  it("starts on the model a link names", async () => {
    open("/app/connect?model=fast");
    const command = await screen.findByLabelText("Variables for Claude Code");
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

  it("explains the fields and each line of a config", async () => {
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByRole("tab", { name: "Codex" }));
    await user.click(
      screen.getByRole("button", { name: "Help: Config for Codex" }),
    );
    const panel = await screen.findByRole("dialog");
    expect(panel).toHaveTextContent("env_key");
    expect(panel).toHaveTextContent("not the key itself");

    await user.click(screen.getByRole("button", { name: "Help: Model" }));
    expect(await screen.findByRole("dialog")).toHaveTextContent(
      "The models you may use",
    );

    await user.click(screen.getByText("When it does not work"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("explains exactly the settings it shows", () => {
    for (const c of CONNECT_TOOLS) {
      const env = Object.keys(c.env?.("https://h", "m") ?? {});
      if (c.keyEnv) env.push(c.keyEnv);
      expect(Object.keys(c.envHelp ?? {}).sort()).toEqual(env.sort());
      const config = c.config?.("https://h", "m") ?? "";
      expect(Boolean(c.configHelp)).toBe(config !== "");
      for (const name of Object.keys(c.configHelp ?? {}))
        expect(config).toMatch(new RegExp(`^\\s*"?${name}"?( =|:)`, "m"));
    }
  });

  it("never puts a key in a config", () => {
    for (const c of CONNECT_TOOLS) {
      const text = `${c.config?.("https://h", "m") ?? ""}${miseConfig(c, "https://h", "m")}`;
      expect(text).not.toContain("sk-hub");
    }
  });
});
