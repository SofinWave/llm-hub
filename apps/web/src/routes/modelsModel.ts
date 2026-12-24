import type { components } from "@/api/schema";
import { t } from "@/i18n";
import { type CredentialMode, credentialMode } from "./accounts/accountModel";

type Schemas = components["schemas"];
export type ModelsSection = Schemas["ModelsSectionPayload"];
export type Strategy = Schemas["RoutingStrategyPayload"];
type CredentialPayload = Schemas["CredentialPayload"];
export type ModelEntry = ModelsSection["models"][number];
type CredentialKindInfo = Schemas["CredentialKindInfo"];

export const STRATEGIES: readonly { value: Strategy; label: string }[] = [
  { value: "failover", label: t("Failover") },
  { value: "round_robin", label: t("Round robin") },
];

/** `""` lets the credential's URLs and format mode decide. */
export const FORMATS: readonly { value: string; label: string }[] = [
  { value: "", label: t("Default") },
  { value: "anthropic", label: t("Anthropic") },
  { value: "openai", label: t("OpenAI chat") },
  { value: "responses", label: t("OpenAI Responses") },
];

export const UNSET_LEVEL = "unset";

export type TargetDraft = {
  key: number;
  credential: string;
  /** Upstream model; `*` passes the client's requested name through. */
  model: string;
  thinkingLevel: string;
  thinkingForce: boolean;
  format: string;
};

export type ModelDraft = {
  /** Exact name or a glob such as `minimax-*`. */
  name: string;
  strategy: Strategy;
  targets: TargetDraft[];
};

let nextKey = 1;

export function newTarget(credential = ""): TargetDraft {
  return {
    key: nextKey++,
    credential,
    model: "",
    thinkingLevel: UNSET_LEVEL,
    thinkingForce: false,
    format: "",
  };
}

export function newModel(credential = ""): ModelDraft {
  return {
    name: "",
    strategy: "failover",
    targets: [newTarget(credential)],
  };
}

/** A model entry from one of the kind's `suggested_models`, pass-through to `credential`. */
export const modelFromSuggestion = (
  suggestion: Schemas["SuggestedModel"],
  credential: string,
): ModelEntry =>
  toModelEntry({
    name: suggestion.name,
    strategy: "failover",
    targets: [
      { ...newTarget(credential), model: "*", format: suggestion.format },
    ],
  });

export const toModelDraft = (m: ModelEntry): ModelDraft => ({
  name: m.name,
  strategy: m.strategy ?? "failover",
  targets: m.targets.map((t) => ({
    key: nextKey++,
    credential: t.credential,
    model: t.model,
    thinkingLevel: t.thinking_level || UNSET_LEVEL,
    thinkingForce: t.thinking_force ?? false,
    format: t.format ?? "",
  })),
});

export const toModelEntry = (m: ModelDraft): ModelEntry => ({
  name: m.name.trim(),
  strategy: m.strategy,
  targets: m.targets.map((t) => ({
    credential: t.credential,
    model: t.model.trim(),
    thinking_level: t.thinkingLevel === UNSET_LEVEL ? null : t.thinkingLevel,
    thinking_force: t.thinkingLevel === UNSET_LEVEL ? false : t.thinkingForce,
    format: t.format === "" ? null : t.format,
  })),
});

export function moveItem<T>(items: T[], index: number, delta: -1 | 1): T[] {
  const target = index + delta;
  if (target < 0 || target >= items.length) return items;
  const copy = [...items];
  [copy[index], copy[target]] = [copy[target], copy[index]];
  return copy;
}

/** Levels a target on `kind` may pick, besides `unset`. */
export function levelsFor(kind: CredentialKindInfo | undefined): string[] {
  return kind?.thinking_levels ?? [];
}

export type ModelContext = {
  credentials: readonly CredentialPayload[];
  kinds: readonly CredentialKindInfo[];
};

const kindOf = (
  { credentials, kinds }: ModelContext,
  credential: string,
): CredentialKindInfo | undefined => {
  const kind = credentials.find((c) => c.name === credential)?.kind;
  return kinds.find((k) => k.kind === kind);
};

/** Credentials a target may name: every one that is not disabled. */
export function selectableCredentials(
  credentials: readonly CredentialPayload[],
): string[] {
  const disabled: CredentialMode = "disabled";
  return credentials
    .filter((c) => credentialMode(c) !== disabled)
    .map((c) => c.name);
}

/** Target after switching credential: a thinking level the new kind lacks resets. */
export function withCredential(
  target: TargetDraft,
  credential: string,
  context: ModelContext,
): TargetDraft {
  const levels = levelsFor(kindOf(context, credential));
  const keepsLevel =
    target.thinkingLevel === UNSET_LEVEL ||
    levels.includes(target.thinkingLevel);
  return {
    ...target,
    credential,
    ...(keepsLevel ? {} : { thinkingLevel: UNSET_LEVEL, thinkingForce: false }),
  };
}

export type TargetErrors = Partial<
  Record<"credential" | "model" | "thinkingLevel", string>
>;
export type ModelErrors = {
  name?: string;
  /** About the list of targets as a whole. */
  targets?: string;
  /** Index-aligned with the draft's targets. */
  byTarget: TargetErrors[];
};

export const hasErrors = (e: ModelErrors) =>
  e.name !== undefined ||
  e.targets !== undefined ||
  e.byTarget.some((target) => Object.keys(target).length > 0);

function nameError(name: string, taken: readonly string[]) {
  if (name === "") return t("Name is required");
  if (/\s/.test(name)) return t("Name must not contain spaces");
  if (taken.includes(name)) return t("Name is already used");
  return undefined;
}

function targetErrors(target: TargetDraft, context: ModelContext) {
  const errors: TargetErrors = {};
  const credential = context.credentials.find(
    (c) => c.name === target.credential,
  );
  if (target.credential === "") errors.credential = t("Choose a credential");
  else if (!credential) errors.credential = t("This credential does not exist");
  else if (credentialMode(credential) === "disabled")
    errors.credential = t("This credential is disabled");
  if (target.model.trim() === "")
    errors.model = t("Enter the provider's model, or *");
  if (
    credential &&
    target.thinkingLevel !== UNSET_LEVEL &&
    !levelsFor(kindOf(context, target.credential)).includes(
      target.thinkingLevel,
    )
  )
    errors.thinkingLevel = t("This credential does not offer this level");
  return errors;
}

/**
 * Convenience checks mirroring the daemon's `validate_model_list`; the daemon
 * stays the authority. `taken` holds the names of the other models.
 */
export function validateModel(
  draft: ModelDraft,
  taken: readonly string[],
  context: ModelContext,
): ModelErrors {
  return {
    name: nameError(draft.name.trim(), taken),
    targets:
      draft.targets.length === 0 ? t("Add at least one target") : undefined,
    byTarget: draft.targets.map((target) => targetErrors(target, context)),
  };
}

/** Mirrors the hub's `is_wildcard_model_name`. */
export const isWildcard = (name: string) => /[*?[{]/.test(name);

type Destination = { credential: string; model: string };

/** `claude-main (glm-5)` */
export const targetLabel = ({ credential, model }: Destination) =>
  `${credential} (${model === "*" ? t("same name") : model})`;

/** What the hub does with a request, in words. */
export function describeTargets(
  strategy: Strategy,
  targets: readonly Destination[],
): string {
  const [first, ...others] = targets.map(targetLabel);
  if (others.length === 0)
    return t("The hub sends it to {target}.", { target: first });
  if (strategy === "round_robin")
    return t(
      "The hub takes turns between {targets}. One that fails or hits its rate limit rests for a while.",
      { targets: [first, ...others].join(", ") },
    );
  return t(
    "The hub sends it to {target}. If that is down or over its quota, it tries {others}.",
    { target: first, others: others.join(", ") },
  );
}

/** The draft in words, or null while it lacks a name or a target. */
export function describeModel(draft: ModelDraft): string | null {
  const name = draft.name.trim();
  const targets = draft.targets
    .map((t) => ({ credential: t.credential, model: t.model.trim() }))
    .filter((t) => t.credential !== "" && t.model !== "");
  if (name === "" || targets.length === 0) return null;
  const asked = isWildcard(name)
    ? t("An app asks for any name matching {name}.", { name })
    : t("An app asks for {name}.", { name });
  return `${asked} ${describeTargets(draft.strategy, targets)}`;
}

/** A request an app could send for the model, to paste into a terminal. */
export function exampleRequest(
  origin: string,
  name: string,
  key = "YOUR_KEY",
): string {
  const body = JSON.stringify({
    model: isWildcard(name) ? "MODEL_NAME" : name,
    max_tokens: 100,
    messages: [{ role: "user", content: "Hi" }],
  }).replaceAll("'", "'\\''");
  return `curl ${origin}/v1/messages \\
  -H "x-api-key: ${key}" \\
  -H "content-type: application/json" \\
  -d '${body}'`;
}
