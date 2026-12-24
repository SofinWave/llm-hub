import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { components } from "@/api/schema";
import { type FakeRoutes, json } from "@/test/fakeFetch";
import { adminMe, renderApp } from "@/test/renderApp";

type Schemas = components["schemas"];

const bob: Schemas["UserPayload"] = {
  id: 2,
  username: "bob",
  is_active: true,
  created_at_ms: 0,
  roles: ["user"],
  permissions: [],
};

const request: Schemas["RecentRequestItem"] = {
  id: "r1",
  user_id: 2,
  model: "smart",
  provider: "zai",
  status: "completed",
  started_at_ms: 1_700_000_000_000,
  cost_usd: 0.5,
};

const day: Schemas["DailyUsageRow"] = {
  date: "2026-12-24",
  requests: 3,
  input_tokens: 10,
  output_tokens: 5,
  cache_read_tokens: 0,
  cache_creation_tokens: 0,
  cost_usd: 1.25,
};

/** Renders `path`, noting the `user` each usage endpoint is asked for. */
function open(path: string, over: FakeRoutes = {}) {
  const asked: Record<string, string | null> = {};
  const note = (name: string, body: unknown) => (req: Request) => {
    asked[name] = new URL(req.url).searchParams.get("user");
    return json(body);
  };
  const view = renderApp(path, {
    "GET /api/admin/users": () => json([bob]),
    "GET /api/admin/users/2/keys": () => json([]),
    "GET /api/admin/keys": () => json([]),
    "GET /api/admin/my-models": () => json(["glm-*", "smart"]),
    "GET /api/admin/requests/recent": note("requests", {
      total_count: 1,
      items: [request],
    }),
    "GET /api/admin/usage/summary": note("usage", {
      from_ms: 0,
      to_ms: 0,
      daily: [day],
      models: [],
    }),
    "GET /api/admin/collected-usage/summary": note("local", {
      total: {},
      daily: [],
      machines: [],
      models: [],
      projects: [],
      options: { machines: [], sources: [], models: [], projects: [] },
    }),
    ...over,
  });
  return { asked, user: userEvent.setup(), ...view };
}

describe("Personal and admin areas", () => {
  it("starts everyone on their own use of the hub", async () => {
    const { asked } = open("/app/");
    expect(await screen.findByText("$1.25")).toBeInTheDocument();
    expect(await screen.findByText("smart")).toBeInTheDocument();
    const me = String(adminMe.id);
    expect(asked).toEqual({ usage: me, requests: me });
    // No key yet, so the first steps are offered.
    expect(
      await screen.findByRole("link", { name: "1. Create a key" }),
    ).toHaveAttribute("href", "/app/keys");
  });

  it("offers no first steps once there is a live key", async () => {
    open("/app/", {
      "GET /api/admin/keys": () =>
        json([{ id: 1, name: "k", prefix: "p", created_at_ms: 0 }]),
    });
    await screen.findByText("$1.25");
    expect(screen.queryByText("Get started")).toBeNull();
  });

  it.each([
    ["requests", "requests"],
    ["usage", "usage"],
    ["local-usage", "local"],
  ])(
    "asks for the user's own rows on /%s, for all under /admin",
    async (page, name) => {
      const own = open(`/app/${page}`);
      await waitFor(() => expect(own.asked[name]).toBe(String(adminMe.id)));
      expect(screen.queryByRole("combobox", { name: "User" })).toBeNull();
      own.unmount();

      const all = open(`/app/admin/${page}`);
      await waitFor(() => expect(all.asked[name]).toBeNull());
      await all.user.click(
        await screen.findByRole("combobox", { name: "User" }),
      );
      await all.user.click(await screen.findByRole("option", { name: "bob" }));
      await waitFor(() => expect(all.asked[name]).toBe("2"));
      expect(all.router.state.location.search).toEqual({ user: 2 });
    },
  );

  it("names whose request it was in the admin list", async () => {
    open("/app/admin/requests");
    const row = await screen.findByRole("row", { name: /smart/ });
    expect(await within(row).findByText("bob")).toBeInTheDocument();
  });

  it("lists the models the user may use", async () => {
    open("/app/models");
    const smart = await screen.findByText("smart");
    const item = within(smart.closest("li") as HTMLElement);
    expect(item.getByRole("link", { name: "Connect a tool" })).toHaveAttribute(
      "href",
      "/app/connect?model=smart",
    );
    expect(screen.getByText(/Any name of this shape/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Manage models" })).toHaveAttribute(
      "href",
      "/app/admin/models",
    );
  });

  it("says what to do when the user may use no model", async () => {
    open("/app/models", {
      "GET /auth/me": () => json({ ...adminMe, permissions: [] }),
      "GET /api/admin/my-models": () => json([]),
    });
    expect(
      await screen.findByText("No models for you yet"),
    ).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Manage models" })).toBeNull();
  });
});
