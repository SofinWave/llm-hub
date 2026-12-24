import { t } from "@/i18n";

export const INVOKE_PREFIX = "llm.invoke:";

const DESCRIPTIONS: Record<string, string> = {
  "llm.invoke:*": t("Call every model through /v1."),
  "usage.ingest": t("Send usage from the collector to the hub."),
  "usage.read": t("See status, requests and usage, limited to their own."),
  "usage.read_all": t(
    "See everyone's requests and usage, provider accounts and quota status.",
  ),
  "credentials.read": t("See credentials, models, quota and proxy settings."),
  "credentials.write": t("Add, edit, test, sign in and delete credentials."),
  "models.read": t("Reserved: nothing needs it yet."),
  "models.write": t("Edit the model list."),
  "settings.write": t("Edit proxy settings and quota."),
  "extension.connect": t("Connect a browser with the LLM Hub extension."),
  "mcp.use": t("Use the hub's tools from AI apps over MCP."),
  "keys.manage": t("Create and revoke virtual keys."),
  "users.manage": t("Manage users, roles and their permissions."),
};

/** What holding the permission allows, or undefined for one we don't know. */
export function describePermission(name: string): string | undefined {
  if (DESCRIPTIONS[name]) return DESCRIPTIONS[name];
  return name.startsWith(INVOKE_PREFIX)
    ? t("Call models matching {glob} through /v1.", {
        glob: name.slice(INVOKE_PREFIX.length),
      })
    : undefined;
}
