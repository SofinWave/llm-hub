//! Auth middleware: virtual keys on `/v1/*`.

use std::sync::Arc;

use axum::extract::{Request, State};
use axum::http::HeaderMap;
use axum::http::HeaderValue;
use axum::http::header::{AUTHORIZATION, SET_COOKIE};
use axum::middleware::Next;
use axum::response::Response;

use crate::application::auth::service::SESSION_TTL_MS;
use crate::application::auth::{Authenticator, Principal};
use crate::application::errors::ProxyError;

/// The bearer token of an `Authorization` header, if any.
pub fn bearer(headers: &HeaderMap) -> Option<String> {
    let v = headers.get(AUTHORIZATION)?.to_str().ok()?;
    let (scheme, token) = v.split_once(' ')?;
    scheme
        .eq_ignore_ascii_case("bearer")
        .then(|| token.trim().to_string())
}

/// Authenticates the virtual key (`x-api-key`, else `Authorization:
/// Bearer`), removes both headers so the key never reaches an upstream,
/// and stores the `Principal` in the request extensions.
pub async fn require_api_key(
    State(auth): State<Arc<dyn Authenticator>>,
    mut req: Request,
    next: Next,
) -> Result<Response, ProxyError> {
    let headers = req.headers_mut();
    let raw = headers
        .get("x-api-key")
        .and_then(|v| v.to_str().ok())
        .map(str::to_string)
        .or_else(|| bearer(headers));
    headers.remove("x-api-key");
    headers.remove(AUTHORIZATION);
    let principal = auth.by_api_key(raw.as_deref()).await?;
    req.extensions_mut().insert(principal);
    Ok(next.run(req).await)
}

/// The `Principal` an auth middleware stored for this request.
pub fn principal(req: &Request) -> Result<Principal, ProxyError> {
    req.extensions()
        .get::<Principal>()
        .cloned()
        .ok_or_else(|| ProxyError::Unauthorized("not authenticated".into()))
}

/// Name of the login-session cookie.
pub const SESSION_COOKIE: &str = "llm_hub_session";

/// The value of cookie `name` in a `Cookie` header, if any.
pub fn cookie(headers: &HeaderMap, name: &str) -> Option<String> {
    headers
        .get_all(axum::http::header::COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(';'))
        .filter_map(|pair| pair.trim().split_once('='))
        .find(|(k, _)| *k == name)
        .map(|(_, v)| v.to_string())
}

/// The session token: the `llm_hub_session` cookie, else a bearer token.
pub fn session_token(headers: &HeaderMap) -> Option<String> {
    cookie(headers, SESSION_COOKIE).or_else(|| bearer(headers))
}

/// Build a `Set-Cookie` value for the login-session cookie.
pub fn session_cookie(token: &str, max_age_secs: i64) -> HeaderValue {
    HeaderValue::from_str(&format!(
        "{SESSION_COOKIE}={token}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age={max_age_secs}"
    ))
    .expect("token is base62")
}

/// Authenticates the login session and stores the `Principal`. When the
/// request used the session cookie and storage slid the session forward,
/// re-sets the cookie so the browser's expiry stays in sync (unless the
/// handler already set one, e.g. logout clearing it).
pub async fn require_session(
    State(auth): State<Arc<dyn Authenticator>>,
    mut req: Request,
    next: Next,
) -> Result<Response, ProxyError> {
    let cookie_tok = cookie(req.headers(), SESSION_COOKIE);
    let token = cookie_tok.clone().or_else(|| bearer(req.headers()));
    let session = auth.by_session_checked(token.as_deref()).await?;
    req.extensions_mut().insert(session.principal);
    let mut resp = next.run(req).await;
    if session.extended
        && let Some(tok) = cookie_tok
        && !resp.headers().contains_key(SET_COOKIE)
    {
        resp.headers_mut()
            .insert(SET_COOKIE, session_cookie(&tok, SESSION_TTL_MS / 1000));
    }
    Ok(resp)
}

/// `Forbidden` unless the request's principal holds every permission.
pub async fn require_permissions(
    permissions: &'static [&'static str],
    req: Request,
    next: Next,
) -> Result<Response, ProxyError> {
    let caller = principal(&req)?;
    if let Some(missing) = permissions.iter().find(|p| !caller.permissions.has(p)) {
        return Err(ProxyError::Forbidden(format!(
            "this needs the '{missing}' permission"
        )));
    }
    Ok(next.run(req).await)
}

/// Guards every route of `router` with `require_permissions(permissions)`.
/// Must sit inside a session (or key) layer that stores the principal.
pub fn with_permissions<S: Clone + Send + Sync + 'static>(
    router: axum::Router<S>,
    permissions: &'static [&'static str],
) -> axum::Router<S> {
    router.route_layer(axum::middleware::from_fn(
        move |req: Request, next: Next| require_permissions(permissions, req, next),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::HeaderValue;

    #[test]
    fn session_token_prefers_the_cookie_over_bearer() {
        let mut h = HeaderMap::new();
        h.insert(AUTHORIZATION, HeaderValue::from_static("Bearer b"));
        assert_eq!(session_token(&h).as_deref(), Some("b"));
        h.insert(
            axum::http::header::COOKIE,
            HeaderValue::from_static("theme=dark; llm_hub_session=c; x=y"),
        );
        assert_eq!(session_token(&h).as_deref(), Some("c"));
    }

    #[test]
    fn bearer_needs_the_bearer_scheme() {
        let mut h = HeaderMap::new();
        h.insert(AUTHORIZATION, HeaderValue::from_static("Basic abc"));
        assert_eq!(bearer(&h), None);
        h.insert(AUTHORIZATION, HeaderValue::from_static("bearer  tok "));
        assert_eq!(bearer(&h).as_deref(), Some("tok"));
    }

    struct SlidingAuth {
        extended: bool,
    }

    #[async_trait::async_trait]
    impl Authenticator for SlidingAuth {
        async fn by_api_key(&self, _raw: Option<&str>) -> Result<Principal, ProxyError> {
            Err(ProxyError::Unauthorized("nope".into()))
        }
        async fn by_session(&self, _token: Option<&str>) -> Result<Principal, ProxyError> {
            Ok(Principal {
                user_id: 1,
                username: "u".into(),
                api_key_id: None,
                permissions: Default::default(),
            })
        }
        async fn by_session_checked(
            &self,
            token: Option<&str>,
        ) -> Result<crate::application::auth::SessionAuth, ProxyError> {
            Ok(crate::application::auth::SessionAuth {
                principal: self.by_session(token).await?,
                extended: self.extended,
            })
        }
    }

    fn test_router(extended: bool) -> axum::Router {
        use axum::routing::get;
        let auth: Arc<dyn Authenticator> = Arc::new(SlidingAuth { extended });
        axum::Router::new()
            .route("/ok", get(|| async { "ok" }))
            .route(
                "/clear",
                get(|| async {
                    let mut resp = axum::http::StatusCode::NO_CONTENT.into_response();
                    resp.headers_mut().insert(SET_COOKIE, session_cookie("", 0));
                    resp
                }),
            )
            .route_layer(axum::middleware::from_fn_with_state(auth, require_session))
    }

    use axum::response::IntoResponse;

    #[tokio::test]
    async fn require_session_refreshes_cookie_only_when_extended() {
        use tower::ServiceExt;
        for (extended, header_name, header_val, expect_cookie) in [
            (
                true,
                axum::http::header::COOKIE,
                "llm_hub_session=tok1",
                true,
            ),
            (
                false,
                axum::http::header::COOKIE,
                "llm_hub_session=tok1",
                false,
            ),
            (true, AUTHORIZATION, "Bearer tok1", false),
        ] {
            let req = Request::builder()
                .uri("/ok")
                .header(header_name, header_val)
                .body(axum::body::Body::empty())
                .unwrap();
            let resp = test_router(extended).oneshot(req).await.unwrap();
            assert_eq!(resp.headers().contains_key(SET_COOKIE), expect_cookie);
            if expect_cookie {
                let v = resp.headers().get(SET_COOKIE).unwrap().to_str().unwrap();
                assert!(v.starts_with("llm_hub_session=tok1;"), "{v}");
                assert!(
                    v.contains(&format!("Max-Age={}", SESSION_TTL_MS / 1000)),
                    "{v}"
                );
            }
        }
    }

    #[tokio::test]
    async fn require_session_preserves_handler_set_cookie() {
        use tower::ServiceExt;
        let req = Request::builder()
            .uri("/clear")
            .header(axum::http::header::COOKIE, "llm_hub_session=tok1")
            .body(axum::body::Body::empty())
            .unwrap();
        let resp = test_router(true).oneshot(req).await.unwrap();
        let v = resp.headers().get(SET_COOKIE).unwrap().to_str().unwrap();
        assert!(v.contains("Max-Age=0"), "{v}");
    }
}
