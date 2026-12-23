//! Admin endpoints that act or report rather than edit a config section:
//! credential test, sign-ins, quota status, account usage, usage summary.

mod common;

use hub::config::FormatMode;
use serde_json::{Value, json};
use wiremock::matchers::{body_partial_json, header, method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

async fn post(base: &str, route: &str, body: Value) -> (u16, Value) {
    let r = reqwest::Client::new()
        .post(format!("{base}{route}"))
        .json(&body)
        .send()
        .await
        .unwrap();
    (r.status().as_u16(), r.json().await.unwrap())
}

async fn get(base: &str, route: &str) -> Value {
    let r = reqwest::get(format!("{base}{route}")).await.unwrap();
    assert_eq!(r.status(), 200, "{route}");
    r.json().await.unwrap()
}

#[tokio::test]
async fn testing_a_credential_pings_it_and_reports_what_came_back() {
    let upstream = MockServer::start().await;
    let ping = |model: &str, status: u16| {
        Mock::given(method("POST"))
            .and(path("/v1/messages"))
            .and(header("x-api-key", "test-key"))
            .and(body_partial_json(json!({"model": model, "max_tokens": 1})))
            .respond_with(ResponseTemplate::new(status).set_body_json(json!({})))
    };
    ping("good", 200).mount(&upstream).await;
    ping("bad", 401).mount(&upstream).await;
    let cfg = common::config(
        vec![
            common::credential("up", &upstream.uri()),
            common::credential("down", "http://127.0.0.1:1"),
        ],
        vec![],
    );
    let proxy = common::start_with_config(cfg).await;
    let test = |name: &'static str, model: &'static str| {
        let base = proxy.base.clone();
        async move {
            let route = format!("/api/admin/credentials/{name}/test");
            post(&base, &route, json!({ "model": model })).await.1
        }
    };

    let v = test("up", "good").await;
    assert_eq!(
        (&v["success"], &v["status_code"]),
        (&json!(true), &json!(200))
    );
    let v = test("up", "bad").await;
    assert_eq!(
        (&v["success"], &v["status_code"]),
        (&json!(false), &json!(401))
    );
    for name in ["down", "missing"] {
        let v = test(name, "good").await;
        assert_eq!(v["success"], false);
        assert_eq!(v["status_code"], Value::Null);
        assert!(!v["error"].as_str().unwrap().is_empty());
    }
}

#[tokio::test]
async fn an_anthropic_sign_in_starts_with_a_link_and_refuses_an_unknown_state() {
    let proxy = common::start_with_config(common::config_with_models()).await;
    let start = json!({"credential_name": "base"});
    let (status, v) = post(&proxy.base, "/api/admin/oauth/anthropic/start", start).await;
    assert_eq!(status, 200);
    let state = v["state_id"].as_str().unwrap();
    let url = v["authorization_url"].as_str().unwrap();
    assert!(url.contains(&format!("state={state}")), "{url}");

    for provider in ["anthropic", "muse"] {
        let route = format!("/api/admin/oauth/{provider}/complete");
        let body = json!({"credential_name": "base", "state_id": "forged", "code": "c"});
        let (status, v) = post(&proxy.base, &route, body).await;
        assert_eq!(status, 200);
        assert_eq!(v["success"], false, "{provider}");
        assert_eq!(v["config"], Value::Null);
    }
}

#[tokio::test]
async fn reports_are_empty_before_any_request() {
    let proxy = common::start_with_config(common::config_with_models()).await;
    let v = get(&proxy.base, "/api/admin/quota/status").await;
    assert_eq!(v, json!({"quotas": []}));
    let v = get(&proxy.base, "/api/admin/account/usage").await;
    assert_eq!(v["providers"], json!([]));
    let v = get(&proxy.base, "/api/admin/usage/summary?from=0&to=86400000").await;
    assert_eq!(v["models"], json!([]));
}

#[tokio::test]
async fn format_mode_round_trips_and_an_unknown_one_is_refused() {
    let mut anthropic = common::credential("a", "http://127.0.0.1:1");
    anthropic.format_mode = FormatMode::Anthropic;
    let mut openai = common::credential("o", "http://127.0.0.1:1");
    openai.format_mode = FormatMode::OpenAi;
    let proxy = common::start_with_config(common::config(vec![anthropic, openai], vec![])).await;

    let mut cfg = get(&proxy.base, "/api/admin/config").await;
    assert_eq!(cfg["credentials"][0]["format_mode"], "anthropic");
    assert_eq!(cfg["credentials"][1]["format_mode"], "openai");
    let http = reqwest::Client::new();
    let put = |body: Value| {
        http.put(format!("{}/api/admin/config", proxy.base))
            .json(&body)
            .send()
    };
    assert_eq!(put(cfg.clone()).await.unwrap().status(), 200);
    let after = get(&proxy.base, "/api/admin/config").await;
    assert_eq!(after["credentials"][1]["format_mode"], "openai");

    cfg["credentials"][0]["format_mode"] = json!("soap");
    let r = put(cfg).await.unwrap();
    assert_eq!(r.status(), 400);
    let body: Value = r.json().await.unwrap();
    assert!(body["error"]["message"].as_str().unwrap().contains("soap"));
}
