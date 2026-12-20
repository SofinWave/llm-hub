//! OpenAI Codex auth — imports the initial token from `codex login` and
//! refreshes it directly against OpenAI's OAuth token endpoint.
//!
//! Codex CLI (`codex login`) handles the interactive login (browser or device
//! code flow) and caches tokens at `~/.codex/auth.json`. The hub reads that
//! file once to import the initial access + refresh tokens, then refreshes
//! them itself via `POST https://auth.openai.com/oauth/token` using Codex
//! CLI's public `client_id` and persists the rotated tokens in Postgres.
//!
//! Risk: like Anthropic's OAuth integration, the `client_id` belongs to Codex
//! CLI. OpenAI may rotate or restrict it without notice.
//!
//! Usage:
//! 1. User runs `codex login` once to authenticate with ChatGPT
//! 2. The hub reads `~/.codex/auth.json` to import the initial tokens
//! 3. Token is used as `Authorization: Bearer <token>` for API calls
//! 4. Background task (`token_refresh.rs`) refreshes the token via OAuth and
//!    persists the rotated refresh token to the database

use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use thiserror::Error;

pub const CLIENT_ID: &str = "app_EMoamEEZ73f0CkXaXp7hrann";
pub const TOKEN_URL: &str = "https://auth.openai.com/oauth/token";

/// Auth JSON structure as produced by `codex login`.
#[derive(Debug, Deserialize)]
#[allow(dead_code)]
struct CodexAuthFile {
    #[serde(default)]
    auth_mode: Option<String>,
    #[serde(default)]
    tokens: Option<CodexTokens>,
    #[serde(default)]
    last_refresh: Option<String>,
}

#[derive(Debug, Deserialize)]
struct CodexTokens {
    #[serde(default)]
    access_token: Option<String>,
    #[serde(default)]
    refresh_token: Option<String>,
}

#[derive(Debug, Error)]
pub enum OAuthError {
    #[error("auth.json not found at {0} — run `codex login` first")]
    NotFound(String),
    #[error("auth.json parse: {0}")]
    Parse(String),
    #[error("auth.json has no access_token")]
    MissingToken,
    #[error("JWT decode: {0}")]
    JwtDecode(String),
    #[error("token refresh transport: {0}")]
    Transport(String),
    #[error("token refresh status {0}: {1}")]
    Upstream(u16, String),
    #[error("token refresh response decode: {0}")]
    Decode(String),
}

#[derive(Deserialize)]
struct TokenResponse {
    access_token: String,
    #[serde(default)]
    refresh_token: Option<String>,
    #[serde(default)]
    expires_in: Option<u64>,
}

#[derive(Debug, Clone)]
pub struct PkceCodes {
    pub verifier: String,
    pub challenge: String,
    pub state: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OAuthTokens {
    pub access_token: String,
    pub refresh_token: Option<String>,
    pub expires_in: Option<u64>,
}

/// In-memory session store. No longer used for PKCE; kept for API compatibility.
#[derive(Default)]
pub struct OAuthSessionStore {
    #[allow(dead_code)]
    inner: std::sync::Mutex<std::collections::HashMap<String, PkceCodes>>,
}

impl OAuthSessionStore {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn insert(&self, _codes: PkceCodes) {}
    pub fn take(&self, _state_id: &str) -> Option<PkceCodes> {
        None
    }
}

/// Path to the Codex auth cache file.
fn auth_json_path() -> PathBuf {
    let home = std::env::var("HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from("."));
    home.join(".codex").join("auth.json")
}

/// Read access + refresh tokens from `~/.codex/auth.json`.
pub fn read_auth_json() -> Result<OAuthTokens, OAuthError> {
    let path = auth_json_path();
    let raw = std::fs::read_to_string(&path)
        .map_err(|_| OAuthError::NotFound(path.display().to_string()))?;
    let af: CodexAuthFile =
        serde_json::from_str(&raw).map_err(|e| OAuthError::Parse(e.to_string()))?;

    let tokens = af.tokens.ok_or(OAuthError::MissingToken)?;
    let access_token = tokens.access_token.ok_or(OAuthError::MissingToken)?;

    // Decode JWT `exp` to compute `expires_in` relative to now.
    let expires_in = decode_jwt_exp(&access_token).ok();

    Ok(OAuthTokens {
        access_token,
        refresh_token: tokens.refresh_token,
        expires_in,
    })
}

/// Try to extract the `exp` claim from a JWT (without verifying signature).
fn decode_jwt_exp(jwt: &str) -> Result<u64, OAuthError> {
    let payload = jwt
        .split('.')
        .nth(1)
        .ok_or_else(|| OAuthError::JwtDecode("not a JWT (no segments)".into()))?;

    use base64::Engine;
    let decoded = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(payload.trim_end_matches('='))
        .map_err(|e| OAuthError::JwtDecode(format!("base64: {e}")))?;

    let claims: serde_json::Value = serde_json::from_slice(&decoded)
        .map_err(|e| OAuthError::JwtDecode(format!("json: {e}")))?;

    claims["exp"]
        .as_u64()
        .map(|exp| {
            let now = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_secs();
            exp.saturating_sub(now)
        })
        .ok_or_else(|| OAuthError::JwtDecode("no exp claim".into()))
}

/// Dummy PKCE generator — kept for API compatibility with anthropic pattern.
/// The OpenAi OAuth no longer uses PKCE; we read tokens from auth.json.
pub fn generate_pkce() -> PkceCodes {
    PkceCodes {
        verifier: String::new(),
        challenge: String::new(),
        state: String::new(),
    }
}

/// The authorization URL is no longer used — the user runs `codex login` separately.
pub fn build_authorize_url(_codes: &PkceCodes) -> String {
    String::new()
}

/// Dummy exchange — kept for API compatibility.
pub async fn exchange_code(
    _http: &reqwest::Client,
    _code: &str,
    _state: &str,
    _verifier: &str,
) -> Result<OAuthTokens, OAuthError> {
    read_auth_json()
}

/// Refresh an expired OpenAI/Codex access token directly against
/// [`TOKEN_URL`]. If the response omits `refresh_token` (or sends an empty
/// string), the previous refresh token is kept. If `expires_in` is omitted,
/// it is derived from the returned JWT's `exp` claim when present.
pub async fn refresh_token(
    http: &reqwest::Client,
    old_refresh_token: &str,
) -> Result<OAuthTokens, OAuthError> {
    refresh_token_at(http, TOKEN_URL, old_refresh_token).await
}

/// Same as [`refresh_token`] against a caller-chosen endpoint (used by tests).
pub async fn refresh_token_at(
    http: &reqwest::Client,
    token_url: &str,
    old_refresh_token: &str,
) -> Result<OAuthTokens, OAuthError> {
    let body = serde_json::json!({
        "client_id": CLIENT_ID,
        "grant_type": "refresh_token",
        "refresh_token": old_refresh_token,
    });
    let resp = http
        .post(token_url)
        .header("content-type", "application/json")
        .body(body.to_string())
        .send()
        .await
        .map_err(|e| OAuthError::Transport(e.to_string()))?;
    let status = resp.status().as_u16();
    let bytes = resp
        .bytes()
        .await
        .map_err(|e| OAuthError::Transport(e.to_string()))?;
    if !(200..300).contains(&status) {
        let msg = String::from_utf8_lossy(&bytes).to_string();
        return Err(OAuthError::Upstream(status, msg));
    }
    let parsed: TokenResponse =
        serde_json::from_slice(&bytes).map_err(|e| OAuthError::Decode(e.to_string()))?;
    if parsed.access_token.is_empty() {
        return Err(OAuthError::Decode("empty access_token".into()));
    }
    let expires_in = parsed
        .expires_in
        .or_else(|| decode_jwt_exp(&parsed.access_token).ok());
    Ok(OAuthTokens {
        access_token: parsed.access_token,
        refresh_token: parsed
            .refresh_token
            .filter(|s| !s.is_empty())
            .or_else(|| Some(old_refresh_token.to_string())),
        expires_in,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::Engine;
    use wiremock::matchers::{body_json, header, method, path};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    fn make_jwt(payload: &[u8]) -> String {
        let header = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(br#"{"alg":"RS256"}"#);
        let payload = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(payload);
        format!("{header}.{payload}.sig")
    }

    #[test]
    fn decode_exp_from_valid_jwt() {
        // A JWT with exp=2000000000 (roughly May 2033)
        let jwt = make_jwt(br#"{"exp":2000000000}"#);
        let result = decode_jwt_exp(&jwt);
        assert!(result.is_ok());
        assert!(result.unwrap() > 0); // exp is in the future
    }

    #[test]
    fn decode_exp_handles_unaligned_base64_payload() {
        // 25 bytes -> base64url length 34 (needs 2 '=' pad chars if padded).
        let jwt = make_jwt(br#"{"ab":1,"exp":2000000000}"#);
        let payload_len = jwt.split('.').nth(1).unwrap().len();
        assert_ne!(payload_len % 4, 0);
        let result = decode_jwt_exp(&jwt);
        assert!(result.is_ok());
        assert!(result.unwrap() > 0);
    }

    #[test]
    fn decode_exp_missing_payload() {
        let result = decode_jwt_exp("not-a-jwt");
        assert!(result.is_err());
    }

    #[test]
    fn decode_exp_no_exp_claim() {
        let jwt = make_jwt(br#"{"sub":"user"}"#);
        let result = decode_jwt_exp(&jwt);
        assert!(result.is_err());
    }

    #[test]
    fn session_store_is_noop() {
        let s = OAuthSessionStore::new();
        // No-ops — kept for API compatibility
        s.insert(generate_pkce());
        assert!(s.take("any").is_none());
    }

    #[tokio::test]
    async fn refresh_posts_expected_body_and_rotates_tokens() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/oauth/token"))
            .and(header("content-type", "application/json"))
            .and(body_json(serde_json::json!({
                "client_id": CLIENT_ID,
                "grant_type": "refresh_token",
                "refresh_token": "rt-old",
            })))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "access_token": "at-new",
                "refresh_token": "rt-new",
                "expires_in": 3600,
            })))
            .expect(1)
            .mount(&server)
            .await;

        let url = format!("{}/oauth/token", server.uri());
        let tokens = refresh_token_at(&reqwest::Client::new(), &url, "rt-old")
            .await
            .unwrap();
        assert_eq!(tokens.access_token, "at-new");
        assert_eq!(tokens.refresh_token.as_deref(), Some("rt-new"));
        assert_eq!(tokens.expires_in, Some(3600));
    }

    #[tokio::test]
    async fn refresh_keeps_old_refresh_token_when_omitted_or_empty() {
        for body in [
            serde_json::json!({"access_token": "at-new", "expires_in": 60}),
            serde_json::json!({"access_token": "at-new", "refresh_token": "", "expires_in": 60}),
        ] {
            let server = MockServer::start().await;
            Mock::given(method("POST"))
                .and(path("/oauth/token"))
                .respond_with(ResponseTemplate::new(200).set_body_json(body))
                .mount(&server)
                .await;

            let url = format!("{}/oauth/token", server.uri());
            let tokens = refresh_token_at(&reqwest::Client::new(), &url, "rt-old")
                .await
                .unwrap();
            assert_eq!(tokens.refresh_token.as_deref(), Some("rt-old"));
        }
    }

    #[tokio::test]
    async fn refresh_derives_expires_in_from_jwt_when_missing() {
        let server = MockServer::start().await;
        let jwt = make_jwt(br#"{"a":1,"exp":2000000000}"#);
        Mock::given(method("POST"))
            .and(path("/oauth/token"))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "access_token": jwt,
            })))
            .mount(&server)
            .await;

        let url = format!("{}/oauth/token", server.uri());
        let tokens = refresh_token_at(&reqwest::Client::new(), &url, "rt-old")
            .await
            .unwrap();
        assert!(tokens.expires_in.is_some_and(|s| s > 0));
    }

    #[tokio::test]
    async fn refresh_surfaces_upstream_error_status() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/oauth/token"))
            .respond_with(ResponseTemplate::new(401).set_body_json(serde_json::json!({
                "error": { "code": "refresh_token_reused" }
            })))
            .mount(&server)
            .await;

        let url = format!("{}/oauth/token", server.uri());
        let err = refresh_token_at(&reqwest::Client::new(), &url, "rt-old")
            .await
            .unwrap_err();
        assert!(
            matches!(err, OAuthError::Upstream(401, ref body) if body.contains("refresh_token_reused"))
        );
    }

    #[tokio::test]
    async fn refresh_rejects_malformed_or_empty_token_response() {
        for body in ["not-json", r#"{"access_token":""}"#] {
            let server = MockServer::start().await;
            Mock::given(method("POST"))
                .and(path("/oauth/token"))
                .respond_with(ResponseTemplate::new(200).set_body_string(body))
                .mount(&server)
                .await;

            let url = format!("{}/oauth/token", server.uri());
            let err = refresh_token_at(&reqwest::Client::new(), &url, "rt-old")
                .await
                .unwrap_err();
            assert!(matches!(err, OAuthError::Decode(_)));
        }
    }
}
