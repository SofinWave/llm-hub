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
  const view = renderApp("/app/admin/quota", {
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

const dialog = () => within(screen.getByRole("dialog"));
const save = () => dialog().getByRole("button", { name: "Save" });
const field = (name: string) => dialog().getByLabelText(name);
const openNew = async (user: ReturnType<typeof userEvent.setup>) =>
  user.click(await screen.findByRole("button", { name: "Add quota" }));

const twoRules: ConfigPayload = {
  ...config,
  quota: [
    {
      provider: "main-anthropic",
      window: "rolling:5h",
      max_requests: 9,
      warn_pct: 80,
    },
    {
      provider: "zai-coder",
      window: "calendar:day",
      max_requests: 100,
      warn_pct: 70,
    },
  ],
};
const unlimited = { max_input_tokens: null, max_output_tokens: null };

describe("Quota screen", () => {
  it("adds a rule in a dialog and saves it at once", async () => {
    const { user, bodies } = setup(config);
    expect(await screen.findByText(/No quota rules/)).toBeInTheDocument();
    await openNew(user);
    expect(field("Warn at (%)")).toHaveValue("80");
    await chooseOption(user, field("Credential"), "zai-coder");
    await user.clear(field("Length"));
    await user.type(field("Length"), "7");
    await chooseOption(user, field("Unit"), "days");
    await user.type(field("Max requests"), "500");
    await user.type(field("Max input tokens"), "1000");
    await user.type(field("Max output tokens"), "200");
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
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(await screen.findByText("Quota saved")).toBeInTheDocument();
    expect(screen.queryByText(/Restart required/)).toBeNull();
  });

  it("edits one rule and sends the others unchanged", async () => {
    const { user, bodies } = setup(twoRules);
    await user.click(
      await screen.findByRole("button", {
        name: "Edit quota of zai-coder, Every day",
      }),
    );
    expect(field("Window type")).toHaveTextContent("Calendar");
    expect(field("Max requests")).toHaveValue("100");
    expect(field("Warn at (%)")).toHaveValue("70");
    await chooseOption(user, field("Starts again every"), "Hour");
    await user.click(save());

    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0].quota).toEqual([
      { ...twoRules.quota?.[0], ...unlimited },
      { ...twoRules.quota?.[1], ...unlimited, window: "calendar:hour" },
    ]);
  });

  it("deletes a rule after asking", async () => {
    const { user, bodies } = setup(twoRules);
    await user.click(
      await screen.findByRole("button", {
        name: /main-anthropic, Last 5 hours/,
      }),
    );
    await user.click(dialog().getByRole("button", { name: "Delete" }));
    const ask = within(await screen.findByRole("alertdialog"));
    expect(bodies).toHaveLength(0);
    await user.click(ask.getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0].quota.map((q) => q.provider)).toEqual(["zai-coder"]);
  });

  it.each([
    ["Max requests", "1.5", "Must be a whole number from 1"],
    ["Max requests", "0", "Must be a whole number from 1"],
    ["Length", "soon", "Must be a whole number, at most 366 days"],
    ["Length", "9000", "Must be a whole number, at most 366 days"],
    ["Warn at (%)", "101", "Must be between 0 and 100"],
  ])("says at the field that %s = %s is wrong", async (name, bad, message) => {
    const { user, bodies } = setup(config);
    await openNew(user);
    await user.type(field("Max output tokens"), "5");
    await user.clear(field(name));
    await user.type(field(name), bad);
    expect(screen.queryByText(message)).toBeNull();
    await user.click(save());
    expect(field(name)).toHaveAccessibleDescription(message);
    expect(bodies).toHaveLength(0);
  });

  it("wants a credential and at least one limit", async () => {
    const { user, bodies } = setup({ ...config, credentials: [] });
    await openNew(user);
    await user.click(save());
    expect(await screen.findByText("Choose a credential")).toBeInTheDocument();
    expect(screen.getByText("Set at least one limit")).toBeInTheDocument();
    expect(bodies).toHaveLength(0);
  });

  it("keeps the dialog and its input when the hub refuses", async () => {
    const { user } = setup(config, 400, "invalid quota: nope");
    await openNew(user);
    await user.type(field("Max requests"), "5");
    await user.click(save());
    expect(await dialog().findByRole("alert")).toHaveTextContent(
      "invalid quota: nope",
    );
    expect(field("Max requests")).toHaveValue("5");

    // The next dialog starts clean.
    await user.click(dialog().getByRole("button", { name: "Cancel" }));
    await openNew(user);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(field("Max requests")).toHaveValue("");
  });

  it("explains each field at the side", async () => {
    const { user } = setup(config);
    await openNew(user);
    await user.click(
      dialog().getByRole("button", { name: "Help: Window type" }),
    );
    const help = within(
      await screen.findByRole("dialog", { name: "Window type" }),
    );
    expect(help.getByText(/07:00 in Vietnam/)).toBeInTheDocument();
    for (const name of [
      "Credential",
      "Length",
      "Max requests",
      "Max input tokens",
      "Max output tokens",
      "Warn at (%)",
    ])
      expect(
        screen.getByRole("button", { name: `Help: ${name}`, hidden: true }),
      ).toBeInTheDocument();
  });

  it("offers no editor until the config loads, and retries", async () => {
    const user = userEvent.setup();
    let allowed = false;
    renderApp("/app/admin/quota", {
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
      await screen.findByRole("button", { name: "Add quota" }),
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
    const rule = {
      provider: "zai-coder",
      window: "rolling:24h",
      max_requests: 100,
      max_input_tokens: 100,
    };
    const card = async () =>
      within(await screen.findByRole("list", { name: "Quota" })).getByRole(
        "listitem",
      );

    function setupUsage(routes = {}) {
      renderApp("/app/admin/quota", {
        "GET /api/admin/config": () =>
          json<ConfigPayload>({ ...config, quota: [rule] }),
        "GET /api/admin/quota/status": () => json({ quotas: [counter()] }),
        ...routes,
      });
      return userEvent.setup();
    }

    it("shows on the card what is used, however the window is written", async () => {
      setupUsage();
      const usage = within(await card());
      expect(await usage.findByText("90 / 100")).toBeInTheDocument();
      expect(usage.getByText(/Last 24 hours/)).toHaveTextContent(
        "resets in 1h 0m",
      );
      expect(usage.getByText("Exceeded")).toBeInTheDocument();
      expect(usage.getByText("No limit")).toBeInTheDocument();
      expect(
        usage.getByRole("progressbar", { name: "Input tokens quota" }),
      ).toHaveAttribute("aria-valuenow", "100");
    });

    it("says why usage is missing, and still shows the rules", async () => {
      let up = false;
      const user = setupUsage({
        "GET /api/admin/quota/status": () =>
          up
            ? json({ quotas: [counter()] })
            : json({ error: "database is down" }, { status: 503 }),
      });
      expect(await screen.findByRole("alert")).toHaveTextContent(
        "Usage not loaded",
      );
      expect(within(await card()).getAllByText("- / 100")).toHaveLength(2);
      up = true;
      await user.click(screen.getByRole("button", { name: "Retry" }));
      expect(await screen.findByText("90 / 100")).toBeInTheDocument();
    });

    it("asks for no usage without usage.read_all", async () => {
      setupUsage({
        "GET /auth/me": () =>
          json({ ...adminMe, permissions: ["credentials.read"] }),
        "GET /api/admin/quota/status": () => {
          throw new Error("must not be asked");
        },
      });
      expect(within(await card()).getAllByText("- / 100")).toHaveLength(2);
      expect(screen.queryByRole("alert")).toBeNull();
    });
  });
});
