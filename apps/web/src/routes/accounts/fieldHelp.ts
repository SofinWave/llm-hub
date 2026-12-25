import { t } from "@/i18n";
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
  | "displayName"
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
  /** Labelled facts below the description. */
  details?: { label: string; text: string }[];
};

export type FieldHelp = {
  title: string;
  /** One entry per paragraph. */
  description: string[];
  options?: HelpOption[];
  /** The heading over `options`, when it is not "Options". */
  optionsTitle?: string;
  /** The option the form currently holds. */
  selected?: string;
};

type OptionText = Omit<HelpOption, "value">;

const MODES: Record<CredentialMode, OptionText> = {
  enabled: {
    label: t("Enabled"),
    description: t("Receives requests, and its account usage is tracked."),
  },
  monitor: {
    label: t("Monitor"),
    description: t(
      "Never receives requests, but its balance and quota are still tracked. Use it to park a subscription; models that name it skip to their next target.",
    ),
  },
  disabled: {
    label: t("Disabled"),
    description: t(
      "Fully off: no requests and no usage tracking. Not allowed while a model still names this credential.",
    ),
  },
};

const AUTH_TYPES: Record<string, OptionText> = {
  api_key: {
    label: t("API key"),
    description: t("A long-lived key you create at the provider."),
    details: [
      {
        label: t("When to use"),
        text: t("Most providers. Pick this one if you are not sure."),
      },
      {
        label: t("Where to get it"),
        text: t(
          "The API keys page of the provider's console. Usage is billed to that account.",
        ),
      },
      {
        label: t("How it is sent"),
        text: t(
          "As the x-api-key header to the Anthropic base URL, and as Authorization: Bearer to the OpenAI base URL.",
        ),
      },
      {
        label: t("Good to know"),
        text: t(
          "It works until you revoke it at the provider; the hub never renews it.",
        ),
      },
    ],
  },
  bearer: {
    label: t("Bearer token"),
    description: t(
      "A key or token that must always travel as Authorization: Bearer.",
    ),
    details: [
      {
        label: t("When to use"),
        text: t(
          "The provider's Anthropic endpoint rejects x-api-key, or its docs ask for a Bearer token.",
        ),
      },
      {
        label: t("How it is sent"),
        text: t(
          "As Authorization: Bearer to both base URLs. On the OpenAI base URL this is the same as API key.",
        ),
      },
      {
        label: t("Good to know"),
        text: t(
          "Enter only the token, without the word Bearer. The hub does not renew it, so a short-lived token stops working when it expires.",
        ),
      },
    ],
  },
  anthropic_oauth: {
    label: t("Anthropic OAuth"),
    description: t("Signs in with a Claude account instead of a key."),
    details: [
      {
        label: t("When to use"),
        text: t(
          "You want requests to use your Claude subscription rather than API credit.",
        ),
      },
      {
        label: t("Where to get it"),
        text: t(
          "Save the credential, then press Sign in on its row. Approve access in the page that opens and paste the code it shows.",
        ),
      },
      {
        label: t("Good to know"),
        text: t(
          "The hub renews the token shortly before it expires. If you revoke access, sign in again. This sign-in is made for Anthropic's own apps, so it may change or be restricted without notice.",
        ),
      },
    ],
  },
  openai_oauth: {
    label: t("OpenAI OAuth"),
    description: t("Uses the ChatGPT account signed in to the Codex CLI."),
    details: [
      {
        label: t("When to use"),
        text: t(
          "You want requests to use your ChatGPT subscription, with the Codex kind.",
        ),
      },
      {
        label: t("Where to get it"),
        text: t(
          "Run codex login where the hub runs, save the credential, then press Sign in on its row. The hub imports the token from ~/.codex/auth.json.",
        ),
      },
      {
        label: t("Good to know"),
        text: t(
          "The hub renews the token shortly before it expires. This sign-in is made for the Codex CLI, so it may change or be restricted without notice.",
        ),
      },
    ],
  },
};

/** Which auth type to pick for kinds where the answer is not just "API key". */
const AUTH_ADVICE: Record<string, string> = {
  anthropic: t(
    "For Anthropic: choose API key for a key from the Claude Console, or Anthropic OAuth to use a Claude subscription.",
  ),
  openai: t(
    "For OpenAI: choose API key with a key from the OpenAI platform. To use a ChatGPT subscription, pick the Codex kind instead.",
  ),
  codex: t(
    "For Codex: choose OpenAI OAuth. Codex runs on a ChatGPT account; a key from the OpenAI platform belongs to the OpenAI kind.",
  ),
  muse: t(
    "For Muse Code: to use a Meta subscription, enter any text as the key, save, then press Sign in on its row. The hub replaces it with the key Meta issues.",
  ),
};

const FORMATS: Record<(typeof FORMAT_MODES)[number], OptionText> = {
  both: {
    label: t("Both"),
    description: t(
      "Each client goes to the endpoint that matches its own format. The hub translates only when the credential has no such endpoint.",
    ),
  },
  anthropic: {
    label: t("Anthropic only"),
    description: t(
      "Everything goes to the Anthropic base URL; requests from OpenAI clients are translated.",
    ),
  },
  openai: {
    label: t("OpenAI only"),
    description: t(
      "Everything goes to the OpenAI base URL; requests from Anthropic clients are translated.",
    ),
  },
};

const THINKING: Record<(typeof THINKING_MODES)[number], OptionText> = {
  split_only: {
    label: t("Split only"),
    description: t(
      "Removes thinking tags from the answer but keeps the reasoning in its own fields, so clients can still show it.",
    ),
  },
  strip_all: {
    label: t("Strip all"),
    description: t("Removes all thinking: the tags and the reasoning fields."),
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
    ? t("Default for {label}: {url}", { label: label ?? t("This kind"), url })
    : t("{label} has no default for this field.", {
        label: label ?? t("This kind"),
      });

/** Help text for one field, reflecting what the form currently holds. */
export function fieldHelp(
  topic: HelpTopic,
  { values, kind, kinds }: HelpContext,
): FieldHelp {
  switch (topic) {
    case "name":
      return {
        title: t("Name"),
        description: [
          t(
            "A unique name for this account. Models, quota rules and the request log refer to the credential by it.",
          ),
          t(
            "Clients can also call <name>/<model> to go straight to this credential.",
          ),
          t("Letters, digits, - and _ only. It can't be changed after saving."),
        ],
      };
    case "displayName":
      return {
        title: t("Display name"),
        description: [
          t(
            "What the web UI shows for this account instead of its name. Spaces, accents and symbols are fine.",
          ),
          t(
            "Only a label: models, quota rules and clients keep using the name, so changing it breaks nothing.",
          ),
        ],
      };
    case "kind":
      return {
        title: t("Kind"),
        description: [
          t(
            "The provider this account belongs to. It sets the default base URLs, the auth types on offer and how requests are adapted for the provider.",
          ),
          t(
            "Provider not listed? Pick Custom and enter its OpenAI- or Anthropic-compatible base URL.",
          ),
          t(
            "Changing the kind of a saved credential means entering its key again.",
          ),
        ],
        options: kinds.map((k) => ({
          value: k.kind,
          label: k.label,
          description:
            [k.default_anthropic_base_url, k.default_openai_base_url]
              .filter(Boolean)
              .join("\n") || t("You enter the base URL."),
        })),
        selected: values.kind,
      };
    case "mode":
      return {
        title: t("Mode"),
        description: [
          t("Whether the hub may send requests to this credential."),
        ],
        options: pick(CREDENTIAL_MODES, MODES),
        selected: values.mode,
      };
    case "authType":
      return {
        title: t("Auth type"),
        description: [
          t(
            "How the hub signs in to the provider. This is separate from the virtual key your clients use to call the hub.",
          ),
          ...(kind
            ? [
                AUTH_ADVICE[kind.kind] ??
                  t(
                    "For {label}: choose API key and paste the key from its console.",
                    {
                      label: kind.label,
                    },
                  ),
              ]
            : []),
        ],
        options: (kind?.auth_types ?? []).map((value) => ({
          value,
          ...(AUTH_TYPES[value] ?? { label: value, description: "" }),
        })),
        selected: values.authType,
      };
    case "secret":
      return {
        title: values.authType === "api_key" ? t("API key") : t("Token"),
        description: [
          t(
            "The key from the provider. It is encrypted in the database and sent exactly as typed, so paste the real value: environment variable names are not expanded.",
          ),
          t("When editing, leave it blank to keep the stored value."),
        ],
      };
    case "anthropicBaseUrl":
      return {
        title: t("Anthropic base URL"),
        description: [
          t(
            "The provider's Anthropic-compatible endpoint, used for /v1/messages requests. Leave it blank if the provider has none.",
          ),
          t("Your key is sent to this address, so only enter one you trust."),
          defaultUrl(kind?.default_anthropic_base_url, kind?.label),
        ],
      };
    case "openaiBaseUrl":
      return {
        title: t("OpenAI base URL"),
        description: [
          t(
            "The provider's OpenAI-compatible endpoint, used for /v1/chat/completions requests. It usually ends in /v1; don't include /chat/completions.",
          ),
          t(
            "At least one of the two base URLs is needed. With only one, the hub translates requests in the other format.",
          ),
          t("Your key is sent to this address, so only enter one you trust."),
          defaultUrl(kind?.default_openai_base_url, kind?.label),
        ],
      };
    case "formatMode":
      return {
        title: t("Format mode"),
        description: [
          t(
            "Which of the provider's endpoints the hub may use. Pin one when the other misbehaves.",
          ),
          t("If the pinned format has no base URL, this setting is ignored."),
        ],
        options: pick(FORMAT_MODES, FORMATS),
        selected: values.formatMode,
      };
    case "thinkingMode":
      return {
        title: t("Thinking mode"),
        description: [
          t(
            "What happens to the model's reasoning before the answer reaches the client.",
          ),
        ],
        options: pick(THINKING_MODES, THINKING),
        selected: values.thinkingMode,
      };
    case "sanitizeEmptyTools":
      return {
        title: t("Drop empty bash tool calls"),
        description: [
          t(
            "Some models call the bash tool with no command, which makes coding agents fail or loop. This removes those calls from the response.",
          ),
          t("Applies to responses from the Anthropic base URL."),
        ],
        options: [
          {
            value: "true",
            label: t("On"),
            description: t("Empty calls are removed."),
          },
          {
            value: "false",
            label: t("Off"),
            description: t("Responses pass through unchanged. The default."),
          },
        ],
        selected: String(values.sanitizeEmptyTools),
      };
  }
}
