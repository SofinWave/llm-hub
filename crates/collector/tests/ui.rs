//! The UI's local API over real HTTP, against a mock hub.

use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use collector::config::Config;
use collector::errors::FrameworkError;
use collector::schedule::Scheduler;
use collector::ui::{Paths, TOKEN_HEADER, router};
use serde_json::{Value, json};
use wiremock::matchers::{header, method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

const TOKEN: &str = "test-token";

#[derive(Default)]
struct FakeScheduler(AtomicBool);

impl Scheduler for FakeScheduler {
    fn installed(&self) -> bool {
        self.0.load(Ordering::SeqCst)
    }
    fn set(&self, enabled: bool) -> Result<(), FrameworkError> {
        self.0.store(enabled, Ordering::SeqCst);
        Ok(())
    }
}

struct App {
    base: String,
    dir: PathBuf,
    http: reqwest::Client,
}

impl App {
    async fn start(name: &str) -> Self {
        let dir = std::env::temp_dir().join(format!("collector-ui-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let paths = Paths {
            config: dir.join("collector.toml"),
            state: dir.join("state.json"),
        };
        let app = router(paths, Arc::new(FakeScheduler::default()), TOKEN.into());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        Self {
            base,
            dir,
            http: reqwest::Client::new(),
        }
    }

    async fn call(&self, verb: &str, route: &str, body: Value) -> (u16, Value) {
        let resp = self
            .http
            .request(verb.parse().unwrap(), format!("{}{route}", self.base))
            .header(TOKEN_HEADER, TOKEN)
            .json(&body)
            .send()
            .await
            .unwrap();
        let status = resp.status().as_u16();
        (status, resp.json().await.unwrap_or(Value::Null))
    }

    /// A config whose sources all point into the test's own directory.
    fn write_config(&self, server_url: &str) -> Config {
        let cfg = Config {
            server_url: server_url.into(),
            api_key: "sk-hub-old".into(),
            machine_name: "laptop".into(),
            opencode_db: Some(self.dir.join("none.db")),
            claude_projects: Some(self.dir.join("claude")),
            codex_sessions: Some(self.dir.join("codex")),
        };
        cfg.save(&self.dir.join("collector.toml")).unwrap();
        cfg
    }

    fn saved(&self) -> Option<Config> {
        Config::load(&self.dir.join("collector.toml")).unwrap()
    }
}

impl Drop for App {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

/// A hub that accepts only `key`.
async fn hub(key: &str) -> MockServer {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .and(path("/v1/usage/ingest"))
        .and(header("authorization", format!("Bearer {key}")))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({ "accepted": 1 })))
        .mount(&server)
        .await;
    Mock::given(method("POST"))
        .respond_with(ResponseTemplate::new(401))
        .with_priority(10)
        .mount(&server)
        .await;
    server
}

#[tokio::test]
async fn the_page_is_public_but_the_api_needs_the_token() {
    let app = App::start("token").await;
    let settings = reqwest::get(format!("{}/settings", app.base))
        .await
        .unwrap();
    assert_eq!(settings.status(), 200);
    let page = reqwest::get(&app.base).await.unwrap();
    assert_eq!(page.status(), 200);
    assert!(
        page.headers()["content-security-policy"]
            .to_str()
            .unwrap()
            .contains("frame-ancestors 'none'")
    );

    for (verb, route) in [
        ("GET", "/api/status"),
        ("PUT", "/api/config"),
        ("POST", "/api/sync"),
        ("PUT", "/api/schedule"),
    ] {
        for token in [None, Some("wrong")] {
            let mut req = app
                .http
                .request(verb.parse().unwrap(), format!("{}{route}", app.base));
            if let Some(t) = token {
                req = req.header(TOKEN_HEADER, t);
            }
            assert_eq!(req.send().await.unwrap().status(), 401, "{verb} {route}");
        }
    }
}

#[tokio::test]
async fn a_first_setup_is_checked_against_the_hub_then_saved() {
    let app = App::start("setup").await;
    let hub = hub("sk-hub-good").await;
    let (_, status) = app.call("GET", "/api/status", Value::Null).await;
    assert_eq!(status["config"], Value::Null);
    assert_eq!(status["sources"].as_array().unwrap().len(), 3);

    let mut body =
        json!({ "server_url": hub.uri(), "api_key": "sk-hub-bad", "machine_name": "mac" });
    let (code, err) = app.call("PUT", "/api/config", body.clone()).await;
    assert_eq!(code, 400);
    assert!(err["error"].as_str().unwrap().contains("refused the key"));
    assert_eq!(app.saved(), None, "a refused key must not be saved");

    body["api_key"] = json!(" sk-hub-good ");
    assert_eq!(app.call("PUT", "/api/config", body).await.0, 204);
    assert_eq!(app.saved().unwrap().api_key, "sk-hub-good");
}

#[tokio::test]
async fn an_edit_keeps_the_key_and_the_paths_and_never_shows_the_key() {
    let app = App::start("edit").await;
    let hub = hub("sk-hub-old").await;
    let old = app.write_config(&hub.uri());

    let body = json!({ "server_url": hub.uri(), "api_key": "", "machine_name": "renamed" });
    assert_eq!(app.call("PUT", "/api/config", body).await.0, 204);
    let expected = Config {
        machine_name: "renamed".into(),
        ..old
    };
    assert_eq!(app.saved(), Some(expected));

    let (_, status) = app.call("GET", "/api/status", Value::Null).await;
    assert_eq!(status["config"]["machine_name"], "renamed");
    assert!(!status.to_string().contains("sk-hub-old"));
}

#[tokio::test]
async fn a_sync_reports_each_source_and_moves_last_sent() {
    let app = App::start("sync").await;
    let (code, _) = app.call("POST", "/api/sync", Value::Null).await;
    assert_eq!(code, 400, "nothing to sync with before setup");

    let hub = hub("sk-hub-old").await;
    app.write_config(&hub.uri());
    let project = app.dir.join("claude/p");
    std::fs::create_dir_all(&project).unwrap();
    let line = json!({
        "type": "assistant", "sessionId": "s1", "cwd": "/w", "uuid": "u1",
        "timestamp": "2026-12-01T00:00:00.000Z",
        "message": { "id": "m1", "role": "assistant", "model": "claude-opus-4",
                     "usage": { "input_tokens": 1, "output_tokens": 2 } }
    });
    std::fs::write(project.join("s1.jsonl"), format!("{line}\n")).unwrap();

    let (code, reports) = app.call("POST", "/api/sync", Value::Null).await;
    assert_eq!(code, 200, "{reports}");
    let claude = reports
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["source"] == "claude_code")
        .unwrap();
    assert_eq!(claude["sent"], 1);
    assert_eq!(claude["error"], Value::Null);

    let (_, status) = app.call("GET", "/api/status", Value::Null).await;
    let sources = status["sources"].as_array().unwrap();
    let claude = sources
        .iter()
        .find(|s| s["source"] == "claude_code")
        .unwrap();
    assert_eq!(claude["last_sent_ms"], 1_796_083_200_000_i64);
    assert_eq!(claude["found"], true);
}

#[tokio::test]
async fn the_schedule_can_be_switched() {
    let app = App::start("schedule").await;
    for enabled in [true, false] {
        let (code, _) = app
            .call("PUT", "/api/schedule", json!({ "enabled": enabled }))
            .await;
        assert_eq!(code, 204);
        let (_, status) = app.call("GET", "/api/status", Value::Null).await;
        assert_eq!(status["scheduled"], enabled);
    }
}

#[tokio::test]
async fn an_unreadable_config_is_reported_and_can_be_replaced() {
    let app = App::start("broken").await;
    std::fs::write(app.dir.join("collector.toml"), "not toml").unwrap();
    let (code, status) = app.call("GET", "/api/status", Value::Null).await;
    assert_eq!(code, 200);
    assert!(
        status["config_error"]
            .as_str()
            .unwrap()
            .contains("collector.toml")
    );

    let hub = hub("k").await;
    let body = json!({ "server_url": hub.uri(), "api_key": "k", "machine_name": "m" });
    assert_eq!(app.call("PUT", "/api/config", body).await.0, 204);
    assert!(app.saved().is_some());
}

#[tokio::test]
async fn moving_to_another_hub_forgets_what_the_old_one_has() {
    let app = App::start("move").await;
    let (first, second) = (hub("sk-hub-old").await, hub("sk-hub-old").await);
    app.write_config(&first.uri());
    let state = app.dir.join("state.json");
    std::fs::write(&state, r#"{"codex": 42}"#).unwrap();

    let mut body = json!({ "server_url": format!("{}/", first.uri()), "machine_name": "m" });
    assert_eq!(app.call("PUT", "/api/config", body.clone()).await.0, 204);
    assert!(state.exists(), "same hub: keep the watermarks");

    body["server_url"] = json!(second.uri());
    assert_eq!(app.call("PUT", "/api/config", body).await.0, 204);
    assert!(!state.exists());
}
