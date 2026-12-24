import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { components } from "@/api/schema";
import { config, kinds } from "@/routes/accounts/fixtures";
import { json } from "@/test/fakeFetch";
import { adminMe, renderApp } from "@/test/renderApp";

type MeResponse = components["schemas"]["MeResponse"];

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
      "GET /api/admin/my-models": () => json([]),
      "GET /api/admin/quota/status": () => json({ items: [] }),
      "GET /api/admin/usage/summary": () =>
        json({ from_ms: 0, to_ms: 0, daily: [], models: [] }),
      "GET /api/admin/requests/recent": () =>
        json({ items: [], total_count: 0 }),
    });
    await screen.findByRole("navigation", { name: "Main" });
    return { user, ...view };
  };
  const pages = (folder: string) =>
    within(screen.getByRole("list", { name: folder }))
      .getAllByRole("link")
      .map((a) => a.textContent);

  const area = (name: string) => screen.getByRole("radio", { name });

  it("opens and closes a folder in place", async () => {
    const { user } = await open("/app/connect");
    const settings = screen.getByRole("button", { name: "Settings" });
    expect(settings).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("link", { name: "Appearance" })).toBeNull();
    await user.click(settings);
    expect(pages("Settings")).toEqual(["My account", "Appearance"]);
    await user.click(settings);
    expect(screen.queryByRole("link", { name: "Appearance" })).toBeNull();
  });

  it("starts open on one of its pages and marks it", async () => {
    const { user, router } = await open("/app/admin/users");
    expect(pages("Access management")).toEqual([
      "Users",
      "Roles",
      "Permissions",
    ]);
    await user.click(screen.getByRole("link", { name: "Roles" }));
    expect(
      await screen.findByRole("button", { name: "Add role" }),
    ).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/admin/roles");
    expect(screen.getByRole("link", { name: "Roles" })).toHaveAttribute(
      "aria-current",
      "page",
    );
  });

  it("remembers across reloads which ones were left open", async () => {
    const { user, unmount } = await open("/app/connect");
    await user.click(screen.getByRole("button", { name: "Settings" }));
    unmount();
    const again = await open("/app/connect");
    expect(pages("Settings")).toContain("Appearance");
    await again.user.click(screen.getByRole("button", { name: "Settings" }));
    again.unmount();
    await open("/app/connect");
    expect(screen.queryByRole("link", { name: "Appearance" })).toBeNull();
  });

  it("widens the icon rail to show the pages", async () => {
    const { user } = await open("/app/connect");
    await user.click(screen.getByRole("button", { name: "Collapse sidebar" }));
    // The rail offers the area the user is not in.
    expect(screen.getByRole("link", { name: "Admin" })).toHaveAttribute(
      "href",
      "/app/admin",
    );
    await user.click(screen.getByRole("button", { name: "Settings" }));
    expect(
      screen.getByRole("button", { name: "Collapse sidebar" }),
    ).toBeInTheDocument();
    expect(pages("Settings")).toContain("Appearance");
  });

  it("switches between the user's pages and the hub's", async () => {
    const { user, router } = await open("/app/keys");
    expect(area("Personal")).toBeChecked();
    expect(area("Admin")).not.toBeChecked();
    expect(screen.queryByRole("link", { name: "Credentials" })).toBeNull();
    await user.click(area("Admin"));
    expect(
      await screen.findByRole("link", { name: "Credentials" }),
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/admin/status"),
    );
    expect(screen.queryByRole("link", { name: "Keys" })).toBeNull();
    expect(area("Admin")).toBeChecked();
    expect(area("Personal")).not.toBeChecked();
  });

  it("shows a plain user only their own pages", async () => {
    await open("/app/connect", ["usage.read", "keys.manage"]);
    expect(screen.queryByRole("radio", { name: "Admin" })).toBeNull();
    for (const name of ["Overview", "Requests", "Usage", "Keys", "Models"])
      expect(screen.getByRole("link", { name })).toBeInTheDocument();
    for (const name of ["Extension", "MCP", "Status"])
      expect(screen.queryByRole("link", { name })).toBeNull();
  });

  it("does not open an admin page without its permission", async () => {
    await open("/app/admin/users", ["usage.read"]);
    expect(
      await screen.findByText("You may not open this page"),
    ).toBeInTheDocument();
  });

  it.each([
    [["usage.read_all", "users.manage"], "/admin/status"],
    [["credentials.read"], "/admin/credentials"],
    [["users.manage"], "/admin/users"],
    [["keys.manage"], "/"],
  ])("opens the admin area for %j on %s", async (permissions, to) => {
    const { router } = await open("/app/admin", permissions);
    await waitFor(() => expect(router.state.location.pathname).toBe(to));
  });

  it.each([
    ["/app/settings", "/settings/account"],
    ["/app/settings/keys", "/keys"],
    ["/app/settings/roles/1", "/admin/roles/1"],
    ["/app/users", "/admin/users"],
    ["/app/account", "/admin/balances"],
  ])("sends %s to %s", async (from, to) => {
    const { router } = await open(from);
    await waitFor(() => expect(router.state.location.pathname).toBe(to));
  });

  it("says when there is no such page", async () => {
    renderApp("/app/nope", {});
    expect(
      await screen.findByText("There is no such page"),
    ).toBeInTheDocument();
  });
});
