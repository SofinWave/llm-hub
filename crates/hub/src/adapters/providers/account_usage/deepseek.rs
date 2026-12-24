//! DeepSeek account usage adapter.
//!
//! Queries DeepSeek's `/user/balance` endpoint to show account balance
//! left to spend. DeepSeek does not expose a public token-usage API.

use std::time::Duration;

use serde::Deserialize;

use crate::application::errors::ProxyError;
use crate::application::ports::AccountUsagePort;
use crate::domain::account_usage::{
    AccountBalance, AccountBilling, AccountUsageStatus, ProviderAccountUsage,
};

const BALANCE_URL: &str = "https://api.deepseek.com/user/balance";

/// DeepSeek account usage adapter. Queries balance API.
pub struct DeepSeekAccountUsage {
    provider_name: String,
    auth_token: String,
    balance_url: String,
    agent: ureq::Agent,
}

impl DeepSeekAccountUsage {
    pub fn new(provider_name: String, auth_token: String) -> Self {
        let agent = ureq::AgentBuilder::new()
            .timeout_read(Duration::from_secs(10))
            .timeout_write(Duration::from_secs(10))
            .build();
        Self {
            provider_name,
            auth_token,
            balance_url: BALANCE_URL.to_string(),
            agent,
        }
    }
}

fn account_balance(info: &BalanceInfo) -> AccountBalance {
    AccountBalance {
        currency: info.currency.clone(),
        amount: info.total_balance.parse().unwrap_or(0.0),
        granted: info.granted_balance.parse().ok().filter(|g| *g > 0.0),
    }
}

impl AccountUsagePort for DeepSeekAccountUsage {
    fn fetch_usage(&self) -> Option<Result<ProviderAccountUsage, ProxyError>> {
        // If no auth token configured, this provider can't query usage.
        if self.auth_token.is_empty() {
            return None;
        }

        let resp = match self
            .agent
            .get(&self.balance_url)
            .set("Authorization", &format!("Bearer {}", self.auth_token))
            .set("Accept", "application/json")
            .call()
        {
            Ok(r) => r,
            Err(e) => {
                return Some(Err(ProxyError::UpstreamUsage {
                    provider: self.provider_name.clone(),
                    message: format!("balance API: {e}"),
                }));
            }
        };

        let envelope: BalanceResponse = match resp.into_json() {
            Ok(e) => e,
            Err(e) => {
                return Some(Err(ProxyError::UpstreamUsage {
                    provider: self.provider_name.clone(),
                    message: format!("balance decode: {e}"),
                }));
            }
        };

        let balances = envelope.balance_infos.iter().map(account_balance).collect();

        Some(Ok(ProviderAccountUsage {
            provider: self.provider_name.clone(),
            status: AccountUsageStatus::Available,
            plan: None,
            windows: vec![],
            model_usage: None,
            billing: Some(AccountBilling {
                balances,
                ..AccountBilling::default()
            }),
        }))
    }
}

// ---------------------------------------------------------------------------
// DeepSeek response JSON shapes
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
struct BalanceResponse {
    #[allow(dead_code)]
    is_available: bool,
    #[serde(default)]
    balance_infos: Vec<BalanceInfo>,
}

#[derive(Debug, Deserialize)]
struct BalanceInfo {
    currency: String,
    total_balance: String,
    #[serde(default)]
    granted_balance: String,
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn deserialize_balance_response() {
        let json = r#"{
            "is_available": true,
            "balance_infos": [
                {
                    "currency": "CNY",
                    "total_balance": "110.00",
                    "granted_balance": "10.00",
                    "topped_up_balance": "100.00"
                }
            ]
        }"#;
        let resp: BalanceResponse = serde_json::from_str(json).unwrap();
        assert!(resp.is_available);
        assert_eq!(resp.balance_infos.len(), 1);
        assert_eq!(resp.balance_infos[0].currency, "CNY");
        assert_eq!(resp.balance_infos[0].total_balance, "110.00");
    }

    #[test]
    fn deserialize_balance_no_balances() {
        let json = r#"{"is_available": true}"#;
        let resp: BalanceResponse = serde_json::from_str(json).unwrap();
        assert!(resp.is_available);
        assert!(resp.balance_infos.is_empty());
    }

    #[test]
    fn deserialize_balance_zero_values() {
        let json = r#"{
            "is_available": false,
            "balance_infos": [
                {
                    "currency": "USD",
                    "total_balance": "0.00",
                    "granted_balance": "0.00",
                    "topped_up_balance": "0.00"
                }
            ]
        }"#;
        let resp: BalanceResponse = serde_json::from_str(json).unwrap();
        assert!(!resp.is_available);
        assert_eq!(resp.balance_infos[0].total_balance, "0.00");
    }

    #[test]
    fn a_grant_is_only_named_when_there_is_one() {
        let info = |granted: &str| BalanceInfo {
            currency: "CNY".to_string(),
            total_balance: "110.00".to_string(),
            granted_balance: granted.to_string(),
        };
        let balance = account_balance(&info("10.00"));
        assert_eq!(
            (balance.currency.as_str(), balance.amount, balance.granted),
            ("CNY", 110.0, Some(10.0))
        );
        assert_eq!(account_balance(&info("0.00")).granted, None);
        assert_eq!(account_balance(&info("")).granted, None);
    }

    use wiremock::matchers::{header, method, path};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    async fn fetch(
        token: &str,
        reply: ResponseTemplate,
    ) -> Option<Result<ProviderAccountUsage, ProxyError>> {
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/user/balance"))
            .and(header("authorization", "Bearer ds-key"))
            .respond_with(reply)
            .mount(&server)
            .await;
        let mut adapter = DeepSeekAccountUsage::new("ds".into(), token.into());
        adapter.balance_url = format!("{}/user/balance", server.uri());
        tokio::task::spawn_blocking(move || adapter.fetch_usage())
            .await
            .unwrap()
    }

    #[tokio::test]
    async fn fetches_one_balance_per_currency() {
        let reply = ResponseTemplate::new(200).set_body_json(serde_json::json!({
            "is_available": true,
            "balance_infos": [
                {"currency": "CNY", "total_balance": "110.00", "granted_balance": "10.00",
                 "topped_up_balance": "100.00"},
                {"currency": "USD", "total_balance": "5.5", "granted_balance": "0",
                 "topped_up_balance": "5.5"}
            ]
        }));
        let usage = fetch("ds-key", reply).await.unwrap().unwrap();
        assert_eq!(usage.provider, "ds");
        let balances = usage.billing.unwrap().balances;
        assert_eq!(balances.len(), 2);
        assert_eq!(balances[1].currency, "USD");
        assert_eq!(balances[1].amount, 5.5);
    }

    #[tokio::test]
    async fn a_rejected_key_or_a_bad_body_is_an_error() {
        for (reply, expected) in [
            (ResponseTemplate::new(401), "401"),
            (
                ResponseTemplate::new(200).set_body_string("<html>"),
                "balance decode",
            ),
        ] {
            let err = fetch("ds-key", reply).await.unwrap().unwrap_err();
            assert!(err.to_string().contains(expected), "{err}");
        }
    }

    #[tokio::test]
    async fn no_key_means_no_usage() {
        assert!(fetch("", ResponseTemplate::new(200)).await.is_none());
    }
}
