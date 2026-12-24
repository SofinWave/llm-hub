import { Gauge, Plus, Trash2 } from "lucide-react";
import { useMemo, useState } from "react";
import { useConfig, useQuotaStatus, useUpdateQuota } from "@/api/queries";
import { useCan } from "@/auth/session";
import { CredentialPicker } from "@/components/CredentialPicker";
import { ErrorBanner } from "@/components/ErrorBanner";
import { ListEmpty } from "@/components/ListEmpty";
import { notifySaved, notifySaveFailed } from "@/components/notify";
import { OptionSelect } from "@/components/OptionSelect";
import { PageHeader } from "@/components/PageHeader";
import { PageSkeleton } from "@/components/PageSkeleton";
import { SaveBar } from "@/components/SaveBar";
import { SectionCard } from "@/components/SectionCard";
import { UnsavedGuard } from "@/components/UnsavedGuard";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useSectionDraft } from "@/components/useSectionDraft";
import { t } from "@/i18n";
import {
  CALENDAR_UNITS,
  type CalendarUnit,
  matchUsage,
  newQuota,
  type QuotaDraft,
  toQuotaDraft,
  toQuotaPayload,
  validateQuota,
} from "./quotaModel";
import { type QuotaStatus, QuotaUsage } from "./quotaUsage";

export function QuotaScreen() {
  const config = useConfig();
  const update = useUpdateQuota();
  const [restartNeeded, setRestartNeeded] = useState(false);
  const server = useMemo(
    () => (config.data ? (config.data.quota ?? []).map(toQuotaDraft) : null),
    [config.data],
  );
  const section = (list: QuotaDraft[]) => list.map(toQuotaPayload);
  const {
    draft: rules,
    dirty,
    showErrors,
    edit,
    discard,
    revealErrors,
    saved,
  } = useSectionDraft(server, (d) => JSON.stringify(section(d)), update);
  const credentials = (config.data?.credentials ?? []).map((p) => p.name);
  const errors = rules?.map(validateQuota) ?? [];

  const status = useQuotaStatus(useCan("usage.read_all"));
  const running = status.data?.quotas ?? [];
  const usage = matchUsage(rules ? section(rules) : [], running).byRule;
  const replaced = matchUsage(server ? section(server) : [], running).others;

  const editRule = (index: number, patch: Partial<QuotaDraft>) =>
    rules && edit(rules.map((r, i) => (i === index ? { ...r, ...patch } : r)));

  const save = () => {
    if (!rules) return;
    revealErrors();
    if (errors.some(Boolean)) return;
    update.mutate(
      { quota: section(rules) },
      {
        onSuccess: () => {
          saved(rules);
          setRestartNeeded(true);
          notifySaved(t("Quota"));
        },
        onError: (e) => notifySaveFailed(t("Quota"), e),
      },
    );
  };

  return (
    <>
      <UnsavedGuard dirty={dirty} />
      <PageHeader
        title={t("Quota")}
        description={t(
          "Cap how much each credential is used per time window. Leave a limit empty for unlimited.",
        )}
        actions={
          rules && (
            <Button
              onClick={() => edit([...rules, newQuota(credentials[0] ?? "")])}
            >
              <Plus aria-hidden />
              {t("Add quota rule")}
            </Button>
          )
        }
      />

      {config.error && (
        <ErrorBanner error={config.error} onRetry={() => config.refetch()} />
      )}
      {update.isError && (
        <ErrorBanner error={update.error} title={t("Not saved")} />
      )}
      {restartNeeded && (
        <Alert>
          <AlertTitle>{t("Restart required")}</AlertTitle>
          <AlertDescription>
            {t(
              "The saved quota rules take effect after the proxy is restarted. Until then the proxy keeps enforcing its current rules, and this page keeps showing their usage.",
            )}
          </AlertDescription>
        </Alert>
      )}
      {config.isPending && !config.error && <PageSkeleton />}

      {status.error && (
        <ErrorBanner
          error={status.error}
          title={t("Usage not loaded")}
          onRetry={() => void status.refetch()}
        />
      )}

      {rules && rules.length === 0 && (
        <ListEmpty
          icon={Gauge}
          title={t("No quota rules yet")}
          description={t("Add one to cap a credential's usage.")}
        />
      )}
      {rules && rules.length > 0 && (
        <ol className="space-y-4">
          {rules.map((rule, i) => (
            <QuotaRow
              key={rule.key}
              rule={rule}
              index={i}
              usage={usage[i]}
              credentials={credentials}
              error={showErrors ? errors[i] : undefined}
              onChange={(patch) => editRule(i, patch)}
              onDelete={() => edit(rules.filter((_, j) => j !== i))}
            />
          ))}
        </ol>
      )}

      {server && replaced.length > 0 && (
        <SectionCard
          title={t("Enforced until the next restart")}
          description={t(
            "Rules since changed or deleted that the running proxy still applies.",
          )}
        >
          {replaced.map((s) => (
            <div key={`${s.provider} ${s.window}`} className="space-y-2">
              <h3 className="font-medium text-sm">
                {s.provider} · {s.window}
              </h3>
              <QuotaUsage status={s} />
            </div>
          ))}
        </SectionCard>
      )}

      <SaveBar
        dirty={dirty}
        pending={update.isPending}
        onSave={save}
        onDiscard={discard}
      />
    </>
  );
}

type QuotaRowProps = {
  rule: QuotaDraft;
  index: number;
  /** Absent for a rule the running proxy does not have yet. */
  usage: QuotaStatus | undefined;
  credentials: readonly string[];
  error: string | undefined;
  onChange: (patch: Partial<QuotaDraft>) => void;
  onDelete: () => void;
};

function QuotaRow({
  rule,
  index,
  usage,
  credentials,
  error,
  onChange,
  onDelete,
}: QuotaRowProps) {
  const n = index + 1;
  const limitInput = (
    label: string,
    field: "maxRequests" | "maxInputTokens" | "maxOutputTokens",
  ) => (
    <Input
      aria-label={t("{label}, rule {n}", { label, n })}
      placeholder={label}
      inputMode="numeric"
      value={rule[field]}
      onChange={(e) => onChange({ [field]: e.target.value })}
    />
  );
  return (
    <li className="space-y-3 rounded-xl border bg-card p-4 text-card-foreground">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_auto_auto_auto]">
        <CredentialPicker
          label={t("Credential, rule {n}", { n })}
          value={rule.provider}
          credentials={credentials}
          onChange={(provider) => onChange({ provider })}
        />
        <OptionSelect
          label={t("Window, rule {n}", { n })}
          className="w-36"
          value={rule.windowKind}
          options={[
            ...(rule.windowKind === "custom"
              ? [
                  {
                    value: "custom",
                    label: t("custom: {rawWindow}", {
                      rawWindow: rule.rawWindow,
                    }),
                  },
                ]
              : []),
            { value: "rolling", label: t("Rolling") },
            { value: "calendar", label: t("Calendar") },
          ]}
          onChange={(v) =>
            onChange({ windowKind: v as QuotaDraft["windowKind"] })
          }
        />
        {rule.windowKind === "custom" ? (
          <span aria-hidden />
        ) : rule.windowKind === "rolling" ? (
          <Input
            aria-label={t("Rolling window, rule {n}", { n })}
            placeholder="5h"
            className="w-24"
            value={rule.rolling}
            onChange={(e) => onChange({ rolling: e.target.value })}
          />
        ) : (
          <OptionSelect
            label={t("Calendar unit, rule {n}", { n })}
            className="w-28"
            value={rule.calendar}
            options={CALENDAR_UNITS.map((u) => ({ value: u, label: u }))}
            onChange={(v) => onChange({ calendar: v as CalendarUnit })}
          />
        )}
        <Button
          size="icon"
          variant="ghost"
          aria-label={t("Delete rule {n}", { n })}
          onClick={onDelete}
        >
          <Trash2 aria-hidden />
        </Button>
      </div>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {limitInput(t("Max requests"), "maxRequests")}
        {limitInput(t("Max input tokens"), "maxInputTokens")}
        {limitInput(t("Max output tokens"), "maxOutputTokens")}
        <Input
          aria-label={t("Warn %, rule {n}", { n })}
          placeholder={t("Warn %")}
          inputMode="numeric"
          value={rule.warnPct}
          onChange={(e) => onChange({ warnPct: e.target.value })}
        />
      </div>
      {error && <p className="text-destructive text-sm">{error}</p>}
      {usage && <QuotaUsage status={usage} />}
    </li>
  );
}
