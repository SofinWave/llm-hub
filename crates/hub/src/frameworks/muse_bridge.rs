//! HTTP surface of the browser extension: its WebSocket, the finished-video
//! files, the admin endpoints, and the MCP endpoint (in `frameworks::mcp`).
//! `/bridge/extension/ws` and `/mcp` take virtual keys with
//! `extension.connect` and `mcp.use`. Everything acts for the caller only:
//! their browser, their jobs, their videos.

use std::sync::Arc;
use std::time::Duration;

use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post, put};
use axum::{Extension, Json, Router};
use futures::{SinkExt, StreamExt};
use hub_api::{
    ExtensionInfo, MuseBridgeStatusDto, MuseVideoInfo, MuseVideoJobDto, MuseVideoSettingsRequest,
};

use crate::adapters::bridge::protocol::{FromExtension, ToExtension};
use crate::adapters::bridge::{BridgeHub, BridgeRegistry};
use crate::application::auth::{Authenticator, Principal};
use crate::application::errors::ProxyError;
use crate::application::ports::{BridgeStatus, McpStore, MuseBridgeSettings};
use crate::application::use_cases::{JobView, MuseVideoJobs};
use crate::frameworks::auth::{
    bearer, require_api_key, require_session, session_token, with_permissions,
};

/// Largest WebSocket frame from the extension (chunks are ≤ 512 KiB decoded).
const MAX_WS_MESSAGE: usize = 2 * 1024 * 1024;
/// The WebSocket subprotocol; the extension offers it next to
/// `key.<virtual key>`, which keeps the key out of logged URLs.
const WS_PROTOCOL: &str = "llm-hub.v1";
const WS_KEY_PREFIX: &str = "key.";
const CONNECT_PERMISSION: &str = "extension.connect";
const HELLO_WITHIN: Duration = Duration::from_secs(10);

#[derive(Clone)]
pub struct MuseState {
    pub bridges: Arc<BridgeRegistry>,
    pub jobs: Arc<MuseVideoJobs>,
    pub settings: Arc<dyn MuseBridgeSettings>,
    pub mcp: Arc<dyn McpStore>,
    pub authenticator: Arc<dyn Authenticator>,
    /// How long `muse_generate_video` waits before returning a job id.
    pub generate_wait: Duration,
    /// How often a connected extension is pinged and its key checked again.
    pub heartbeat: Duration,
}

pub fn build_muse_router(state: MuseState) -> Router {
    let admin = with_permissions(
        Router::new().route("/api/admin/extension", get(info_handler)),
        &[CONNECT_PERMISSION],
    )
    .merge(with_permissions(
        Router::new().route(
            "/api/admin/extension/muse-video/settings",
            put(settings_handler),
        ),
        &["settings.write"],
    ))
    .merge(crate::frameworks::mcp::admin_routes())
    .route_layer(axum::middleware::from_fn_with_state(
        state.authenticator.clone(),
        require_session,
    ));
    let mcp = with_permissions(
        Router::new().route(
            "/mcp",
            post(crate::frameworks::mcp::mcp_handler)
                .fallback(|| async { StatusCode::METHOD_NOT_ALLOWED }),
        ),
        &["mcp.use"],
    )
    .route_layer(axum::middleware::from_fn_with_state(
        state.authenticator.clone(),
        require_api_key,
    ));
    let own_checks = Router::new()
        .route("/bridge/extension/ws", get(ws_handler))
        .route("/muse-videos/:name", get(video_handler));
    admin.merge(mcp).merge(own_checks).with_state(state)
}

/// The virtual key offered as a `key.…` WebSocket subprotocol.
fn ws_key(headers: &HeaderMap) -> Option<String> {
    headers
        .get(header::SEC_WEBSOCKET_PROTOCOL)?
        .to_str()
        .ok()?
        .split(',')
        .find_map(|p| p.trim().strip_prefix(WS_KEY_PREFIX))
        .map(str::to_string)
}

/// The key's owner, if the key is valid and may connect an extension.
async fn extension_user(auth: &dyn Authenticator, key: Option<&str>) -> Result<i64, ProxyError> {
    let caller = auth.by_api_key(key).await?;
    if !caller.permissions.has(CONNECT_PERMISSION) {
        return Err(ProxyError::Forbidden(format!(
            "this needs the '{CONNECT_PERMISSION}' permission"
        )));
    }
    Ok(caller.user_id)
}

async fn ws_handler(
    State(s): State<MuseState>,
    headers: HeaderMap,
    ws: WebSocketUpgrade,
) -> Response {
    let key = ws_key(&headers);
    let user = match extension_user(s.authenticator.as_ref(), key.as_deref()).await {
        Ok(user) => user,
        Err(e) => return e.into_response(),
    };
    let from_extension = headers
        .get(header::ORIGIN)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|o| o.starts_with("chrome-extension://"));
    if !from_extension {
        return (
            StatusCode::FORBIDDEN,
            "only the Chrome extension may connect",
        )
            .into_response();
    }
    ws.protocols([WS_PROTOCOL])
        .max_message_size(MAX_WS_MESSAGE)
        .on_upgrade(move |socket| run_session(s, user, key, socket))
}

fn parse(text: &str) -> Option<FromExtension> {
    match serde_json::from_str(text) {
        Ok(m) => Some(m),
        Err(e) => {
            tracing::warn!(error = %e, "muse bridge: unreadable frame from extension");
            None
        }
    }
}

async fn run_session(s: MuseState, user: i64, key: Option<String>, socket: WebSocket) {
    let hub: Arc<BridgeHub> = s.bridges.for_user(user);
    let (mut sink, mut stream) = socket.split();
    let hello = tokio::time::timeout(HELLO_WITHIN, stream.next()).await;
    let Ok(Some(Ok(Message::Text(text)))) = hello else {
        return;
    };
    let Some(FromExtension::Hello { version, tab }) = parse(&text) else {
        return;
    };
    tracing::info!(%version, ?tab, "muse bridge: extension connected");
    let (session, mut frames) = hub.connect(version, tab);
    let mut heartbeat = tokio::time::interval(s.heartbeat);
    heartbeat.tick().await;
    loop {
        tokio::select! {
            frame = frames.recv() => {
                // None: this session was replaced or dropped.
                let Some(frame) = frame else { break };
                let Ok(text) = serde_json::to_string(&frame) else { continue };
                if sink.send(Message::Text(text)).await.is_err() {
                    break;
                }
            }
            msg = stream.next() => match msg {
                Some(Ok(Message::Text(text))) => {
                    if let Some(m) = parse(&text) {
                        hub.on_message(session, m);
                    }
                }
                Some(Ok(Message::Close(_))) | Some(Err(_)) | None => break,
                Some(Ok(_)) => {}
            },
            _ = heartbeat.tick() => {
                // Revoking the key ends the session; a database hiccup does not.
                if let Err(ProxyError::Unauthorized(_) | ProxyError::Forbidden(_)) =
                    extension_user(s.authenticator.as_ref(), key.as_deref()).await
                {
                    tracing::info!(user, "muse bridge: key no longer valid");
                    break;
                }
                let ping = serde_json::to_string(&ToExtension::Ping).unwrap_or_default();
                if sink.send(Message::Text(ping)).await.is_err() {
                    break;
                }
            }
        }
    }
    let _ = sink.close().await;
    hub.disconnect(session);
    tracing::info!("muse bridge: extension disconnected");
}

/// `<YYYYMMDD>-<HHMMSS>-<8 hex>.(mp4|webm|bin)` — the names `FsVideoFiles`
/// writes. Anything else (including `..` or `/`) is not served.
pub fn is_video_file_name(name: &str) -> bool {
    let Some((stem, ext)) = name.rsplit_once('.') else {
        return false;
    };
    let parts: Vec<&str> = stem.split('-').collect();
    let digits = |s: &str, n: usize| s.len() == n && s.bytes().all(|b| b.is_ascii_digit());
    matches!(ext, "mp4" | "webm" | "bin")
        && parts.len() == 3
        && digits(parts[0], 8)
        && digits(parts[1], 6)
        && parts[2].len() == 8
        && parts[2].bytes().all(|b| b.is_ascii_hexdigit())
}

/// Videos open for their owner. Ones from before owners were recorded open
/// for whoever may change the hub's settings, as they did then.
fn may_open(s: &MuseState, caller: &Principal, name: &str) -> bool {
    match s.jobs.video_owner(name) {
        Some(owner) => owner == caller.user_id,
        None => caller.permissions.has("settings.write"),
    }
}

async fn video_handler(
    State(s): State<MuseState>,
    headers: HeaderMap,
    Path(name): Path<String>,
) -> Response {
    // A browser opens the link with its session, an MCP client with its key.
    let session = session_token(&headers);
    let caller = match s.authenticator.by_session(session.as_deref()).await {
        Ok(p) => Ok(p),
        Err(_) => {
            s.authenticator
                .by_api_key(bearer(&headers).as_deref())
                .await
        }
    };
    let caller = match caller {
        Ok(p) => p,
        Err(e) => return e.into_response(),
    };
    if !is_video_file_name(&name) || !may_open(&s, &caller, &name) {
        return StatusCode::NOT_FOUND.into_response();
    }
    let path = s.jobs.videos_dir().join(&name);
    let Ok(file) = tokio::fs::File::open(&path).await else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let mime = match name.rsplit_once('.').map(|(_, e)| e) {
        Some("mp4") => "video/mp4",
        Some("webm") => "video/webm",
        _ => "application/octet-stream",
    };
    let len = file.metadata().await.map(|m| m.len()).ok();
    let body = axum::body::Body::from_stream(tokio_util::io::ReaderStream::new(file));
    let mut resp = (StatusCode::OK, [(header::CONTENT_TYPE, mime)], body).into_response();
    if let Some(len) = len
        && let Ok(v) = header::HeaderValue::from_str(&len.to_string())
    {
        resp.headers_mut().insert(header::CONTENT_LENGTH, v);
    }
    resp
}

pub fn status_dto(st: BridgeStatus) -> MuseBridgeStatusDto {
    MuseBridgeStatusDto {
        connected: st.connected,
        extension_version: st.extension_version,
        tab: st.tab.and_then(|t| {
            serde_json::to_value(t)
                .ok()
                .and_then(|v| v.as_str().map(str::to_string))
        }),
        busy: st.busy,
        queue_len: st.queue_len as u32,
        last_error: st.last_error,
    }
}

pub fn job_dto(v: JobView) -> MuseVideoJobDto {
    MuseVideoJobDto {
        job_id: v.job_id,
        state: serde_json::to_value(v.state)
            .ok()
            .and_then(|s| s.as_str().map(str::to_string))
            .unwrap_or_default(),
        progress: v.progress,
        prompt: v.prompt,
        created_at_ms: v.created_at_ms,
        path: v.path,
        file_name: v.file_name,
        reply_text: v.reply_text,
        error_code: v.error_code,
        error: v.error,
    }
}

async fn info(s: &MuseState, user: i64) -> Result<ExtensionInfo, ProxyError> {
    Ok(ExtensionInfo {
        status: status_dto(s.jobs.bridge_status(user)),
        muse_video: MuseVideoInfo {
            job_timeout_secs: s.settings.job_timeout_secs().await?,
            videos_dir: s.jobs.videos_dir().display().to_string(),
            inputs_dir: s.jobs.inputs_dir().display().to_string(),
            recent: s.jobs.list(user, 20).into_iter().map(job_dto).collect(),
        },
    })
}

#[utoipa::path(
    get,
    path = "/api/admin/extension",
    responses(
        (status = 200, description = "The caller's browser extension and what it did recently", body = ExtensionInfo),
    ),
    tag = "Extension"
)]
pub(crate) async fn info_handler(
    State(s): State<MuseState>,
    Extension(caller): Extension<Principal>,
) -> Result<Json<ExtensionInfo>, ProxyError> {
    Ok(Json(info(&s, caller.user_id).await?))
}

#[utoipa::path(
    put,
    path = "/api/admin/extension/muse-video/settings",
    request_body = MuseVideoSettingsRequest,
    responses(
        (status = 200, description = "Settings saved", body = ExtensionInfo),
        (status = 400, description = "Timeout out of range", body = hub_api::ErrorEnvelope),
    ),
    tag = "Extension"
)]
pub(crate) async fn settings_handler(
    State(s): State<MuseState>,
    Extension(caller): Extension<Principal>,
    Json(req): Json<MuseVideoSettingsRequest>,
) -> Result<Json<ExtensionInfo>, ProxyError> {
    s.settings
        .set_job_timeout_secs(req.job_timeout_secs)
        .await?;
    Ok(Json(info(&s, caller.user_id).await?))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn video_names() {
        assert!(is_video_file_name("20261214-093000-abcd1234.mp4"));
        assert!(is_video_file_name("20261214-093000-abcd1234.webm"));
        for bad in [
            "x.mp4",
            "..%2Fproxy.db",
            "../20261214-093000-abcd1234.mp4",
            "20261214-093000-abcd1234.json",
            "20261214-093000-abcd123g.mp4",
            "20261214-093000-abcd1234-x.mp4",
        ] {
            assert!(!is_video_file_name(bad), "{bad}");
        }
    }
}
