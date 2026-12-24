import { t } from "@/i18n";
import {
  type ModelEntry,
  newModel,
  newTarget,
  toModelEntry,
} from "./modelsModel";

export type ModelPurpose = {
  title: string;
  description: string;
  /** e.g. "smart → claude-main" */
  example: string;
  start: (credentials: readonly string[]) => ModelEntry;
};

/** Why someone adds a model; each one starts the form with the fields it needs. */
export const MODEL_PURPOSES: readonly ModelPurpose[] = [
  {
    title: t("Give a model your own name"),
    description: t(
      "Apps keep asking for one name. To change the model behind it, edit it here and leave the apps alone.",
    ),
    example: "smart → claude-opus-5-6",
    start: ([first]) => toModelEntry(newModel(first)),
  },
  {
    title: t("Have a backup"),
    description: t(
      "When the first account is down or over its quota, the request goes to the next one.",
    ),
    example: "smart → Claude, GLM",
    start: ([first, second]) =>
      toModelEntry({
        ...newModel(first),
        targets: [newTarget(first), newTarget(second)],
      }),
  },
  {
    title: t("Share the load between accounts"),
    description: t(
      "Requests take turns, and an account that hits its rate limit rests for a while.",
    ),
    example: "fast → A, B, A, B…",
    start: ([first, second]) =>
      toModelEntry({
        ...newModel(first),
        strategy: "round_robin",
        targets: [newTarget(first), newTarget(second)],
      }),
  },
  {
    title: t("Open a whole family of models"),
    description: t(
      "One entry with a * serves every matching name, so you need not add each model.",
    ),
    example: "minimax-* → MiniMax",
    start: ([first]) =>
      toModelEntry({
        ...newModel(first),
        targets: [{ ...newTarget(first), model: "*" }],
      }),
  },
];
