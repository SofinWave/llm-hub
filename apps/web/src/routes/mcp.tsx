import { useState } from "react";
import { useMcpCalls, useMcpTools, useSetMcpTool } from "@/api/queries";
import { useMyId } from "@/auth/session";
import { ChoiceGroup } from "@/components/common/ChoiceGroup";
import { CopyBlock } from "@/components/common/CopyBlock";
import { ErrorBanner } from "@/components/ErrorBanner";
import { KeysLink } from "@/components/KeysLink";
import { PageHeader } from "@/components/PageHeader";
import { SectionCard } from "@/components/SectionCard";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { rich, t } from "@/i18n";
import { formatDateTime } from "@/lib/format";
import { KEY_PLACEHOLDER, MCP_CLIENTS, type McpClientId } from "./mcpClients";

const WHERE: Record<McpClientId, string> = {
  "claude-code": t("Run this in a terminal."),
  "claude-desktop": t(
    "Add this to claude_desktop_config.json (Settings → Developer → Edit Config), then restart Claude Desktop. Needs Node.js for npx.",
  ),
  cursor: t("Add this to ~/.cursor/mcp.json."),
};

function ConnectSection() {
  const url = `${window.location.origin}/mcp`;
  const [id, setId] = useState<McpClientId>("claude-code");
  const client = MCP_CLIENTS.find((c) => c.id === id) ?? MCP_CLIENTS[0];
  const config = client.config(url);
  return (
    <SectionCard
      title={t("Connect an app")}
      description={rich("Apps connect to {url} with a key.", {
        url: <code>{url}</code>,
      })}
      action={<KeysLink />}
    >
      <ChoiceGroup
        label={t("App")}
        options={MCP_CLIENTS.map((c) => ({ value: c.id, label: c.label }))}
        value={id}
        onChange={setId}
      />
      <p className="text-sm">{WHERE[id]}</p>
      <CopyBlock
        label={t("Config for {app}", { app: client.label })}
        value={config}
      />
      <p className="text-muted-foreground text-sm">
        {rich(
          "Replace {placeholder} with a key that has the {permission} permission. Tools act for the key's owner, in the owner's browser.",
          {
            placeholder: <code>{KEY_PLACEHOLDER}</code>,
            permission: <code>mcp.use</code>,
          },
        )}
      </p>
    </SectionCard>
  );
}

/** Tools this UI knows by name; others show the title the hub gives. */
const TOOL_TITLES: Record<string, string> = {
  muse_generate_video: t("Make a video with Muse"),
  muse_get_video: t("Wait for a video"),
  muse_list_videos: t("List recent videos"),
  muse_cancel_video: t("Cancel a video"),
  muse_bridge_status: t("Check the browser connection"),
};

export function ToolsSection({ editable }: { editable?: boolean }) {
  const tools = useMcpTools();
  const set = useSetMcpTool();
  return (
    <SectionCard
      title={t("Tools")}
      description={
        editable
          ? t(
              "What connected apps may use. Turning a tool off applies to everyone at once.",
            )
          : t("What connected apps may use.")
      }
    >
      {tools.error && (
        <ErrorBanner error={tools.error} onRetry={() => void tools.refetch()} />
      )}
      {set.error && <ErrorBanner error={set.error} title={t("Not saved")} />}
      <ul className="divide-y">
        {tools.data?.tools.map((tool) => {
          const title = TOOL_TITLES[tool.name] ?? tool.title;
          return (
            <li
              key={tool.name}
              className="flex items-center justify-between gap-4 py-2"
            >
              <div className="min-w-0">
                <p className="text-sm">{title}</p>
                <code className="text-muted-foreground text-xs">
                  {tool.name}
                </code>
              </div>
              {editable ? (
                <Switch
                  aria-label={title}
                  checked={tool.enabled}
                  disabled={set.isPending}
                  onCheckedChange={(enabled) =>
                    set.mutate({ name: tool.name, enabled })
                  }
                />
              ) : (
                <Badge variant={tool.enabled ? "secondary" : "outline"}>
                  {tool.enabled ? t("On") : t("Off")}
                </Badge>
              )}
            </li>
          );
        })}
      </ul>
    </SectionCard>
  );
}

/** The calls of `user`, or without one of everyone. */
export function CallsSection({ user }: { user?: number }) {
  const calls = useMcpCalls(user);
  const everyone = user === undefined;
  return (
    <SectionCard
      title={t("Recent calls")}
      description={t(
        "The 50 latest. What the app sent, such as a prompt, is not kept.",
      )}
    >
      {calls.error && (
        <ErrorBanner error={calls.error} onRetry={() => void calls.refetch()} />
      )}
      {calls.data?.calls.length === 0 && (
        <p className="text-muted-foreground text-sm">{t("No calls yet.")}</p>
      )}
      {calls.data && calls.data.calls.length > 0 && (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("Time")}</TableHead>
              <TableHead>{t("Tool")}</TableHead>
              {everyone && <TableHead>{t("User")}</TableHead>}
              <TableHead>{t("Key")}</TableHead>
              <TableHead>{t("Result")}</TableHead>
              <TableHead className="text-right">{t("Duration")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {calls.data.calls.map((c) => (
              <TableRow key={c.id}>
                <TableCell className="whitespace-nowrap">
                  {formatDateTime(c.called_at_ms)}
                </TableCell>
                <TableCell className="font-mono text-xs">{c.tool}</TableCell>
                {everyone && <TableCell>{c.username ?? "-"}</TableCell>}
                <TableCell>{c.key_name ?? "-"}</TableCell>
                <TableCell className="min-w-56 max-w-sm whitespace-normal">
                  {c.error == null ? (
                    <Badge variant="secondary">{t("OK")}</Badge>
                  ) : (
                    <>
                      <Badge variant="destructive">{t("Failed")}</Badge>
                      <p className="mt-1 text-muted-foreground text-xs">
                        {c.error}
                      </p>
                    </>
                  )}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {(c.duration_ms / 1000).toFixed(1)}s
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </SectionCard>
  );
}

export function McpScreen() {
  const me = useMyId();
  return (
    <div className="space-y-6">
      <PageHeader
        title={t("MCP")}
        description={t(
          "Let AI apps such as Claude and Cursor use the hub's tools.",
        )}
      />
      <ConnectSection />
      <ToolsSection />
      <CallsSection user={me} />
    </div>
  );
}
