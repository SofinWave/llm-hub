import { Link } from "@tanstack/react-router";
import { ArrowRight, KeySquare, SquareTerminal } from "lucide-react";
import { useMemo } from "react";
import { useKeys, useRecentRequests, useUsageSummary } from "@/api/queries";
import { useCan, useMe } from "@/auth/session";
import { ErrorBanner } from "@/components/ErrorBanner";
import { PageHeader } from "@/components/PageHeader";
import { PageSkeleton } from "@/components/PageSkeleton";
import { SectionCard } from "@/components/SectionCard";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { t } from "@/i18n";
import {
  formatCompact,
  formatCost,
  formatDateTime,
  formatNumber,
  startOfToday,
} from "@/lib/format";
import { StatusBadge } from "./requests";
import { DailyChart, rangeWindow, Stat, sumUsage } from "./usage";

const LATEST = 5;

/** Where everyone starts: what they used, and what to do first. */
export function OverviewScreen() {
  const { data: me } = useMe();
  const canRead = useCan("usage.read");
  return (
    <div className="space-y-6">
      <PageHeader
        title={t("Overview")}
        description={t("Your own use of the hub in the last 30 days.")}
      />
      <GettingStarted />
      {canRead && me && <MyUsage userId={me.id} />}
    </div>
  );
}

/** For a user without a live key: nothing works before that. */
function GettingStarted() {
  const canManage = useCan("keys.manage");
  const { data: keys } = useKeys(canManage);
  const now = Date.now();
  const live = keys?.some(
    (k) =>
      k.revoked_at_ms == null &&
      (k.expires_at_ms == null || k.expires_at_ms > now),
  );
  if (!keys || live) return null;
  return (
    <SectionCard
      title={t("Get started")}
      description={t("Two steps, and your tool uses the hub's models.")}
    >
      <div className="flex flex-wrap gap-2">
        <Button asChild>
          <Link to="/keys">
            <KeySquare aria-hidden />
            {t("1. Create a key")}
          </Link>
        </Button>
        <Button asChild variant="outline">
          <Link to="/connect">
            <SquareTerminal aria-hidden />
            {t("2. Connect a tool")}
          </Link>
        </Button>
      </div>
    </SectionCard>
  );
}

function MyUsage({ userId }: { userId: number }) {
  const today = startOfToday();
  const { from, to } = useMemo(() => rangeWindow("30 days", today), [today]);
  const usage = useUsageSummary(from, to, { user: userId });
  const recent = useRecentRequests(LATEST, 0, { user: userId });
  const totals = sumUsage(usage.data?.daily ?? []);
  return (
    <>
      {usage.error && (
        <ErrorBanner error={usage.error} onRetry={() => void usage.refetch()} />
      )}
      {usage.isPending && !usage.error && <PageSkeleton rows={2} />}
      {usage.data && (
        <>
          <section className="grid gap-4 sm:grid-cols-3">
            <Stat label={t("Requests")} value={formatNumber(totals.requests)} />
            <Stat label={t("Tokens")} value={formatCompact(totals.tokens)} />
            <Stat label={t("Cost")} value={formatCost(totals.cost)} />
          </section>
          {usage.data.daily.length > 0 && (
            <SectionCard
              title={t("Daily cost")}
              action={<More to="/usage" label={t("Full usage")} />}
            >
              <DailyChart daily={usage.data.daily} />
            </SectionCard>
          )}
        </>
      )}
      <SectionCard
        title={t("Latest requests")}
        action={<More to="/requests" label={t("View all")} />}
      >
        {recent.error && (
          <ErrorBanner
            error={recent.error}
            onRetry={() => void recent.refetch()}
          />
        )}
        {recent.data?.items.length === 0 && (
          <p className="text-muted-foreground text-sm">
            {t("No requests yet")}
          </p>
        )}
        {recent.data && recent.data.items.length > 0 && (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("Started")}</TableHead>
                <TableHead>{t("Model")}</TableHead>
                <TableHead>{t("Status")}</TableHead>
                <TableHead className="text-right">{t("Cost")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {recent.data.items.map((item) => (
                <TableRow key={item.id}>
                  <TableCell className="whitespace-nowrap">
                    {formatDateTime(item.started_at_ms)}
                  </TableCell>
                  <TableCell className="max-w-64 truncate font-mono text-xs">
                    {item.model}
                  </TableCell>
                  <TableCell>
                    <StatusBadge status={item.status} />
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {item.cost_usd == null ? "-" : formatCost(item.cost_usd)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </SectionCard>
    </>
  );
}

function More({ to, label }: { to: "/usage" | "/requests"; label: string }) {
  return (
    <Button variant="ghost" size="sm" asChild>
      <Link to={to}>
        {label}
        <ArrowRight aria-hidden />
      </Link>
    </Button>
  );
}
