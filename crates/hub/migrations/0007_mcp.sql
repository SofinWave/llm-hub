-- MCP tools an admin turned off (a tool not listed here is on), and what
-- MCP clients called. Arguments are not kept: they hold people's prompts.
CREATE TABLE mcp_disabled_tools (
    name  text PRIMARY KEY
);

CREATE TABLE mcp_calls (
    id           bigserial PRIMARY KEY,
    user_id      bigint REFERENCES users (id) ON DELETE SET NULL,
    api_key_id   bigint REFERENCES api_keys (id) ON DELETE SET NULL,
    tool         text NOT NULL,
    error        text,
    duration_ms  bigint NOT NULL,
    called_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX mcp_calls_called_at ON mcp_calls (called_at DESC);
CREATE INDEX mcp_calls_user_called ON mcp_calls (user_id, called_at DESC);
