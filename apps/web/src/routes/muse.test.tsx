import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { components } from "@/api/schema";
import { json } from "@/test/fakeFetch";
import { renderApp } from "@/test/renderApp";
import { claudeDesktopConfig } from "./muse";

type Info = components["schemas"]["MuseBridgeInfo"];

const info = (patch: Partial<Info> = {}): Info => ({
  status: {
    connected: true,
    extension_version: "0.1.0",
    tab: "ready",
    busy: false,
    queue_len: 0,
    last_error: null,
  },
  bridge_token: "bridge-secret",
  mcp_token: "mcp-secret",
  job_timeout_secs: 900,
  videos_dir: "/home/me/.local/share/llm-hub/muse-videos",
  inputs_dir: "/home/me/.local/share/llm-hub/muse-inputs",
  recent: [
    {
      job_id: "a1",
      state: "done",
      progress: null,
      prompt: "a cat surfing",
      created_at_ms: 1_797_240_600_000,
      path: "/home/me/.local/share/llm-hub/muse-videos/20261214-093000-a1a1a1a1.mp4",
      file_name: "20261214-093000-a1a1a1a1.mp4",
      reply_text: "Here it is",
      error_code: null,
      error: null,
    },
    {
      job_id: "b2",
      state: "failed",
      progress: null,
      prompt: "a dog skiing",
      created_at_ms: 1_797_240_000_000,
      path: null,
      file_name: null,
      reply_text: null,
      error_code: "quota",
      error: "usage limit reached",
    },
  ],
  ...patch,
});

function setup(stored: Info = info()) {
  const user = userEvent.setup();
  let current = stored;
  const calls: string[] = [];
  const view = renderApp("/admin/muse", {
    "GET /api/admin/status": () => json({}),
    "GET /api/admin/bridge/muse-web": () => json<Info>(current),
    "POST /api/admin/bridge/muse-web/tokens/rotate": () => {
      calls.push("rotate");
      current = {
        ...current,
        bridge_token: "new-bridge",
        mcp_token: "new-mcp",
      };
      return json<Info>(current);
    },
    "PUT /api/admin/bridge/muse-web/settings": async (req) => {
      const body = (await req.clone().json()) as { job_timeout_secs: number };
      calls.push(`timeout ${body.job_timeout_secs}`);
      current = { ...current, job_timeout_secs: body.job_timeout_secs };
      return json<Info>(current);
    },
  });
  return { user, calls, ...view };
}

describe("Muse video screen", () => {
  it("shows the bridge status", async () => {
    setup();
    expect(await screen.findByText("Connected")).toBeInTheDocument();
    expect(screen.getByText("muse.ai tab ready")).toBeInTheDocument();
    expect(screen.getByText("Extension 0.1.0")).toBeInTheDocument();
  });

  it("says when the extension is not connected", async () => {
    setup(
      info({
        status: {
          connected: false,
          extension_version: null,
          tab: null,
          busy: false,
          queue_len: 0,
          last_error: null,
        },
      }),
    );
    expect(await screen.findByText("Not connected")).toBeInTheDocument();
    expect(
      screen.getByText(/Open Chrome with the LLM Hub extension/),
    ).toBeInTheDocument();
  });

  it("shows the Claude Desktop config without the token", async () => {
    setup();
    const pre = await screen.findByLabelText("Claude Desktop config");
    expect(pre.textContent).toContain(`${window.location.origin}/mcp`);
    expect(pre.textContent).toContain("mcp-remote");
    expect(pre.textContent).not.toContain("mcp-secret");
    expect(
      screen.getByRole("button", { name: "Copy Claude Desktop config" }),
    ).toBeInTheDocument();
  });

  it("builds a config that carries the token", () => {
    const cfg = JSON.parse(claudeDesktopConfig("http://127.0.0.1:8787", "tok"));
    expect(cfg.mcpServers.muse.args).toEqual([
      "-y",
      "mcp-remote",
      "http://127.0.0.1:8787/mcp",
      "--header",
      "Authorization: Bearer tok",
    ]);
  });

  it("rotates tokens after confirmation", async () => {
    const { user, calls } = setup();
    await user.click(
      await screen.findByRole("button", { name: "Rotate tokens" }),
    );
    const dialog = await screen.findByRole("alertdialog");
    expect(calls).toEqual([]);
    await user.click(within(dialog).getByRole("button", { name: "Rotate" }));
    await waitFor(() => expect(calls).toEqual(["rotate"]));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  });

  it("validates and saves the job timeout", async () => {
    const { user, calls } = setup();
    const input = await screen.findByLabelText("Timeout (seconds)");
    expect(input).toHaveValue("900");
    await user.clear(input);
    await user.type(input, "30");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(
      await screen.findByText("Timeout must be 60 to 7200 seconds"),
    ).toBeInTheDocument();
    expect(calls).toEqual([]);
    await user.clear(input);
    await user.type(input, "600");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(calls).toEqual(["timeout 600"]));
    await waitFor(() => expect(input).toHaveValue("600"));
  });

  it("lists recent videos with links and errors", async () => {
    setup();
    const list = await screen.findByRole("list", { name: "Recent videos" });
    const link = within(list).getByRole("link", {
      name: "20261214-093000-a1a1a1a1.mp4",
    });
    expect(link).toHaveAttribute(
      "href",
      "/muse-videos/20261214-093000-a1a1a1a1.mp4",
    );
    expect(within(list).getByText("a dog skiing")).toBeInTheDocument();
    expect(
      within(list).getByText("quota: usage limit reached"),
    ).toBeInTheDocument();
    expect(
      screen.getByText("/home/me/.local/share/llm-hub/muse-inputs"),
    ).toBeInTheDocument();
  });

  it("is reachable from the sidebar", async () => {
    setup();
    expect(
      await screen.findByRole("link", { name: "Muse video" }),
    ).toBeInTheDocument();
  });

  it.each([
    [{ queue_len: 2 }, "Rendering, 2 waiting"],
    [{ queue_len: 0 }, "Rendering"],
  ])("shows the work in progress for %o", async (patch, text) => {
    setup(
      info({
        recent: [],
        status: {
          ...info().status,
          busy: true,
          tab: "future-tab-state",
          last_error: "tab crashed",
          ...patch,
        },
      }),
    );
    expect(await screen.findByText(text)).toBeInTheDocument();
    expect(screen.getByText("future-tab-state")).toBeInTheDocument();
    expect(screen.getByText("Last error: tab crashed")).toBeInTheDocument();
    expect(
      screen.getByText("No videos since the proxy started."),
    ).toBeInTheDocument();
  });

  it("shows progress only for unfinished jobs", async () => {
    const [done] = info().recent;
    setup(
      info({
        recent: [
          { ...done, job_id: "r", state: "running", progress: "40% rendered" },
          { ...done, job_id: "q", state: "queued", progress: "2nd in line" },
          { ...done, job_id: "d", state: "done", progress: "stale progress" },
          { ...done, job_id: "x", state: "paused" },
        ],
      }),
    );
    const list = within(
      await screen.findByRole("list", { name: "Recent videos" }),
    );
    expect(list.getByText("40% rendered")).toBeInTheDocument();
    expect(list.getByText("2nd in line")).toBeInTheDocument();
    expect(list.queryByText("stale progress")).not.toBeInTheDocument();
    expect(list.getByText("Queued")).toBeInTheDocument();
    expect(list.getByText("paused")).toBeInTheDocument();
  });

  it("keeps the typed timeout and shows why it was not saved", async () => {
    const user = userEvent.setup();
    renderApp("/admin/muse", {
      "GET /api/admin/bridge/muse-web": () => json<Info>(info()),
      "PUT /api/admin/bridge/muse-web/settings": () =>
        json({ error: "database is locked" }, { status: 500 }),
    });
    const input = await screen.findByLabelText("Timeout (seconds)");
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
    await user.clear(input);
    await user.type(input, "600");
    await user.click(screen.getByRole("button", { name: "Save" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Not saved");
    expect(alert).toHaveTextContent("database is locked");
    expect(input).toHaveValue("600");
  });

  it("shows a refusal and loads on retry", async () => {
    const user = userEvent.setup();
    let allowed = false;
    renderApp("/admin/muse", {
      "GET /api/admin/bridge/muse-web": () =>
        allowed
          ? json<Info>(info())
          : json(
              {
                error: {
                  type: "permission_error",
                  message: "needs settings.write",
                },
              },
              { status: 403 },
            ),
    });
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "needs settings.write",
    );
    expect(screen.queryByText("Bridge")).not.toBeInTheDocument();
    allowed = true;
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("Connected")).toBeInTheDocument();
  });
});
