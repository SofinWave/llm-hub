//! OpenAI Responses API (client side) ⇄ Chat Completions (proxy side).
//!
//! `POST /v1/responses` is served by translating the request to Chat
//! Completions, running it through the normal OpenAI path (routing,
//! cross-format translation, usage logging), and translating the result
//! back — buffered here, streaming in [`wrap_chat_stream_as_responses`].

use crate::adapters::sse::{map_frames, parse_frame};
use crate::adapters::translation::error::error_object;
use crate::application::errors::ProxyError;
use serde_json::{Map, Value, json};
use std::collections::HashMap;

fn invalid(field: &'static str, reason: impl Into<String>) -> ProxyError {
    ProxyError::TranslationInvalidRequest {
        field,
        reason: reason.into(),
    }
}

/// Longest function name Chat Completions accepts.
const MAX_TOOL_NAME: usize = 64;

/// Chat Completions has no tool namespaces, so `goals.create_goal` is offered
/// as `goals__create_goal`. This maps those names back to namespace and name.
#[derive(Debug, Default, Clone, PartialEq)]
pub struct NamespacedTools(HashMap<String, (String, String)>);

impl NamespacedTools {
    fn chat_name(namespace: &str, name: &str) -> String {
        let full = format!("{namespace}__{name}");
        // The end tells tools of one namespace apart.
        let skip = full.chars().count().saturating_sub(MAX_TOOL_NAME);
        full.chars().skip(skip).collect()
    }

    fn function_call(&self, id: &str, call_id: &Value, name: &str, arguments: &str) -> Value {
        let mut item = json!({"type": "function_call", "id": id, "call_id": call_id,
                              "name": name, "arguments": arguments});
        if let Some((namespace, name)) = self.0.get(name) {
            item["namespace"] = json!(namespace);
            item["name"] = json!(name);
        }
        item
    }
}

/// The name a chat upstream knows the tool of `item` by.
fn chat_tool_name(item: &Value) -> Value {
    match (item["namespace"].as_str(), item["name"].as_str()) {
        (Some(namespace), Some(name)) => json!(NamespacedTools::chat_name(namespace, name)),
        _ => item["name"].clone(),
    }
}

/// Translate a Responses API request body into a Chat Completions body, with
/// what is needed to name its tool calls in the response.
pub fn translate_request(body: &[u8]) -> Result<(Vec<u8>, NamespacedTools), ProxyError> {
    let req: Value =
        serde_json::from_slice(body).map_err(|e| invalid("body", format!("invalid JSON: {e}")))?;
    let req = req
        .as_object()
        .ok_or_else(|| invalid("body", "expected a JSON object"))?;
    if req
        .get("previous_response_id")
        .is_some_and(|v| !v.is_null())
    {
        return Err(invalid(
            "previous_response_id",
            "stored responses are not supported; send the full conversation in `input`",
        ));
    }
    let model = req
        .get("model")
        .and_then(Value::as_str)
        .ok_or_else(|| invalid("model", "required"))?;

    let mut messages = Vec::new();
    if let Some(instructions) = req.get("instructions").and_then(Value::as_str) {
        messages.push(json!({"role": "system", "content": instructions}));
    }
    match req.get("input") {
        Some(Value::String(text)) => messages.push(json!({"role": "user", "content": text})),
        Some(Value::Array(items)) => push_items(items, &mut messages)?,
        _ => return Err(invalid("input", "required: a string or an array of items")),
    }

    let mut out = Map::new();
    out.insert("model".into(), json!(model));
    out.insert("messages".into(), Value::Array(messages));
    let mut namespaced = NamespacedTools::default();
    let requested = req.get("tools").and_then(Value::as_array);
    let mut tools = Vec::new();
    for tool in requested.into_iter().flatten() {
        push_tool(tool, &mut tools, &mut namespaced)?;
    }
    // Chat upstreams refuse a `tool_choice` without tools.
    let all_dropped = tools.is_empty() && requested.is_some_and(|t| !t.is_empty());
    if requested.is_some() && !all_dropped {
        out.insert("tools".into(), Value::Array(tools));
    }
    if let Some(choice) = req.get("tool_choice").filter(|_| !all_dropped) {
        out.insert("tool_choice".into(), translate_tool_choice(choice));
    }
    if let Some(max) = req.get("max_output_tokens").filter(|v| !v.is_null()) {
        out.insert("max_tokens".into(), max.clone());
    }
    for key in [
        "temperature",
        "top_p",
        "parallel_tool_calls",
        "stream",
        "user",
    ] {
        if let Some(v) = req.get(key).filter(|v| !v.is_null()) {
            out.insert(key.into(), v.clone());
        }
    }
    if let Some(effort) = req
        .get("reasoning")
        .and_then(|r| r.get("effort"))
        .filter(|v| !v.is_null())
    {
        out.insert("reasoning_effort".into(), effort.clone());
    }
    if let Some(format) = req.get("text").and_then(|t| t.get("format"))
        && let Some(rf) = translate_format(format)
    {
        out.insert("response_format".into(), rf);
    }
    let body =
        serde_json::to_vec(&Value::Object(out)).map_err(|e| invalid("body", e.to_string()))?;
    Ok((body, namespaced))
}

/// Append chat messages for Responses `input` items. Consecutive assistant
/// text and `function_call` items fold into one assistant message.
fn push_items(items: &[Value], messages: &mut Vec<Value>) -> Result<(), ProxyError> {
    for item in items {
        let kind = item
            .get("type")
            .and_then(Value::as_str)
            .unwrap_or("message");
        match kind {
            "message" => {
                let role = match item.get("role").and_then(Value::as_str) {
                    Some("developer") | Some("system") => "system",
                    Some("assistant") => "assistant",
                    Some("user") | None => "user",
                    Some(other) => return Err(invalid("input", format!("unknown role '{other}'"))),
                };
                let content = translate_content(item.get("content"), role == "assistant")?;
                messages.push(json!({"role": role, "content": content}));
            }
            "function_call" => {
                let call = json!({
                    "id": item.get("call_id").cloned().unwrap_or(Value::Null),
                    "type": "function",
                    "function": {
                        "name": chat_tool_name(item),
                        "arguments": item.get("arguments").cloned().unwrap_or(json!("{}")),
                    }
                });
                let reuse = messages.last_mut().filter(|m| {
                    m["role"] == "assistant"
                        && (m.get("tool_calls").is_some() || m["content"].is_string())
                });
                match reuse {
                    Some(last) => {
                        let calls = last
                            .as_object_mut()
                            .expect("messages are objects")
                            .entry("tool_calls")
                            .or_insert_with(|| json!([]));
                        calls
                            .as_array_mut()
                            .expect("tool_calls is an array")
                            .push(call);
                    }
                    None => messages
                        .push(json!({"role": "assistant", "content": null, "tool_calls": [call]})),
                }
            }
            "function_call_output" => {
                let output = match item.get("output") {
                    Some(Value::String(s)) => json!(s),
                    Some(other) => json!(other.to_string()),
                    None => json!(""),
                };
                messages.push(json!({
                    "role": "tool",
                    "tool_call_id": item.get("call_id").cloned().unwrap_or(Value::Null),
                    "content": output,
                }));
            }
            // Reasoning items carry provider-private state; chat upstreams
            // cannot use them.
            "reasoning" => {}
            other => return Err(invalid("input", format!("unsupported item type '{other}'"))),
        }
    }
    Ok(())
}

/// Responses content (string or parts) → chat content. Assistant text parts
/// collapse to a plain string.
fn translate_content(content: Option<&Value>, assistant: bool) -> Result<Value, ProxyError> {
    let parts = match content {
        None | Some(Value::Null) => return Ok(json!("")),
        Some(Value::String(s)) => return Ok(json!(s)),
        Some(Value::Array(parts)) => parts,
        Some(_) => {
            return Err(invalid(
                "input",
                "message content must be a string or array",
            ));
        }
    };
    if assistant {
        let text: String = parts
            .iter()
            .filter_map(|p| p.get("text").and_then(Value::as_str))
            .collect();
        return Ok(json!(text));
    }
    let parts = parts
        .iter()
        .map(|p| match p.get("type").and_then(Value::as_str) {
            Some("input_text") | Some("output_text") | Some("text") => {
                Ok(json!({"type": "text", "text": p.get("text").cloned().unwrap_or(json!(""))}))
            }
            Some("input_image") => {
                let mut image = Map::new();
                let url = p
                    .get("image_url")
                    .and_then(Value::as_str)
                    .ok_or_else(|| invalid("input", "input_image needs image_url"))?;
                image.insert("url".into(), json!(url));
                if let Some(detail) = p.get("detail") {
                    image.insert("detail".into(), detail.clone());
                }
                Ok(json!({"type": "image_url", "image_url": image}))
            }
            Some(other) => Err(invalid(
                "input",
                format!("unsupported content part '{other}'"),
            )),
            None => Err(invalid("input", "content part without a type")),
        })
        .collect::<Result<Vec<_>, _>>()?;
    Ok(Value::Array(parts))
}

fn push_tool(
    tool: &Value,
    tools: &mut Vec<Value>,
    namespaced: &mut NamespacedTools,
) -> Result<(), ProxyError> {
    match tool["type"].as_str() {
        Some("namespace") => {
            let namespace = tool["name"]
                .as_str()
                .ok_or_else(|| invalid("tools", "a namespace needs a name"))?;
            for inner in tool["tools"].as_array().into_iter().flatten() {
                let mut translated = translate_tool(inner)?;
                if let Some(name) = inner["name"].as_str() {
                    let chat_name = NamespacedTools::chat_name(namespace, name);
                    translated["function"]["name"] = json!(chat_name);
                    namespaced
                        .0
                        .insert(chat_name, (namespace.to_string(), name.to_string()));
                }
                tools.push(translated);
            }
        }
        // OpenAI runs this one itself; other upstreams have nothing to run it
        // with, and Codex offers it on every request.
        Some("web_search") => {
            tracing::debug!(target: "translation", "web_search is not available through the hub");
        }
        _ => tools.push(translate_tool(tool)?),
    }
    Ok(())
}

fn translate_tool(tool: &Value) -> Result<Value, ProxyError> {
    match tool.get("type").and_then(Value::as_str) {
        Some("function") => {
            let mut function = Map::new();
            for key in ["name", "description", "parameters", "strict"] {
                if let Some(v) = tool.get(key).filter(|v| !v.is_null()) {
                    function.insert(key.into(), v.clone());
                }
            }
            Ok(json!({"type": "function", "function": function}))
        }
        other => Err(invalid(
            "tools",
            format!("unsupported tool type '{}'", other.unwrap_or("none")),
        )),
    }
}

fn translate_tool_choice(choice: &Value) -> Value {
    match choice {
        Value::Object(o) if o.get("type").and_then(Value::as_str) == Some("function") => {
            json!({"type": "function", "function": {"name": chat_tool_name(choice)}})
        }
        other => other.clone(),
    }
}

fn translate_format(format: &Value) -> Option<Value> {
    match format.get("type").and_then(Value::as_str)? {
        "json_object" => Some(json!({"type": "json_object"})),
        "json_schema" => {
            let mut schema = format.as_object()?.clone();
            schema.remove("type");
            Some(json!({"type": "json_schema", "json_schema": schema}))
        }
        _ => None,
    }
}

/// A fresh id with the given prefix (`resp_`, `msg_`, `fc_`).
pub(crate) fn new_id(prefix: &str) -> String {
    format!("{prefix}{}", uuid::Uuid::new_v4().simple())
}

/// Chat `usage` → Responses `usage` (`null` when absent).
pub(crate) fn translate_usage(usage: Option<&Value>) -> Value {
    let Some(u) = usage.filter(|u| u.is_object()) else {
        return Value::Null;
    };
    let n = |v: Option<&Value>| v.and_then(Value::as_u64).unwrap_or(0);
    let input = n(u.get("prompt_tokens"));
    let output = n(u.get("completion_tokens"));
    json!({
        "input_tokens": input,
        "output_tokens": output,
        "total_tokens": u.get("total_tokens").and_then(Value::as_u64).unwrap_or(input + output),
        "input_tokens_details": {
            "cached_tokens": n(u.pointer("/prompt_tokens_details/cached_tokens")),
        },
        "output_tokens_details": {
            "reasoning_tokens": n(u.pointer("/completion_tokens_details/reasoning_tokens")),
        },
    })
}

/// `(status, incomplete_details)` for a chat `finish_reason`.
pub(crate) fn completion_status(finish_reason: Option<&str>) -> (&'static str, Value) {
    match finish_reason {
        Some("length") => ("incomplete", json!({"reason": "max_output_tokens"})),
        Some("content_filter") => ("incomplete", json!({"reason": "content_filter"})),
        _ => ("completed", Value::Null),
    }
}

/// Assemble a Responses object around `output` items.
pub(crate) fn response_object(
    id: &str,
    created_at: u64,
    model: &str,
    status: &str,
    incomplete_details: Value,
    output: Vec<Value>,
    usage: Value,
) -> Value {
    let output_text: String = output
        .iter()
        .filter(|i| i["type"] == "message")
        .flat_map(|i| i["content"].as_array().cloned().unwrap_or_default())
        .filter_map(|c| c["text"].as_str().map(str::to_string))
        .collect();
    json!({
        "id": id,
        "object": "response",
        "created_at": created_at,
        "status": status,
        "model": model,
        "output": output,
        "output_text": output_text,
        "incomplete_details": incomplete_details,
        "error": null,
        "usage": usage,
    })
}

/// Translate a buffered Chat Completions response into a Responses object.
pub fn translate_response(
    chat: &[u8],
    requested_model: &str,
    tools: &NamespacedTools,
) -> Result<Vec<u8>, ProxyError> {
    let chat: Value = serde_json::from_slice(chat)
        .map_err(|e| invalid("response", format!("invalid JSON: {e}")))?;
    let choice = &chat["choices"][0];
    let finish = choice["finish_reason"].as_str();
    let (status, incomplete) = completion_status(finish);
    let message = &choice["message"];

    let mut output = Vec::new();
    if let Some(text) = message["content"].as_str().filter(|t| !t.is_empty()) {
        output.push(json!({
            "type": "message",
            "id": new_id("msg_"),
            "role": "assistant",
            "status": status,
            "content": [{"type": "output_text", "text": text, "annotations": []}],
        }));
    }
    for call in message["tool_calls"].as_array().into_iter().flatten() {
        let mut item = tools.function_call(
            &new_id("fc_"),
            &call["id"],
            call["function"]["name"].as_str().unwrap_or_default(),
            call["function"]["arguments"].as_str().unwrap_or("{}"),
        );
        item["status"] = json!("completed");
        output.push(item);
    }
    let created = chat["created"].as_u64().unwrap_or(0);
    let body = response_object(
        &new_id("resp_"),
        created,
        requested_model,
        status,
        incomplete,
        output,
        translate_usage(chat.get("usage")),
    );
    serde_json::to_vec(&body).map_err(|e| invalid("response", e.to_string()))
}

/// The output item currently being streamed.
enum OpenItem {
    Message {
        id: String,
        text: String,
    },
    Call {
        /// Chat `tool_calls[].index` this item follows.
        index: u64,
        id: String,
        call_id: String,
        name: String,
        arguments: String,
    },
}

/// Turns chat completion chunks into Responses API stream events.
///
/// Items are emitted one at a time: text opens a message item, each new tool
/// call index opens a `function_call` item, and opening an item closes the
/// previous one.
pub struct ResponsesStream {
    response_id: String,
    model: String,
    tools: NamespacedTools,
    created_at: u64,
    seq: u64,
    started: bool,
    open: Option<OpenItem>,
    /// Finished items, as they appear in the final response's `output`.
    done: Vec<Value>,
    finish_reason: Option<String>,
    usage: Option<Value>,
    closed: bool,
}

impl ResponsesStream {
    pub fn new(requested_model: &str, tools: NamespacedTools) -> Self {
        Self {
            response_id: new_id("resp_"),
            model: requested_model.to_string(),
            tools,
            created_at: 0,
            seq: 0,
            started: false,
            open: None,
            done: Vec::new(),
            finish_reason: None,
            usage: None,
            closed: false,
        }
    }

    fn frame(&mut self, kind: &str, mut data: Value) -> String {
        data["type"] = json!(kind);
        data["sequence_number"] = json!(self.seq);
        self.seq += 1;
        format!("event: {kind}\ndata: {data}\n\n")
    }

    fn snapshot(&self, status: &str, incomplete: Value, usage: Value) -> Value {
        response_object(
            &self.response_id,
            self.created_at,
            &self.model,
            status,
            incomplete,
            self.done.clone(),
            usage,
        )
    }

    fn ensure_started(&mut self, out: &mut Vec<String>) {
        if self.started {
            return;
        }
        self.started = true;
        let response = self.snapshot("in_progress", Value::Null, Value::Null);
        out.push(self.frame("response.created", json!({"response": response})));
        out.push(self.frame("response.in_progress", json!({"response": response})));
    }

    fn output_index(&self) -> usize {
        self.done.len()
    }

    /// Close the open item (if any), emitting its `.done` events.
    fn close_open(&mut self, out: &mut Vec<String>, status: &str) {
        let Some(item) = self.open.take() else {
            return;
        };
        let output_index = self.output_index();
        let finished = match item {
            OpenItem::Message { id, text } => {
                let part = json!({"type": "output_text", "text": text, "annotations": []});
                out.push(self.frame(
                    "response.output_text.done",
                    json!({"item_id": id, "output_index": output_index, "content_index": 0, "text": text}),
                ));
                out.push(self.frame(
                    "response.content_part.done",
                    json!({"item_id": id, "output_index": output_index, "content_index": 0, "part": part}),
                ));
                json!({"type": "message", "id": id, "role": "assistant", "status": status,
                       "content": [part]})
            }
            OpenItem::Call {
                id,
                call_id,
                name,
                arguments,
                ..
            } => {
                out.push(self.frame(
                    "response.function_call_arguments.done",
                    json!({"item_id": id, "output_index": output_index, "arguments": arguments}),
                ));
                let mut item = self
                    .tools
                    .function_call(&id, &json!(call_id), &name, &arguments);
                item["status"] = json!("completed");
                item
            }
        };
        out.push(self.frame(
            "response.output_item.done",
            json!({"output_index": output_index, "item": finished}),
        ));
        self.done.push(finished);
    }

    fn push_text(&mut self, text: &str, out: &mut Vec<String>) {
        if !matches!(self.open, Some(OpenItem::Message { .. })) {
            self.close_open(out, "completed");
            let id = new_id("msg_");
            let output_index = self.output_index();
            out.push(self.frame(
                "response.output_item.added",
                json!({"output_index": output_index, "item": {"type": "message", "id": id,
                       "role": "assistant", "status": "in_progress", "content": []}}),
            ));
            out.push(self.frame(
                "response.content_part.added",
                json!({"item_id": id, "output_index": output_index, "content_index": 0,
                       "part": {"type": "output_text", "text": "", "annotations": []}}),
            ));
            self.open = Some(OpenItem::Message {
                id,
                text: String::new(),
            });
        }
        let output_index = self.output_index();
        let Some(OpenItem::Message { id, text: acc }) = &mut self.open else {
            unreachable!("a message item was just opened");
        };
        acc.push_str(text);
        let id = id.clone();
        out.push(self.frame(
            "response.output_text.delta",
            json!({"item_id": id, "output_index": output_index, "content_index": 0, "delta": text}),
        ));
    }

    fn push_tool_call(&mut self, call: &Value, out: &mut Vec<String>) {
        let index = call["index"].as_u64().unwrap_or(0);
        let same = matches!(&self.open, Some(OpenItem::Call { index: i, .. }) if *i == index);
        if !same {
            self.close_open(out, "completed");
            let id = new_id("fc_");
            let call_id = call["id"].as_str().unwrap_or_default().to_string();
            let name = call["function"]["name"]
                .as_str()
                .unwrap_or_default()
                .to_string();
            let output_index = self.output_index();
            let mut item = self.tools.function_call(&id, &json!(call_id), &name, "");
            item["status"] = json!("in_progress");
            out.push(self.frame(
                "response.output_item.added",
                json!({"output_index": output_index, "item": item}),
            ));
            self.open = Some(OpenItem::Call {
                index,
                id,
                call_id,
                name,
                arguments: String::new(),
            });
        }
        let delta = call["function"]["arguments"].as_str().unwrap_or_default();
        if delta.is_empty() {
            return;
        }
        let output_index = self.output_index();
        let Some(OpenItem::Call { id, arguments, .. }) = &mut self.open else {
            unreachable!("a call item is open");
        };
        arguments.push_str(delta);
        let id = id.clone();
        out.push(self.frame(
            "response.function_call_arguments.delta",
            json!({"item_id": id, "output_index": output_index, "delta": delta}),
        ));
    }

    /// Feed one parsed chat chunk; returns SSE frames to emit.
    pub fn feed_chunk(&mut self, chunk: &Value) -> Vec<String> {
        let mut out = Vec::new();
        if self.closed {
            return out;
        }
        if !self.started
            && let Some(created) = chunk["created"].as_u64()
        {
            self.created_at = created;
        }
        self.ensure_started(&mut out);
        if let Some(error) = chunk.get("error").filter(|e| !e.is_null()) {
            self.closed = true;
            self.close_open(&mut out, "incomplete");
            let error = error_object(error);
            let mut response = self.snapshot("failed", Value::Null, Value::Null);
            response["error"] = json!({"code": error["type"], "message": error["message"]});
            out.push(self.frame("response.failed", json!({"response": response})));
            return out;
        }
        if let Some(usage) = chunk.get("usage").filter(|u| u.is_object()) {
            self.usage = Some(usage.clone());
        }
        let Some(choice) = chunk["choices"].get(0) else {
            return out;
        };
        let delta = &choice["delta"];
        if let Some(text) = delta["content"].as_str().filter(|t| !t.is_empty()) {
            self.push_text(text, &mut out);
        }
        for call in delta["tool_calls"].as_array().into_iter().flatten() {
            self.push_tool_call(call, &mut out);
        }
        if let Some(reason) = choice["finish_reason"].as_str() {
            self.finish_reason = Some(reason.to_string());
        }
        out
    }

    /// The upstream ended; returns the closing SSE frames.
    pub fn finish(&mut self) -> Vec<String> {
        let mut out = Vec::new();
        if self.closed {
            return out;
        }
        self.closed = true;
        self.ensure_started(&mut out);
        let (status, incomplete) = completion_status(self.finish_reason.as_deref());
        self.close_open(&mut out, status);
        let usage = translate_usage(self.usage.as_ref());
        let response = self.snapshot(status, incomplete, usage);
        let kind = if status == "completed" {
            "response.completed"
        } else {
            "response.incomplete"
        };
        out.push(self.frame(kind, json!({"response": response})));
        out
    }
}

/// Wrap a chat completions SSE stream so the client receives Responses events.
pub fn wrap_chat_stream_as_responses(
    upstream: crate::application::ports::BoxedByteStream,
    requested_model: String,
    tools: NamespacedTools,
) -> crate::application::ports::BoxedByteStream {
    let mut fsm = ResponsesStream::new(&requested_model, tools);
    map_frames(upstream, move |frame| {
        let Some(frame) = frame else {
            return fsm.finish();
        };
        match parse_frame(frame).1.as_str() {
            "" => Vec::new(),
            "[DONE]" => fsm.finish(),
            data => match serde_json::from_str::<Value>(data) {
                Ok(chunk) => fsm.feed_chunk(&chunk),
                Err(e) => {
                    tracing::warn!(target: "translation", error = %e, "dropping unparseable chat chunk");
                    Vec::new()
                }
            },
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn req(v: Value) -> Value {
        let (out, _) = translate_request(&serde_json::to_vec(&v).unwrap()).unwrap();
        serde_json::from_slice(&out).unwrap()
    }

    fn req_err(v: Value) -> String {
        translate_request(&serde_json::to_vec(&v).unwrap())
            .unwrap_err()
            .to_string()
    }

    fn resp(chat: Value) -> Value {
        let out = translate_response(
            &serde_json::to_vec(&chat).unwrap(),
            "smart",
            &NamespacedTools::default(),
        )
        .unwrap();
        serde_json::from_slice(&out).unwrap()
    }

    #[test]
    fn string_input_becomes_a_user_message() {
        let out = req(json!({"model": "smart", "input": "hi"}));
        assert_eq!(out["model"], "smart");
        assert_eq!(out["messages"], json!([{"role": "user", "content": "hi"}]));
        assert!(out.get("stream").is_none());
    }

    #[test]
    fn instructions_become_the_system_message() {
        let out = req(json!({"model": "m", "instructions": "be brief", "input": "hi"}));
        assert_eq!(
            out["messages"],
            json!([
                {"role": "system", "content": "be brief"},
                {"role": "user", "content": "hi"}
            ])
        );
    }

    #[test]
    fn message_items_map_content_parts() {
        let out = req(json!({"model": "m", "input": [
            {"type": "message", "role": "developer", "content": "rules"},
            {"role": "user", "content": [
                {"type": "input_text", "text": "look"},
                {"type": "input_image", "image_url": "https://x/img.png", "detail": "low"}
            ]},
            {"type": "message", "role": "assistant", "content": [
                {"type": "output_text", "text": "seen"}
            ]}
        ]}));
        assert_eq!(
            out["messages"],
            json!([
                {"role": "system", "content": "rules"},
                {"role": "user", "content": [
                    {"type": "text", "text": "look"},
                    {"type": "image_url", "image_url": {"url": "https://x/img.png", "detail": "low"}}
                ]},
                {"role": "assistant", "content": "seen"}
            ])
        );
    }

    #[test]
    fn function_calls_fold_into_one_assistant_message() {
        let out = req(json!({"model": "m", "input": [
            {"role": "user", "content": "weather?"},
            {"type": "reasoning", "id": "rs_1", "summary": []},
            {"type": "function_call", "call_id": "c1", "name": "get", "arguments": "{\"a\":1}"},
            {"type": "function_call", "call_id": "c2", "name": "get", "arguments": "{}"},
            {"type": "function_call_output", "call_id": "c1", "output": "sunny"},
            {"type": "function_call_output", "call_id": "c2", "output": "rain"}
        ]}));
        assert_eq!(
            out["messages"],
            json!([
                {"role": "user", "content": "weather?"},
                {"role": "assistant", "content": null, "tool_calls": [
                    {"id": "c1", "type": "function", "function": {"name": "get", "arguments": "{\"a\":1}"}},
                    {"id": "c2", "type": "function", "function": {"name": "get", "arguments": "{}"}}
                ]},
                {"role": "tool", "tool_call_id": "c1", "content": "sunny"},
                {"role": "tool", "tool_call_id": "c2", "content": "rain"}
            ])
        );
    }

    #[test]
    fn assistant_text_then_function_call_share_a_message() {
        let out = req(json!({"model": "m", "input": [
            {"type": "message", "role": "assistant", "content": [{"type": "output_text", "text": "let me check"}]},
            {"type": "function_call", "call_id": "c1", "name": "get", "arguments": "{}"}
        ]}));
        assert_eq!(
            out["messages"],
            json!([{"role": "assistant", "content": "let me check", "tool_calls": [
                {"id": "c1", "type": "function", "function": {"name": "get", "arguments": "{}"}}
            ]}])
        );
    }

    #[test]
    fn tools_options_and_format_are_mapped() {
        let out = req(json!({
            "model": "m", "input": "hi", "stream": true,
            "tools": [{"type": "function", "name": "get", "description": "d",
                       "parameters": {"type": "object"}, "strict": true}],
            "tool_choice": {"type": "function", "name": "get"},
            "parallel_tool_calls": false,
            "max_output_tokens": 50, "temperature": 0.2, "top_p": 0.9,
            "reasoning": {"effort": "high"},
            "text": {"format": {"type": "json_schema", "name": "out",
                                 "schema": {"type": "object"}, "strict": true}},
            "store": false, "metadata": {"k": "v"}, "user": "u1"
        }));
        assert_eq!(
            out["tools"],
            json!([{"type": "function", "function": {"name": "get", "description": "d",
                     "parameters": {"type": "object"}, "strict": true}}])
        );
        assert_eq!(
            out["tool_choice"],
            json!({"type": "function", "function": {"name": "get"}})
        );
        assert_eq!(out["parallel_tool_calls"], false);
        assert_eq!(out["max_tokens"], 50);
        assert_eq!(out["temperature"], 0.2);
        assert_eq!(out["top_p"], 0.9);
        assert_eq!(out["reasoning_effort"], "high");
        assert_eq!(
            out["response_format"],
            json!({"type": "json_schema", "json_schema": {"name": "out",
                    "schema": {"type": "object"}, "strict": true}})
        );
        assert_eq!(out["stream"], true);
        assert_eq!(out["user"], "u1");
        assert!(out.get("store").is_none() && out.get("metadata").is_none());
    }

    #[test]
    fn string_tool_choice_and_json_object_format_pass_through() {
        let out = req(
            json!({"model": "m", "input": "hi", "tool_choice": "required",
                             "text": {"format": {"type": "json_object"}}}),
        );
        assert_eq!(out["tool_choice"], "required");
        assert_eq!(out["response_format"], json!({"type": "json_object"}));
        let out = req(json!({"model": "m", "input": "hi", "text": {"format": {"type": "text"}}}));
        assert!(out.get("response_format").is_none());
    }

    #[test]
    fn unsupported_requests_are_rejected() {
        assert!(
            req_err(json!({"model": "m", "input": "hi", "previous_response_id": "resp_1"}))
                .contains("previous_response_id")
        );
        assert!(
            req_err(json!({"model": "m", "input": "hi", "tools": [{"type": "file_search"}]}))
                .contains("file_search")
        );
        assert!(
            req_err(json!({"model": "m", "input": [{"type": "file_search_call"}]}))
                .contains("file_search_call")
        );
        assert!(req_err(json!({"input": "hi"})).contains("model"));
        assert!(req_err(json!({"model": "m"})).contains("input"));
    }

    #[test]
    fn null_previous_response_id_is_accepted() {
        let out = req(json!({"model": "m", "input": "hi", "previous_response_id": null}));
        assert_eq!(out["messages"][0]["content"], "hi");
    }

    #[test]
    fn text_response_becomes_a_message_item() {
        let out = resp(json!({
            "id": "chatcmpl-1", "object": "chat.completion", "created": 1700000000,
            "model": "glm-5",
            "choices": [{"index": 0, "finish_reason": "stop",
                         "message": {"role": "assistant", "content": "hello"}}],
            "usage": {"prompt_tokens": 10, "completion_tokens": 3, "total_tokens": 13,
                      "prompt_tokens_details": {"cached_tokens": 4},
                      "completion_tokens_details": {"reasoning_tokens": 1}}
        }));
        assert_eq!(out["object"], "response");
        assert!(out["id"].as_str().unwrap().starts_with("resp_"));
        assert_eq!(out["status"], "completed");
        assert_eq!(out["model"], "smart");
        assert_eq!(out["created_at"], 1700000000);
        assert_eq!(out["incomplete_details"], Value::Null);
        assert_eq!(out["output"].as_array().unwrap().len(), 1);
        let msg = &out["output"][0];
        assert_eq!(msg["type"], "message");
        assert_eq!(msg["role"], "assistant");
        assert_eq!(msg["status"], "completed");
        assert_eq!(
            msg["content"],
            json!([{"type": "output_text", "text": "hello", "annotations": []}])
        );
        assert_eq!(out["output_text"], "hello");
        assert_eq!(
            out["usage"],
            json!({"input_tokens": 10, "output_tokens": 3, "total_tokens": 13,
                   "input_tokens_details": {"cached_tokens": 4},
                   "output_tokens_details": {"reasoning_tokens": 1}})
        );
    }

    #[test]
    fn tool_calls_become_function_call_items() {
        let out = resp(json!({
            "id": "c", "model": "m", "created": 1,
            "choices": [{"index": 0, "finish_reason": "tool_calls",
                "message": {"role": "assistant", "content": null, "tool_calls": [
                    {"id": "call_1", "type": "function",
                     "function": {"name": "get", "arguments": "{\"a\":1}"}}
                ]}}],
            "usage": {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2}
        }));
        assert_eq!(out["status"], "completed");
        let items = out["output"].as_array().unwrap();
        assert_eq!(items.len(), 1, "no empty message item");
        assert_eq!(items[0]["type"], "function_call");
        assert_eq!(items[0]["call_id"], "call_1");
        assert_eq!(items[0]["name"], "get");
        assert_eq!(items[0]["arguments"], "{\"a\":1}");
        assert_eq!(items[0]["status"], "completed");
        assert!(items[0]["id"].as_str().unwrap().starts_with("fc_"));
    }

    #[test]
    fn length_finish_is_incomplete() {
        let out = resp(json!({
            "id": "c", "model": "m", "created": 1,
            "choices": [{"index": 0, "finish_reason": "length",
                         "message": {"role": "assistant", "content": "trunc"}}]
        }));
        assert_eq!(out["status"], "incomplete");
        assert_eq!(
            out["incomplete_details"],
            json!({"reason": "max_output_tokens"})
        );
        assert_eq!(out["output"][0]["status"], "incomplete");
        assert_eq!(out["usage"], Value::Null);
    }

    /// Parse emitted SSE frames into `(event, data)` pairs.
    fn events(frames: &[String]) -> Vec<(String, Value)> {
        frames
            .iter()
            .map(|f| {
                let mut ev = String::new();
                let mut data = Value::Null;
                for line in f.lines() {
                    if let Some(e) = line.strip_prefix("event: ") {
                        ev = e.to_string();
                    } else if let Some(d) = line.strip_prefix("data: ") {
                        data = serde_json::from_str(d).unwrap();
                    }
                }
                assert!(
                    f.ends_with("\n\n"),
                    "frame must end with a blank line: {f:?}"
                );
                assert_eq!(data["type"], ev.as_str(), "event line matches data.type");
                (ev, data)
            })
            .collect()
    }

    fn run(chunks: &[Value]) -> Vec<(String, Value)> {
        let mut fsm = ResponsesStream::new("smart", NamespacedTools::default());
        let mut frames = Vec::new();
        for c in chunks {
            frames.extend(fsm.feed_chunk(c));
        }
        frames.extend(fsm.finish());
        events(&frames)
    }

    fn names(evs: &[(String, Value)]) -> Vec<&str> {
        evs.iter().map(|(e, _)| e.as_str()).collect()
    }

    fn text_chunk(text: &str) -> Value {
        json!({"id": "c", "created": 5, "model": "glm-5",
               "choices": [{"index": 0, "delta": {"content": text}, "finish_reason": null}]})
    }

    #[test]
    fn text_stream_emits_the_responses_event_sequence() {
        let evs = run(&[
            json!({"id": "c", "created": 5, "choices": [{"index": 0, "delta": {"role": "assistant"}}]}),
            text_chunk("Hel"),
            text_chunk("lo"),
            json!({"id": "c", "choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}]}),
            json!({"id": "c", "choices": [], "usage": {"prompt_tokens": 7, "completion_tokens": 2, "total_tokens": 9}}),
        ]);
        assert_eq!(
            names(&evs),
            vec![
                "response.created",
                "response.in_progress",
                "response.output_item.added",
                "response.content_part.added",
                "response.output_text.delta",
                "response.output_text.delta",
                "response.output_text.done",
                "response.content_part.done",
                "response.output_item.done",
                "response.completed",
            ]
        );
        let seq: Vec<u64> = evs
            .iter()
            .map(|(_, d)| d["sequence_number"].as_u64().unwrap())
            .collect();
        assert_eq!(seq, (0..evs.len() as u64).collect::<Vec<_>>());
        assert_eq!(evs[0].1["response"]["status"], "in_progress");
        assert_eq!(evs[0].1["response"]["model"], "smart");
        assert_eq!(evs[4].1["delta"], "Hel");
        assert_eq!(evs[6].1["text"], "Hello");
        let done = &evs[9].1["response"];
        assert_eq!(done["status"], "completed");
        assert_eq!(done["output"][0]["content"][0]["text"], "Hello");
        assert_eq!(done["output_text"], "Hello");
        assert_eq!(done["usage"]["input_tokens"], 7);
        assert_eq!(done["usage"]["total_tokens"], 9);
        let item_id = evs[2].1["item"]["id"].as_str().unwrap();
        assert_eq!(evs[4].1["item_id"], item_id);
        assert_eq!(evs[0].1["response"]["id"], done["id"]);
    }

    #[test]
    fn tool_call_stream_emits_function_call_items() {
        let evs = run(&[
            json!({"choices": [{"index": 0, "delta": {"tool_calls": [
                {"index": 0, "id": "call_1", "type": "function",
                 "function": {"name": "get", "arguments": ""}}]}}]}),
            json!({"choices": [{"index": 0, "delta": {"tool_calls": [
                {"index": 0, "function": {"arguments": "{\"a\""}}]}}]}),
            json!({"choices": [{"index": 0, "delta": {"tool_calls": [
                {"index": 0, "function": {"arguments": ":1}"}}]}}]}),
            json!({"choices": [{"index": 0, "delta": {}, "finish_reason": "tool_calls"}]}),
        ]);
        assert_eq!(
            names(&evs),
            vec![
                "response.created",
                "response.in_progress",
                "response.output_item.added",
                "response.function_call_arguments.delta",
                "response.function_call_arguments.delta",
                "response.function_call_arguments.done",
                "response.output_item.done",
                "response.completed",
            ]
        );
        assert_eq!(evs[2].1["item"]["type"], "function_call");
        assert_eq!(evs[2].1["item"]["call_id"], "call_1");
        assert_eq!(evs[2].1["item"]["name"], "get");
        assert_eq!(evs[5].1["arguments"], "{\"a\":1}");
        let item = &evs[7].1["response"]["output"][0];
        assert_eq!(item["type"], "function_call");
        assert_eq!(item["arguments"], "{\"a\":1}");
        assert_eq!(item["status"], "completed");
    }

    #[test]
    fn text_then_tool_call_closes_the_message_first() {
        let evs = run(&[
            text_chunk("checking"),
            json!({"choices": [{"index": 0, "delta": {"tool_calls": [
                {"index": 0, "id": "c1", "function": {"name": "get", "arguments": "{}"}}]}}]}),
            json!({"choices": [{"index": 0, "delta": {}, "finish_reason": "tool_calls"}]}),
        ]);
        let n = names(&evs);
        let msg_done = n
            .iter()
            .position(|e| *e == "response.output_item.done")
            .unwrap();
        let fc_added = n
            .iter()
            .rposition(|e| *e == "response.output_item.added")
            .unwrap();
        assert!(msg_done < fc_added, "{n:?}");
        assert_eq!(evs[fc_added].1["output_index"], 1);
        let out = &evs.last().unwrap().1["response"]["output"];
        assert_eq!(out.as_array().unwrap().len(), 2);
    }

    #[test]
    fn length_finish_ends_with_response_incomplete() {
        let evs = run(&[
            text_chunk("trunc"),
            json!({"choices": [{"index": 0, "delta": {}, "finish_reason": "length"}]}),
        ]);
        let (name, data) = evs.last().unwrap();
        assert_eq!(name, "response.incomplete");
        assert_eq!(data["response"]["status"], "incomplete");
        assert_eq!(
            data["response"]["incomplete_details"]["reason"],
            "max_output_tokens"
        );
    }

    #[test]
    fn empty_stream_still_completes() {
        let evs = run(&[]);
        assert_eq!(
            names(&evs),
            vec![
                "response.created",
                "response.in_progress",
                "response.completed"
            ]
        );
    }

    #[tokio::test]
    async fn wrapper_reassembles_frames_split_across_chunks() {
        use futures::StreamExt;
        let sse = format!(
            "data: {}\n\ndata: {}\n\ndata: [DONE]\n\n",
            text_chunk("héllo"),
            json!({"choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}]})
        );
        let bytes = sse.into_bytes();
        // Split inside the multi-byte 'é' and mid-frame.
        let cut = bytes.iter().position(|b| *b == 0xC3).unwrap() + 1;
        let chunks: Vec<Result<bytes::Bytes, crate::application::ports::BoxedError>> = vec![
            Ok(bytes::Bytes::copy_from_slice(&bytes[..cut])),
            Ok(bytes::Bytes::copy_from_slice(&bytes[cut..])),
        ];
        let upstream: crate::application::ports::BoxedByteStream =
            Box::pin(futures::stream::iter(chunks));
        let out: Vec<String> =
            wrap_chat_stream_as_responses(upstream, "smart".into(), NamespacedTools::default())
                .map(|c| String::from_utf8(c.unwrap().to_vec()).unwrap())
                .collect()
                .await;
        let evs = events(
            &out.concat()
                .split_inclusive("\n\n")
                .map(str::to_string)
                .collect::<Vec<_>>(),
        );
        let delta = evs
            .iter()
            .find(|(e, _)| e == "response.output_text.delta")
            .unwrap();
        assert_eq!(delta.1["delta"], "héllo");
        assert_eq!(evs.last().unwrap().0, "response.completed");
    }

    /// What Codex sends: tools grouped in namespaces, and a hosted web search.
    #[test]
    fn namespaced_tools_are_flattened_and_named_back() {
        let body = json!({"model": "m", "tool_choice": "auto",
        "input": [
            {"type": "function_call", "call_id": "c0", "namespace": "goals",
             "name": "get_goal", "arguments": "{}"},
            {"type": "function_call_output", "call_id": "c0", "output": "none"},
        ],
        "tools": [
            {"type": "function", "name": "exec", "parameters": {}},
            {"type": "namespace", "name": "goals", "description": "d", "tools": [
                {"type": "function", "name": "get_goal", "parameters": {}},
            ]},
            {"type": "web_search", "external_web_access": false},
        ]});
        let (chat, tools) = translate_request(&serde_json::to_vec(&body).unwrap()).unwrap();
        let chat: Value = serde_json::from_slice(&chat).unwrap();
        let names: Vec<_> = chat["tools"]
            .as_array()
            .unwrap()
            .iter()
            .map(|t| t["function"]["name"].as_str().unwrap())
            .collect();
        assert_eq!(names, ["exec", "goals__get_goal"]);
        assert_eq!(
            chat["messages"][0]["tool_calls"][0]["function"]["name"],
            "goals__get_goal"
        );

        let call = |name: &str| {
            json!({"index": 0, "id": "c1", "type": "function",
                   "function": {"name": name, "arguments": "{}"}})
        };
        let answer = json!({"choices": [{"finish_reason": "tool_calls",
            "message": {"tool_calls": [call("goals__get_goal"), call("exec")]}}]});
        let out: Value = serde_json::from_slice(
            &translate_response(&serde_json::to_vec(&answer).unwrap(), "m", &tools).unwrap(),
        )
        .unwrap();
        assert_eq!(out["output"][0]["namespace"], "goals");
        assert_eq!(out["output"][0]["name"], "get_goal");
        assert_eq!(out["output"][1]["name"], "exec");
        assert!(out["output"][1].get("namespace").is_none());

        let mut stream = ResponsesStream::new("m", tools);
        let mut frames = stream.feed_chunk(
            &json!({"choices": [{"delta": {"tool_calls": [call("goals__get_goal")]}}]}),
        );
        frames.extend(stream.finish());
        for event in [
            "output_item.added",
            "output_item.done",
            "response.completed",
        ] {
            let frame = frames.iter().find(|f| f.contains(event)).unwrap();
            assert!(frame.contains(r#""namespace":"goals""#), "{frame}");
            assert!(frame.contains(r#""name":"get_goal""#), "{frame}");
        }
    }

    #[test]
    fn a_request_with_only_web_search_offers_no_tools() {
        let out = req(json!({"model": "m", "input": "hi", "tool_choice": "auto",
                             "tools": [{"type": "web_search"}]}));
        assert!(out.get("tools").is_none());
        assert!(out.get("tool_choice").is_none());
    }

    #[test]
    fn long_namespaced_names_fit_the_chat_limit() {
        let name = NamespacedTools::chat_name(&"n".repeat(60), "do_it");
        assert_eq!(name.len(), MAX_TOOL_NAME);
        assert!(name.ends_with("__do_it"));
    }
}
