import { useState } from "react";
import { CopyButton } from "@/components/CopyButton";
import { ChoiceGroup } from "@/components/common/ChoiceGroup";
import { KeysLink } from "@/components/KeysLink";
import { PageHeader } from "@/components/PageHeader";
import { SectionCard } from "@/components/SectionCard";
import { rich, t } from "@/i18n";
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
      <div className="flex items-start gap-2">
        <figure
          aria-label={t("Config for {app}", { app: client.label })}
          className="m-0 min-w-0 flex-1"
        >
          <pre className="overflow-x-auto rounded-md bg-muted p-3 text-xs">
            {config}
          </pre>
        </figure>
        <CopyButton
          value={config}
          label={t("Copy config for {app}", { app: client.label })}
        />
      </div>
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

export function McpScreen() {
  return (
    <div className="space-y-6">
      <PageHeader
        title={t("MCP")}
        description={t(
          "Let AI apps such as Claude and Cursor use the hub's tools.",
        )}
      />
      <ConnectSection />
    </div>
  );
}
