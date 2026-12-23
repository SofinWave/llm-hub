//! `llm-hub-collector ui`: settings and status in the browser, served on
//! 127.0.0.1 until the command is stopped.
//!
//! Every page in the user's browser can reach a local port, so each API call
//! must carry a token made for this run. It is in the opened URL's fragment,
//! which browsers never send. The stored key never leaves this process.

use std::path::PathBuf;
use std::sync::Arc;

use axum::extract::{Request, State};
use axum::http::{HeaderValue, StatusCode, header};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post, put};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use tokio::sync::Mutex;

use crate::adapters::gateways::state_file::FileWatermarks;
use crate::application::dto::SourceKind;
use crate::application::ports::WatermarkStore;
use crate::config::{Config, file_warning};
use crate::errors::FrameworkError;
use crate::runner::{check_connection, hostname, source_path, sync};
use crate::schedule::Scheduler;

pub const TOKEN_HEADER: &str = "x-collector-token";
/// Fixed when free: the browser keeps the theme and language per port.
const PORT: u16 = 8790;
const CSP: &str = "default-src 'none'; script-src 'self'; connect-src 'self'; \
                   style-src 'self' 'unsafe-inline'; font-src 'self' data:; \
                   img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'";

#[derive(Debug, Clone)]
pub struct Paths {
    pub config: PathBuf,
    pub state: PathBuf,
}

struct Ui {
    paths: Paths,
    scheduler: Arc<dyn Scheduler>,
    token: String,
    /// One change at a time: a sync, a save or a schedule switch.
    busy: Mutex<()>,
}

#[derive(Debug, Serialize)]
struct StatusBody {
    config: Option<ConfigBody>,
    config_path: String,
    /// Why the config file could not be read, if it exists.
    config_error: Option<String>,
    warnings: Vec<String>,
    /// Suggested machine name for a first setup.
    hostname: Option<String>,
    scheduled: bool,
    sources: Vec<SourceBody>,
}

#[derive(Debug, Serialize)]
struct ConfigBody {
    server_url: String,
    machine_name: String,
}

#[derive(Debug, Serialize)]
struct SourceBody {
    source: &'static str,
    path: String,
    found: bool,
    /// Time of the newest row the hub has acknowledged.
    last_sent_ms: Option<i64>,
}

#[derive(Debug, Deserialize)]
struct SaveBody {
    server_url: String,
    /// Empty keeps the stored key.
    #[serde(default)]
    api_key: String,
    machine_name: String,
}

#[derive(Debug, Deserialize)]
struct ScheduleBody {
    enabled: bool,
}

#[derive(Debug, Serialize)]
struct ReportBody {
    source: &'static str,
    sent: usize,
    error: Option<String>,
}

struct Failure(FrameworkError);

impl<E: Into<FrameworkError>> From<E> for Failure {
    fn from(e: E) -> Self {
        Self(e.into())
    }
}

impl IntoResponse for Failure {
    fn into_response(self) -> Response {
        let body = serde_json::json!({ "error": self.0.to_string() });
        (StatusCode::BAD_REQUEST, Json(body)).into_response()
    }
}

/// The readers and the hub client block, so handlers run them off the runtime.
async fn blocking<T: Send + 'static>(
    f: impl FnOnce() -> Result<T, FrameworkError> + Send + 'static,
) -> Result<T, Failure> {
    let done = tokio::task::spawn_blocking(f).await;
    Ok(done.map_err(std::io::Error::other)??)
}

fn status(ui: &Ui) -> Result<StatusBody, FrameworkError> {
    let (cfg, config_error) = match Config::load(&ui.paths.config) {
        Ok(cfg) => (cfg, None),
        Err(e) => (None, Some(e.to_string())),
    };
    let marks = FileWatermarks::load(&ui.paths.state)?;
    Ok(StatusBody {
        config_path: ui.paths.config.display().to_string(),
        config_error,
        warnings: [
            file_warning(&ui.paths.config),
            cfg.as_ref().and_then(Config::url_warning),
        ]
        .into_iter()
        .flatten()
        .collect(),
        hostname: if cfg.is_none() { hostname() } else { None },
        scheduled: ui.scheduler.installed(),
        sources: SourceKind::ALL
            .into_iter()
            .map(|kind| {
                let path = source_path(kind, cfg.as_ref());
                SourceBody {
                    source: kind.as_str(),
                    found: path.exists(),
                    path: path.display().to_string(),
                    last_sent_ms: Some(marks.get(kind)).filter(|ms| *ms > 0),
                }
            })
            .collect(),
        config: cfg.map(|c| ConfigBody {
            server_url: c.server_url,
            machine_name: c.machine_name,
        }),
    })
}

fn save(ui: &Ui, body: SaveBody) -> Result<(), FrameworkError> {
    // An unreadable file is replaced: this page is how to repair it.
    let old = Config::load(&ui.paths.config).ok().flatten();
    let typed = body.api_key.trim();
    let new_hub = old.as_ref().is_some_and(|c| {
        c.server_url.trim_end_matches('/') != body.server_url.trim().trim_end_matches('/')
    });
    let cfg = Config {
        server_url: body.server_url.trim().to_string(),
        api_key: match &old {
            Some(old) if typed.is_empty() => old.api_key.clone(),
            _ => typed.to_string(),
        },
        machine_name: body.machine_name.trim().to_string(),
        opencode_db: old.as_ref().and_then(|c| c.opencode_db.clone()),
        claude_projects: old.as_ref().and_then(|c| c.claude_projects.clone()),
        codex_sessions: old.and_then(|c| c.codex_sessions),
    };
    cfg.validate()?;
    check_connection(&cfg)?;
    cfg.save(&ui.paths.config)?;
    // The watermarks say what the previous hub has; the new one needs it all.
    if new_hub && ui.paths.state.exists() {
        std::fs::remove_file(&ui.paths.state)?;
    }
    Ok(())
}

async fn get_status(State(ui): State<Arc<Ui>>) -> Result<Json<StatusBody>, Failure> {
    blocking(move || status(&ui)).await.map(Json)
}

async fn put_config(
    State(ui): State<Arc<Ui>>,
    Json(body): Json<SaveBody>,
) -> Result<StatusCode, Failure> {
    let _busy = ui.busy.lock().await;
    let ui = ui.clone();
    blocking(move || save(&ui, body)).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn post_sync(State(ui): State<Arc<Ui>>) -> Result<Json<Vec<ReportBody>>, Failure> {
    let _busy = ui.busy.lock().await;
    let paths = ui.paths.clone();
    let reports = blocking(move || {
        let cfg = Config::load(&paths.config)?
            .ok_or_else(|| FrameworkError::Config("connect to a hub first".into()))?;
        sync(&cfg, &paths.state)
    })
    .await?;
    let body = reports.into_iter().map(|r| ReportBody {
        source: r.kind.as_str(),
        sent: r.sent,
        error: r.error,
    });
    Ok(Json(body.collect()))
}

async fn put_schedule(
    State(ui): State<Arc<Ui>>,
    Json(body): Json<ScheduleBody>,
) -> Result<StatusCode, Failure> {
    let _busy = ui.busy.lock().await;
    let scheduler = ui.scheduler.clone();
    blocking(move || scheduler.set(body.enabled)).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn require_token(State(ui): State<Arc<Ui>>, req: Request, next: Next) -> Response {
    let sent = req.headers().get(TOKEN_HEADER).map(HeaderValue::as_bytes);
    if sent == Some(ui.token.as_bytes()) {
        return next.run(req).await;
    }
    let body = serde_json::json!({
        "error": "this page is out of date; open the link that llm-hub-collector ui printed"
    });
    (StatusCode::UNAUTHORIZED, Json(body)).into_response()
}

fn asset(content_type: &'static str, body: &'static [u8]) -> impl IntoResponse {
    (
        [
            (header::CONTENT_TYPE, content_type),
            // The binary changes between runs; the names do not.
            (header::CACHE_CONTROL, "no-store"),
            (header::CONTENT_SECURITY_POLICY, CSP),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        ],
        body,
    )
}

macro_rules! ui_file {
    ($name:literal) => {
        include_bytes!(concat!(env!("OUT_DIR"), "/", $name))
    };
}

async fn page() -> impl IntoResponse {
    asset("text/html; charset=utf-8", ui_file!("collector.html"))
}

pub fn router(paths: Paths, scheduler: Arc<dyn Scheduler>, token: String) -> Router {
    let ui = Arc::new(Ui {
        paths,
        scheduler,
        token,
        busy: Mutex::new(()),
    });
    let api = Router::new()
        .route("/api/status", get(get_status))
        .route("/api/config", put(put_config))
        .route("/api/sync", post(post_sync))
        .route("/api/schedule", put(put_schedule))
        .route_layer(middleware::from_fn_with_state(ui.clone(), require_token))
        .with_state(ui);
    Router::new()
        .route("/", get(page))
        // A page of the app's own router (apps/web/src/collector/app.tsx).
        .route("/settings", get(page))
        .route(
            "/app.js",
            get(|| async { asset("text/javascript; charset=utf-8", ui_file!("app.js")) }),
        )
        .route(
            "/app.css",
            get(|| async { asset("text/css; charset=utf-8", ui_file!("app.css")) }),
        )
        .merge(api)
}

fn open_browser(url: &str) {
    let opener = if cfg!(target_os = "macos") {
        "open"
    } else {
        "xdg-open"
    };
    // The URL is printed too, so a machine without a browser still works.
    let _ = std::process::Command::new(opener)
        .arg(url)
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status();
}

/// Serves the UI on [`PORT`], or any free one, and opens it; returns only on failure.
pub fn serve(paths: Paths, scheduler: Arc<dyn Scheduler>) -> Result<(), FrameworkError> {
    let token = uuid::Uuid::new_v4().simple().to_string();
    tokio::runtime::Runtime::new()?.block_on(async {
        let listener = match tokio::net::TcpListener::bind(("127.0.0.1", PORT)).await {
            Ok(listener) => listener,
            Err(_) => tokio::net::TcpListener::bind("127.0.0.1:0").await?,
        };
        let url = format!("http://{}/#{token}", listener.local_addr()?);
        println!("llm-hub-collector is open at {url}\nPress Ctrl+C to stop.");
        tokio::task::spawn_blocking(move || open_browser(&url));
        axum::serve(listener, router(paths, scheduler, token)).await?;
        Ok(())
    })
}
