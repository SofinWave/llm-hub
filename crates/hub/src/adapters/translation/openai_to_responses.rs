//! Chat Completions → OpenAI Responses API translation.
//!
//! Extracted from `CodexProvider` so any provider with a `/responses`
//! endpoint can reuse it. Upstream-specific behavior lives in
//! [`ResponsesDialect`] rather than in the translation itself.

use super::error::error_object;
use crate::adapters::sse::{FrameBuffer, parse_frame};
use crate::application::ports::{BoxedByteStream, BoxedError, UpstreamResponse};
use bytes::Bytes;
use futures::Stream;
use http::header::CONTENT_TYPE;
use http::{HeaderMap, HeaderValue};
use serde_json::{Value, json};
use std::collections::{HashMap, VecDeque};
use std::pin::Pin;
use std::task::{Context, Poll};

/// Translate a single Chat Completions tool definition to Responses API format.
///
/// Chat Completions: `{"type":"function","function":{"name":"...","description":"...","parameters":{...}}}`
/// Responses API:    `{"type":"function","name":"...","description":"...","parameters":{...}}`
pub fn translate_tool(tool: &Value) -> Value {
    let tool_type = tool
        .get("type")
        .and_then(|t| t.as_str())
        .unwrap_or("function");

    match tool_type {
        "function" => {
            // Unwrap the nested "function" envelope.
            let func = tool.get("function").cloned().unwrap_or_default();
            let name = func.get("name").and_then(|n| n.as_str()).unwrap_or("");
            let description = func
                .get("description")
                .and_then(|d| d.as_str())
                .unwrap_or("");
            let parameters = func.get("parameters").cloned().unwrap_or(json!({}));

            // Use explicit `strict` if the client set it AND it is true.
            // When strict is true, the Responses API validates that tool-call
            // arguments match the schema exactly.  This only works when the
            // schema is the ORIGINAL schema — not after we've sanitised it
            // (stripping keywords, collapsing additionalProperties, etc.).
            //
            // When translating from Anthropic format, the schema has been
            // through strip_schema_keywords() which may have changed it
            // significantly (e.g. collapsing additionalProperties objects to
            // false, stripping propertyNames, synthesising required arrays).
            // In that case strict mode will REJECT the call because Codex
            // can't produce arguments matching a schema it never saw the
            // original form of.
            //
            // Rule: only enable strict when the client explicitly set it to
            // true (i.e. the schema is untouched, coming from a native OpenAI
            // client like OpenCode).  Never auto-detect after translation.
            let strict = func
                .get("strict")
                .and_then(|s| s.as_bool())
                .unwrap_or(false);

            json!({
                "type": "function",
                "name": name,
                "description": description,
                "parameters": parameters,
                "strict": strict,
            })
        }
        _ => tool.clone(), // Pass through unknown tool types unchanged.
    }
}

pub fn text_content_to_string(content: Option<&Value>) -> String {
    let Some(content) = content else {
        return String::new();
    };

    if let Some(text) = content.as_str() {
        return text.to_string();
    }

    if let Some(parts) = content.as_array() {
        return parts
            .iter()
            .filter_map(|part| {
                let part_type = part.get("type").and_then(|v| v.as_str());
                if part_type == Some("text") || part_type == Some("input_text") {
                    part.get("text").and_then(|v| v.as_str())
                } else {
                    None
                }
            })
            .collect::<Vec<_>>()
            .join("");
    }

    String::new()
}

/// Content parts for a message with images; `None` when it is text only.
fn image_parts(content: Option<&Value>) -> Option<Value> {
    let parts = content?.as_array()?;
    let image_url = |part: &Value| {
        part.pointer("/image_url/url")
            .or_else(|| part.get("image_url"))
            .filter(|url| url.is_string())
            .cloned()
    };
    parts.iter().find_map(image_url)?;
    let translated = parts.iter().filter_map(|part| match image_url(part) {
        Some(url) => Some(json!({"type": "input_image", "image_url": url})),
        None => part
            .get("text")
            .map(|text| json!({"type": "input_text", "text": text})),
    });
    Some(translated.collect())
}

/// Upstream-specific behavior on the Responses path. The translation itself
/// is shared; these knobs are what the ChatGPT backend needs and a plain
/// Responses gateway does not.
#[derive(Debug, Clone, Copy)]
pub struct ResponsesDialect {
    /// Force `stream: true` regardless of what the client asked for.
    pub force_stream: bool,
    /// Value for `store`, or `None` to omit the field.
    pub store: Option<bool>,
    /// Send `include: ["reasoning.encrypted_content"]`.
    pub include_encrypted_reasoning: bool,
    /// Drop the client's token cap instead of mapping it to
    /// `max_output_tokens`.
    pub drop_max_output_tokens: bool,
    /// Used when the request has no system/developer message. `None` omits
    /// the `instructions` key entirely so the upstream sees exactly what the
    /// client sent.
    pub default_instructions: Option<&'static str>,
}

impl ResponsesDialect {
    /// The ChatGPT backend behind `CodexProvider`: it rejects
    /// `max_output_tokens`, requires `store: false` plus encrypted reasoning,
    /// and only answers streaming requests.
    pub const fn codex() -> Self {
        Self {
            force_stream: true,
            store: Some(false),
            include_encrypted_reasoning: true,
            drop_max_output_tokens: true,
            default_instructions: Some("You are a helpful assistant."),
        }
    }

    /// A plain OpenAI-compatible Responses endpoint (OpenCode Go). It has no
    /// requirement Codex's does, so a request without a system message ships
    /// without `instructions` rather than acquiring a prompt the client never
    /// wrote.
    pub const fn vanilla() -> Self {
        Self {
            force_stream: false,
            store: None,
            include_encrypted_reasoning: false,
            drop_max_output_tokens: false,
            default_instructions: None,
        }
    }
}

pub fn translate_request(chat: &Value, dialect: &ResponsesDialect) -> Result<Value, String> {
    let mut out = serde_json::Map::new();

    // model → passthrough
    if let Some(model) = chat.get("model") {
        out.insert("model".into(), model.clone());
    }

    // Extract instructions from system/developer messages
    let mut instructions = dialect
        .default_instructions
        .map(|s| Value::String(s.to_string()));
    let mut system: Vec<String> = Vec::new();
    let mut input_messages = Vec::new();

    if let Some(messages) = chat.get("messages").and_then(|m| m.as_array()) {
        for msg in messages {
            let role = msg.get("role").and_then(|r| r.as_str()).unwrap_or("user");

            if role == "system" || role == "developer" {
                let content = text_content_to_string(msg.get("content"));
                system.push(content);
                continue;
            }

            if role == "tool" {
                let output = text_content_to_string(msg.get("content"));
                input_messages.push(json!({
                    "type": "function_call_output",
                    "call_id": msg
                        .get("tool_call_id")
                        .and_then(|v| v.as_str())
                        .unwrap_or(""),
                    "output": output
                }));
                continue;
            }

            if role == "assistant"
                && let Some(tool_calls) = msg.get("tool_calls").and_then(|v| v.as_array())
            {
                for tool_call in tool_calls {
                    let function = tool_call.get("function").unwrap_or(&Value::Null);
                    input_messages.push(json!({
                        "type": "function_call",
                        "call_id": tool_call
                            .get("id")
                            .and_then(|v| v.as_str())
                            .unwrap_or(""),
                        "name": function
                            .get("name")
                            .and_then(|v| v.as_str())
                            .unwrap_or(""),
                        "arguments": function
                            .get("arguments")
                            .and_then(|v| v.as_str())
                            .unwrap_or("")
                    }));
                }

                let has_text_content = msg
                    .get("content")
                    .and_then(|c| c.as_str())
                    .map(|s| !s.is_empty())
                    .unwrap_or(false);
                if !has_text_content {
                    continue;
                }
            }

            // Codex backend accepts plain string content for simple text messages.
            let content = image_parts(msg.get("content"))
                .unwrap_or_else(|| json!(text_content_to_string(msg.get("content"))));

            input_messages.push(json!({
                "type": "message",
                "role": role,
                "content": content
            }));
        }
    }

    if !system.is_empty() {
        instructions = Some(Value::String(system.join("\n\n")));
    }
    // Only present when the client sent a system/developer message or the
    // dialect requires a default.
    if let Some(instructions) = instructions {
        out.insert("instructions".into(), instructions);
    }
    out.insert("input".into(), Value::Array(input_messages));

    // reasoning_effort → reasoning.effort
    if let Some(effort) = chat.get("reasoning_effort") {
        out.insert("reasoning".into(), json!({ "effort": effort }));
    }

    if !dialect.drop_max_output_tokens
        && let Some(cap) = ["max_tokens", "max_completion_tokens"]
            .iter()
            .find_map(|key| chat.get(*key).filter(|cap| !cap.is_null()))
    {
        out.insert("max_output_tokens".into(), cap.clone());
    }

    if let Some(store) = dialect.store {
        out.insert("store".into(), json!(store));
    }
    if dialect.include_encrypted_reasoning {
        out.insert("include".into(), json!(["reasoning.encrypted_content"]));
    }
    if dialect.force_stream {
        out.insert("stream".into(), json!(true));
    } else if let Some(stream) = chat.get("stream") {
        out.insert("stream".into(), stream.clone());
    }

    // Translate tools: Chat Completions wraps in {"type":"function","function":{...}}
    // but the Responses API expects {"type":"function","name":"...","parameters":{...}}
    // (flat structure without the nested "function" envelope).
    if let Some(tools) = chat.get("tools").and_then(|t| t.as_array()) {
        let translated_tools: Vec<Value> = tools.iter().map(translate_tool).collect();
        out.insert("tools".into(), Value::Array(translated_tools));
    }
    if let Some(tool_choice) = chat.get("tool_choice") {
        // Like tools, a named choice loses its `function` envelope.
        let choice = match tool_choice.pointer("/function/name") {
            Some(name) => json!({"type": "function", "name": name}),
            None => tool_choice.clone(),
        };
        out.insert("tool_choice".into(), choice);
    }
    if let Some(parallel) = chat.get("parallel_tool_calls") {
        out.insert("parallel_tool_calls".into(), parallel.clone());
    }
    if let Some(temperature) = chat.get("temperature") {
        out.insert("temperature".into(), temperature.clone());
    }

    Ok(Value::Object(out))
}

// ---------------------------------------------------------------------------
// Buffered response translation: Responses API JSON → Chat Completions JSON
// Used by unit tests and available for future non-SSE Codex backends.
// ---------------------------------------------------------------------------

/// Responses usage as Chat Completions usage. Both count cached tokens inside
/// the input total.
fn translate_usage(usage: &Value) -> Value {
    let count = |path: &str| usage.pointer(path).and_then(Value::as_u64);
    let input = count("/input_tokens").unwrap_or(0);
    let output = count("/output_tokens").unwrap_or(0);
    if input == 0 {
        tracing::warn!(target: "responses::usage", usage = %usage, "Responses upstream reported zero input tokens");
    }
    let mut out = json!({
        "prompt_tokens": input,
        "completion_tokens": output,
        "total_tokens": count("/total_tokens").unwrap_or(input + output),
    });
    if let Some(cached) = count("/input_tokens_details/cached_tokens") {
        out["prompt_tokens_details"] = json!({"cached_tokens": cached});
    }
    out
}

fn finish_reason(response: &Value, has_tool_calls: bool) -> &'static str {
    match response
        .pointer("/incomplete_details/reason")
        .and_then(Value::as_str)
    {
        Some("max_output_tokens") => "length",
        Some("content_filter") => "content_filter",
        _ if has_tool_calls => "tool_calls",
        _ => "stop",
    }
}

/// The chat error body for a response that failed after a 200, if it did.
pub fn response_error(response: &Value) -> Option<Value> {
    let error = response.get("error").filter(|e| !e.is_null());
    if error.is_none() && response.get("status").and_then(Value::as_str) != Some("failed") {
        return None;
    }
    Some(json!({"error": error_object(error.unwrap_or(&Value::Null))}))
}

/// A buffered failure from an upstream that answered 200. 502 (429 for a rate
/// limit) lets routing retry it or fail over like any other upstream error.
pub fn failed_response(provider: &str, mut headers: HeaderMap, body: &Value) -> UpstreamResponse {
    let kind = body.pointer("/error/type").and_then(Value::as_str);
    headers.insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));
    UpstreamResponse::Buffered {
        status: if kind.is_some_and(|k| k.starts_with("rate_limit")) {
            429
        } else {
            502
        },
        headers,
        body: Bytes::from(body.to_string()),
        provider_id: provider.to_string(),
        translation_direction: None,
    }
}

pub fn translate_buffered_response(responses_body: &Value) -> Result<Value, String> {
    // Extract output text from the response
    let mut content = String::new();
    let mut tool_calls = Vec::new();
    let mut tc_index: u32 = 0;

    if let Some(output) = responses_body.get("output").and_then(|o| o.as_array()) {
        for item in output {
            let item_type = item.get("type").and_then(|t| t.as_str()).unwrap_or("");
            match item_type {
                "message" => {
                    if let Some(content_arr) = item.get("content").and_then(|c| c.as_array()) {
                        for c in content_arr {
                            if c.get("type").and_then(|t| t.as_str()) == Some("output_text")
                                && let Some(text) = c.get("text").and_then(|t| t.as_str())
                            {
                                content.push_str(text);
                            }
                        }
                    }
                }
                "function_call" => {
                    if let (Some(call_id), Some(name), Some(args)) = (
                        item.get("call_id").and_then(|c| c.as_str()),
                        item.get("name").and_then(|n| n.as_str()),
                        item.get("arguments").and_then(|a| a.as_str()),
                    ) {
                        tool_calls.push(json!({
                            "index": tc_index,
                            "id": call_id,
                            "type": "function",
                            "function": {
                                "name": name,
                                "arguments": args
                            }
                        }));
                        tc_index += 1;
                    }
                }
                _ => {}
            }
        }
    }

    let mut message = json!({
        "role": "assistant",
        "content": if content.is_empty() { Value::Null } else { Value::String(content) }
    });
    if !tool_calls.is_empty() {
        message["tool_calls"] = Value::Array(tool_calls);
    }

    let finish_reason = finish_reason(responses_body, message.get("tool_calls").is_some());

    let model = responses_body
        .get("model")
        .and_then(|m| m.as_str())
        .unwrap_or("unknown");

    let id = responses_body
        .get("id")
        .and_then(|i| i.as_str())
        .unwrap_or("");

    let mut result = json!({
        "id": id,
        "object": "chat.completion",
        "model": model,
        "choices": [{
            "index": 0,
            "message": message,
            "finish_reason": finish_reason
        }]
    });

    if let Some(usage) = responses_body.get("usage").filter(|u| u.is_object()) {
        result["usage"] = translate_usage(usage);
    }

    Ok(result)
}

// ---------------------------------------------------------------------------
// SSE stream translator: wraps a byte stream and translates Responses API
// SSE events into Chat Completions SSE chunks in real time.
// ---------------------------------------------------------------------------

/// One function call of the response; its position is the chat `index`.
struct ToolCall {
    call_id: String,
    item_id: Option<String>,
    has_arguments: bool,
}

pub struct ResponsesSseTranslator {
    inner: BoxedByteStream,
    buffer: FrameBuffer,
    pending: VecDeque<String>,
    // State captured from response.created event and injected into all chunks.
    response_id: String,
    model: String,
    // Track whether the first content chunk was emitted (to inject role).
    first_content_sent: bool,
    // Codex can answer by calling tools without emitting text; those streams
    // must end with finish_reason=tool_calls so AI SDK clients execute them.
    // Argument deltas name their call by output item id, chat chunks by index.
    tool_calls: Vec<ToolCall>,
    // Argument deltas that arrived before their call was announced, keyed by
    // the item id (or call id) they named.
    early_arguments: HashMap<String, String>,
    // `[DONE]` or an error was sent, or the upstream ended.
    closed: bool,
}

impl ResponsesSseTranslator {
    pub fn new(inner: BoxedByteStream) -> Self {
        Self {
            inner,
            buffer: FrameBuffer::default(),
            pending: VecDeque::new(),
            response_id: String::new(),
            model: String::new(),
            first_content_sent: false,
            tool_calls: Vec::new(),
            early_arguments: HashMap::new(),
            closed: false,
        }
    }

    /// Build a base Chat Completions SSE chunk with the required envelope fields.
    fn base_chunk(&self) -> Value {
        json!({
            "id": if self.response_id.is_empty() { "chatcmpl-responses" } else { &self.response_id },
            "object": "chat.completion.chunk",
            "created": std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_secs(),
            "model": if self.model.is_empty() { "unknown" } else { &self.model },
        })
    }

    fn done(&mut self) {
        self.pending.push_back("data: [DONE]\n\n".to_string());
        self.closed = true;
    }

    /// Translate a complete SSE event from the buffer into Chat Completions chunks.
    fn translate_event(&mut self, frame: &str) {
        let (_, data) = parse_frame(frame);
        if self.closed {
            return;
        }
        if data == "[DONE]" {
            self.done();
            return;
        }
        let Ok(event) = serde_json::from_str::<Value>(&data) else {
            return;
        };
        let event_type = event.get("type").and_then(|t| t.as_str()).unwrap_or("");

        // Debug-log every non-trivial event so silent/empty responses are
        // visible in proxy logs without external packet capture.
        tracing::debug!(
            target: "responses::sse",
            event_type = %event_type,
            "Responses upstream SSE event"
        );

        match event_type {
            "response.created" | "response.in_progress" => self.capture_identity(&event),
            // Some Codex backends / versions use the second name.
            "response.output_text.delta" | "response.text.delta" => {
                if let Some(delta) = event.get("delta").and_then(|d| d.as_str()) {
                    self.emit_text_delta(delta);
                }
            }
            "response.function_call_arguments.delta" => self.tool_arguments(&event),
            "response.output_item.added" | "response.output_item.done" => {
                if let Some(item) = event.get("item") {
                    self.tool_item(item);
                }
            }
            "response.completed" | "response.incomplete" => self.finish(&event),
            "response.failed" | "error" => {
                let error = event
                    .get("response")
                    .and_then(response_error)
                    .unwrap_or_else(|| {
                        // The bare `error` event has `code` beside its own `type`.
                        let detail = event.get("error").cloned().unwrap_or_else(
                            || json!({"code": event.get("code"), "message": event.get("message")}),
                        );
                        json!({"error": error_object(&detail)})
                    });
                tracing::warn!(target: "responses::sse", error = %error, "Responses upstream failed mid-stream");
                self.pending.push_back(format!("data: {error}\n\n"));
                self.closed = true;
            }
            "response.done" => self.done(),
            // Metadata, reasoning, etc.
            _ => {}
        }
    }

    fn capture_identity(&mut self, event: &Value) {
        let text = |path: &str| event.pointer(path).and_then(Value::as_str);
        if let Some(id) = text("/response/id") {
            self.response_id = id.to_string();
        }
        if let Some(model) = text("/response/model") {
            self.model = model.to_string();
        }
    }

    fn tool_arguments(&mut self, event: &Value) {
        let text = |key: &str| event.get(key).and_then(Value::as_str);
        let Some(delta) = text("delta") else {
            return;
        };
        let (item_id, call_id) = (text("item_id"), text("call_id"));
        let known = self.tool_calls.iter().position(|c| {
            call_id == Some(&c.call_id) || (item_id.is_some() && item_id == c.item_id.as_deref())
        });
        match (known, item_id.or(call_id)) {
            (Some(index), _) => self.emit_tool_call_arguments(index, delta),
            (None, Some(id)) => self
                .early_arguments
                .entry(id.to_string())
                .or_default()
                .push_str(delta),
            (None, None) => {}
        }
    }

    /// A `function_call` output item: announced, finished, or listed in the
    /// final response. Whichever mentions it first starts the call; full
    /// arguments are used only when no deltas delivered them.
    fn tool_item(&mut self, item: &Value) {
        let text = |key: &str| item.get(key).and_then(Value::as_str);
        if text("type") != Some("function_call") {
            return;
        }
        let item_id = text("id");
        let call_id = text("call_id").or(item_id).unwrap_or("call_unknown");
        let index = match self.tool_calls.iter().position(|c| c.call_id == call_id) {
            Some(index) => index,
            None => {
                let Some(name) = text("name").filter(|n| !n.is_empty()) else {
                    return;
                };
                self.emit_tool_call_start(call_id, item_id, name);
                self.tool_calls.len() - 1
            }
        };
        if self.tool_calls[index].has_arguments {
            return;
        }
        let early = [item_id, Some(call_id)]
            .into_iter()
            .flatten()
            .find_map(|id| self.early_arguments.remove(id));
        let arguments = text("arguments")
            .filter(|a| !a.is_empty())
            .map(str::to_string)
            .or(early);
        if let Some(arguments) = arguments {
            self.emit_tool_call_arguments(index, &arguments);
        }
    }

    fn finish(&mut self, event: &Value) {
        self.capture_identity(event);
        let response = event.get("response").unwrap_or(&Value::Null);
        // The Codex backend can return 200 OK with content only in the final
        // event (no individual deltas), especially with reasoning models.
        let output = response.get("output").and_then(|o| o.as_array());
        if !self.first_content_sent {
            let text: String = output
                .into_iter()
                .flatten()
                .filter(|item| item["type"] == "message")
                .filter_map(|item| item["content"].as_array())
                .flatten()
                .filter(|part| part["type"] == "output_text")
                .filter_map(|part| part["text"].as_str())
                .collect();
            if !text.is_empty() {
                self.emit_text_delta(&text);
            }
        }
        for item in output.into_iter().flatten() {
            self.tool_item(item);
        }

        let mut chunk = self.base_chunk();
        chunk["choices"] = json!([{
            "index": 0,
            "delta": {},
            "finish_reason": finish_reason(response, !self.tool_calls.is_empty())
        }]);
        if let Some(usage) = response.get("usage").filter(|u| u.is_object()) {
            chunk["usage"] = translate_usage(usage);
        }
        self.pending.push_back(format!("data: {chunk}\n\n"));
        // The Codex backend may not always send response.done.
        self.done();
    }

    /// Emit a text content delta as a Chat Completions SSE chunk. Inserts the
    /// standard `{"role":"assistant"}` preamble on the first call.
    fn emit_text_delta(&mut self, delta: &str) {
        if !self.first_content_sent {
            let mut role_chunk = self.base_chunk();
            role_chunk["choices"] = json!([{
                "index": 0,
                "delta": {"role": "assistant"},
                "finish_reason": null
            }]);
            self.pending.push_back(format!("data: {}\n\n", role_chunk));
            self.first_content_sent = true;
        }
        let mut chunk = self.base_chunk();
        chunk["choices"] = json!([{
            "index": 0,
            "delta": {"content": delta},
            "finish_reason": null
        }]);
        self.pending.push_back(format!("data: {}\n\n", chunk));
    }

    /// Emit the initial OpenAI Chat Completions tool-call delta containing the
    /// call id, type, function name, and an empty arguments string. Later
    /// `response.function_call_arguments.delta` events append the arguments.
    fn emit_tool_call_start(&mut self, call_id: &str, item_id: Option<&str>, name: &str) {
        let mut chunk = self.base_chunk();
        chunk["choices"] = json!([{
            "index": 0,
            "delta": {
                "tool_calls": [{
                    "index": self.tool_calls.len(),
                    "id": call_id,
                    "type": "function",
                    "function": {
                        "name": name,
                        "arguments": ""
                    }
                }]
            },
            "finish_reason": null
        }]);
        self.pending.push_back(format!("data: {}\n\n", chunk));
        self.tool_calls.push(ToolCall {
            call_id: call_id.to_string(),
            item_id: item_id.map(str::to_string),
            has_arguments: false,
        });
    }

    fn emit_tool_call_arguments(&mut self, index: usize, arguments: &str) {
        self.tool_calls[index].has_arguments = true;
        let call_id = &self.tool_calls[index].call_id;
        let mut chunk = self.base_chunk();
        chunk["choices"] = json!([{
            "index": 0,
            "delta": {
                "tool_calls": [{
                    "index": index,
                    "id": call_id,
                    "type": "function",
                    "function": {
                        "arguments": arguments
                    }
                }]
            },
            "finish_reason": null
        }]);
        self.pending.push_back(format!("data: {}\n\n", chunk));
    }
}

impl Stream for ResponsesSseTranslator {
    type Item = Result<Bytes, BoxedError>;

    fn poll_next(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Self::Item>> {
        loop {
            // Return any pending translated chunks first
            if let Some(chunk) = self.pending.pop_front() {
                return Poll::Ready(Some(Ok(Bytes::from(chunk))));
            }

            // Poll inner stream for more bytes
            match self.inner.as_mut().poll_next(cx) {
                Poll::Ready(Some(Ok(bytes))) => {
                    self.buffer.push(&bytes);
                    while let Some(frame) = self.buffer.next_frame() {
                        self.translate_event(&frame);
                    }
                    // Loop back to check pending
                }
                Poll::Ready(Some(Err(e))) => {
                    return Poll::Ready(Some(Err(e)));
                }
                Poll::Ready(None) => {
                    // If there's remaining data in the buffer, try to process it
                    if let Some(frame) = self.buffer.take_rest() {
                        self.translate_event(&frame);
                        self.closed = true;
                        self.inner = Box::pin(futures::stream::empty());
                        continue;
                    }
                    // Warn if the stream completed without producing any content.
                    // This helps diagnose the "silent response" bug where the
                    // Codex backend returns 200 OK but emits no text deltas.
                    if !self.first_content_sent {
                        tracing::warn!(
                            target: "responses::sse",
                            response_id = %self.response_id,
                            model = %self.model,
                            "Responses stream ended with zero content — \
                             upstream may have returned a degraded/empty response"
                        );
                    }
                    return Poll::Ready(None);
                }
                Poll::Pending => {
                    return Poll::Pending;
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn chat() -> Value {
        json!({
            "model": "grok-4.5",
            "max_tokens": 512,
            "stream": false,
            "messages": [{"role": "user", "content": "hi"}]
        })
    }

    #[test]
    fn codex_dialect_keeps_current_behavior() {
        let out = translate_request(&chat(), &ResponsesDialect::codex()).unwrap();
        assert_eq!(out["store"], json!(false));
        assert_eq!(out["include"], json!(["reasoning.encrypted_content"]));
        assert_eq!(out["stream"], json!(true));
        assert!(out.get("max_output_tokens").is_none());
        assert!(out.get("max_tokens").is_none());
    }

    /// Codex needs a default because its backend requires the field; a plain
    /// Responses gateway does not, and inventing one would put a prompt the
    /// client never wrote in front of the model — visible nowhere in config,
    /// and applied only to the models a model target's `format` happens to
    /// send down this path.
    #[test]
    fn vanilla_dialect_omits_instructions_without_a_system_message() {
        let out = translate_request(&chat(), &ResponsesDialect::vanilla()).unwrap();
        assert!(
            out.get("instructions").is_none(),
            "vanilla must not invent instructions, got: {out}"
        );

        let codex = translate_request(&chat(), &ResponsesDialect::codex()).unwrap();
        assert_eq!(codex["instructions"], "You are a helpful assistant.");
    }

    /// A system message is still extracted on the vanilla dialect — only the
    /// invented default is gone.
    #[test]
    fn vanilla_dialect_still_extracts_a_system_message() {
        let mut with_system = chat();
        with_system["messages"] = json!([
            {"role": "system", "content": "Be terse."},
            {"role": "user", "content": "hi"}
        ]);
        let out = translate_request(&with_system, &ResponsesDialect::vanilla()).unwrap();
        assert_eq!(out["instructions"], "Be terse.");
    }

    #[test]
    fn vanilla_dialect_omits_store_and_include() {
        let out = translate_request(&chat(), &ResponsesDialect::vanilla()).unwrap();
        assert!(out.get("store").is_none());
        assert!(out.get("include").is_none());
    }

    #[test]
    fn vanilla_dialect_preserves_client_stream_flag() {
        let out = translate_request(&chat(), &ResponsesDialect::vanilla()).unwrap();
        assert_eq!(out["stream"], json!(false));

        let mut streaming = chat();
        streaming["stream"] = json!(true);
        let out = translate_request(&streaming, &ResponsesDialect::vanilla()).unwrap();
        assert_eq!(out["stream"], json!(true));
    }

    #[test]
    fn vanilla_dialect_maps_max_tokens_to_max_output_tokens() {
        let out = translate_request(&chat(), &ResponsesDialect::vanilla()).unwrap();
        assert_eq!(out["max_output_tokens"], json!(512));
        assert!(out.get("max_tokens").is_none());
    }

    #[test]
    fn vanilla_dialect_accepts_max_completion_tokens() {
        let mut c = chat();
        c.as_object_mut().unwrap().remove("max_tokens");
        c["max_completion_tokens"] = json!(64);
        let out = translate_request(&c, &ResponsesDialect::vanilla()).unwrap();
        assert_eq!(out["max_output_tokens"], json!(64));
    }
}
