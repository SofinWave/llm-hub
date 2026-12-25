import { RefreshCw, TriangleAlert, Wallet } from "lucide-react";
import { type ReactNode, useState } from "react";
import { ACCOUNT_REFRESH_MS, useAccountUsage } from "@/api/queries";
import type { components } from "@/api/schema";
import { ProgressBar } from "@/components/common/ProgressBar";
import { ErrorBanner } from "@/components/ErrorBanner";
import { ListEmpty } from "@/components/ListEmpty";
import { PageHeader } from "@/components/PageHeader";
import { PageSkeleton } from "@/components/PageSkeleton";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardAction,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useCredentialLabel } from "@/components/useCredentialLabel";
import { rich, t } from "@/i18n";
import {
  formatCompact,
  formatCost,
  formatDuration,
  formatTime,
} from "@/lib/format";
import {
  type Balance,
  byUrgency,
  daysLeft,
  hasData,
  type Level,
  level,
  type ProviderUsage,
} from "./balancesModel";

type Schemas = components["schemas"];
type Window = Schemas["UsageWindowDto"];
type Period = Schemas["BilledPeriodDto"];

/** Plan limits a card lists besides its headline; the dialog has them all. */
const OTHER_WINDOWS = 2;

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

const percent = (pct: number) => `${Number(pct.toFixed(1))}%`;

const money = (usd: number | null | undefined) => {
  if (usd == null) return "-";
  return usd < 0 ? `-${formatCost(-usd)}` : formatCost(usd);
};

const inCurrency = (amount: number, currency: string) =>
  amount.toLocaleString("en-US", { style: "currency", currency });

const LEVEL_LABELS: Record<Level, string | null> = {
  error: t("Error"),
  suspended: t("Suspended"),
  empty: t("Used up"),
  low: t("Running low"),
  ok: null,
};

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-4 text-sm">
      <span>{label}</span>
      <span className="tabular-nums">{value}</span>
    </div>
  );
}

/** The number a card is about, always in the same place and size. */
function Headline({ value, children }: { value: string; children: ReactNode }) {
  return (
    <div>
      <p className="font-semibold text-2xl tabular-nums">{value}</p>
      <div className="text-muted-foreground text-sm">{children}</div>
    </div>
  );
}

function BalanceHeadline({ p, b }: { p: ProviderUsage; b: Balance }) {
  const days = daysLeft(p);
  return (
    <Headline value={inCurrency(b.amount, b.currency)}>
      <p>
        {t("left to spend")}
        {b.granted != null &&
          ` (${t("{amount} of it granted", {
            amount: inCurrency(b.granted, b.currency),
          })})`}
      </p>
      {days != null && (
        <p>
          {t("Lasts about {n} days at the last 30 days' pace", { n: days })}
        </p>
      )}
    </Headline>
  );
}

const resetText = (w: Window) =>
  w.resets_at_ms == null
    ? null
    : t("resets in {time}", {
        time: formatDuration(w.resets_at_ms - Date.now()),
      });

/** The plan limit closest to its end, then the next ones in one line each. */
function WindowsSummary({ windows }: { windows: Window[] }) {
  const [tightest, ...others] = [...windows].sort(
    (a, b) => b.used_pct - a.used_pct,
  );
  return (
    <>
      <Headline value={percent(tightest.used_pct)}>
        <p>
          {[
            t("used of {label}", { label: tightest.label }),
            resetText(tightest),
          ]
            .filter(Boolean)
            .join(", ")}
        </p>
      </Headline>
      <ProgressBar
        pct={tightest.used_pct}
        label={t("{label} usage", { label: tightest.label })}
      />
      {others.slice(0, OTHER_WINDOWS).map((w) => (
        <Row key={w.label} label={w.label} value={percent(w.used_pct)} />
      ))}
    </>
  );
}

function WindowDetails({ w }: { w: Window }) {
  return (
    <section className="space-y-1">
      <Row label={w.label} value={percent(w.used_pct)} />
      <ProgressBar
        pct={w.used_pct}
        label={t("{label} usage", { label: w.label })}
      />
      <div className="flex justify-between gap-4 text-muted-foreground text-xs">
        <span>
          {w.used != null && w.limit != null
            ? `${formatCompact(w.used)} / ${formatCompact(w.limit)}`
            : ""}
        </span>
        <span>{resetText(w)}</span>
      </div>
      {w.sub_items.map((s) => (
        <Row key={s.label} label={s.label} value={formatCompact(s.used)} />
      ))}
    </section>
  );
}

function ModelTable({ heads, rows }: { heads: string[]; rows: string[][] }) {
  return (
    <table className="w-full text-sm">
      <thead className="text-left text-muted-foreground text-xs">
        <tr>
          {heads.map((h, i) => (
            <th
              key={h}
              className={
                i === 0 ? "font-normal" : "pl-2 text-right font-normal"
              }
            >
              {h}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map(([model, ...cells]) => (
          <tr key={model}>
            <td className="break-all font-mono text-xs">{model}</td>
            {cells.map((c, i) => (
              <td key={heads[i + 1]} className="pl-2 text-right tabular-nums">
                {c}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Heading({ children }: { children: ReactNode }) {
  return (
    <h3 className="font-medium text-muted-foreground text-xs">{children}</h3>
  );
}

/** The provider's bill next to the hub's estimate for the same period. */
function BillDetails({ period }: { period: Period }) {
  const { billed_usd: billed, hub_usd: hub } = period;
  return (
    <section className="space-y-2">
      <Heading>{t("This month: provider's bill and this hub")}</Heading>
      {hub != null && (
        <>
          <Row label={t("Billed")} value={money(billed)} />
          <Row label={t("Through this hub (estimated)")} value={money(hub)} />
          <Row label={t("Difference")} value={money(billed - hub)} />
          <p className="text-muted-foreground text-xs">
            {t(
              "A large difference means the account is also used outside this hub, or the hub's prices are off.",
            )}
          </p>
        </>
      )}
      {period.models.length > 0 && (
        <ModelTable
          heads={[t("Model"), t("Billed"), t("Through hub")]}
          rows={period.models.map((m) => [
            m.model,
            money(m.billed_usd),
            money(m.hub_usd),
          ])}
        />
      )}
    </section>
  );
}

const failure = (p: ProviderUsage) =>
  t("Failed to fetch usage data: {error}", {
    error: p.error_message ?? t("no details"),
  });

function DetailsDialog({
  p,
  onClose,
}: {
  p: ProviderUsage;
  onClose: () => void;
}) {
  const { billing } = p;
  const models = p.model_usage?.model_breakdown ?? [];
  const labelOf = useCredentialLabel();
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="break-all">{labelOf(p.provider)}</DialogTitle>
          <DialogDescription>
            {t("What the provider reports, and what went through this hub.")}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-5">
          {p.status === "error" && (
            <p role="alert" className="break-words text-destructive text-sm">
              {failure(p)}
            </p>
          )}
          {p.windows.map((w) => (
            <WindowDetails key={w.label} w={w} />
          ))}
          {billing?.balances.map((b) => (
            <Row
              key={b.currency}
              label={t("Balance left")}
              value={inCurrency(b.amount, b.currency)}
            />
          ))}
          {billing?.spend_limit_usd != null && (
            <Row
              label={t("Spending limit")}
              value={money(billing.spend_limit_usd)}
            />
          )}
          {billing?.period && <BillDetails period={billing.period} />}
          {billing?.missing_permission && (
            <p className="text-muted-foreground text-sm">
              {rich(
                "To see this month's cost per model, use a key that has the {permission} permission at the provider.",
                { permission: <code>{billing.missing_permission}</code> },
              )}
            </p>
          )}
          {billing?.period_error && (
            <p role="alert" className="break-words text-destructive text-sm">
              {t("Could not read this month's cost: {error}", {
                error: billing.period_error,
              })}
            </p>
          )}
          <Row
            label={t("Through this hub, last 30 days (estimated)")}
            value={money(p.monthly_cost_usd)}
          />
          {models.length > 0 && (
            <section className="space-y-2">
              <Heading>
                {t("Through this hub, last 24 hours (estimated)")}
              </Heading>
              <ModelTable
                heads={[t("Model"), t("Tokens"), t("Calls"), t("Cost")]}
                rows={models.map((m) => [
                  m.model,
                  formatCompact(m.tokens),
                  formatCompact(m.calls),
                  formatCost(m.cost_usd ?? 0),
                ])}
              />
            </section>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** One cost per card: the provider's own when it tells, else our estimate. */
function CostRow({ p }: { p: ProviderUsage }) {
  const billed = p.billing?.period?.billed_usd;
  return billed != null ? (
    <Row label={t("Billed this month")} value={money(billed)} />
  ) : (
    <Row label={t("Through hub, 30 days")} value={money(p.monthly_cost_usd)} />
  );
}

/**
 * Every card has the same parts in the same places: name, one large number,
 * and at the bottom the cost and the details button. The grid gives them all
 * one height, so whatever varies in length belongs in the dialog.
 */
function ProviderCard({ p, onOpen }: { p: ProviderUsage; onOpen: () => void }) {
  const { billing } = p;
  const at = level(p);
  const label = useCredentialLabel()(p.provider);
  return (
    <Card
      size="sm"
      role="article"
      aria-label={label}
      className="h-full min-w-0"
    >
      <CardHeader>
        <CardTitle className="flex h-6 min-w-0 items-center gap-2">
          <h2 className="truncate" title={label}>
            {label}
          </h2>
          {p.plan && <Badge variant="secondary">{capitalize(p.plan)}</Badge>}
        </CardTitle>
        {/* Always there: without it the header is a few pixels shorter. */}
        <CardAction className="h-6">
          {LEVEL_LABELS[at] && (
            <Badge variant={at === "low" ? "outline" : "destructive"}>
              {at === "low" && (
                <TriangleAlert aria-hidden className="text-amber-500" />
              )}
              {LEVEL_LABELS[at]}
            </Badge>
          )}
        </CardAction>
      </CardHeader>
      <CardContent className="flex flex-1 flex-col gap-3">
        {p.status === "error" && (
          <Headline value="-">
            <p
              role="alert"
              className="line-clamp-3 break-words text-destructive"
            >
              {failure(p)}
            </p>
          </Headline>
        )}
        {billing?.balances.map((b) => (
          <BalanceHeadline key={b.currency} p={p} b={b} />
        ))}
        {p.windows.length > 0 && <WindowsSummary windows={p.windows} />}
        {billing?.suspend_reason && (
          <p role="alert" className="line-clamp-2 text-destructive text-sm">
            {t("The provider suspended this account: {reason}", {
              reason: billing.suspend_reason,
            })}
          </p>
        )}
        <div className="mt-auto space-y-3 border-t pt-3">
          <CostRow p={p} />
          <Button
            variant="outline"
            size="sm"
            className="w-full"
            aria-label={t("Details of {name}", { name: label })}
            onClick={onOpen}
          >
            {t("Details")}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

export function BalancesScreen() {
  const { data, dataUpdatedAt, error, isPending, isFetching, refetch } =
    useAccountUsage();
  const [opened, setOpened] = useState<string | null>(null);
  const all = data?.providers ?? [];
  const labelOf = useCredentialLabel();
  const shown = all.filter(hasData).sort(byUrgency);
  const silent = all.filter((p) => !hasData(p));
  const detailed = shown.find((p) => p.provider === opened);
  const urgent = shown.filter((p) => level(p) !== "ok");

  return (
    <div className="space-y-6">
      <PageHeader
        title={t("Balances & limits")}
        description={t(
          "What each provider account has left: its balance and plan limits.",
        )}
        actions={
          <>
            {data && (
              <p
                className="text-muted-foreground text-sm"
                title={t("Auto-refreshes every {seconds}s", {
                  seconds: ACCOUNT_REFRESH_MS / 1000,
                })}
              >
                {t("Updated {time}", { time: formatTime(dataUpdatedAt) })}
              </p>
            )}
            <Button
              variant="outline"
              size="sm"
              disabled={isFetching}
              onClick={() => void refetch()}
            >
              <RefreshCw
                aria-hidden
                className={isFetching ? "animate-spin" : ""}
              />
              {t("Refresh")}
            </Button>
          </>
        }
      />

      {error && <ErrorBanner error={error} onRetry={() => void refetch()} />}
      {isPending && !error && <PageSkeleton rows={2} />}
      {data && data.providers.length === 0 && (
        <ListEmpty
          icon={Wallet}
          title={t("No providers with account usage.")}
          description={t(
            "Providers whose kind reports balances or plan limits show up here.",
          )}
        />
      )}
      {urgent.length > 0 && (
        <p className="flex items-start gap-2 text-sm">
          <TriangleAlert
            aria-hidden
            className="mt-0.5 size-4 shrink-0 text-amber-500"
          />
          {t("Needs attention: {names}", {
            names: urgent.map((p) => labelOf(p.provider)).join(", "),
          })}
        </p>
      )}
      <div className="grid auto-rows-fr gap-4 sm:grid-cols-2 xl:grid-cols-3">
        {shown.map((p) => (
          <ProviderCard
            key={p.provider}
            p={p}
            onOpen={() => setOpened(p.provider)}
          />
        ))}
      </div>
      {silent.length > 0 && (
        <p className="text-muted-foreground text-sm">
          {t("No figures from: {names}", {
            names: silent.map((p) => labelOf(p.provider)).join(", "),
          })}
        </p>
      )}
      {detailed && (
        <DetailsDialog p={detailed} onClose={() => setOpened(null)} />
      )}
    </div>
  );
}
