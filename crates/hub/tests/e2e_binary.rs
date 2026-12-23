#![cfg(feature = "pg-tests")]
//! End to end: the real `llm-hub` binary against a real Postgres, driven only
//! over HTTP and signals, with a mock LLM provider upstream.

use std::path::PathBuf;
use std::process::{Child, Command, ExitStatus, Output, Stdio};
use std::time::Duration;

use base64::Engine;
use hub::adapters::pricing::PricingStore;
use hub::adapters::storage::pg::pricing::PgPricingStore;
use reqwest::StatusCode;
use serde_json::{Value, json};
use shared::adapters::clock::SystemClock;
use shared::application::ports::Clock;
use shared::domain::entities::ModelPricing;
use shared::domain::value_objects::{ModelId, PricePerToken};
use sqlx::PgPool;
use wiremock::matchers::{body_partial_json, header, method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

/// 32 zero bytes, base64.
const MASTER_KEY: &str = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
const PASSWORD: &str = "correct horse battery";

struct TempHome(PathBuf);

impl TempHome {
    fn new() -> Self {
        let dir = std::env::temp_dir().join(format!("llm-hub-e2e-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        Self(dir)
    }
}

impl Drop for TempHome {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn command(pool: &PgPool, home: &TempHome) -> Command {
    let base = std::env::var("DATABASE_URL").expect("DATABASE_URL for pg tests");
    let (server, _) = base.rsplit_once('/').unwrap();
    let options = pool.connect_options();
    let database = options.get_database().unwrap();
    let mut cmd = Command::new(env!("CARGO_BIN_EXE_llm-hub"));
    cmd.env("DATABASE_URL", format!("{server}/{database}"))
        .env("LLM_HUB_MASTER_KEY", MASTER_KEY)
        .env("HOME", &home.0)
        .env_remove("LLM_HUB_ADMIN_USERNAME")
        .env_remove("LLM_HUB_ADMIN_PASSWORD")
        .env_remove("LLM_HUB_DATA_DIR")
        .env_remove("XDG_DATA_HOME")
        .env_remove("CLI_ROUTER_BIND")
        .env_remove("CLI_ROUTER_CONTAINER");
    cmd
}

/// Prices `e2e-upstream`, dated today: the server then has no reason to sync
/// from LiteLLM, so the test never leaves this machine.
async fn seed_pricing(pool: &PgPool) {
    PgPricingStore::new(pool.clone())
        .upsert_many(&[ModelPricing {
            lookup_key: "e2e-upstream".into(),
            model: ModelId::new("e2e-upstream").unwrap(),
            provider_id: "e2e".into(),
            input_rate: PricePerToken::new(0.001).unwrap(),
            output_rate: PricePerToken::new(0.01).unwrap(),
            cache_read_rate: None,
            cache_write_rate: None,
            cache_write_1h_rate: None,
            last_synced: SystemClock.today(),
        }])
        .await
        .unwrap();
}

struct Server {
    child: Child,
    base: String,
    http: reqwest::Client,
}

impl Server {
    async fn start(mut cmd: Command) -> Self {
        let port = std::net::TcpListener::bind("127.0.0.1:0")
            .unwrap()
            .local_addr()
            .unwrap()
            .port();
        let child = cmd
            .env("CLI_ROUTER_PORT", port.to_string())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("spawn llm-hub");
        let mut server = Self {
            child,
            base: format!("http://127.0.0.1:{port}"),
            http: reqwest::Client::new(),
        };
        for _ in 0..600 {
            if let Ok(r) = server.http.get(server.url("/healthz")).send().await {
                assert_eq!(r.status(), 200);
                return server;
            }
            if let Some(status) = server.child.try_wait().unwrap() {
                panic!("llm-hub exited while starting: {status}");
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        panic!("llm-hub did not answer /healthz");
    }

    fn url(&self, path: &str) -> String {
        format!("{}{path}", self.base)
    }

    async fn login(&self) -> String {
        let (status, body) = self
            .call(
                "POST",
                "/auth/login",
                "",
                json!({"username": "root", "password": PASSWORD}),
            )
            .await;
        assert_eq!(status, 200, "{body}");
        body["token"].as_str().unwrap().to_string()
    }

    async fn call(&self, verb: &str, path: &str, token: &str, body: Value) -> (StatusCode, Value) {
        let mut req = self
            .http
            .request(verb.parse().unwrap(), self.url(path))
            .bearer_auth(token);
        if !body.is_null() {
            req = req.json(&body);
        }
        let resp = req.send().await.unwrap();
        let status = resp.status();
        let text = resp.text().await.unwrap();
        let value = serde_json::from_str(&text).unwrap_or(Value::String(text));
        (status, value)
    }

    /// Sends SIGTERM, as Docker does, and waits for the process to end.
    async fn stop(mut self) -> ExitStatus {
        let killed = Command::new("kill")
            .args(["-TERM", &self.child.id().to_string()])
            .status()
            .unwrap();
        assert!(killed.success());
        for _ in 0..200 {
            if let Some(status) = self.child.try_wait().unwrap() {
                return status;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        panic!("llm-hub ignored SIGTERM");
    }
}

impl Drop for Server {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

async fn upstream() -> MockServer {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .and(path("/v1/chat/completions"))
        .and(header("authorization", "Bearer upstream-secret"))
        .and(body_partial_json(json!({"model": "e2e-upstream"})))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({
            "id": "c1", "object": "chat.completion", "created": 1, "model": "e2e-upstream",
            "choices": [{"index": 0, "finish_reason": "stop",
                         "message": {"role": "assistant", "content": "pong"}}],
            "usage": {"prompt_tokens": 10, "completion_tokens": 2, "total_tokens": 12}
        })))
        .mount(&server)
        .await;
    server
}

fn chat(model: &str) -> Value {
    json!({"model": model, "messages": [{"role": "user", "content": "ping"}]})
}

fn credential(upstream: &MockServer) -> Value {
    json!({
        "name": "mock", "kind": "custom",
        "auth": {"type": "bearer", "value": "upstream-secret"},
        "openai_base_url": format!("{}/v1", upstream.uri())
    })
}

#[sqlx::test(migrations = "./migrations")]
async fn a_configured_hub_serves_bills_and_survives_a_restart(pool: PgPool) {
    seed_pricing(&pool).await;
    let home = TempHome::new();
    let upstream = upstream().await;

    let mut first = command(&pool, &home);
    first
        .env("LLM_HUB_ADMIN_USERNAME", "root")
        .env("LLM_HUB_ADMIN_PASSWORD", PASSWORD);
    let hub = Server::start(first).await;

    let (status, _) = hub
        .call("GET", "/api/admin/status", "nope", Value::Null)
        .await;
    assert_eq!(status, 401);
    let admin = hub.login().await;

    let (status, body) = hub
        .call(
            "POST",
            "/api/admin/credentials",
            &admin,
            credential(&upstream),
        )
        .await;
    assert!(status.is_success(), "{status} {body}");
    let (status, body) = hub
        .call(
            "PUT",
            "/api/admin/models",
            &admin,
            json!({"models": [
                {"name": "smart", "targets": [{"credential": "mock", "model": "e2e-upstream"}]},
                {"name": "secret", "targets": [{"credential": "mock", "model": "e2e-upstream"}]}
            ]}),
        )
        .await;
    assert_eq!(status, 200, "{body}");
    let (status, body) = hub
        .call(
            "PUT",
            "/api/admin/quota",
            &admin,
            json!({"quota": [{"provider": "mock", "window": "rolling:1h", "max_requests": 2}]}),
        )
        .await;
    assert_eq!(status, 200, "{body}");
    let (status, body) = hub
        .call(
            "POST",
            "/api/admin/keys",
            &admin,
            json!({"name": "app", "permissions": ["llm.invoke:smart"]}),
        )
        .await;
    assert!(status.is_success(), "{status} {body}");
    let key = body["key"].as_str().unwrap().to_string();

    let (status, _) = hub
        .call(
            "POST",
            "/v1/chat/completions",
            "sk-hub-unknown",
            chat("smart"),
        )
        .await;
    assert_eq!(status, 401);
    let (status, _) = hub
        .call("POST", "/v1/chat/completions", &key, chat("secret"))
        .await;
    assert_eq!(status, 403, "the key only covers `smart`");
    let (status, body) = hub
        .call("POST", "/v1/chat/completions", &key, chat("smart"))
        .await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(body["choices"][0]["message"]["content"], "pong");

    // The same model for an Anthropic client, translated both ways.
    let (status, body) = hub
        .call(
            "POST",
            "/v1/messages",
            &key,
            json!({"model": "smart", "max_tokens": 5,
                   "messages": [{"role": "user", "content": "ping"}]}),
        )
        .await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(body["content"][0]["text"], "pong");
    assert_eq!(body["usage"]["input_tokens"], 10);

    // Stopping writes out the queued request rows.
    assert!(hub.stop().await.success());

    let hub = Server::start(command(&pool, &home)).await;
    let admin = hub.login().await;
    let (status, body) = hub
        .call("GET", "/api/admin/requests/recent", &admin, Value::Null)
        .await;
    assert_eq!(status, 200);
    let items = body["items"].as_array().unwrap();
    assert_eq!(items.len(), 2, "{body}");
    for item in items {
        assert_eq!(item["provider"], "mock");
        assert_eq!(item["status"], "completed");
        assert_eq!(item["input_tokens"], 10);
        assert_eq!(item["output_tokens"], 2);
        let cost = item["cost_usd"].as_f64().unwrap();
        assert!((cost - 0.03).abs() < 1e-9, "10*0.001 + 2*0.01, got {cost}");
    }

    // Two requests used the quota before the restart; it still counts them.
    let (_, body) = hub
        .call("GET", "/api/admin/quota/status", &admin, Value::Null)
        .await;
    assert_eq!(body["quotas"][0]["requests"]["used"], 2, "{body}");
    assert_eq!(body["quotas"][0]["requests"]["state"], "rejecting");
    let (status, body) = hub
        .call("POST", "/v1/chat/completions", &key, chat("smart"))
        .await;
    assert_eq!(status, 429, "{body}");
    assert_eq!(upstream.received_requests().await.unwrap().len(), 2);
    assert!(hub.stop().await.success());
}

/// `codex login` leaves the tokens in `~/.codex/auth.json`; the OpenAI sign-in
/// imports them from there.
#[sqlx::test(migrations = "./migrations")]
async fn openai_sign_in_imports_the_codex_login_file(pool: PgPool) {
    seed_pricing(&pool).await;
    let home = TempHome::new();
    let mut cmd = command(&pool, &home);
    cmd.env("LLM_HUB_ADMIN_USERNAME", "root")
        .env("LLM_HUB_ADMIN_PASSWORD", PASSWORD);
    let hub = Server::start(cmd).await;
    let admin = hub.login().await;
    let (status, body) = hub
        .call(
            "POST",
            "/api/admin/credentials",
            &admin,
            json!({"name": "codex", "kind": "codex", "auth": {"type": "bearer", "value": "old"}}),
        )
        .await;
    assert!(status.is_success(), "{status} {body}");

    let start = json!({"credential_name": "codex"});
    let complete = json!({"credential_name": "codex", "state_id": "", "code": ""});
    let route = |step: &str| format!("/api/admin/oauth/openai/{step}");

    let (_, body) = hub
        .call("POST", &route("start"), &admin, start.clone())
        .await;
    let hint = body["authorization_url"].as_str().unwrap();
    assert!(hint.contains("codex login"), "{hint}");
    let (status, body) = hub
        .call("POST", &route("complete"), &admin, complete.clone())
        .await;
    assert_eq!(status, 200);
    assert_eq!(body["success"], false);
    assert!(body["error"].as_str().unwrap().contains("auth.json"));

    // An access token valid until 2033, so the refresh task leaves it alone.
    let claims = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(r#"{"exp":2000000000}"#);
    let access = format!("h.{claims}.s");
    let codex = home.0.join(".codex");
    std::fs::create_dir_all(&codex).unwrap();
    std::fs::write(
        codex.join("auth.json"),
        json!({"tokens": {"access_token": access, "refresh_token": "rt-1"}}).to_string(),
    )
    .unwrap();

    let (_, body) = hub.call("POST", &route("start"), &admin, start).await;
    let hint = body["authorization_url"].as_str().unwrap();
    assert!(hint.contains("Found"), "{hint}");
    let (_, body) = hub.call("POST", &route("complete"), &admin, complete).await;
    assert_eq!(body["success"], true, "{body}");
    let auth = &body["config"]["credentials"][0]["auth"];
    assert_eq!(auth["type"], "openai_oauth");
    assert_eq!(auth["access_token"], access);
    assert_eq!(auth["refresh_token"], "rt-1");
    assert!(hub.stop().await.success());
}

fn import(pool: &PgPool, home: &TempHome, proxy_db: &std::path::Path) -> Output {
    command(pool, home)
        .arg("import-sqlite")
        .arg("--proxy-db")
        .arg(proxy_db)
        .output()
        .unwrap()
}

#[sqlx::test(migrations = "./migrations")]
async fn import_sqlite_reports_the_counts_and_refuses_a_second_run(pool: PgPool) {
    let home = TempHome::new();
    let db = home.0.join("proxy.db");
    let conn = rusqlite::Connection::open(&db).unwrap();
    conn.execute_batch(include_str!("fixtures/sqlite_v18.sql"))
        .unwrap();
    conn.pragma_update(None, "user_version", 18).unwrap();
    drop(conn);

    let out = import(&pool, &home, &db);
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    assert!(
        String::from_utf8_lossy(&out.stdout).contains(
            "imported: 4 credentials, 2 models, 1 quota rules, 3 requests, 0 pricing rows"
        )
    );

    let again = import(&pool, &home, &db);
    assert_eq!(again.status.code(), Some(1));
    assert!(String::from_utf8_lossy(&again.stderr).contains("not empty"));
}

/// Runs `apps/web/e2e` (Playwright) against this hub.
#[sqlx::test(migrations = "./migrations")]
#[ignore = "needs bun and a browser: mise run test:e2e"]
async fn the_web_ui_drives_the_hub_in_a_browser(pool: PgPool) {
    seed_pricing(&pool).await;
    let home = TempHome::new();
    let upstream = upstream().await;
    let mut cmd = command(&pool, &home);
    cmd.env("LLM_HUB_ADMIN_USERNAME", "root")
        .env("LLM_HUB_ADMIN_PASSWORD", PASSWORD);
    let hub = Server::start(cmd).await;

    let status = tokio::process::Command::new("bun")
        .args(["x", "playwright", "test"])
        .current_dir(concat!(env!("CARGO_MANIFEST_DIR"), "/../../apps/web"))
        .env("PROXY_URL", &hub.base)
        .env("E2E_PASSWORD", PASSWORD)
        .env("E2E_UPSTREAM_URL", format!("{}/v1", upstream.uri()))
        .status()
        .await
        .expect("run bun");
    assert!(status.success());
    assert!(hub.stop().await.success());
}
