import { Gauge, Plus } from "lucide-react";
import { useMemo, useState } from "react";
import { useConfig, useQuotaStatus, useUpdateQuota } from "@/api/queries";
import { useCan } from "@/auth/session";
import { CredentialPicker } from "@/components/CredentialPicker";
import { EntryCard, EntryGrid } from "@/components/common/EntryCard";
import { ProgressBar } from "@/components/common/ProgressBar";
import { RequiredMark } from "@/components/common/RequiredMark";
import { ErrorBanner } from "@/components/ErrorBanner";
import { ListEmpty } from "@/components/ListEmpty";
import { PageHeader } from "@/components/PageHeader";
import { PageSkeleton } from "@/components/PageSkeleton";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useCredentialLabel } from "@/components/useCredentialLabel";
import { useEntryEditor } from "@/components/useEntryEditor";
import { t } from "@/i18n";
import { formatCompact, formatDuration } from "@/lib/format";
import type { FieldHelp } from "./accounts/fieldHelp";
import { Field, SelectField } from "./accounts/fields";
import { EntryDialog } from "./EntryDialog";
import { QUOTA_HELP } from "./formHelp";
import {
  CALENDAR_UNITS,
  type CalendarUnit,
  describeWindow,
  newQuota,
  type QuotaDraft,
  type QuotaErrors,
  type QuotaPayload,
  type QuotaStatus,
  ROLLING_UNITS,
  type RollingUnit,
  toQuotaDraft,
  toQuotaPayload,
  usageOf,
  validateQuota,
} from "./quotaModel";

export function QuotaScreen() {
  const config = useConfig();
  const status = useQuotaStatus(useCan("usage.read_all"));
  const rules = useMemo(
    () =>
      (config.data?.quota ?? []).map((q) => toQuotaPayload(toQuotaDraft(q))),
    [config.data],
  );
  const editor = useEntryEditor({
    entries: rules,
    update: useUpdateQuota(),
    toSection: (quota: QuotaPayload[]) => ({ quota }),
    savedLabel: t("Quota"),
  });
  const credentials = (config.data?.credentials ?? []).map((p) => p.name);

  return (
    <>
      <PageHeader
        title={t("Quota")}
        description={t(
          "Cap how much each credential is used per time window. Changes apply on save.",
        )}
        actions={
          config.data && (
            <Button onClick={() => editor.add()}>
              <Plus aria-hidden />
              {t("Add quota")}
            </Button>
          )
        }
      />

      {config.error && (
        <ErrorBanner error={config.error} onRetry={() => config.refetch()} />
      )}
      {config.isPending && !config.error && <PageSkeleton />}
      {status.error && (
        <ErrorBanner
          error={status.error}
          title={t("Usage not loaded")}
          onRetry={() => void status.refetch()}
        />
      )}

      {config.data && rules.length === 0 && (
        <ListEmpty
          icon={Gauge}
          title={t("No quota rules yet")}
          description={t("Add one to cap a credential's usage.")}
        />
      )}
      {rules.length > 0 && (
        <EntryGrid label={t("Quota")}>
          {rules.map((rule, i) => (
            <QuotaCard
              // biome-ignore lint/suspicious/noArrayIndexKey: rules have no id and may repeat.
              key={i}
              rule={rule}
              usage={usageOf(rule, status.data?.quotas ?? [])}
              onOpen={() => editor.open(rule)}
            />
          ))}
        </EntryGrid>
      )}

      {editor.editing && (
        <QuotaDialog
          original={editor.editing.original}
          credentials={credentials}
          pending={editor.pending}
          error={editor.error}
          onClose={editor.close}
          onCommit={editor.commit}
        />
      )}
    </>
  );
}

type Metric = QuotaStatus["requests"];

function MetricRow({
  name,
  max,
  metric,
}: {
  name: string;
  max: number | null | undefined;
  /** Absent while usage is not loaded. */
  metric: Metric | undefined;
}) {
  return (
    <div className="space-y-1">
      <div className="flex justify-between gap-4 text-sm">
        <span>{name}</span>
        <span
          className={max ? "tabular-nums" : "text-muted-foreground"}
          title={max && metric ? `${metric.used} / ${max}` : undefined}
        >
          {max
            ? `${metric ? formatCompact(metric.used) : "-"} / ${formatCompact(max)}`
            : t("No limit")}
        </span>
      </div>
      <ProgressBar
        pct={max && metric ? metric.pct : 0}
        label={t("{name} quota", { name })}
      />
    </div>
  );
}

function StateBadge({ usage }: { usage: QuotaStatus | undefined }) {
  if (!usage) return null;
  const states = [usage.requests, usage.input_tokens, usage.output_tokens].map(
    (m) => m.state,
  );
  if (states.includes("rejecting"))
    return <Badge variant="destructive">{t("Exceeded")}</Badge>;
  if (states.includes("warn"))
    return <Badge variant="outline">{t("Warning")}</Badge>;
  return null;
}

function QuotaCard({
  rule,
  usage,
  onOpen,
}: {
  rule: QuotaPayload;
  usage: QuotaStatus | undefined;
  onOpen: () => void;
}) {
  const window = describeWindow(rule.window);
  const labelOf = useCredentialLabel();
  return (
    <EntryCard
      title={labelOf(rule.provider)}
      openLabel={t("Edit quota of {provider}, {window}", {
        provider: labelOf(rule.provider),
        window,
      })}
      badge={<StateBadge usage={usage} />}
      onOpen={onOpen}
    >
      <p className="text-muted-foreground text-sm">
        {window}
        {usage && usage.window_resets_in_ms > 0 && (
          <>
            {" · "}
            {t("resets in {time}", {
              time: formatDuration(usage.window_resets_in_ms),
            })}
          </>
        )}
      </p>
      <MetricRow
        name={t("Requests")}
        max={rule.max_requests}
        metric={usage?.requests}
      />
      <MetricRow
        name={t("Input tokens")}
        max={rule.max_input_tokens}
        metric={usage?.input_tokens}
      />
      <MetricRow
        name={t("Output tokens")}
        max={rule.max_output_tokens}
        metric={usage?.output_tokens}
      />
    </EntryCard>
  );
}

const UNIT_LABELS: Record<RollingUnit, string> = {
  s: t("seconds"),
  m: t("minutes"),
  h: t("hours"),
  d: t("days"),
};

const CALENDAR_LABELS: Record<CalendarUnit, string> = {
  minute: t("Minute"),
  hour: t("Hour"),
  day: t("Day"),
};

function QuotaDialog({
  original,
  credentials,
  pending,
  error,
  onClose,
  onCommit,
}: {
  original: QuotaPayload | null;
  credentials: readonly string[];
  pending: boolean;
  error: unknown;
  onClose: () => void;
  onCommit: (next: QuotaPayload | null) => void;
}) {
  const [draft, setDraft] = useState(() =>
    original ? toQuotaDraft(original) : newQuota(credentials[0]),
  );
  const [showErrors, setShowErrors] = useState(false);
  const labelOf = useCredentialLabel();
  const errors: QuotaErrors = showErrors ? validateQuota(draft) : {};
  const change = (patch: Partial<QuotaDraft>) =>
    setDraft((d) => ({ ...d, ...patch }));

  const submit = () => {
    setShowErrors(true);
    if (Object.keys(validateQuota(draft)).length === 0)
      onCommit(toQuotaPayload(draft));
  };

  const numberField = (
    label: string,
    field:
      | "maxRequests"
      | "maxInputTokens"
      | "maxOutputTokens"
      | "warnPct"
      | "rollingLength",
    help: FieldHelp,
    placeholder?: string,
  ) => (
    <Field
      label={label}
      help={help}
      required={field === "rollingLength"}
      error={errors[field]}
    >
      {(id, describedBy) => (
        <Input
          id={id}
          inputMode="numeric"
          aria-required={field === "rollingLength"}
          placeholder={placeholder}
          value={draft[field]}
          aria-describedby={describedBy}
          aria-invalid={errors[field] ? true : undefined}
          onChange={(e) => change({ [field]: e.target.value })}
        />
      )}
    </Field>
  );

  return (
    <EntryDialog
      title={original ? t("Edit quota") : t("Add quota")}
      description={t(
        "Requests over a limit are not sent through this credential.",
      )}
      pending={pending}
      error={error}
      onClose={onClose}
      onSubmit={submit}
      remove={
        original
          ? {
              title: t("Delete the quota of {provider}?", {
                provider: labelOf(original.provider),
              }),
              description: t(
                "The credential is no longer capped by this rule.",
              ),
              onConfirm: () => onCommit(null),
            }
          : undefined
      }
    >
      <Field
        label={t("Credential")}
        help={QUOTA_HELP.credential}
        required
        error={errors.provider}
      >
        {(id, describedBy) => (
          <CredentialPicker
            id={id}
            describedBy={describedBy}
            label={t("Credential")}
            value={draft.provider}
            credentials={credentials}
            onChange={(provider) => change({ provider })}
          />
        )}
      </Field>
      <div className="grid items-start gap-3 sm:grid-cols-2">
        <SelectField
          label={t("Window type")}
          help={QUOTA_HELP.windowKind}
          required
          value={draft.windowKind}
          options={[
            { value: "rolling", label: t("Rolling") },
            { value: "calendar", label: t("Calendar") },
          ]}
          onChange={(v) =>
            change({ windowKind: v as QuotaDraft["windowKind"] })
          }
        />
        {draft.windowKind === "calendar" ? (
          <SelectField
            label={t("Starts again every")}
            help={QUOTA_HELP.calendar}
            required
            value={draft.calendar}
            options={CALENDAR_UNITS.map((u) => ({
              value: u,
              label: CALENDAR_LABELS[u],
            }))}
            onChange={(v) => change({ calendar: v as CalendarUnit })}
          />
        ) : (
          <div className="grid grid-cols-2 items-start gap-3">
            {numberField(t("Length"), "rollingLength", QUOTA_HELP.length)}
            <SelectField
              label={t("Unit")}
              help={QUOTA_HELP.length}
              required
              value={draft.rollingUnit}
              options={ROLLING_UNITS.map((u) => ({
                value: u,
                label: UNIT_LABELS[u],
              }))}
              onChange={(v) => change({ rollingUnit: v as RollingUnit })}
            />
          </div>
        )}
      </div>
      <p className="text-muted-foreground text-xs">
        {t("Set at least one of the three limits.")} <RequiredMark />
      </p>
      <div className="grid items-start gap-3 sm:grid-cols-3">
        {numberField(
          t("Max requests"),
          "maxRequests",
          QUOTA_HELP.maxRequests,
          t("No limit"),
        )}
        {numberField(
          t("Max input tokens"),
          "maxInputTokens",
          QUOTA_HELP.maxInputTokens,
          t("No limit"),
        )}
        {numberField(
          t("Max output tokens"),
          "maxOutputTokens",
          QUOTA_HELP.maxOutputTokens,
          t("No limit"),
        )}
      </div>
      {errors.limits && (
        <p role="alert" className="text-destructive text-xs">
          {errors.limits}
        </p>
      )}
      <div className="grid gap-3 sm:grid-cols-3">
        {numberField(t("Warn at (%)"), "warnPct", QUOTA_HELP.warnPct, "80")}
      </div>
    </EntryDialog>
  );
}
