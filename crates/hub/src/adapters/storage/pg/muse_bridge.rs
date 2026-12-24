//! Postgres storage for `muse_bridge` settings (the job timeout).

use async_trait::async_trait;
use sqlx::PgPool;

use crate::application::errors::ProxyError;
use crate::application::ports::MuseBridgeSettings;
use crate::application::ports::muse_bridge::{
    DEFAULT_JOB_TIMEOUT_SECS, MAX_JOB_TIMEOUT_SECS, MIN_JOB_TIMEOUT_SECS,
};

const JOB_TIMEOUT: &str = "job_timeout_secs";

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
}

#[async_trait]
impl MuseBridgeSettings for PgMuseBridgeStore {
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
