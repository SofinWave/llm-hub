//! SSE event parser. Frames byte chunks into `event: ... \n data: ... \n\n` records,
//! exposed via a streaming API so the caller can feed bytes as they arrive.

use crate::adapters::sse::{FrameBuffer, parse_frame};
use crate::domain::UsageState;
use serde::Deserialize;

#[derive(Deserialize)]
struct MessageStartEvent {
    message: MessageStartInner,
}

#[derive(Deserialize)]
struct MessageStartInner {
    usage: MessageStartUsage,
}

#[derive(Deserialize)]
struct MessageStartUsage {
    #[serde(default)]
    input_tokens: Option<u64>,
    #[serde(default)]
    output_tokens: Option<u64>,
    #[serde(default)]
    cache_creation_input_tokens: Option<u64>,
    #[serde(default)]
    cache_read_input_tokens: Option<u64>,
    #[serde(default)]
    cache_creation: Option<CacheCreationUsage>,
}

#[derive(Deserialize)]
struct CacheCreationUsage {
    #[serde(default)]
    ephemeral_1h_input_tokens: Option<u64>,
}

#[derive(Deserialize)]
struct MessageDeltaEvent {
    #[serde(default)]
    usage: Option<MessageDeltaUsage>,
}

#[derive(Deserialize)]
struct MessageDeltaUsage {
    #[serde(default)]
    input_tokens: Option<u64>,
    #[serde(default)]
    output_tokens: Option<u64>,
    #[serde(default)]
    cache_creation_input_tokens: Option<u64>,
    #[serde(default)]
    cache_read_input_tokens: Option<u64>,
}

/// Anthropic-flavoured SSE parser. Maintains a partial-line buffer and decodes
/// `message_start` / `message_delta` events.
pub struct AnthropicSseParser {
    buf: FrameBuffer,
    pub state: UsageState,
}

impl Default for AnthropicSseParser {
    fn default() -> Self {
        Self::new()
    }
}

impl AnthropicSseParser {
    pub fn new() -> Self {
        Self {
            buf: FrameBuffer::default(),
            state: UsageState::default(),
        }
    }

    pub fn feed(&mut self, chunk: &[u8]) {
        self.buf.push(chunk);
        while let Some(frame) = self.buf.next_frame() {
            self.consume_event(&frame);
        }
    }

    /// The upstream ended: read a last frame that had no blank line after it.
    pub fn end(&mut self) {
        if let Some(frame) = self.buf.take_rest() {
            self.consume_event(&frame);
        }
    }

    fn consume_event(&mut self, frame: &str) {
        let (name, data) = parse_frame(frame);
        match name {
            "message_start" => self.consume_message_start(data.as_bytes()),
            "message_delta" => self.consume_message_delta(data.as_bytes()),
            _ => {}
        }
    }

    fn consume_message_start(&mut self, data: &[u8]) {
        let Ok(ev) = serde_json::from_slice::<MessageStartEvent>(data) else {
            return;
        };
        self.state.input_tokens = ev.message.usage.input_tokens;
        self.state.output_tokens = ev.message.usage.output_tokens;
        self.state.cache_creation_tokens = ev.message.usage.cache_creation_input_tokens;
        self.state.cache_creation_1h_tokens = ev
            .message
            .usage
            .cache_creation
            .and_then(|c| c.ephemeral_1h_input_tokens);
        self.state.cache_read_tokens = ev.message.usage.cache_read_input_tokens;
    }

    fn consume_message_delta(&mut self, data: &[u8]) {
        let Ok(ev) = serde_json::from_slice::<MessageDeltaEvent>(data) else {
            return;
        };
        let Some(u) = ev.usage else {
            return;
        };
        // Totals so far: a count repeated here replaces the one from
        // `message_start`, which is 0 when the upstream learns it only at the end.
        for (total, reported) in [
            (&mut self.state.input_tokens, u.input_tokens),
            (&mut self.state.output_tokens, u.output_tokens),
            (
                &mut self.state.cache_creation_tokens,
                u.cache_creation_input_tokens,
            ),
            (&mut self.state.cache_read_tokens, u.cache_read_input_tokens),
        ] {
            *total = reported.or(*total);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const STREAM: &[u8] = b"event: message_start\ndata: {\"type\":\"message_start\",\"message\":{\"id\":\"x\",\"usage\":{\"input_tokens\":100,\"cache_creation_input_tokens\":50,\"cache_read_input_tokens\":25,\"output_tokens\":1}}}\n\nevent: ping\ndata: {\"type\":\"ping\"}\n\nevent: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"delta\":{\"text\":\"hi\"}}\n\nevent: message_delta\ndata: {\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"end_turn\"},\"usage\":{\"output_tokens\":42}}\n\nevent: message_stop\ndata: {\"type\":\"message_stop\"}\n\n";

    #[test]
    fn parses_full_stream_in_one_chunk() {
        let mut p = AnthropicSseParser::new();
        p.feed(STREAM);
        assert_eq!(p.state.input_tokens, Some(100));
        assert_eq!(p.state.output_tokens, Some(42));
        assert_eq!(p.state.cache_creation_tokens, Some(50));
        assert_eq!(p.state.cache_read_tokens, Some(25));
    }

    #[test]
    fn parses_stream_split_at_arbitrary_byte_boundaries() {
        let mut p = AnthropicSseParser::new();
        // Feed one byte at a time.
        for b in STREAM.iter() {
            p.feed(std::slice::from_ref(b));
        }
        assert_eq!(p.state.input_tokens, Some(100));
        assert_eq!(p.state.output_tokens, Some(42));
    }

    #[test]
    fn parses_1h_cache_creation_breakdown() {
        let mut p = AnthropicSseParser::new();
        p.feed(b"event: message_start\ndata: {\"type\":\"message_start\",\"message\":{\"id\":\"x\",\"usage\":{\"input_tokens\":10,\"cache_creation_input_tokens\":1000,\"cache_creation\":{\"ephemeral_5m_input_tokens\":200,\"ephemeral_1h_input_tokens\":800},\"output_tokens\":1}}}\n\n");
        assert_eq!(p.state.cache_creation_tokens, Some(1000));
        assert_eq!(p.state.cache_creation_1h_tokens, Some(800));
    }

    #[test]
    fn ignores_unknown_events() {
        let mut p = AnthropicSseParser::new();
        p.feed(b"event: unknown\ndata: {\"foo\":1}\n\n");
        assert_eq!(p.state, UsageState::default());
    }

    #[test]
    fn tolerates_missing_data_line() {
        let mut p = AnthropicSseParser::new();
        p.feed(b"event: message_start\n\n");
        assert_eq!(p.state, UsageState::default());
    }
}
