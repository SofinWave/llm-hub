import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { components } from "@/api/schema";
import { type FakeRoutes, json } from "@/test/fakeFetch";
import { renderApp } from "@/test/renderApp";

type Schemas = components["schemas"];
type User = Schemas["UserPayload"];
type Role = Schemas["RolePayload"];

const GLOB = "llm.invoke:zai/glm-*";

const person = (id: number, username: string, over: Partial<User>): User => ({
  id,
  username,
  is_active: true,
  created_at_ms: 1_700_000_000_000,
  roles: [],
  permissions: [],
  ...over,
});

const users = [
  person(2, "alice", { roles: ["viewer"] }),
  person(3, "bob", { roles: ["viewer"], permissions: ["usage.read"] }),
  person(4, "carol", { permissions: [GLOB], is_active: false }),
];

function setup(path: string, overrides: FakeRoutes = {}) {
  let roles: Role[] = [
    { id: 1, name: "admin", permissions: ["usage.read", "users.manage"] },
    { id: 2, name: "viewer", permissions: ["usage.read"] },
  ];
  const sent: { call: string; body?: unknown }[] = [];
  const view = renderApp(`/admin/settings/${path}`, {
    "GET /api/admin/users": () => json<User[]>(users),
    "GET /api/admin/roles": () => json<Role[]>(roles),
    "GET /api/admin/permissions": () =>
      json<Schemas["PermissionCatalogue"]>({
        names: ["usage.read", "keys.manage", "users.manage"],
      }),
    "POST /api/admin/roles": async (req) => {
      sent.push({ call: "POST", body: await req.json() });
      return json<Role>(
        { id: 9, name: "ops", permissions: [] },
        { status: 201 },
      );
    },
    "PUT /api/admin/roles/2": async (req) => {
      const body = (await req.json()) as Schemas["RoleRequest"];
      sent.push({ call: "PUT", body });
      roles = roles.map((r) =>
        r.id === 2 ? { ...r, permissions: body.permissions ?? [] } : r,
      );
      return new Response(null, { status: 204 });
    },
    "DELETE /api/admin/roles/2": () => {
      sent.push({ call: "DELETE" });
      roles = roles.filter((r) => r.id !== 2);
      return new Response(null, { status: 204 });
    },
    ...overrides,
  });
  return { user: userEvent.setup(), sent, ...view };
}

const card = async (title: string) => {
  const heading = await screen.findByRole("heading", { name: title });
  return within(heading.closest('[data-slot="card"]') as HTMLElement);
};

describe("Roles screen", () => {
  it("counts each role's permissions and users, and opens it", async () => {
    const { user, router } = setup("roles");
    await waitFor(() =>
      expect(
        screen.getByRole("row", { name: "viewer 1 2" }),
      ).toBeInTheDocument(),
    );
    expect(screen.getByRole("row", { name: "admin 2 0" })).toBeInTheDocument();
    await user.click(screen.getByRole("link", { name: "viewer" }));
    expect(
      await screen.findByRole("heading", { name: "viewer" }),
    ).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/settings/roles/2");
    expect(screen.getByRole("link", { name: "Users" })).toBeInTheDocument();
  });

  it("opens a role from anywhere on its row", async () => {
    const { user, router } = setup("roles");
    const row = await screen.findByRole("row", { name: /^viewer/ });
    await user.click(within(row).getByRole("cell", { name: "1" }));
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/settings/roles/2"),
    );
  });

  it("creates a role", async () => {
    const { user, sent } = setup("roles");
    await user.click(await screen.findByRole("button", { name: "Add role" }));
    const dialog = within(
      await screen.findByRole("dialog", { name: "Add role" }),
    );
    expect(dialog.getByRole("button", { name: "Save" })).toBeDisabled();
    await user.type(dialog.getByLabelText("Name"), " ops ");
    await user.click(
      await dialog.findByRole("checkbox", { name: "usage.read" }),
    );
    await user.click(dialog.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    expect(sent).toEqual([
      { call: "POST", body: { name: "ops", permissions: ["usage.read"] } },
    ]);
  });

  it("keeps the dialog when the server refuses, and forgets a cancelled role", async () => {
    const { user } = setup("roles", {
      "POST /api/admin/roles": () =>
        json({ error: "name is taken" }, { status: 409 }),
    });
    await user.click(await screen.findByRole("button", { name: "Add role" }));
    await user.type(await screen.findByLabelText("Name"), "viewer");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("name is taken");
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: "Add role" }));
    expect(await screen.findByLabelText("Name")).toHaveValue("");
  });

  it("says why the roles could not be loaded, and retries", async () => {
    let up = false;
    const { user } = setup("roles", {
      "GET /api/admin/roles": () =>
        up
          ? json<Role[]>([{ id: 2, name: "viewer", permissions: [] }])
          : json({ error: "database is down" }, { status: 503 }),
    });
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "database is down",
    );
    up = true;
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(
      await screen.findByRole("link", { name: "viewer" }),
    ).toBeInTheDocument();
  });
});

describe("Role detail", () => {
  it("lists the role's users and saves changed permissions", async () => {
    const { user, sent } = setup("roles/2");
    const holders = await card("Users with this role");
    expect(await holders.findByText("alice")).toBeInTheDocument();
    expect(holders.queryByText("carol")).toBeNull();

    const usage = await screen.findByRole("checkbox", { name: "usage.read" });
    expect(usage).toBeChecked();
    expect(usage).toHaveAccessibleDescription(
      "See status, requests and usage, limited to their own.",
    );
    await user.click(screen.getByRole("checkbox", { name: "keys.manage" }));
    expect(screen.getByRole("button", { name: "Delete role" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(
        screen.queryByRole("region", { name: "Unsaved changes" }),
      ).toBeNull(),
    );
    expect(sent).toEqual([
      {
        call: "PUT",
        body: { name: "viewer", permissions: ["usage.read", "keys.manage"] },
      },
    ]);
    expect(screen.getByRole("checkbox", { name: "keys.manage" })).toBeChecked();
  });

  it("keeps the edits when saving is refused, until they are discarded", async () => {
    const { user } = setup("roles/2", {
      "PUT /api/admin/roles/2": () =>
        json({ error: "database is locked" }, { status: 500 }),
    });
    const usage = await screen.findByRole("checkbox", { name: "usage.read" });
    await user.click(usage);
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "database is locked",
    );
    expect(usage).not.toBeChecked();
    await user.click(screen.getByRole("button", { name: "Discard" }));
    expect(usage).toBeChecked();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("shows the admin role without a way to change it", async () => {
    setup("roles/1");
    const permissions = await card("Permissions");
    expect(
      permissions.getByRole("link", { name: "users.manage" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.queryByRole("button", { name: "Delete role" })).toBeNull();
  });

  it("deletes the role after confirming and returns to the list", async () => {
    const { user, sent, router } = setup("roles/2");
    const remove = await screen.findByRole("button", { name: "Delete role" });
    await user.click(remove);
    await user.click(await screen.findByRole("button", { name: "Cancel" }));
    expect(sent).toEqual([]);

    await user.click(remove);
    const confirm = within(await screen.findByRole("alertdialog"));
    await user.click(confirm.getByRole("button", { name: "Delete" }));
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/settings/roles"),
    );
    expect(sent).toEqual([{ call: "DELETE" }]);
    expect(
      await screen.findByRole("link", { name: "admin" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "viewer" })).toBeNull();
  });

  it("says why a role could not be deleted", async () => {
    const { user } = setup("roles/2", {
      "DELETE /api/admin/roles/2": () =>
        json({ error: "role is in use" }, { status: 409 }),
    });
    await user.click(
      await screen.findByRole("button", { name: "Delete role" }),
    );
    const confirm = within(await screen.findByRole("alertdialog"));
    await user.click(confirm.getByRole("button", { name: "Delete" }));
    expect(await confirm.findByRole("alert")).toHaveTextContent(
      "role is in use",
    );
  });

  it("says when there is no such role", async () => {
    setup("roles/77");
    expect(
      await screen.findByText("This role does not exist"),
    ).toBeInTheDocument();
  });
});

describe("Permissions screens", () => {
  it("lists the catalogue and granted model globs with their holders", async () => {
    setup("permissions");
    expect(
      await screen.findByRole("row", { name: /^usage\.read .* 2 2$/ }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("row", { name: /^keys\.manage .* 0 0$/ }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("row", {
        name: `${GLOB} Call models matching zai/glm-* through /v1. 0 1`,
      }),
    ).toBeInTheDocument();
  });

  it("shows which roles and users hold a permission, and how", async () => {
    const { user, router } = setup("permissions");
    await user.click(await screen.findByRole("link", { name: "usage.read" }));
    const holders = await card("Users with this permission");
    const rows = holders.getAllByRole("listitem").map((li) => li.textContent);
    expect(rows).toEqual([
      "alicethrough role viewer",
      "bobgiven directly, through role viewer",
    ]);
    const roles = await card("Roles with this permission");
    await user.click(roles.getByRole("link", { name: "viewer" }));
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/settings/roles/2"),
    );
  });

  it("opens a model glob by address", async () => {
    setup(`permissions/detail?name=${encodeURIComponent(GLOB)}`);
    const holders = await card("Users with this permission");
    expect(holders.getByText("carol")).toBeInTheDocument();
    expect(holders.getByText("Inactive")).toBeInTheDocument();
    expect(
      (await card("Roles with this permission")).getByText("None"),
    ).toBeInTheDocument();
  });

  it("goes to the list when no permission is named", async () => {
    const { router } = setup("permissions/detail");
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/settings/permissions"),
    );
  });

  it("retries what failed to load", async () => {
    let up = false;
    const { user } = setup("permissions", {
      "GET /api/admin/users": () =>
        up ? json(users) : json({ error: "database is down" }, { status: 503 }),
    });
    await screen.findByRole("alert");
    up = true;
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(
      await screen.findByRole("link", { name: "usage.read" }),
    ).toBeInTheDocument();
  });
});
