//! Collected usage routes: `POST /v1/usage/ingest` for collectors (virtual
//! key with `usage.ingest`) and `GET /api/admin/collected-usage/summary` for the
//! web view (session with `usage.read`; all users' rows need `usage.read_all`).

use std::sync::Arc;

use axum::extract::{Query, State};
use axum::routing::{get, post};
use axum::{Extension, Json, Router};
use hub_api::{CollectedUsageSummaryResponse, IngestRequest, IngestResponse};
use serde::Deserialize;

use crate::application::auth::{Authenticator, Principal};
use crate::application::errors::ProxyError;
use crate::application::use_cases::CollectedUsage;
use crate::domain::collected_usage::{CollectedFilter, UsageSourceKind};
use crate::frameworks::auth::{require_api_key, require_session, with_permissions};

const DAY_MS: i64 = 86_400_000;

pub fn build_collected_router(
    svc: Arc<CollectedUsage>,
    authenticator: Arc<dyn Authenticator>,
) -> Router {
    let ingest = with_permissions(
        Router::new().route("/v1/usage/ingest", post(ingest_handler)),
        &["usage.ingest"],
    )
    .route_layer(axum::middleware::from_fn_with_state(
        authenticator.clone(),
        require_api_key,
    ));
    let summary = with_permissions(
        Router::new().route("/api/admin/collected-usage/summary", get(summary_handler)),
        &["usage.read"],
    )
    .route_layer(axum::middleware::from_fn_with_state(
        authenticator,
        require_session,
    ));
    ingest.merge(summary).with_state(svc)
}

#[utoipa::path(
    post,
    path = "/v1/usage/ingest",
    request_body = IngestRequest,
    responses(
        (status = 200, description = "Rows stored", body = IngestResponse),
        (status = 400, description = "A row is invalid or the batch is too large; nothing stored"),
        (status = 401, description = "Missing or invalid virtual key"),
        (status = 403, description = "The key lacks usage.ingest"),
    ),
    tag = "Collected usage"
)]
pub async fn ingest_handler(
    State(svc): State<Arc<CollectedUsage>>,
    Extension(caller): Extension<Principal>,
    Json(req): Json<IngestRequest>,
) -> Result<Json<IngestResponse>, ProxyError> {
    Ok(Json(svc.ingest(caller.user_id, req).await?))
}

#[derive(Deserialize)]
pub struct SummaryQuery {
    from_ms: Option<i64>,
    to_ms: Option<i64>,
    machine: Option<String>,
    source: Option<String>,
    model: Option<String>,
    project: Option<String>,
    user: Option<i64>,
}

#[utoipa::path(
    get,
    path = "/api/admin/collected-usage/summary",
    params(
        ("from_ms" = Option<i64>, Query, description = "Start (epoch ms); default 30 days before to_ms"),
        ("to_ms" = Option<i64>, Query, description = "End (epoch ms); default now"),
        ("machine" = Option<String>, Query, description = "Only this machine"),
        ("source" = Option<String>, Query, description = "Only this tool: opencode, claude_code or codex"),
        ("model" = Option<String>, Query, description = "Only this model"),
        ("project" = Option<String>, Query, description = "Only this project directory"),
        ("user" = Option<i64>, Query, description = "Only this user id; another user's needs usage.read_all"),
    ),
    responses(
        (status = 200, description = "Collected usage in total and by day, machine, model and project", body = CollectedUsageSummaryResponse),
        (status = 400, description = "Unknown source"),
        (status = 401, description = "Not signed in"),
        (status = 403, description = "Lacks usage.read"),
    ),
    tag = "Collected usage"
)]
pub async fn summary_handler(
    State(svc): State<Arc<CollectedUsage>>,
    Extension(caller): Extension<Principal>,
    Query(q): Query<SummaryQuery>,
) -> Result<Json<CollectedUsageSummaryResponse>, ProxyError> {
    let to = q
        .to_ms
        .unwrap_or_else(|| chrono::Utc::now().timestamp_millis());
    let from = q.from_ms.unwrap_or(to.saturating_sub(30 * DAY_MS));
    let user = caller.usage_of(q.user)?;
    let source = q
        .source
        .map(|s| {
            UsageSourceKind::parse(&s)
                .ok_or_else(|| ProxyError::BadRequest(format!("unknown source '{s}'")))
        })
        .transpose()?;
    let filter = CollectedFilter {
        machine: q.machine,
        source,
        model: q.model,
        project: q.project,
    };
    Ok(Json(svc.summary(from, to, user, &filter).await?))
}
