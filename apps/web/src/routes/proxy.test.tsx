import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { components } from "@/api/schema";
import { json } from "@/test/fakeFetch";
import { renderApp } from "@/test/renderApp";
import { config } from "./accounts/fixtures";

type Schemas = components["schemas"];
type ConfigPayload = Schemas["ConfigPayload"];
type Settings = Schemas["SettingsPayload"];

const current: ConfigPayload = config;

/** The config the daemon returns after applying `body`. */
function applied(stored: ConfigPayload, body: Settings): ConfigPayload {
  const { affinity, router, ...rest } = body;
  return {
    ...stored,
    ...rest,
    ...(affinity ? { affinity } : {}),
    ...(router ? { router } : {}),
  };
}

function setup(
  respond?: (body: Settings) => Response,
  managed = false,
  stored: ConfigPayload = current,
) {
  const user = userEvent.setup();
  const bodies: Settings[] = [];
  const view = renderApp("/app/admin/proxy", {
    "GET /api/admin/config": () => json<ConfigPayload>(stored),
    "GET /api/admin/status": () => json({ managed_by_container: managed }),
    "PUT /api/admin/settings": async (req) => {
      const body = (await req.clone().json()) as Settings;
      bodies.push(body);
      return respond?.(body) ?? json<ConfigPayload>(applied(stored, body));
    },
  });
  return { user, bodies, ...view };
}

const save = () => screen.getByRole("button", { name: "Save" });

describe("Proxy screen", () => {
  it("shows the current settings", async () => {
    setup();
    expect(await screen.findByLabelText("Port")).toHaveValue(8787);
    // Database paths are server deployment settings, not editable here.
    expect(screen.queryByLabelText(/database path/i)).toBeNull();
    expect(screen.queryByText(/Restart required/)).not.toBeInTheDocument();
  });

  it("shows the port read-only when the proxy runs in a container", async () => {
    const { bodies } = setup(undefined, true);

    expect(
      await screen.findByText(/managed by the Docker setup/),
    ).toBeInTheDocument();

    expect(screen.getByLabelText("Port")).toBeDisabled();

    // Nothing was edited, so there is no Save bar and no request is sent.
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    expect(bodies).toHaveLength(0);
  });

  it("keeps fields editable outside a container", async () => {
    setup();

    expect(await screen.findByLabelText("Port")).toBeEnabled();
    expect(
      screen.queryByText(/managed by the Docker setup/),
    ).not.toBeInTheDocument();
  });

  it("sends the original port when a port edit predates the container-managed status", async () => {
    let managed = false;
    const user = userEvent.setup();
    const bodies: Settings[] = [];
    const view = renderApp("/app/admin/proxy", {
      "GET /api/admin/config": () => json<ConfigPayload>(current),
      "GET /api/admin/status": () => json({ managed_by_container: managed }),
      "PUT /api/admin/settings": async (req) => {
        const body = (await req.clone().json()) as Settings;
        bodies.push(body);
        return json<ConfigPayload>(applied(current, body));
      },
    });

    // Edit while the screen is not yet known to be container-managed.
    const port = await screen.findByLabelText("Port");
    await user.clear(port);
    await user.type(port, "9000");

    // The status then resolves to container-managed; the fields become
    // read-only but the draft is still dirty, so Save stays enabled.
    managed = true;
    await view.queryClient.refetchQueries({ queryKey: ["status"] });
    expect(
      await screen.findByText(/managed by the Docker setup/),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Port")).toBeDisabled();

    await user.click(save());

    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).toEqual({
      port: 8787,
      affinity: { enabled: true, headers: [] },
      router: { num_retries: 0, request_timeout_secs: null },
    });
    expect(screen.queryByText(/Restart required/)).not.toBeInTheDocument();
  });

  it("saves affinity and retries when container-managed, keeping the port", async () => {
    const { user, bodies } = setup(undefined, true);
    const retries = await screen.findByLabelText("Retries");
    await screen.findByText(/managed by the Docker setup/);
    expect(retries).toBeEnabled();
    expect(screen.getByLabelText("Port")).toBeDisabled();

    await user.clear(retries);
    await user.type(retries, "2");
    await user.type(screen.getByLabelText("Affinity headers"), "x-session");
    await user.click(save());

    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).toEqual({
      port: 8787,
      affinity: { enabled: true, headers: ["x-session"] },
      router: { num_retries: 2, request_timeout_secs: null },
    });
    expect(await screen.findByText("Proxy saved")).toBeInTheDocument();
    expect(screen.queryByText(/Restart required/)).not.toBeInTheDocument();
    expect(screen.queryByText("Unsaved changes")).not.toBeInTheDocument();
  });

  it("shows affinity and retry settings from the config", async () => {
    setup(undefined, false, {
      ...current,
      affinity: { enabled: false, headers: ["x-session", "x-user"] },
      router: { num_retries: 2, request_timeout_secs: 90 },
    });
    expect(await screen.findByLabelText("Sticky sessions")).not.toBeChecked();
    expect(screen.getByLabelText("Affinity headers")).toHaveValue(
      "x-session\nx-user",
    );
    expect(screen.getByLabelText("Retries")).toHaveValue("2");
    expect(screen.getByLabelText("Request timeout (seconds)")).toHaveValue(
      "90",
    );
  });

  it("saves affinity and router through PUT /api/admin/settings", async () => {
    const { user, bodies } = setup();
    await user.click(await screen.findByLabelText("Sticky sessions"));
    await user.type(screen.getByLabelText("Affinity headers"), "x-session");
    await user.type(screen.getByLabelText("Retries"), "{Backspace}3");
    await user.type(screen.getByLabelText("Request timeout (seconds)"), "60");
    await user.click(save());

    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).toEqual({
      port: 8787,
      affinity: { enabled: false, headers: ["x-session"] },
      router: { num_retries: 3, request_timeout_secs: 60 },
    });
    expect(await screen.findByText("Proxy saved")).toBeInTheDocument();
  });

  it.each([
    ["Retries", "6", "Retries must be a whole number from 0 to 5"],
    ["Request timeout (seconds)", "0", "Timeout must be 1 to 3600 seconds"],
  ])("rejects %s = %s", async (label, value, message) => {
    const { user, bodies } = setup();
    const input = await screen.findByLabelText(label);
    await user.clear(input);
    await user.type(input, value);
    await user.click(save());
    expect(await screen.findByText(message)).toBeVisible();
    expect(bodies).toHaveLength(0);
  });

  it("shows a restart notice after saving a changed port", async () => {
    const { user, bodies } = setup();
    const port = await screen.findByLabelText("Port");
    await user.clear(port);
    await user.type(port, "9000");
    await user.click(save());

    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).toEqual({
      port: 9000,
      affinity: { enabled: true, headers: [] },
      router: { num_retries: 0, request_timeout_secs: null },
    });
    expect(await screen.findByText(/Restart required/)).toBeVisible();
    expect(screen.queryByText("Unsaved changes")).not.toBeInTheDocument();
  });

  it("shows no restart notice when a save changes nothing that needs one", async () => {
    const { user, bodies } = setup();
    await user.type(await screen.findByLabelText("Retries"), "{Backspace}1");
    await user.click(save());
    await waitFor(() => expect(bodies).toHaveLength(1));
    await waitFor(() =>
      expect(screen.queryByText("Unsaved changes")).not.toBeInTheDocument(),
    );
    expect(screen.queryByText(/Restart required/)).not.toBeInTheDocument();
  });

  it("rejects an out-of-range port before sending", async () => {
    const { user, bodies } = setup();
    const port = await screen.findByLabelText("Port");
    await user.clear(port);
    await user.type(port, "70000");
    await user.click(save());
    expect(await screen.findByText(/Port must be/)).toBeVisible();
    expect(bodies).toHaveLength(0);
  });

  it("keeps the edits and shows the message on a 400", async () => {
    const { user } = setup(() =>
      json<Schemas["ErrorEnvelope"]>(
        { error: { type: "invalid_request", message: "port in use" } },
        { status: 400 },
      ),
    );
    const port = await screen.findByLabelText("Port");
    await user.clear(port);
    await user.type(port, "9000");
    await user.click(save());
    expect(await screen.findByRole("alert")).toHaveTextContent("port in use");
    expect(screen.getByLabelText("Port")).toHaveValue(9000);
  });

  it("asks before navigating away with unsaved changes", async () => {
    const { user, router } = setup();
    const port = await screen.findByLabelText("Port");
    await user.type(port, "1");
    await user.click(screen.getByRole("link", { name: "Models" }));
    expect(await screen.findByRole("alertdialog")).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/admin/proxy");
  });

  it("does not block navigation after a successful save", async () => {
    let stored = current;
    const user = userEvent.setup();
    const view = renderApp("/app/admin/proxy", {
      "GET /api/admin/config": () => json<ConfigPayload>(stored),
      "PUT /api/admin/settings": async (req) => {
        const body = (await req.json()) as Settings;
        stored = applied(stored, body);
        return json<ConfigPayload>(stored);
      },
      "GET /api/admin/status": () => json({}),
      "GET /api/admin/usage/summary": () =>
        json({ from_ms: 0, to_ms: 0, daily: [], models: [] }),
      "GET /api/admin/requests/recent": () =>
        json({ items: [], total_count: 0 }),
    });
    const port = await screen.findByLabelText("Port");
    await user.clear(port);
    await user.type(port, "9000");
    await user.click(save());
    await screen.findByText(/Restart required/);

    await user.click(screen.getByRole("link", { name: "Status" }));
    await waitFor(() =>
      expect(view.router.state.location.pathname).toBe("/admin/status"),
    );
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("keeps edits made while the save is in flight", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let stored = current;
    const user = userEvent.setup();
    renderApp("/app/admin/proxy", {
      "GET /api/admin/config": () => json<ConfigPayload>(stored),
      "GET /api/admin/status": () => json({}),
      "PUT /api/admin/settings": async (req) => {
        const body = (await req.json()) as Settings;
        await gate;
        stored = applied(stored, body);
        return json<ConfigPayload>(stored);
      },
    });
    const headers = await screen.findByLabelText("Affinity headers");
    await user.type(headers, "x-a");
    await user.click(save());
    await user.type(headers, "b");
    release();

    await waitFor(() => expect(save()).toBeEnabled());
    expect(screen.getByLabelText("Affinity headers")).toHaveValue("x-ab");
    expect(screen.getByText("Unsaved changes")).toBeInTheDocument();
  });

  it("offers no editor until the config loads, and retries", async () => {
    const user = userEvent.setup();
    let allowed = false;
    renderApp("/app/admin/proxy", {
      "GET /api/admin/status": () => json({}),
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
    expect(await screen.findByLabelText("Port")).toBeInTheDocument();
  });

  it("fills in defaults for a config without affinity or router", async () => {
    const { user, bodies } = setup(undefined, false, {
      port: 8787,
      credentials: [],
    } as ConfigPayload);
    const port = await screen.findByLabelText("Port");
    await user.clear(port);
    await user.type(port, "9000");
    await user.click(save());
    await waitFor(() =>
      expect(bodies).toEqual([
        {
          port: 9000,
          affinity: { enabled: false, headers: [] },
          router: { num_retries: 0, request_timeout_secs: null },
        },
      ]),
    );
  });

  it("explains every setting", async () => {
    const { user } = setup();
    await screen.findByLabelText("Port");
    for (const [name, text] of [
      ["Port", /needs a restart/],
      ["Sticky sessions", /faster and cheaper/],
      ["Affinity headers", /x-session-id/],
      ["Retries", /half a second/],
      ["Request timeout (seconds)", /504/],
    ] as const) {
      await user.click(screen.getByRole("button", { name: `Help: ${name}` }));
      const help = within(await screen.findByRole("dialog", { name }));
      expect(help.getByText(text)).toBeInTheDocument();
    }
  });
});
