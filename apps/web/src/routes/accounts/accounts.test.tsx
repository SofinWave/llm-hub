import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { components } from "@/api/schema";
import { type FakeRoutes, json } from "@/test/fakeFetch";
import { renderApp } from "@/test/renderApp";
import { chooseOption, optionTexts } from "@/test/select";
import {
  ANTHROPIC_STORED_VALUE,
  anthropicCredential,
  config,
  kinds,
  ZAI_STORED_VALUE,
} from "./fixtures";

type Schemas = components["schemas"];
type ConfigPayload = Schemas["ConfigPayload"];

const baseRoutes: FakeRoutes = {
  "GET /api/admin/config": () => json<ConfigPayload>(config),
  "GET /api/admin/credential-kinds": () =>
    json<Schemas["CredentialKindsResponse"]>(kinds),
};

function renderAccounts(extra: FakeRoutes = {}) {
  const user = userEvent.setup();
  const view = renderApp("/app/admin/credentials", { ...baseRoutes, ...extra });
  return { user, ...view };
}

async function rowFor(name: string) {
  const cell = await screen.findByRole("cell", { name });
  const row = cell.closest("tr");
  if (!row) throw new Error(`no row for ${name}`);
  return within(row);
}

/** Records request bodies so tests can assert on what was sent. */
function capture<T>(response: () => Response) {
  const bodies: T[] = [];
  const handler = async (req: Request) => {
    bodies.push((await req.json()) as T);
    return response();
  };
  return { bodies, handler };
}

describe("Credentials screen", () => {
  it("lists credentials with kind and mode and masks secrets until revealed", async () => {
    const { user } = renderAccounts();

    const anthropic = await rowFor("main-anthropic");
    expect(anthropic.getByText("Anthropic")).toBeInTheDocument();
    expect(
      anthropic.getByLabelText("Mode for main-anthropic"),
    ).toHaveTextContent("Enabled");
    const zai = await rowFor("zai-coder");
    expect(zai.getByText("Z.ai")).toBeInTheDocument();
    expect(zai.getByLabelText("Mode for zai-coder")).toHaveTextContent(
      "Monitor",
    );

    expect(document.body.innerHTML).not.toContain(ANTHROPIC_STORED_VALUE);
    expect(document.body.innerHTML).not.toContain(ZAI_STORED_VALUE);

    await user.click(
      anthropic.getByRole("button", {
        name: "Reveal secret for main-anthropic",
      }),
    );
    expect(anthropic.getByText(ANTHROPIC_STORED_VALUE)).toBeInTheDocument();
    expect(document.body.innerHTML).not.toContain(ZAI_STORED_VALUE);
  });

  it("opens a credential from its row, but not from the row's own controls", async () => {
    const { user } = renderAccounts();
    const row = await rowFor("main-anthropic");
    await user.click(
      row.getByRole("button", { name: "Reveal secret for main-anthropic" }),
    );
    await user.click(row.getByText(ANTHROPIC_STORED_VALUE));
    await user.click(row.getByLabelText("Mode for main-anthropic"));
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    await user.click(row.getByText("Anthropic"));
    expect(
      await screen.findByRole("dialog", { name: "Edit main-anthropic" }),
    ).toBeInTheDocument();
  });

  it("does not put the stored secret in the edit form", async () => {
    const { user } = renderAccounts();
    const row = await rowFor("main-anthropic");
    await user.click(row.getByRole("button", { name: "main-anthropic" }));

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByLabelText("Name")).toHaveValue("main-anthropic");
    expect(within(dialog).getByLabelText("Name")).toBeDisabled();
    expect(document.body.innerHTML).not.toContain(ANTHROPIC_STORED_VALUE);
  });

  it("renames only the display name, which takes any text", async () => {
    const put = capture<Schemas["CredentialUpdateRequest"]>(() =>
      json<ConfigPayload>(config),
    );
    const { user } = renderAccounts({
      "PUT /api/admin/credentials/main-anthropic": put.handler,
    });
    const row = await rowFor("main-anthropic");
    await user.click(row.getByRole("button", { name: "main-anthropic" }));
    const dialog = within(await screen.findByRole("dialog"));
    await user.type(
      dialog.getByLabelText("Display name"),
      "Tài khoản chính / (Max)",
    );
    await user.click(dialog.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(put.bodies).toHaveLength(1));
    expect(put.bodies[0].credential).toMatchObject({
      name: "main-anthropic",
      display_name: "Tài khoản chính / (Max)",
    });
  });

  it("shows the display name, with the name under it", async () => {
    const { user } = renderAccounts({
      "GET /api/admin/config": () =>
        json<ConfigPayload>({
          ...config,
          credentials: [
            { ...anthropicCredential, display_name: "Tài khoản chính" },
          ],
        }),
    });
    await user.click(
      await screen.findByRole("button", { name: "Tài khoản chính" }),
    );
    expect(screen.getByText("main-anthropic")).toBeInTheDocument();
    expect(
      await screen.findByRole("dialog", { name: "Edit Tài khoản chính" }),
    ).toBeInTheDocument();
  });

  it("marks the fields that must be filled in", async () => {
    const { user } = renderAccounts();
    const marked = (dialog: HTMLElement, label: string) =>
      within(dialog).getByText(label, { selector: "label" }).nextElementSibling
        ?.textContent === "*";

    await user.click(
      await screen.findByRole("button", { name: "Add credential" }),
    );
    const add = await screen.findByRole("dialog");
    expect(marked(add, "Name")).toBe(true);
    expect(marked(add, "API key")).toBe(true);
    expect(marked(add, "Kind")).toBe(true);
    expect(marked(add, "Auth type")).toBe(true);
    expect(marked(add, "Display name")).toBe(false);
    expect(marked(add, "Mode")).toBe(false);
    await user.keyboard("{Escape}");

    // A stored key may be left blank, so it is not required.
    const row = await rowFor("main-anthropic");
    await user.click(row.getByRole("button", { name: "main-anthropic" }));
    expect(marked(await screen.findByRole("dialog"), "API key")).toBe(false);
  });

  it("edit without touching secret sends keep_stored_auth true", async () => {
    const put = capture<Schemas["CredentialUpdateRequest"]>(() =>
      json<ConfigPayload>(config),
    );
    const { user } = renderAccounts({
      "PUT /api/admin/credentials/main-anthropic": put.handler,
    });
    const row = await rowFor("main-anthropic");
    await user.click(row.getByRole("button", { name: "main-anthropic" }));
    const dialog = within(await screen.findByRole("dialog"));

    await user.type(
      dialog.getByLabelText("Anthropic base URL"),
      "https://proxy.example",
    );
    await user.click(dialog.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(put.bodies).toHaveLength(1));
    const body = put.bodies[0];
    expect(body.keep_stored_auth).toBe(true);
    expect(body.credential.name).toBe("main-anthropic");
    expect(body.credential.anthropic_base_url).toBe("https://proxy.example");
    expect(body.credential).not.toHaveProperty("thinking_level");
    expect(body.credential).not.toHaveProperty("model_formats");
    expect(body.credential.auth).toEqual({ type: "api_key", value: "" });
    expect(JSON.stringify(body)).not.toContain(ANTHROPIC_STORED_VALUE);
    expect(body.credential.max_concurrent).toBe(4);
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
  });

  it("typing a new secret sends keep_stored_auth false with the new value", async () => {
    const put = capture<Schemas["CredentialUpdateRequest"]>(() =>
      json<ConfigPayload>(config),
    );
    const { user } = renderAccounts({
      "PUT /api/admin/credentials/main-anthropic": put.handler,
    });
    const row = await rowFor("main-anthropic");
    await user.click(row.getByRole("button", { name: "main-anthropic" }));
    const dialog = within(await screen.findByRole("dialog"));

    await user.type(dialog.getByLabelText("API key"), "sk-new-key");
    await user.click(dialog.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(put.bodies).toHaveLength(1));
    expect(put.bodies[0].keep_stored_auth).toBe(false);
    expect(put.bodies[0].credential.auth).toEqual({
      type: "api_key",
      value: "sk-new-key",
    });
  });

  it("switching kind to codex shows only that kind's auth types", async () => {
    const { user } = renderAccounts();
    await user.click(
      await screen.findByRole("button", { name: "Add credential" }),
    );
    const dialog = within(await screen.findByRole("dialog"));

    await chooseOption(user, dialog.getByLabelText("Kind"), "Codex");

    expect(await optionTexts(user, dialog.getByLabelText("Auth type"))).toEqual(
      ["API key (x-api-key)", "Bearer token", "OpenAI OAuth"],
    );
    expect(dialog.queryByLabelText("Format mode")).not.toBeInTheDocument();
    expect(dialog.getByLabelText("OpenAI base URL")).toHaveValue(
      "https://chatgpt.com/backend-api/codex",
    );
  });

  it("shows kind-specific fields and no thinking or model-format fields", async () => {
    const { user } = renderAccounts();
    await user.click(
      await screen.findByRole("button", { name: "Add credential" }),
    );
    const dialog = within(await screen.findByRole("dialog"));

    await chooseOption(user, dialog.getByLabelText("Kind"), "MiniMax");
    expect(dialog.getByLabelText("Thinking mode")).toBeInTheDocument();
    expect(dialog.queryByLabelText("Thinking level")).not.toBeInTheDocument();

    await chooseOption(user, dialog.getByLabelText("Kind"), "OpenCode Go");
    expect(dialog.queryByLabelText("Thinking mode")).not.toBeInTheDocument();
    expect(dialog.queryByLabelText("Model formats")).not.toBeInTheDocument();
    expect(dialog.getByLabelText("Anthropic base URL")).toHaveValue(
      "https://opencode.ai/zen/go",
    );
  });

  it("creates a credential with POST after client-side validation", async () => {
    const post = capture<Schemas["CredentialPayload"]>(() =>
      json<ConfigPayload>(config),
    );
    const { user } = renderAccounts({
      "POST /api/admin/credentials": post.handler,
    });
    await user.click(
      await screen.findByRole("button", { name: "Add credential" }),
    );
    const dialog = within(await screen.findByRole("dialog"));

    await user.type(dialog.getByLabelText("Name"), "bad name");
    await chooseOption(user, dialog.getByLabelText("Kind"), "Z.ai");
    await chooseOption(
      user,
      dialog.getByLabelText("Auth type"),
      "API key (x-api-key)",
    );
    await user.click(dialog.getByRole("button", { name: "Save" }));

    expect(
      dialog.getByText("name may contain only letters, digits, '-' and '_'"),
    ).toBeInTheDocument();
    expect(
      dialog.getByText("auth value is required for api_key and bearer"),
    ).toBeInTheDocument();
    expect(post.bodies).toHaveLength(0);

    await user.clear(dialog.getByLabelText("Name"));
    await user.type(dialog.getByLabelText("Name"), "zai-two");
    await user.type(dialog.getByLabelText("API key"), "zk-1");
    await user.click(dialog.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(post.bodies).toHaveLength(1));
    expect(post.bodies[0]).toMatchObject({
      name: "zai-two",
      kind: "zai",
      mode: "enabled",
      enabled: true,
      auth: { type: "api_key", value: "zk-1" },
      anthropic_base_url: "https://api.z.ai/api/anthropic",
      openai_base_url: "https://api.z.ai/api/paas/v4",
    });
  });

  it("finds a provider by typing and prefills its URL", async () => {
    const { user } = renderAccounts();
    await user.click(
      await screen.findByRole("button", { name: "Add credential" }),
    );
    const dialog = within(await screen.findByRole("dialog"));

    await user.click(dialog.getByLabelText("Kind"));
    await user.type(
      await screen.findByPlaceholderText("Search providers…"),
      "gro",
    );
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual([
      "Groq",
    ]);
    await user.keyboard("{Enter}");

    expect(dialog.getByLabelText("OpenAI base URL")).toHaveValue(
      "https://api.groq.com/openai/v1",
    );
  });

  it("requires a base URL for a custom provider", async () => {
    const post = capture<Schemas["CredentialPayload"]>(() =>
      json<ConfigPayload>(config),
    );
    const { user } = renderAccounts({
      "POST /api/admin/credentials": post.handler,
    });
    await user.click(
      await screen.findByRole("button", { name: "Add credential" }),
    );
    const dialog = within(await screen.findByRole("dialog"));

    await user.type(dialog.getByLabelText("Name"), "local");
    await chooseOption(user, dialog.getByLabelText("Kind"), /^Custom/);
    await user.type(dialog.getByLabelText("API key"), "k");
    await user.click(dialog.getByRole("button", { name: "Save" }));
    expect(dialog.getByText("enter at least one base URL")).toBeInTheDocument();
    expect(post.bodies).toHaveLength(0);

    await user.type(
      dialog.getByLabelText("OpenAI base URL"),
      "http://localhost:8000/v1",
    );
    await user.click(dialog.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(post.bodies).toHaveLength(1));
    expect(post.bodies[0]).toMatchObject({
      kind: "custom",
      openai_base_url: "http://localhost:8000/v1",
    });
  });

  it("server 400 keeps edits and shows message", async () => {
    const { user } = renderAccounts({
      "PUT /api/admin/credentials/main-anthropic": () =>
        json<Schemas["ApiError"]>({ error: "bad url" }, { status: 400 }),
    });
    const row = await rowFor("main-anthropic");
    await user.click(row.getByRole("button", { name: "main-anthropic" }));
    const dialog = within(await screen.findByRole("dialog"));

    await user.type(dialog.getByLabelText("Anthropic base URL"), "nope");
    await user.click(dialog.getByRole("button", { name: "Save" }));

    expect(await dialog.findByRole("alert")).toHaveTextContent("bad url");
    expect(dialog.getByLabelText("Anthropic base URL")).toHaveValue("nope");
  });

  it("delete requires confirmation", async () => {
    let deletes = 0;
    const { user } = renderAccounts({
      "DELETE /api/admin/credentials/zai-coder": () => {
        deletes += 1;
        return json<ConfigPayload>({
          ...config,
          credentials: [anthropicCredential],
        });
      },
    });
    const row = await rowFor("zai-coder");
    await user.click(row.getByRole("button", { name: "zai-coder" }));
    await user.click(
      await screen.findByRole("button", { name: "Delete zai-coder" }),
    );

    const confirm = within(await screen.findByRole("alertdialog"));
    expect(
      confirm.getByText("Delete credential zai-coder?"),
    ).toBeInTheDocument();
    expect(deletes).toBe(0);
    await user.click(confirm.getByRole("button", { name: "Cancel" }));
    expect(deletes).toBe(0);

    await user.click(
      await screen.findByRole("button", { name: "Delete zai-coder" }),
    );
    await user.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", {
        name: "Delete",
      }),
    );
    await waitFor(() => expect(deletes).toBe(1));
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
  });

  it("shows the server message when a delete is rejected", async () => {
    const { user } = renderAccounts({
      "DELETE /api/admin/credentials/main-anthropic": () =>
        json<Schemas["ErrorEnvelope"]>(
          {
            error: {
              type: "conflict",
              message:
                "credential 'main-anthropic' is used by model 'claude-*' target #1, quota rule #1",
            },
          },
          { status: 409 },
        ),
    });
    const row = await rowFor("main-anthropic");
    await user.click(row.getByRole("button", { name: "main-anthropic" }));
    await user.click(
      await screen.findByRole("button", { name: "Delete main-anthropic" }),
    );
    const confirm = within(await screen.findByRole("alertdialog"));
    await user.click(confirm.getByRole("button", { name: "Delete" }));

    const alert = await confirm.findByRole("alert");
    expect(alert).toHaveTextContent("Couldn't delete");
    expect(alert).toHaveTextContent(
      "used by model 'claude-*' target #1, quota rule #1",
    );
  });

  it("mode toggle sends PUT with mode", async () => {
    const put = capture<Schemas["CredentialUpdateRequest"]>(() =>
      json<ConfigPayload>(config),
    );
    const { user } = renderAccounts({
      "PUT /api/admin/credentials/main-anthropic": put.handler,
    });
    const row = await rowFor("main-anthropic");

    await chooseOption(
      user,
      row.getByLabelText("Mode for main-anthropic"),
      "Disabled",
    );

    await waitFor(() => expect(put.bodies).toHaveLength(1));
    expect(put.bodies[0].keep_stored_auth).toBe(true);
    expect(put.bodies[0].credential).toMatchObject({
      name: "main-anthropic",
      mode: "disabled",
      enabled: false,
    });
    expect(put.bodies[0].credential.auth).toEqual({
      type: "api_key",
      value: "",
    });
    expect(JSON.stringify(put.bodies[0])).not.toContain(ANTHROPIC_STORED_VALUE);
  });

  it("mode toggle keeps edits made since the page loaded", async () => {
    let reads = 0;
    const put = capture<Schemas["CredentialUpdateRequest"]>(() =>
      json<ConfigPayload>(config),
    );
    const { user } = renderAccounts({
      "GET /api/admin/config": () => {
        reads += 1;
        if (reads === 1) return json<ConfigPayload>(config);
        // Another client changed the base URL after this page loaded.
        return json<ConfigPayload>({
          ...config,
          credentials: (config.credentials ?? []).map((c) =>
            c.name === "main-anthropic"
              ? { ...c, anthropic_base_url: "https://edited.example" }
              : c,
          ),
        });
      },
      "PUT /api/admin/credentials/main-anthropic": put.handler,
    });
    const row = await rowFor("main-anthropic");

    await chooseOption(
      user,
      row.getByLabelText("Mode for main-anthropic"),
      "Disabled",
    );

    await waitFor(() => expect(put.bodies).toHaveLength(1));
    expect(put.bodies[0].credential).toMatchObject({
      mode: "disabled",
      anthropic_base_url: "https://edited.example",
    });
  });

  it("test dialog prefills the suggested model and shows the result", async () => {
    const post = capture<Schemas["TestProviderRequest"]>(() =>
      json<Schemas["TestProviderResponse"]>({
        success: false,
        latency_ms: 812,
        status_code: 401,
        error: '{"type":"error","error":{"message":"invalid x-api-key"}}',
      }),
    );
    const { user } = renderAccounts({
      "POST /api/admin/credentials/main-anthropic/test": post.handler,
    });
    const row = await rowFor("main-anthropic");
    await user.click(row.getByRole("button", { name: "main-anthropic" }));
    await user.click(
      await screen.findByRole("button", { name: "Test main-anthropic" }),
    );
    const dialog = within(await screen.findByRole("dialog", { name: /^Test/ }));

    expect(dialog.getByLabelText("Model")).toHaveValue(
      "claude-3-5-haiku-latest",
    );
    await user.click(dialog.getByRole("button", { name: "Run test" }));

    expect(await dialog.findByText("812 ms")).toBeInTheDocument();
    expect(dialog.getByText("HTTP 401")).toBeInTheDocument();
    expect(dialog.getByText(/invalid x-api-key/)).toBeInTheDocument();
    expect(post.bodies[0]).toEqual({ model: "claude-3-5-haiku-latest" });
    expect(row.getByText("Failed · 812 ms")).toBeInTheDocument();
  });

  it("kind change while editing requires a new secret and sends keep_stored_auth false", async () => {
    const put = capture<Schemas["CredentialUpdateRequest"]>(() =>
      json<ConfigPayload>(config),
    );
    const { user } = renderAccounts({
      "PUT /api/admin/credentials/zai-coder": put.handler,
    });
    const row = await rowFor("zai-coder");
    await user.click(row.getByRole("button", { name: "zai-coder" }));
    const dialog = within(await screen.findByRole("dialog"));
    expect(
      dialog.getByText(/Leave blank to keep the stored value/),
    ).toBeInTheDocument();

    await chooseOption(user, dialog.getByLabelText("Kind"), "MiniMax");
    expect(dialog.getByLabelText("Auth type")).toHaveTextContent(
      "Bearer token",
    );
    expect(
      dialog.queryByText(/Leave blank to keep the stored value/),
    ).not.toBeInTheDocument();
    await user.click(dialog.getByRole("button", { name: "Save" }));

    expect(
      dialog.getByText("auth value is required for api_key and bearer"),
    ).toBeInTheDocument();
    expect(put.bodies).toHaveLength(0);

    await user.type(dialog.getByLabelText("Token"), "mm-token");
    await user.click(dialog.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(put.bodies).toHaveLength(1));
    expect(put.bodies[0].keep_stored_auth).toBe(false);
    expect(put.bodies[0].credential).toMatchObject({
      kind: "minimax",
      auth: { type: "bearer", value: "mm-token" },
    });
  });

  it("flags a stored kind this proxy doesn't know and blocks saving", async () => {
    const legacy: Schemas["CredentialPayload"] = {
      name: "old-one",
      kind: "retired_kind",
      mode: "enabled",
      auth: { type: "api_key", value: "old-key" },
    };
    const { user } = renderAccounts({
      "GET /api/admin/config": () =>
        json<ConfigPayload>({ ...config, credentials: [legacy] }),
    });
    const row = await rowFor("old-one");
    await user.click(row.getByRole("button", { name: "old-one" }));
    const dialog = within(await screen.findByRole("dialog"));

    expect(dialog.getByRole("alert")).toHaveTextContent(
      "Kind 'retired_kind' is unknown to this proxy",
    );
    expect(dialog.getByRole("button", { name: "Save" })).toBeDisabled();
  });

  it("explains a field and its options in a side panel", async () => {
    const { user } = renderAccounts();
    const row = await rowFor("main-anthropic");
    await user.click(row.getByRole("button", { name: "main-anthropic" }));
    const form = within(await screen.findByRole("dialog"));

    await user.click(form.getByRole("button", { name: "Help: Mode" }));
    const panel = await screen.findByRole("dialog", { name: "Mode" });
    const options = within(panel).getAllByRole("listitem");
    expect(options).toHaveLength(3);
    expect(options[0]).toHaveTextContent(/^Enabled.*Selected/);

    // Another "?" switches the same panel.
    await user.click(form.getByRole("button", { name: "Help: Auth type" }));
    expect(
      await screen.findByRole("dialog", { name: "Auth type" }),
    ).toHaveTextContent(/For Anthropic: .*Anthropic OAuth.*When to use/);
    expect(
      screen.queryByRole("dialog", { name: "Mode" }),
    ).not.toBeInTheDocument();

    // Escape closes the panel only.
    await user.keyboard("{Escape}");
    expect(
      screen.queryByRole("dialog", { name: "Auth type" }),
    ).not.toBeInTheDocument();
    expect(form.getByLabelText("Name")).toBeInTheDocument();
  });

  it("has a help button on every field of the form", async () => {
    const { user } = renderAccounts();
    const row = await rowFor("zai-coder");
    await user.click(row.getByRole("button", { name: "zai-coder" }));
    const form = within(await screen.findByRole("dialog"));

    const labels = [...document.querySelectorAll("form label")].map(
      (l) => l.textContent,
    );
    expect(labels.length).toBeGreaterThan(5);
    for (const label of labels) {
      expect(
        form.getByRole("button", { name: `Help: ${label}` }),
      ).toBeInTheDocument();
    }
  });

  it("sends every endpoint setting of a kind that supports them", async () => {
    const post = capture<Schemas["CredentialPayload"]>(() =>
      json<ConfigPayload>(config),
    );
    const { user } = renderAccounts({
      "GET /api/admin/credential-kinds": () =>
        json<Schemas["CredentialKindsResponse"]>({
          kinds: kinds.kinds.map((k) =>
            k.kind === "minimax"
              ? { ...k, supports_sanitize_empty_tools: true }
              : k,
          ),
        }),
      "POST /api/admin/credentials": post.handler,
    });
    await user.click(
      await screen.findByRole("button", { name: "Add credential" }),
    );
    const dialog = within(await screen.findByRole("dialog"));
    await user.type(dialog.getByLabelText("Name"), "mm");
    await chooseOption(user, dialog.getByLabelText("Kind"), "MiniMax");
    await chooseOption(
      user,
      dialog.getByLabelText("Mode"),
      "Monitor (usage only, never routed)",
    );
    await chooseOption(
      user,
      dialog.getByLabelText("Auth type"),
      "Bearer token",
    );
    await user.type(dialog.getByLabelText("Token"), "mm-token");
    await chooseOption(
      user,
      dialog.getByLabelText("Format mode"),
      "OpenAI only (translate Anthropic clients)",
    );
    await chooseOption(
      user,
      dialog.getByLabelText("Thinking mode"),
      "Strip all thinking",
    );
    await user.click(dialog.getByLabelText("Drop empty bash tool calls"));
    await user.click(dialog.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(post.bodies).toEqual([
        {
          name: "mm",
          display_name: null,
          kind: "minimax",
          mode: "monitor",
          enabled: true,
          auth: { type: "bearer", value: "mm-token" },
          anthropic_base_url: "https://api.minimaxi.com/anthropic",
          openai_base_url: "https://api.minimaxi.com/v1",
          format_mode: "openai",
          thinking_mode: "strip_all",
          sanitize_empty_tools: true,
          max_concurrent: null,
        },
      ]),
    );
  });

  it("clears a typed secret when the auth type changes", async () => {
    const { user } = renderAccounts();
    await user.click(
      await screen.findByRole("button", { name: "Add credential" }),
    );
    const dialog = within(await screen.findByRole("dialog"));
    await user.type(dialog.getByLabelText("API key"), "sk-typed");
    await chooseOption(
      user,
      dialog.getByLabelText("Auth type"),
      "Bearer token",
    );
    expect(dialog.getByLabelText("Token")).toHaveValue("");

    await chooseOption(
      user,
      dialog.getByLabelText("Auth type"),
      "Anthropic OAuth",
    );
    expect(dialog.queryByLabelText("Token")).not.toBeInTheDocument();
    expect(
      dialog.getByText("Save, then use Sign in to fetch tokens."),
    ).toBeInTheDocument();
  });

  it("shows and hides the secret being typed", async () => {
    const { user } = renderAccounts();
    await user.click(
      await screen.findByRole("button", { name: "Add credential" }),
    );
    const dialog = within(await screen.findByRole("dialog"));
    const key = dialog.getByLabelText("API key");
    expect(key).toHaveAttribute("type", "password");
    await user.click(dialog.getByRole("button", { name: "Show typed value" }));
    expect(key).toHaveAttribute("type", "text");
    await user.click(dialog.getByRole("button", { name: "Hide typed value" }));
    expect(key).toHaveAttribute("type", "password");
  });

  it("tells whether an OAuth credential is signed in, and keeps its tokens on edit", async () => {
    const oauth = (name: string, access_token: string) => ({
      ...anthropicCredential,
      name,
      auth: {
        type: "anthropic_oauth" as const,
        access_token,
        refresh_token: "",
        expires_at_ms: 0,
      },
    });
    const { user } = renderAccounts({
      "GET /api/admin/config": () =>
        json<ConfigPayload>({
          ...config,
          credentials: [oauth("with-token", "tok-1"), oauth("without", "")],
        }),
    });
    const row = await rowFor("with-token");
    expect(row.getByText("signed in")).toBeInTheDocument();
    expect(
      (await rowFor("without")).getByText("not signed in"),
    ).toBeInTheDocument();
    expect(document.body.innerHTML).not.toContain("tok-1");

    await user.click(row.getByRole("button", { name: "with-token" }));
    expect(
      await screen.findByText(
        "Stored tokens are kept. Use Sign in to replace them.",
      ),
    ).toBeInTheDocument();
  });

  it("closes the form without saving on Cancel and on Escape", async () => {
    const { user } = renderAccounts();
    const add = await screen.findByRole("button", { name: "Add credential" });
    await user.click(add);
    await user.type(await screen.findByLabelText("Name"), "typo");
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    await user.click(add);
    expect(await screen.findByLabelText("Name")).toHaveValue("");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("blocks the form while a save is running", async () => {
    let finish: (r: Response) => void = () => {};
    const { user } = renderAccounts({
      "PUT /api/admin/credentials/main-anthropic": () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    });
    const row = await rowFor("main-anthropic");
    await user.click(row.getByRole("button", { name: "main-anthropic" }));
    const dialog = within(await screen.findByRole("dialog"));
    await user.click(dialog.getByRole("button", { name: "Save" }));
    expect(
      await dialog.findByRole("button", { name: "Saving…" }),
    ).toBeDisabled();
    expect(dialog.getByRole("button", { name: "Cancel" })).toBeDisabled();
    finish(json<ConfigPayload>(config));
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
  });

  it("says why a mode change was refused", async () => {
    const { user } = renderAccounts({
      "PUT /api/admin/credentials/main-anthropic": () =>
        json({ error: "used by model 'claude-*'" }, { status: 400 }),
    });
    const row = await rowFor("main-anthropic");
    const mode = row.getByLabelText("Mode for main-anthropic");
    await chooseOption(user, mode, "Disabled");
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Mode not changed");
    expect(alert).toHaveTextContent("used by model 'claude-*'");
    expect(mode).toHaveTextContent("Enabled");
  });

  it("tests the typed model and remembers a success in the table", async () => {
    const post = capture<Schemas["TestProviderRequest"]>(() =>
      json<Schemas["TestProviderResponse"]>({
        success: true,
        latency_ms: 120,
        status_code: 200,
        error: null,
      }),
    );
    const { user } = renderAccounts({
      "GET /api/admin/credential-kinds": () => json({ kinds: [] }),
      "POST /api/admin/credentials/zai-coder/test": post.handler,
    });
    const row = await rowFor("zai-coder");
    // No kind is known, so there is no suggestion and the raw kind is shown.
    expect(row.getByText("zai")).toBeInTheDocument();
    await user.click(row.getByRole("button", { name: "zai-coder" }));
    await user.click(
      await screen.findByRole("button", { name: "Test zai-coder" }),
    );
    const dialog = within(await screen.findByRole("dialog", { name: /^Test/ }));
    expect(dialog.getByRole("button", { name: "Run test" })).toBeDisabled();
    await user.type(dialog.getByLabelText("Model"), " glm-5 ");
    await user.click(dialog.getByRole("button", { name: "Run test" }));

    expect(await dialog.findByText("120 ms")).toBeInTheDocument();
    expect(dialog.getByText("OK")).toBeInTheDocument();
    expect(post.bodies).toEqual([{ model: "glm-5" }]);
    await user.keyboard("{Escape}{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(row.getByText("OK · 120 ms")).toBeInTheDocument();
  });

  it("shows why a test could not run", async () => {
    const { user } = renderAccounts({
      "POST /api/admin/credentials/main-anthropic/test": () =>
        json(
          {
            error: {
              type: "permission_error",
              message: "needs credentials.write",
            },
          },
          { status: 403 },
        ),
    });
    const row = await rowFor("main-anthropic");
    await user.click(row.getByRole("button", { name: "main-anthropic" }));
    await user.click(
      await screen.findByRole("button", { name: "Test main-anthropic" }),
    );
    const dialog = within(await screen.findByRole("dialog", { name: /^Test/ }));
    await user.click(dialog.getByRole("button", { name: "Run test" }));
    const alert = await dialog.findByRole("alert");
    expect(alert).toHaveTextContent("Test failed");
    expect(alert).toHaveTextContent("needs credentials.write");
  });

  it("reloads both the config and the kinds on retry", async () => {
    let up = false;
    const down = () => json({ error: "database is down" }, { status: 503 });
    const { user } = renderAccounts({
      "GET /api/admin/config": () =>
        up ? json<ConfigPayload>(config) : down(),
      "GET /api/admin/credential-kinds": () => (up ? json(kinds) : down()),
    });
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "database is down",
    );
    expect(
      screen.getByRole("button", { name: "Add credential" }),
    ).toBeDisabled();
    up = true;
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect((await rowFor("zai-coder")).getByText("Z.ai")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Add credential" }),
    ).toBeEnabled();
  });

  it("invites to add the first credential", async () => {
    renderAccounts({
      "GET /api/admin/config": () =>
        json<ConfigPayload>({ ...config, credentials: [] }),
    });
    expect(await screen.findByText("No credentials yet")).toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });

  it("lists the providers with their default URLs in the Kind help", async () => {
    const { user } = renderAccounts();
    await user.click(
      await screen.findByRole("button", { name: "Add credential" }),
    );
    await user.click(await screen.findByRole("button", { name: "Help: Kind" }));
    const panel = within(await screen.findByRole("dialog", { name: "Kind" }));
    const items = panel.getAllByRole("listitem");
    expect(items).toHaveLength(7);
    expect(items[0]).toHaveTextContent(/https:\/\/api\.anthropic\.com$/);
    expect(items[0]).toHaveTextContent("Selected");
    expect(items[6]).toHaveTextContent("You enter the base URL.");
  });
});
