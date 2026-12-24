import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { components } from "@/api/schema";
import { json } from "@/test/fakeFetch";
import { renderApp } from "@/test/renderApp";

type Schemas = components["schemas"];
type Key = Schemas["ApiKeyPayload"];

const SECRET = "sk-hub-abcd1234-very-secret-tail";

const existing: Key = {
  id: 3,
  name: "laptop",
  prefix: "ffff0000",
  created_at_ms: 1_700_000_000_000,
  roles: [],
  permissions: ["llm.invoke:*"],
};

function setup() {
  const user = userEvent.setup();
  let keys: Key[] = [existing];
  const created: Schemas["CreateApiKeyRequest"][] = [];
  const deleted: string[] = [];
  const view = renderApp("/app/keys", {
    "GET /api/admin/keys": () => json<Key[]>(keys),
    "GET /api/admin/roles": () =>
      json<Schemas["RolePayload"][]>([
        { id: 1, name: "admin", permissions: [] },
      ]),
    "POST /api/admin/keys": async (req) => {
      const body = (await req.clone().json()) as Schemas["CreateApiKeyRequest"];
      created.push(body);
      const record: Key = {
        id: 7,
        name: body.name,
        prefix: "abcd1234",
        created_at_ms: 1_700_000_100_000,
        roles: body.roles ?? [],
        permissions: body.permissions ?? [],
      };
      keys = [...keys, record];
      return json<Schemas["CreateApiKeyResponse"]>(
        { key: SECRET, record },
        { status: 201 },
      );
    },
    "DELETE /api/admin/keys/3": (req) => {
      deleted.push(new URL(req.url).pathname);
      keys = keys.map((k) =>
        k.id === 3 ? { ...k, revoked_at_ms: 1_700_000_200_000 } : k,
      );
      return new Response(null, { status: 204 });
    },
  });
  return { user, created, deleted, ...view };
}

describe("Keys screen", () => {
  it("lists keys by prefix", async () => {
    setup();
    expect(await screen.findByText("laptop")).toBeInTheDocument();
    expect(screen.getByText(/ffff0000/)).toBeInTheDocument();
  });

  it("creates a key scoped to a model glob and shows the secret once", async () => {
    const { user, created } = setup();
    await user.click(await screen.findByRole("button", { name: "Create key" }));
    const dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByLabelText("Name"), "ci");
    await user.type(
      within(dialog).getByLabelText("Allow only some models"),
      "glm-*",
    );
    await user.click(within(dialog).getByRole("button", { name: "Add model" }));
    await user.click(within(dialog).getByRole("button", { name: "Create" }));

    await waitFor(() => expect(created).toHaveLength(1));
    expect(created[0].name).toBe("ci");
    expect(created[0].permissions).toEqual(["llm.invoke:glm-*"]);

    const shown = await screen.findByRole("dialog", { name: "Key created" });
    expect(within(shown).getByText(SECRET)).toBeInTheDocument();
    expect(
      within(shown).getByText("This key is shown only once."),
    ).toBeInTheDocument();
    expect(
      within(shown).getByRole("button", { name: "Copy key" }),
    ).toBeInTheDocument();
    await user.click(within(shown).getByRole("button", { name: "Done" }));

    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    expect(await screen.findByText(/abcd1234/)).toBeInTheDocument();
    expect(screen.queryByText(SECRET)).not.toBeInTheDocument();
  });

  it("revokes a key after confirming", async () => {
    const { user, deleted } = setup();
    await user.click(
      await screen.findByRole("button", { name: "Revoke laptop" }),
    );
    const confirm = await screen.findByRole("alertdialog");
    await user.click(within(confirm).getByRole("button", { name: "Revoke" }));
    await waitFor(() => expect(deleted).toEqual(["/api/admin/keys/3"]));
    expect(await screen.findByText("Revoked")).toBeInTheDocument();
  });

  it("sends the roles and the end of the chosen day", async () => {
    const { user, created } = setup();
    await user.click(await screen.findByRole("button", { name: "Create key" }));
    const dialog = within(await screen.findByRole("dialog"));
    await user.type(dialog.getByLabelText("Name"), " ci ");
    fireEvent.change(dialog.getByLabelText("Expires (optional)"), {
      target: { value: "2030-05-06" },
    });
    await user.click(await dialog.findByRole("checkbox", { name: "admin" }));
    await user.click(dialog.getByRole("button", { name: "Create" }));
    await waitFor(() =>
      expect(created).toEqual([
        {
          name: "ci",
          expires_at_ms: new Date(2030, 4, 6, 23, 59, 59).getTime(),
          roles: ["admin"],
          permissions: [],
        },
      ]),
    );
  });

  it("offers only the caller's own permissions, and no roles without users.manage", async () => {
    const user = userEvent.setup();
    renderApp("/app/keys", {
      "GET /auth/me": () =>
        json<Schemas["MeResponse"]>({
          id: 2,
          username: "dev",
          permissions: ["keys.manage", "usage.read"],
        }),
      "GET /api/admin/keys": () => json<Key[]>([]),
    });
    expect(await screen.findByText("No keys yet")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Create key" }));
    const dialog = within(await screen.findByRole("dialog"));
    expect(dialog.queryByRole("group", { name: "Roles" })).toBeNull();
    expect(dialog.getAllByRole("checkbox")).toHaveLength(2);
    expect(
      dialog.getByRole("checkbox", { name: "usage.read" }),
    ).toBeInTheDocument();
  });

  it("keeps the form when creation is refused, and forgets it once closed", async () => {
    const user = userEvent.setup();
    renderApp("/app/keys", {
      "GET /api/admin/keys": () => json<Key[]>([existing]),
      "GET /api/admin/roles": () => json([]),
      "POST /api/admin/keys": () =>
        json(
          {
            error: {
              type: "permission_error",
              message: "you do not hold usage.read",
            },
          },
          { status: 403 },
        ),
    });
    const open = await screen.findByRole("button", { name: "Create key" });
    await user.click(open);
    const dialog = within(await screen.findByRole("dialog"));
    expect(dialog.getByRole("button", { name: "Create" })).toBeDisabled();
    await user.type(dialog.getByLabelText("Name"), "ci");
    await user.click(dialog.getByRole("button", { name: "Create" }));
    const alert = await dialog.findByRole("alert");
    expect(alert).toHaveTextContent("Not created");
    expect(alert).toHaveTextContent("you do not hold usage.read");
    expect(dialog.getByLabelText("Name")).toHaveValue("ci");

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await user.click(open);
    const again = within(await screen.findByRole("dialog"));
    expect(again.getByLabelText("Name")).toHaveValue("");
    expect(again.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("drops the secret when its dialog is closed with Escape", async () => {
    const { user } = setup();
    await user.click(await screen.findByRole("button", { name: "Create key" }));
    await user.type(await screen.findByLabelText("Name"), "ci");
    await user.click(screen.getByRole("button", { name: "Create" }));
    expect(await screen.findByText(SECRET)).toBeInTheDocument();
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByText(SECRET)).not.toBeInTheDocument(),
    );
  });

  it("tells expired keys from ones that still work", async () => {
    renderApp("/app/keys", {
      "GET /api/admin/keys": () =>
        json<Key[]>([
          { ...existing, id: 1, name: "old", expires_at_ms: 1_700_000_000_001 },
          { ...existing, id: 2, name: "new", expires_at_ms: 4_000_000_000_000 },
        ]),
    });
    const row = async (name: string) =>
      within((await screen.findByText(name)).closest("tr") as HTMLElement);
    expect((await row("old")).getByText("Expired")).toBeInTheDocument();
    expect((await row("new")).getByText("Active")).toBeInTheDocument();
  });

  it("keeps the key when revoking is cancelled or fails", async () => {
    const user = userEvent.setup();
    let deletes = 0;
    renderApp("/app/keys", {
      "GET /api/admin/keys": () => json<Key[]>([existing]),
      "DELETE /api/admin/keys/3": () => {
        deletes += 1;
        return json({ error: "database is locked" }, { status: 500 });
      },
    });
    const revoke = await screen.findByRole("button", { name: "Revoke laptop" });
    await user.click(revoke);
    await user.click(await screen.findByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(deletes).toBe(0);
    await user.click(revoke);
    const confirm = within(await screen.findByRole("alertdialog"));
    await user.click(confirm.getByRole("button", { name: "Revoke" }));
    const alert = await confirm.findByRole("alert");
    expect(alert).toHaveTextContent("Not revoked");
    expect(alert).toHaveTextContent("database is locked");
  });

  it("shows a refusal and loads the list on retry", async () => {
    const user = userEvent.setup();
    let allowed = false;
    renderApp("/app/keys", {
      "GET /api/admin/keys": () =>
        allowed
          ? json<Key[]>([existing])
          : json(
              {
                error: {
                  type: "permission_error",
                  message: "needs keys.manage",
                },
              },
              { status: 403 },
            ),
    });
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "needs keys.manage",
    );
    allowed = true;
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("laptop")).toBeInTheDocument();
  });

  it("removes a glob without submitting the form", async () => {
    const { user, created } = setup();
    await user.click(await screen.findByRole("button", { name: "Create key" }));
    const dialog = within(await screen.findByRole("dialog"));
    await user.type(dialog.getByLabelText("Name"), "ci");
    await user.type(
      dialog.getByLabelText("Allow only some models"),
      "glm-*{Enter}",
    );
    await user.click(
      dialog.getByRole("button", { name: "Remove llm.invoke:glm-*" }),
    );
    expect(dialog.getByRole("button", { name: "Create" })).toBeEnabled();
    expect(created).toEqual([]);
  });

  /** Creates keys whose answers wait for `answer(n)`, n counting from 0. */
  function setupSlow() {
    const user = userEvent.setup();
    const answers: (() => void)[] = [];
    const view = renderApp("/app/keys", {
      "GET /api/admin/my-models": () => json([]),
      "GET /api/admin/keys": () => json<Key[]>([existing]),
      "GET /api/admin/roles": () => json([]),
      "POST /api/admin/keys": () =>
        new Promise<Response>((resolve) => {
          const n = answers.length;
          answers.push(() =>
            resolve(
              json<Schemas["CreateApiKeyResponse"]>(
                { key: `${SECRET}-${n}`, record: { ...existing, id: 10 + n } },
                { status: 201 },
              ),
            ),
          );
        }),
    });
    const submit = async (name: string) => {
      await user.click(
        await screen.findByRole("button", { name: "Create key" }),
      );
      await user.type(await screen.findByLabelText("Name"), name);
      await user.click(screen.getByRole("button", { name: "Create" }));
      await waitFor(() => expect(answers.length).toBeGreaterThan(0));
    };
    return { user, answers, submit, ...view };
  }

  it("shows the secret even when the form was closed before the answer", async () => {
    const { user, answers, submit } = setupSlow();
    await submit("ci");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    answers[0]();
    expect(await screen.findByText(`${SECRET}-0`)).toBeInTheDocument();
  });

  it.each([
    ["the form was closed", false],
    ["another form is open", true],
  ])("reports a refusal that arrives after %s", async (_, reopen) => {
    const user = userEvent.setup();
    let refuse = () => {};
    renderApp("/app/keys", {
      "GET /api/admin/keys": () => json<Key[]>([existing]),
      "GET /api/admin/roles": () => json([]),
      "POST /api/admin/keys": () =>
        new Promise<Response>((resolve) => {
          refuse = () =>
            resolve(json({ error: "database is locked" }, { status: 500 }));
        }),
    });
    const open = await screen.findByRole("button", { name: "Create key" });
    await user.click(open);
    await user.type(await screen.findByLabelText("Name"), "ci");
    await user.click(screen.getByRole("button", { name: "Create" }));
    await user.keyboard("{Escape}");
    if (reopen) await user.click(open);
    refuse();
    expect(await screen.findByText("Key ci not created")).toBeInTheDocument();
    expect(screen.getByText("database is locked")).toBeInTheDocument();
    expect(screen.queryAllByRole("dialog")).toHaveLength(reopen ? 1 : 0);
  });

  it("shows the secret after leaving the page", async () => {
    const { user, answers, submit } = setupSlow();
    await submit("ci");
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("link", { name: "Connect a tool" }));
    expect(
      await screen.findByText("When it does not work"),
    ).toBeInTheDocument();
    answers[0]();
    expect(await screen.findByText(`${SECRET}-0`)).toBeInTheDocument();
  });

  it("shows every secret when two keys are created at once", async () => {
    const { user, answers, submit } = setupSlow();
    await submit("one");
    await user.keyboard("{Escape}");
    await submit("two");
    await waitFor(() => expect(answers).toHaveLength(2));
    answers[0]();
    answers[1]();
    expect(await screen.findByText(`${SECRET}-0`)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Done" }));
    expect(await screen.findByText(`${SECRET}-1`)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
  });

  it("explains the fields of a new key", async () => {
    const user = userEvent.setup();
    renderApp("/app/keys", {
      "GET /api/admin/keys": () => json([]),
      "GET /api/admin/roles": () => json([]),
    });
    await user.click(await screen.findByRole("button", { name: "Create key" }));
    await user.click(
      screen.getByRole("button", { name: "Help: Expires (optional)" }),
    );
    expect(await screen.findByText(/never expires/)).toBeInTheDocument();
    await user.click(
      screen.getByRole("button", { name: "Help: Roles", hidden: true }),
    );
    expect(await screen.findByText(/named set of permissions/)).toBeVisible();
    expect(screen.queryByText(/never expires/)).toBeNull();
  });

  it("closes only the help on a click beside the form", async () => {
    const user = userEvent.setup();
    renderApp("/app/keys", {
      "GET /api/admin/keys": () => json([]),
      "GET /api/admin/roles": () => json([]),
    });
    await user.click(await screen.findByRole("button", { name: "Create key" }));
    const form = screen.getByRole("dialog", { name: "Create key" });
    const openHelp = () =>
      user.click(within(form).getByRole("button", { name: "Help: Name" }));

    await openHelp();
    await user.type(within(form).getByLabelText("Name"), "laptop");
    expect(screen.queryByText(/tell keys apart/)).toBeNull();

    await openHelp();
    expect(screen.getByText(/tell keys apart/)).toBeInTheDocument();
    const overlay = document.querySelector("[data-slot=dialog-overlay]");
    await user.click(overlay as Element);
    expect(screen.queryByText(/tell keys apart/)).toBeNull();
    expect(within(form).getByLabelText("Name")).toHaveValue("laptop");
  });
});
