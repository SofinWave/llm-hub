import { t } from "@/i18n";
import type { FieldHelp } from "./accounts/fieldHelp";
import { FORMATS } from "./modelsModel";

export const QUOTA_HELP = {
  credential: {
    title: t("Credential"),
    description: [
      t(
        "The rule counts everything sent through this credential, whichever model or key asked for it.",
      ),
      t(
        "A credential can have several rules, such as one for 5 hours and one for 7 days. All of them apply.",
      ),
    ],
  },
  windowKind: {
    title: t("Window type"),
    description: [t("The period over which usage is added up.")],
    options: [
      {
        value: "rolling",
        label: t("Rolling"),
        description: t(
          "Looks back from now. With 5 hours, usage from 5 hours ago drops out minute by minute.",
        ),
      },
      {
        value: "calendar",
        label: t("Calendar"),
        description: t(
          "Starts again from zero at each new minute, hour or day. Days change at 00:00 UTC, which is 07:00 in Vietnam.",
        ),
      },
    ],
  },
  length: {
    title: t("Length"),
    description: [
      t("How far a rolling window looks back, at most 366 days."),
      t(
        "Example: many subscriptions limit usage per 5 hours, so 5 hours here follows theirs.",
      ),
    ],
  },
  calendar: {
    title: t("Starts again every"),
    description: [
      t(
        "When the count goes back to zero. Days change at 00:00 UTC, which is 07:00 in Vietnam.",
      ),
    ],
  },
  maxRequests: {
    title: t("Max requests"),
    description: [
      t("How many requests may finish in the window. Empty means no limit."),
      t(
        "Once reached, models with another target move on to it; otherwise the client gets a 429 error with the time to wait.",
      ),
    ],
  },
  maxInputTokens: {
    title: t("Max input tokens"),
    description: [
      t(
        "Tokens sent to the model: prompts, files and history. Tokens read from the provider's cache are not counted. Empty means no limit.",
      ),
      t(
        "Usage is known only when a request ends, so the last ones can go a little over the limit.",
      ),
    ],
  },
  maxOutputTokens: {
    title: t("Max output tokens"),
    description: [
      t("Tokens the model writes back. Empty means no limit."),
      t(
        "Usage is known only when a request ends, so the last ones can go a little over the limit.",
      ),
    ],
  },
  warnPct: {
    title: t("Warn at (%)"),
    description: [
      t(
        "From this share of a limit on, the rule shows a warning here and the hub writes one to its log. Nothing is blocked, and no message is sent.",
      ),
      t("Example: 80 warns at 80 of 100 requests. Empty means 80."),
    ],
  },
} satisfies Record<string, FieldHelp>;

const FORMAT_TEXT: Record<string, string> = {
  "": t("The credential's own settings decide. Right in most cases."),
  anthropic: t("Always send as Anthropic Messages (/v1/messages)."),
  openai: t("Always send as OpenAI chat (/v1/chat/completions)."),
  responses: t("Always send as OpenAI Responses (/v1/responses)."),
};

export const MODEL_HELP = {
  name: {
    title: t("Model name"),
    description: [
      t("The name clients ask for. It does not have to exist at a provider."),
      t(
        "Exact names are checked first. Wildcards follow in list order, and the first match wins.",
      ),
    ],
    options: [
      {
        value: "exact",
        label: "smart",
        description: t("Only requests for exactly this name."),
      },
      {
        value: "glob",
        label: "minimax-*",
        description: t("Every name that starts with minimax-."),
      },
      {
        value: "all",
        label: "*",
        description: t("Everything no other model matches. Add it last."),
      },
    ],
  },
  strategy: {
    title: t("With several targets"),
    description: [t("How a request picks one of the targets.")],
    options: [
      {
        value: "failover",
        label: t("Failover"),
        description: t(
          "Always starts with the first target. Goes to the next when one is unreachable, answers “too many requests” (429) or with a server error (5xx), or is over its limit on the Quota screen.",
        ),
      },
      {
        value: "round_robin",
        label: t("Round robin"),
        description: t(
          "Requests take turns. A target that fails or answers “too many requests” (429) rests for a while, and the next one takes over. With sticky sessions on, a conversation keeps its target.",
        ),
      },
    ],
  },
  credential: {
    title: t("Credential"),
    description: [
      t("The account that serves the request. Disabled ones are not offered."),
    ],
  },
  model: {
    title: t("Model at the provider"),
    description: [
      t("The name the provider knows the model by, such as glm-5."),
      t(
        "Enter * to pass on the name the client asked for. Use it with wildcards.",
      ),
    ],
  },
  thinkingLevel: {
    title: t("Thinking level"),
    description: [
      t(
        "How long the model may reason before it answers. Higher is slower and costs more output tokens. The list depends on the credential's kind.",
      ),
      t("Unset leaves the request as the client sent it."),
    ],
  },
  thinkingForce: {
    title: t("Override the client's setting"),
    description: [
      t("Off: the level is used only when the client sent none."),
      t("On: the level replaces whatever the client sent."),
    ],
  },
  format: {
    title: t("Format"),
    description: [
      t(
        "The API format used towards the provider. The hub translates when the client uses another one.",
      ),
    ],
    options: FORMATS.map((f) => ({
      ...f,
      description: FORMAT_TEXT[f.value],
    })),
  },
} satisfies Record<string, FieldHelp>;

export const PROXY_HELP = {
  port: {
    title: t("Port"),
    description: [
      t(
        "The port the hub listens on. A change needs a restart, and every client must then use the new address.",
      ),
      t("In Docker the port is fixed by the setup and cannot be changed here."),
    ],
  },
  sticky: {
    title: t("Sticky sessions"),
    description: [
      t(
        "Keeps one conversation on one credential when a round robin model has several. Providers cache a conversation per account, so this makes it faster and cheaper.",
      ),
      t("If that credential fails, the conversation moves to another one."),
    ],
  },
  headers: {
    title: t("Affinity headers"),
    description: [
      t(
        "Request headers that identify a conversation, one per line, such as x-session-id. The first one a request carries is used.",
      ),
      t(
        "Without any of them, the hub goes by the system prompt and the first two messages, which works for most clients.",
      ),
    ],
  },
  retries: {
    title: t("Retries"),
    description: [
      t(
        "How often the hub tries again, from 0 to 5, after a network error, a timeout or an overloaded provider (429, 5xx).",
      ),
      t(
        "It waits half a second, then longer each time. An answer that has already started is never retried.",
      ),
    ],
  },
  timeout: {
    title: t("Request timeout (seconds)"),
    description: [
      t(
        "How long to wait for a provider to start answering, for each try. After that the hub goes to the next target or returns a 504 error.",
      ),
      t(
        "Models that think for long can take minutes: do not set it too low. Empty means no limit.",
      ),
    ],
  },
} satisfies Record<string, FieldHelp>;

export const ROLES_HELP: FieldHelp = {
  title: t("Roles"),
  description: [
    t("A role is a named set of permissions, managed under Roles."),
    t("Roles and direct permissions add up; none takes anything away."),
  ],
};

export const KEY_HELP = {
  name: {
    title: t("Name"),
    description: [
      t(
        "Helps you tell keys apart, for example by app or machine. It is shown in requests and usage.",
      ),
    ],
  },
  expires: {
    title: t("Expires (optional)"),
    description: [
      t(
        "The key works until the end of this day in your time zone, then gets a 401 error. Empty means it never expires. You can revoke a key at any time.",
      ),
    ],
  },
} satisfies Record<string, FieldHelp>;

export const USER_HELP = {
  username: {
    title: t("Username"),
    description: [t("What the person signs in with. It must be unique.")],
  },
  password: {
    title: t("Password"),
    description: [
      t(
        "At least 8 characters. Pass it on safely: the hub cannot show it again. The person can change it under My account.",
      ),
    ],
  },
} satisfies Record<string, FieldHelp>;

export const ROLE_HELP = {
  name: {
    title: t("Name"),
    description: [t("Say what the role is for, such as developer or billing.")],
  },
} satisfies Record<string, FieldHelp>;

export const EXTENSION_HELP = {
  timeout: {
    title: t("Timeout (seconds)"),
    description: [
      t(
        "How long one video may render before it is cancelled. While muse.ai still shows it working, it gets half as long again once.",
      ),
    ],
  },
} satisfies Record<string, FieldHelp>;

export const CONNECT_HELP = {
  tool: {
    title: t("Tool"),
    description: [
      t(
        "The coding tool you want to use with the hub. Step 3 changes to match it.",
      ),
      t(
        "For one that is not listed, choose “Another tool” to get the addresses to enter.",
      ),
    ],
  },
  model: {
    title: t("Model"),
    description: [
      t(
        "The models you may use, as named in the hub. The hub decides which account and real model answer.",
      ),
      t("Choose “Another name…” to type one that is not in the list."),
    ],
  },
  modelName: {
    title: t("Model name"),
    description: [
      t(
        "A name from the Models screen, or credential/model to use one account directly.",
      ),
    ],
  },
  key: {
    title: "LLM_HUB_API_KEY",
    description: [
      t(
        "The variable that holds your hub key. Replace sk-hub-YOUR-KEY with the key you created.",
      ),
      t(
        "The setups in step 3 read the key from it, so you write the key in one place only.",
      ),
      t("This page does not read anything from your machine."),
    ],
  },
  setup: {
    title: t("How to set it up"),
    description: [t("Both lead to the same result.")],
    options: [
      {
        value: "terminal",
        label: t("Run now in a terminal"),
        description: t("Quickest to try. The tool must be installed already."),
      },
      {
        value: "mise",
        label: t("Set up with mise.dev"),
        description: t(
          "Installs the tool too, and keeps the setup in one project folder.",
        ),
      },
    ],
  },
  addresses: {
    title: t("Addresses"),
    description: [
      t(
        "Enter one of them where the tool asks for a base URL or API address, with your hub key as the API key.",
      ),
    ],
  },
} satisfies Record<string, FieldHelp>;
