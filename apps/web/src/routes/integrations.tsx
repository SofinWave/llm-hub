import { useExtension } from "@/api/queries";
import { useCan } from "@/auth/session";
import { ErrorBanner } from "@/components/ErrorBanner";
import { PageHeader } from "@/components/PageHeader";
import { PageSkeleton } from "@/components/PageSkeleton";
import { SectionCard } from "@/components/SectionCard";
import { t } from "@/i18n";
import { TimeoutForm } from "./extension";
import { CallsSection, ToolsSection } from "./mcp";

/** What the extension and MCP may do, for everyone at once. */
export function IntegrationsScreen() {
  const extension = useCan("extension.connect");
  const mcp = useCan("mcp.use");
  const everyone = useCan("usage.read_all");
  return (
    <div className="space-y-6">
      <PageHeader
        title={t("Extension & MCP")}
        description={t("Settings that apply to everyone who uses them.")}
      />
      {extension && <MuseVideoSettings />}
      {mcp && <ToolsSection editable />}
      {mcp && everyone && <CallsSection />}
    </div>
  );
}

function MuseVideoSettings() {
  const { data, error, refetch } = useExtension();
  return (
    <SectionCard title={t("Muse video")}>
      {data ? (
        <TimeoutForm info={data.muse_video} />
      ) : error ? (
        <ErrorBanner error={error} onRetry={() => void refetch()} />
      ) : (
        <PageSkeleton rows={1} />
      )}
    </SectionCard>
  );
}
