import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { components } from "@/api/schema";
import { json } from "@/test/fakeFetch";
import { adminMe, renderApp } from "@/test/renderApp";
import { chooseOption } from "@/test/select";
import { config } from "./accounts/fixtures";

type Schemas = components["schemas"];
type ConfigPayload = Schemas["ConfigPayload"];
type Section = Schemas["QuotaSectionPayload"];

const noUsage = {
  "GET /api/admin/quota/status": () =>
    json<Schemas["QuotaStatusListDto"]>({ quotas: [] }),
};

function setup(current: ConfigPayload, status = 200, message = "") {
  const user = userEvent.setup();
  const bodies: Section[] = [];
  const view = renderApp("/admin/quota", {
    ...noUsage,
    "GET /api/admin/config": () => json<ConfigPayload>(current),
    "PUT /api/admin/quota": async (req) => {
      bodies.push((await req.clone().json()) as Section);
      if (status !== 200)
        return json<Schemas["ErrorEnvelope"]>(
          { error: { type: "invalid_request", message } },
          { status },
        );
      return json<ConfigPayload>(current);
    },
  });
  return { user, bodies, ...view };
}

const save = () => screen.getByRole("button", { name: "Save" });

describe("Quota screen", () => {
  it("lists existing quota rules", async () => {
    setup({
      ...config,
      quota: [
        {
          provider: "zai-coder",
          window: "calendar:day",
          max_requests: 100,
          warn_pct: 70,
        },
      ],
    });
    expect(
      await screen.findByLabelText("Credential, rule 1"),
    ).toHaveTextContent("zai-coder");
    expect(screen.getByLabelText("Window, rule 1")).toHaveTextContent(
      "Calendar",
    );
    expect(screen.getByLabelText("Calendar unit, rule 1")).toHaveTextContent(
      "day",
    );
    expect(screen.getByLabelText("Max requests, rule 1")).toHaveValue("100");
    expect(screen.getByLabelText("Warn %, rule 1")).toHaveValue("70");
  });

  it("says saved rules take effect after a restart", async () => {
    const { user, bodies } = setup(config);
    await user.click(
      await screen.findByRole("button", { name: "Add quota rule" }),
    );
    await user.type(screen.getByLabelText("Max requests, rule 1"), "5");
    expect(screen.queryByText(/Restart required/)).not.toBeInTheDocument();
    await user.click(save());

    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(await screen.findByText(/Restart required/)).toBeVisible();
    expect(
      screen.getByText(/take effect after the proxy is restarted/),
    ).toBeVisible();
  });

  it("shows no restart notice when the save fails", async () => {
    const { user } = setup(config, 400, "bad window");
    await user.click(
      await screen.findByRole("button", { name: "Add quota rule" }),
    );
    await user.type(screen.getByLabelText("Max requests, rule 1"), "5");
    await user.click(save());
    expect(await screen.findByRole("alert")).toHaveTextContent("bad window");
    expect(screen.queryByText(/Restart required/)).not.toBeInTheDocument();
  });

  it("adds a rule with limits and the default warn_pct of 80, then saves the section", async () => {
    const { user, bodies } = setup(config);
    await screen.findByRole("button", { name: "Add quota rule" });
    expect(screen.getByText(/No quota rules/)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Add quota rule" }));
    expect(screen.getByLabelText("Warn %, rule 1")).toHaveValue("80");
    await chooseOption(
      user,
      screen.getByLabelText("Credential, rule 1"),
      "zai-coder",
    );
    const rolling = screen.getByLabelText("Rolling window, rule 1");
    await user.clear(rolling);
    await user.type(rolling, "7d");
    await user.type(screen.getByLabelText("Max requests, rule 1"), "500");
    await user.type(screen.getByLabelText("Max input tokens, rule 1"), "1000");
    await user.type(screen.getByLabelText("Max output tokens, rule 1"), "200");
    await user.click(save());

    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).toEqual({
      quota: [
        {
          provider: "zai-coder",
          window: "rolling:7d",
          max_requests: 500,
          max_input_tokens: 1000,
          max_output_tokens: 200,
          warn_pct: 80,
        },
      ],
    });
  });

  it("sends a calendar window and removes a rule", async () => {
    const { user, bodies } = setup({
      ...config,
      quota: [
        { provider: "main-anthropic", window: "rolling:5h", warn_pct: 80 },
        { provider: "zai-coder", window: "rolling:1h", warn_pct: 80 },
      ],
    });
    await screen.findByLabelText("Window, rule 1");
    await chooseOption(
      user,
      screen.getByLabelText("Window, rule 1"),
      "Calendar",
    );
    await chooseOption(
      user,
      screen.getByLabelText("Calendar unit, rule 1"),
      "hour",
    );
    await user.click(screen.getByRole("button", { name: "Delete rule 2" }));
    await user.click(save());

    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0].quota).toEqual([
      {
        provider: "main-anthropic",
        window: "calendar:hour",
        max_requests: null,
        max_input_tokens: null,
        max_output_tokens: null,
        warn_pct: 80,
      },
    ]);
  });

  it("rejects a bad window before sending", async () => {
    const { user, bodies } = setup(config);
    await screen.findByRole("button", { name: "Add quota rule" });
    await user.click(screen.getByRole("button", { name: "Add quota rule" }));
    await chooseOption(
      user,
      screen.getByLabelText("Credential, rule 1"),
      "zai-coder",
    );
    const rolling = screen.getByLabelText("Rolling window, rule 1");
    await user.clear(rolling);
    await user.type(rolling, "soon");
    await user.click(save());
    expect(await screen.findByText(/Rolling window must be/)).toBeVisible();
    expect(bodies).toHaveLength(0);
  });

  it("keeps the edits and shows the message on a 400", async () => {
    const { user } = setup(config, 400, "invalid quota: nope");
    await screen.findByRole("button", { name: "Add quota rule" });
    await user.click(screen.getByRole("button", { name: "Add quota rule" }));
    await chooseOption(
      user,
      screen.getByLabelText("Credential, rule 1"),
      "zai-coder",
    );
    await user.click(save());
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "invalid quota: nope",
    );
    expect(screen.getByText("Unsaved changes")).toBeInTheDocument();
  });

  it("asks before navigating away with unsaved changes", async () => {
    const { user, router } = setup(config);
    await screen.findByRole("button", { name: "Add quota rule" });
    await user.click(screen.getByRole("button", { name: "Add quota rule" }));
    await user.click(screen.getByRole("link", { name: "Models" }));
    expect(await screen.findByRole("alertdialog")).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/quota");
  });

  it("does not block navigation after a successful save", async () => {
    let stored = config;
    const user = userEvent.setup();
    const view = renderApp("/admin/quota", {
      ...noUsage,
      "GET /api/admin/config": () => json<ConfigPayload>(stored),
      "PUT /api/admin/quota": async (req) => {
        const body = (await req.json()) as Section;
        stored = { ...stored, ...body };
        return json<ConfigPayload>(stored);
      },
      "GET /api/admin/status": () => json({}),
      "GET /api/admin/usage/summary": () =>
        json({ from_ms: 0, to_ms: 0, daily: [], models: [] }),
      "GET /api/admin/requests/recent": () =>
        json({ items: [], total_count: 0 }),
    });
    await screen.findByRole("button", { name: "Add quota rule" });
    await user.click(screen.getByRole("button", { name: "Add quota rule" }));
    await user.click(save());
    await waitFor(() =>
      expect(screen.queryByText("Unsaved changes")).not.toBeInTheDocument(),
    );

    await user.click(screen.getByRole("link", { name: "Status" }));
    await waitFor(() =>
      expect(view.router.state.location.pathname).toBe("/status"),
    );
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("keeps edits made while the save is in flight", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let stored = config;
    const user = userEvent.setup();
    renderApp("/admin/quota", {
      ...noUsage,
      "GET /api/admin/config": () => json<ConfigPayload>(stored),
      "PUT /api/admin/quota": async (req) => {
        const body = (await req.json()) as Section;
        await gate;
        stored = { ...stored, ...body };
        return json<ConfigPayload>(stored);
      },
    });
    await screen.findByRole("button", { name: "Add quota rule" });
    await user.click(screen.getByRole("button", { name: "Add quota rule" }));
    await user.click(save());
    await user.type(screen.getByLabelText("Max requests, rule 1"), "7");
    release();

    await waitFor(() => expect(save()).toBeEnabled());
    expect(screen.getByLabelText("Max requests, rule 1")).toHaveValue("7");
    expect(screen.getByText("Unsaved changes")).toBeInTheDocument();
  });

  it("keeps a window this screen cannot edit and sends it back unchanged", async () => {
    const { user, bodies } = setup({
      ...config,
      quota: [
        { provider: "zai-coder", window: "rolling:90m-ish", warn_pct: 80 },
      ],
    });
    const window = await screen.findByLabelText("Window, rule 1");
    expect(window).toHaveTextContent("custom: rolling:90m-ish");
    expect(screen.queryByText("Unsaved changes")).not.toBeInTheDocument();

    await user.type(screen.getByLabelText("Max requests, rule 1"), "5");
    await user.click(save());
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0].quota[0].window).toBe("rolling:90m-ish");
  });

  it.each([
    ["Max requests, rule 1", "1.5", "Limits must be whole numbers"],
    ["Warn %, rule 1", "101", "Warn % must be between 0 and 100"],
  ])("rejects %s = %s until it is fixed", async (field, bad, message) => {
    const { user, bodies } = setup(config);
    await user.click(
      await screen.findByRole("button", { name: "Add quota rule" }),
    );
    await user.clear(screen.getByLabelText(field));
    await user.type(screen.getByLabelText(field), bad);
    expect(screen.queryByText(message)).not.toBeInTheDocument();
    await user.click(save());
    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(bodies).toHaveLength(0);

    // An empty limit means unlimited; an empty warn % means the default.
    await user.clear(screen.getByLabelText(field));
    await user.click(save());
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0].quota[0]).toMatchObject({
      max_requests: null,
      warn_pct: 80,
    });
  });

  it("asks for a credential when none exists", async () => {
    const { user, bodies } = setup({ ...config, credentials: [] });
    await user.click(
      await screen.findByRole("button", { name: "Add quota rule" }),
    );
    expect(screen.getByLabelText("Credential, rule 1")).toHaveTextContent(
      "Select credential…",
    );
    await user.click(save());
    expect(await screen.findByText("Choose a credential")).toBeInTheDocument();
    expect(bodies).toHaveLength(0);
  });

  it("puts the saved rules back on Discard", async () => {
    const { user, bodies } = setup({
      ...config,
      quota: [{ provider: "zai-coder", window: "rolling:5h", max_requests: 9 }],
    });
    const limit = await screen.findByLabelText("Max requests, rule 1");
    expect(screen.getByLabelText("Warn %, rule 1")).toHaveValue("80");
    await user.type(limit, "x");
    await user.click(save());
    expect(
      await screen.findByText("Limits must be whole numbers"),
    ).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Discard" }));
    expect(screen.getByLabelText("Max requests, rule 1")).toHaveValue("9");
    expect(
      screen.queryByText("Limits must be whole numbers"),
    ).not.toBeInTheDocument();
    expect(screen.queryByText("Unsaved changes")).not.toBeInTheDocument();

    // Validation starts over: a new mistake is reported only on Save.
    await user.type(screen.getByLabelText("Max requests, rule 1"), "x");
    expect(
      screen.queryByText("Limits must be whole numbers"),
    ).not.toBeInTheDocument();
    expect(bodies).toHaveLength(0);
  });

  it("stays on the page on Cancel and leaves on Discard changes", async () => {
    const { user, router } = setup(config);
    await user.click(
      await screen.findByRole("button", { name: "Add quota rule" }),
    );
    await user.click(screen.getByRole("button", { name: "Settings" }));
    await user.click(screen.getByRole("link", { name: "My account" }));
    const guard = within(await screen.findByRole("alertdialog"));
    await user.click(guard.getByRole("button", { name: "Cancel" }));
    await waitFor(() =>
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument(),
    );
    expect(router.state.location.pathname).toBe("/quota");
    expect(screen.getByText("Unsaved changes")).toBeInTheDocument();

    await user.click(screen.getByRole("link", { name: "My account" }));
    await user.click(
      await screen.findByRole("button", { name: "Discard changes" }),
    );
    expect(await screen.findByText("Profile")).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/settings/account");
  });

  it("offers no editor until the config loads, and retries", async () => {
    const user = userEvent.setup();
    let allowed = false;
    renderApp("/admin/quota", {
      ...noUsage,
      "GET /api/admin/config": () =>
        allowed
          ? json<ConfigPayload>(config)
          : json(
              {
                error: {
                  type: "permission_error",
                  message: "needs credentials.read",
                },
              },
              { status: 403 },
            ),
    });
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "needs credentials.read",
    );
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Add/ })).toBeNull();
    allowed = true;
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(
      await screen.findByRole("button", { name: "Add quota rule" }),
    ).toBeInTheDocument();
  });

  describe("usage", () => {
    const metric = (
      over: Partial<Schemas["QuotaMetricDto"]> = {},
    ): Schemas["QuotaMetricDto"] => ({
      used: 0,
      pct: 0,
      state: "unconfigured",
      ...over,
    });
    const counter = (
      over: Partial<Schemas["QuotaStatusDto"]> = {},
    ): Schemas["QuotaStatusDto"] => ({
      provider: "zai-coder",
      window: "rolling:1d",
      window_resets_in_ms: 3_600_000,
      requests: metric({ used: 90, max: 100, pct: 90, state: "warn" }),
      input_tokens: metric({
        used: 120,
        max: 100,
        pct: 120,
        state: "rejecting",
      }),
      output_tokens: metric(),
      ...over,
    });
    const rule = { provider: "zai-coder", window: "rolling:24h" };

    function setupUsage(quotas: Schemas["QuotaStatusDto"][], routes = {}) {
      renderApp("/admin/quota", {
        "GET /api/admin/config": () =>
          json<ConfigPayload>({ ...config, quota: [rule] }),
        "GET /api/admin/quota/status": () => json({ quotas }),
        ...routes,
      });
      return userEvent.setup();
    }

    it("shows under a rule what it has used, however the window is written", async () => {
      const user = setupUsage([counter()]);
      const usage = within(
        await screen.findByRole("region", {
          name: "Usage of zai-coder, rolling:1d",
        }),
      );
      expect(usage.getByText(/resets in 1h 0m/)).toBeInTheDocument();
      expect(usage.getByText("Warning")).toBeInTheDocument();
      expect(usage.getByText("90 / 100")).toBeInTheDocument();
      expect(usage.getByText("Exceeded")).toBeInTheDocument();
      expect(usage.getByText("No limit")).toBeInTheDocument();
      expect(
        usage.getByRole("progressbar", { name: "Input quota" }),
      ).toHaveAttribute("aria-valuenow", "100");
      expect(screen.queryByText("Enforced until the next restart")).toBeNull();

      // Another window is another counter.
      const window = screen.getByLabelText("Rolling window, rule 1");
      await user.clear(window);
      await user.type(window, "5h");
      expect(screen.queryByRole("region", { name: /^Usage of/ })).toBeNull();
    });

    it("keeps showing rules the running proxy still applies", async () => {
      setupUsage([
        counter(),
        counter({
          window: "calendar:day",
          requests: metric({ used: 7, max: 9, pct: 77, state: "ok" }),
        }),
      ]);
      const heading = await screen.findByRole("heading", {
        name: "Enforced until the next restart",
      });
      const card = within(heading.closest('[data-slot="card"]') as HTMLElement);
      expect(card.getByText("7 / 9")).toBeInTheDocument();
      expect(card.queryByText("90 / 100")).toBeNull();
    });

    it("says why usage is missing, and keeps the rules editable", async () => {
      let up = false;
      const user = setupUsage([], {
        "GET /api/admin/quota/status": () =>
          up
            ? json({ quotas: [counter()] })
            : json({ error: "database is down" }, { status: 503 }),
      });
      expect(await screen.findByRole("alert")).toHaveTextContent(
        "Usage not loaded",
      );
      expect(
        await screen.findByLabelText("Max requests, rule 1"),
      ).toBeEnabled();
      up = true;
      await user.click(screen.getByRole("button", { name: "Retry" }));
      expect(await screen.findByText("90 / 100")).toBeInTheDocument();
    });

    it("asks for no usage without usage.read_all", async () => {
      renderApp("/admin/quota", {
        "GET /auth/me": () =>
          json({ ...adminMe, permissions: ["credentials.read"] }),
        "GET /api/admin/config": () =>
          json<ConfigPayload>({ ...config, quota: [rule] }),
      });
      expect(
        await screen.findByLabelText("Max requests, rule 1"),
      ).toBeInTheDocument();
      expect(screen.queryByRole("alert")).toBeNull();
    });
  });
});
