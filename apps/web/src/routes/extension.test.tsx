import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { components } from "@/api/schema";
import { json } from "@/test/fakeFetch";
import { adminMe, renderApp } from "@/test/renderApp";

type Info = components["schemas"]["ExtensionInfo"];

const status = (patch: Partial<Info["status"]> = {}): Info["status"] => ({
  connected: true,
  extension_version: "0.1.0",
  tab: "ready",
  busy: false,
  queue_len: 0,
  last_error: null,
  ...patch,
});

const video = (
  patch: Partial<Info["muse_video"]> = {},
): Info["muse_video"] => ({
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

const info = (patch: Partial<Info> = {}): Info => ({
  status: status(),
  muse_video: video(),
  ...patch,
});

function setup(stored: Info = info(), path = "/app/extension") {
  const user = userEvent.setup();
  let current = stored;
  const calls: string[] = [];
  const view = renderApp(path, {
    ...mcpRoutes,
    "GET /api/admin/status": () => json({}),
    "GET /api/admin/extension": () => json<Info>(current),
    "PUT /api/admin/extension/muse-video/settings": async (req) => {
      const body = (await req.clone().json()) as { job_timeout_secs: number };
      calls.push(`timeout ${body.job_timeout_secs}`);
      current = { ...current, muse_video: video(body) };
      return json<Info>(current);
    },
  });
  return { user, calls, ...view };
}

/** The timeout applies to everyone, so it is set on the admin page. */
const ADMIN = "/app/admin/integrations";
const mcpRoutes = {
  "GET /api/admin/mcp/tools": () => json({ tools: [] }),
  "GET /api/admin/mcp/calls": () => json({ calls: [] }),
};

describe("Extension screen", () => {
  it("shows the bridge status", async () => {
    setup();
    expect(await screen.findByText("Connected")).toBeInTheDocument();
    expect(screen.getByText("muse.ai tab ready")).toBeInTheDocument();
    expect(screen.getByText("Extension 0.1.0")).toBeInTheDocument();
  });

  it("says when the extension is not connected", async () => {
    setup(
      info({
        status: status({
          connected: false,
          extension_version: null,
          tab: null,
        }),
      }),
    );
    expect(await screen.findByText("Not connected")).toBeInTheDocument();
    expect(
      screen.getByText(/Open Chrome with the LLM Hub extension/),
    ).toBeInTheDocument();
  });

  it("offers the extension the web image carries", async () => {
    vi.stubEnv("PROD", true);
    try {
      setup();
      const link = await screen.findByRole("link", {
        name: "llm-hub-extension.zip",
      });
      expect(link).toHaveAttribute(
        "href",
        `${import.meta.env.BASE_URL}llm-hub-extension.zip`,
      );
      expect(screen.queryByText("bun install && bun run build")).toBeNull();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("leads to the page where keys are made", async () => {
    setup();
    expect(
      await screen.findByRole("link", { name: "Manage keys" }),
    ).toHaveAttribute("href", "/app/keys");
    expect(screen.queryByRole("button", { name: "Create key" })).toBeNull();
  });

  it("hides keys and the timeout from a user who may not manage them", async () => {
    renderApp("/app/extension", {
      "GET /auth/me": () =>
        json({ ...adminMe, permissions: ["extension.connect"] }),
      "GET /api/admin/extension": () => json<Info>(info()),
    });
    expect(await screen.findByText("Connected")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Manage keys" })).toBeNull();
    expect(screen.queryByLabelText("Timeout (seconds)")).toBeNull();
  });

  it("validates and saves the job timeout", async () => {
    const { user, calls } = setup(info(), ADMIN);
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
      await screen.findByRole("link", { name: "Extension" }),
    ).toBeInTheDocument();
  });

  it.each([
    [{ queue_len: 2 }, "Rendering, 2 waiting"],
    [{ queue_len: 0 }, "Rendering"],
  ])("shows the work in progress for %o", async (patch, text) => {
    setup(
      info({
        muse_video: video({ recent: [] }),
        status: status({
          busy: true,
          tab: "future-tab-state",
          last_error: "tab crashed",
          ...patch,
        }),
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
    const [done] = video().recent;
    setup(
      info({
        muse_video: video({
          recent: [
            {
              ...done,
              job_id: "r",
              state: "running",
              progress: "40% rendered",
            },
            { ...done, job_id: "q", state: "queued", progress: "2nd in line" },
            { ...done, job_id: "d", state: "done", progress: "stale progress" },
            { ...done, job_id: "x", state: "paused" },
          ],
        }),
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
    renderApp(ADMIN, {
      ...mcpRoutes,
      "GET /api/admin/extension": () => json<Info>(info()),
      "PUT /api/admin/extension/muse-video/settings": () =>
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
    renderApp("/app/extension", {
      "GET /api/admin/extension": () =>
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
    expect(screen.queryByText("Connected")).not.toBeInTheDocument();
    allowed = true;
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("Connected")).toBeInTheDocument();
  });
});
