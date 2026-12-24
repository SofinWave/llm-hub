import { RefreshCw, Wallet } from "lucide-react";
import { ACCOUNT_REFRESH_MS, useAccountUsage } from "@/api/queries";
import type { components } from "@/api/schema";
import { ProgressBar } from "@/components/common/ProgressBar";
import { ErrorBanner } from "@/components/ErrorBanner";
import { ListEmpty } from "@/components/ListEmpty";
import { PageHeader } from "@/components/PageHeader";
import { PageSkeleton } from "@/components/PageSkeleton";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { rich, t } from "@/i18n";
import { formatCompact, formatCost, formatDuration } from "@/lib/format";

type Schemas = components["schemas"];
type ProviderUsage = Schemas["ProviderAccountUsageDto"];
type Window = Schemas["UsageWindowDto"];
type Billing = Schemas["AccountBillingDto"];
type Period = Schemas["BilledPeriodDto"];

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

function WindowRow({ w }: { w: Window }) {
  if (w.is_balance_info) {
    return (
      <div className="space-y-1">
        <div className="flex justify-between gap-4 text-sm">
          <span>{w.label}</span>
          <span className="text-muted-foreground">{t("Balance")}</span>
        </div>
        <ul className="text-muted-foreground text-sm">
          {w.sub_items.map((s) => (
            <li key={s.label}>{s.label}</li>
          ))}
        </ul>
      </div>
    );
  }
  const resets =
    w.resets_at_ms == null
      ? null
      : t("resets in {time}", {
          time: formatDuration(w.resets_at_ms - Date.now()),
        });
  return (
    <div className="space-y-1">
      <div className="flex justify-between gap-4 text-sm">
        <span>{w.label}</span>
        <span className="tabular-nums">{w.used_pct.toFixed(1)}%</span>
      </div>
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
        <span>{resets}</span>
      </div>
      {w.sub_items.length > 0 && (
        <ul className="text-muted-foreground text-xs">
          {w.sub_items.map((s) => (
            <li key={s.label}>
              {s.label}: {formatCompact(s.used)}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const money = (usd: number | null | undefined) => {
  if (usd == null) return "-";
  return usd < 0 ? `-${formatCost(-usd)}` : formatCost(usd);
};

function Amount({ label, usd }: { label: string; usd: number }) {
  return (
    <div className="flex justify-between gap-4 text-sm">
      <span>{label}</span>
      <span className="tabular-nums">{money(usd)}</span>
    </div>
  );
}

/** The provider's bill next to the hub's estimate for the same period. */
function BilledPeriod({ period }: { period: Period }) {
  const { billed_usd: billed, hub_usd: hub } = period;
  return (
    <div className="space-y-2">
      <Amount label={t("Billed this month")} usd={billed} />
      {hub != null && (
        <>
          <Amount label={t("Through this hub (estimated)")} usd={hub} />
          <Amount label={t("Difference")} usd={billed - hub} />
          <p className="text-muted-foreground text-xs">
            {t(
              "A large difference means the account is also used outside this hub, or the hub's prices are off.",
            )}
          </p>
        </>
      )}
      {period.models.length > 0 && (
        <table className="w-full text-sm">
          <thead className="text-left text-muted-foreground text-xs">
            <tr>
              <th className="font-normal">{t("Model")}</th>
              <th className="text-right font-normal">{t("Billed")}</th>
              <th className="text-right font-normal">{t("Through hub")}</th>
            </tr>
          </thead>
          <tbody>
            {period.models.map((m) => (
              <tr key={m.model}>
                <td className="break-all font-mono text-xs">{m.model}</td>
                <td className="pl-2 text-right tabular-nums">
                  {money(m.billed_usd)}
                </td>
                <td className="pl-2 text-right tabular-nums">
                  {money(m.hub_usd)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

function BillingSection({ b }: { b: Billing }) {
  return (
    <section className="space-y-2">
      <h3 className="font-medium text-muted-foreground text-xs uppercase">
        {t("Provider's account")}
      </h3>
      {b.suspend_reason && (
        <p role="alert" className="text-destructive text-sm">
          {t("The provider suspended this account: {reason}", {
            reason: b.suspend_reason,
          })}
        </p>
      )}
      {b.balance_usd != null && (
        <Amount label={t("Balance left")} usd={b.balance_usd} />
      )}
      {b.spend_limit_usd != null && (
        <Amount label={t("Spending limit")} usd={b.spend_limit_usd} />
      )}
      {b.period && <BilledPeriod period={b.period} />}
      {b.missing_permission && (
        <p className="text-muted-foreground text-sm">
          {rich(
            "To see this month's cost per model, use a key that has the {permission} permission at the provider.",
            { permission: <code>{b.missing_permission}</code> },
          )}
        </p>
      )}
      {b.period_error && (
        <p role="alert" className="text-destructive text-sm">
          {t("Could not read this month's cost: {error}", {
            error: b.period_error,
          })}
        </p>
      )}
    </section>
  );
}

function ProviderCard({ p }: { p: ProviderUsage }) {
  const usage = p.model_usage;
  const hasProxyData =
    p.monthly_cost_usd != null ||
    (usage != null &&
      (usage.total_tokens > 0 || (usage.model_breakdown ?? []).length > 0));
  return (
    <Card size="sm" role="article" aria-label={p.provider}>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          {p.provider}
          {p.plan && p.status === "available" && (
            <Badge variant="secondary">{capitalize(p.plan)}</Badge>
          )}
          {p.status === "error" && (
            <Badge variant="destructive">{t("Error")}</Badge>
          )}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {p.status === "not_supported" && (
          <p className="text-muted-foreground text-sm">
            {t("No account usage API available for this provider.")}
          </p>
        )}
        {p.status === "error" && (
          <p role="alert" className="text-destructive text-sm">
            {t("Failed to fetch usage data: {error}", {
              error: p.error_message ?? t("no details"),
            })}
          </p>
        )}
        {p.status === "available" && (
          <>
            {p.billing && <BillingSection b={p.billing} />}
            {p.windows.length > 0 && (
              <section className="space-y-3">
                <h3 className="font-medium text-muted-foreground text-xs uppercase">
                  {t("Upstream API")}
                </h3>
                {p.windows.map((w) => (
                  <WindowRow key={w.label} w={w} />
                ))}
              </section>
            )}
            {hasProxyData && (
              <section className="space-y-2">
                <h3 className="font-medium text-muted-foreground text-xs uppercase">
                  {t("Proxy log (estimated)")}
                </h3>
                {p.monthly_cost_usd != null && (
                  <div className="flex justify-between gap-4 text-sm">
                    <span>{t("Monthly expenses (30d)")}</span>
                    <span className="tabular-nums">
                      {formatCost(p.monthly_cost_usd)}
                    </span>
                  </div>
                )}
                {usage && (
                  <>
                    <div className="flex justify-between gap-4 text-sm">
                      <span>{t("Model usage (24h)")}</span>
                      <span className="text-muted-foreground tabular-nums">
                        {t("{tokens} tokens, {calls} calls", {
                          tokens: formatCompact(usage.total_tokens),
                          calls: formatCompact(usage.total_calls),
                        })}
                      </span>
                    </div>
                    {(usage.model_breakdown ?? []).length > 0 && (
                      <table className="w-full text-sm">
                        <thead className="text-left text-muted-foreground text-xs">
                          <tr>
                            <th className="font-normal">{t("Model")}</th>
                            <th className="text-right font-normal">
                              {t("Tokens")}
                            </th>
                            <th className="text-right font-normal">
                              {t("Calls")}
                            </th>
                            <th className="text-right font-normal">
                              {t("Cost")}
                            </th>
                          </tr>
                        </thead>
                        <tbody>
                          {(usage.model_breakdown ?? []).map((m) => (
                            <tr key={m.model}>
                              <td className="font-mono text-xs">{m.model}</td>
                              <td className="text-right tabular-nums">
                                {formatCompact(m.tokens)}
                              </td>
                              <td className="text-right tabular-nums">
                                {formatCompact(m.calls)}
                              </td>
                              <td className="text-right tabular-nums">
                                {formatCost(m.cost_usd ?? 0)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                  </>
                )}
              </section>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}

export function BalancesScreen() {
  const { data, error, isPending, isFetching, refetch } = useAccountUsage();

  return (
    <div className="space-y-6">
      <PageHeader
        title={t("Balances & limits")}
        description={t(
          "What each provider account has left: its balance and plan limits.",
        )}
        actions={
          <>
            <p className="text-muted-foreground text-sm">
              {t("Auto-refreshes every {seconds}s", {
                seconds: ACCOUNT_REFRESH_MS / 1000,
              })}
            </p>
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
      <div className="grid gap-4 lg:grid-cols-2">
        {data?.providers.map((p) => (
          <ProviderCard key={p.provider} p={p} />
        ))}
      </div>
    </div>
  );
}
