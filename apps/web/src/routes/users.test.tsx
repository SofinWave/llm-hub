import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { components } from "@/api/schema";
import { type FakeRoutes, json } from "@/test/fakeFetch";
import { renderApp } from "@/test/renderApp";

type Schemas = components["schemas"];
type User = Schemas["UserPayload"];
type Role = Schemas["RolePayload"];

const alice: User = {
  id: 2,
  username: "alice",
  is_active: true,
  created_at_ms: 1_700_000_000_000,
  roles: ["viewer"],
  permissions: [],
};

const roles: Role[] = [
  { id: 1, name: "admin", permissions: ["keys.manage", "users.manage"] },
  { id: 2, name: "viewer", permissions: ["usage.read"] },
];

function setup() {
  const user = userEvent.setup();
  let users: User[] = [alice];
  const updates: Schemas["UpdateUserRequest"][] = [];
  const deletedRoles: string[] = [];
  const view = renderApp("/admin/users", {
    "GET /api/admin/users": () => json<User[]>(users),
    "GET /api/admin/roles": () => json<Role[]>(roles),
    "GET /api/admin/permissions": () =>
      json<Schemas["PermissionCatalogue"]>({
        names: ["llm.invoke:*", "usage.read", "keys.manage", "users.manage"],
      }),
    "PUT /api/admin/users/2": async (req) => {
      const body = (await req.clone().json()) as Schemas["UpdateUserRequest"];
      updates.push(body);
      users = users.map((u) =>
        u.id === 2 ? { ...u, is_active: body.is_active ?? u.is_active } : u,
      );
      return json<User>(users[0]);
    },
    "DELETE /api/admin/roles/2": (req) => {
      deletedRoles.push(new URL(req.url).pathname);
      return new Response(null, { status: 204 });
    },
  });
  return { user, updates, deletedRoles, ...view };
}

/** Records every create and update, answering with success unless overridden. */
function setupForms(overrides: FakeRoutes = {}) {
  const user = userEvent.setup();
  let users: User[] = [alice];
  const sent: { call: string; body: unknown }[] = [];
  const record =
    (respond: (body: Record<string, unknown>) => Response) =>
    async (req: Request) => {
      const body = (await req.json()) as Record<string, unknown>;
      sent.push({ call: `${req.method} ${new URL(req.url).pathname}`, body });
      return respond(body);
    };
  const view = renderApp("/admin/users", {
    "GET /api/admin/users": () => json<User[]>(users),
    "GET /api/admin/roles": () => json<Role[]>(roles),
    "GET /api/admin/permissions": () =>
      json<Schemas["PermissionCatalogue"]>({
        names: ["usage.read", "keys.manage"],
      }),
    "POST /api/admin/users": record((body) => {
      const bob = { ...alice, id: 9, username: String(body.username) };
      users = [...users, bob];
      return json<User>(bob, { status: 201 });
    }),
    "PUT /api/admin/users/2": record(() => json<User>(alice)),
    "POST /api/admin/roles": record(() =>
      json<Role>({ id: 9, name: "ops", permissions: [] }, { status: 201 }),
    ),
    ...overrides,
  });
  return { user, sent, ...view };
}

describe("Users & Roles screen", () => {
  it("deactivates a user", async () => {
    const { user, updates } = setup();
    await user.click(
      await screen.findByRole("button", { name: "Deactivate alice" }),
    );
    await waitFor(() => expect(updates).toEqual([{ is_active: false }]));
    expect(
      await screen.findByRole("button", { name: "Activate alice" }),
    ).toBeInTheDocument();
  });

  it("offers no delete for the admin role", async () => {
    setup();
    expect(
      await screen.findByRole("button", { name: "Delete role viewer" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Delete role admin" }),
    ).toBeNull();
  });

  it("deletes a role after confirming", async () => {
    const { user, deletedRoles } = setup();
    await user.click(
      await screen.findByRole("button", { name: "Delete role viewer" }),
    );
    const confirm = await screen.findByRole("alertdialog");
    await user.click(within(confirm).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(deletedRoles).toEqual(["/api/admin/roles/2"]));
  });

  it("creates a user with the chosen role, permission and model glob", async () => {
    const { user, sent } = setupForms();
    await user.click(await screen.findByRole("button", { name: "Add user" }));
    const dialog = within(
      await screen.findByRole("dialog", { name: "Add user" }),
    );
    await user.type(dialog.getByLabelText("Username"), " bob ");
    await user.type(dialog.getByLabelText("Password"), "hunter2222");
    await user.click(await dialog.findByRole("checkbox", { name: "viewer" }));
    await user.click(dialog.getByRole("checkbox", { name: "keys.manage" }));
    await user.click(dialog.getByRole("checkbox", { name: "usage.read" }));
    await user.click(dialog.getByRole("checkbox", { name: "usage.read" }));
    await user.type(dialog.getByLabelText("Model glob"), "glm-*{Enter}");
    expect(sent).toEqual([]);
    await user.click(dialog.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    expect(sent).toEqual([
      {
        call: "POST /api/admin/users",
        body: {
          username: "bob",
          password: "hunter2222",
          roles: ["viewer"],
          permissions: ["keys.manage", "llm.invoke:glm-*"],
        },
      },
    ]);
    expect(
      await screen.findByRole("button", { name: "Edit bob" }),
    ).toBeInTheDocument();
  });

  it("keeps the dialog and its values when the server refuses a new user", async () => {
    const { user } = setupForms({
      "POST /api/admin/users": () =>
        json({ error: "username is taken" }, { status: 409 }),
    });
    await user.click(await screen.findByRole("button", { name: "Add user" }));
    const dialog = within(await screen.findByRole("dialog"));
    await user.type(dialog.getByLabelText("Username"), "alice");
    await user.type(dialog.getByLabelText("Password"), "hunter2222");
    await user.click(dialog.getByRole("button", { name: "Save" }));

    const alert = await dialog.findByRole("alert");
    expect(alert).toHaveTextContent("Not saved");
    expect(alert).toHaveTextContent("username is taken");
    expect(dialog.getByLabelText("Username")).toHaveValue("alice");
  });

  it("edits only roles and permissions, starting from the stored ones", async () => {
    const { user, sent } = setupForms();
    await user.click(await screen.findByRole("button", { name: "Edit alice" }));
    const dialog = within(
      await screen.findByRole("dialog", { name: "Edit alice" }),
    );
    expect(dialog.queryByLabelText("Username")).not.toBeInTheDocument();
    expect(dialog.queryByLabelText(/password/i)).not.toBeInTheDocument();
    expect(
      await dialog.findByRole("checkbox", { name: "viewer" }),
    ).toBeChecked();
    expect(dialog.getByRole("checkbox", { name: "admin" })).not.toBeChecked();
    await user.click(dialog.getByRole("checkbox", { name: "viewer" }));
    await user.click(dialog.getByRole("checkbox", { name: "admin" }));
    await user.click(dialog.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(sent).toEqual([
        {
          call: "PUT /api/admin/users/2",
          body: { roles: ["admin"], permissions: [] },
        },
      ]),
    );
  });

  it("resets a password without touching roles", async () => {
    const { user, sent } = setupForms();
    await user.click(
      await screen.findByRole("button", { name: "Reset password for alice" }),
    );
    const dialog = within(
      await screen.findByRole("dialog", { name: "Reset password for alice" }),
    );
    expect(dialog.queryByRole("checkbox")).not.toBeInTheDocument();
    await user.type(dialog.getByLabelText("New password"), "fresh-secret");
    await user.click(dialog.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(sent).toEqual([
        {
          call: "PUT /api/admin/users/2",
          body: { password: "fresh-secret" },
        },
      ]),
    );
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
  });

  it("forgets a cancelled user", async () => {
    const { user, sent } = setupForms();
    const add = await screen.findByRole("button", { name: "Add user" });
    await user.click(add);
    await user.type(await screen.findByLabelText("Username"), "typo");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await user.click(add);
    expect(await screen.findByLabelText("Username")).toHaveValue("");
    expect(sent).toEqual([]);
  });

  it("shows when a user last signed in", async () => {
    const at = new Date(2026, 0, 2, 3, 4, 5).getTime();
    setupForms({
      "GET /api/admin/users": () =>
        json<User[]>([
          alice,
          { ...alice, id: 3, username: "carol", last_login_at_ms: at },
        ]),
    });
    expect(await screen.findByText("Never signed in")).toBeInTheDocument();
    expect(
      screen.getByRole("cell", { name: "1/2/2026, 3:04:05 AM" }),
    ).toBeInTheDocument();
  });

  it("says why a user could not be deactivated", async () => {
    const { user } = setupForms({
      "PUT /api/admin/users/2": () =>
        json({ error: "the last admin must stay active" }, { status: 409 }),
    });
    await user.click(
      await screen.findByRole("button", { name: "Deactivate alice" }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "the last admin must stay active",
    );
    expect(
      screen.getByRole("button", { name: "Deactivate alice" }),
    ).toBeEnabled();
  });

  it("creates a role", async () => {
    const { user, sent } = setupForms();
    await user.click(await screen.findByRole("button", { name: "Add role" }));
    const dialog = within(
      await screen.findByRole("dialog", { name: "Add role" }),
    );
    expect(dialog.getByRole("button", { name: "Save" })).toBeDisabled();
    await user.type(dialog.getByLabelText("Name"), " ops ");
    await user.click(dialog.getByRole("checkbox", { name: "usage.read" }));
    await user.click(dialog.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    expect(sent).toEqual([
      {
        call: "POST /api/admin/roles",
        body: { name: "ops", permissions: ["usage.read"] },
      },
    ]);
  });

  it("edits a role, and keeps the dialog open when that fails", async () => {
    let refuse = true;
    const bodies: unknown[] = [];
    const { user } = setupForms({
      "PUT /api/admin/roles/2": async (req) => {
        bodies.push(await req.json());
        return refuse
          ? json({ error: "name is taken" }, { status: 409 })
          : json<Role>(roles[1]);
      },
    });
    await user.click(
      await screen.findByRole("button", { name: "Edit role viewer" }),
    );
    const dialog = within(
      await screen.findByRole("dialog", { name: "Edit role viewer" }),
    );
    expect(dialog.getByRole("checkbox", { name: "usage.read" })).toBeChecked();
    await user.clear(dialog.getByLabelText("Name"));
    await user.type(dialog.getByLabelText("Name"), "auditor");
    await user.click(dialog.getByRole("button", { name: "Save" }));
    expect(await dialog.findByRole("alert")).toHaveTextContent("name is taken");

    refuse = false;
    await user.click(dialog.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    const body = { name: "auditor", permissions: ["usage.read"] };
    expect(bodies).toEqual([body, body]);
  });

  it("closes the role dialog without saving", async () => {
    const { user, sent } = setupForms();
    await user.click(
      await screen.findByRole("button", { name: "Edit role viewer" }),
    );
    await screen.findByRole("dialog");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(sent).toEqual([]);
  });

  it("keeps a role when its deletion is cancelled or refused", async () => {
    let deletes = 0;
    const { user } = setupForms({
      "DELETE /api/admin/roles/2": () => {
        deletes += 1;
        return json({ error: "role is in use" }, { status: 409 });
      },
    });
    const remove = await screen.findByRole("button", {
      name: "Delete role viewer",
    });
    await user.click(remove);
    await user.click(await screen.findByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(deletes).toBe(0);

    await user.click(remove);
    const confirm = within(await screen.findByRole("alertdialog"));
    await user.click(confirm.getByRole("button", { name: "Delete" }));
    expect(await confirm.findByRole("alert")).toHaveTextContent(
      "role is in use",
    );
  });

  it("shows the refusals to a user without users.manage, and retries", async () => {
    let allowed = false;
    const forbidden = () =>
      json(
        { error: { type: "permission_error", message: "needs users.manage" } },
        { status: 403 },
      );
    const { user } = setupForms({
      "GET /api/admin/users": () =>
        allowed ? json<User[]>([alice]) : forbidden(),
      "GET /api/admin/roles": () =>
        allowed ? json<Role[]>(roles) : forbidden(),
    });
    await waitFor(() => expect(screen.getAllByRole("alert")).toHaveLength(2));
    for (const alert of screen.getAllByRole("alert"))
      expect(alert).toHaveTextContent("needs users.manage");
    expect(screen.queryByRole("table")).not.toBeInTheDocument();

    allowed = true;
    for (const retry of screen.getAllByRole("button", { name: "Retry" }))
      await user.click(retry);
    expect(
      await screen.findByRole("button", { name: "Edit alice" }),
    ).toBeInTheDocument();
    expect(
      await screen.findByRole("button", { name: "Edit role viewer" }),
    ).toBeInTheDocument();
  });

  it("does not create a user named only spaces", async () => {
    const { user, sent } = setupForms();
    await user.click(await screen.findByRole("button", { name: "Add user" }));
    const dialog = within(await screen.findByRole("dialog"));
    await user.type(dialog.getByLabelText("Username"), "   ");
    await user.type(dialog.getByLabelText("Password"), "hunter2222{Enter}");
    expect(dialog.getByRole("button", { name: "Save" })).toBeDisabled();
    expect(sent).toEqual([]);
    await user.type(dialog.getByLabelText("Username"), "bob");
    expect(dialog.getByRole("button", { name: "Save" })).toBeEnabled();
  });
});
