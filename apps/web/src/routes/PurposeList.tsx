import { MODEL_PURPOSES } from "./modelPurposes";
import type { ModelEntry } from "./modelsModel";

/** The reasons to add a model, as buttons that start the form. */
export function PurposeList({
  credentials,
  onPick,
}: {
  credentials: readonly string[];
  onPick: (model: ModelEntry) => void;
}) {
  return (
    <ul className="grid auto-rows-fr gap-3 text-left sm:grid-cols-2">
      {MODEL_PURPOSES.map((purpose) => (
        <li key={purpose.title}>
          <button
            type="button"
            className="flex size-full flex-col gap-1 rounded-lg border bg-background p-3 text-left outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
            onClick={() => onPick(purpose.start(credentials))}
          >
            <span className="font-medium text-sm">{purpose.title}</span>
            <span className="text-muted-foreground text-xs">
              {purpose.description}
            </span>
            <span className="mt-auto pt-1 font-mono text-xs">
              {purpose.example}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}
