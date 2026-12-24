import { t } from "@/i18n";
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
  /** Where the config goes. Without it, `run` holds everything. */
  file?: string;
  config?: (origin: string, model: string) => string;
  run: (origin: string, model: string) => string;
  note?: string;
};

export const CONNECT_TOOLS: readonly ConnectTool[] = [
  {
    id: "claude-code",
    label: "Claude Code",
    run: (origin, model) =>
      [
        `ANTHROPIC_BASE_URL=${origin}`,
        `ANTHROPIC_AUTH_TOKEN=$${KEY_ENV}`,
        `ANTHROPIC_MODEL=${word(model)}`,
        `ANTHROPIC_DEFAULT_HAIKU_MODEL=${word(model)}`,
        "CLAUDE_CODE_MAX_CONTEXT_TOKENS=200000",
        "claude",
      ].join(" \\\n  "),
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
    run: () => "codex",
    note: t(
      "Use a model name of your own, like “smart”. For names Codex knows, such as gpt-5.6-luna, it speaks a protocol the hub does not support yet. Codex's web search does not work through the hub.",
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
    run: (_, model) => `opencode -m ${word(`llm-hub/${model}`)}`,
  },
  {
    id: "pi",
    label: "pi",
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
    run: (_, model) => `pi --provider llm-hub --model ${word(model)}`,
    note: t("Set contextWindow and maxTokens to what the real model takes."),
  },
];
