//! MCP endpoint (`POST /mcp`, Streamable HTTP with plain JSON responses)
//! serving the hub's tools to MCP clients. The caller is the owner of the
//! virtual key, which needs `mcp.use`; tools act for that user only.

use std::time::Duration;

use axum::Extension;
use axum::body::Bytes;
use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, put};
use axum::{Json, Router};
use hub_api::{McpCallDto, McpCallList, McpToolDto, McpToolList, McpToolRequest};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::application::auth::Principal;
use crate::application::errors::ProxyError;
use crate::application::ports::{McpCall, McpCallRecord};
use crate::application::use_cases::{JobState, JobView, StartVideo};
use crate::frameworks::auth::with_permissions;
use crate::frameworks::muse_bridge::{MuseState, status_dto};

const PROTOCOL_VERSION: &str = "2025-06-18";
const SUPPORTED_VERSIONS: &[&str] = &["2025-06-18", "2025-03-26", "2024-11-05"];
const MAX_GET_WAIT_SECS: u64 = 50;
const MAX_ERROR_CHARS: usize = 300;
const SHOWN_CALLS: i64 = 50;

pub async fn mcp_handler(
    State(s): State<MuseState>,
    Extension(caller): Extension<Principal>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    let msg: Value = match serde_json::from_slice(&body) {
        Ok(v) => v,
        Err(e) => return rpc_error(Value::Null, -32700, &format!("parse error: {e}")),
    };
    if msg.is_array() {
        return rpc_error(Value::Null, -32600, "batches are not supported");
    }
    let Some(method) = msg.get("method").and_then(Value::as_str) else {
        // A response or something else we did not ask for.
        return StatusCode::ACCEPTED.into_response();
    };
    let Some(id) = msg.get("id").cloned() else {
        // Notifications (e.g. notifications/initialized) need no answer.
        return StatusCode::ACCEPTED.into_response();
    };
    let params = msg.get("params").cloned().unwrap_or(Value::Null);
    let host = headers
        .get(header::HOST)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("127.0.0.1:8787")
        .to_string();

    match method {
        "initialize" => {
            let asked = params.get("protocolVersion").and_then(Value::as_str);
            let version = asked
                .filter(|v| SUPPORTED_VERSIONS.contains(v))
                .unwrap_or(PROTOCOL_VERSION);
            let mut resp = rpc_result(
                id,
                json!({
                    "protocolVersion": version,
                    "capabilities": { "tools": {} },
                    "serverInfo": { "name": "llm-hub", "version": env!("CARGO_PKG_VERSION") },
                    "instructions": "Make videos with muse.ai in the user's Chrome. muse_generate_video waits about 45 seconds; if the video is not ready, keep calling muse_get_video with the job_id until it is done or failed.",
                }),
            );
            if let Ok(v) = HeaderValue::from_str(&uuid::Uuid::new_v4().to_string()) {
                resp.headers_mut().insert("mcp-session-id", v);
            }
            resp
        }
        "ping" => rpc_result(id, json!({})),
        "tools/list" => match enabled_tools(&s).await {
            Ok(tools) => rpc_result(id, json!({ "tools": tools })),
            Err(e) => rpc_error(id, -32603, &e.to_string()),
        },
        "tools/call" => {
            let Some(name) = params.get("name").and_then(Value::as_str) else {
                return rpc_error(id, -32602, "tools/call needs a tool name");
            };
            let args = params.get("arguments").cloned().unwrap_or(json!({}));
            if !is_tool(name) {
                return rpc_error(id, -32602, &format!("unknown tool: {name}"));
            }
            match logged_call(&s, &caller, name, args, &host).await {
                Ok(result) => rpc_result(id, result),
                Err(ToolCallError::Params(m)) => rpc_error(id, -32602, &m),
            }
        }
        _ => rpc_error(id, -32601, &format!("method not found: {method}")),
    }
}

fn is_tool(name: &str) -> bool {
    let tools = tool_definitions();
    tools
        .as_array()
        .is_some_and(|t| t.iter().any(|t| t["name"] == name))
}

async fn enabled_tools(s: &MuseState) -> Result<Vec<Value>, ProxyError> {
    let off = s.mcp.disabled_tools().await?;
    let mut tools = tool_definitions();
    let tools = tools.as_array_mut().map(std::mem::take).unwrap_or_default();
    Ok(tools
        .into_iter()
        .filter(|t| t["name"].as_str().is_some_and(|n| !off.contains(n)))
        .collect())
}

/// Runs the tool unless it is turned off, and adds the call to the history.
async fn logged_call(
    s: &MuseState,
    caller: &Principal,
    name: &str,
    arguments: Value,
    host: &str,
) -> Result<Value, ToolCallError> {
    let began = std::time::Instant::now();
    let result = match s.mcp.disabled_tools().await {
        Ok(off) if off.contains(name) => Ok(tool_error(&ProxyError::BadRequest(format!(
            "{name} is turned off on this hub."
        )))),
        Ok(_) => call_tool(s, caller.user_id, name, arguments, host).await,
        Err(e) => Ok(tool_error(&e)),
    };
    let error = match &result {
        Ok(v) if v["isError"] == true => v["content"][0]["text"].as_str(),
        Ok(_) => None,
        Err(ToolCallError::Params(m)) => Some(m.as_str()),
    };
    let call = McpCall {
        user_id: caller.user_id,
        api_key_id: caller.api_key_id,
        tool: name.to_string(),
        error: error.map(|e| e.chars().take(MAX_ERROR_CHARS).collect()),
        duration_ms: began.elapsed().as_millis() as i64,
    };
    if let Err(e) = s.mcp.record_call(call).await {
        tracing::warn!(error = %e, tool = name, "could not record an MCP call");
    }
    result
}

/// Session routes for the web UI's MCP page.
pub fn admin_routes() -> Router<MuseState> {
    with_permissions(
        Router::new()
            .route("/api/admin/mcp/tools", get(tools_handler))
            .route("/api/admin/mcp/calls", get(calls_handler)),
        &["mcp.use"],
    )
    .merge(with_permissions(
        Router::new().route("/api/admin/mcp/tools/:name", put(set_tool_handler)),
        &["settings.write"],
    ))
}

async fn tool_list(s: &MuseState) -> Result<Json<McpToolList>, ProxyError> {
    let off = s.mcp.disabled_tools().await?;
    let text = |t: &Value, field: &str| t[field].as_str().unwrap_or_default().to_string();
    let tools = tool_definitions()
        .as_array()
        .into_iter()
        .flatten()
        .map(|t| McpToolDto {
            name: text(t, "name"),
            title: text(t, "title"),
            enabled: !off.contains(&text(t, "name")),
        })
        .collect();
    Ok(Json(McpToolList { tools }))
}

#[utoipa::path(
    get,
    path = "/api/admin/mcp/tools",
    responses((status = 200, description = "The tools MCP clients can be offered", body = McpToolList)),
    tag = "MCP"
)]
pub(crate) async fn tools_handler(
    State(s): State<MuseState>,
) -> Result<Json<McpToolList>, ProxyError> {
    tool_list(&s).await
}

#[utoipa::path(
    put,
    path = "/api/admin/mcp/tools/{name}",
    params(("name" = String, Path, description = "Tool name")),
    request_body = McpToolRequest,
    responses(
        (status = 200, description = "Saved; every tool as it is now", body = McpToolList),
        (status = 404, description = "No such tool"),
    ),
    tag = "MCP"
)]
pub(crate) async fn set_tool_handler(
    State(s): State<MuseState>,
    Path(name): Path<String>,
    Json(req): Json<McpToolRequest>,
) -> Result<Response, ProxyError> {
    if !is_tool(&name) {
        return Ok(StatusCode::NOT_FOUND.into_response());
    }
    s.mcp.set_tool_enabled(&name, req.enabled).await?;
    Ok(tool_list(&s).await?.into_response())
}

#[derive(serde::Deserialize)]
pub(crate) struct CallsQuery {
    user: Option<i64>,
}

#[utoipa::path(
    get,
    path = "/api/admin/mcp/calls",
    params(("user" = Option<i64>, Query, description = "Only this user id; another user's needs usage.read_all")),
    responses((status = 200, description = "The latest tool calls: the caller's own, or everyone's with usage.read_all", body = McpCallList)),
    tag = "MCP"
)]
pub(crate) async fn calls_handler(
    State(s): State<MuseState>,
    Extension(caller): Extension<Principal>,
    Query(q): Query<CallsQuery>,
) -> Result<Json<McpCallList>, ProxyError> {
    let user = caller.usage_of(q.user)?;
    let calls = s.mcp.recent_calls(user, SHOWN_CALLS).await?;
    Ok(Json(McpCallList {
        calls: calls.into_iter().map(call_dto).collect(),
    }))
}

fn call_dto(c: McpCallRecord) -> McpCallDto {
    McpCallDto {
        id: c.id,
        username: c.username,
        key_name: c.key_name,
        tool: c.tool,
        error: c.error,
        duration_ms: c.duration_ms,
        called_at_ms: c.called_at_ms,
    }
}

fn rpc_result(id: Value, result: Value) -> Response {
    axum::Json(json!({ "jsonrpc": "2.0", "id": id, "result": result })).into_response()
}

fn rpc_error(id: Value, code: i64, message: &str) -> Response {
    axum::Json(json!({
        "jsonrpc": "2.0",
        "id": id,
        "error": { "code": code, "message": message }
    }))
    .into_response()
}

enum ToolCallError {
    Params(String),
}

fn args<T: for<'de> Deserialize<'de>>(v: Value) -> Result<T, ToolCallError> {
    serde_json::from_value(v).map_err(|e| ToolCallError::Params(format!("invalid arguments: {e}")))
}

#[derive(Deserialize)]
struct GenerateArgs {
    prompt: String,
    #[serde(default)]
    aspect_ratio: Option<String>,
    #[serde(default)]
    duration_seconds: Option<u32>,
    #[serde(default)]
    first_frame: Option<String>,
}

#[derive(Deserialize)]
struct GetArgs {
    job_id: String,
    #[serde(default)]
    wait_seconds: Option<u64>,
}

#[derive(Deserialize)]
struct ListArgs {
    #[serde(default)]
    limit: Option<usize>,
}

#[derive(Deserialize)]
struct CancelArgs {
    job_id: String,
}

async fn call_tool(
    s: &MuseState,
    user: i64,
    name: &str,
    arguments: Value,
    host: &str,
) -> Result<Value, ToolCallError> {
    let out = match name {
        "muse_generate_video" => {
            let a: GenerateArgs = args(arguments)?;
            // One budget for the whole call (first-frame download included),
            // so it stays under the MCP client's request timeout.
            let began = std::time::Instant::now();
            let started = s
                .jobs
                .start(
                    user,
                    StartVideo {
                        prompt: a.prompt,
                        aspect_ratio: a.aspect_ratio,
                        duration_seconds: a.duration_seconds,
                        first_frame: a.first_frame,
                    },
                )
                .await;
            match started {
                Ok(job) => {
                    let wait = s.generate_wait.saturating_sub(began.elapsed());
                    job_result(s.jobs.wait(user, &job.job_id, wait).await, host)
                }
                Err(e) => tool_error(&e),
            }
        }
        "muse_get_video" => {
            let a: GetArgs = args(arguments)?;
            let wait = a
                .wait_seconds
                .unwrap_or(MAX_GET_WAIT_SECS)
                .min(MAX_GET_WAIT_SECS);
            job_result(
                s.jobs
                    .wait(user, &a.job_id, Duration::from_secs(wait))
                    .await,
                host,
            )
        }
        "muse_list_videos" => {
            let a: ListArgs = args(arguments)?;
            let jobs = s.jobs.list(user, a.limit.unwrap_or(10).clamp(1, 50));
            let lines: Vec<String> = jobs.iter().map(|j| one_line(j, host)).collect();
            let text = if lines.is_empty() {
                "No muse.ai videos since llm-hub started.".to_string()
            } else {
                lines.join("\n")
            };
            let items: Vec<Value> = jobs.iter().map(|j| job_json(j, host)).collect();
            tool_ok(text, json!({ "videos": items }))
        }
        "muse_cancel_video" => {
            let a: CancelArgs = args(arguments)?;
            match s.jobs.cancel(user, &a.job_id) {
                Ok(job) => tool_ok(
                    format!("Cancelling job {}.", job.job_id),
                    job_json(&job, host),
                ),
                Err(e) => tool_error(&e),
            }
        }
        "muse_bridge_status" => {
            let st = status_dto(s.jobs.bridge_status(user));
            let text = if !st.connected {
                guidance("bridge_unavailable").to_string()
            } else {
                match st.tab.as_deref() {
                    Some("signed_out") => guidance("signed_out").to_string(),
                    Some(tab) => format!(
                        "Chrome extension connected (tab {tab}){}.",
                        if st.busy {
                            format!(", rendering, {} waiting", st.queue_len)
                        } else {
                            String::new()
                        }
                    ),
                    None => "Chrome extension connected.".to_string(),
                }
            };
            tool_ok(text, serde_json::to_value(st).unwrap_or_default())
        }
        other => return Err(ToolCallError::Params(format!("unknown tool: {other}"))),
    };
    Ok(out)
}

fn tool_ok(text: String, structured: Value) -> Value {
    json!({
        "content": [{ "type": "text", "text": text }],
        "structuredContent": structured,
        "isError": false,
    })
}

fn tool_error(e: &ProxyError) -> Value {
    let text = match e {
        ProxyError::BadRequest(m) => m.clone(),
        other => other.to_string(),
    };
    json!({ "content": [{ "type": "text", "text": text }], "isError": true })
}

fn video_url(view: &JobView, host: &str) -> Option<String> {
    // The gateway hides the scheme; only a public domain comes without a port.
    let scheme = if host.contains(':') { "http" } else { "https" };
    view.file_name
        .as_ref()
        .map(|f| format!("{scheme}://{host}/muse-videos/{f}"))
}

fn job_json(view: &JobView, host: &str) -> Value {
    let mut v = serde_json::to_value(view).unwrap_or_default();
    if let Some(obj) = v.as_object_mut() {
        obj.insert("url".into(), json!(video_url(view, host)));
    }
    v
}

fn one_line(j: &JobView, host: &str) -> String {
    let state = match j.state {
        JobState::Done => video_url(j, host).unwrap_or_default(),
        JobState::Failed => format!("failed ({})", j.error_code.as_deref().unwrap_or("unknown")),
        JobState::Running => "rendering".into(),
        JobState::Queued => "queued".into(),
    };
    let prompt: String = j.prompt.chars().take(60).collect();
    format!("{} · {} · {}", j.job_id, prompt, state)
}

/// What the user should do about a failure code.
fn guidance(code: &str) -> &'static str {
    match code {
        "bridge_unavailable" | "bridge_disconnected" => {
            "The LLM Hub Chrome extension is not connected. Open Chrome with the extension installed and signed in to muse.ai, then try again."
        }
        "bridge_replaced" => "Another Chrome extension session connected and took over. Try again.",
        "signed_out" => "muse.ai is signed out. Sign in to muse.ai in Chrome, then try again.",
        "quota" => "muse.ai's usage limit is reached. Try again later.",
        "no_video" => "muse.ai answered without a video file.",
        "page_changed" => "The muse.ai page changed and the extension could not drive it.",
        "timeout" => "muse.ai did not deliver a video in time.",
        "cancelled" => "The video was cancelled.",
        _ => "The video could not be made.",
    }
}

fn job_result(view: Result<JobView, ProxyError>, host: &str) -> Value {
    let view = match view {
        Ok(v) => v,
        Err(e) => return tool_error(&e),
    };
    let structured = job_json(&view, host);
    match view.state {
        JobState::Done => {
            let mut text = format!(
                "Video ready: {}\nOpen: {}",
                view.path.as_deref().unwrap_or(""),
                video_url(&view, host).unwrap_or_default()
            );
            if let Some(reply) = view.reply_text.as_deref().filter(|r| !r.trim().is_empty()) {
                text.push_str(&format!("\nmuse.ai said: {reply}"));
            }
            tool_ok(text, structured)
        }
        JobState::Failed => {
            let code = view.error_code.as_deref().unwrap_or("internal");
            let mut text = format!(
                "{} ({code}: {})",
                guidance(code),
                view.error.as_deref().unwrap_or("")
            );
            if let Some(reply) = view.reply_text.as_deref().filter(|r| !r.trim().is_empty()) {
                text.push_str(&format!("\nmuse.ai said: {reply}"));
            }
            json!({
                "content": [{ "type": "text", "text": text }],
                "structuredContent": structured,
                "isError": true,
            })
        }
        JobState::Running | JobState::Queued => {
            let note = view.progress.as_deref().unwrap_or(match view.state {
                JobState::Queued => "queued",
                _ => "rendering",
            });
            tool_ok(
                format!(
                    "Still rendering (job {id}, {note}). Call muse_get_video with job_id \"{id}\" to keep waiting.",
                    id = view.job_id
                ),
                structured,
            )
        }
    }
}

fn tool_definitions() -> Value {
    json!([
        {
            "name": "muse_generate_video",
            "title": "Generate a video with muse.ai",
            "description": "Make a video with muse.ai in the user's signed-in Chrome. Waits about 45 seconds; returns the saved file path and a link when done, otherwise a job_id to pass to muse_get_video. Each call starts a new render and spends muse.ai quota, so do not call it again to retry a running job.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "prompt": { "type": "string", "description": "What the video should show: subject, action, setting, camera, style." },
                    "aspect_ratio": { "type": "string", "description": "Frame shape such as 16:9, 9:16 or 1:1." },
                    "duration_seconds": { "type": "integer", "minimum": 1, "maximum": 60, "description": "Desired length in seconds." },
                    "first_frame": { "type": "string", "description": "Optional starting image: a file name in the llm-hub muse-inputs folder, or an https image URL." }
                },
                "required": ["prompt"]
            }
        },
        {
            "name": "muse_get_video",
            "title": "Wait for a muse.ai video",
            "description": "Wait for a video started by muse_generate_video. Returns the file path and link when done, the error when it failed, or the current progress after wait_seconds.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "job_id": { "type": "string" },
                    "wait_seconds": { "type": "integer", "minimum": 0, "maximum": 50, "description": "How long to wait (default 50)." }
                },
                "required": ["job_id"]
            }
        },
        {
            "name": "muse_list_videos",
            "title": "List recent muse.ai videos",
            "description": "Recent muse.ai video jobs since llm-hub started, newest first, with their files.",
            "inputSchema": {
                "type": "object",
                "properties": { "limit": { "type": "integer", "minimum": 1, "maximum": 50 } }
            }
        },
        {
            "name": "muse_cancel_video",
            "title": "Cancel a muse.ai video",
            "description": "Stop a queued or rendering video.",
            "inputSchema": {
                "type": "object",
                "properties": { "job_id": { "type": "string" } },
                "required": ["job_id"]
            }
        },
        {
            "name": "muse_bridge_status",
            "title": "muse.ai bridge status",
            "description": "Whether the Chrome extension is connected and its muse.ai tab is ready and signed in.",
            "inputSchema": { "type": "object", "properties": {} }
        }
    ])
}
