//! A catalog provider end to end: resolved from its kind string, routed, given
//! its wire tweaks, and priced under its own name.

use axum::http::HeaderMap;
use bytes::Bytes;
use hub::adapters::providers::build_from_model_list;
use hub::application::ports::Provider;
use hub::config::{
    AuthConfig, CredentialConfig, ModelEntry, ModelTarget, ProviderKind, ProviderMode,
    RoutingStrategy, ThinkingLevel,
};
use std::sync::Arc;
use wiremock::{Mock, MockServer, ResponseTemplate, matchers};

fn router(kind: &str, base_url: String) -> Arc<dyn Provider> {
    let credential = CredentialConfig {
        name: "acct".into(),
        mode: ProviderMode::Enabled,
        kind: ProviderKind::parse(kind).unwrap(),
        auth: AuthConfig::ApiKey {
            value: "secret".into(),
        },
        anthropic_base_url: None,
        openai_base_url: Some(base_url),
        format_mode: Default::default(),
        thinking_mode: Default::default(),
        max_concurrent: None,
        sanitize_empty_tools: false,
        display_name: None,
    };
    let model = ModelEntry {
        name: "*".into(),
        strategy: RoutingStrategy::Failover,
        targets: vec![ModelTarget {
            credential: "acct".into(),
            model: "*".into(),
            thinking_level: ThinkingLevel::Unset,
            thinking_force: false,
            format: None,
        }],
    };
    build_from_model_list(
        &[credential],
        &[model],
        &Default::default(),
        Default::default(),
        reqwest::Client::new(),
        Arc::new(hub::adapters::quota::NoopQuota),
    )
    .unwrap()
}

/// Sends one request through `kind` and returns the body the upstream got.
async fn sent_body(kind: &str) -> serde_json::Value {
    let server = MockServer::start().await;
    Mock::given(matchers::method("POST"))
        .and(matchers::path("/v1/chat/completions"))
        .and(matchers::header("authorization", "Bearer secret"))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({})))
        .expect(1)
        .mount(&server)
        .await;
    // The trailing slash is what a user pasting a URL often leaves in.
    let provider = router(kind, format!("{}/v1/", server.uri()));
    let body = Bytes::from_static(br#"{"model":"m","max_completion_tokens":7,"messages":[]}"#);
    provider
        .forward_openai("/chat/completions", &HeaderMap::new(), body, false)
        .await
        .unwrap();
    let requests = server.received_requests().await.unwrap();
    serde_json::from_slice(&requests[0].body).unwrap()
}

#[tokio::test]
async fn mistral_gets_the_older_max_tokens_field() {
    let body = sent_body("mistral").await;
    assert_eq!(body["max_tokens"], 7);
    assert!(body.get("max_completion_tokens").is_none());
}

#[tokio::test]
async fn groq_and_custom_bodies_are_left_alone() {
    for kind in ["groq", "custom"] {
        let body = sent_body(kind).await;
        assert_eq!(body["max_completion_tokens"], 7, "{kind}");
        assert!(body.get("max_tokens").is_none(), "{kind}");
    }
}

#[test]
fn only_named_catalog_providers_have_a_pricing_prefix() {
    let prefix = |kind| router(kind, "https://example.invalid/v1".into()).pricing_prefix("acct");
    assert_eq!(prefix("groq"), Some("groq"));
    assert_eq!(prefix("custom"), None);
    assert_eq!(prefix("openai"), None);
}

#[test]
fn a_catalog_kind_round_trips_through_serde() {
    let kind: ProviderKind = serde_json::from_str("\"openrouter\"").unwrap();
    assert_eq!(serde_json::to_string(&kind).unwrap(), "\"openrouter\"");
    assert!(serde_json::from_str::<ProviderKind>("\"nope\"").is_err());
}
