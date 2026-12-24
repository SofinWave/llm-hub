//! Postgres `McpStore`: tools turned off, and the call history.

use std::collections::BTreeSet;

use async_trait::async_trait;
use sqlx::PgPool;

use crate::application::errors::ProxyError;
use crate::application::ports::{McpCall, McpCallRecord, McpStore};

pub struct PgMcpStore {
    pool: PgPool,
}

impl PgMcpStore {
    pub fn new(pool: PgPool) -> Self {
        Self { pool }
    }
}

#[async_trait]
impl McpStore for PgMcpStore {
    async fn disabled_tools(&self) -> Result<BTreeSet<String>, ProxyError> {
        let names = sqlx::query_scalar!("SELECT name FROM mcp_disabled_tools")
            .fetch_all(&self.pool)
            .await?;
        Ok(names.into_iter().collect())
    }

    async fn set_tool_enabled(&self, name: &str, enabled: bool) -> Result<(), ProxyError> {
        if enabled {
            sqlx::query!("DELETE FROM mcp_disabled_tools WHERE name = $1", name)
                .execute(&self.pool)
                .await?;
        } else {
            sqlx::query!(
                "INSERT INTO mcp_disabled_tools (name) VALUES ($1) ON CONFLICT DO NOTHING",
                name
            )
            .execute(&self.pool)
            .await?;
        }
        Ok(())
    }

    async fn record_call(&self, call: McpCall) -> Result<(), ProxyError> {
        sqlx::query!(
            "INSERT INTO mcp_calls (user_id, api_key_id, tool, error, duration_ms)
             VALUES ($1, $2, $3, $4, $5)",
            call.user_id,
            call.api_key_id,
            call.tool,
            call.error,
            call.duration_ms
        )
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    async fn recent_calls(
        &self,
        user_id: Option<i64>,
        limit: i64,
    ) -> Result<Vec<McpCallRecord>, ProxyError> {
        let rows = sqlx::query!(
            r#"SELECT c.id, u.username AS "username?", k.name AS "key_name?", c.tool, c.error,
                      c.duration_ms, c.called_at
               FROM mcp_calls c
               LEFT JOIN users u ON u.id = c.user_id
               LEFT JOIN api_keys k ON k.id = c.api_key_id
               WHERE $1::bigint IS NULL OR c.user_id = $1
               ORDER BY c.called_at DESC, c.id DESC
               LIMIT $2"#,
            user_id,
            limit
        )
        .fetch_all(&self.pool)
        .await?;
        Ok(rows
            .into_iter()
            .map(|r| McpCallRecord {
                id: r.id,
                username: r.username,
                key_name: r.key_name,
                tool: r.tool,
                error: r.error,
                duration_ms: r.duration_ms,
                called_at_ms: r.called_at.timestamp_millis(),
            })
            .collect())
    }
}
