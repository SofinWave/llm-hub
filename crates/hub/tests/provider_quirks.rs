//! What a client sees through the whole proxy when the upstream has quirks or
//! speaks the other format: MiniMax reasoning, Kimi no-op tools, translated
//! streams, estimated token counts, round-robin failover, affinity.

mod common;

use hub::config::{AffinityConfig, ProviderKind, RoutingStrategy, ThinkingMode};
use serde_json::{Value, json};
use wiremock::matchers::{body_partial_json, method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

async fn post(base: &str, route: &str, body: Value) -> (u16, String) {
    let r = reqwest::Client::new()
        .post(format!("{base}{route}"))
        .json(&body)
        .send()
        .await
        .unwrap();
    (r.status().as_u16(), r.text().await.unwrap())
}

fn hello(stream: bool) -> Value {
    json!({"model": "m", "max_tokens": 9, "stream": stream,
           "messages": [{"role": "user", "content": "hi"}]})
}

fn sse(events: &[(&str, Value)]) -> ResponseTemplate {
    let body: String = events
        .iter()
        .map(|(name, data)| match *name {
            "" => format!("data: {data}\n\n"),
            name => format!("event: {name}\ndata: {data}\n\n"),
        })
        .collect();
    ResponseTemplate::new(200).set_body_raw(body, "text/event-stream")
}

async fn upstream(route: &str, reply: ResponseTemplate) -> MockServer {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .and(path(route))
        .respond_with(reply)
        .mount(&server)
        .await;
    server
}

async fn minimax(server: &MockServer, mode: ThinkingMode) -> common::Proxy {
    let mut cred = common::credential("mm", &server.uri());
    cred.kind = ProviderKind::Minimax;
    cred.anthropic_base_url = None;
    cred.thinking_mode = mode;
    common::start_with_config(common::config(
        vec![cred],
        vec![common::passthrough("m", "mm")],
    ))
    .await
}

#[tokio::test]
async fn minimax_reasoning_is_split_off_and_dropped_only_when_asked() {
    let reply = json!({"id": "c", "model": "m", "choices": [{"index": 0, "finish_reason": "stop",
        "message": {"role": "assistant", "content": "Hi", "reasoning_content": "hmm"}}]});
    let server = MockServer::start().await;
    // Matches only when the proxy asked MiniMax to split the reasoning.
    Mock::given(path("/v1/chat/completions"))
        .and(body_partial_json(json!({"reasoning_split": true})))
        .respond_with(ResponseTemplate::new(200).set_body_json(reply))
        .mount(&server)
        .await;
    for (mode, reasoning) in [
        (ThinkingMode::SplitOnly, json!("hmm")),
        (ThinkingMode::StripAll, Value::Null),
    ] {
        let proxy = minimax(&server, mode).await;
        let (status, body) = post(&proxy.base, "/v1/chat/completions", hello(false)).await;
        assert_eq!(status, 200, "{body}");
        let body: Value = serde_json::from_str(&body).unwrap();
        let message = &body["choices"][0]["message"];
        assert_eq!(message["content"], "Hi");
        assert_eq!(message["reasoning_content"], reasoning);
    }
}

#[tokio::test]
async fn minimax_strip_all_also_cleans_a_stream() {
    let chunk = |delta: Value| {
        (
            "",
            json!({"id": "c", "model": "m", "choices": [{"index": 0, "delta": delta}]}),
        )
    };
    let server = upstream(
        "/v1/chat/completions",
        sse(&[
            chunk(json!({"reasoning_content": "hmm"})),
            chunk(json!({"content": "Hi"})),
        ]),
    )
    .await;
    let proxy = minimax(&server, ThinkingMode::StripAll).await;
    let (status, body) = post(&proxy.base, "/v1/chat/completions", hello(true)).await;
    assert_eq!(status, 200);
    assert!(body.contains("Hi"), "{body}");
    assert!(!body.contains("hmm"), "{body}");
}

#[tokio::test]
async fn kimi_noop_tool_calls_never_reach_the_client() {
    let tool = |command: &str| json!({"type": "tool_use", "id": "t", "name": "bash", "input": {"command": command}});
    let reply = |status: u16, command: &str| {
        ResponseTemplate::new(status).set_body_json(json!({
            "id": "m", "type": "message", "role": "assistant", "model": "m",
            "content": [{"type": "text", "text": "done"}, tool(command)],
            "stop_reason": "tool_use", "usage": {"input_tokens": 1, "output_tokens": 1}
        }))
    };
    for (command, blocks, stop) in [(":", 1, "end_turn"), ("ls", 2, "tool_use")] {
        let server = upstream("/v1/messages", reply(200, command)).await;
        let mut cred = common::credential("kimi", &server.uri());
        cred.kind = ProviderKind::Kimi;
        cred.sanitize_empty_tools = true;
        let cfg = common::config(vec![cred], vec![common::passthrough("m", "kimi")]);
        let proxy = common::start_with_config(cfg).await;
        let (_, body) = post(&proxy.base, "/v1/messages", hello(false)).await;
        let body: Value = serde_json::from_str(&body).unwrap();
        assert_eq!(body["content"].as_array().unwrap().len(), blocks);
        assert_eq!(body["stop_reason"], stop);
    }
}

#[tokio::test]
async fn an_openai_client_streams_from_an_anthropic_only_upstream() {
    let server = upstream(
        "/v1/messages",
        sse(&[
            (
                "message_start",
                json!({"type": "message_start", "message":
                {"id": "x", "model": "m", "usage": {"input_tokens": 4, "output_tokens": 0}}}),
            ),
            (
                "content_block_start",
                json!({"type": "content_block_start", "index": 0,
                "content_block": {"type": "text", "text": ""}}),
            ),
            (
                "content_block_delta",
                json!({"type": "content_block_delta", "index": 0,
                "delta": {"type": "text_delta", "text": "Hi"}}),
            ),
            (
                "message_delta",
                json!({"type": "message_delta",
                "delta": {"stop_reason": "end_turn"}, "usage": {"output_tokens": 1}}),
            ),
            ("message_stop", json!({"type": "message_stop"})),
        ]),
    )
    .await;
    let mut cred = common::credential("a", &server.uri());
    cred.openai_base_url = None;
    let cfg = common::config(vec![cred], vec![common::passthrough("m", "a")]);
    let proxy = common::start_with_config(cfg).await;
    let (status, body) = post(&proxy.base, "/v1/chat/completions", hello(true)).await;
    assert_eq!(status, 200);
    assert!(body.contains(r#""content":"Hi""#), "{body}");
    assert!(body.trim_end().ends_with("data: [DONE]"), "{body}");
}

#[tokio::test]
async fn an_anthropic_client_streams_from_an_openai_only_upstream() {
    let server = upstream(
        "/v1/chat/completions",
        sse(&[
            (
                "",
                json!({"id": "c", "model": "m", "choices":
                [{"index": 0, "delta": {"content": "Hi"}}]}),
            ),
            (
                "",
                json!({"id": "c", "model": "m", "choices":
                [{"index": 0, "delta": {}, "finish_reason": "stop"}]}),
            ),
        ]),
    )
    .await;
    let mut cred = common::credential("o", &server.uri());
    cred.anthropic_base_url = None;
    let cfg = common::config(vec![cred], vec![common::passthrough("m", "o")]);
    let proxy = common::start_with_config(cfg).await;
    let (status, body) = post(&proxy.base, "/v1/messages", hello(true)).await;
    assert_eq!(status, 200);
    assert!(body.contains("event: content_block_delta"), "{body}");
    assert!(body.contains(r#""text":"Hi""#), "{body}");
    assert_eq!(body.matches("event: message_stop").count(), 1);
}

/// Four characters a token, two for CJK.
#[tokio::test]
async fn token_counts_are_estimated_when_the_upstream_cannot_count() {
    let server = upstream("/v1/messages/count_tokens", ResponseTemplate::new(404)).await;
    let cfg = common::config(
        vec![common::credential("a", &server.uri())],
        vec![common::passthrough("m", "a")],
    );
    let proxy = common::start_with_config(cfg).await;
    let base = proxy.base.as_str();
    let count = |content: Value| async move {
        let body = json!({"model": "m", "messages": [{"role": "user", "content": content}]});
        let (status, body) = post(base, "/v1/messages/count_tokens", body).await;
        assert_eq!(status, 200, "{body}");
        serde_json::from_str::<Value>(&body).unwrap()["input_tokens"]
            .as_u64()
            .unwrap()
    };
    assert_eq!(count(json!("a".repeat(400))).await, 100);
    assert_eq!(count(json!("あ".repeat(400))).await, 200);
    let parts = json!([{"type": "text", "text": "a".repeat(40)}, {"type": "image"}]);
    assert_eq!(count(parts).await, 10);
    assert_eq!(count(json!("")).await, 1, "never zero");
}

fn ok(id: &str) -> ResponseTemplate {
    ResponseTemplate::new(200).set_body_json(json!({
        "id": id, "type": "message", "role": "assistant", "content": [], "model": "m",
        "stop_reason": "end_turn", "usage": {"input_tokens": 1, "output_tokens": 1}
    }))
}

#[tokio::test]
async fn round_robin_skips_unreachable_and_failing_targets() {
    let good = upstream("/v1/messages", ok("good")).await;
    let failing = upstream("/v1/messages", ResponseTemplate::new(500)).await;
    let mut entry = common::passthrough("m", "down");
    entry.strategy = RoutingStrategy::RoundRobin;
    entry.targets.push(common::target("failing", "*"));
    entry.targets.push(common::target("good", "*"));
    let cfg = common::config(
        vec![
            common::credential("down", "http://127.0.0.1:1"),
            common::credential("failing", &failing.uri()),
            common::credential("good", &good.uri()),
        ],
        vec![entry],
    );
    let proxy = common::start_with_config(cfg).await;
    for _ in 0..4 {
        let (status, body) = post(&proxy.base, "/v1/messages", hello(false)).await;
        assert_eq!(status, 200, "{body}");
        assert!(body.contains("good"));
    }
    // The failing target cools down after its first error.
    assert!(failing.received_requests().await.unwrap().len() <= 1);
}

#[tokio::test]
async fn one_session_stays_on_one_target_while_sessions_spread() {
    let first = upstream("/v1/messages", ok("first")).await;
    let second = upstream("/v1/messages", ok("second")).await;
    let mut entry = common::passthrough("m", "first");
    entry.strategy = RoutingStrategy::RoundRobin;
    entry.targets.push(common::target("second", "*"));
    let mut cfg = common::config(
        vec![
            common::credential("first", &first.uri()),
            common::credential("second", &second.uri()),
        ],
        vec![entry],
    );
    cfg.affinity = AffinityConfig {
        enabled: true,
        headers: vec!["x-session-id".into()],
    };
    let proxy = common::start_with_config(cfg).await;
    let http = reqwest::Client::new();
    let mut served = std::collections::BTreeSet::new();
    for session in 0..20 {
        let mut ids = std::collections::BTreeSet::new();
        for _ in 0..3 {
            let v: Value = http
                .post(format!("{}/v1/messages", proxy.base))
                .header("x-session-id", format!("s{session}"))
                .json(&hello(false))
                .send()
                .await
                .unwrap()
                .json()
                .await
                .unwrap();
            ids.insert(v["id"].as_str().unwrap().to_string());
        }
        assert_eq!(ids.len(), 1, "session {session} moved: {ids:?}");
        served.extend(ids);
    }
    assert_eq!(served.len(), 2);
}

/// Anthropic refuses an OAuth token without the beta header.
#[tokio::test]
async fn an_oauth_credential_sends_a_bearer_token_and_the_oauth_beta() {
    let server = upstream("/v1/messages", ok("x")).await;
    let mut cred = common::credential("claude", &server.uri());
    cred.auth = hub::config::AuthConfig::AnthropicOAuth {
        access_token: "at-1".into(),
        refresh_token: "rt-1".into(),
        expires_at_ms: 4_000_000_000_000,
    };
    let cfg = common::config(vec![cred], vec![common::passthrough("m", "claude")]);
    let proxy = common::start_with_config(cfg).await;
    let (status, _) = post(&proxy.base, "/v1/messages", hello(false)).await;
    assert_eq!(status, 200);
    let sent = &server.received_requests().await.unwrap()[0].headers;
    assert_eq!(sent["authorization"], "Bearer at-1");
    assert_eq!(sent["anthropic-beta"], "oauth-2025-04-20");
    assert!(!sent.contains_key("x-api-key"));
}
