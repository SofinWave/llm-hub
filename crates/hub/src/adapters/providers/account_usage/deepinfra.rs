//! DeepInfra account usage adapter.
//!
//! `/v1/me?checklist=true` gives the balance to any key with `account:read`,
//! which new keys have. `/payment/usage` gives this month's cost per model,
//! but only to a key with `billing:read`, which has to be added by hand: a
//! key without it still shows the balance.

use std::collections::BTreeMap;
use std::time::Duration;

use serde::Deserialize;
use serde::de::DeserializeOwned;

use crate::application::errors::ProxyError;
use crate::application::ports::AccountUsagePort;
use crate::domain::account_usage::{
    AccountBalance, AccountBilling, AccountUsageStatus, BilledModel, BilledPeriod,
    ProviderAccountUsage,
};

const BASE_URL: &str = "https://api.deepinfra.com";
const BILLING_SCOPE: &str = "billing:read";

pub struct DeepInfraAccountUsage {
    provider_name: String,
    auth_token: String,
    base_url: String,
    agent: ureq::Agent,
}

impl DeepInfraAccountUsage {
    pub fn new(provider_name: String, auth_token: String) -> Self {
        let agent = ureq::AgentBuilder::new()
            .timeout(Duration::from_secs(10))
            .build();
        Self {
            provider_name,
            auth_token,
            base_url: BASE_URL.to_string(),
            agent,
        }
    }

    fn get<T: DeserializeOwned>(&self, path: &str) -> Result<T, GetError> {
        let resp = self
            .agent
            .get(&format!("{}{path}", self.base_url))
            .set("Authorization", &format!("Bearer {}", self.auth_token))
            .set("Accept", "application/json")
            .call()
            .map_err(|e| match e {
                ureq::Error::Status(403, _) => GetError::MissingScope,
                e => GetError::Other(e.to_string()),
            })?;
        resp.into_json()
            .map_err(|e| GetError::Other(format!("unexpected answer: {e}")))
    }

    fn fetch(&self) -> Result<ProviderAccountUsage, String> {
        let me: Me = self
            .get("/v1/me?checklist=true")
            .map_err(|e| e.describe("account:read"))?;
        let account = me.checklist;
        let mut billing = AccountBilling {
            // Prepaid money is negative; what was used since the last invoice
            // is not taken off it yet.
            balances: vec![AccountBalance {
                currency: "USD".to_string(),
                amount: -account.stripe_balance - account.recent,
                granted: None,
            }],
            spend_limit_usd: account.limit,
            suspend_reason: account.suspend_reason,
            ..AccountBilling::default()
        };
        match self.get::<Usage>("/payment/usage?from=current") {
            Ok(usage) => billing.period = usage.months.into_iter().next().map(billed_period),
            Err(GetError::MissingScope) => {
                billing.missing_permission = Some(BILLING_SCOPE.to_string());
            }
            Err(GetError::Other(e)) => billing.period_error = Some(e),
        }
        Ok(ProviderAccountUsage {
            provider: self.provider_name.clone(),
            status: AccountUsageStatus::Available,
            plan: None,
            windows: vec![],
            model_usage: None,
            billing: Some(billing),
        })
    }
}

impl AccountUsagePort for DeepInfraAccountUsage {
    fn fetch_usage(&self) -> Option<Result<ProviderAccountUsage, ProxyError>> {
        if self.auth_token.is_empty() {
            return None;
        }
        Some(self.fetch().map_err(|message| ProxyError::UpstreamUsage {
            provider: self.provider_name.clone(),
            message,
        }))
    }
}

enum GetError {
    MissingScope,
    Other(String),
}

impl GetError {
    fn describe(self, scope: &str) -> String {
        match self {
            GetError::MissingScope => format!("the key needs the {scope} permission"),
            GetError::Other(e) => e,
        }
    }
}

/// A model has one item per price (input, output, cached), so they are added up.
fn billed_period(month: Month) -> BilledPeriod {
    let mut cents: BTreeMap<String, f64> = BTreeMap::new();
    for item in month.items {
        *cents.entry(item.model.full_name()).or_default() += item.cost;
    }
    let mut models: Vec<BilledModel> = cents
        .into_iter()
        .map(|(model, cents)| BilledModel {
            model,
            cost_usd: cents / 100.0,
        })
        .collect();
    models.sort_by(|a, b| b.cost_usd.total_cmp(&a.cost_usd));
    BilledPeriod {
        from_ms: month.interval.fr,
        total_usd: month.total_cost / 100.0,
        models,
    }
}

// Only what is used: `/v1/me` also holds the person's name, email and address.

#[derive(Deserialize)]
struct Me {
    checklist: Checklist,
}

/// Amounts in USD.
#[derive(Deserialize)]
struct Checklist {
    stripe_balance: f64,
    #[serde(default)]
    recent: f64,
    limit: Option<f64>,
    suspend_reason: Option<String>,
}

#[derive(Deserialize)]
struct Usage {
    months: Vec<Month>,
}

/// Amounts in cents.
#[derive(Deserialize)]
struct Month {
    interval: Interval,
    items: Vec<Item>,
    total_cost: f64,
}

#[derive(Deserialize)]
struct Interval {
    fr: i64,
}

#[derive(Deserialize)]
struct Item {
    model: Model,
    cost: f64,
}

#[derive(Deserialize)]
struct Model {
    #[serde(default)]
    provider: Option<String>,
    model_name: String,
}

impl Model {
    /// The name requests use, e.g. `Qwen/Qwen3-32B`.
    fn full_name(&self) -> String {
        match &self.provider {
            Some(p) if !p.is_empty() && !self.model_name.contains('/') => {
                format!("{p}/{}", self.model_name)
            }
            _ => self.model_name.clone(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use wiremock::matchers::{header, method, path, query_param};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    fn me() -> ResponseTemplate {
        ResponseTemplate::new(200).set_body_json(json!({
            "uid": "u", "email": "someone@example.com",
            "checklist": {"stripe_balance": -5.0, "recent": 0.26, "limit": 100.0,
                          "suspend_reason": null, "suspended": false}
        }))
    }

    fn forbidden() -> ResponseTemplate {
        ResponseTemplate::new(403).set_body_json(json!({
            "detail": {"error": "this API key does not have the 'billing:read' scope"}
        }))
    }

    async fn fetch(
        me: ResponseTemplate,
        usage: ResponseTemplate,
    ) -> Result<ProviderAccountUsage, ProxyError> {
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/v1/me"))
            .and(query_param("checklist", "true"))
            .and(header("authorization", "Bearer di-key"))
            .respond_with(me)
            .mount(&server)
            .await;
        Mock::given(method("GET"))
            .and(path("/payment/usage"))
            .and(query_param("from", "current"))
            .respond_with(usage)
            .mount(&server)
            .await;
        let mut adapter = DeepInfraAccountUsage::new("di".into(), "di-key".into());
        adapter.base_url = server.uri();
        tokio::task::spawn_blocking(move || adapter.fetch_usage())
            .await
            .unwrap()
            .unwrap()
    }

    #[tokio::test]
    async fn reads_the_balance_and_the_months_cost_per_model() {
        let item = |provider: &str, name: &str, cost: u32| {
            json!({"model": {"provider": provider, "model_name": name}, "cost": cost,
                   "units": 1, "rate": 0.1})
        };
        let usage = ResponseTemplate::new(200).set_body_json(json!({
            "initial_month": "2026.11",
            "months": [{
                "period": "2026.12", "interval": {"fr": 1_796_083_200_000_i64, "to": 0},
                "total_cost": 625, "invoice_id": "NOT_FINAL",
                "items": [
                    item("deepseek-ai", "DeepSeek-V3", 215),
                    item("Qwen", "Qwen3-32B", 300),
                    item("Qwen", "Qwen/Qwen3-32B", 110),
                ]
            }]
        }));
        let billing = fetch(me(), usage).await.unwrap().billing.unwrap();
        assert!((billing.balances[0].amount - 4.74).abs() < 1e-9);
        assert_eq!(billing.spend_limit_usd, Some(100.0));
        assert_eq!(billing.missing_permission, None);
        let period = billing.period.unwrap();
        assert_eq!(period.from_ms, 1_796_083_200_000);
        assert_eq!(period.total_usd, 6.25);
        let models: Vec<_> = period
            .models
            .iter()
            .map(|m| (m.model.as_str(), m.cost_usd))
            .collect();
        assert_eq!(
            models,
            [("Qwen/Qwen3-32B", 4.1), ("deepseek-ai/DeepSeek-V3", 2.15)]
        );
    }

    #[tokio::test]
    async fn a_key_without_billing_read_still_shows_the_balance() {
        let billing = fetch(me(), forbidden()).await.unwrap().billing.unwrap();
        assert_eq!(billing.balances.len(), 1);
        assert_eq!(billing.missing_permission.as_deref(), Some("billing:read"));
        assert!(billing.period.is_none() && billing.period_error.is_none());
    }

    #[tokio::test]
    async fn a_failing_cost_api_does_not_hide_the_balance() {
        let billing = fetch(me(), ResponseTemplate::new(500))
            .await
            .unwrap()
            .billing
            .unwrap();
        assert_eq!(billing.balances.len(), 1);
        assert!(billing.period_error.unwrap().contains("500"));
    }

    #[tokio::test]
    async fn no_balance_is_an_error_that_says_why() {
        for (reply, expected) in [
            (forbidden(), "account:read"),
            (ResponseTemplate::new(401), "401"),
            (
                ResponseTemplate::new(200).set_body_string("<html>"),
                "unexpected answer",
            ),
        ] {
            let err = fetch(reply, forbidden()).await.unwrap_err();
            assert!(err.to_string().contains(expected), "{err}");
        }
    }

    #[test]
    fn no_key_means_no_usage() {
        let adapter = DeepInfraAccountUsage::new("di".into(), String::new());
        assert!(adapter.fetch_usage().is_none());
    }
}
