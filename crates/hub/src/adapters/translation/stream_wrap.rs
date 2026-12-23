//! Async stream wrappers that apply bidirectional translation on-the-fly.
//!
//! - `wrap_openai_to_anthropic`: upstream speaks OpenAI SSE → client expects Anthropic SSE.
//! - `wrap_anthropic_to_openai`: upstream speaks Anthropic SSE → client expects OpenAI chunks.

use crate::adapters::sse::{map_frames, parse_frame};
use crate::adapters::translation::anthropic_to_openai::stream::OpenAiToAnthropicStream;
use crate::adapters::translation::openai_to_anthropic::stream::AnthropicToOpenAiStream;
use crate::application::ports::BoxedByteStream;
use serde_json::Value;

fn parse_data(data: &str) -> Option<Value> {
    serde_json::from_str(data)
        .inspect_err(|e| {
            tracing::warn!(target: "translation", error = %e, data, "failed to parse SSE chunk; dropping");
        })
        .ok()
}

/// Wrap an upstream OpenAI SSE stream so the client receives Anthropic SSE events.
pub fn wrap_openai_to_anthropic(upstream: BoxedByteStream) -> BoxedByteStream {
    let mut fsm = OpenAiToAnthropicStream::new();
    map_frames(upstream, move |frame| {
        // MiniMax sends no `[DONE]`: it closes after the `finish_reason` chunk.
        let Some(frame) = frame else {
            return fsm.finish();
        };
        match parse_frame(frame).1.as_str() {
            "" => Vec::new(),
            "[DONE]" => fsm.finish(),
            data => parse_data(data).map_or_else(Vec::new, |chunk| fsm.feed_chunk(&chunk)),
        }
    })
}

/// Wrap an upstream Anthropic SSE stream so the client receives OpenAI chat.completion.chunk SSE.
pub fn wrap_anthropic_to_openai(upstream: BoxedByteStream) -> BoxedByteStream {
    let mut fsm = AnthropicToOpenAiStream::new();
    map_frames(upstream, move |frame| {
        let (event, data) = parse_frame(frame.unwrap_or_default());
        if event.is_empty() || data.is_empty() {
            return Vec::new();
        }
        parse_data(&data).map_or_else(Vec::new, |data| fsm.feed_event(event, &data))
    })
}

#[cfg(test)]
mod done_sentinel_tests {
    use super::*;
    use crate::application::ports::BoxedError;
    use bytes::Bytes;
    use futures::StreamExt;

    fn collect(chunks: Vec<&'static str>) -> String {
        let items: Vec<Result<Bytes, BoxedError>> =
            chunks.into_iter().map(|s| Ok(Bytes::from(s))).collect();
        let upstream: BoxedByteStream = Box::pin(futures::stream::iter(items));
        let wrapped = wrap_openai_to_anthropic(upstream);
        let rt = tokio::runtime::Runtime::new().unwrap();
        let out: Vec<_> = rt.block_on(async { wrapped.collect::<Vec<_>>().await });
        out.into_iter()
            .filter_map(|r| r.ok())
            .map(|b| String::from_utf8_lossy(&b).to_string())
            .collect()
    }

    /// MiniMax terminates its OpenAI SSE stream with a `finish_reason` chunk and
    /// then simply closes the connection — it never sends `data: [DONE]`.
    #[test]
    fn stream_without_done_sentinel_still_terminates() {
        let s = collect(vec![
            "data: {\"id\":\"abc\",\"model\":\"MiniMax-M2\",\"choices\":[{\"index\":0,\"delta\":{\"content\":\"Hello\"}}]}\n\n",
            "data: {\"id\":\"abc\",\"model\":\"MiniMax-M2\",\"choices\":[{\"finish_reason\":\"stop\",\"index\":0,\"delta\":{\"content\":\" world\"}}]}\n\n",
        ]);

        assert!(s.contains("Hello"), "text missing: {s}");
        assert!(s.contains(" world"), "tail text missing: {s}");
        assert!(
            s.contains("content_block_stop"),
            "no content_block_stop: {s}"
        );
        assert!(s.contains("message_delta"), "no message_delta: {s}");
        assert!(s.contains("message_stop"), "no message_stop: {s}");
    }

    /// A TCP/reqwest chunk boundary can fall inside a multi-byte UTF-8 character.
    /// The wrapper must not destroy that character.
    #[test]
    fn split_multibyte_char_across_chunks_is_not_corrupted() {
        let frame = "data: {\"id\":\"a\",\"model\":\"m\",\"choices\":[{\"index\":0,\"delta\":{\"content\":\"Hà Nội\"}}]}\n\ndata: [DONE]\n\n";
        let bytes = frame.as_bytes();
        // Split inside the 2-byte 'à' (0xC3 0xA0) which follows "...content\":\"H".
        let cut = frame.find('à').unwrap() + 1;
        let items: Vec<Result<Bytes, BoxedError>> = vec![
            Ok(Bytes::copy_from_slice(&bytes[..cut])),
            Ok(Bytes::copy_from_slice(&bytes[cut..])),
        ];
        let upstream: BoxedByteStream = Box::pin(futures::stream::iter(items));
        let wrapped = wrap_openai_to_anthropic(upstream);
        let rt = tokio::runtime::Runtime::new().unwrap();
        let out: Vec<_> = rt.block_on(async { wrapped.collect::<Vec<_>>().await });
        let s: String = out
            .into_iter()
            .filter_map(|r| r.ok())
            .map(|b| String::from_utf8_lossy(&b).to_string())
            .collect();

        assert!(!s.contains('\u{FFFD}'), "character destroyed: {s}");
        assert!(s.contains("Hà Nội"), "text corrupted: {s}");
    }

    /// Control: with `[DONE]` present the terminator events are emitted today.
    #[test]
    fn stream_with_done_sentinel_terminates() {
        let s = collect(vec![
            "data: {\"id\":\"abc\",\"model\":\"m\",\"choices\":[{\"index\":0,\"delta\":{\"content\":\"Hi\"}}]}\n\n",
            "data: [DONE]\n\n",
        ]);
        assert!(s.contains("message_stop"), "no message_stop: {s}");
    }

    async fn to_openai(chunks: Vec<Result<Bytes, BoxedError>>) -> Vec<Result<String, String>> {
        wrap_anthropic_to_openai(Box::pin(futures::stream::iter(chunks)))
            .map(|r| {
                r.map(|b| String::from_utf8(b.to_vec()).unwrap())
                    .map_err(|e| e.to_string())
            })
            .collect()
            .await
    }

    const ANTHROPIC_STREAM: &str = concat!(
        "event: message_start\n",
        "data: {\"type\":\"message_start\",\"message\":{\"id\":\"m\",\"model\":\"claude\",\"usage\":{\"input_tokens\":3,\"output_tokens\":0}}}\n\n",
        ": keep-alive\n\n",
        "event: content_block_start\n",
        "data: {\"type\":\"content_block_start\",\"index\":0,\"content_block\":{\"type\":\"text\",\"text\":\"\"}}\n\n",
        "event: content_block_delta\n",
        "data: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"text_delta\",\"text\":\"Hà Nội\"}}\n\n",
        "event: content_block_delta\n",
        "data: {not json}\n\n",
        "event: content_block_stop\n",
        "data: {\"type\":\"content_block_stop\",\"index\":0}\n\n",
        "event: message_delta\n",
        "data: {\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"end_turn\"},\"usage\":{\"output_tokens\":2}}\n\n",
        "event: message_stop\n",
        "data: {\"type\":\"message_stop\"}\n\n",
        "event: content_block_delta\n",
        "data: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"text_delta\",\"text\":\"late\"}}\n\n",
    );

    /// Cut into 7-byte pieces, so frames and characters straddle chunks.
    #[tokio::test]
    async fn anthropic_stream_reaches_an_openai_client_whole_and_ends_once() {
        let chunks = ANTHROPIC_STREAM
            .as_bytes()
            .chunks(7)
            .map(|c| Ok(Bytes::copy_from_slice(c)))
            .collect();
        let out: String = to_openai(chunks)
            .await
            .into_iter()
            .map(|r| r.unwrap())
            .collect();

        let payloads: Vec<&str> = out
            .split("\n\n")
            .filter_map(|f| f.strip_prefix("data: "))
            .collect();
        assert_eq!(payloads.last(), Some(&"[DONE]"));
        let values: Vec<serde_json::Value> = payloads[..payloads.len() - 1]
            .iter()
            .map(|p| serde_json::from_str(p).unwrap())
            .collect();
        let text: String = values
            .iter()
            .filter_map(|v| v["choices"][0]["delta"]["content"].as_str())
            .collect();
        assert_eq!(text, "Hà Nội", "nothing lost, nothing after the end");
        assert!(
            values
                .iter()
                .any(|v| v["choices"][0]["finish_reason"] == "stop")
        );
    }

    #[tokio::test]
    async fn upstream_errors_pass_through_both_ways() {
        let broken = || -> Vec<Result<Bytes, BoxedError>> { vec![Err("connection lost".into())] };
        assert_eq!(
            to_openai(broken()).await,
            [Err("connection lost".to_string())]
        );
        let out: Vec<_> = wrap_openai_to_anthropic(Box::pin(futures::stream::iter(broken())))
            .collect()
            .await;
        assert_eq!(out[0].as_ref().unwrap_err().to_string(), "connection lost");
    }
}
