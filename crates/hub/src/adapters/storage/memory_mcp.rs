//! In-memory `McpStore` double for tests.

use std::collections::BTreeSet;

use async_trait::async_trait;
use parking_lot::Mutex;

use crate::application::errors::ProxyError;
use crate::application::ports::{McpCall, McpCallRecord, McpStore};

#[derive(Default)]
pub struct InMemoryMcpStore {
    disabled: Mutex<BTreeSet<String>>,
    calls: Mutex<Vec<McpCall>>,
}

#[async_trait]
impl McpStore for InMemoryMcpStore {
    async fn disabled_tools(&self) -> Result<BTreeSet<String>, ProxyError> {
        Ok(self.disabled.lock().clone())
    }

    async fn set_tool_enabled(&self, name: &str, enabled: bool) -> Result<(), ProxyError> {
        let mut disabled = self.disabled.lock();
        if enabled {
            disabled.remove(name);
        } else {
            disabled.insert(name.to_string());
        }
        Ok(())
    }

    async fn record_call(&self, call: McpCall) -> Result<(), ProxyError> {
        self.calls.lock().push(call);
        Ok(())
    }

    async fn recent_calls(
        &self,
        user_id: Option<i64>,
        limit: i64,
    ) -> Result<Vec<McpCallRecord>, ProxyError> {
        Ok(self
            .calls
            .lock()
            .iter()
            .enumerate()
            .rev()
            .filter(|(_, c)| user_id.is_none_or(|u| u == c.user_id))
            .take(limit as usize)
            .map(|(i, c)| McpCallRecord {
                id: i as i64,
                username: Some(format!("user-{}", c.user_id)),
                key_name: None,
                tool: c.tool.clone(),
                error: c.error.clone(),
                duration_ms: c.duration_ms,
                called_at_ms: i as i64,
            })
            .collect())
    }
}
