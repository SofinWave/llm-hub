//! Upstream errors in the client's format.

use crate::application::ports::ApiFormat;
use bytes::Bytes;
use serde_json::{Value, json};

const MAX_RAW_CHARS: usize = 500;

/// `{type, message}` from any error shape seen in the wild: an object, a bare
/// string, or `code` instead of `type` (Responses API).
pub fn error_object(error: &Value) -> Value {
    let text = |key: &str| error.get(key).and_then(Value::as_str);
    json!({
        "type": text("type").or(text("code")).unwrap_or("api_error"),
        "message": text("message").or(error.as_str()).unwrap_or("unknown error"),
    })
}

/// A complete error body for a client speaking `format`.
pub fn error_body(error: Value, format: ApiFormat) -> Bytes {
    let body = match format {
        ApiFormat::Anthropic => json!({"type": "error", "error": error}),
        ApiFormat::OpenAI => json!({"error": error}),
    };
    Bytes::from(body.to_string())
}

/// Translate the body of a non-2xx upstream response. Gateways in front of a
/// provider answer in their own shapes (or in HTML), so whatever text there is
/// becomes the message.
pub fn translate_error_body(body: &[u8], format: ApiFormat) -> Bytes {
    let parsed = serde_json::from_slice::<Value>(body).unwrap_or(Value::Null);
    let error = match parsed.get("error").filter(|e| !e.is_null()) {
        Some(error) => error_object(error),
        None => {
            let named = ["message", "detail"]
                .iter()
                .find_map(|k| parsed.get(*k).and_then(Value::as_str));
            let raw: String = String::from_utf8_lossy(body)
                .trim()
                .chars()
                .take(MAX_RAW_CHARS)
                .collect();
            let message = match named {
                Some(message) => message,
                None if raw.is_empty() => "upstream returned an empty error",
                None => &raw,
            };
            json!({"type": "api_error", "message": message})
        }
    };
    error_body(error, format)
}
