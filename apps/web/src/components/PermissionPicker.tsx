import { useId, useState } from "react";
import { HelpIconButton } from "@/components/common/HelpPanel";
import {
  PermissionHelp,
  type PermissionHelpTopic,
} from "@/components/PermissionHelp";
import { RemovableBadge } from "@/components/RemovableBadge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { t } from "@/i18n";
import { INVOKE_PREFIX } from "@/lib/permissions";
import { cn } from "@/lib/utils";

const toggle = (list: string[], item: string, on: boolean) =>
  on ? [...list, item] : list.filter((x) => x !== item);

/** A labelled set of checkboxes over `options`; `value` holds the checked ones. */
export function CheckList({
  legend,
  options,
  value,
  onChange,
  empty = t("None available"),
  describe,
  onHelp,
}: {
  legend: string;
  options: readonly string[];
  value: string[];
  onChange: (next: string[]) => void;
  empty?: string;
  /** Explains an option; with it the options are listed one per line. */
  describe?: (option: string) => string | undefined;
  /** Shows a "?" after the legend. */
  onHelp?: () => void;
}) {
  const id = useId();
  return (
    <fieldset className="space-y-2" aria-label={legend}>
      <legend className="mb-2 flex items-center gap-1 font-medium text-sm">
        {legend}
        {onHelp && <HelpIconButton label={legend} onClick={onHelp} />}
      </legend>
      {options.length === 0 && (
        <p className="text-muted-foreground text-sm">{empty}</p>
      )}
      <div className={cn("grid", describe ? "gap-3" : "gap-2 sm:grid-cols-2")}>
        {options.map((option) => (
          <div
            key={option}
            className={cn(
              "flex gap-2",
              describe ? "items-start" : "items-center",
            )}
          >
            <Checkbox
              id={`${id}-${option}`}
              checked={value.includes(option)}
              onCheckedChange={(on) =>
                onChange(toggle(value, option, on === true))
              }
              aria-describedby={describe && `${id}-${option}-about`}
            />
            <div className="space-y-1">
              <Label htmlFor={`${id}-${option}`} className="font-mono text-xs">
                {option}
              </Label>
              {describe && (
                <p
                  id={`${id}-${option}-about`}
                  className="text-muted-foreground text-sm"
                >
                  {describe(option)}
                </p>
              )}
            </div>
          </div>
        ))}
      </div>
    </fieldset>
  );
}

/**
 * Permission checkboxes over `options`, plus free-text model globs that are
 * added as `llm.invoke:<glob>`.
 */
export function PermissionPicker({
  options,
  value,
  onChange,
  describe,
}: {
  options: readonly string[];
  value: string[];
  onChange: (next: string[]) => void;
  describe?: (option: string) => string | undefined;
}) {
  const inputId = useId();
  const [glob, setGlob] = useState("");
  const [help, setHelp] = useState<PermissionHelpTopic | null>(null);
  const everyModel = value.includes(`${INVOKE_PREFIX}*`);
  const extra = value.filter((p) => !options.includes(p));

  const addGlob = () => {
    const trimmed = glob.trim();
    if (!trimmed) return;
    const permission = `${INVOKE_PREFIX}${trimmed}`;
    if (!value.includes(permission)) onChange([...value, permission]);
    setGlob("");
  };

  return (
    <div className="space-y-3">
      <CheckList
        legend={t("Permissions")}
        options={options}
        value={value}
        onChange={onChange}
        describe={describe}
        onHelp={() => setHelp("permissions")}
      />
      {!everyModel && (
        <div className="space-y-2">
          <div className="flex items-center gap-1">
            <Label htmlFor={inputId}>{t("Allow only some models")}</Label>
            <HelpIconButton
              label={t("Allow only some models")}
              onClick={() => setHelp("models")}
            />
          </div>
          <div className="flex gap-2">
            <Input
              id={inputId}
              aria-describedby={`${inputId}-hint`}
              placeholder={t("e.g. glm-*")}
              className="font-mono"
              value={glob}
              onChange={(e) => setGlob(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  addGlob();
                }
              }}
            />
            <Button
              type="button"
              variant="outline"
              onClick={addGlob}
              disabled={!glob.trim()}
            >
              {t("Add model")}
            </Button>
          </div>
          <p id={`${inputId}-hint`} className="text-muted-foreground text-xs">
            {t("Enter a model name; * matches many models, e.g. glm-*.")}
          </p>
        </div>
      )}
      {extra.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {extra.map((p) => (
            <RemovableBadge
              key={p}
              label={p}
              removeLabel={t("Remove {p}", { p })}
              onRemove={() => onChange(value.filter((x) => x !== p))}
            />
          ))}
        </div>
      )}
      <PermissionHelp
        topic={help}
        options={options}
        onClose={() => setHelp(null)}
      />
    </div>
  );
}
