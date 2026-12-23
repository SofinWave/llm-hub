//! Blocking ureq client for the proxy admin API.
//!
//! Calls go to the hub's URL with the signed-in session as a bearer token and
//! return the wire types from `hub_api`. Errors are surfaced as `ClientError`
//! so the TUI can show "daemon offline" without crashing; a 401 also raises a
//! flag the event loop turns into the login form.

use hub_api::{
    AccountUsageResponse, CompleteOAuthRequest, CompleteOAuthResponse, ConfigPayload, LoginRequest,
    LoginResponse, QuotaStatusListDto, RecentRequestsResponse, StartOAuthRequest,
    StartOAuthResponse, StatusResponse, TestProviderRequest, TestProviderResponse,
    UsageSummaryResponse,
};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use thiserror::Error;

#[derive(Debug, Error)]
pub enum ClientError {
    #[error("transport: {0}")]
    Transport(String),
    #[error("decode: {0}")]
    Decode(String),
    #[error("upstream {0}: {1}")]
    Status(u16, String),
}

/// Cloned into background fetches: every clone shares the server URL, the
/// session token and the "a request came back 401" flag.
#[derive(Clone)]
pub struct AdminClient {
    shared: Arc<Mutex<Shared>>,
    unauthorized: Arc<AtomicBool>,
}

struct Shared {
    base_url: String,
    token: Option<String>,
}

impl AdminClient {
    pub fn new(base_url: impl Into<String>) -> Self {
        Self::with_token(base_url, None)
    }

    pub fn with_token(base_url: impl Into<String>, token: Option<String>) -> Self {
        Self {
            shared: Arc::new(Mutex::new(Shared {
                base_url: base_url.into(),
                token,
            })),
            unauthorized: Arc::new(AtomicBool::new(false)),
        }
    }

    pub fn base_url(&self) -> String {
        self.lock().base_url.clone()
    }

    pub fn set_base_url(&self, base_url: impl Into<String>) {
        self.lock().base_url = base_url.into();
    }

    pub fn token(&self) -> Option<String> {
        self.lock().token.clone()
    }

    pub fn set_token(&self, token: Option<String>) {
        self.lock().token = token;
    }

    /// Whether a request came back 401 since the last call; clears the flag.
    pub fn take_unauthorized(&self) -> bool {
        self.unauthorized.swap(false, Ordering::SeqCst)
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Shared> {
        self.shared.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn request(&self, method: &str, url: &str) -> ureq::Request {
        let req = ureq::request(method, url);
        match self.token() {
            Some(t) => req.set("authorization", &format!("Bearer {t}")),
            None => req,
        }
    }

    fn map_err(&self, e: ureq::Error) -> ClientError {
        if matches!(e, ureq::Error::Status(401, _)) {
            self.unauthorized.store(true, Ordering::SeqCst);
        }
        map_ureq_err(e)
    }

    fn get_json<T: serde::de::DeserializeOwned>(&self, url: &str) -> Result<T, ClientError> {
        let resp = self
            .request("GET", url)
            .call()
            .map_err(|e| self.map_err(e))?;
        resp.into_json::<T>()
            .map_err(|e| ClientError::Decode(e.to_string()))
    }

    /// Signs in and keeps the returned session token for later requests.
    pub fn login(&self, username: &str, password: &str) -> Result<String, ClientError> {
        let url = format!("{}/auth/login", self.base_url());
        let resp = ureq::post(&url)
            .send_json(LoginRequest {
                username: username.into(),
                password: password.into(),
            })
            .map_err(map_ureq_err)?;
        let body: LoginResponse = resp
            .into_json()
            .map_err(|e| ClientError::Decode(e.to_string()))?;
        self.set_token(Some(body.token.clone()));
        Ok(body.token)
    }

    /// Ends the session on the server (best effort) and forgets the token.
    pub fn logout(&self) {
        let url = format!("{}/auth/logout", self.base_url());
        let _ = self.request("POST", &url).call();
        self.set_token(None);
    }

    pub fn get_status(&self) -> Result<StatusResponse, ClientError> {
        self.get_json(&format!("{}/api/admin/status", self.base_url()))
    }

    pub fn get_config(&self) -> Result<ConfigPayload, ClientError> {
        self.get_json(&format!("{}/api/admin/config", self.base_url()))
    }

    pub fn put_config(&self, payload: &ConfigPayload) -> Result<ConfigPayload, ClientError> {
        let url = format!("{}/api/admin/config", self.base_url());
        let resp = self
            .request("PUT", &url)
            .set("content-type", "application/json")
            .send_json(payload)
            .map_err(|e| self.map_err(e))?;
        resp.into_json::<ConfigPayload>()
            .map_err(|e| ClientError::Decode(e.to_string()))
    }

    pub fn get_recent(
        &self,
        limit: u32,
        offset: u32,
    ) -> Result<RecentRequestsResponse, ClientError> {
        self.get_json(&format!(
            "{}/api/admin/requests/recent?limit={limit}&offset={offset}",
            self.base_url()
        ))
    }

    pub fn get_usage_summary(
        &self,
        from_ms: i64,
        to_ms: i64,
    ) -> Result<UsageSummaryResponse, ClientError> {
        self.get_json(&format!(
            "{}/api/admin/usage/summary?from={from_ms}&to={to_ms}",
            self.base_url()
        ))
    }

    pub fn oauth_start(&self, credential_name: &str) -> Result<StartOAuthResponse, ClientError> {
        let url = format!("{}/api/admin/oauth/anthropic/start", self.base_url());
        let body = StartOAuthRequest {
            credential_name: credential_name.into(),
        };
        let resp = self
            .request("POST", &url)
            .set("content-type", "application/json")
            .send_json(&body)
            .map_err(|e| self.map_err(e))?;
        resp.into_json::<StartOAuthResponse>()
            .map_err(|e| ClientError::Decode(e.to_string()))
    }

    pub fn oauth_complete(
        &self,
        state_id: &str,
        code: &str,
        credential_name: &str,
    ) -> Result<CompleteOAuthResponse, ClientError> {
        let url = format!("{}/api/admin/oauth/anthropic/complete", self.base_url());
        let body = CompleteOAuthRequest {
            state_id: state_id.into(),
            code: code.into(),
            credential_name: credential_name.into(),
        };
        let resp = self
            .request("POST", &url)
            .set("content-type", "application/json")
            .send_json(&body)
            .map_err(|e| self.map_err(e))?;
        resp.into_json::<CompleteOAuthResponse>()
            .map_err(|e| ClientError::Decode(e.to_string()))
    }

    pub fn oauth_start_openai(
        &self,
        credential_name: &str,
    ) -> Result<StartOAuthResponse, ClientError> {
        let url = format!("{}/api/admin/oauth/openai/start", self.base_url());
        let body = StartOAuthRequest {
            credential_name: credential_name.into(),
        };
        let resp = self
            .request("POST", &url)
            .set("content-type", "application/json")
            .send_json(&body)
            .map_err(|e| self.map_err(e))?;
        resp.into_json::<StartOAuthResponse>()
            .map_err(|e| ClientError::Decode(e.to_string()))
    }

    pub fn oauth_complete_openai(
        &self,
        state_id: &str,
        code: &str,
        credential_name: &str,
    ) -> Result<CompleteOAuthResponse, ClientError> {
        let url = format!("{}/api/admin/oauth/openai/complete", self.base_url());
        let body = CompleteOAuthRequest {
            state_id: state_id.into(),
            code: code.into(),
            credential_name: credential_name.into(),
        };
        let resp = self
            .request("POST", &url)
            .set("content-type", "application/json")
            .send_json(&body)
            .map_err(|e| self.map_err(e))?;
        resp.into_json::<CompleteOAuthResponse>()
            .map_err(|e| ClientError::Decode(e.to_string()))
    }

    pub fn oauth_start_muse(
        &self,
        credential_name: &str,
    ) -> Result<StartOAuthResponse, ClientError> {
        let url = format!("{}/api/admin/oauth/muse/start", self.base_url());
        let body = StartOAuthRequest {
            credential_name: credential_name.into(),
        };
        let resp = self
            .request("POST", &url)
            .set("content-type", "application/json")
            .send_json(&body)
            .map_err(|e| self.map_err(e))?;
        resp.into_json::<StartOAuthResponse>()
            .map_err(|e| ClientError::Decode(e.to_string()))
    }

    /// One approval check. `pending` in the response means "not yet".
    pub fn oauth_complete_muse(
        &self,
        state_id: &str,
        credential_name: &str,
    ) -> Result<CompleteOAuthResponse, ClientError> {
        let url = format!("{}/api/admin/oauth/muse/complete", self.base_url());
        let body = CompleteOAuthRequest {
            state_id: state_id.into(),
            code: String::new(),
            credential_name: credential_name.into(),
        };
        let resp = self
            .request("POST", &url)
            .set("content-type", "application/json")
            .send_json(&body)
            .map_err(|e| self.map_err(e))?;
        resp.into_json::<CompleteOAuthResponse>()
            .map_err(|e| ClientError::Decode(e.to_string()))
    }

    pub fn get_quota_status(&self) -> Result<QuotaStatusListDto, ClientError> {
        self.get_json(&format!("{}/api/admin/quota/status", self.base_url()))
    }

    pub fn get_account_usage(&self) -> Result<AccountUsageResponse, ClientError> {
        self.get_json(&format!("{}/api/admin/account/usage", self.base_url()))
    }

    pub fn test_credential(
        &self,
        name: &str,
        model: &str,
    ) -> Result<TestProviderResponse, ClientError> {
        let url = format!("{}/api/admin/credentials/{name}/test", self.base_url());
        let body = TestProviderRequest {
            model: model.into(),
        };
        let resp = self
            .request("POST", &url)
            .set("content-type", "application/json")
            .send_json(&body)
            .map_err(|e| self.map_err(e))?;
        resp.into_json::<TestProviderResponse>()
            .map_err(|e| ClientError::Decode(e.to_string()))
    }
}

fn map_ureq_err(e: ureq::Error) -> ClientError {
    match e {
        ureq::Error::Status(code, resp) => {
            let msg = resp
                .into_string()
                .unwrap_or_else(|_| format!("HTTP {code}"));
            ClientError::Status(code, msg)
        }
        ureq::Error::Transport(t) => ClientError::Transport(t.to_string()),
    }
}

#[cfg(test)]
mod usage_summary_client_tests {
    use super::*;
    use hub_api::{DailyUsageRow, ModelUsageRow, UsageSummaryResponse};
    use wiremock::matchers::{method, path, query_param};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    #[tokio::test]
    async fn get_usage_summary_calls_endpoint_and_decodes_response() {
        let server = MockServer::start().await;
        let payload = UsageSummaryResponse {
            from_ms: 100,
            to_ms: 200,
            daily: vec![DailyUsageRow {
                date: "2026-05-03".into(),
                requests: 1,
                input_tokens: 1,
                output_tokens: 1,
                cache_read_tokens: 0,
                cache_creation_tokens: 0,
                cost_usd: 0.01,
            }],
            models: vec![ModelUsageRow {
                model: "m".into(),
                provider: "anthropic".into(),
                requests: 1,
                input_tokens: 1,
                output_tokens: 1,
                cache_read_tokens: 0,
                cache_creation_tokens: 0,
                cost_usd: 0.01,
            }],
        };

        Mock::given(method("GET"))
            .and(path("/api/admin/usage/summary"))
            .and(query_param("from", "100"))
            .and(query_param("to", "200"))
            .respond_with(ResponseTemplate::new(200).set_body_json(&payload))
            .mount(&server)
            .await;

        let client = AdminClient::new(server.uri());
        let got = client.get_usage_summary(100, 200).unwrap();
        assert_eq!(got, payload);
    }
}

#[cfg(test)]
mod config_round_trip_tests {
    use super::*;
    use serde_json::json;
    use wiremock::matchers::{body_json, method, path};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    /// The TUI edits credentials only; whatever `models` and `router` it read
    /// must go back unchanged on the next `PUT /api/admin/config`.
    #[tokio::test]
    async fn get_config_then_put_config_preserves_models_and_router() {
        let server = MockServer::start().await;
        let config = json!({
            "port": 8787,
            "credentials": [{
                "name": "zai",
                "kind": "zai",
                "mode": "enabled",
                "enabled": true,
                "auth": {"type": "bearer", "value": "k"},
                "anthropic_base_url": "https://api.z.ai/api/anthropic",
                "openai_base_url": null,
                "thinking_mode": null,
                "format_mode": null,
                "max_concurrent": null,
                "sanitize_empty_tools": false
            }],
            "models": [
                {"name": "smart", "strategy": "round_robin", "targets": [
                    {"credential": "zai", "model": "glm-5", "thinking_level": "high",
                     "thinking_force": true, "format": "openai"}
                ]},
                {"name": "*", "strategy": "failover", "targets": [
                    {"credential": "zai", "model": "*", "thinking_level": null,
                     "thinking_force": false, "format": null}
                ]}
            ],
            "quota": [],
            "affinity": {"enabled": true, "headers": ["x-session-id"]},
            "router": {"num_retries": 2, "request_timeout_secs": 30}
        });
        Mock::given(method("GET"))
            .and(path("/api/admin/config"))
            .respond_with(ResponseTemplate::new(200).set_body_json(&config))
            .mount(&server)
            .await;
        Mock::given(method("PUT"))
            .and(path("/api/admin/config"))
            .and(body_json(&config))
            .respond_with(ResponseTemplate::new(200).set_body_json(&config))
            .expect(1)
            .mount(&server)
            .await;

        let client = AdminClient::new(server.uri());
        let got = client.get_config().unwrap();
        let echoed = client.put_config(&got).unwrap();
        // The PUT body matched `config` byte-for-byte (`body_json` above);
        // the echoed payload still carries the same models and router.
        assert_eq!(echoed.models, got.models);
        assert_eq!(echoed.router, got.router);
        assert_eq!(got.models.len(), 2);
        assert_eq!(got.router.num_retries, 2);
    }
}

#[cfg(test)]
mod auth_tests {
    use super::*;
    use serde_json::json;
    use wiremock::matchers::{body_json, header, method, path};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    #[tokio::test]
    async fn requests_carry_bearer_token() {
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/api/admin/quota/status"))
            .and(header("authorization", "Bearer tok"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({"quotas": []})))
            .mount(&server)
            .await;
        let client = AdminClient::with_token(server.uri(), Some("tok".into()));
        let uri = server.uri();
        let c = client.clone();
        tokio::task::spawn_blocking(move || c.get_quota_status().unwrap())
            .await
            .unwrap();
        assert_eq!(client.base_url(), uri);
    }

    #[tokio::test]
    async fn login_stores_the_token_and_a_401_raises_the_flag() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/auth/login"))
            .and(body_json(json!({"username": "admin", "password": "pw"})))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                "token": "new-token",
                "user": {"id": 1, "username": "admin", "permissions": []}
            })))
            .mount(&server)
            .await;
        Mock::given(method("GET"))
            .and(path("/api/admin/status"))
            .respond_with(ResponseTemplate::new(401).set_body_json(json!({"error": {}})))
            .mount(&server)
            .await;
        let client = AdminClient::new(server.uri());
        let c = client.clone();
        let (token, unauthorized) = tokio::task::spawn_blocking(move || {
            let token = c.login("admin", "pw").unwrap();
            assert!(!c.take_unauthorized());
            assert!(c.get_status().is_err());
            (token, c.take_unauthorized())
        })
        .await
        .unwrap();
        assert_eq!(token, "new-token");
        assert_eq!(client.token().as_deref(), Some("new-token"));
        assert!(unauthorized);
        assert!(!client.take_unauthorized(), "taking the flag clears it");
    }
}

#[cfg(test)]
mod endpoint_tests {
    use super::*;
    use serde_json::json;
    use wiremock::matchers::{body_json, header, method, path, query_param};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    fn client(server: &MockServer) -> AdminClient {
        AdminClient::with_token(server.uri(), Some("tok".into()))
    }

    async fn respond(server: &MockServer, status: u16, body: &str) {
        Mock::given(header("authorization", "Bearer tok"))
            .respond_with(ResponseTemplate::new(status).set_body_string(body))
            .mount(server)
            .await;
    }

    #[tokio::test]
    async fn recent_requests_are_paged_by_limit_and_offset() {
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/api/admin/requests/recent"))
            .and(query_param("limit", "50"))
            .and(query_param("offset", "100"))
            .respond_with(
                ResponseTemplate::new(200).set_body_json(json!({"items": [], "total_count": 321})),
            )
            .mount(&server)
            .await;
        let got = client(&server).get_recent(50, 100).unwrap();
        assert_eq!(got.total_count, 321);
    }

    #[tokio::test]
    async fn each_provider_login_starts_on_its_own_endpoint() {
        type Start = fn(&AdminClient, &str) -> Result<StartOAuthResponse, ClientError>;
        let starts: [(&str, Start); 3] = [
            ("anthropic", AdminClient::oauth_start),
            ("openai", AdminClient::oauth_start_openai),
            ("muse", AdminClient::oauth_start_muse),
        ];
        let server = MockServer::start().await;
        for (vendor, start) in starts {
            Mock::given(method("POST"))
                .and(path(format!("/api/admin/oauth/{vendor}/start")))
                .and(header("authorization", "Bearer tok"))
                .and(body_json(json!({"credential_name": "main"})))
                .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                    "authorization_url": format!("https://{vendor}.test/login"),
                    "state_id": "st"
                })))
                .mount(&server)
                .await;
            let got = start(&client(&server), "main").unwrap();
            assert_eq!(
                got.authorization_url,
                format!("https://{vendor}.test/login")
            );
            assert_eq!(got.state_id, "st");
        }
    }

    #[tokio::test]
    async fn each_provider_login_completes_on_its_own_endpoint() {
        type Complete = fn(&AdminClient) -> Result<CompleteOAuthResponse, ClientError>;
        // Muse is a device login: there is no pasted code to send.
        let completes: [(&str, &str, Complete); 3] = [
            ("anthropic", "c0de", |c| {
                c.oauth_complete("st", "c0de", "main")
            }),
            ("openai", "c0de", |c| {
                c.oauth_complete_openai("st", "c0de", "main")
            }),
            ("muse", "", |c| c.oauth_complete_muse("st", "main")),
        ];
        let server = MockServer::start().await;
        for (vendor, code, complete) in completes {
            Mock::given(method("POST"))
                .and(path(format!("/api/admin/oauth/{vendor}/complete")))
                .and(body_json(json!({
                    "state_id": "st", "code": code, "credential_name": "main"
                })))
                .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                    "success": false, "error": format!("{vendor} says no"), "config": null
                })))
                .mount(&server)
                .await;
            let got = complete(&client(&server)).unwrap();
            assert_eq!(got.error, Some(format!("{vendor} says no")));
            assert!(!got.pending, "`pending` is optional on the wire");
        }
    }

    #[tokio::test]
    async fn test_credential_names_the_credential_and_the_model() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/api/admin/credentials/zai-1/test"))
            .and(body_json(json!({"model": "glm-5"})))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                "success": true, "status_code": 200, "latency_ms": 87, "error": null
            })))
            .mount(&server)
            .await;
        let got = client(&server).test_credential("zai-1", "glm-5").unwrap();
        assert!(got.success);
        assert_eq!(got.latency_ms, 87);
    }

    #[tokio::test]
    async fn account_usage_decodes_provider_status() {
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/api/admin/account/usage"))
            .respond_with(
                ResponseTemplate::new(200).set_body_json(json!({"providers": [{
                    "provider": "kimi", "status": "not_supported", "plan": null,
                    "windows": [], "model_usage": null
                }]})),
            )
            .mount(&server)
            .await;
        let got = client(&server).get_account_usage().unwrap();
        assert_eq!(
            got.providers[0].status,
            hub_api::ProviderUsageStatus::NotSupported
        );
    }

    #[tokio::test]
    async fn logout_ends_the_session_on_the_server_and_forgets_the_token() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/auth/logout"))
            .and(header("authorization", "Bearer tok"))
            .respond_with(ResponseTemplate::new(204))
            .expect(1)
            .mount(&server)
            .await;
        let c = client(&server);
        c.logout();
        assert_eq!(c.token(), None);
        server.verify().await;
    }

    /// Every call, so a new endpoint cannot skip the shared error handling.
    fn every_call(c: &AdminClient) -> Vec<(&'static str, Option<ClientError>)> {
        let cfg: ConfigPayload = serde_json::from_value(json!({"port": 1})).unwrap();
        vec![
            ("status", c.get_status().err()),
            ("config", c.get_config().err()),
            ("put_config", c.put_config(&cfg).err()),
            ("recent", c.get_recent(1, 0).err()),
            ("usage", c.get_usage_summary(0, 1).err()),
            ("quota", c.get_quota_status().err()),
            ("account", c.get_account_usage().err()),
            ("test", c.test_credential("a", "m").err()),
            ("start", c.oauth_start("a").err()),
            ("start_openai", c.oauth_start_openai("a").err()),
            ("start_muse", c.oauth_start_muse("a").err()),
            ("complete", c.oauth_complete("s", "c", "a").err()),
            (
                "complete_openai",
                c.oauth_complete_openai("s", "c", "a").err(),
            ),
            ("complete_muse", c.oauth_complete_muse("s", "a").err()),
        ]
    }

    #[tokio::test]
    async fn a_server_error_keeps_its_status_and_body() {
        let server = MockServer::start().await;
        respond(&server, 500, "database is down").await;
        let c = client(&server);
        for (call, err) in every_call(&c) {
            assert_eq!(
                err.expect(call).to_string(),
                "upstream 500: database is down",
                "{call}"
            );
        }
        assert!(!c.take_unauthorized(), "a 500 does not end the session");
    }

    #[tokio::test]
    async fn a_401_on_any_call_raises_the_flag() {
        let server = MockServer::start().await;
        respond(&server, 401, "no session").await;
        let c = client(&server);
        type Fails = fn(&AdminClient) -> bool;
        let checks: [(&str, Fails); 5] = [
            ("get", |c| c.get_quota_status().is_err()),
            ("put_config", |c| {
                let cfg = serde_json::from_value(json!({"port": 1})).unwrap();
                c.put_config(&cfg).is_err()
            }),
            ("test", |c| c.test_credential("a", "m").is_err()),
            ("start", |c| c.oauth_start_muse("a").is_err()),
            ("complete", |c| {
                c.oauth_complete_openai("s", "c", "a").is_err()
            }),
        ];
        for (call, fails) in checks {
            assert!(fails(&c), "{call}");
            assert!(c.take_unauthorized(), "{call} did not raise the flag");
        }
    }

    #[tokio::test]
    async fn a_body_that_is_not_the_expected_json_is_a_decode_error() {
        let server = MockServer::start().await;
        respond(&server, 200, "<html>a proxy page</html>").await;
        for (call, err) in every_call(&client(&server)) {
            assert!(
                matches!(err, Some(ClientError::Decode(_))),
                "{call}: {err:?}"
            );
        }
    }

    #[test]
    fn an_unreachable_server_is_a_transport_error() {
        let c = AdminClient::new("http://127.0.0.1:9");
        for (call, err) in every_call(&c) {
            assert!(
                matches!(err, Some(ClientError::Transport(_))),
                "{call}: {err:?}"
            );
        }
        assert!(matches!(
            c.login("admin", "pw"),
            Err(ClientError::Transport(_))
        ));
    }

    #[tokio::test]
    async fn a_failed_login_keeps_no_token() {
        let server = MockServer::start().await;
        Mock::given(path("/auth/login"))
            .respond_with(ResponseTemplate::new(200).set_body_string("{}"))
            .mount(&server)
            .await;
        let c = AdminClient::new(server.uri());
        assert!(matches!(
            c.login("admin", "pw"),
            Err(ClientError::Decode(_))
        ));
        assert_eq!(c.token(), None);
    }
}
