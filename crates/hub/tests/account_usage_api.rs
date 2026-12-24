//! Integration test: GET /api/admin/account/usage with stub adapters.

use std::collections::HashMap;
use std::sync::Arc;

use axum::body::Body;
use axum::extract::State;
use axum::http::{Request, StatusCode};
use axum::routing::get;
use axum::{Json, Router};
use hub::application::errors::ProxyError;
use hub::application::ports::{AccountUsagePort, ModelBreakdownRow, RequestLogReadPort};
use hub::application::use_cases::admin::GetAccountUsage;
use hub::domain::account_usage::{
    AccountBalance, AccountBilling, AccountUsageStatus, BilledModel, BilledPeriod,
    ModelUsageSnapshot, ProviderAccountUsage, UsageWindow,
};
use hub_api::AccountUsageResponse;
use tower::ServiceExt;

struct StubUsage {
    result: Option<Result<ProviderAccountUsage, String>>,
}

impl AccountUsagePort for StubUsage {
    fn fetch_usage(&self) -> Option<Result<ProviderAccountUsage, ProxyError>> {
        self.result.as_ref().map(|r| match r {
            Ok(usage) => Ok(usage.clone()),
            Err(msg) => Err(ProxyError::UpstreamUsage {
                provider: "stub".to_string(),
                message: msg.clone(),
            }),
        })
    }
}

/// Per-model rows and the month's cost the request log answers with.
#[derive(Default)]
struct StubRead {
    rows: Vec<ModelBreakdownRow>,
    upstream: Vec<(String, f64)>,
    monthly_cost: f64,
}
#[async_trait::async_trait]
impl RequestLogReadPort for StubRead {
    async fn total_count(&self) -> Result<u64, ProxyError> {
        Ok(0)
    }
    async fn count_by_provider(
        &self,
    ) -> Result<std::collections::BTreeMap<String, u64>, ProxyError> {
        Ok(std::collections::BTreeMap::new())
    }
    async fn count_by_status(&self) -> Result<std::collections::BTreeMap<String, u64>, ProxyError> {
        Ok(std::collections::BTreeMap::new())
    }
    async fn recent(
        &self,
        _: u32,
        _: u32,
        _: &hub::domain::RequestScope,
    ) -> Result<Vec<hub::domain::RequestRow>, ProxyError> {
        Ok(vec![])
    }
    async fn count_in(&self, _: &hub::domain::RequestScope) -> Result<u64, ProxyError> {
        Ok(0)
    }
    async fn summarize(
        &self,
        _: i64,
        _: i64,
        _: &hub::domain::RequestScope,
    ) -> Result<hub::domain::UsageSummary, ProxyError> {
        Ok(hub::domain::UsageSummary {
            from_ms: 0,
            to_ms: 0,
            daily: vec![],
            models: vec![],
        })
    }
    async fn quota_seed(
        &self,
        _: i64,
    ) -> Result<Vec<hub::application::ports::QuotaSeedRow>, ProxyError> {
        Ok(vec![])
    }
    async fn count_translations(
        &self,
    ) -> Result<hub::application::ports::TranslationCounts, ProxyError> {
        Ok(hub::application::ports::TranslationCounts::default())
    }
    async fn model_breakdown(
        &self,
        _: &str,
        _: i64,
        _: i64,
    ) -> Result<Vec<ModelBreakdownRow>, ProxyError> {
        Ok(self
            .rows
            .iter()
            .map(|r| ModelBreakdownRow {
                model: r.model.clone(),
                ..*r
            })
            .collect())
    }
    async fn upstream_costs(
        &self,
        _: &str,
        _: i64,
        _: i64,
    ) -> Result<Vec<(String, f64)>, ProxyError> {
        Ok(self.upstream.clone())
    }
    async fn monthly_cost(&self, _: &str) -> Result<f64, ProxyError> {
        Ok(self.monthly_cost)
    }
}

async fn handler(State(uc): State<Arc<GetAccountUsage>>) -> Json<AccountUsageResponse> {
    Json(uc.execute().await)
}

#[tokio::test]
async fn account_usage_endpoint_returns_merged_providers() {
    let usage = ProviderAccountUsage {
        provider: "zai".to_string(),
        status: AccountUsageStatus::Available,
        plan: Some("pro".to_string()),
        windows: vec![UsageWindow {
            label: "5h Token".to_string(),
            used_pct: 40.0,
            used: Some(16_000_000),
            limit: Some(40_000_000),
            resets_at_ms: Some(1_746_300_000_000),
            sub_items: vec![],
        }],
        model_usage: Some(ModelUsageSnapshot {
            total_tokens: 12_500_000,
            total_calls: 1_234,
            period_start_ms: 1_746_220_800_000,
            period_end_ms: 1_746_292_800_000,
            model_breakdown: vec![],
        }),
        billing: None,
    };

    let mut map = HashMap::new();
    map.insert(
        "zai".to_string(),
        Arc::new(StubUsage {
            result: Some(Ok(usage)),
        }) as Arc<dyn AccountUsagePort>,
    );
    map.insert(
        "anthropic".to_string(),
        Arc::new(StubUsage { result: None }) as Arc<dyn AccountUsagePort>,
    );

    let uc = Arc::new(GetAccountUsage::new(
        Arc::new(map),
        Arc::new(StubRead::default()),
    ));
    let app = Router::new()
        .route("/api/admin/account/usage", get(handler))
        .with_state(uc);

    let req = Request::builder()
        .uri("/api/admin/account/usage")
        .body(Body::empty())
        .unwrap();
    let resp = app.oneshot(req).await.unwrap();

    assert_eq!(resp.status(), StatusCode::OK);
    let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX)
        .await
        .unwrap();
    let parsed: AccountUsageResponse = serde_json::from_slice(&bytes).unwrap();

    assert_eq!(parsed.providers.len(), 2);
    // Sorted alphabetically: anthropic first, zai second.
    assert_eq!(parsed.providers[0].provider, "anthropic");
    assert_eq!(
        parsed.providers[0].status,
        hub_api::ProviderUsageStatus::NotSupported
    );
    assert_eq!(parsed.providers[1].provider, "zai");
    assert_eq!(
        parsed.providers[1].status,
        hub_api::ProviderUsageStatus::Available
    );
    assert_eq!(parsed.providers[1].plan.as_deref(), Some("pro"));
    assert_eq!(parsed.providers[1].windows.len(), 1);
    assert!(parsed.providers[1].model_usage.is_some());
}

#[tokio::test]
async fn account_usage_endpoint_returns_error_provider() {
    let mut map = HashMap::new();
    map.insert(
        "broken".to_string(),
        Arc::new(StubUsage {
            result: Some(Err("timeout".to_string())),
        }) as Arc<dyn AccountUsagePort>,
    );

    let uc = Arc::new(GetAccountUsage::new(
        Arc::new(map),
        Arc::new(StubRead::default()),
    ));
    let app = Router::new()
        .route("/api/admin/account/usage", get(handler))
        .with_state(uc);

    let req = Request::builder()
        .uri("/api/admin/account/usage")
        .body(Body::empty())
        .unwrap();
    let resp = app.oneshot(req).await.unwrap();

    assert_eq!(resp.status(), StatusCode::OK);
    let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX)
        .await
        .unwrap();
    let parsed: AccountUsageResponse = serde_json::from_slice(&bytes).unwrap();

    assert_eq!(parsed.providers.len(), 1);
    assert_eq!(
        parsed.providers[0].status,
        hub_api::ProviderUsageStatus::Error
    );
}

/// A provider that reports no model usage still gets it, from our own log.
#[tokio::test]
async fn the_request_log_fills_in_model_usage_and_monthly_cost() {
    let quiet = ProviderAccountUsage {
        provider: "ds".to_string(),
        status: AccountUsageStatus::Available,
        plan: None,
        windows: vec![],
        model_usage: None,
        billing: None,
    };
    let mut map = HashMap::new();
    map.insert(
        "ds".to_string(),
        Arc::new(StubUsage {
            result: Some(Ok(quiet)),
        }) as Arc<dyn AccountUsagePort>,
    );
    let row = |model: &str, tokens, calls| ModelBreakdownRow {
        model: model.into(),
        tokens,
        calls,
        cost_usd: 0.5,
    };
    let read = StubRead {
        rows: vec![row("a", 100, 2), row("b", 50, 1)],
        monthly_cost: 12.5,
        ..Default::default()
    };

    let out = GetAccountUsage::new(Arc::new(map), Arc::new(read))
        .execute()
        .await;
    let ds = &out.providers[0];
    assert_eq!(ds.monthly_cost_usd, Some(12.5));
    let models = ds.model_usage.as_ref().unwrap();
    assert_eq!((models.total_tokens, models.total_calls), (150, 3));
    assert_eq!(models.model_breakdown[1].model, "b");
    assert_eq!(models.model_breakdown[1].cost_usd, 0.5);
}

/// The provider's bill and our own log are matched by the provider's model
/// names; a model only one of them knows is kept.
#[tokio::test]
async fn a_bill_is_set_against_what_went_through_the_hub() {
    let billed = |model: &str, cost_usd| BilledModel {
        model: model.into(),
        cost_usd,
    };
    let usage = ProviderAccountUsage {
        provider: "di".to_string(),
        status: AccountUsageStatus::Available,
        plan: None,
        windows: vec![],
        model_usage: None,
        billing: Some(AccountBilling {
            balances: vec![AccountBalance {
                currency: "USD".into(),
                amount: 4.74,
                granted: None,
            }],
            period: Some(BilledPeriod {
                from_ms: 1_000,
                total_usd: 6.0,
                models: vec![billed("Qwen/Qwen3", 4.0), billed("elsewhere", 2.0)],
            }),
            ..Default::default()
        }),
    };
    let map = HashMap::from([(
        "di".to_string(),
        Arc::new(StubUsage {
            result: Some(Ok(usage)),
        }) as Arc<dyn AccountUsagePort>,
    )]);
    let read = StubRead {
        upstream: vec![("qwen/qwen3".into(), 3.5), ("just-now".into(), 0.25)],
        ..Default::default()
    };
    let out = GetAccountUsage::new(Arc::new(map), Arc::new(read))
        .execute()
        .await;
    let billing = out.providers[0].billing.as_ref().unwrap();
    assert_eq!(billing.balances[0].amount, 4.74);
    let period = billing.period.as_ref().unwrap();
    assert_eq!((period.billed_usd, period.hub_usd), (6.0, Some(3.75)));
    let models: Vec<_> = period
        .models
        .iter()
        .map(|m| (m.model.as_str(), m.billed_usd, m.hub_usd))
        .collect();
    assert_eq!(
        models,
        [
            ("Qwen/Qwen3", Some(4.0), Some(3.5)),
            ("elsewhere", Some(2.0), None),
            ("just-now", None, Some(0.25)),
        ]
    );
}

struct SlowUsage;

impl AccountUsagePort for SlowUsage {
    fn fetch_usage(&self) -> Option<Result<ProviderAccountUsage, ProxyError>> {
        std::thread::sleep(std::time::Duration::from_millis(300));
        None
    }
}

/// One slow provider must not add its wait to everyone else's.
#[tokio::test]
async fn providers_are_asked_at_the_same_time() {
    let map: HashMap<String, Arc<dyn AccountUsagePort>> = (0..6)
        .map(|i| (format!("p{i}"), Arc::new(SlowUsage) as _))
        .collect();
    let began = std::time::Instant::now();
    let out = GetAccountUsage::new(Arc::new(map), Arc::new(StubRead::default()))
        .execute()
        .await;
    assert_eq!(out.providers.len(), 6);
    assert!(began.elapsed() < std::time::Duration::from_millis(1_200));
}
