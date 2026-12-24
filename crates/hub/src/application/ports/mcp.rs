//! Port for what the hub remembers about its MCP endpoint.

use std::collections::BTreeSet;

use async_trait::async_trait;

use crate::application::errors::ProxyError;

/// One finished tool call.
#[derive(Debug, Clone, PartialEq)]
pub struct McpCall {
    pub user_id: i64,
    pub api_key_id: Option<i64>,
    pub tool: String,
    /// Why it failed; `None` when it worked.
    pub error: Option<String>,
    pub duration_ms: i64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct McpCallRecord {
    pub id: i64,
    pub username: Option<String>,
    pub key_name: Option<String>,
    pub tool: String,
    pub error: Option<String>,
    pub duration_ms: i64,
    pub called_at_ms: i64,
}

#[async_trait]
pub trait McpStore: Send + Sync {
    /// Names of the tools that are turned off.
    async fn disabled_tools(&self) -> Result<BTreeSet<String>, ProxyError>;
    async fn set_tool_enabled(&self, name: &str, enabled: bool) -> Result<(), ProxyError>;
    async fn record_call(&self, call: McpCall) -> Result<(), ProxyError>;
    /// Newest first; everyone's when `user_id` is `None`.
    async fn recent_calls(
        &self,
        user_id: Option<i64>,
        limit: i64,
    ) -> Result<Vec<McpCallRecord>, ProxyError>;
}
