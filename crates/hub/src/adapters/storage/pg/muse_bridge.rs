//! Postgres storage for `muse_bridge` settings (tokens and job timeout).

use async_trait::async_trait;
use base64::Engine;
use sqlx::PgPool;

use crate::application::errors::ProxyError;
use crate::application::ports::MuseBridgeSettings;
use crate::application::ports::muse_bridge::{
    DEFAULT_JOB_TIMEOUT_SECS, MAX_JOB_TIMEOUT_SECS, MIN_JOB_TIMEOUT_SECS,
};

const BRIDGE_TOKEN: &str = "bridge_token";
const MCP_TOKEN: &str = "mcp_token";
const JOB_TIMEOUT: &str = "job_timeout_secs";

/// 32 random bytes (two v4 UUIDs), base64url without padding.
pub fn new_token() -> String {
    let mut bytes = Vec::with_capacity(32);
    bytes.extend_from_slice(uuid::Uuid::new_v4().as_bytes());
    bytes.extend_from_slice(uuid::Uuid::new_v4().as_bytes());
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes)
}

pub struct PgMuseBridgeStore {
    pool: PgPool,
}

impl PgMuseBridgeStore {
    pub fn new(pool: PgPool) -> Self {
        Self { pool }
    }

    async fn get(&self, key: &str) -> Result<Option<String>, ProxyError> {
        let v = sqlx::query_scalar!("SELECT value FROM muse_bridge WHERE key = $1", key)
            .fetch_optional(&self.pool)
            .await?;
        Ok(v)
    }

    async fn set(&self, key: &str, value: &str) -> Result<(), ProxyError> {
        sqlx::query!(
            "INSERT INTO muse_bridge (key, value) VALUES ($1, $2)
             ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value",
            key,
            value
        )
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    /// Returns the stored token, creating it once if absent. `DO NOTHING`
    /// keeps two concurrent first callers from ending up with different tokens.
    async fn token(&self, key: &str) -> Result<String, ProxyError> {
        if let Some(t) = self.get(key).await? {
            return Ok(t);
        }
        sqlx::query!(
            "INSERT INTO muse_bridge (key, value) VALUES ($1, $2)
             ON CONFLICT (key) DO NOTHING",
            key,
            new_token()
        )
        .execute(&self.pool)
        .await?;
        Ok(self.get(key).await?.unwrap_or_default())
    }
}

#[async_trait]
impl MuseBridgeSettings for PgMuseBridgeStore {
    async fn bridge_token(&self) -> Result<String, ProxyError> {
        self.token(BRIDGE_TOKEN).await
    }

    async fn mcp_token(&self) -> Result<String, ProxyError> {
        self.token(MCP_TOKEN).await
    }

    async fn rotate_tokens(&self) -> Result<(), ProxyError> {
        self.set(BRIDGE_TOKEN, &new_token()).await?;
        self.set(MCP_TOKEN, &new_token()).await
    }

    async fn job_timeout_secs(&self) -> Result<u64, ProxyError> {
        Ok(self
            .get(JOB_TIMEOUT)
            .await?
            .and_then(|v| v.parse().ok())
            .unwrap_or(DEFAULT_JOB_TIMEOUT_SECS))
    }

    async fn set_job_timeout_secs(&self, secs: u64) -> Result<(), ProxyError> {
        if !(MIN_JOB_TIMEOUT_SECS..=MAX_JOB_TIMEOUT_SECS).contains(&secs) {
            return Err(ProxyError::BadRequest(format!(
                "job timeout must be between {MIN_JOB_TIMEOUT_SECS} and {MAX_JOB_TIMEOUT_SECS} seconds"
            )));
        }
        self.set(JOB_TIMEOUT, &secs.to_string()).await
    }
}
