import type { components } from "@/api/schema";
import { ProgressBar } from "@/components/common/ProgressBar";
import { Badge } from "@/components/ui/badge";
import { t } from "@/i18n";
import { formatDuration } from "@/lib/format";

type Schemas = components["schemas"];
type Metric = Schemas["QuotaMetricDto"];
export type QuotaStatus = Schemas["QuotaStatusDto"];

const STATE_LABEL = {
  ok: t("OK"),
  warn: t("Warning"),
  rejecting: t("Exceeded"),
} as const;

function MetricCell({ name, m }: { name: string; m: Metric }) {
  if (m.state === "unconfigured") {
    return (
      <div className="space-y-1 text-sm">
        <div className="text-muted-foreground">{name}</div>
        <div className="text-muted-foreground text-xs">{t("No limit")}</div>
      </div>
    );
  }
  const variant =
    m.state === "rejecting"
      ? "destructive"
      : m.state === "warn"
        ? "outline"
        : "secondary";
  return (
    <div className="space-y-1 text-sm">
      <div className="flex items-center justify-between gap-2">
        <span className="text-muted-foreground">{name}</span>
        <Badge variant={variant}>{STATE_LABEL[m.state]}</Badge>
      </div>
      <ProgressBar pct={m.pct} label={t("{name} quota", { name })} />
      <div className="text-xs tabular-nums">
        {m.used} / {m.max ?? "-"}
      </div>
    </div>
  );
}

/** What the running proxy has counted against one rule. */
export function QuotaUsage({ status }: { status: QuotaStatus }) {
  return (
    <section
      aria-label={t("Usage of {provider}, {window}", {
        provider: status.provider,
        window: status.window,
      })}
      className="space-y-2"
    >
      <p className="text-muted-foreground text-xs">
        {t("Used in this window, resets in {time}", {
          time: formatDuration(status.window_resets_in_ms),
        })}
      </p>
      <div className="grid gap-3 sm:grid-cols-3">
        <MetricCell name={t("Requests")} m={status.requests} />
        <MetricCell name={t("Input")} m={status.input_tokens} />
        <MetricCell name={t("Output")} m={status.output_tokens} />
      </div>
    </section>
  );
}
