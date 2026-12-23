import { useMutation } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { RefreshCw } from "lucide-react";
import { useId } from "react";
import { ErrorBanner } from "@/components/ErrorBanner";
import { PageHeader } from "@/components/PageHeader";
import { SectionCard } from "@/components/SectionCard";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { t } from "@/i18n";
import { formatDateTime, formatNumber } from "@/lib/format";
import {
  type CollectorStatus,
  type SourceId,
  type SyncReport,
  setSchedule,
  syncNow,
} from "./api";
import { useRefresh } from "./status";
import { WithStatus } from "./WithStatus";

const SOURCE_NAMES: Record<SourceId, string> = {
  opencode: "OpenCode",
  claude_code: "Claude Code",
  codex: "Codex",
};

export function StatusPage() {
  return (
    <>
      <PageHeader
        title={t("Status")}
        description={t(
          "Sends the usage of OpenCode, Claude Code and Codex on this machine to your hub. No prompt or response text is sent.",
        )}
      />
      <WithStatus>
        {(status) => (
          <>
            {!status.config && (
              <SectionCard
                title={t("Not connected")}
                description={t("Add your hub and key to start sending usage.")}
              >
                <Button asChild>
                  <Link to="/settings">{t("Connect to a hub")}</Link>
                </Button>
              </SectionCard>
            )}
            <Sources status={status} />
            <Schedule status={status} />
          </>
        )}
      </WithStatus>
    </>
  );
}

function Sources({ status }: { status: CollectorStatus }) {
  const refresh = useRefresh();
  // Also after a failure: batches before it were sent.
  const sync = useMutation({ mutationFn: syncNow, onSettled: refresh });
  return (
    <SectionCard
      title={t("Sources")}
      description={t("Where this machine's usage is read from.")}
      action={
        <Button
          type="button"
          variant="outline"
          disabled={!status.config || sync.isPending}
          onClick={() => sync.mutate()}
        >
          <RefreshCw
            aria-hidden
            className={sync.isPending ? "animate-spin" : undefined}
          />
          {sync.isPending ? t("Syncing…") : t("Sync now")}
        </Button>
      }
    >
      {sync.error && (
        <ErrorBanner title={t("Sync failed")} error={sync.error} />
      )}
      <ul className="divide-y" aria-live="polite">
        {status.sources.map((s) => (
          <li key={s.source} className="space-y-1 py-3 first:pt-0 last:pb-0">
            <div className="flex flex-wrap items-baseline justify-between gap-x-4">
              <span className="font-medium">{SOURCE_NAMES[s.source]}</span>
              <span className="text-muted-foreground text-xs">
                {!s.found
                  ? t("Not found on this machine")
                  : s.last_sent_ms === null
                    ? t("Nothing sent yet")
                    : t("Newest usage sent: {time}", {
                        time: formatDateTime(s.last_sent_ms),
                      })}
              </span>
            </div>
            <p className="break-all font-mono text-muted-foreground text-xs">
              {s.path}
            </p>
            {s.found && (
              <Result report={sync.data?.find((r) => r.source === s.source)} />
            )}
          </li>
        ))}
      </ul>
    </SectionCard>
  );
}

function Result({ report }: { report?: SyncReport }) {
  if (!report) return null;
  const count = formatNumber(report.sent);
  return report.error ? (
    <p className="text-destructive text-sm">
      {t("{count} rows sent, then stopped: {error}", {
        count,
        error: report.error,
      })}
    </p>
  ) : (
    <p className="text-sm text-success">{t("{count} rows sent", { count })}</p>
  );
}

function Schedule({ status }: { status: CollectorStatus }) {
  const id = useId();
  const refresh = useRefresh();
  const change = useMutation({ mutationFn: setSchedule, onSettled: refresh });
  return (
    <SectionCard
      title={t("Automatic sync")}
      description={t(
        "Runs every 15 minutes in the background, also when this page is closed.",
      )}
    >
      {change.error && (
        <ErrorBanner title={t("Schedule not changed")} error={change.error} />
      )}
      <div className="flex items-center gap-3">
        <Switch
          id={id}
          checked={change.isPending ? change.variables : status.scheduled}
          disabled={change.isPending || (!status.config && !status.scheduled)}
          onCheckedChange={(enabled) => change.mutate(enabled)}
        />
        <Label htmlFor={id}>{t("Sync every 15 minutes")}</Label>
      </div>
    </SectionCard>
  );
}
