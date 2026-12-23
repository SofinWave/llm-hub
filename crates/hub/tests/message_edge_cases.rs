//! Edge cases of sending a message through the whole proxy: odd but legal
//! client requests, and upstreams that split, cut, fail or mislabel replies.

mod common;

use hub::config::{CredentialConfig, ProviderKind, RoutingStrategy, WireFormat};
use serde_json::{Value, json};
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use wiremock::matchers::method;
use wiremock::{Mock, MockServer, ResponseTemplate};

const CHAT: &str = "/v1/chat/completions";
const MESSAGES: &str = "/v1/messages";
const RESPONSES: &str = "/v1/responses";

#[derive(Clone, Copy, Debug, PartialEq)]
enum Speaks {
    Anthropic,
    OpenAi,
    Responses,
    Codex,
    KimiSanitized,
}

fn upstream_credential(speaks: Speaks, url: &str) -> CredentialConfig {
    let mut cred = common::credential("up", url);
    match speaks {
        Speaks::Anthropic => cred.openai_base_url = None,
        Speaks::OpenAi | Speaks::Responses => cred.anthropic_base_url = None,
        Speaks::Codex => {
            cred.kind = ProviderKind::Codex;
            cred.anthropic_base_url = None;
        }
        Speaks::KimiSanitized => {
            cred.kind = ProviderKind::Kimi;
            cred.sanitize_empty_tools = true;
            cred.openai_base_url = None;
        }
    }
    cred
}

async fn proxy_to(speaks: Speaks, url: &str) -> common::Proxy {
    let mut entry = common::passthrough("m", "up");
    if speaks == Speaks::Responses {
        entry.targets[0].format = Some(WireFormat::Responses);
    }
    common::start_with_config(common::config(
        vec![upstream_credential(speaks, url)],
        vec![entry],
    ))
    .await
}

async fn mock(reply: ResponseTemplate) -> MockServer {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .respond_with(reply)
        .mount(&server)
        .await;
    server
}

async fn post(proxy: &common::Proxy, route: &str, body: &Value) -> (u16, String) {
    let r = reqwest::Client::new()
        .post(format!("{proxy}{route}"))
        .json(body)
        .send()
        .await
        .unwrap();
    (r.status().as_u16(), r.text().await.unwrap())
}

fn hello(stream: bool) -> Value {
    json!({"model": "m", "max_tokens": 9, "stream": stream,
           "messages": [{"role": "user", "content": "hi"}]})
}

fn anthropic_ok() -> ResponseTemplate {
    ResponseTemplate::new(200).set_body_json(json!({
        "id": "msg_1", "type": "message", "role": "assistant", "model": "m",
        "content": [{"type": "text", "text": "ok"}], "stop_reason": "end_turn",
        "usage": {"input_tokens": 1, "output_tokens": 1}}))
}

fn chat_ok() -> ResponseTemplate {
    ResponseTemplate::new(200).set_body_json(json!({
        "id": "c", "model": "m", "choices": [{"index": 0, "finish_reason": "stop",
            "message": {"role": "assistant", "content": "ok"}}],
        "usage": {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2}}))
}

/// The JSON body the upstream received when `body` was posted to `route`.
async fn sent_upstream(speaks: Speaks, route: &str, body: Value) -> Value {
    let reply = match speaks {
        Speaks::Anthropic | Speaks::KimiSanitized => anthropic_ok(),
        Speaks::OpenAi => chat_ok(),
        Speaks::Responses => ResponseTemplate::new(200).set_body_json(json!({
            "id": "r", "model": "m", "status": "completed", "output": []})),
        Speaks::Codex => ResponseTemplate::new(200).set_body_string(
            "data: {\"type\":\"response.completed\",\"response\":{\"model\":\"m\"}}\n\n",
        ),
    };
    let server = mock(reply).await;
    let proxy = proxy_to(speaks, &server.uri()).await;
    let (status, text) = post(&proxy, route, &body).await;
    assert_eq!(status, 200, "{text}");
    let got = server.received_requests().await.unwrap();
    serde_json::from_slice(&got[0].body).unwrap()
}

/// The request log row for the only request, once it has finished.
async fn logged(proxy: &common::Proxy) -> hub::domain::RequestRow {
    for _ in 0..100 {
        let rows = proxy.read.recent(10, 0, &Default::default()).await.unwrap();
        if let Some(r) = rows.first().filter(|r| r.status != "started") {
            return r.clone();
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!("request was never finished in the log");
}

/// An SSE server answering every request with `parts`, each flushed as its own
/// HTTP chunk. `cut` drops the connection instead of ending the body.
async fn raw_sse(parts: Vec<Vec<u8>>, cut: bool) -> String {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move {
        while let Ok((mut sock, _)) = listener.accept().await {
            let parts = parts.clone();
            tokio::spawn(async move {
                let mut buf = vec![0; 65536];
                let _ = sock.read(&mut buf).await;
                sock.set_nodelay(true).unwrap();
                let head = "HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\ntransfer-encoding: chunked\r\n\r\n";
                let _ = sock.write_all(head.as_bytes()).await;
                for part in parts {
                    let mut chunk = format!("{:x}\r\n", part.len()).into_bytes();
                    chunk.extend(part);
                    chunk.extend(b"\r\n");
                    let _ = sock.write_all(&chunk).await;
                    let _ = sock.flush().await;
                    tokio::time::sleep(Duration::from_millis(1)).await;
                }
                if cut {
                    tokio::time::sleep(Duration::from_millis(50)).await;
                } else {
                    let _ = sock.write_all(b"0\r\n\r\n").await;
                }
            });
        }
    });
    url
}

fn frames(events: &[Value]) -> String {
    events
        .iter()
        .map(|e| match e["type"].as_str() {
            Some(name) => format!("event: {name}\ndata: {e}\n\n"),
            None => format!("data: {e}\n\n"),
        })
        .collect()
}

fn anthropic_text(text: &str) -> Vec<Value> {
    vec![
        json!({"type": "message_start", "message": {"id": "x", "model": "m",
            "usage": {"input_tokens": 4, "output_tokens": 0}}}),
        json!({"type": "content_block_start", "index": 0,
            "content_block": {"type": "text", "text": ""}}),
        json!({"type": "content_block_delta", "index": 0,
            "delta": {"type": "text_delta", "text": text}}),
        json!({"type": "content_block_stop", "index": 0}),
        json!({"type": "message_delta", "delta": {"stop_reason": "end_turn"},
            "usage": {"output_tokens": 3}}),
        json!({"type": "message_stop"}),
    ]
}

fn chat_chunk(delta: Value, finish: Value) -> Value {
    json!({"id": "c", "model": "m", "choices": [{"index": 0, "delta": delta, "finish_reason": finish}]})
}

fn chat_text(text: &str) -> Vec<Value> {
    vec![
        chat_chunk(json!({"role": "assistant", "content": text}), Value::Null),
        chat_chunk(json!({}), json!("stop")),
        json!({"id": "c", "model": "m", "choices": [],
               "usage": {"prompt_tokens": 4, "completion_tokens": 3}}),
    ]
}

fn responses_text(text: &str) -> Vec<Value> {
    vec![
        json!({"type": "response.created", "response": {"id": "r", "model": "m"}}),
        json!({"type": "response.output_text.delta", "delta": text}),
        json!({"type": "response.completed", "response": {"id": "r", "model": "m",
            "usage": {"input_tokens": 4, "output_tokens": 3, "total_tokens": 7}}}),
    ]
}

fn stream_text(speaks: Speaks, text: &str) -> String {
    frames(&match speaks {
        Speaks::Anthropic | Speaks::KimiSanitized => anthropic_text(text),
        Speaks::OpenAi => chat_text(text),
        Speaks::Responses | Speaks::Codex => responses_text(text),
    })
}

/// Parsed `data:` payloads of an SSE body.
fn events(body: &str) -> Vec<Value> {
    body.lines()
        .filter_map(|l| l.strip_prefix("data:"))
        .filter_map(|d| serde_json::from_str(d.trim()).ok())
        .collect()
}

/// All answer text in an SSE body, whichever of the three formats it is in.
fn text_of(body: &str) -> String {
    events(body)
        .iter()
        .filter_map(|e| {
            e.pointer("/delta/text")
                .or_else(|| e.pointer("/choices/0/delta/content"))
                .or_else(|| e.get("delta").filter(|d| d.is_string()))
                .and_then(Value::as_str)
                .map(str::to_string)
        })
        .collect()
}

/// Every pairing of client endpoint and upstream format that streams.
const ROUTES: &[(&str, Speaks)] = &[
    (MESSAGES, Speaks::Anthropic),
    (MESSAGES, Speaks::KimiSanitized),
    (MESSAGES, Speaks::OpenAi),
    (MESSAGES, Speaks::Responses),
    (MESSAGES, Speaks::Codex),
    (CHAT, Speaks::Anthropic),
    (CHAT, Speaks::OpenAi),
    (CHAT, Speaks::Responses),
    (CHAT, Speaks::Codex),
    (RESPONSES, Speaks::Anthropic),
    (RESPONSES, Speaks::OpenAi),
    (RESPONSES, Speaks::Codex),
];

fn streaming_body(route: &str) -> Value {
    match route {
        RESPONSES => json!({"model": "m", "input": "hi", "stream": true}),
        _ => hello(true),
    }
}

// ---- streams: framing ------------------------------------------------------

#[tokio::test]
async fn text_survives_a_stream_split_at_every_byte() {
    let text = "Hà Nội 🇻🇳 日本";
    futures::future::join_all(ROUTES.iter().map(|&(route, speaks)| async move {
        let bytes = stream_text(speaks, text).into_bytes();
        let url = raw_sse(bytes.iter().map(|b| vec![*b]).collect(), false).await;
        let proxy = proxy_to(speaks, &url).await;
        let (status, body) = post(&proxy, route, &streaming_body(route)).await;
        assert_eq!(status, 200);
        assert_eq!(text_of(&body), text, "{route} from {speaks:?}: {body}");
    }))
    .await;
}

#[tokio::test]
async fn crlf_streams_without_a_space_after_the_colon_are_understood() {
    for &(route, speaks) in ROUTES {
        let body = stream_text(speaks, "hello")
            .replace("event: ", "event:")
            .replace("data: ", "data:")
            .replace('\n', "\r\n");
        let url = raw_sse(vec![body.into_bytes()], false).await;
        let proxy = proxy_to(speaks, &url).await;
        let (_, body) = post(&proxy, route, &streaming_body(route)).await;
        assert_eq!(text_of(&body), "hello", "{route} from {speaks:?}: {body}");
        let row = logged(&proxy).await;
        assert_eq!(
            (row.input_tokens, row.output_tokens),
            (Some(4), Some(3)),
            "{route} from {speaks:?}"
        );
    }
}

#[tokio::test]
async fn the_last_frame_counts_even_without_its_blank_line() {
    for &(route, speaks) in ROUTES {
        let body = stream_text(speaks, "hello");
        let url = raw_sse(vec![body.trim_end().as_bytes().to_vec()], false).await;
        let proxy = proxy_to(speaks, &url).await;
        let (_, body) = post(&proxy, route, &streaming_body(route)).await;
        assert_eq!(text_of(&body), "hello", "{route} from {speaks:?}");
        let end = match route {
            MESSAGES => "message_stop",
            CHAT => "\"finish_reason\":\"stop\"",
            _ => "response.completed",
        };
        assert!(body.contains(end), "{route} from {speaks:?}: {body}");
        let row = logged(&proxy).await;
        assert_eq!(row.output_tokens, Some(3), "{route} from {speaks:?}");
    }
}

// ---- streams: failures -----------------------------------------------------

#[tokio::test]
async fn an_error_inside_a_stream_reaches_the_client_as_an_error() {
    for &(route, speaks) in ROUTES {
        let mut events_in = match speaks {
            Speaks::Anthropic | Speaks::KimiSanitized => anthropic_text("half"),
            Speaks::OpenAi => chat_text("half"),
            Speaks::Responses | Speaks::Codex => responses_text("half"),
        };
        let text_end = if events_in.len() > 3 { 3 } else { 1 };
        events_in.truncate(if speaks == Speaks::OpenAi {
            1
        } else {
            text_end.max(2)
        });
        events_in.push(match speaks {
            Speaks::Anthropic | Speaks::KimiSanitized => json!({"type": "error",
                "error": {"type": "overloaded_error", "message": "Overloaded"}}),
            Speaks::OpenAi => {
                json!({"error": {"type": "overloaded_error", "message": "Overloaded"}})
            }
            Speaks::Responses | Speaks::Codex => json!({"type": "response.failed",
                "response": {"id": "r", "status": "failed",
                    "error": {"code": "overloaded_error", "message": "Overloaded"}}}),
        });
        let url = raw_sse(vec![frames(&events_in).into_bytes()], false).await;
        let proxy = proxy_to(speaks, &url).await;
        let (_, body) = post(&proxy, route, &streaming_body(route)).await;

        let sent = events(&body);
        let last = sent.last().unwrap();
        let (kind, message) = match route {
            MESSAGES => ("error", &last["error"]["message"]),
            CHAT => ("", &last["error"]["message"]),
            _ => ("response.failed", &last["response"]["error"]["message"]),
        };
        assert_eq!(message, "Overloaded", "{route} from {speaks:?}: {body}");
        assert_eq!(last["type"].as_str().unwrap_or(""), kind);
        for ending in [
            "message_stop",
            "response.completed",
            "\"finish_reason\":\"stop\"",
        ] {
            assert!(!body.contains(ending), "{route} from {speaks:?}: {body}");
        }
        let row = logged(&proxy).await;
        assert_eq!(row.status, "errored", "{route} from {speaks:?}");
        assert_eq!(
            row.error_message.as_deref(),
            Some("upstream stream failed: Overloaded"),
            "{route} from {speaks:?}"
        );
    }
}

#[tokio::test]
async fn an_answer_that_talks_about_errors_is_still_a_success() {
    let text = r#"{"error": {"message": "example"}} "error""#;
    for &(route, speaks) in ROUTES {
        let url = raw_sse(vec![stream_text(speaks, text).into_bytes()], false).await;
        let proxy = proxy_to(speaks, &url).await;
        post(&proxy, route, &streaming_body(route)).await;
        assert_eq!(
            logged(&proxy).await.status,
            "completed",
            "{route} from {speaks:?}"
        );
    }
}

#[tokio::test]
async fn an_upstream_that_drops_the_connection_is_blamed_in_the_log() {
    for &(route, speaks) in ROUTES {
        let first = stream_text(speaks, "half")
            .split("half")
            .next()
            .unwrap()
            .to_string();
        let whole = stream_text(speaks, "half");
        let keep = first.len() + whole[first.len()..].find("\n\n").unwrap() + 2;
        let url = raw_sse(vec![whole.as_bytes()[..keep].to_vec()], true).await;
        let proxy = proxy_to(speaks, &url).await;
        let sent = reqwest::Client::new()
            .post(format!("{proxy}{route}"))
            .json(&streaming_body(route))
            .send()
            .await
            .unwrap();
        assert!(
            sent.text().await.is_err(),
            "{route} from {speaks:?} looked complete"
        );
        let row = logged(&proxy).await;
        assert_eq!(row.status, "errored", "{route} from {speaks:?}");
        let message = row.error_message.unwrap();
        assert!(message.starts_with("upstream stream failed"), "{message}");
    }
}

#[tokio::test]
async fn a_client_that_leaves_mid_stream_is_logged_as_disconnected() {
    let mut parts = vec![frames(&anthropic_text("a")[..3]).into_bytes()];
    parts.extend((0..2000).map(|_| b": ping\n\n".to_vec()));
    let url = raw_sse(parts, false).await;
    let proxy = proxy_to(Speaks::Anthropic, &url).await;
    let mut sent = reqwest::Client::new()
        .post(format!("{proxy}{MESSAGES}"))
        .json(&hello(true))
        .send()
        .await
        .unwrap();
    sent.chunk().await.unwrap().unwrap();
    drop(sent);
    let row = logged(&proxy).await;
    assert_eq!(row.status, "errored");
    assert_eq!(row.error_message.as_deref(), Some("client disconnected"));
    assert_eq!(row.input_tokens, Some(4));
}

#[tokio::test]
async fn an_open_stream_keeps_holding_its_concurrency_slot() {
    let mut parts = vec![frames(&anthropic_text("a")[..3]).into_bytes()];
    parts.extend((0..200).map(|_| b": ping\n\n".to_vec()));
    let url = raw_sse(parts, false).await;
    for strategy in [RoutingStrategy::Failover, RoutingStrategy::RoundRobin] {
        let mut cred = upstream_credential(Speaks::Anthropic, &url);
        cred.max_concurrent = Some(1);
        let mut entry = common::passthrough("m", "up");
        entry.strategy = strategy;
        let proxy = common::start_with_config(common::config(vec![cred], vec![entry])).await;
        let mut open = reqwest::Client::new()
            .post(format!("{proxy}{MESSAGES}"))
            .json(&hello(true))
            .send()
            .await
            .unwrap();
        open.chunk().await.unwrap().unwrap();
        assert_eq!(post(&proxy, MESSAGES, &hello(true)).await.0, 429);
        let mut direct = hello(true);
        direct["model"] = json!("up/m");
        assert_eq!(post(&proxy, MESSAGES, &direct).await.0, 429);
        while open.chunk().await.unwrap().is_some() {}
        assert_eq!(post(&proxy, MESSAGES, &hello(true)).await.0, 200);

        // And the other way round: a direct stream takes a slot too.
        let mut open = reqwest::Client::new()
            .post(format!("{proxy}{MESSAGES}"))
            .json(&direct)
            .send()
            .await
            .unwrap();
        open.chunk().await.unwrap().unwrap();
        assert_eq!(post(&proxy, MESSAGES, &hello(true)).await.0, 429);
        while open.chunk().await.unwrap().is_some() {}
        assert_eq!(post(&proxy, MESSAGES, &direct).await.0, 200);
    }
}

// ---- buffered failures -----------------------------------------------------

#[tokio::test]
async fn upstream_errors_keep_status_and_message_in_the_clients_format() {
    let bodies = [
        (r#"{"error":{"type":"x","message":"boom"}}"#, "boom"),
        (
            r#"{"type":"error","error":{"type":"x","message":"boom"}}"#,
            "boom",
        ),
        (r#"{"error":"boom"}"#, "boom"),
        (r#"{"detail":"boom"}"#, "boom"),
        (r#"{"message":"boom"}"#, "boom"),
        ("<html>boom</html>", "<html>boom</html>"),
        ("", "upstream returned an empty error"),
    ];
    for (route, speaks) in [(MESSAGES, Speaks::OpenAi), (CHAT, Speaks::Anthropic)] {
        for status in [400, 401, 403, 404, 413, 429, 500, 529] {
            for (sent, message) in bodies {
                let reply = ResponseTemplate::new(status)
                    .insert_header("retry-after", "7")
                    .set_body_raw(sent, "text/html");
                let server = mock(reply).await;
                let proxy = proxy_to(speaks, &server.uri()).await;
                let r = reqwest::Client::new()
                    .post(format!("{proxy}{route}"))
                    .json(&hello(status % 2 == 0))
                    .send()
                    .await
                    .unwrap();
                assert_eq!(r.status().as_u16(), status, "{sent}");
                assert_eq!(r.headers()["retry-after"], "7");
                assert_eq!(r.headers()["content-type"], "application/json");
                let body: Value = r.json().await.unwrap();
                assert_eq!(body["error"]["message"], message, "{route} {status} {sent}");
                assert!(body["error"]["type"].is_string());
                assert_eq!(body.get("type").is_some(), route == MESSAGES);
                assert_eq!(logged(&proxy).await.status, "errored");
            }
        }
    }
}

#[tokio::test]
async fn a_success_that_is_not_json_is_the_upstreams_fault() {
    for (route, speaks) in [
        (MESSAGES, Speaks::OpenAi),
        (CHAT, Speaks::Anthropic),
        (CHAT, Speaks::Responses),
    ] {
        let server = mock(ResponseTemplate::new(200).set_body_string("<html>login</html>")).await;
        let proxy = proxy_to(speaks, &server.uri()).await;
        let (status, body) = post(&proxy, route, &hello(false)).await;
        assert_eq!(status, 502, "{route} from {speaks:?}: {body}");
        assert_eq!(logged(&proxy).await.status, "errored");
    }
}

#[tokio::test]
async fn an_absurd_retry_after_does_not_break_the_pool() {
    let limited = ResponseTemplate::new(429).insert_header("retry-after", "18446744073709551615");
    let (a, b) = (mock(limited).await, mock(anthropic_ok()).await);
    let mut second = common::credential("b", &b.uri());
    second.name = "b".into();
    let mut entry = common::passthrough("m", "a");
    entry.strategy = RoutingStrategy::RoundRobin;
    entry.targets.push(common::target("b", "*"));
    let proxy = common::start_with_config(common::config(
        vec![common::credential("a", &a.uri()), second],
        vec![entry],
    ))
    .await;
    for _ in 0..4 {
        assert_eq!(post(&proxy, MESSAGES, &hello(false)).await.0, 200);
    }
    assert_eq!(a.received_requests().await.unwrap().len(), 1);
}

// ---- headers ---------------------------------------------------------------

#[tokio::test]
async fn hub_credentials_stay_in_the_hub() {
    for speaks in [Speaks::Anthropic, Speaks::OpenAi, Speaks::Codex] {
        let reply = match speaks {
            Speaks::Anthropic => anthropic_ok(),
            Speaks::OpenAi => chat_ok(),
            _ => ResponseTemplate::new(200).set_body_string(frames(&responses_text("ok"))),
        };
        let server = mock(reply.insert_header("set-cookie", "llm_hub_session=evil")).await;
        let proxy = proxy_to(speaks, &server.uri()).await;
        let r = reqwest::Client::new()
            .post(format!("{proxy}{CHAT}"))
            .header("authorization", "Bearer sk-hub-secret")
            .header("x-api-key", "sk-hub-secret")
            .header("cookie", "llm_hub_session=secret")
            .json(&hello(false))
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), 200);
        assert!(!r.headers().contains_key("set-cookie"), "{speaks:?}");
        let got = &server.received_requests().await.unwrap()[0];
        for (name, value) in &got.headers {
            let value = value.to_str().unwrap();
            assert!(
                !value.contains("secret"),
                "{speaks:?} leaked {name}: {value}"
            );
        }
    }
}

#[tokio::test]
async fn anthropic_upstreams_always_get_a_version_header() {
    let server = mock(anthropic_ok()).await;
    let proxy = proxy_to(Speaks::Anthropic, &server.uri()).await;
    post(&proxy, CHAT, &hello(false)).await;
    reqwest::Client::new()
        .post(format!("{proxy}{MESSAGES}"))
        .header("anthropic-version", "2099-01-01")
        .json(&hello(false))
        .send()
        .await
        .unwrap();
    let got = server.received_requests().await.unwrap();
    let versions =
        |i: usize| -> Vec<_> { got[i].headers.get_all("anthropic-version").iter().collect() };
    assert_eq!(versions(0), ["2023-06-01"]);
    assert_eq!(versions(1), ["2099-01-01"]);
}

// ---- request translation ---------------------------------------------------

#[tokio::test]
async fn openai_nulls_and_shorthands_become_valid_anthropic_fields() {
    let sent = sent_upstream(
        Speaks::Anthropic,
        CHAT,
        json!({"model": "m", "max_tokens": null, "max_completion_tokens": 77, "stop": "END",
               "temperature": null, "top_p": null, "user": null, "tool_choice": null,
               "messages": [{"role": "user", "content": [
                   {"type": "text", "text": ""}, {"type": "text", "text": "a"},
                   {"type": "text", "text": "b"}]}]}),
    )
    .await;
    assert_eq!(
        sent,
        json!({"model": "m", "max_tokens": 77, "stop_sequences": ["END"],
               "messages": [{"role": "user", "content": [
                   {"type": "text", "text": "a"}, {"type": "text", "text": "b"}]}]})
    );
}

#[tokio::test]
async fn a_null_stop_is_left_out_for_anthropic() {
    let mut body = hello(false);
    body["stop"] = Value::Null;
    let sent = sent_upstream(Speaks::Anthropic, CHAT, body).await;
    assert!(sent.get("stop_sequences").is_none(), "{sent}");
}

#[tokio::test]
async fn tools_without_arguments_work_in_both_directions() {
    let sent = sent_upstream(
        Speaks::Anthropic,
        CHAT,
        json!({"model": "m", "tools": [{"type": "function", "function": {"name": "now"}}],
               "messages": [
                   {"role": "user", "content": "time?"},
                   {"role": "assistant", "content": null, "tool_calls": [
                       {"id": "t1", "type": "function", "function": {"name": "now", "arguments": ""}}]},
                   {"role": "tool", "tool_call_id": "t1", "content": "noon"}]}),
    )
    .await;
    assert_eq!(
        sent["tools"],
        json!([{"name": "now", "input_schema": {"type": "object"}}])
    );
    assert_eq!(
        sent["messages"][1]["content"],
        json!([{"type": "tool_use", "id": "t1", "name": "now", "input": {}}])
    );
}

#[tokio::test]
async fn tool_parameters_named_like_schema_keywords_reach_openai() {
    let sent = sent_upstream(
        Speaks::OpenAi,
        MESSAGES,
        json!({"model": "m", "max_tokens": 9, "messages": [{"role": "user", "content": "hi"}],
               "tools": [{"name": "Grep", "input_schema": {"type": "object", "title": "Grep",
                   "properties": {
                       "pattern": {"type": "string", "minLength": 1},
                       "title": {"type": "string"},
                       "format": {"type": "string"},
                       "default": {"type": "string"}},
                   "required": ["pattern"]}}]}),
    )
    .await;
    let schema = &sent["tools"][0]["function"]["parameters"];
    let string = json!({"type": "string"});
    assert_eq!(
        schema["properties"],
        json!({"pattern": string, "title": string, "format": string, "default": string})
    );
    assert!(schema.get("title").is_none());
}

#[tokio::test]
async fn empty_anthropic_lists_are_not_sent_to_openai() {
    let mut body = hello(false);
    body["tools"] = json!([]);
    body["tool_choice"] = json!({"type": "auto"});
    body["stop_sequences"] = json!([]);
    let sent = sent_upstream(Speaks::OpenAi, MESSAGES, body).await;
    for key in ["tools", "tool_choice", "stop"] {
        assert!(sent.get(key).is_none(), "{sent}");
    }
}

#[tokio::test]
async fn streaming_requests_always_ask_openai_for_usage() {
    let server = mock(ResponseTemplate::new(200)).await;
    let proxy = proxy_to(Speaks::OpenAi, &server.uri()).await;
    post(&proxy, MESSAGES, &hello(true)).await;
    let mut with_null = hello(true);
    with_null["stream_options"] = Value::Null;
    post(&proxy, CHAT, &with_null).await;
    for got in server.received_requests().await.unwrap() {
        let body: Value = serde_json::from_slice(&got.body).unwrap();
        assert_eq!(body["stream_options"], json!({"include_usage": true}));
    }
}

#[tokio::test]
async fn responses_upstreams_get_everything_a_chat_request_carries() {
    for speaks in [Speaks::Responses, Speaks::Codex] {
        let sent = sent_upstream(
            speaks,
            CHAT,
            json!({"model": "m", "parallel_tool_calls": false,
                   "tool_choice": {"type": "function", "function": {"name": "f"}},
                   "tools": [{"type": "function", "function": {"name": "f"}}],
                   "messages": [
                       {"role": "system", "content": "one"},
                       {"role": "developer", "content": "two"},
                       {"role": "user", "content": [
                           {"type": "text", "text": "look"},
                           {"type": "image_url", "image_url": {"url": "data:image/png;base64,AA"}}]}]}),
        )
        .await;
        assert_eq!(sent["instructions"], "one\n\ntwo", "{speaks:?}");
        assert_eq!(
            sent["tool_choice"],
            json!({"type": "function", "name": "f"})
        );
        assert_eq!(sent["parallel_tool_calls"], false);
        assert_eq!(
            sent["input"][0]["content"],
            json!([{"type": "input_text", "text": "look"},
                   {"type": "input_image", "image_url": "data:image/png;base64,AA"}])
        );
    }
}

#[tokio::test]
async fn a_null_max_tokens_does_not_hide_max_completion_tokens_on_responses() {
    let mut body = hello(false);
    body["max_tokens"] = Value::Null;
    body["max_completion_tokens"] = json!(77);
    let sent = sent_upstream(Speaks::Responses, CHAT, body).await;
    assert_eq!(sent["max_output_tokens"], 77);
}

// ---- tool calls coming back ------------------------------------------------

/// `(id, name, arguments)` of every tool call in a chat stream, by index.
fn chat_tool_calls(body: &str) -> Vec<(String, String, String)> {
    let mut calls: Vec<(String, String, String)> = Vec::new();
    for event in events(body) {
        for call in event["choices"][0]["delta"]["tool_calls"]
            .as_array()
            .into_iter()
            .flatten()
        {
            let index = call["index"].as_u64().unwrap() as usize;
            if calls.len() <= index {
                calls.resize(index + 1, Default::default());
            }
            let get = |p: &str| {
                call.pointer(p)
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string()
            };
            if calls[index].0.is_empty() {
                calls[index].0 = get("/id");
            }
            calls[index].1 += &get("/function/name");
            calls[index].2 += &get("/function/arguments");
        }
    }
    calls
}

fn parallel_calls() -> Vec<Value> {
    let item = |n: u8, args: &str| {
        json!({"type": "function_call", "id": format!("fc{n}"),
               "call_id": format!("call{n}"), "name": format!("f{n}"), "arguments": args})
    };
    let delta = |n: u8, d: &str| json!({"type": "response.function_call_arguments.delta", "item_id": format!("fc{n}"), "delta": d});
    vec![
        json!({"type": "response.output_item.added", "item": item(1, "")}),
        delta(1, "{\"a\":"),
        json!({"type": "response.output_item.added", "item": item(2, "")}),
        delta(2, "{\"b\":"),
        delta(1, "1}"),
        delta(2, "2}"),
        json!({"type": "response.output_item.done", "item": item(1, "{\"a\":1}")}),
        json!({"type": "response.output_item.done", "item": item(2, "{\"b\":2}")}),
        json!({"type": "response.completed", "response": {"model": "m",
            "usage": {"input_tokens": 4, "output_tokens": 3, "total_tokens": 7}}}),
    ]
}

#[tokio::test]
async fn parallel_tool_calls_from_a_responses_upstream_stay_apart() {
    let url = raw_sse(vec![frames(&parallel_calls()).into_bytes()], false).await;
    let expected = [("call1", "f1", "{\"a\":1}"), ("call2", "f2", "{\"b\":2}")];

    let proxy = proxy_to(Speaks::Codex, &url).await;
    let (_, body) = post(&proxy, CHAT, &hello(true)).await;
    let calls = chat_tool_calls(&body);
    let calls: Vec<_> = calls.iter().map(|c| (&*c.0, &*c.1, &*c.2)).collect();
    assert_eq!(calls, expected);
    assert!(body.contains("\"finish_reason\":\"tool_calls\""), "{body}");

    let (_, body) = post(&proxy, CHAT, &hello(false)).await;
    let body: Value = serde_json::from_str(&body).unwrap();
    let calls: Vec<_> = body["choices"][0]["message"]["tool_calls"]
        .as_array()
        .unwrap()
        .iter()
        .map(|c| {
            let f = &c["function"];
            (
                c["id"].as_str().unwrap(),
                f["name"].as_str().unwrap(),
                f["arguments"].as_str().unwrap(),
            )
        })
        .collect();
    assert_eq!(calls, expected);
}

#[tokio::test]
async fn a_responses_tool_call_only_present_in_the_final_event_is_kept() {
    let done = json!({"type": "response.completed", "response": {"model": "m", "output": [
        {"type": "function_call", "id": "fc1", "call_id": "call1", "name": "f1", "arguments": "{}"}]}});
    let url = raw_sse(vec![frames(&[done]).into_bytes()], false).await;
    let proxy = proxy_to(Speaks::Codex, &url).await;
    let (_, body) = post(&proxy, CHAT, &hello(true)).await;
    assert_eq!(
        chat_tool_calls(&body),
        [("call1".into(), "f1".into(), "{}".into())]
    );
    assert!(body.contains("\"finish_reason\":\"tool_calls\""), "{body}");
}

#[tokio::test]
async fn interleaved_chat_tool_calls_become_separate_anthropic_blocks() {
    let call = |index: u8, id: Value, name: Value, args: &str| {
        chat_chunk(
            json!({"tool_calls": [{"index": index, "id": id,
                "function": {"name": name, "arguments": args}}]}),
            Value::Null,
        )
    };
    let stream = frames(&[
        call(0, json!("t0"), json!("f0"), ""),
        call(1, json!("t1"), json!("f1"), "{\"b\":"),
        call(0, Value::Null, Value::Null, "{}"),
        call(1, Value::Null, Value::Null, "2}"),
        chat_chunk(json!({}), json!("tool_calls")),
    ]);
    let url = raw_sse(vec![stream.into_bytes()], false).await;
    let proxy = proxy_to(Speaks::OpenAi, &url).await;
    let (_, body) = post(&proxy, MESSAGES, &hello(true)).await;
    let events = events(&body);
    for (index, id, args) in [(0, "t0", "{}"), (1, "t1", "{\"b\":2}")] {
        let of = |kind: &str| -> Vec<&Value> {
            events
                .iter()
                .filter(|e| e["type"] == kind && e["index"] == index)
                .collect()
        };
        assert_eq!(of("content_block_start")[0]["content_block"]["id"], id);
        let joined: String = of("content_block_delta")
            .iter()
            .map(|e| e["delta"]["partial_json"].as_str().unwrap())
            .collect();
        assert_eq!(joined, args);
        assert_eq!(of("content_block_stop").len(), 1);
    }
    assert!(body.contains("\"stop_reason\":\"tool_use\""), "{body}");
}

// ---- Responses upstreams: endings ------------------------------------------

#[tokio::test]
async fn an_answer_cut_by_the_token_limit_says_so() {
    let response = json!({"id": "r", "model": "m", "status": "incomplete",
        "incomplete_details": {"reason": "max_output_tokens"},
        "output": [{"type": "message", "content": [{"type": "output_text", "text": "half"}]}],
        "usage": {"input_tokens": 4, "output_tokens": 3, "total_tokens": 7}});
    let mut stream = responses_text("half");
    stream[2] = json!({"type": "response.incomplete", "response": response});
    let url = raw_sse(vec![frames(&stream).into_bytes()], false).await;
    for (speaks, streaming) in [
        (Speaks::Codex, true),
        (Speaks::Codex, false),
        (Speaks::Responses, true),
    ] {
        let proxy = proxy_to(speaks, &url).await;
        let (_, body) = post(&proxy, CHAT, &hello(streaming)).await;
        assert!(
            body.contains("\"finish_reason\":\"length\""),
            "{speaks:?}: {body}"
        );
        assert_eq!(logged(&proxy).await.output_tokens, Some(3));
    }
    let server = mock(ResponseTemplate::new(200).set_body_json(&response)).await;
    let proxy = proxy_to(Speaks::Responses, &server.uri()).await;
    let (_, body) = post(&proxy, CHAT, &hello(false)).await;
    assert!(body.contains("\"finish_reason\":\"length\""), "{body}");
}

#[tokio::test]
async fn a_failed_response_is_an_error_when_not_streaming() {
    let response = json!({"id": "r", "status": "failed",
        "error": {"code": "server_error", "message": "boom"}});
    let failed = json!({"type": "response.failed", "response": response});
    let bare = json!({"type": "error", "code": "server_error", "message": "boom"});
    for (speaks, reply) in [
        (
            Speaks::Codex,
            ResponseTemplate::new(200).set_body_string(frames(&[failed])),
        ),
        (
            Speaks::Codex,
            ResponseTemplate::new(200).set_body_string(frames(&[bare])),
        ),
        (
            Speaks::Responses,
            ResponseTemplate::new(200).set_body_json(&response),
        ),
    ] {
        let server = mock(reply).await;
        let proxy = proxy_to(speaks, &server.uri()).await;
        for route in [CHAT, MESSAGES] {
            let (status, body) = post(&proxy, route, &hello(false)).await;
            assert_eq!(status, 502, "{speaks:?}: {body}");
            let body: Value = serde_json::from_str(&body).unwrap();
            assert_eq!(body["error"]["message"], "boom");
        }
    }
}

// ---- usage accounting ------------------------------------------------------

/// Cached tokens are billed at their own rate, so `input_tokens` must not
/// count them again, whichever format reported them.
#[tokio::test]
async fn cached_tokens_are_never_counted_twice() {
    let chat_usage = json!({"prompt_tokens": 100, "completion_tokens": 5, "total_tokens": 105,
        "prompt_tokens_details": {"cached_tokens": 40}});
    let anthropic_usage = json!({"input_tokens": 60, "output_tokens": 5,
        "cache_read_input_tokens": 40});
    let responses_usage = json!({"input_tokens": 100, "output_tokens": 5, "total_tokens": 105,
        "input_tokens_details": {"cached_tokens": 40}});
    for &(route, speaks) in ROUTES {
        for streaming in [true, false] {
            let mut stream = match speaks {
                Speaks::Anthropic | Speaks::KimiSanitized => anthropic_text("a"),
                Speaks::OpenAi => chat_text("a"),
                Speaks::Responses | Speaks::Codex => responses_text("a"),
            };
            let whole = match speaks {
                Speaks::Anthropic | Speaks::KimiSanitized => {
                    stream[0]["message"]["usage"] = anthropic_usage.clone();
                    stream[4]["usage"]["output_tokens"] = json!(5);
                    json!({"id": "x", "type": "message", "model": "m", "content": [],
                           "stop_reason": "end_turn", "usage": anthropic_usage})
                }
                Speaks::OpenAi => {
                    stream[2]["usage"] = chat_usage.clone();
                    json!({"id": "c", "model": "m", "usage": chat_usage, "choices": [{"index": 0,
                        "finish_reason": "stop", "message": {"role": "assistant", "content": "a"}}]})
                }
                Speaks::Responses | Speaks::Codex => {
                    stream[2]["response"]["usage"] = responses_usage.clone();
                    json!({"id": "r", "model": "m", "status": "completed", "output": [],
                           "usage": responses_usage})
                }
            };
            let reply = if streaming || speaks == Speaks::Codex {
                ResponseTemplate::new(200).set_body_raw(frames(&stream), "text/event-stream")
            } else {
                ResponseTemplate::new(200).set_body_json(whole)
            };
            let server = mock(reply).await;
            let proxy = proxy_to(speaks, &server.uri()).await;
            let mut body = streaming_body(route);
            body["stream"] = json!(streaming);
            let (status, text) = post(&proxy, route, &body).await;
            assert_eq!(status, 200, "{text}");
            let row = logged(&proxy).await;
            assert_eq!(
                (row.input_tokens, row.cache_read_tokens, row.output_tokens),
                (Some(60), Some(40), Some(5)),
                "{route} from {speaks:?}, streaming={streaming}: {text}"
            );
        }
    }
}

/// Clients read usage in their own format's convention: OpenAI's prompt total
/// includes every cached token, Anthropic's input excludes them.
#[tokio::test]
async fn translated_usage_follows_the_clients_convention() {
    let server = mock(ResponseTemplate::new(200).set_body_json(json!({
        "id": "x", "type": "message", "model": "m", "content": [], "stop_reason": "end_turn",
        "usage": {"input_tokens": 10, "output_tokens": 5,
                  "cache_read_input_tokens": 40, "cache_creation_input_tokens": 50}})))
    .await;
    let proxy = proxy_to(Speaks::Anthropic, &server.uri()).await;
    let (_, body) = post(&proxy, CHAT, &hello(false)).await;
    let body: Value = serde_json::from_str(&body).unwrap();
    assert_eq!(body["usage"]["prompt_tokens"], 100);
    assert_eq!(body["usage"]["total_tokens"], 105);
    assert_eq!(body["usage"]["prompt_tokens_details"]["cached_tokens"], 40);
    let row = logged(&proxy).await;
    assert_eq!(
        (
            row.input_tokens,
            row.cache_read_tokens,
            row.cache_creation_tokens
        ),
        (Some(10), Some(40), Some(50))
    );
}
