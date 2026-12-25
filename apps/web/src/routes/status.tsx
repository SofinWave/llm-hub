import { Link } from "@tanstack/react-router";
import { cn } from "cn";
import {
  Activity,
  AlertTriangle,
  ArrowLeftRight,
  ArrowRight,
  BarChart3,
  CheckCircle2,
  Clock,
  Container,
  History,
  Languages,
  type LucideIcon,
  Pause,
  Play,
  RefreshCw,
  Server,
  ShieldCheck,
} from "lucide-react";
import { type ReactNode, useMemo, useState } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  ACCOUNT_REFRESH_MS,
  STATUS_REFRESH_MS,
  useRecentRequests,
  useStatus,
  useUsageSummary,
} from "@/api/queries";
import type { components } from "@/api/schema";
import { useCan } from "@/auth/session";
import { ErrorBanner } from "@/components/ErrorBanner";
import { PageHeader } from "@/components/PageHeader";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useCredentialLabel } from "@/components/useCredentialLabel";
import { dateLocale, t } from "@/i18n";
import {
  formatCompact,
  formatCost,
  formatDateTime,
  formatNumber,
  formatUptime,
  startOfToday,
} from "@/lib/format";

type StatusResponse = components["schemas"]["StatusResponse"];
type DailyUsageRow = components["schemas"]["DailyUsageRow"];
type RecentRequestItem = components["schemas"]["RecentRequestItem"];

type HealthState = "operational" | "degraded";
type TrafficMetric = "requests" | "cost_usd";

const DEGRADED_ERROR_RATE_PCT = 10;
const RECENT_ACTIVITY_LIMIT = 5;
const TRAFFIC_DAYS = 7;

const STATUS_META: Record<
  string,
  { label: string; dot: string; bar: string; text: string; badge: string }
> = {
  completed: {
    label: t("Completed"),
    dot: "bg-success",
    bar: "bg-success",
    text: "text-success",
    badge: "border-success/30 bg-success/10 text-success",
  },
  started: {
    label: t("In progress"),
    dot: "bg-info",
    bar: "bg-info",
    text: "text-info",
    badge: "border-info/30 bg-info/10 text-info",
  },
  errored: {
    label: t("Errored"),
    dot: "bg-destructive",
    bar: "bg-destructive",
    text: "text-destructive",
    badge: "border-destructive/30 bg-destructive/10 text-destructive",
  },
};

const FALLBACK_STATUS_META = {
  dot: "bg-muted-foreground/60",
  bar: "bg-muted-foreground/60",
  text: "text-muted-foreground",
  badge: "text-muted-foreground",
};

const PROVIDER_BAR_COLORS = [
  "bg-primary",
  "bg-info",
  "bg-success",
  "bg-warning",
  "bg-muted-foreground",
];

function formatPct(value: number): string {
  if (value === 0) return "0%";
  if (value === 100) return "100%";
  return `${value.toFixed(1)}%`;
}

function formatClock(epochMs: number): string {
  return new Date(epochMs).toLocaleTimeString(dateLocale, {
    hour12: false,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function localDateKey(d: Date): string {
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function shortDayLabel(dateKey: string): string {
  const parts = dateKey.split("-").map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) return dateKey;
  const d = new Date(parts[0], parts[1] - 1, parts[2]);
  return d.toLocaleDateString(dateLocale, { month: "short", day: "numeric" });
}

function lastNDaysWindow(
  days: number,
  today: number,
): {
  from: number;
  to: number;
  keys: string[];
} {
  const start = new Date(today);
  const end = new Date(start);
  end.setDate(end.getDate() + 1);
  const to = end.getTime() - 1;

  const keys: string[] = [];
  for (let i = days - 1; i >= 0; i -= 1) {
    const day = new Date(start);
    day.setDate(start.getDate() - i);
    keys.push(localDateKey(day));
  }

  const fromDate = new Date(start);
  fromDate.setDate(start.getDate() - (days - 1));
  return { from: fromDate.getTime(), to, keys };
}

function sumTokens(row: {
  input_tokens?: number | null;
  output_tokens?: number | null;
  cache_read_tokens?: number | null;
  cache_creation_tokens?: number | null;
}): number | null {
  if (
    row.input_tokens == null &&
    row.output_tokens == null &&
    row.cache_read_tokens == null &&
    row.cache_creation_tokens == null
  ) {
    return null;
  }
  return (
    (row.input_tokens ?? 0) +
    (row.output_tokens ?? 0) +
    (row.cache_read_tokens ?? 0) +
    (row.cache_creation_tokens ?? 0)
  );
}

function modelLabel(item: RecentRequestItem): string {
  const upstream = item.upstream_model;
  return upstream && upstream !== item.model
    ? `${item.model} → ${upstream}`
    : item.model;
}

function deriveSummary(data: StatusResponse) {
  const completed = data.requests_by_status.completed ?? 0;
  const errored = data.requests_by_status.errored ?? 0;
  const inProgress = data.requests_by_status.started ?? 0;
  const settled = completed + errored;
  const successRatePct = settled > 0 ? (completed / settled) * 100 : null;
  const errorRatePct = settled > 0 ? (errored / settled) * 100 : 0;

  const translationsTotal =
    data.translations_completed + data.translations_failed;
  const translationErrorPct =
    translationsTotal > 0
      ? (data.translations_failed / translationsTotal) * 100
      : 0;

  const reasons: string[] = [];
  if (settled > 0 && errorRatePct >= DEGRADED_ERROR_RATE_PCT) {
    reasons.push(
      t("{errorRatePct} request error rate", {
        errorRatePct: formatPct(errorRatePct),
      }),
    );
  }
  if (
    translationsTotal > 0 &&
    data.translations_failed > data.translations_completed
  ) {
    reasons.push(
      t("{translations_failed} of {translationsTotal} translations failed", {
        translations_failed: formatNumber(data.translations_failed),
        translationsTotal: formatNumber(translationsTotal),
      }),
    );
  }

  const health: HealthState = reasons.length > 0 ? "degraded" : "operational";

  return {
    completed,
    errored,
    inProgress,
    settled,
    successRatePct,
    errorRatePct,
    translationsTotal,
    translationErrorPct,
    health,
    reasons,
  };
}

function sortEntries(counts: Record<string, number>): [string, number][] {
  return Object.entries(counts).sort(([, a], [, b]) => b - a);
}

function StatusSkeleton() {
  return (
    <div
      className="space-y-6"
      role="status"
      aria-busy="true"
      aria-label={t("Loading")}
    >
      <Skeleton className="h-12 w-full rounded-xl" />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Skeleton className="h-28 rounded-xl" />
        <Skeleton className="h-28 rounded-xl" />
        <Skeleton className="h-28 rounded-xl" />
        <Skeleton className="h-28 rounded-xl" />
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <Skeleton className="h-52 rounded-xl" />
        <Skeleton className="h-52 rounded-xl" />
        <Skeleton className="h-48 rounded-xl" />
        <Skeleton className="h-48 rounded-xl" />
      </div>
    </div>
  );
}

function HealthStrip({
  health,
  reasons,
  stale,
  live,
  updatedAtMs,
  managedByContainer,
}: {
  health: HealthState;
  reasons: string[];
  stale: boolean;
  live: boolean;
  updatedAtMs: number;
  managedByContainer?: boolean;
}) {
  const isWarning = stale || health === "degraded";
  const label = stale
    ? t("Stale data")
    : health === "degraded"
      ? t("Degraded")
      : t("Operational");
  const detail = stale
    ? t("Last refresh failed — showing the most recent snapshot.")
    : health === "degraded"
      ? reasons.join(" · ")
      : t("All tracked proxy signals are within healthy thresholds.");

  return (
    <div
      className={cn(
        "flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-3",
        isWarning
          ? "border-warning/30 bg-warning/10"
          : "border-success/25 bg-success/8",
      )}
    >
      <div className="flex items-center gap-3">
        <span className="relative flex size-2.5 shrink-0" aria-hidden>
          {live && !stale && (
            <span
              className={cn(
                "absolute inline-flex h-full w-full rounded-full opacity-60 motion-safe:animate-ping",
                isWarning ? "bg-warning" : "bg-success",
              )}
            />
          )}
          <span
            className={cn(
              "relative inline-flex size-2.5 rounded-full",
              isWarning ? "bg-warning" : "bg-success",
            )}
          />
        </span>
        <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
          <span
            className={cn(
              "font-semibold text-sm",
              isWarning ? "text-warning" : "text-success",
            )}
          >
            {label}
          </span>
          <span className="text-muted-foreground text-xs">{detail}</span>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 text-xs">
        {managedByContainer !== undefined && (
          <Badge variant="outline" className="gap-1 bg-background/70">
            {managedByContainer ? (
              <Container className="size-3" aria-hidden />
            ) : (
              <Server className="size-3" aria-hidden />
            )}
            {managedByContainer ? t("Docker") : t("Local")}
          </Badge>
        )}
        {updatedAtMs > 0 && (
          <span className="text-muted-foreground tabular-nums">
            {t("Updated {time}", { time: formatClock(updatedAtMs) })}
          </span>
        )}
      </div>
    </div>
  );
}

function KpiCard({
  label,
  value,
  hint,
  icon: Icon,
  valueClassName,
  iconClassName,
  meterPct,
  meterClassName,
}: {
  label: string;
  value: string;
  hint?: ReactNode;
  icon: LucideIcon;
  valueClassName?: string;
  iconClassName?: string;
  meterPct?: number | null;
  meterClassName?: string;
}) {
  return (
    <Card size="sm" className="justify-between gap-2">
      <CardHeader className="gap-2">
        <div className="flex items-center justify-between gap-2">
          <CardDescription className="font-medium text-xs">
            {label}
          </CardDescription>
          <span
            className={cn(
              "flex size-7 items-center justify-center rounded-md bg-muted text-muted-foreground",
              iconClassName,
            )}
            aria-hidden
          >
            <Icon className="size-3.5" />
          </span>
        </div>
        <CardTitle
          className={cn(
            "font-semibold text-2xl tracking-tight tabular-nums group-data-[size=sm]/card:text-2xl",
            valueClassName,
          )}
        >
          {value}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-2 pt-0">
        {meterPct != null && (
          <div className="h-1 w-full overflow-hidden rounded-full bg-muted">
            <div
              className={cn(
                "h-full rounded-full transition-all duration-300",
                meterClassName ?? "bg-primary",
              )}
              style={{ width: `${Math.min(100, Math.max(0, meterPct))}%` }}
            />
          </div>
        )}
        {hint && (
          <div className="text-muted-foreground text-xs leading-relaxed">
            {hint}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function CardEmptyState({
  icon: Icon,
  message,
}: {
  icon: LucideIcon;
  message: string;
}) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed py-8 text-center">
      <Icon className="size-5 text-muted-foreground/70" aria-hidden />
      <p className="text-muted-foreground text-sm">{message}</p>
    </div>
  );
}

function RequestsByStatusCard({ counts }: { counts: Record<string, number> }) {
  const rows = sortEntries(counts);
  const total = rows.reduce((sum, [, count]) => sum + count, 0);

  return (
    <Card size="sm">
      <CardHeader className="border-b">
        <CardTitle className="flex items-center gap-2">
          <Activity className="size-4 text-muted-foreground" aria-hidden />
          {t("Requests by status")}
        </CardTitle>
        <CardDescription className="text-xs">
          {t("Distribution across recorded proxy requests.")}
        </CardDescription>
        <CardAction>
          <Button variant="ghost" size="sm" asChild className="-mr-2 h-7 px-2">
            <Link to="/admin/requests">
              {t("View requests")}
              <ArrowRight className="size-3.5" aria-hidden />
            </Link>
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent className="space-y-4">
        {rows.length === 0 || total === 0 ? (
          <CardEmptyState
            icon={Activity}
            message={t("No requests recorded yet.")}
          />
        ) : (
          <>
            <div
              className="flex h-2.5 w-full gap-0.5 overflow-hidden rounded-full bg-muted"
              aria-hidden
            >
              {rows.map(([status, count]) => {
                const share = (count / total) * 100;
                const meta = STATUS_META[status] ?? FALLBACK_STATUS_META;
                return (
                  <div
                    key={status}
                    className={cn(
                      "h-full transition-all duration-300 first:rounded-l-full last:rounded-r-full",
                      meta.bar,
                    )}
                    style={{ width: `${share}%` }}
                  />
                );
              })}
            </div>

            <dl className="divide-y text-sm">
              {rows.map(([status, count]) => {
                const meta = STATUS_META[status];
                const share = (count / total) * 100;
                return (
                  <div
                    key={status}
                    className="flex items-center justify-between gap-4 py-2 first:pt-0 last:pb-0"
                  >
                    <dt className="flex min-w-0 items-center gap-2">
                      <span
                        className={cn(
                          "size-2 shrink-0 rounded-full",
                          meta?.dot ?? FALLBACK_STATUS_META.dot,
                        )}
                        aria-hidden
                      />
                      <span className="truncate font-medium">
                        {meta?.label ?? status}
                      </span>
                    </dt>
                    <dd className="flex shrink-0 items-center gap-3 tabular-nums">
                      <span className="text-muted-foreground text-xs">
                        {formatPct(share)}
                      </span>
                      <span className="min-w-[2.5rem] text-right font-medium">
                        {formatNumber(count)}
                      </span>
                    </dd>
                  </div>
                );
              })}
            </dl>
          </>
        )}
      </CardContent>
    </Card>
  );
}

function RequestsByProviderCard({
  counts,
}: {
  counts: Record<string, number>;
}) {
  const labelOf = useCredentialLabel();
  const rows = sortEntries(counts);
  const total = rows.reduce((sum, [, count]) => sum + count, 0);

  return (
    <Card size="sm">
      <CardHeader className="border-b">
        <CardTitle className="flex items-center gap-2">
          <Server className="size-4 text-muted-foreground" aria-hidden />
          {t("Requests by provider")}
        </CardTitle>
        <CardDescription className="text-xs">
          {t("Share of traffic handled by each provider.")}
        </CardDescription>
        {total > 0 && (
          <CardAction>
            <Badge variant="secondary" className="tabular-nums">
              {t("{n} total", { n: formatNumber(total) })}
            </Badge>
          </CardAction>
        )}
      </CardHeader>
      <CardContent>
        {rows.length === 0 || total === 0 ? (
          <CardEmptyState
            icon={Server}
            message={t("No provider traffic recorded yet.")}
          />
        ) : (
          <dl className="space-y-3.5 text-sm">
            {rows.map(([provider, count], index) => {
              const share = (count / total) * 100;
              const barColor =
                PROVIDER_BAR_COLORS[index % PROVIDER_BAR_COLORS.length];
              return (
                <div key={provider} className="space-y-1.5">
                  <div className="flex items-center justify-between gap-4">
                    <dt className="truncate font-medium font-mono text-xs">
                      {labelOf(provider)}
                    </dt>
                    <dd className="flex shrink-0 items-center gap-3 tabular-nums">
                      <span className="text-muted-foreground text-xs">
                        {formatPct(share)}
                      </span>
                      <span className="min-w-[2.5rem] text-right font-medium">
                        {formatNumber(count)}
                      </span>
                    </dd>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                    <div
                      className={cn(
                        "h-full rounded-full transition-all duration-300",
                        barColor,
                      )}
                      style={{ width: `${share}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </dl>
        )}
      </CardContent>
    </Card>
  );
}

function DirectionLabel({ direction }: { direction: string }) {
  const parts = direction.split(/→|->/).map((p) => p.trim());
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return <span className="truncate font-mono text-xs">{direction}</span>;
  }
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5 font-mono text-xs">
      <Badge variant="outline" className="h-5 px-1.5 font-mono text-[11px]">
        {parts[0]}
      </Badge>
      <ArrowRight
        className="size-3 shrink-0 text-muted-foreground"
        aria-hidden
      />
      <Badge variant="outline" className="h-5 px-1.5 font-mono text-[11px]">
        {parts[1]}
      </Badge>
    </span>
  );
}

function TranslationDirectionsCard({
  counts,
}: {
  counts: Record<string, number>;
}) {
  const rows = sortEntries(counts);
  const total = rows.reduce((sum, [, count]) => sum + count, 0);

  return (
    <Card size="sm">
      <CardHeader className="border-b">
        <CardTitle className="flex items-center gap-2">
          <Languages className="size-4 text-muted-foreground" aria-hidden />
          {t("Translation directions")}
        </CardTitle>
        <CardDescription className="text-xs">
          {t("Cross-format API translations performed by the router.")}
        </CardDescription>
      </CardHeader>
      <CardContent>
        {rows.length === 0 || total === 0 ? (
          <CardEmptyState
            icon={Languages}
            message={t("No cross-format translations yet.")}
          />
        ) : (
          <dl className="space-y-3.5 text-sm">
            {rows.map(([direction, count]) => {
              const share = (count / total) * 100;
              return (
                <div key={direction} className="space-y-1.5">
                  <div className="flex items-center justify-between gap-4">
                    <dt className="min-w-0">
                      <DirectionLabel direction={direction} />
                    </dt>
                    <dd className="flex shrink-0 items-center gap-3 tabular-nums">
                      <span className="text-muted-foreground text-xs">
                        {formatPct(share)}
                      </span>
                      <span className="min-w-[2.5rem] text-right font-medium">
                        {formatNumber(count)}
                      </span>
                    </dd>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                    <div
                      className="h-full rounded-full bg-info transition-all duration-300"
                      style={{ width: `${share}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </dl>
        )}
      </CardContent>
    </Card>
  );
}

function RuntimeAffinityCard({
  data,
  live,
}: {
  data: StatusResponse;
  live: boolean;
}) {
  return (
    <Card size="sm">
      <CardHeader className="border-b">
        <CardTitle className="flex items-center gap-2">
          <ShieldCheck className="size-4 text-muted-foreground" aria-hidden />
          {t("Runtime & affinity")}
        </CardTitle>
        <CardDescription className="text-xs">
          {t("Process environment and sticky session routing configuration.")}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <dl className="divide-y text-sm">
          <div className="flex items-center justify-between gap-4 py-2.5 first:pt-0">
            <dt className="text-muted-foreground">{t("Environment")}</dt>
            <dd>
              {data.managed_by_container === undefined ? (
                <Badge variant="outline">{t("Standard")}</Badge>
              ) : (
                <Badge variant="outline" className="gap-1">
                  {data.managed_by_container ? (
                    <Container className="size-3" aria-hidden />
                  ) : (
                    <Server className="size-3" aria-hidden />
                  )}
                  {data.managed_by_container
                    ? t("Docker container")
                    : t("Local process")}
                </Badge>
              )}
            </dd>
          </div>
          <div className="flex items-center justify-between gap-4 py-2.5">
            <dt className="text-muted-foreground">{t("Session affinity")}</dt>
            <dd>
              <Badge
                variant="outline"
                className={cn(
                  data.affinity.enabled
                    ? "border-success/30 bg-success/10 text-success"
                    : "text-muted-foreground",
                )}
              >
                {data.affinity.enabled ? t("Enabled") : t("Disabled")}
              </Badge>
            </dd>
          </div>
          <div className="flex items-start justify-between gap-4 py-2.5">
            <dt className="shrink-0 text-muted-foreground">
              {t("Affinity headers")}
            </dt>
            <dd className="flex flex-wrap justify-end gap-1.5">
              {data.affinity.headers.length > 0 ? (
                data.affinity.headers.map((header) => (
                  <Badge
                    key={header}
                    variant="secondary"
                    className="font-mono text-[11px]"
                  >
                    {header}
                  </Badge>
                ))
              ) : (
                <span className="text-muted-foreground text-xs">
                  {t("None configured")}
                </span>
              )}
            </dd>
          </div>
          <div className="flex items-center justify-between gap-4 py-2.5">
            <dt className="text-muted-foreground">{t("Started at")}</dt>
            <dd className="text-xs tabular-nums">
              {formatDateTime(data.started_at_ms)}
            </dd>
          </div>
          <div className="flex items-center justify-between gap-4 py-2.5 last:pb-0">
            <dt className="text-muted-foreground">{t("Polling")}</dt>
            <dd className="text-xs tabular-nums">
              {live
                ? t("Every {seconds}s", { seconds: STATUS_REFRESH_MS / 1000 })
                : t("Paused")}
            </dd>
          </div>
        </dl>
      </CardContent>
    </Card>
  );
}

function TrafficOverviewCard({
  daily,
  keys,
  isPending,
  error,
  onRetry,
}: {
  daily: DailyUsageRow[] | undefined;
  keys: string[];
  isPending: boolean;
  error: unknown;
  onRetry: () => void;
}) {
  const [metric, setMetric] = useState<TrafficMetric>("requests");

  const { chartData, totals } = useMemo(() => {
    const byDate = new Map<string, DailyUsageRow>();
    for (const row of daily ?? []) {
      byDate.set(row.date, row);
    }
    const rows = keys.map((key) => {
      const row = byDate.get(key);
      return {
        date: key,
        label: shortDayLabel(key),
        requests: row?.requests ?? 0,
        cost_usd: row?.cost_usd ?? 0,
      };
    });
    const t = { requests: 0, tokens: 0, cost: 0 };
    for (const row of daily ?? []) {
      t.requests += row.requests;
      t.tokens += sumTokens(row) ?? 0;
      t.cost += row.cost_usd;
    }
    return { chartData: rows, totals: t };
  }, [daily, keys]);

  const hasActivity = totals.requests > 0 || totals.cost > 0;

  return (
    <Card size="sm">
      <CardHeader className="border-b">
        <CardTitle className="flex items-center gap-2">
          <BarChart3 className="size-4 text-muted-foreground" aria-hidden />
          {t("Last {n} days", { n: TRAFFIC_DAYS })}
        </CardTitle>
        <CardDescription className="text-xs tabular-nums">
          {daily
            ? t("{requests} requests · {tokens} tokens · {cost}", {
                requests: formatNumber(totals.requests),
                tokens: formatCompact(totals.tokens),
                cost: formatCost(totals.cost),
              })
            : t("Daily traffic and estimated spend.")}
        </CardDescription>
        <CardAction className="flex flex-wrap items-center gap-2">
          <ToggleGroup
            type="single"
            variant="outline"
            size="sm"
            aria-label={t("Chart metric")}
            value={metric}
            onValueChange={(value) => {
              if (value) setMetric(value as TrafficMetric);
            }}
          >
            <ToggleGroupItem value="requests" aria-label={t("Requests")}>
              {t("Requests")}
            </ToggleGroupItem>
            <ToggleGroupItem value="cost_usd" aria-label={t("Cost")}>
              {t("Cost")}
            </ToggleGroupItem>
          </ToggleGroup>
          <Button variant="ghost" size="sm" asChild className="-mr-2 h-7 px-2">
            <Link to="/admin/usage">
              {t("Full usage")}
              <ArrowRight className="size-3.5" aria-hidden />
            </Link>
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent>
        {error != null && !daily && (
          <ErrorBanner error={error} onRetry={onRetry} />
        )}
        {isPending && !error && <Skeleton className="h-48 w-full rounded-lg" />}
        {daily && !hasActivity && (
          <CardEmptyState
            icon={BarChart3}
            message={t("No usage recorded in the last {n} days.", {
              n: TRAFFIC_DAYS,
            })}
          />
        )}
        {daily && hasActivity && (
          <div data-testid="status-traffic-chart" className="h-48 w-full">
            <ResponsiveContainer
              width="100%"
              height="100%"
              initialDimension={{ width: 640, height: 192 }}
            >
              <BarChart
                data={chartData}
                margin={{ top: 8, right: 8, bottom: 0, left: 0 }}
              >
                <CartesianGrid
                  vertical={false}
                  stroke="var(--border)"
                  strokeOpacity={0.7}
                />
                <XAxis
                  dataKey="label"
                  tickLine={false}
                  axisLine={false}
                  fontSize={12}
                  tick={{ fill: "var(--muted-foreground)" }}
                />
                <YAxis
                  tickLine={false}
                  axisLine={false}
                  fontSize={12}
                  width={metric === "cost_usd" ? 56 : 40}
                  tick={{ fill: "var(--muted-foreground)" }}
                  allowDecimals={metric === "cost_usd"}
                  tickFormatter={(v: number) =>
                    metric === "cost_usd" ? formatCost(v) : formatCompact(v)
                  }
                />
                <Tooltip
                  cursor={{ fill: "var(--muted)", opacity: 0.6 }}
                  contentStyle={{
                    backgroundColor: "var(--popover)",
                    borderColor: "var(--border)",
                    borderRadius: "var(--radius-md)",
                    color: "var(--popover-foreground)",
                    fontSize: "12px",
                  }}
                  formatter={(v) =>
                    metric === "cost_usd"
                      ? [formatCost(Number(v)), t("Cost")]
                      : [formatNumber(Number(v)), t("Requests")]
                  }
                  labelFormatter={(label) => String(label)}
                />
                <Bar
                  dataKey={metric}
                  fill={
                    metric === "cost_usd" ? "var(--primary)" : "var(--info)"
                  }
                  radius={[4, 4, 0, 0]}
                  maxBarSize={44}
                />
              </BarChart>
            </ResponsiveContainer>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function RecentActivityCard({
  items,
  isPending,
  error,
  onRetry,
}: {
  items: RecentRequestItem[] | undefined;
  isPending: boolean;
  error: unknown;
  onRetry: () => void;
}) {
  const labelOf = useCredentialLabel();
  return (
    <Card size="sm">
      <CardHeader className="border-b">
        <CardTitle className="flex items-center gap-2">
          <History className="size-4 text-muted-foreground" aria-hidden />
          {t("Recent activity")}
        </CardTitle>
        <CardDescription className="text-xs">
          {t("Latest {n} requests handled by the proxy.", {
            n: RECENT_ACTIVITY_LIMIT,
          })}
        </CardDescription>
        <CardAction>
          <Button variant="ghost" size="sm" asChild className="-mr-2 h-7 px-2">
            <Link to="/admin/requests">
              {t("View all")}
              <ArrowRight className="size-3.5" aria-hidden />
            </Link>
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent className="px-0 pb-0">
        {error != null && !items && (
          <div className="px-3 pb-3">
            <ErrorBanner error={error} onRetry={onRetry} />
          </div>
        )}
        {isPending && !error && (
          <div className="space-y-2 px-3 pb-3">
            <Skeleton className="h-9 w-full rounded-md" />
            <Skeleton className="h-9 w-full rounded-md" />
            <Skeleton className="h-9 w-full rounded-md" />
          </div>
        )}
        {items && items.length === 0 && (
          <div className="px-3 pb-3">
            <CardEmptyState
              icon={ArrowLeftRight}
              message={t("No recent requests yet.")}
            />
          </div>
        )}
        {items && items.length > 0 && (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="pl-3">{t("Time")}</TableHead>
                <TableHead>{t("Status")}</TableHead>
                <TableHead>{t("Provider")}</TableHead>
                <TableHead>{t("Model")}</TableHead>
                <TableHead className="text-right">{t("Tokens")}</TableHead>
                <TableHead className="pr-3 text-right">{t("Cost")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.map((item) => {
                const meta = STATUS_META[item.status] ?? FALLBACK_STATUS_META;
                const tokens = sumTokens(item);
                return (
                  <TableRow key={item.id}>
                    <TableCell
                      className="whitespace-nowrap pl-3 text-muted-foreground text-xs tabular-nums"
                      title={formatDateTime(item.started_at_ms)}
                    >
                      {formatClock(item.started_at_ms)}
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-col items-start gap-1">
                        <Badge
                          variant="outline"
                          className={cn("gap-1.5 text-[11px]", meta.badge)}
                        >
                          <span
                            className={cn("size-1.5 rounded-full", meta.dot)}
                            aria-hidden
                          />
                          {STATUS_META[item.status]?.label ?? item.status}
                        </Badge>
                        {item.error_message && (
                          <span className="max-w-xs truncate text-destructive text-xs">
                            {item.error_message}
                          </span>
                        )}
                      </div>
                    </TableCell>
                    <TableCell className="font-mono text-xs">
                      {labelOf(item.provider)}
                    </TableCell>
                    <TableCell className="max-w-xs truncate font-mono text-xs">
                      <Link
                        to="/admin/requests"
                        className="underline-offset-4 hover:underline"
                      >
                        {modelLabel(item)}
                      </Link>
                    </TableCell>
                    <TableCell className="text-right text-xs tabular-nums">
                      {tokens == null ? "—" : formatCompact(tokens)}
                    </TableCell>
                    <TableCell className="pr-3 text-right text-xs tabular-nums">
                      {item.cost_usd == null ? "—" : formatCost(item.cost_usd)}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}

export function StatusScreen() {
  const [live, setLive] = useState(true);
  const canReadUsage = useCan("usage.read");
  const today = startOfToday();
  const { from, to, keys } = useMemo(
    () => lastNDaysWindow(TRAFFIC_DAYS, today),
    [today],
  );

  const { data, error, isPending, isFetching, dataUpdatedAt, refetch } =
    useStatus(live);
  const usage = useUsageSummary(from, to, {
    enabled: canReadUsage,
    refetchInterval: live ? ACCOUNT_REFRESH_MS : false,
  });
  const recent = useRecentRequests(RECENT_ACTIVITY_LIMIT, 0, {
    enabled: canReadUsage,
    refetchInterval: live ? STATUS_REFRESH_MS : false,
  });

  const summary = data ? deriveSummary(data) : null;
  const refreshing = isFetching || usage.isFetching || recent.isFetching;

  const refreshAll = () => {
    void refetch();
    if (canReadUsage) {
      void usage.refetch();
      void recent.refetch();
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title={t("Status")}
        description={t("Proxy uptime, request health, and routing snapshot.")}
        actions={
          <>
            <Button
              variant="outline"
              size="sm"
              aria-pressed={live}
              onClick={() => setLive((prev) => !prev)}
              className="gap-1.5"
            >
              {live ? (
                <>
                  <span className="size-1.5 rounded-full bg-success" />
                  {t("Live · {seconds}s", {
                    seconds: STATUS_REFRESH_MS / 1000,
                  })}
                  <Pause className="size-3 text-muted-foreground" aria-hidden />
                </>
              ) : (
                <>
                  <Play className="size-3" aria-hidden />
                  {t("Paused")}
                </>
              )}
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={refreshAll}
              disabled={refreshing}
              aria-label={t("Refresh status")}
            >
              <RefreshCw
                aria-hidden
                className={cn("size-3.5", refreshing && "animate-spin")}
              />
              {t("Refresh")}
            </Button>
          </>
        }
      />

      {error && (
        <ErrorBanner
          error={error}
          title={data ? t("Refresh failed") : undefined}
          onRetry={refreshAll}
        />
      )}

      {isPending && !error && <StatusSkeleton />}

      {data && summary && (
        <>
          <HealthStrip
            health={summary.health}
            reasons={summary.reasons}
            stale={Boolean(error)}
            live={live}
            updatedAtMs={dataUpdatedAt}
            managedByContainer={data.managed_by_container}
          />

          <section
            className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4"
            aria-label={t("Key metrics")}
          >
            <KpiCard
              label={t("Success rate")}
              value={
                summary.successRatePct == null
                  ? "—"
                  : formatPct(summary.successRatePct)
              }
              icon={
                summary.health === "degraded" ? AlertTriangle : CheckCircle2
              }
              iconClassName={
                summary.successRatePct == null
                  ? undefined
                  : summary.errorRatePct >= DEGRADED_ERROR_RATE_PCT
                    ? "bg-destructive/10 text-destructive"
                    : summary.errored > 0
                      ? "bg-warning/10 text-warning"
                      : "bg-success/10 text-success"
              }
              valueClassName={
                summary.successRatePct == null
                  ? undefined
                  : summary.errorRatePct >= DEGRADED_ERROR_RATE_PCT
                    ? "text-destructive"
                    : undefined
              }
              meterPct={summary.successRatePct}
              meterClassName={
                summary.errorRatePct >= DEGRADED_ERROR_RATE_PCT
                  ? "bg-destructive"
                  : summary.errored > 0
                    ? "bg-warning"
                    : "bg-success"
              }
              hint={
                summary.settled > 0
                  ? t("{completed} completed · {errored} errored", {
                      completed: formatNumber(summary.completed),
                      errored: formatNumber(summary.errored),
                    })
                  : t("No completed requests yet")
              }
            />
            <KpiCard
              label={t("Total requests")}
              value={formatNumber(data.total_requests)}
              icon={ArrowLeftRight}
              hint={
                summary.inProgress > 0 ? (
                  <span className="font-medium text-info">
                    {t("{n} in progress", {
                      n: formatNumber(summary.inProgress),
                    })}
                  </span>
                ) : (
                  t("All recorded requests")
                )
              }
            />
            <KpiCard
              label={t("Uptime")}
              value={formatUptime(data.uptime_seconds)}
              icon={Clock}
              hint={t("Since {time}", {
                time: formatDateTime(data.started_at_ms),
              })}
            />
            <KpiCard
              label={t("Translations")}
              value={formatNumber(data.translations_completed)}
              icon={Languages}
              iconClassName={
                data.translations_failed > 0
                  ? "bg-warning/10 text-warning"
                  : undefined
              }
              hint={
                data.translations_failed > 0 ? (
                  <span className="font-medium text-destructive">
                    {t("{n} failed ({pct})", {
                      n: formatNumber(data.translations_failed),
                      pct: formatPct(summary.translationErrorPct),
                    })}
                  </span>
                ) : (
                  t("0 failed")
                )
              }
            />
          </section>

          <section
            className="grid gap-4 lg:grid-cols-2"
            aria-label={t("Traffic and routing breakdown")}
          >
            <RequestsByStatusCard counts={data.requests_by_status} />
            <RequestsByProviderCard counts={data.requests_by_provider} />
            <TranslationDirectionsCard counts={data.translation_directions} />
            <RuntimeAffinityCard data={data} live={live} />
          </section>
        </>
      )}

      {canReadUsage && (
        <section
          className="space-y-4"
          aria-label={t("Usage and recent activity")}
        >
          <TrafficOverviewCard
            daily={usage.data?.daily}
            keys={keys}
            isPending={usage.isPending}
            error={usage.error}
            onRetry={() => void usage.refetch()}
          />
          <RecentActivityCard
            items={recent.data?.items}
            isPending={recent.isPending}
            error={recent.error}
            onRetry={() => void recent.refetch()}
          />
        </section>
      )}
    </div>
  );
}
