import {
  type AccountFormValues,
  CREDENTIAL_MODES,
  type CredentialKindInfo,
  type CredentialMode,
  FORMAT_MODES,
  THINKING_MODES,
} from "./accountModel";

export type HelpTopic =
  | "name"
  | "kind"
  | "mode"
  | "authType"
  | "secret"
  | "anthropicBaseUrl"
  | "openaiBaseUrl"
  | "formatMode"
  | "thinkingMode"
  | "sanitizeEmptyTools";

export type HelpOption = {
  value: string;
  label: string;
  description: string;
};

export type FieldHelp = {
  title: string;
  /** One entry per paragraph. */
  description: string[];
  options?: HelpOption[];
  /** The option the form currently holds. */
  selected?: string;
};

type OptionText = { label: string; description: string };

const MODES: Record<CredentialMode, OptionText> = {
  enabled: {
    label: "Enabled",
    description: "Receives requests, and its account usage is tracked.",
  },
  monitor: {
    label: "Monitor",
    description:
      "Never receives requests, but its balance and quota are still tracked. Use it to park a subscription; models that name it skip to their next target.",
  },
  disabled: {
    label: "Disabled",
    description:
      "Fully off: no requests and no usage tracking. Not allowed while a model still names this credential.",
  },
};

const AUTH_TYPES: Record<string, OptionText> = {
  api_key: {
    label: "API key",
    description:
      "Sent as the x-api-key header. OpenAI-compatible endpoints get it as Authorization: Bearer instead. The usual choice for a key from the provider's console.",
  },
  bearer: {
    label: "Bearer token",
    description: "Always sent as Authorization: Bearer.",
  },
  anthropic_oauth: {
    label: "Anthropic OAuth",
    description:
      "Sign in with a Claude account. Save first, then use Sign in; the hub refreshes the tokens by itself.",
  },
  openai_oauth: {
    label: "OpenAI OAuth",
    description:
      "Sign in with a ChatGPT account. Save first, then use Sign in; the hub refreshes the tokens by itself.",
  },
};

const FORMATS: Record<(typeof FORMAT_MODES)[number], OptionText> = {
  both: {
    label: "Both",
    description:
      "Each client goes to the endpoint that matches its own format. The hub translates only when the credential has no such endpoint.",
  },
  anthropic: {
    label: "Anthropic only",
    description:
      "Everything goes to the Anthropic base URL; requests from OpenAI clients are translated.",
  },
  openai: {
    label: "OpenAI only",
    description:
      "Everything goes to the OpenAI base URL; requests from Anthropic clients are translated.",
  },
};

const THINKING: Record<(typeof THINKING_MODES)[number], OptionText> = {
  split_only: {
    label: "Split only",
    description:
      "Removes thinking tags from the answer but keeps the reasoning in its own fields, so clients can still show it.",
  },
  strip_all: {
    label: "Strip all",
    description: "Removes all thinking: the tags and the reasoning fields.",
  },
};

const pick = <T extends string>(
  values: readonly T[],
  texts: Record<T, OptionText>,
): HelpOption[] => values.map((value) => ({ value, ...texts[value] }));

type HelpContext = {
  values: AccountFormValues;
  /** Undefined when this proxy doesn't know the stored kind. */
  kind: CredentialKindInfo | undefined;
  kinds: readonly CredentialKindInfo[];
};

const defaultUrl = (url: string | null | undefined, label?: string) =>
  url
    ? `Default for ${label}: ${url}`
    : `${label ?? "This kind"} has no default for this field.`;

/** Help text for one field, reflecting what the form currently holds. */
export function fieldHelp(
  topic: HelpTopic,
  { values, kind, kinds }: HelpContext,
): FieldHelp {
  switch (topic) {
    case "name":
      return {
        title: "Name",
        description: [
          "A unique name for this account. Models and quota rules refer to the credential by it, and it is shown as the provider in the request log.",
          "Clients can also call <name>/<model> to go straight to this credential.",
          "Letters, digits, - and _ only. It can't be changed after saving.",
        ],
      };
    case "kind":
      return {
        title: "Kind",
        description: [
          "The provider this account belongs to. It sets the default base URLs, the auth types on offer and how requests are adapted for the provider.",
          "Provider not listed? Pick Custom and enter its OpenAI- or Anthropic-compatible base URL.",
          "Changing the kind of a saved credential means entering its key again.",
        ],
        options: kinds.map((k) => ({
          value: k.kind,
          label: k.label,
          description:
            [k.default_anthropic_base_url, k.default_openai_base_url]
              .filter(Boolean)
              .join("\n") || "You enter the base URL.",
        })),
        selected: values.kind,
      };
    case "mode":
      return {
        title: "Mode",
        description: ["Whether the hub may send requests to this credential."],
        options: pick(CREDENTIAL_MODES, MODES),
        selected: values.mode,
      };
    case "authType":
      return {
        title: "Auth type",
        description: [
          "How the hub signs in to the provider. This is separate from the virtual key your clients use to call the hub.",
        ],
        options: (kind?.auth_types ?? []).map((value) => ({
          value,
          ...(AUTH_TYPES[value] ?? { label: value, description: "" }),
        })),
        selected: values.authType,
      };
    case "secret":
      return {
        title: values.authType === "api_key" ? "API key" : "Token",
        description: [
          "The key from the provider. It is encrypted in the database and sent exactly as typed, so paste the real value: environment variable names are not expanded.",
          "When editing, leave it blank to keep the stored value.",
        ],
      };
    case "anthropicBaseUrl":
      return {
        title: "Anthropic base URL",
        description: [
          "The provider's Anthropic-compatible endpoint, used for /v1/messages requests. Leave it blank if the provider has none.",
          "Your key is sent to this address, so only enter one you trust.",
          defaultUrl(kind?.default_anthropic_base_url, kind?.label),
        ],
      };
    case "openaiBaseUrl":
      return {
        title: "OpenAI base URL",
        description: [
          "The provider's OpenAI-compatible endpoint, used for /v1/chat/completions requests. It usually ends in /v1; don't include /chat/completions.",
          "At least one of the two base URLs is needed. With only one, the hub translates requests in the other format.",
          "Your key is sent to this address, so only enter one you trust.",
          defaultUrl(kind?.default_openai_base_url, kind?.label),
        ],
      };
    case "formatMode":
      return {
        title: "Format mode",
        description: [
          "Which of the provider's endpoints the hub may use. Pin one when the other misbehaves.",
          "If the pinned format has no base URL, this setting is ignored.",
        ],
        options: pick(FORMAT_MODES, FORMATS),
        selected: values.formatMode,
      };
    case "thinkingMode":
      return {
        title: "Thinking mode",
        description: [
          "What happens to the model's reasoning before the answer reaches the client.",
        ],
        options: pick(THINKING_MODES, THINKING),
        selected: values.thinkingMode,
      };
    case "sanitizeEmptyTools":
      return {
        title: "Drop empty bash tool calls",
        description: [
          "Some models call the bash tool with no command, which makes coding agents fail or loop. This removes those calls from the response.",
          "Applies to responses from the Anthropic base URL.",
        ],
        options: [
          {
            value: "true",
            label: "On",
            description: "Empty calls are removed.",
          },
          {
            value: "false",
            label: "Off",
            description: "Responses pass through unchanged. The default.",
          },
        ],
        selected: String(values.sanitizeEmptyTools),
      };
  }
}
