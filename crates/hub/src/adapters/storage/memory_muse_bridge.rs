//! In-memory `MuseBridgeSettings` double for tests.

use std::collections::HashMap;

use async_trait::async_trait;
use parking_lot::Mutex;

use crate::adapters::storage::pg::muse_bridge::new_token;
use crate::application::errors::ProxyError;
use crate::application::ports::MuseBridgeSettings;
use crate::application::ports::muse_bridge::{
    DEFAULT_JOB_TIMEOUT_SECS, MAX_JOB_TIMEOUT_SECS, MIN_JOB_TIMEOUT_SECS,
};

const BRIDGE_TOKEN: &str = "bridge_token";
const MCP_TOKEN: &str = "mcp_token";
const JOB_TIMEOUT: &str = "job_timeout_secs";

#[derive(Default)]
pub struct InMemoryMuseBridgeStore {
    values: Mutex<HashMap<String, String>>,
}

impl InMemoryMuseBridgeStore {
    pub fn new() -> Self {
        Self::default()
    }

    fn token(&self, key: &str) -> String {
        let mut map = self.values.lock();
        map.entry(key.to_string()).or_insert_with(new_token).clone()
    }
}

#[async_trait]
impl MuseBridgeSettings for InMemoryMuseBridgeStore {
    async fn bridge_token(&self) -> Result<String, ProxyError> {
        Ok(self.token(BRIDGE_TOKEN))
    }

    async fn mcp_token(&self) -> Result<String, ProxyError> {
        Ok(self.token(MCP_TOKEN))
    }

    async fn rotate_tokens(&self) -> Result<(), ProxyError> {
        let mut map = self.values.lock();
        map.insert(BRIDGE_TOKEN.to_string(), new_token());
        map.insert(MCP_TOKEN.to_string(), new_token());
        Ok(())
    }

    async fn job_timeout_secs(&self) -> Result<u64, ProxyError> {
        Ok(self
            .values
            .lock()
            .get(JOB_TIMEOUT)
            .and_then(|v| v.parse().ok())
            .unwrap_or(DEFAULT_JOB_TIMEOUT_SECS))
    }

    async fn set_job_timeout_secs(&self, secs: u64) -> Result<(), ProxyError> {
        if !(MIN_JOB_TIMEOUT_SECS..=MAX_JOB_TIMEOUT_SECS).contains(&secs) {
            return Err(ProxyError::BadRequest(format!(
                "job timeout must be between {MIN_JOB_TIMEOUT_SECS} and {MAX_JOB_TIMEOUT_SECS} seconds"
            )));
        }
        self.values
            .lock()
            .insert(JOB_TIMEOUT.to_string(), secs.to_string());
        Ok(())
    }
}
