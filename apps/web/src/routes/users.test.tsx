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

const keys: Schemas["ApiKeyPayload"][] = [
  {
    id: 7,
    name: "laptop",
    prefix: "abcd1234",
    created_at_ms: 1_700_000_000_000,
    roles: [],
    permissions: ["llm.invoke:*"],
  },
];

const roles: Role[] = [
  { id: 1, name: "admin", permissions: ["keys.manage", "users.manage"] },
  { id: 2, name: "viewer", permissions: ["usage.read"] },
];

function setup() {
  const user = userEvent.setup();
  let users: User[] = [alice];
  const updates: Schemas["UpdateUserRequest"][] = [];
  const view = renderApp("/app/admin/users", {
    "GET /api/admin/users": () => json<User[]>(users),
    "GET /api/admin/users/2/keys": () => json(keys),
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
  });
  return { user, updates, ...view };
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
  const view = renderApp("/app/admin/users", {
    "GET /api/admin/users": () => json<User[]>(users),
    "GET /api/admin/users/2/keys": () => json(keys),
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
    ...overrides,
  });
  return { user, sent, ...view };
}

type Pointer = ReturnType<typeof userEvent.setup>;

async function openAlice(user: Pointer) {
  await user.click(await screen.findByRole("button", { name: "alice" }));
  return within(await screen.findByRole("dialog", { name: /^alice/ }));
}

describe("Users screen", () => {
  it("opens a user from anywhere on the row, or with the keyboard", async () => {
    const { user } = setup();
    await user.click(await screen.findByRole("cell", { name: "Active" }));
    expect(
      await screen.findByRole("dialog", { name: /^alice/ }),
    ).toHaveTextContent("Never signed in");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    screen.getByRole("button", { name: "alice" }).focus();
    await user.keyboard("{Enter}");
    expect(
      await screen.findByRole("dialog", { name: /^alice/ }),
    ).toBeInTheDocument();
  });

  it("deactivates a user, keeping the dialog and its edits", async () => {
    const { user, updates } = setup();
    const dialog = await openAlice(user);
    await user.click(await dialog.findByRole("checkbox", { name: "admin" }));
    await user.click(dialog.getByRole("button", { name: "Deactivate" }));
    await waitFor(() => expect(updates).toEqual([{ is_active: false }]));
    expect(
      await dialog.findByRole("button", { name: "Activate" }),
    ).toBeInTheDocument();
    expect(dialog.getByText("Inactive")).toBeInTheDocument();
    expect(dialog.getByRole("checkbox", { name: "admin" })).toBeChecked();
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
    await user.type(
      dialog.getByLabelText("Allow only some models"),
      "glm-*{Enter}",
    );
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
      await screen.findByRole("button", { name: "bob" }),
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
    const dialog = await openAlice(user);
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
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
  });

  it("resets a password without touching roles", async () => {
    const { user, sent } = setupForms();
    const detail = await openAlice(user);
    await user.click(await detail.findByRole("checkbox", { name: "admin" }));
    await user.click(detail.getByRole("button", { name: "Reset password" }));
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
    // Back on the detail, where the unsaved role is still chosen.
    const back = within(await screen.findByRole("dialog", { name: /^alice/ }));
    expect(back.getByRole("checkbox", { name: "admin" })).toBeChecked();
  });

  it("says why access or a password could not be saved", async () => {
    const { user } = setupForms({
      "PUT /api/admin/users/2": () =>
        json({ error: "database is locked" }, { status: 500 }),
    });
    const dialog = await openAlice(user);
    await user.click(dialog.getByRole("button", { name: "Save" }));
    expect(await dialog.findByRole("alert")).toHaveTextContent(
      "database is locked",
    );

    await user.click(dialog.getByRole("button", { name: "Reset password" }));
    const reset = within(
      await screen.findByRole("dialog", { name: "Reset password for alice" }),
    );
    await user.type(reset.getByLabelText("New password"), "fresh-secret");
    await user.click(reset.getByRole("button", { name: "Save" }));
    expect(await reset.findByRole("alert")).toHaveTextContent(
      "database is locked",
    );
    await user.click(reset.getByRole("button", { name: "Cancel" }));
    expect(
      await screen.findByRole("dialog", { name: /^alice/ }),
    ).toBeInTheDocument();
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
    const dialog = await openAlice(user);
    await user.click(dialog.getByRole("button", { name: "Deactivate" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "the last admin must stay active",
    );
    expect(dialog.getByRole("button", { name: "Deactivate" })).toBeEnabled();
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
      await screen.findByRole("button", { name: "alice" }),
    ).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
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

  it("starts a new user with the user role", async () => {
    const { user } = setupForms({
      "GET /api/admin/roles": () =>
        json<Role[]>([...roles, { id: 3, name: "user", permissions: [] }]),
    });
    await user.click(await screen.findByRole("button", { name: "Add user" }));
    const dialog = within(await screen.findByRole("dialog"));
    expect(await dialog.findByRole("checkbox", { name: "user" })).toBeChecked();
    expect(dialog.getByRole("checkbox", { name: "admin" })).not.toBeChecked();
  });

  it("shows a user's keys and revokes one", async () => {
    let revoked = false;
    const { user } = setupForms({
      "GET /api/admin/users/2/keys": () =>
        json(keys.map((k) => ({ ...k, revoked_at_ms: revoked ? 1 : null }))),
      "DELETE /api/admin/keys/7": () => {
        revoked = true;
        return new Response(null, { status: 204 });
      },
    });
    await user.click(await screen.findByRole("button", { name: "alice" }));
    expect(
      await screen.findByRole("link", { name: "View usage" }),
    ).toHaveAttribute("href", "/app/admin/usage?user=2");
    await user.click(
      await screen.findByRole("button", { name: "Revoke laptop" }),
    );
    const confirm = within(await screen.findByRole("alertdialog"));
    await user.click(confirm.getByRole("button", { name: "Revoke" }));
    expect(await screen.findByText("Revoked")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Revoke laptop" })).toBeNull();
  });
});
