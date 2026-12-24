import { HelpPanel } from "@/components/common/HelpPanel";
import { SheetDescription } from "@/components/ui/sheet";
import { t } from "@/i18n";
import { describePermission } from "@/lib/permissions";

export type PermissionHelpTopic = "permissions" | "models";

const TITLES: Record<PermissionHelpTopic, string> = {
  permissions: t("Permissions"),
  models: t("Allow only some models"),
};

const EXAMPLES = [
  { glob: "smart", text: t("Only the model named smart.") },
  { glob: "glm-*", text: t("Every model whose name starts with glm-.") },
  {
    glob: "zai/*",
    text: t("Every model called through the credential zai, as zai/model."),
  },
  { glob: "*", text: t("Every model, the same as llm.invoke:*.") },
];

/** Explains the parts of `PermissionPicker`. */
export function PermissionHelp({
  topic,
  options,
  onClose,
}: {
  topic: PermissionHelpTopic | null;
  options: readonly string[];
  onClose: () => void;
}) {
  const rows =
    topic === "models"
      ? EXAMPLES
      : options.map((name) => ({ glob: name, text: describePermission(name) }));
  return (
    <HelpPanel
      title={topic ? TITLES[topic] : undefined}
      open={topic !== null}
      onClose={onClose}
    >
      <SheetDescription asChild>
        <div className="grid gap-2">
          {topic === "models" ? (
            <>
              <p>
                {t(
                  "Limits which models can be called through /v1. Without any, and without llm.invoke:*, no model can be called.",
                )}
              </p>
              <p>
                {t(
                  "Enter the name exactly as requests send it; * stands for any text. Add as many as needed: a request passes when one of them matches, and gets a 403 error otherwise.",
                )}
              </p>
              <p>
                {t(
                  "Each becomes a permission such as llm.invoke:glm-*. The field is hidden while llm.invoke:* is on, since that already allows every model.",
                )}
              </p>
            </>
          ) : (
            <p>
              {t(
                "Each permission opens one part of the hub. Permissions from roles and those given directly add up.",
              )}
            </p>
          )}
        </div>
      </SheetDescription>
      <section className="grid gap-2">
        <h3 className="font-medium">
          {topic === "models" ? t("Examples") : t("Options")}
        </h3>
        <ul className="grid gap-2">
          {rows.map((row) => (
            <li key={row.glob} className="grid gap-1 rounded-md border p-3">
              <span className="font-mono text-xs">{row.glob}</span>
              <span className="text-muted-foreground text-xs">{row.text}</span>
            </li>
          ))}
        </ul>
      </section>
    </HelpPanel>
  );
}
