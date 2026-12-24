import { Laptop, RefreshCw, SearchX, X } from "lucide-react";
import { type ReactNode, useMemo, useState } from "react";
import {
  type CollectedUsageFilter,
  useCollectedUsageSummary,
} from "@/api/queries";
import type { components } from "@/api/schema";
import { useMyId } from "@/auth/session";
import { FilterSelect } from "@/components/common/FilterSelect";
import { UserFilter, useUserFilter } from "@/components/common/UserFilter";
import { ErrorBanner } from "@/components/ErrorBanner";
import { ListEmpty } from "@/components/ListEmpty";
import { PageHeader } from "@/components/PageHeader";
import { PageSkeleton } from "@/components/PageSkeleton";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { t } from "@/i18n";
import {
  formatCompact,
  formatCost,
  formatNumber,
  startOfToday,
} from "@/lib/format";

type Summary = components["schemas"]["CollectedUsageSummaryResponse"];
type Total = Summary["total"];

const RANGES = ["Today", "7 days", "30 days", "90 days", "All time"] as const;
type Range = (typeof RANGES)[number];
const DAYS: Record<Exclude<Range, "All time">, number> = {
  Today: 1,
  "7 days": 7,
  "30 days": 30,
  "90 days": 90,
};

const TOOLS: Record<string, string> = {
  opencode: "OpenCode",
  claude_code: "Claude Code",
  codex: "Codex",
};
const toolName = (source: string) => TOOLS[source] ?? source;
const projectName = (project: string) => project || t("(no project)");
/** The end of a path tells projects apart; the start is the same for most. */
const projectTail = (project: string, parts: number) => {
  const names = project.split("/").filter(Boolean);
  return names.length > parts
    ? `…/${names.slice(-parts).join("/")}`
    : projectName(project);
};

/** Rows a long table shows before "Show all". */
const TOP = 10;

/** `[from, to]` in epoch ms: the last `days` local days, today included. */
function rangeWindow(
  range: Range,
  today: number,
): { from: number; to: number } {
  const start = new Date(today);
  const end = new Date(start);
  end.setDate(end.getDate() + 1);
  const to = end.getTime() - 1;
  if (range === "All time") return { from: 0, to };
  start.setDate(start.getDate() - (DAYS[range] - 1));
  return { from: start.getTime(), to };
}

const tokens = (t: Total) =>
  t.input_tokens +
  t.output_tokens +
  t.reasoning_tokens +
  t.cache_read_tokens +
  t.cache_write_tokens;

const share = (part: Total, whole: Total) =>
  whole.cost_usd > 0
    ? `${((part.cost_usd / whole.cost_usd) * 100).toFixed(1)}%`
    : "–";

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <Card size="sm">
      <CardHeader>
        <CardDescription>{label}</CardDescription>
        <CardTitle className="text-2xl tabular-nums">{value}</CardTitle>
      </CardHeader>
    </Card>
  );
}

function Figures({ row, whole }: { row: Total; whole: Total }) {
  const cells = [
    formatCost(row.cost_usd),
    share(row, whole),
    formatCompact(tokens(row)),
    formatNumber(row.messages),
    formatCompact(row.input_tokens),
    formatCompact(row.output_tokens + row.reasoning_tokens),
    formatCompact(row.cache_read_tokens),
    formatCompact(row.cache_write_tokens),
  ];
  return cells.map((value, i) => (
    // biome-ignore lint/suspicious/noArrayIndexKey: fixed columns
    <TableCell key={i} className="text-right tabular-nums">
      {value}
    </TableCell>
  ));
}

function UsageTable({
  title,
  keyLabel,
  total,
  action,
  children,
}: {
  title: string;
  keyLabel: string;
  total: Total;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <Table aria-label={title}>
          <TableHeader>
            <TableRow>
              <TableHead>{keyLabel}</TableHead>
              <TableHead className="text-right">{t("Cost")}</TableHead>
              <TableHead className="text-right">{t("% of cost")}</TableHead>
              <TableHead className="text-right">{t("Tokens")}</TableHead>
              <TableHead className="text-right">{t("Messages")}</TableHead>
              <TableHead className="text-right">{t("Input")}</TableHead>
              <TableHead className="text-right">{t("Output")}</TableHead>
              <TableHead className="text-right">{t("Cache read")}</TableHead>
              <TableHead className="text-right">{t("Cache write")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>{children}</TableBody>
          <TableFooter>
            <TableRow>
              <TableCell>{t("Total")}</TableCell>
              <Figures row={total} whole={total} />
            </TableRow>
          </TableFooter>
        </Table>
        {action}
      </CardContent>
    </Card>
  );
}

function MachineTable({ data }: { data: Summary }) {
  return (
    <UsageTable
      title={t("By machine")}
      keyLabel={t("Machine")}
      total={data.total}
    >
      {data.machines.flatMap(({ total, sources }) => [
        <TableRow key={total.key} className="font-medium">
          <TableCell>{total.key}</TableCell>
          <Figures row={total} whole={data.total} />
        </TableRow>,
        ...sources.map((s) => (
          <TableRow
            key={`${total.key}/${s.key}`}
            className="text-muted-foreground"
          >
            <TableCell className="pl-6">{toolName(s.key)}</TableCell>
            <Figures row={s} whole={data.total} />
          </TableRow>
        )),
      ])}
    </UsageTable>
  );
}

function TotalsTable({
  title,
  keyLabel,
  rows,
  total,
  format = (key) => key,
  titleOf = format,
}: {
  title: string;
  keyLabel: string;
  rows: Total[];
  total: Total;
  format?: (key: string) => string;
  /** Hover text, when `format` shortens the key. */
  titleOf?: (key: string) => string;
}) {
  const [all, setAll] = useState(false);
  return (
    <UsageTable
      title={title}
      keyLabel={keyLabel}
      total={total}
      action={
        rows.length > TOP && (
          <Button variant="ghost" size="sm" onClick={() => setAll(!all)}>
            {all ? t("Show less") : t("Show all {n}", { n: rows.length })}
          </Button>
        )
      }
    >
      {(all ? rows : rows.slice(0, TOP)).map((r) => (
        <TableRow key={r.key}>
          <TableCell
            className="max-w-80 truncate font-mono text-xs"
            title={titleOf(r.key)}
          >
            {format(r.key)}
          </TableCell>
          <Figures row={r} whole={total} />
        </TableRow>
      ))}
    </UsageTable>
  );
}

function Filters({
  options,
  value,
  onChange,
}: {
  options: Summary["options"];
  value: CollectedUsageFilter;
  onChange: (next: CollectedUsageFilter) => void;
}) {
  const active = Object.values(value).some((v) => v !== undefined);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <FilterSelect
        label={t("Machine")}
        allLabel={t("All machines")}
        value={value.machine}
        options={options.machines}
        onChange={(machine) => onChange({ ...value, machine })}
      />
      <FilterSelect
        label={t("Tool")}
        allLabel={t("All tools")}
        value={value.source}
        options={options.sources}
        format={toolName}
        onChange={(source) => onChange({ ...value, source })}
      />
      <FilterSelect
        label={t("Model")}
        allLabel={t("All models")}
        value={value.model}
        options={options.models}
        onChange={(model) => onChange({ ...value, model })}
      />
      <FilterSelect
        label={t("Project")}
        allLabel={t("All projects")}
        value={value.project}
        options={options.projects}
        format={projectName}
        shorten={(p) => projectTail(p, 2)}
        onChange={(project) => onChange({ ...value, project })}
      />
      {active && (
        <Button variant="ghost" size="sm" onClick={() => onChange({})}>
          <X aria-hidden />
          {t("Clear filters")}
        </Button>
      )}
    </div>
  );
}

/** What the signed-in user's own machines sent. */
export function MyLocalUsageScreen() {
  return <LocalUsage user={useMyId()} />;
}

/** What everyone's machines sent, or one user's. */
export function AllLocalUsageScreen() {
  return <LocalUsage user={useUserFilter()} everyone />;
}

function LocalUsage({
  user,
  everyone,
}: {
  user: number | undefined;
  everyone?: boolean;
}) {
  const [range, setRange] = useState<Range>("30 days");
  const [filter, setFilter] = useState<CollectedUsageFilter>({});
  const today = startOfToday();
  const { from, to } = useMemo(() => rangeWindow(range, today), [range, today]);
  const { data, error, isPending, isFetching, refetch } =
    useCollectedUsageSummary(from, to, { ...filter, user });
  const newestFirst = useMemo(() => [...(data?.daily ?? [])].reverse(), [data]);
  const filtered = Object.values(filter).some((v) => v !== undefined);

  return (
    <div className="space-y-6">
      <PageHeader
        title={t("Local usage")}
        description={t(
          "Usage of OpenCode, Claude Code and Codex on your machines, sent by llm-hub-collector and priced with the hub's pricing.",
        )}
        actions={
          <>
            {everyone && <UserFilter onChange={() => setFilter({})} />}
            <ToggleGroup
              type="single"
              variant="outline"
              size="sm"
              className="flex-wrap"
              aria-label={t("Range")}
              value={range}
              onValueChange={(r) => r && setRange(r as Range)}
            >
              {RANGES.map((r) => (
                <ToggleGroupItem key={r} value={r} aria-label={t(r)}>
                  {t(r)}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
            <Button
              variant="outline"
              size="icon-sm"
              onClick={() => void refetch()}
              disabled={isFetching}
              aria-label={t("Refresh")}
            >
              <RefreshCw
                aria-hidden
                className={isFetching ? "animate-spin" : ""}
              />
            </Button>
          </>
        }
      />

      {error && <ErrorBanner error={error} onRetry={() => void refetch()} />}
      {isPending && !error && <PageSkeleton />}

      {data && (filtered || data.options.machines.length > 0) && (
        <Filters options={data.options} value={filter} onChange={setFilter} />
      )}

      {data && data.daily.length === 0 && filtered && (
        <ListEmpty
          icon={SearchX}
          title={t("No usage matches these filters.")}
          description={t("Clear a filter or pick a longer range.")}
        />
      )}

      {data && data.daily.length === 0 && !filtered && (
        <ListEmpty
          icon={Laptop}
          title={t("No collected usage in this range.")}
          description={t(
            "Run llm-hub-collector on a machine with a key that holds usage.ingest (see docs/collector.md).",
          )}
        />
      )}

      {data && data.daily.length > 0 && (
        <>
          <section
            aria-label={t("Total")}
            className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4"
          >
            <Stat
              label={t("Total cost")}
              value={formatCost(data.total.cost_usd)}
            />
            <Stat
              label={t("Total tokens")}
              value={formatCompact(tokens(data.total))}
            />
            <Stat
              label={t("Messages")}
              value={formatNumber(data.total.messages)}
            />
            <Stat
              label={t("Machines")}
              value={formatNumber(data.machines.length)}
            />
          </section>
          <MachineTable data={data} />
          <TotalsTable
            title={t("By model")}
            keyLabel={t("Model")}
            rows={data.models}
            total={data.total}
          />
          <TotalsTable
            title={t("By project")}
            keyLabel={t("Project")}
            rows={data.projects}
            total={data.total}
            format={(p) => projectTail(p, 3)}
            titleOf={projectName}
          />
          <TotalsTable
            title={t("By day")}
            keyLabel={t("Day")}
            rows={newestFirst}
            total={data.total}
          />
        </>
      )}
    </div>
  );
}
