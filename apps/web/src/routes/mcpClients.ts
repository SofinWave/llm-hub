/** Stands in for the key, which the hub never shows again. */
export const KEY_PLACEHOLDER = "sk-hub-YOUR-KEY";

const pretty = (v: unknown) => JSON.stringify(v, null, 2);

/** How each MCP client is told about the hub. */
export const MCP_CLIENTS = [
  {
    id: "claude-code",
    label: "Claude Code",
    config: (url: string) =>
      `claude mcp add --transport http llm-hub ${url} --header "Authorization: Bearer ${KEY_PLACEHOLDER}"`,
  },
  {
    id: "claude-desktop",
    label: "Claude Desktop",
    config: (url: string) =>
      pretty({
        mcpServers: {
          "llm-hub": {
            command: "npx",
            args: [
              "-y",
              "mcp-remote",
              url,
              "--header",
              `Authorization: Bearer ${KEY_PLACEHOLDER}`,
            ],
          },
        },
      }),
  },
  {
    id: "cursor",
    label: "Cursor",
    config: (url: string) =>
      pretty({
        mcpServers: {
          "llm-hub": {
            url,
            headers: { Authorization: `Bearer ${KEY_PLACEHOLDER}` },
          },
        },
      }),
  },
] as const;

export type McpClientId = (typeof MCP_CLIENTS)[number]["id"];
