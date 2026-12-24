import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { components } from "@/api/schema";
import { config, kinds } from "@/routes/accounts/fixtures";
import { json } from "@/test/fakeFetch";
import { adminMe, renderApp } from "@/test/renderApp";

type MeResponse = components["schemas"]["MeResponse"];

function renderAs(permissions: string[]) {
  renderApp("/admin/status", {
    "GET /auth/me": () =>
      json<MeResponse>({ id: 2, username: "viewer", permissions }),
    "GET /api/admin/status": () => json({}),
    "GET /api/admin/usage/summary": () =>
      json({ from_ms: 0, to_ms: 0, daily: [], models: [] }),
    "GET /api/admin/requests/recent": () => json({ items: [], total_count: 0 }),
  });
}

describe("Sidebar", () => {
  const open = async (path: string, permissions = adminMe.permissions) => {
    const user = userEvent.setup();
    const view = renderApp(path, {
      "GET /auth/me": () => json<MeResponse>({ ...adminMe, permissions }),
      "GET /api/admin/config": () => json(config),
      "GET /api/admin/status": () => json({}),
      "GET /api/admin/credential-kinds": () => json(kinds),
      "GET /api/admin/keys": () => json([]),
      "GET /api/admin/account/usage": () => json({ providers: [] }),
      "GET /api/admin/users": () => json([]),
      "GET /api/admin/roles": () => json([]),
      "GET /api/admin/permissions": () => json({ names: [] }),
    });
    await screen.findByRole("navigation", { name: "Main" });
    return { user, ...view };
  };
  const pages = (folder: string) =>
    within(screen.getByRole("list", { name: folder }))
      .getAllByRole("link")
      .map((a) => a.textContent);

  it("opens and closes Settings and Access management in place", async () => {
    const { user } = await open("/admin/proxy");
    const settings = screen.getByRole("button", { name: "Settings" });
    expect(settings).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("link", { name: "Keys" })).toBeNull();

    await user.click(settings);
    await user.click(screen.getByRole("button", { name: "Access management" }));
    expect(pages("Settings")).toEqual(["My account", "Appearance", "Keys"]);
    expect(pages("Access management")).toEqual([
      "Users",
      "Roles",
      "Permissions",
    ]);

    await user.click(settings);
    expect(screen.queryByRole("link", { name: "Keys" })).toBeNull();
  });

  it("starts open on one of its pages and marks it", async () => {
    const { user, router } = await open("/admin/settings/users");
    expect(screen.queryByRole("list", { name: "Settings" })).toBeNull();
    await user.click(screen.getByRole("link", { name: "Roles" }));
    expect(
      await screen.findByRole("button", { name: "Add role" }),
    ).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/settings/roles");
    expect(screen.getByRole("link", { name: "Roles" })).toHaveAttribute(
      "aria-current",
      "page",
    );
  });

  it("remembers across reloads which ones were left open", async () => {
    const { user, unmount } = await open("/admin/proxy");
    await user.click(screen.getByRole("button", { name: "Settings" }));
    unmount();
    const again = await open("/admin/proxy");
    expect(pages("Settings")).toContain("Keys");
    await again.user.click(screen.getByRole("button", { name: "Settings" }));
    again.unmount();
    await open("/admin/proxy");
    expect(screen.queryByRole("link", { name: "Keys" })).toBeNull();
  });

  it("widens the icon rail to show the pages", async () => {
    const { user } = await open("/admin/proxy");
    await user.click(screen.getByRole("button", { name: "Collapse sidebar" }));
    await user.click(screen.getByRole("button", { name: "Settings" }));
    expect(
      screen.getByRole("button", { name: "Collapse sidebar" }),
    ).toBeInTheDocument();
    expect(pages("Settings")).toContain("Keys");
  });

  it("nests only what the user's permissions allow", async () => {
    await open("/admin/settings/account", ["usage.read"]);
    expect(pages("Settings")).toEqual(["My account", "Appearance"]);
    expect(
      screen.queryByRole("button", { name: "Access management" }),
    ).toBeNull();
  });

  it.each([
    [["usage.read_all", "users.manage"], "/balances"],
    [["credentials.read", "usage.read_all"], "/credentials"],
    [["keys.manage"], "/settings/account"],
    [[], "/settings/account"],
  ])("starts a user holding %j on %s", async (permissions, to) => {
    const { router } = await open("/admin/", permissions);
    await waitFor(() => expect(router.state.location.pathname).toBe(to));
  });

  it.each([
    ["/admin/settings", "/settings/account"],
    ["/admin/keys", "/settings/keys"],
    ["/admin/users", "/settings/users"],
    ["/admin/account", "/balances"],
  ])("sends %s to %s", async (from, to) => {
    const { router } = await open(from);
    await waitFor(() => expect(router.state.location.pathname).toBe(to));
  });

  it("shows only the pages a usage.read user can open", async () => {
    renderAs(["usage.read"]);
    expect(await screen.findByText("viewer")).toBeInTheDocument();
    for (const name of ["Status", "Usage", "Local usage", "Requests"]) {
      expect(screen.getByRole("link", { name })).toBeInTheDocument();
    }
    for (const name of [
      "Balances & limits",
      "Credentials",
      "Models",
      "Quota",
      "Proxy",
    ]) {
      expect(screen.queryByRole("link", { name })).toBeNull();
    }
  });

  it("shows each page only with its own permission", async () => {
    renderAs(["credentials.read", "usage.read_all"]);
    expect(
      await screen.findByRole("link", { name: "Credentials" }),
    ).toBeInTheDocument();
    for (const name of ["Models", "Quota", "Proxy", "Balances & limits"]) {
      expect(screen.getByRole("link", { name })).toBeInTheDocument();
    }
    expect(screen.queryByRole("link", { name: "Usage" })).toBeNull();
  });
});
