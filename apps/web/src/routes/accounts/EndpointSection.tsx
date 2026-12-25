import { RequiredMark } from "@/components/common/RequiredMark";
import { Input } from "@/components/ui/input";
import { t } from "@/i18n";
import { FORMAT_MODES, THINKING_MODES } from "./accountModel";
import { CheckboxField, Field, type SectionProps, SelectField } from "./fields";

const FORMAT_MODE_LABELS: Record<(typeof FORMAT_MODES)[number], string> = {
  both: t("Both (follow the client's format)"),
  anthropic: t("Anthropic only (translate OpenAI clients)"),
  openai: t("OpenAI only (translate Anthropic clients)"),
};

const THINKING_MODE_LABELS: Record<(typeof THINKING_MODES)[number], string> = {
  split_only: t("Split only (keep reasoning for the client)"),
  strip_all: t("Strip all thinking"),
};

export function EndpointSection({
  values,
  kind,
  errors,
  onChange,
  needsBaseUrl,
}: SectionProps & {
  /** The kind has no default URL, so one of the two must be entered. */
  needsBaseUrl: boolean;
}) {
  return (
    <fieldset className="grid gap-3">
      <legend className="mb-1 font-medium">{t("Endpoints")}</legend>
      {needsBaseUrl && (
        <p className="text-muted-foreground text-xs">
          {t("Enter at least one of the two base URLs.")} <RequiredMark />
        </p>
      )}
      <Field label={t("Anthropic base URL")} help="anthropicBaseUrl">
        {(id) => (
          <Input
            id={id}
            value={values.anthropicBaseUrl}
            placeholder={kind.default_anthropic_base_url ?? t("Not used")}
            onChange={(e) => onChange({ anthropicBaseUrl: e.target.value })}
          />
        )}
      </Field>
      <Field
        label={t("OpenAI base URL")}
        help="openaiBaseUrl"
        error={errors.openaiBaseUrl}
      >
        {(id, describedBy) => (
          <Input
            id={id}
            aria-describedby={describedBy}
            aria-invalid={errors.openaiBaseUrl ? true : undefined}
            value={values.openaiBaseUrl}
            placeholder={kind.default_openai_base_url ?? t("Not used")}
            onChange={(e) => onChange({ openaiBaseUrl: e.target.value })}
          />
        )}
      </Field>
      {kind.supports_format_mode && (
        <SelectField
          label={t("Format mode")}
          help="formatMode"
          value={values.formatMode}
          options={FORMAT_MODES.map((m) => ({
            value: m,
            label: FORMAT_MODE_LABELS[m],
          }))}
          onChange={(formatMode) => onChange({ formatMode })}
        />
      )}
      {kind.supports_thinking_mode && (
        <SelectField
          label={t("Thinking mode")}
          help="thinkingMode"
          value={values.thinkingMode}
          options={THINKING_MODES.map((m) => ({
            value: m,
            label: THINKING_MODE_LABELS[m],
          }))}
          onChange={(thinkingMode) => onChange({ thinkingMode })}
        />
      )}
      {kind.supports_sanitize_empty_tools && (
        <CheckboxField
          label={t("Drop empty bash tool calls")}
          help="sanitizeEmptyTools"
          checked={values.sanitizeEmptyTools}
          onChange={(sanitizeEmptyTools) => onChange({ sanitizeEmptyTools })}
        />
      )}
    </fieldset>
  );
}
