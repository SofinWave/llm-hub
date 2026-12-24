//! Integration tests for the section-scoped admin write endpoints:
//! `/api/admin/credentials*`, `/api/admin/models`, `/api/admin/settings`.

use std::sync::{Arc, RwLock};

use hub::adapters::oauth::OAuthSessionStore;
use hub::adapters::providers::AuthHeader;
use hub::adapters::providers::LiveProvider;
use hub::adapters::providers::upstream::{Quirks, UpstreamProvider};
use hub::adapters::storage::memory::{InMemoryConfigRepository, InMemoryRequestLog};
use hub::application::ports::{ConfigRepository, Provider, RequestLogReadPort};
use hub::application::use_cases::*;
use hub::config::Config;
use hub::frameworks::{AdminState, build_admin_router};
use hub_api::{AuthPayload, ConfigPayload, CredentialPayload, CredentialUpdateRequest};
use serde_json::json;

async fn start() -> String {
    let read: Arc<dyn RequestLogReadPort> = Arc::new(InMemoryRequestLog::new());
    let cfg = Arc::new(RwLock::new(Config {
        port: 0,
        credentials: vec![],
        affinity: Default::default(),
        quota: Vec::new(),
        models: vec![],
        router: Default::default(),
    }));
    let http = reqwest::Client::new();
    let stub: Arc<dyn Provider> = Arc::new(UpstreamProvider::new(
        "anthropic".to_string(),
        Some("https://api.anthropic.com".to_string()),
        None,
        AuthHeader::ApiKey("test-key".into()),
        Quirks::none(),
        http.clone(),
    ));
    let quota = Arc::new(hub::adapters::quota::InMemoryQuota::new(vec![]));
    let live = Arc::new(LiveProvider::new(stub, quota.clone()).with_request_log(read.clone()));
    let repo_cfg: Arc<dyn ConfigRepository> =
        Arc::new(InMemoryConfigRepository::new(hub::config::Config::default()));
    let oauth = Arc::new(OAuthSessionStore::new());
    let openai = || Arc::new(hub::adapters::oauth::openai::OAuthSessionStore::new());
    let muse = || Arc::new(hub::adapters::oauth::muse::MuseSessionStore::new());
    let state = AdminState {
        get_status: Arc::new(GetStatus::new(read.clone(), 0, cfg.clone(), false)),
        get_config: Arc::new(GetConfig::new(cfg.clone())),
        get_recent: Arc::new(GetRecentRequests::new(read.clone())),
        update_config: Arc::new(UpdateConfig::new(
            cfg.clone(),
            repo_cfg.clone(),
            live.clone(),
            http.clone(),
        )),
        find_route: Arc::new(hub::application::use_cases::FindRoute::new(live.clone())),
        get_credential_kinds: Arc::new(GetCredentialKinds::new()),
        patch_config: Arc::new(PatchConfig::new(
            cfg.clone(),
            repo_cfg.clone(),
            live.clone(),
            http.clone(),
        )),
        test_credential: Arc::new(TestCredential::new(cfg.clone(), http.clone())),
        start_oauth: Arc::new(StartAnthropicOAuth::new(oauth.clone())),
        complete_oauth: Arc::new(CompleteAnthropicOAuth::new(
            oauth,
            http.clone(),
            cfg.clone(),
            repo_cfg.clone(),
            live.clone(),
        )),
        start_openai_oauth: Arc::new(StartOpenAiOAuth::new(openai())),
        complete_openai_oauth: Arc::new(CompleteOpenAiOAuth::new(
            openai(),
            http.clone(),
            cfg.clone(),
            repo_cfg.clone(),
            live.clone(),
        )),
        start_muse_login: Arc::new(StartMuseLogin::new(
            muse(),
            Default::default(),
            http.clone(),
        )),
        complete_muse_login: Arc::new(CompleteMuseLogin::new(
            muse(),
            Default::default(),
            http,
            cfg,
            repo_cfg,
            live,
        )),
        usage_summary: Arc::new(GetUsageSummary::new(read.clone())),
        collected_usage: Arc::new(hub::application::use_cases::CollectedUsage::new(
            Arc::new(
                hub::adapters::storage::memory_collected_usage::InMemoryCollectedUsage::default(),
            ),
            Arc::new(hub::adapters::pricing::PricingSnapshot::default()),
        )),
        quota_status: Arc::new(GetQuotaStatus::new(quota)),
        account_usage: Arc::new(GetAccountUsage::new(
            Arc::new(std::collections::HashMap::new()),
            read,
        )),
        metrics: Arc::new(hub::adapters::metrics::Metrics::new()),
        authenticator: Arc::new(hub::adapters::auth::FixedAuthenticator::allow_all()),
        access: Arc::new(hub::frameworks::access::Access::in_memory()),
    };
    let app = build_admin_router(state);
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        axum::serve(listener, app).await.unwrap();
    });
    let base = format!("http://{addr}");
    let mut seed = get_config(&base).await;
    seed.credentials.push(credential("base", "sk-base"));
    seed.models = vec![model("*", "base")];
    let r = reqwest::Client::new()
        .put(format!("{base}/api/admin/config"))
        .json(&seed)
        .send()
        .await
        .unwrap();
    let status = r.status();
    assert_eq!(status, 200, "{}", r.text().await.unwrap());
    base
}

fn credential(name: &str, key: &str) -> CredentialPayload {
    serde_json::from_value(json!({
        "name": name,
        "kind": "anthropic",
        "anthropic_base_url": "https://api.example.test",
        "auth": {"type": "api_key", "value": key},
    }))
    .unwrap()
}

fn model(name: &str, credential: &str) -> hub_api::ModelEntryPayload {
    serde_json::from_value(json!({
        "name": name,
        "targets": [{"credential": credential, "model": "*"}],
    }))
    .unwrap()
}

async fn get_config(base: &str) -> ConfigPayload {
    reqwest::get(format!("{base}/api/admin/config"))
        .await
        .unwrap()
        .json()
        .await
        .unwrap()
}

#[tokio::test]
async fn create_then_update_then_delete_credential() {
    let base = start().await;
    let c = reqwest::Client::new();

    let r = c
        .post(format!("{base}/api/admin/credentials"))
        .json(&credential("p1", "sk-1"))
        .send()
        .await
        .unwrap();
    let status = r.status();
    let text = r.text().await.unwrap();
    assert_eq!(status, 200, "{text}");
    let cfg: ConfigPayload = serde_json::from_str(&text).unwrap();
    assert_eq!(cfg.credentials.len(), 2);
    assert!(cfg.credentials.iter().any(|p| p.name == "p1"));

    let mut updated = credential("p1", "sk-2");
    updated.anthropic_base_url = Some("https://example.test".into());
    let r = c
        .put(format!("{base}/api/admin/credentials/p1"))
        .json(&CredentialUpdateRequest {
            credential: updated,
            keep_stored_auth: false,
        })
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), 200);
    let cfg: ConfigPayload = r.json().await.unwrap();
    let p1 = cfg.credentials.iter().find(|p| p.name == "p1").unwrap();
    assert_eq!(
        p1.anthropic_base_url.as_deref(),
        Some("https://example.test")
    );

    let r = c
        .delete(format!("{base}/api/admin/credentials/p1"))
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), 200);
    let cfg: ConfigPayload = r.json().await.unwrap();
    assert_eq!(cfg.credentials.len(), 1);
    assert_eq!(cfg.credentials[0].name, "base");
}

#[tokio::test]
async fn creating_a_duplicate_credential_returns_409() {
    let base = start().await;
    let r = reqwest::Client::new()
        .post(format!("{base}/api/admin/credentials"))
        .json(&credential("base", "sk-dup"))
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), 409);
    let body: serde_json::Value = r.json().await.unwrap();
    assert_eq!(body["error"]["type"], "conflict");
    assert!(
        body["error"]["message"]
            .as_str()
            .unwrap()
            .contains("credential 'base' already exists")
    );
    assert_eq!(get_config(&base).await.credentials.len(), 1);
}

#[tokio::test]
async fn update_credential_with_keep_stored_auth_preserves_secret() {
    let base = start().await;
    let c = reqwest::Client::new();
    c.post(format!("{base}/api/admin/credentials"))
        .json(&credential("p1", "sk-1"))
        .send()
        .await
        .unwrap();

    let r = c
        .put(format!("{base}/api/admin/credentials/p1"))
        .json(&CredentialUpdateRequest {
            credential: credential("p1", ""),
            keep_stored_auth: true,
        })
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), 200);

    let cfg = get_config(&base).await;
    match &cfg
        .credentials
        .iter()
        .find(|p| p.name == "p1")
        .unwrap()
        .auth
    {
        AuthPayload::ApiKey { value } => assert_eq!(value, "sk-1"),
        other => panic!("unexpected auth: {other:?}"),
    }
}

/// Postgres stores limits as signed 64-bit numbers; a larger one used to wrap
/// to a negative number and come back as 0.
#[tokio::test]
async fn a_quota_limit_too_large_to_store_is_refused() {
    let base = start().await;
    let http = reqwest::Client::new();
    let put = async |limit: u64, field: &str| {
        let r = http
            .put(format!("{base}/api/admin/quota"))
            .json(&json!({"quota": [{"provider": "base", "window": "rolling:1h", field: limit}]}))
            .send()
            .await
            .unwrap();
        (r.status().as_u16(), r.text().await.unwrap())
    };
    for field in ["max_requests", "max_input_tokens", "max_output_tokens"] {
        let (status, text) = put(9_223_372_036_854_775_808, field).await;
        assert_eq!(status, 400, "{field}: {text}");
        assert!(text.contains(field), "{text}");
        assert_eq!(
            put(9_223_372_036_854_775_807, field).await.0,
            200,
            "{field}"
        );
    }
}

/// Saved rules used to wait for a restart, and a window the hub could not
/// read was saved and then kept it from starting.
#[tokio::test]
async fn quota_rules_apply_on_save_and_bad_windows_are_refused() {
    let base = start().await;
    let http = reqwest::Client::new();
    let put = async |window: &str| {
        let rule = json!({"provider": "base", "window": window, "max_requests": 5});
        http.put(format!("{base}/api/admin/quota"))
            .json(&json!({"quota": [rule]}))
            .send()
            .await
            .unwrap()
            .status()
            .as_u16()
    };
    for bad in [
        "1h",
        "rolling:x",
        "rolling:0s",
        "rolling:400d",
        "calendar:week",
    ] {
        assert_eq!(put(bad).await, 400, "{bad}");
    }
    assert_eq!(put("rolling:5h").await, 200);
    let status: hub_api::QuotaStatusListDto = http
        .get(format!("{base}/api/admin/quota/status"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(status.quotas.len(), 1);
    assert_eq!(status.quotas[0].window, "rolling:5h");
}

/// Deleting a credential that a model target or a quota rule still names
/// is refused with 409, and the message lists every offender.
#[tokio::test]
async fn deleting_a_credential_in_use_returns_409_listing_the_offenders() {
    let base = start().await;
    let c = reqwest::Client::new();
    let body = json!({"quota": [{"provider": "base", "window": "rolling:1h", "max_requests": 5}]});
    let r = c
        .put(format!("{base}/api/admin/quota"))
        .json(&body)
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), 200, "{}", r.text().await.unwrap());

    let r = c
        .delete(format!("{base}/api/admin/credentials/base"))
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), 409);
    let env: hub_api::ErrorEnvelope = r.json().await.unwrap();
    assert_eq!(env.error.r#type, "conflict");
    let msg = env.error.message.unwrap();
    assert!(msg.contains("model '*'"), "{msg}");
    assert!(msg.contains("quota rule 0"), "{msg}");
    assert_eq!(get_config(&base).await.credentials.len(), 1);
}

/// Renaming a credential that model targets name would orphan them; the
/// rename is refused with 409 instead of rewriting the model list.
#[tokio::test]
async fn renaming_a_credential_in_use_returns_409() {
    let base = start().await;
    let r = reqwest::Client::new()
        .put(format!("{base}/api/admin/credentials/base"))
        .json(&CredentialUpdateRequest {
            credential: credential("renamed", "sk-base"),
            keep_stored_auth: false,
        })
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), 409);
    let env: hub_api::ErrorEnvelope = r.json().await.unwrap();
    assert!(env.error.message.unwrap().contains("model '*'"));
    assert_eq!(get_config(&base).await.credentials[0].name, "base");
}

#[tokio::test]
async fn renaming_an_unused_credential_succeeds() {
    let base = start().await;
    let c = reqwest::Client::new();
    c.post(format!("{base}/api/admin/credentials"))
        .json(&credential("p1", "sk-1"))
        .send()
        .await
        .unwrap();
    let r = c
        .put(format!("{base}/api/admin/credentials/p1"))
        .json(&CredentialUpdateRequest {
            credential: credential("p2", "sk-1"),
            keep_stored_auth: false,
        })
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), 200, "{}", r.text().await.unwrap());
    let names: Vec<String> = get_config(&base)
        .await
        .credentials
        .into_iter()
        .map(|c| c.name)
        .collect();
    assert_eq!(names, ["base", "p2"]);
}

#[tokio::test]
async fn renaming_a_credential_onto_an_existing_name_returns_409() {
    let base = start().await;
    let c = reqwest::Client::new();
    c.post(format!("{base}/api/admin/credentials"))
        .json(&credential("p1", "sk-1"))
        .send()
        .await
        .unwrap();
    let r = c
        .put(format!("{base}/api/admin/credentials/p1"))
        .json(&CredentialUpdateRequest {
            credential: credential("base", "sk-1"),
            keep_stored_auth: false,
        })
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), 409);
    let body: serde_json::Value = r.json().await.unwrap();
    assert_eq!(body["error"]["type"], "conflict");
    let names: Vec<String> = get_config(&base)
        .await
        .credentials
        .into_iter()
        .map(|c| c.name)
        .collect();
    assert_eq!(names, ["base", "p1"], "nothing was renamed");
}

#[tokio::test]
async fn put_models_replaces_the_model_list() {
    let base = start().await;
    let c = reqwest::Client::new();
    let body = json!({"models": [{
        "name": "smart",
        "strategy": "round_robin",
        "targets": [{"credential": "base", "model": "claude-sonnet-4", "format": "anthropic"}]
    }]});
    let r = c
        .put(format!("{base}/api/admin/models"))
        .json(&body)
        .send()
        .await
        .unwrap();
    let status = r.status();
    let text = r.text().await.unwrap();
    assert_eq!(status, 200, "{text}");
    let cfg = get_config(&base).await;
    assert_eq!(cfg.models.len(), 1);
    assert_eq!(cfg.models[0].name, "smart");
    assert_eq!(cfg.models[0].targets[0].model, "claude-sonnet-4");
    assert_eq!(
        cfg.models[0].targets[0].format.as_deref(),
        Some("anthropic")
    );

    let bad =
        json!({"models": [{"name": "x", "targets": [{"credential": "ghost", "model": "m"}]}]});
    let r = c
        .put(format!("{base}/api/admin/models"))
        .json(&bad)
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), 400);
    assert!(
        r.text()
            .await
            .unwrap()
            .contains("unknown credential 'ghost'")
    );
}

#[tokio::test]
async fn invalid_model_glob_returns_400_and_keeps_the_config() {
    let base = start().await;
    let c = reqwest::Client::new();
    let before = get_config(&base).await;

    let body =
        json!({"models": [{"name": "[", "targets": [{"credential": "base", "model": "*"}]}]});
    let r = c
        .put(format!("{base}/api/admin/models"))
        .json(&body)
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), 400);
    let err: serde_json::Value = r.json().await.unwrap();
    assert!(!err["error"]["message"].as_str().unwrap().is_empty());

    let after = get_config(&base).await;
    assert_eq!(
        serde_json::to_value(&before).unwrap(),
        serde_json::to_value(&after).unwrap()
    );
}

#[tokio::test]
async fn put_settings_updates_router_and_affinity() {
    let base = start().await;
    let r = reqwest::Client::new()
        .put(format!("{base}/api/admin/settings"))
        .json(&json!({
            "port": 0,
            "router": {"num_retries": 2, "request_timeout_secs": 30},
            "affinity": {"enabled": false, "headers": ["x-a"]},
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), 200, "{}", r.text().await.unwrap());
    let cfg = get_config(&base).await;
    assert_eq!(cfg.router.num_retries, 2);
    assert_eq!(cfg.router.request_timeout_secs, Some(30));
    assert!(!cfg.affinity.enabled);
    assert_eq!(cfg.affinity.headers, ["x-a"]);
}

#[tokio::test]
async fn removed_routes_are_gone() {
    let base = start().await;
    let c = reqwest::Client::new();
    let r = c
        .put(format!("{base}/api/admin/routing"))
        .json(&json!({}))
        .send()
        .await
        .unwrap();
    assert!(
        r.status() == 404 || r.status() == 405,
        "/api/admin/routing: {}",
        r.status()
    );
    let r = c
        .post(format!("{base}/api/admin/providers"))
        .json(&credential("p1", "sk-1"))
        .send()
        .await
        .unwrap();
    assert!(
        r.status() == 404 || r.status() == 405,
        "/api/admin/providers: {}",
        r.status()
    );
}

#[tokio::test]
async fn put_admin_config_still_works() {
    let base = start().await;
    let mut cfg = get_config(&base).await;
    cfg.credentials.push(credential("p9", "sk-9"));
    let r = reqwest::Client::new()
        .put(format!("{base}/api/admin/config"))
        .json(&cfg)
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), 200);
    assert_eq!(get_config(&base).await.credentials.len(), 2);
}

#[tokio::test]
async fn error_envelope_matches_proxy_error_wire_body() {
    let base = start().await;
    let r = reqwest::Client::new()
        .delete(format!("{base}/api/admin/credentials/missing"))
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), 400);
    let env: hub_api::ErrorEnvelope = r.json().await.unwrap();
    assert_eq!(env.error.r#type, "bad_request");
    assert!(env.error.message.is_some_and(|m| !m.is_empty()));
}

#[tokio::test]
async fn credential_kinds_lists_every_kind_with_suggested_models() {
    let base = start().await;
    let r = reqwest::get(format!("{base}/api/admin/credential-kinds"))
        .await
        .unwrap();
    assert_eq!(r.status(), 200);
    let body: hub_api::CredentialKindsResponse = r.json().await.unwrap();
    assert_eq!(body.kinds.len(), hub::config::ProviderKind::all().count());
    let go = body.kinds.iter().find(|k| k.kind == "opencode_go").unwrap();
    let suggested: Vec<(&str, &str)> = go
        .suggested_models
        .iter()
        .map(|m| (m.name.as_str(), m.format.as_str()))
        .collect();
    assert_eq!(
        suggested,
        [
            ("minimax-*", "anthropic"),
            ("qwen3.*", "anthropic"),
            ("grok-4.5", "responses"),
            ("gpt-5.6-luna", "responses"),
        ]
    );
    assert!(
        body.kinds
            .iter()
            .filter(|k| k.kind != "opencode_go")
            .all(|k| k.suggested_models.is_empty())
    );
}

#[tokio::test]
async fn catalog_credentials_can_be_added_and_need_a_url() {
    let base = start().await;
    let post = async |body: serde_json::Value| {
        reqwest::Client::new()
            .post(format!("{base}/api/admin/credentials"))
            .json(&body)
            .send()
            .await
            .unwrap()
            .status()
            .as_u16()
    };
    let auth = json!({"type": "api_key", "value": "k"});

    let groq = json!({
        "name": "groq-1", "kind": "groq", "auth": auth,
        "openai_base_url": "https://api.groq.com/openai/v1",
    });
    assert_eq!(post(groq).await, 200);
    let no_url = json!({"name": "mine", "kind": "custom", "auth": auth});
    assert_eq!(post(no_url).await, 400);

    let stored = get_config(&base).await.credentials;
    let names: Vec<(&str, &str)> = stored
        .iter()
        .map(|c| (c.name.as_str(), c.kind.as_str()))
        .collect();
    assert_eq!(names, [("base", "anthropic"), ("groq-1", "groq")]);
}

#[tokio::test]
async fn model_route_says_what_would_serve_a_name() {
    let base = start().await;
    let client = reqwest::Client::new();
    let r = client
        .put(format!("{base}/api/admin/models"))
        .json(&json!({"models": [
            {"name": "smart", "strategy": "round_robin", "targets": [
                {"credential": "base", "model": "claude-a"},
                {"credential": "base", "model": "claude-b"},
            ]},
            {"name": "claude-*", "targets": [{"credential": "base", "model": "*"}]},
        ]}))
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), 200);

    let find = async |model: &str| -> serde_json::Value {
        client
            .get(format!("{base}/api/admin/models/route"))
            .query(&[("model", model)])
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap()
    };
    let to = |model: &str| json!({"credential": "base", "model": model});
    assert_eq!(
        find("smart").await,
        json!({"model": "smart", "strategy": "round_robin", "targets": [to("claude-a"), to("claude-b")]})
    );
    assert_eq!(
        find("claude-x").await,
        json!({"model": "claude-*", "strategy": "failover", "targets": [to("claude-x")]})
    );
    // Names the credential itself, past the model list.
    assert_eq!(
        find("base/other").await,
        json!({"model": null, "strategy": null, "targets": [to("other")]})
    );
    for unserved in ["gpt-5", "typo/other"] {
        assert_eq!(find(unserved).await["targets"], json!([]), "{unserved}");
    }
}
