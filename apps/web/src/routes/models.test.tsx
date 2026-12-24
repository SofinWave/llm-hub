import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { components } from "@/api/schema";
import { json } from "@/test/fakeFetch";
import { renderApp } from "@/test/renderApp";
import { chooseOption, optionTexts } from "@/test/select";
import { config, kinds } from "./accounts/fixtures";

type Schemas = components["schemas"];
type ConfigPayload = Schemas["ConfigPayload"];
type Section = Schemas["ModelsSectionPayload"];

const goCredential: Schemas["CredentialPayload"] = {
  name: "go-main",
  kind: "opencode_go",
  mode: "enabled",
  enabled: true,
  auth: { type: "bearer", value: "go-secret" },
};

const disabledCredential: Schemas["CredentialPayload"] = {
  name: "retired",
  kind: "zai",
  mode: "disabled",
  enabled: false,
  auth: { type: "api_key", value: "retired-key" },
};

const withModel: ConfigPayload = {
  ...config,
  credentials: [
    ...(config.credentials ?? []),
    goCredential,
    disabledCredential,
  ],
  models: [
    {
      name: "smart",
      strategy: "round_robin",
      targets: [
        {
          credential: "main-anthropic",
          model: "claude-sonnet-4",
          thinking_level: "high",
          thinking_force: true,
        },
        { credential: "zai-coder", model: "glm-5", format: "openai" },
      ],
    },
  ],
};

function setup(
  current: ConfigPayload,
  put: (req: Request) => Response | Promise<Response> = () => json(current),
  kindsResponse: () => Response | Promise<Response> = () =>
    json<Schemas["CredentialKindsResponse"]>(kinds),
) {
  const user = userEvent.setup();
  const bodies: Section[] = [];
  const view = renderApp("/app/admin/models", {
    "GET /api/admin/config": () => json<ConfigPayload>(current),
    "GET /api/admin/credential-kinds": kindsResponse,
    "PUT /api/admin/models": async (req) => {
      bodies.push((await req.clone().json()) as Section);
      return put(req);
    },
  });
  return { user, bodies, ...view };
}

const dialog = () => within(screen.getByRole("dialog"));
const save = () => dialog().getByRole("button", { name: "Save" });
const target = (n: number) =>
  within(dialog().getByRole("group", { name: `Target ${n}` }));
const startModel = async (
  user: ReturnType<typeof userEvent.setup>,
  purpose: RegExp = /Give a model your own name/,
) => {
  await user.click(await screen.findByRole("button", { name: "Add model" }));
  await user.click(dialog().getByRole("button", { name: purpose }));
};
const openAdvanced = async (
  user: ReturnType<typeof userEvent.setup>,
  ...targets: number[]
) => {
  for (const n of targets)
    await user.click(target(n).getByRole("button", { name: /^Advanced/ }));
};
const openModel = async (
  user: ReturnType<typeof userEvent.setup>,
  name: string,
) => user.click(await screen.findByRole("button", { name }));

describe("Models screen", () => {
  it("lists existing models with per-target thinking and format", async () => {
    const { user } = setup(withModel);
    const row = await screen.findByRole("row", {
      name: /^smart Round robin main-anthropic \(claude-sonnet-4\)/,
    });
    expect(within(row).getByText("and 1 more")).toHaveAttribute(
      "title",
      "main-anthropic (claude-sonnet-4)\nzai-coder (glm-5)",
    );
    await openModel(user, "smart");
    await openAdvanced(user, 1, 2);
    expect(dialog().getByLabelText("Model name")).toHaveValue("smart");
    expect(dialog().getByLabelText("With several targets")).toHaveTextContent(
      "Round robin",
    );
    expect(target(1).getByLabelText("Credential")).toHaveTextContent(
      "main-anthropic",
    );
    expect(target(1).getByLabelText("Thinking level")).toHaveTextContent(
      "high",
    );
    expect(
      target(1).getByLabelText("Override the client's setting"),
    ).toBeChecked();
    expect(target(2).getByLabelText("Credential")).toHaveTextContent(
      "zai-coder",
    );
    expect(target(2).getByLabelText("Model at the provider")).toHaveValue(
      "glm-5",
    );
    expect(target(2).getByLabelText("Format")).toHaveTextContent("OpenAI chat");
  });

  it("treats a stored thinking_level of 'unset' as unchanged and sends null for it", async () => {
    const { user, bodies } = setup({
      ...withModel,
      models: [
        {
          name: "plain",
          targets: [
            {
              credential: "zai-coder",
              model: "glm-5",
              thinking_level: "unset",
              thinking_force: false,
            },
          ],
        },
      ],
    });
    await openModel(user, "plain");
    const name = dialog().getByLabelText("Model name");

    await user.type(name, "2");
    await user.click(save());

    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0].models[0]).toMatchObject({
      name: "plain2",
      targets: [{ credential: "zai-coder", thinking_level: null }],
    });
  });

  it("keeps Save disabled until the credential kinds have loaded", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { user, bodies } = setup(withModel, undefined, async () => {
      await gate;
      return json<Schemas["CredentialKindsResponse"]>(kinds);
    });
    await openModel(user, "smart");
    await user.type(dialog().getByLabelText("Model name"), "2");
    expect(save()).toBeDisabled();
    expect(bodies).toHaveLength(0);

    release();
    await waitFor(() => expect(save()).toBeEnabled());
    await user.click(save());
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(
      screen.queryByText(/thinking level .* is not offered/),
    ).not.toBeInTheDocument();
  });

  it("is reachable from the sidebar", async () => {
    setup(withModel);
    expect(
      await screen.findByRole("link", { name: "Models" }),
    ).toBeInTheDocument();
  });

  it("adds a model with two targets and saves thinking and format to PUT /api/admin/models", async () => {
    const { user, bodies } = setup({ ...withModel, models: [] });
    await screen.findByText(/No models yet/);

    await startModel(user);
    await user.type(dialog().getByLabelText("Model name"), "fast");
    await chooseOption(
      user,
      target(1).getByLabelText("Credential"),
      "zai-coder",
    );
    await user.type(
      target(1).getByLabelText("Model at the provider"),
      "glm-4.5-air",
    );
    await openAdvanced(user, 1);
    await chooseOption(user, target(1).getByLabelText("Format"), "OpenAI chat");
    await user.click(screen.getByRole("button", { name: "Add target" }));
    await chooseOption(
      user,
      target(2).getByLabelText("Credential"),
      "main-anthropic",
    );
    await user.type(
      target(2).getByLabelText("Model at the provider"),
      "claude-haiku-4",
    );
    await openAdvanced(user, 2);
    await chooseOption(
      user,
      target(2).getByLabelText("Thinking level"),
      "high",
    );
    await user.click(target(2).getByLabelText("Override the client's setting"));
    await user.click(save());

    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(await screen.findByText("Models saved")).toBeInTheDocument();
    expect(bodies[0]).toEqual({
      models: [
        {
          name: "fast",
          strategy: "failover",
          targets: [
            {
              credential: "zai-coder",
              model: "glm-4.5-air",
              thinking_level: null,
              thinking_force: false,
              format: "openai",
            },
            {
              credential: "main-anthropic",
              model: "claude-haiku-4",
              thinking_level: "high",
              thinking_force: true,
              format: null,
            },
          ],
        },
      ],
    });
  });

  it("offers only the thinking levels of the credential's kind and hides the select when it has none", async () => {
    const { user } = setup({ ...withModel, models: [] });
    await screen.findByText(/No models yet/);
    await startModel(user);
    await openAdvanced(user, 1);

    await chooseOption(
      user,
      target(1).getByLabelText("Credential"),
      "main-anthropic",
    );
    expect(
      await optionTexts(user, target(1).getByLabelText("Thinking level")),
    ).toEqual(["Unset", "off", "low", "medium", "high", "xhigh", "max"]);

    await chooseOption(user, target(1).getByLabelText("Credential"), "go-main");
    expect(
      target(1).queryByLabelText("Thinking level"),
    ).not.toBeInTheDocument();
    expect(
      target(1).queryByLabelText("Override the client's setting"),
    ).not.toBeInTheDocument();
  });

  it("shows the force checkbox only once a level is chosen, and resets a level the new kind lacks", async () => {
    const { user, bodies } = setup(withModel);
    await openModel(user, "smart");
    await openAdvanced(user, 1, 2);
    // Target 2 (z.ai) has no level yet: no force checkbox.
    expect(
      target(2).queryByLabelText("Override the client's setting"),
    ).not.toBeInTheDocument();

    // Moving target 1 (level high, forced) to a kind without levels drops both.
    await chooseOption(user, target(1).getByLabelText("Credential"), "go-main");
    expect(
      target(1).queryByLabelText("Thinking level"),
    ).not.toBeInTheDocument();
    await user.click(save());
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0].models[0].targets[0]).toMatchObject({
      credential: "go-main",
      thinking_level: null,
      thinking_force: false,
    });
  });

  it("offers existing credentials but not disabled ones", async () => {
    const { user } = setup({ ...withModel, models: [] });
    await screen.findByText(/No models yet/);
    await startModel(user);
    await user.click(target(1).getByLabelText("Credential"));
    expect(await screen.findByText("go-main")).toBeInTheDocument();
    expect(screen.getByText("zai-coder")).toBeInTheDocument();
    expect(screen.queryByText("retired")).not.toBeInTheDocument();
  });

  it("adds a model from the template of a credential kind", async () => {
    const { user, bodies } = setup({ ...withModel, models: [] });
    await screen.findByText(/No models yet/);

    await user.click(screen.getByRole("button", { name: "Add model" }));
    const dialog = within(await screen.findByRole("dialog"));
    // Only opencode_go suggests models in the fixture.
    expect(dialog.getByRole("button", { name: /^gpt-/ })).toBeInTheDocument();
    expect(dialog.queryByText(/main-anthropic/)).not.toBeInTheDocument();
    await user.click(dialog.getByRole("button", { name: /^minimax-/ }));

    expect(await screen.findByLabelText("Model name")).toHaveValue("minimax-*");
    expect(target(1).getByLabelText("Credential")).toHaveTextContent("go-main");
    expect(target(1).getByLabelText("Model at the provider")).toHaveValue("*");
    await openAdvanced(user, 1);
    expect(target(1).getByLabelText("Format")).toHaveTextContent("Anthropic");

    await user.click(save());
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0].models).toEqual([
      {
        name: "minimax-*",
        strategy: "failover",
        targets: [
          {
            credential: "go-main",
            model: "*",
            thinking_level: null,
            thinking_force: false,
            format: "anthropic",
          },
        ],
      },
    ]);
  });

  it("does not offer a template whose model name is already in the list", async () => {
    const { user } = setup({
      ...withModel,
      models: [
        {
          name: "minimax-*",
          targets: [{ credential: "go-main", model: "*" }],
        },
      ],
    });
    await screen.findByRole("button", { name: "minimax-*" });
    await user.click(screen.getByRole("button", { name: "Add model" }));
    const dialog = within(await screen.findByRole("dialog"));
    expect(
      dialog.queryByRole("button", { name: /^minimax-/ }),
    ).not.toBeInTheDocument();
    expect(dialog.getByRole("button", { name: /^gpt-/ })).toBeInTheDocument();
  });

  it("accepts a wildcard name with a pass-through target", async () => {
    const { user, bodies } = setup({ ...withModel, models: [] });
    await screen.findByText(/No models yet/);
    await startModel(user);
    await user.type(dialog().getByLabelText("Model name"), "claude-*");
    await chooseOption(
      user,
      target(1).getByLabelText("Credential"),
      "main-anthropic",
    );
    await user.type(target(1).getByLabelText("Model at the provider"), "*");
    await user.click(save());

    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0].models[0]).toMatchObject({
      name: "claude-*",
      targets: [{ credential: "main-anthropic", model: "*" }],
    });
  });

  it("removes a target, and a model after asking", async () => {
    const fast = {
      name: "fast",
      targets: [{ credential: "zai-coder", model: "glm-4.5-air" }],
    };
    const { user, bodies } = setup({
      ...withModel,
      models: [...(withModel.models ?? []), fast],
    });
    await openModel(user, "smart");
    await user.click(dialog().getByRole("button", { name: "Remove target 1" }));
    await user.click(save());
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0].models.map((m) => m.name)).toEqual(["smart", "fast"]);
    expect(bodies[0].models[0].targets).toEqual([
      {
        credential: "zai-coder",
        model: "glm-5",
        thinking_level: null,
        thinking_force: false,
        format: "openai",
      },
    ]);

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await openModel(user, "fast");
    await user.click(dialog().getByRole("button", { name: "Delete" }));
    const ask = within(await screen.findByRole("alertdialog"));
    await user.click(ask.getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(bodies).toHaveLength(2));
    expect(bodies[1].models.map((m) => m.name)).toEqual(["smart"]);
  });

  it("reorders targets", async () => {
    const { user, bodies } = setup(withModel);
    await openModel(user, "smart");
    await user.click(screen.getByRole("button", { name: "Move target 2 up" }));
    await user.click(save());

    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0].models[0].targets.map((t) => t.credential)).toEqual([
      "zai-coder",
      "main-anthropic",
    ]);
  });

  it.each([
    ["", "Name is required"],
    ["my model", "Name must not contain spaces"],
  ])("rejects the model name %j", async (name, message) => {
    const { user, bodies } = setup(withModel);
    await openModel(user, "smart");
    const input = dialog().getByLabelText("Model name");
    await user.clear(input);
    if (name) await user.type(input, name);
    await user.click(save());
    expect(await screen.findByText(message)).toBeVisible();
    expect(bodies).toHaveLength(0);
  });

  it("blocks a duplicate model name with a message", async () => {
    const { user, bodies } = setup(withModel);
    await screen.findByRole("button", { name: "smart" });
    await startModel(user);
    await user.type(dialog().getByLabelText("Model name"), "smart");
    await user.type(target(1).getByLabelText("Model at the provider"), "m");
    await user.click(save());
    expect(await screen.findByText("Name is already used")).toBeVisible();
    expect(bodies).toHaveLength(0);
  });

  it("rejects a model without targets", async () => {
    const { user, bodies } = setup({
      ...withModel,
      models: [
        {
          name: "solo",
          targets: [{ credential: "zai-coder", model: "glm-5" }],
        },
      ],
    });
    await openModel(user, "solo");
    await user.click(screen.getByRole("button", { name: "Remove target 1" }));
    await user.click(save());
    expect(await screen.findByText("Add at least one target")).toBeVisible();
    expect(bodies).toHaveLength(0);
  });

  it("rejects a target without an upstream model", async () => {
    const { user, bodies } = setup(withModel);
    await openModel(user, "smart");
    await user.clear(target(2).getByLabelText("Model at the provider"));
    await user.click(save());
    expect(await screen.findByText(/Enter the provider's model/)).toBeVisible();
    expect(bodies).toHaveLength(0);
  });

  it("rejects a target naming a credential that no longer exists", async () => {
    const { user, bodies } = setup({
      ...withModel,
      models: [
        {
          name: "orphan",
          targets: [{ credential: "gone", model: "m" }],
        },
      ],
    });
    await openModel(user, "orphan");
    await user.type(dialog().getByLabelText("Model name"), "2");
    await user.click(save());
    expect(
      await screen.findByText("This credential does not exist"),
    ).toBeVisible();
    expect(bodies).toHaveLength(0);
  });

  it("rejects a target naming a disabled credential", async () => {
    const { user, bodies } = setup({
      ...withModel,
      models: [
        {
          name: "parked",
          targets: [{ credential: "retired", model: "m" }],
        },
      ],
    });
    await openModel(user, "parked");
    await user.type(dialog().getByLabelText("Model name"), "2");
    await user.click(save());
    expect(
      await screen.findByText("This credential is disabled"),
    ).toBeVisible();
    expect(bodies).toHaveLength(0);
  });

  it("keeps the edits and shows the message when the server answers 400", async () => {
    const { user, bodies } = setup(withModel, () =>
      json<Schemas["ErrorEnvelope"]>(
        {
          error: {
            type: "invalid_request",
            message: "model 'smart' references disabled credential 'zai-coder'",
          },
        },
        { status: 400 },
      ),
    );
    await openModel(user, "smart");
    const input = dialog().getByLabelText("Model name");
    await user.type(input, "2");
    await user.click(save());
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "references disabled credential",
    );
    expect(bodies).toHaveLength(1);
    expect(dialog().getByLabelText("Model name")).toHaveValue("smart2");
  });

  it("offers no editor until the config loads, and retries", async () => {
    const user = userEvent.setup();
    let allowed = false;
    renderApp("/app/admin/models", {
      "GET /api/admin/credential-kinds": () => json(kinds),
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
      await screen.findByRole("button", { name: "Add model" }),
    ).toBeInTheDocument();
  });

  it("saves a changed strategy and target order", async () => {
    const { user, bodies } = setup(withModel);
    await openModel(user, "smart");
    await chooseOption(
      user,
      dialog().getByLabelText("With several targets"),
      "Failover",
    );
    await user.click(
      screen.getByRole("button", { name: "Move target 1 down" }),
    );
    expect(
      screen.getByRole("button", { name: "Move target 1 up" }),
    ).toBeDisabled();
    await user.click(save());
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0].models[0].strategy).toBe("failover");
    expect(bodies[0].models[0].targets.map((t) => t.credential)).toEqual([
      "zai-coder",
      "main-anthropic",
    ]);
  });

  it("drops the override together with the thinking level", async () => {
    const { user, bodies } = setup(withModel);
    await openModel(user, "smart");
    await openAdvanced(user, 1);
    await chooseOption(
      user,
      target(1).getByLabelText("Thinking level"),
      "Unset",
    );
    await user.click(save());
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0].models[0].targets[0]).toMatchObject({
      thinking_level: null,
      thinking_force: false,
    });
  });

  it("asks for a credential when none can be used", async () => {
    const { user, bodies } = setup({
      ...config,
      credentials: [disabledCredential],
      models: [],
    });
    await startModel(user);
    await user.type(dialog().getByLabelText("Model name"), "smart");
    await user.click(save());
    expect(await screen.findByText("Choose a credential")).toBeInTheDocument();
    expect(bodies).toHaveLength(0);
  });

  it("starts from what the model is for", async () => {
    const { user, bodies } = setup({ ...withModel, models: [] });
    // The empty list offers the same choices.
    await user.click(
      await screen.findByRole("button", { name: /Share the load/ }),
    );
    expect(dialog().getByLabelText("With several targets")).toHaveTextContent(
      "Round robin",
    );
    await user.type(dialog().getByLabelText("Model name"), "fast");
    expect(dialog().queryByRole("status")).toBeNull();
    await user.type(target(1).getByLabelText("Model at the provider"), "a");
    await user.type(target(2).getByLabelText("Model at the provider"), "b");
    expect(dialog().getByRole("status")).toHaveTextContent(
      "An app asks for fast. The hub takes turns between main-anthropic (a), zai-coder (b).",
    );
    await user.click(save());
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0].models[0]).toMatchObject({
      name: "fast",
      strategy: "round_robin",
      targets: [
        { credential: "main-anthropic", model: "a" },
        { credential: "zai-coder", model: "b" },
      ],
    });
  });

  it("asks how to choose a target only when there are several", async () => {
    const { user } = setup(withModel);
    await startModel(user, /Open a whole family/);
    expect(target(1).getByLabelText("Model at the provider")).toHaveValue("*");
    expect(dialog().queryByLabelText("With several targets")).toBeNull();
    await user.click(dialog().getByRole("button", { name: "Add target" }));
    expect(dialog().getByLabelText("With several targets")).toBeInTheDocument();
  });

  it("shows how to call a saved model", async () => {
    const { user } = setup(withModel);
    expect(
      await screen.findByRole("button", { name: "Copy smart" }),
    ).toBeInTheDocument();
    await openModel(user, "smart");
    expect(dialog().getByText(/^curl /)).toHaveTextContent(
      `${window.location.origin}/v1/messages`,
    );
    expect(dialog().getByText(/^curl /)).toHaveTextContent('"model":"smart"');
  });

  it.each([
    [
      "smart",
      {
        model: "smart",
        strategy: "failover",
        targets: [
          { credential: "a", model: "x" },
          { credential: "b", model: "y" },
        ],
      },
      "smart matches the entry smart. The hub sends it to a (x). If that is down or over its quota, it tries b (y).",
    ],
    [
      "a/x",
      {
        model: null,
        strategy: null,
        targets: [{ credential: "a", model: "x" }],
      },
      "a/x names a credential, so the list below is not used. The hub sends it to a (x).",
    ],
    [
      "nope",
      { model: null, strategy: null, targets: [] },
      "Nothing serves nope, so the hub refuses the request.",
    ],
  ] as const)("asks the hub where %s goes", async (name, route, answer) => {
    const user = userEvent.setup();
    const asked: (string | null)[] = [];
    renderApp("/app/admin/models", {
      "GET /api/admin/credential-kinds": () => json(kinds),
      "GET /api/admin/config": () => json<ConfigPayload>(withModel),
      "GET /api/admin/models/route": (req) => {
        asked.push(new URL(req.url).searchParams.get("model"));
        return json(route);
      },
    });
    await user.type(
      await screen.findByLabelText("Where does a model name go?"),
      `${name}{Enter}`,
    );
    expect(await screen.findByText(answer)).toBeInTheDocument();
    expect(asked).toEqual([name]);
  });
});
