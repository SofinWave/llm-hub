import { t } from "@/i18n";
import type { FieldHelp } from "./accounts/fieldHelp";
import { KEY_PLACEHOLDER } from "./mcpClients";

/** Every config reads the key from here, so that no file holds it. */
const KEY_ENV = "LLM_HUB_API_KEY";
export const KEY_COMMAND = `export ${KEY_ENV}="${KEY_PLACEHOLDER}"`;

const pretty = (v: unknown) => JSON.stringify(v, null, 2);

/** `value` as one shell word. */
const word = (value: string) =>
  /^[\w./:@-]+$/.test(value) ? value : `'${value.replaceAll("'", "'\\''")}'`;

export type ConnectTool = {
  id: string;
  label: string;
  /** Where the config goes. Without it, `env` holds everything. */
  file?: string;
  config?: (origin: string, model: string) => string;
  /** Settings the tool reads from its environment, besides the key. */
  env?: (origin: string, model: string) => Record<string, string>;
  /** The variable the tool reads its key from, when it is not LLM_HUB_API_KEY. */
  keyEnv?: string;
  /** What each setting in `config` means. */
  configHelp?: Record<string, string>;
  /** What each variable in `env` means. */
  envHelp?: Record<string, string>;
  command: (model: string) => string;
  /** Its name in the mise registry. */
  mise: string;
  note?: string;
};

const ADDRESS = t("The hub's address. The tool sends its requests here.");
const ADDRESS_V1 = t(
  "The hub's address, with /v1 at the end because the tool speaks the OpenAI format.",
);
const MODEL = t("The model the tool uses, by its name in the hub.");
const CONTEXT = t(
  "How many tokens the model can read at once. Change it to what the real model takes.",
);
const KEY_FROM_ENV = t(
  "Your hub key. It is read from LLM_HUB_API_KEY, so the key itself is not written here.",
);
const LIST_NAME = t("The name the tool shows for the hub. You can change it.");

const settings = (help: Record<string, string> = {}) =>
  Object.entries(help).map(([name, description]) => ({
    value: name,
    label: name,
    description,
  }));

/** Explains `config`, setting by setting. */
export const configHelp = (tool: ConnectTool): FieldHelp => ({
  title: t("Config for {app}", { app: tool.label }),
  description: [t("The tool reads this file each time it starts.")],
  optionsTitle: t("What each line means"),
  options: settings(tool.configHelp),
});

/** Explains `terminalVariables`. */
export const variablesHelp = (tool: ConnectTool): FieldHelp => ({
  title: t("Variables in the terminal"),
  description: [
    t(
      "They last until you close this terminal. To keep them, put the same lines in ~/.zshrc or ~/.bashrc.",
    ),
  ],
  optionsTitle: t("What each line means"),
  options: settings(
    tool.envHelp ?? {
      [KEY_ENV]: t("Your hub key. The config file above reads it from here."),
    },
  ),
});

/** Explains `miseConfig` and `miseCommand`. */
export const miseHelp = (tool: ConnectTool): FieldHelp => ({
  title: "mise.toml",
  description: [
    t(
      "mise installs tools and sets variables for one folder. Other folders keep your own setup.",
    ),
    t(
      "mise trust lets mise use this file, mise install downloads the tool, and mise exec runs it with these settings.",
    ),
  ],
  optionsTitle: t("What each line means"),
  options: settings({
    "[tools]": t(
      "What to install. “latest” is the newest version; put a number there to stay on one.",
    ),
    ...(tool.envHelp && {
      "[env]": t("The variables to set in this folder."),
      ...tool.envHelp,
    }),
  }),
});

/** What to set in a terminal before opening the tool. */
export function terminalVariables(
  tool: ConnectTool,
  origin: string,
  model: string,
): string {
  if (!tool.keyEnv) return KEY_COMMAND;
  const env = Object.entries(tool.env?.(origin, model) ?? {}).map(
    ([name, value]) => `export ${name}=${word(value)}`,
  );
  return [...env, `export ${tool.keyEnv}=$${KEY_ENV}`].join("\n");
}

/** A mise.toml that installs the tool and points it at the hub. */
export function miseConfig(
  tool: ConnectTool,
  origin: string,
  model: string,
): string {
  const lines = ["[tools]", `${tool.mise} = "latest"`];
  const env = Object.entries(tool.env?.(origin, model) ?? {});
  if (tool.keyEnv) env.push([tool.keyEnv, `{{env.${KEY_ENV}}}`]);
  if (env.length > 0) {
    lines.push("", "[env]");
    for (const [name, value] of env)
      lines.push(`${name} = ${JSON.stringify(value)}`);
  }
  return lines.join("\n");
}

export const miseCommand = (tool: ConnectTool, model: string) =>
  `mise trust && mise install\nmise exec -- ${tool.command(model)}`;

export const CONNECT_TOOLS: readonly ConnectTool[] = [
  {
    id: "claude-code",
    label: "Claude Code",
    env: (origin, model) => ({
      ANTHROPIC_BASE_URL: origin,
      ANTHROPIC_MODEL: model,
      ANTHROPIC_DEFAULT_HAIKU_MODEL: model,
      CLAUDE_CODE_MAX_CONTEXT_TOKENS: "200000",
    }),
    keyEnv: "ANTHROPIC_AUTH_TOKEN",
    envHelp: {
      ANTHROPIC_BASE_URL: ADDRESS,
      ANTHROPIC_MODEL: MODEL,
      ANTHROPIC_DEFAULT_HAIKU_MODEL: t(
        "The model for small background jobs, such as naming a conversation. A cheaper one works well.",
      ),
      CLAUDE_CODE_MAX_CONTEXT_TOKENS: CONTEXT,
      ANTHROPIC_AUTH_TOKEN: KEY_FROM_ENV,
    },
    command: () => "claude",
    mise: "claude",
    note: t(
      "Claude Code cannot tell how much text a model with your own name can read. Set CLAUDE_CODE_MAX_CONTEXT_TOKENS to what the real model takes.",
    ),
  },
  {
    id: "codex",
    label: "Codex",
    file: "~/.codex/config.toml",
    config: (origin, model) => `model = ${JSON.stringify(model)}
model_provider = "llm-hub"
model_context_window = 200000

[model_providers.llm-hub]
name = "llm-hub"
base_url = "${origin}/v1"
env_key = "${KEY_ENV}"
wire_api = "responses"`,
    configHelp: {
      model: MODEL,
      model_provider: t("Which provider below to use."),
      model_context_window: CONTEXT,
      name: LIST_NAME,
      base_url: ADDRESS_V1,
      env_key: t(
        "The name of the variable that holds the key, not the key itself.",
      ),
      wire_api: t(
        "The API format. Keep responses: it is the one Codex uses with the hub.",
      ),
    },
    command: () => "codex",
    mise: "codex",
    note: t(
      "Use a model name of your own, like “smart”. For names Codex knows, such as gpt-5.6-luna, it speaks a protocol the hub does not support yet. Codex's web search does not work through the hub.",
    ),
  },
  {
    id: "antigravity",
    label: "Antigravity",
    env: (origin, model) => ({
      AGY_LLM_GATEWAY_URL: origin,
      AGY_LLM_GATEWAY_WIRE_PROTOCOL: "openai",
      AGY_LLM_GATEWAY_MODELS: model,
    }),
    keyEnv: "AGY_LLM_GATEWAY_API_KEY",
    envHelp: {
      AGY_LLM_GATEWAY_URL: ADDRESS,
      AGY_LLM_GATEWAY_WIRE_PROTOCOL: t(
        "The API format. Keep openai: the hub does not take Antigravity's default, genai.",
      ),
      AGY_LLM_GATEWAY_MODELS: t(
        "The models Antigravity may use, by their names in the hub. Separate several with commas.",
      ),
      AGY_LLM_GATEWAY_API_KEY: KEY_FROM_ENV,
    },
    command: () => "agy",
    mise: "antigravity-cli",
    note: t(
      "This is for Antigravity's terminal app, agy, version 1.2.15 or later. While these are set, it uses the hub and not your Google account.",
    ),
  },
  {
    id: "opencode",
    label: "OpenCode",
    file: "~/.config/opencode/opencode.json",
    config: (origin, model) =>
      pretty({
        $schema: "https://opencode.ai/config.json",
        provider: {
          "llm-hub": {
            npm: "@ai-sdk/openai-compatible",
            name: "llm-hub",
            options: { baseURL: `${origin}/v1`, apiKey: `{env:${KEY_ENV}}` },
            models: { [model]: { name: model } },
          },
        },
      }),
    configHelp: {
      npm: t(
        "The package OpenCode uses to speak the OpenAI format. Keep it as it is.",
      ),
      name: LIST_NAME,
      baseURL: ADDRESS_V1,
      apiKey: KEY_FROM_ENV,
      models: t(
        "The models to offer, by their names in the hub. Add a line for each.",
      ),
    },
    command: (model) => `opencode -m ${word(`llm-hub/${model}`)}`,
    mise: "opencode",
    note: t("Choose the model with /models."),
  },
  {
    id: "pi",
    label: "Pi.dev",
    file: "~/.pi/agent/models.json",
    config: (origin, model) =>
      pretty({
        providers: {
          "llm-hub": {
            baseUrl: origin,
            api: "anthropic-messages",
            apiKey: `$${KEY_ENV}`,
            models: [{ id: model, contextWindow: 200000, maxTokens: 32000 }],
          },
        },
      }),
    configHelp: {
      baseUrl: ADDRESS,
      api: t(
        "The API format. With anthropic-messages, the address has no /v1.",
      ),
      apiKey: KEY_FROM_ENV,
      id: MODEL,
      contextWindow: CONTEXT,
      maxTokens: t("The longest answer the model may write, in tokens."),
    },
    command: (model) => `pi --provider llm-hub --model ${word(model)}`,
    mise: "pi",
    note: t(
      "Choose the model with /model. Set contextWindow and maxTokens to what the real model takes.",
    ),
  },
];
