//! `LiveProvider` — a `Provider` whose inner implementation can be swapped
//! at runtime. Used to hot-reload the routing table when config changes via
//! the admin API, without restarting the daemon.
//!
//! Reads (forward, parse_*) take a read lock and clone the `Arc<dyn Provider>`
//! out before doing any work, so a concurrent `swap()` doesn't block in-flight
//! requests. Writes (`swap`) are rare (admin PUT, OAuth complete) and quick.

use super::builder::{BuildError, build_from_config};
use crate::application::config_gate::ConfigGate;
use crate::application::errors::ProxyError;
use crate::application::ports::{
    FormatSupport, Provider, QuotaPort, QuotaSeedRow, RequestLogReadPort, RouteMatch,
    UpstreamResponse, UsageParser,
};
use crate::config::{Config, QuotaRule};
use crate::domain::UsageRecord;
use crate::domain::quota::QuotaConfig;
use async_trait::async_trait;
use axum::http::HeaderMap;
use bytes::Bytes;
use parking_lot::RwLock;
use std::sync::Arc;

/// Quota rules with the past requests their counters start from.
pub struct PreparedQuota {
    rules: Vec<QuotaConfig>,
    history: Vec<QuotaSeedRow>,
}

pub struct LiveProvider {
    inner: RwLock<Arc<dyn Provider>>,
    quota: Arc<dyn QuotaPort>,
    request_log: Option<Arc<dyn RequestLogReadPort>>,
    /// Every config writer reloads this provider, so it carries the gate
    /// that serializes them.
    config_gate: ConfigGate,
}

impl LiveProvider {
    pub fn new(initial: Arc<dyn Provider>, quota: Arc<dyn QuotaPort>) -> Self {
        Self {
            inner: RwLock::new(initial),
            quota,
            request_log: None,
            config_gate: ConfigGate::new(),
        }
    }

    /// Where new quota rules find what was already used.
    pub fn with_request_log(mut self, log: Arc<dyn RequestLogReadPort>) -> Self {
        self.request_log = Some(log);
        self
    }

    /// Everything about new quota rules that can fail, so a config writer can
    /// do it before it saves.
    pub async fn prepare_quota(&self, rules: &[QuotaRule]) -> Result<PreparedQuota, ProxyError> {
        let rules = rules
            .iter()
            .map(|r| r.to_domain())
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| ProxyError::BadRequest(e.to_string()))?;
        let longest = rules.iter().map(|r| r.window.duration_ms()).max();
        let history = match (&self.request_log, longest) {
            (Some(log), Some(ms)) => {
                let now_ms = chrono::Utc::now().timestamp_millis();
                log.quota_seed(now_ms.saturating_sub_unsigned(ms)).await?
            }
            _ => vec![],
        };
        Ok(PreparedQuota { rules, history })
    }

    pub fn set_quota(&self, quota: PreparedQuota) {
        self.quota.set_rules(quota.rules, &quota.history);
    }

    /// Replace the active provider with `new`. Subsequent requests use it.
    pub fn swap(&self, new: Arc<dyn Provider>) {
        let mut g = self.inner.write();
        *g = new;
    }

    /// Build a fresh provider tree from `cfg` and atomically swap it in,
    /// reusing the same quota handle so in-memory counters survive hot-reload.
    pub fn reload(&self, cfg: &Config, http: reqwest::Client) -> Result<(), BuildError> {
        let new = build_from_config(cfg, http, self.quota.clone())?;
        self.swap(new);
        Ok(())
    }

    /// The gate every config writer holds across read → save → reload.
    pub fn config_gate(&self) -> &ConfigGate {
        &self.config_gate
    }

    fn current(&self) -> Arc<dyn Provider> {
        self.inner.read().clone()
    }
}

// Delegates to the inner provider — translation triggers per-entry inside
// messages_protocol after routing has picked a leaf provider.
#[async_trait]
impl Provider for LiveProvider {
    fn name(&self) -> &str {
        // Static name — same Phase 1 limitation: per-request leaf provider
        // lives in the routing table, not visible from this trait.
        "router"
    }

    fn supported_formats(&self) -> FormatSupport {
        self.current().supported_formats()
    }

    fn find_route(&self, model: &str) -> Option<RouteMatch> {
        self.current().find_route(model)
    }

    fn pricing_prefix(&self, credential: &str) -> Option<&'static str> {
        self.current().pricing_prefix(credential)
    }

    fn parse_model(&self, body: &[u8]) -> Result<String, String> {
        self.current().parse_model(body)
    }

    fn parse_model_and_stream(&self, body: &[u8]) -> Result<(String, bool), String> {
        self.current().parse_model_and_stream(body)
    }

    fn usage_parser(&self) -> Box<dyn UsageParser> {
        self.current().usage_parser()
    }

    fn parse_usage_json(&self, body: &[u8]) -> Result<UsageRecord, String> {
        self.current().parse_usage_json(body)
    }

    fn usage_parser_openai(&self) -> Box<dyn UsageParser> {
        self.current().usage_parser_openai()
    }

    fn parse_usage_json_openai(&self, body: &[u8]) -> Result<UsageRecord, String> {
        self.current().parse_usage_json_openai(body)
    }

    async fn forward(
        &self,
        path: &str,
        headers: &HeaderMap,
        body: Bytes,
        streaming: bool,
    ) -> Result<UpstreamResponse, ProxyError> {
        let cur = self.current();
        cur.forward(path, headers, body, streaming).await
    }

    async fn forward_openai(
        &self,
        path: &str,
        headers: &HeaderMap,
        body: Bytes,
        streaming: bool,
    ) -> Result<UpstreamResponse, ProxyError> {
        let cur = self.current();
        cur.forward_openai(path, headers, body, streaming).await
    }

    async fn forward_responses(
        &self,
        headers: &HeaderMap,
        body: Bytes,
        streaming: bool,
    ) -> Result<UpstreamResponse, ProxyError> {
        let cur = self.current();
        cur.forward_responses(headers, body, streaming).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::adapters::providers::AuthHeader;
    use crate::adapters::providers::upstream::{Quirks, UpstreamProvider};
    use crate::adapters::quota::NoopQuota;

    fn noop_quota() -> Arc<dyn QuotaPort> {
        Arc::new(NoopQuota)
    }

    fn named_provider(name: &str) -> Arc<dyn Provider> {
        Arc::new(UpstreamProvider::new(
            name.to_string(),
            Some("https://example.invalid".to_string()),
            None,
            AuthHeader::ApiKey("test-key".into()),
            Quirks::none(),
            reqwest::Client::new(),
        ))
    }

    #[test]
    fn current_returns_initial_after_construction() {
        let initial = named_provider("anthropic");
        let live = LiveProvider::new(initial.clone(), noop_quota());
        assert_eq!(live.current().name(), "anthropic");
    }

    #[test]
    fn swap_replaces_inner() {
        let initial = named_provider("anthropic");
        let live = LiveProvider::new(initial, noop_quota());
        let new = named_provider("zai");
        live.swap(new);
        assert_eq!(live.current().name(), "zai");
    }
}
