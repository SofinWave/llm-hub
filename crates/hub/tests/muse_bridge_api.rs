//! muse.ai bridge over real sockets: the extension WebSocket (a scripted fake
//! extension), the admin endpoints, video files, and the MCP endpoint.

use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use futures::{SinkExt, StreamExt};
use hub::adapters::bridge::BridgeRegistry;
use hub::adapters::storage::FsVideoFiles;
use hub::adapters::storage::memory_mcp::InMemoryMcpStore;
use hub::adapters::storage::memory_muse_bridge::InMemoryMuseBridgeStore;
use hub::application::auth::{Authenticator, PermissionSet, Principal};
use hub::application::errors::ProxyError;
use hub::application::ports::{MuseBridgeSettings, VideoFiles};
use hub::application::use_cases::MuseVideoJobs;
use hub::frameworks::{MuseState, build_muse_router};
use serde_json::{Value, json};
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;

const ADMIN_SESSION: &str = "admin-session";
const VIEWER_SESSION: &str = "viewer-session";

/// Ann (1) and Bob (2) each hold a key; Ann's second key may do nothing.
const ANN_KEY: &str = "sk-hub-ann";
const BOB_KEY: &str = "sk-hub-bob";
const BARE_KEY: &str = "sk-hub-bare";

#[derive(Default)]
struct TestAuth {
    revoked: AtomicBool,
}

fn someone(user_id: i64, permissions: &[&str]) -> Result<Principal, ProxyError> {
    Ok(Principal {
        user_id,
        username: format!("user-{user_id}"),
        api_key_id: None,
        permissions: PermissionSet::from_names(permissions.iter().map(|p| p.to_string())),
    })
}

#[async_trait::async_trait]
impl Authenticator for TestAuth {
    async fn by_api_key(&self, raw: Option<&str>) -> Result<Principal, ProxyError> {
        match raw {
            _ if self.revoked.load(Ordering::SeqCst) => {
                Err(ProxyError::Unauthorized("revoked".into()))
            }
            Some(ANN_KEY) => someone(1, &["extension.connect", "mcp.use"]),
            Some(BOB_KEY) => someone(2, &["extension.connect", "mcp.use"]),
            Some(BARE_KEY) => someone(1, &["usage.ingest"]),
            _ => Err(ProxyError::Unauthorized("bad key".into())),
        }
    }

    async fn by_session(&self, token: Option<&str>) -> Result<Principal, ProxyError> {
        match token {
            Some(ADMIN_SESSION) => someone(
                1,
                &[
                    "extension.connect",
                    "mcp.use",
                    "settings.write",
                    "usage.read_all",
                ],
            ),
            Some(VIEWER_SESSION) => someone(2, &["mcp.use"]),
            _ => Err(ProxyError::Unauthorized("not signed in".into())),
        }
    }
}

struct App {
    base: String,
    addr: std::net::SocketAddr,
    dir: PathBuf,
    auth: Arc<TestAuth>,
}

async fn start(generate_wait: Duration) -> App {
    let dir = std::env::temp_dir().join(format!("muse-api-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let settings: Arc<dyn MuseBridgeSettings> = Arc::new(InMemoryMuseBridgeStore::new());
    let files: Arc<dyn VideoFiles> = Arc::new(FsVideoFiles::new(dir.clone()));
    let bridges = Arc::new(BridgeRegistry::new());
    let auth = Arc::new(TestAuth::default());
    let state = MuseState {
        bridges: bridges.clone(),
        jobs: Arc::new(MuseVideoJobs::new(
            bridges,
            files,
            settings.clone(),
            reqwest::Client::new(),
            50,
        )),
        settings,
        mcp: Arc::new(InMemoryMcpStore::default()),
        authenticator: auth.clone(),
        generate_wait,
        heartbeat: Duration::from_millis(100),
    };
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        axum::serve(listener, build_muse_router(state))
            .await
            .unwrap();
    });
    App {
        base: format!("http://{addr}"),
        addr,
        dir,
        auth,
    }
}

type Ws =
    tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>;

async fn ws_connect(app: &App, key: &str, origin: &str) -> Result<Ws, u16> {
    let mut req = format!("ws://{}/bridge/extension/ws", app.addr)
        .into_client_request()
        .unwrap();
    req.headers_mut().insert("origin", origin.parse().unwrap());
    let offered = format!("llm-hub.v1, key.{key}");
    req.headers_mut()
        .insert("sec-websocket-protocol", offered.parse().unwrap());
    match tokio_tungstenite::connect_async(req).await {
        Ok((ws, resp)) => {
            // Chrome drops the connection unless one offer is picked.
            assert_eq!(resp.headers()["sec-websocket-protocol"], "llm-hub.v1");
            Ok(ws)
        }
        Err(tokio_tungstenite::tungstenite::Error::Http(resp)) => Err(resp.status().as_u16()),
        Err(e) => panic!("{e}"),
    }
}

async fn extension(app: &App) -> Ws {
    let mut ws = ws_connect(app, ANN_KEY, "chrome-extension://abc")
        .await
        .unwrap();
    send(
        &mut ws,
        json!({"type":"hello","version":"0.1.0","tab":"ready"}),
    )
    .await;
    // Let the server register the session.
    for _ in 0..50 {
        if info(app).await["status"]["connected"] == true {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    ws
}

async fn send(ws: &mut Ws, v: Value) {
    ws.send(Message::Text(v.to_string())).await.unwrap();
}

/// Next non-ping frame from the proxy.
async fn recv(ws: &mut Ws) -> Option<Value> {
    loop {
        let msg = tokio::time::timeout(Duration::from_secs(5), ws.next())
            .await
            .ok()??;
        match msg {
            Ok(Message::Text(t)) => {
                let v: Value = serde_json::from_str(&t).unwrap();
                if v["type"] != "ping" {
                    return Some(v);
                }
            }
            Ok(Message::Close(_)) | Err(_) => return None,
            Ok(_) => {}
        }
    }
}

/// Answer the next job with a 3-byte "video" after `delay`.
async fn serve_one_video(ws: &mut Ws, delay: Duration) {
    let job = recv(ws).await.expect("job frame");
    assert_eq!(job["type"], "job");
    let id = job["job"].as_str().unwrap().to_string();
    send(ws, json!({"type":"progress","job":id,"note":"rendering"})).await;
    tokio::time::sleep(delay).await;
    send(
        ws,
        json!({"type":"video_begin","job":id,"mime":"video/mp4","size":3}),
    )
    .await;
    send(
        ws,
        json!({"type":"video_chunk","job":id,"seq":0,"data_b64":"AQID"}),
    )
    .await;
    send(
        ws,
        json!({"type":"video_end","job":id,"reply_text":"Here is your video"}),
    )
    .await;
}

async fn info(app: &App) -> Value {
    reqwest::Client::new()
        .get(format!("{}/api/admin/extension", app.base))
        .bearer_auth(ADMIN_SESSION)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap()
}

async fn mcp(app: &App, body: Value) -> reqwest::Response {
    mcp_as(app, ANN_KEY, body).await
}

async fn mcp_as(app: &App, key: &str, body: Value) -> reqwest::Response {
    reqwest::Client::new()
        .post(format!("{}/mcp", app.base))
        .bearer_auth(key)
        .json(&body)
        .send()
        .await
        .unwrap()
}

async fn call(app: &App, tool: &str, args: Value) -> Value {
    call_as(app, ANN_KEY, tool, args).await
}

async fn call_as(app: &App, key: &str, tool: &str, args: Value) -> Value {
    let resp = mcp_as(
        app,
        key,
        json!({"jsonrpc":"2.0","id":7,"method":"tools/call","params":{"name":tool,"arguments":args}}),
    )
    .await;
    let v: Value = resp.json().await.unwrap();
    v["result"].clone()
}

// ── WebSocket ──────────────────────────────────────────────────────────

#[tokio::test]
async fn ws_rejects_wrong_token() {
    let app = start(Duration::from_secs(1)).await;
    assert_eq!(
        ws_connect(&app, "nope", "chrome-extension://abc")
            .await
            .err(),
        Some(401)
    );
}

#[tokio::test]
async fn ws_rejects_non_extension_origin() {
    let app = start(Duration::from_secs(1)).await;
    assert_eq!(
        ws_connect(&app, ANN_KEY, "https://evil.example")
            .await
            .err(),
        Some(403)
    );
}

#[tokio::test]
async fn ws_hello_marks_bridge_connected() {
    let app = start(Duration::from_secs(1)).await;
    assert_eq!(info(&app).await["status"]["connected"], false);
    let _ws = extension(&app).await;
    let st = info(&app).await["status"].clone();
    assert_eq!(st["connected"], true);
    assert_eq!(st["tab"], "ready");
    assert_eq!(st["extension_version"], "0.1.0");
}

#[tokio::test]
async fn revoking_the_key_disconnects_the_extension() {
    let app = start(Duration::from_secs(1)).await;
    let mut ws = extension(&app).await;
    app.auth.revoked.store(true, Ordering::SeqCst);
    assert!(recv(&mut ws).await.is_none(), "socket closed");
    assert_eq!(info(&app).await["status"]["connected"], false);
    assert_eq!(
        ws_connect(&app, ANN_KEY, "chrome-extension://abc")
            .await
            .err(),
        Some(401)
    );
}

#[tokio::test]
async fn keys_need_the_permission_for_what_they_open() {
    let app = start(Duration::from_secs(1)).await;
    assert_eq!(
        ws_connect(&app, BARE_KEY, "chrome-extension://abc")
            .await
            .err(),
        Some(403)
    );
    let ping = json!({"jsonrpc":"2.0","id":1,"method":"ping"});
    assert_eq!(mcp_as(&app, BARE_KEY, ping).await.status(), 403);
}

#[tokio::test]
async fn a_key_only_reaches_its_owners_browser_and_videos() {
    let app = start(Duration::from_secs(5)).await;
    let mut ws = extension(&app).await;
    let bobs = call_as(&app, BOB_KEY, "muse_generate_video", json!({"prompt":"x"})).await;
    assert!(tool_text(&bobs).contains("bridge_unavailable"), "{bobs}");

    let ext = tokio::spawn(async move {
        serve_one_video(&mut ws, Duration::ZERO).await;
        ws
    });
    let anns = call(&app, "muse_generate_video", json!({"prompt":"a cat"})).await;
    let _ws = ext.await.unwrap();
    let id = anns["structuredContent"]["job_id"].clone();
    let got = call_as(&app, BOB_KEY, "muse_get_video", json!({"job_id": id})).await;
    assert!(tool_text(&got).contains("unknown job"), "{got}");
    let listed = call_as(&app, BOB_KEY, "muse_list_videos", json!({})).await;
    assert_eq!(
        listed["structuredContent"]["videos"]
            .as_array()
            .unwrap()
            .len(),
        1,
        "only his own failed one"
    );

    let url = anns["structuredContent"]["url"].as_str().unwrap();
    for (token, status) in [
        (ANN_KEY, 200),
        (ADMIN_SESSION, 200),
        (BOB_KEY, 404),
        (VIEWER_SESSION, 404),
    ] {
        let resp = reqwest::Client::new()
            .get(url)
            .bearer_auth(token)
            .send()
            .await
            .unwrap();
        assert_eq!(resp.status(), status, "{token}");
    }
}

#[tokio::test]
async fn settings_put_validates_timeout() {
    let app = start(Duration::from_secs(1)).await;
    let client = reqwest::Client::new();
    let url = format!("{}/api/admin/extension/muse-video/settings", app.base);
    let bad = client
        .put(&url)
        .bearer_auth(ADMIN_SESSION)
        .json(&json!({"job_timeout_secs": 5}))
        .send()
        .await
        .unwrap();
    assert_eq!(bad.status(), 400);
    let ok: Value = client
        .put(&url)
        .bearer_auth(ADMIN_SESSION)
        .json(&json!({"job_timeout_secs": 600}))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(ok["muse_video"]["job_timeout_secs"], 600);
}

#[tokio::test]
async fn the_admin_routes_need_their_permissions() {
    let app = start(Duration::from_secs(1)).await;
    let url = format!("{}/api/admin/extension", app.base);
    let client = reqwest::Client::new();
    assert_eq!(client.get(&url).send().await.unwrap().status(), 401);
    let viewer = client.get(&url).bearer_auth(VIEWER_SESSION).send().await;
    assert_eq!(viewer.unwrap().status(), 403);
}

// ── Video files ────────────────────────────────────────────────────────

#[tokio::test]
async fn a_video_without_a_recorded_owner_needs_settings_write() {
    let app = start(Duration::from_secs(1)).await;
    std::fs::create_dir_all(app.dir.join("muse-videos")).unwrap();
    std::fs::write(
        app.dir.join("muse-videos/20261214-093000-abcd1234.mp4"),
        b"\x01\x02\x03",
    )
    .unwrap();
    let resp = reqwest::Client::new()
        .get(format!(
            "{}/muse-videos/20261214-093000-abcd1234.mp4",
            app.base
        ))
        .bearer_auth(ADMIN_SESSION)
        .send()
        .await
        .unwrap();
    assert_eq!(resp.status(), 200);
    let other = reqwest::Client::new()
        .get(resp.url().clone())
        .bearer_auth(ANN_KEY)
        .send()
        .await
        .unwrap();
    assert_eq!(other.status(), 404);
    assert_eq!(resp.headers()["content-type"], "video/mp4");
    assert_eq!(resp.bytes().await.unwrap().as_ref(), b"\x01\x02\x03");
}

#[tokio::test]
async fn video_route_rejects_traversal() {
    let app = start(Duration::from_secs(1)).await;
    for name in [
        "..%2Fproxy.db",
        "x.mp4",
        "20261214-093000-abcd1234.json",
        "20261214-093000-00000000.mp4",
    ] {
        let resp = reqwest::Client::new()
            .get(format!("{}/muse-videos/{name}", app.base))
            .bearer_auth(ADMIN_SESSION)
            .send()
            .await
            .unwrap();
        assert_eq!(resp.status(), 404, "{name}");
    }
}

// ── MCP ────────────────────────────────────────────────────────────────

#[tokio::test]
async fn initialize_returns_capabilities_and_session_header() {
    let app = start(Duration::from_secs(1)).await;
    let resp = mcp(
        &app,
        json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"t","version":"1"}}}),
    )
    .await;
    assert!(resp.headers().contains_key("mcp-session-id"));
    let v: Value = resp.json().await.unwrap();
    assert_eq!(v["id"], 1);
    assert_eq!(v["result"]["protocolVersion"], "2025-03-26");
    assert!(v["result"]["capabilities"]["tools"].is_object());
    assert_eq!(v["result"]["serverInfo"]["name"], "llm-hub");
}

#[tokio::test]
async fn requires_bearer_token() {
    let app = start(Duration::from_secs(1)).await;
    let resp = reqwest::Client::new()
        .post(format!("{}/mcp", app.base))
        .bearer_auth("wrong")
        .json(&json!({"jsonrpc":"2.0","id":1,"method":"ping"}))
        .send()
        .await
        .unwrap();
    assert_eq!(resp.status(), 401);
}

#[tokio::test]
async fn notification_is_accepted_with_202() {
    let app = start(Duration::from_secs(1)).await;
    let resp = mcp(
        &app,
        json!({"jsonrpc":"2.0","method":"notifications/initialized"}),
    )
    .await;
    assert_eq!(resp.status(), 202);
    assert!(resp.bytes().await.unwrap().is_empty());
}

#[tokio::test]
async fn unknown_method_and_get_are_rejected() {
    let app = start(Duration::from_secs(1)).await;
    let v: Value = mcp(
        &app,
        json!({"jsonrpc":"2.0","id":3,"method":"resources/list"}),
    )
    .await
    .json()
    .await
    .unwrap();
    assert_eq!(v["error"]["code"], -32601);
    let get = reqwest::Client::new()
        .get(format!("{}/mcp", app.base))
        .bearer_auth(ANN_KEY)
        .send()
        .await
        .unwrap();
    assert_eq!(get.status(), 405);
}

#[tokio::test]
async fn tools_list_has_five_tools_with_schemas() {
    let app = start(Duration::from_secs(1)).await;
    let v: Value = mcp(&app, json!({"jsonrpc":"2.0","id":2,"method":"tools/list"}))
        .await
        .json()
        .await
        .unwrap();
    let tools = v["result"]["tools"].as_array().unwrap();
    let names: Vec<&str> = tools.iter().map(|t| t["name"].as_str().unwrap()).collect();
    assert_eq!(
        names,
        [
            "muse_generate_video",
            "muse_get_video",
            "muse_list_videos",
            "muse_cancel_video",
            "muse_bridge_status"
        ]
    );
    for t in tools {
        assert_eq!(t["inputSchema"]["type"], "object", "{}", t["name"]);
    }
}

#[tokio::test]
async fn generate_video_returns_path_when_done_within_wait() {
    let app = start(Duration::from_secs(5)).await;
    let mut ws = extension(&app).await;
    let ext = tokio::spawn(async move {
        serve_one_video(&mut ws, Duration::ZERO).await;
        ws
    });
    let result = call(
        &app,
        "muse_generate_video",
        json!({"prompt":"a cat surfing","aspect_ratio":"9:16"}),
    )
    .await;
    let _ws = ext.await.unwrap();
    assert_eq!(result["isError"], false, "{result}");
    let text = result["content"][0]["text"].as_str().unwrap();
    assert!(text.starts_with("Video ready: "), "{text}");
    assert!(
        text.contains(&format!("http://{}/muse-videos/", app.addr)),
        "{text}"
    );
    assert!(text.contains("muse.ai said: Here is your video"), "{text}");
    let path = result["structuredContent"]["path"].as_str().unwrap();
    assert_eq!(std::fs::read(path).unwrap(), b"\x01\x02\x03");
    // The link serves the same bytes with the MCP Bearer token.
    let url = result["structuredContent"]["url"].as_str().unwrap();
    assert_eq!(
        reqwest::Client::new()
            .get(url)
            .bearer_auth(ANN_KEY)
            .send()
            .await
            .unwrap()
            .bytes()
            .await
            .unwrap()
            .as_ref(),
        b"\x01\x02\x03"
    );
}

#[tokio::test]
async fn generate_video_returns_job_id_when_still_running() {
    let app = start(Duration::from_millis(200)).await;
    let mut ws = extension(&app).await;
    let ext = tokio::spawn(async move {
        serve_one_video(&mut ws, Duration::from_millis(800)).await;
        ws
    });
    let result = call(&app, "muse_generate_video", json!({"prompt":"a cat"})).await;
    assert_eq!(result["isError"], false);
    let text = result["content"][0]["text"].as_str().unwrap();
    assert!(text.starts_with("Still rendering"), "{text}");
    assert!(text.contains("muse_get_video"), "{text}");
    let job_id = result["structuredContent"]["job_id"]
        .as_str()
        .unwrap()
        .to_string();
    let _ws = ext.await.unwrap();
    let done = call(
        &app,
        "muse_get_video",
        json!({"job_id": job_id, "wait_seconds": 5}),
    )
    .await;
    assert_eq!(done["structuredContent"]["state"], "done", "{done}");
    let listed = call(&app, "muse_list_videos", json!({})).await;
    assert_eq!(
        listed["structuredContent"]["videos"][0]["job_id"],
        job_id.as_str()
    );
}

#[tokio::test]
async fn get_unknown_job_is_a_tool_error() {
    let app = start(Duration::from_secs(1)).await;
    let result = call(
        &app,
        "muse_get_video",
        json!({"job_id":"nope","wait_seconds":0}),
    )
    .await;
    assert_eq!(result["isError"], true);
    assert!(
        result["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("unknown job")
    );
}

#[tokio::test]
async fn bad_arguments_are_invalid_params() {
    let app = start(Duration::from_secs(1)).await;
    let v: Value = mcp(
        &app,
        json!({"jsonrpc":"2.0","id":9,"method":"tools/call","params":{"name":"muse_get_video","arguments":{}}}),
    )
    .await
    .json()
    .await
    .unwrap();
    assert_eq!(v["error"]["code"], -32602);
}

#[tokio::test]
async fn bridge_unavailable_is_a_tool_error_with_guidance() {
    let app = start(Duration::from_secs(5)).await;
    let result = call(&app, "muse_generate_video", json!({"prompt":"a cat"})).await;
    assert_eq!(result["isError"], true);
    let text = result["content"][0]["text"].as_str().unwrap();
    assert!(text.contains("Open Chrome"), "{text}");
    assert!(text.contains("bridge_unavailable"), "{text}");
    let status = call(&app, "muse_bridge_status", json!({})).await;
    assert_eq!(status["structuredContent"]["connected"], false);
}

fn tool_text(v: &Value) -> &str {
    v["content"][0]["text"].as_str().unwrap()
}

#[tokio::test]
async fn a_video_can_be_listed_and_cancelled() {
    let app = start(Duration::from_millis(100)).await;
    let v = call(&app, "muse_list_videos", json!({})).await;
    assert!(tool_text(&v).contains("No muse.ai videos"), "{v}");

    // The fake extension never answers, so the job stays open.
    let _ws = extension(&app).await;
    let v = call(&app, "muse_generate_video", json!({"prompt": "a cat"})).await;
    let job = v["structuredContent"]["job_id"]
        .as_str()
        .unwrap()
        .to_string();
    let v = call(&app, "muse_bridge_status", json!({})).await;
    assert!(tool_text(&v).contains("tab ready"), "{v}");

    let v = call(&app, "muse_cancel_video", json!({"job_id": job})).await;
    assert_eq!(v["isError"], false, "{v}");
    let v = call(
        &app,
        "muse_get_video",
        json!({"job_id": job, "wait_seconds": 5}),
    )
    .await;
    assert_eq!(v["isError"], true);
    assert!(tool_text(&v).contains("was cancelled"), "{v}");
    let v = call(&app, "muse_list_videos", json!({"limit": 5})).await;
    assert_eq!(tool_text(&v), format!("{job} · a cat · failed (cancelled)"));

    let v = call(&app, "muse_cancel_video", json!({"job_id": "nope"})).await;
    assert_eq!(v["isError"], true, "{v}");
}

#[tokio::test]
async fn malformed_rpc_gets_a_json_rpc_error() {
    let app = start(Duration::from_millis(50)).await;
    let v: Value = mcp(&app, json!([])).await.json().await.unwrap();
    assert_eq!(v["error"]["code"], -32600);
    let no_name = json!({"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {}});
    let v: Value = mcp(&app, no_name).await.json().await.unwrap();
    assert_eq!(v["error"]["code"], -32602);
    let unknown = json!({"jsonrpc": "2.0", "id": 1, "method": "tools/call",
        "params": {"name": "muse_fly"}});
    let v: Value = mcp(&app, unknown).await.json().await.unwrap();
    assert_eq!(v["error"]["code"], -32602);
}

// ── MCP admin ──────────────────────────────────────────────────────────

async fn admin(app: &App, method: &str, path: &str, session: &str, body: Value) -> (u16, Value) {
    let resp = reqwest::Client::new()
        .request(method.parse().unwrap(), format!("{}{path}", app.base))
        .bearer_auth(session)
        .json(&body)
        .send()
        .await
        .unwrap();
    let status = resp.status().as_u16();
    (status, resp.json().await.unwrap_or_default())
}

#[tokio::test]
async fn a_tool_turned_off_is_neither_offered_nor_run() {
    let app = start(Duration::from_secs(1)).await;
    let path = "/api/admin/mcp/tools/muse_list_videos";
    let off = json!({"enabled": false});
    let (status, _) = admin(&app, "PUT", path, VIEWER_SESSION, off.clone()).await;
    assert_eq!(status, 403);
    let (status, _) = admin(
        &app,
        "PUT",
        "/api/admin/mcp/tools/x",
        ADMIN_SESSION,
        off.clone(),
    )
    .await;
    assert_eq!(status, 404);

    let (status, saved) = admin(&app, "PUT", path, ADMIN_SESSION, off).await;
    assert_eq!(status, 200);
    let tool = |v: &Value| {
        let tools = v["tools"].as_array().unwrap().clone();
        tools
            .into_iter()
            .find(|t| t["name"] == "muse_list_videos")
            .unwrap()
    };
    assert_eq!(tool(&saved)["enabled"], false);
    let list = json!({"jsonrpc":"2.0","id":2,"method":"tools/list"});
    let v: Value = mcp(&app, list).await.json().await.unwrap();
    assert_eq!(v["result"]["tools"].as_array().unwrap().len(), 4);
    let v = call(&app, "muse_list_videos", json!({})).await;
    assert!(tool_text(&v).contains("turned off"), "{v}");

    admin(&app, "PUT", path, ADMIN_SESSION, json!({"enabled": true})).await;
    let v = call(&app, "muse_list_videos", json!({})).await;
    assert_eq!(v["isError"], false);
}

#[tokio::test]
async fn calls_are_recorded_and_shown_to_their_owner() {
    let app = start(Duration::from_secs(1)).await;
    call(&app, "muse_list_videos", json!({})).await;
    call(&app, "muse_get_video", json!({})).await;
    call(&app, "no_such_tool", json!({})).await;
    call_as(
        &app,
        BOB_KEY,
        "muse_generate_video",
        json!({"prompt": "secret"}),
    )
    .await;

    let path = "/api/admin/mcp/calls";
    let (_, all) = admin(&app, "GET", path, ADMIN_SESSION, Value::Null).await;
    let calls = all["calls"].as_array().unwrap();
    let tools: Vec<&str> = calls.iter().map(|c| c["tool"].as_str().unwrap()).collect();
    assert_eq!(
        tools,
        ["muse_generate_video", "muse_get_video", "muse_list_videos"]
    );
    assert!(calls[0]["error"].as_str().unwrap().contains("Open Chrome"));
    assert!(calls[1]["error"].as_str().unwrap().contains("job_id"));
    assert_eq!(calls[2]["error"], Value::Null);
    assert!(!all.to_string().contains("secret"), "prompts are not kept");

    let (_, bobs) = admin(&app, "GET", path, VIEWER_SESSION, Value::Null).await;
    assert_eq!(bobs["calls"].as_array().unwrap().len(), 1);
}
