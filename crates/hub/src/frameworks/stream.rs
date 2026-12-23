//! Tees an upstream byte stream to a UsageParser while forwarding bytes downstream.
//!
//! The teed stream finalises usage once, telling `on_finish` why it ended:
//!   * stream EOF — `StreamEnd::Complete`
//!   * the consumer drops the stream before EOF — `StreamEnd::ClientDisconnected`
//!   * no chunk received within `idle_timeout` — `StreamEnd::Stalled`
//!   * the upstream connection broke, or an error event was sent inside the
//!     stream — `StreamEnd::UpstreamFailed`
//!
//! The Drop guard is what lets the proxy mark a row `errored` with
//! `'client disconnected'` when axum drops the response body mid-flight.

use crate::adapters::sse::{FrameBuffer, parse_frame};
use crate::adapters::translation::error::error_object;
use crate::application::ports::{BoxedError, StreamEnd, UsageParser};
use crate::domain::UsageRecord;
use bytes::Bytes;
use futures::stream::Stream;
use std::pin::Pin;
use std::task::{Context, Poll};
use std::time::Duration;
use tokio::time::Instant;

/// Default idle timeout for the upstream stream — if no chunk is received
/// within this window the stream is terminated and the request is marked
/// as errored.  180 s is generous enough for reasoning models (GPT-5.5
/// etc.) that may think silently before emitting tokens.
const DEFAULT_IDLE_TIMEOUT: Duration = Duration::from_secs(180);

type FinishCb = Box<dyn FnOnce(UsageRecord, StreamEnd) + Send>;

/// Watches SSE bytes for an error event, which ends a stream that had already
/// answered 200. Both the Anthropic and the OpenAI format put it in `error`.
#[derive(Default)]
struct ErrorWatch {
    frames: FrameBuffer,
    message: Option<String>,
}

impl ErrorWatch {
    fn feed(&mut self, chunk: &[u8]) {
        self.frames.push(chunk);
        while let Some(frame) = self.frames.next_frame() {
            self.check(&frame);
        }
    }

    fn check(&mut self, frame: &str) {
        // Cheap test first: nearly every frame is a delta without the key.
        if self.message.is_some() || !frame.contains("\"error\"") {
            return;
        }
        let data = serde_json::from_str::<serde_json::Value>(&parse_frame(frame).1);
        if let Ok(data) = data
            && let Some(error) = data.get("error").filter(|e| !e.is_null())
        {
            self.message = error_object(error)["message"].as_str().map(str::to_string);
        }
    }

    fn finish(mut self) -> Option<String> {
        if let Some(rest) = self.frames.take_rest() {
            self.check(&rest);
        }
        self.message
    }
}

/// Wraps an upstream stream so each chunk is fed to a `UsageParser`. The
/// finalising callback fires exactly once, with the [`StreamEnd`] that came first.
pub struct TeedStream<S> {
    upstream: Pin<Box<S>>,
    parser: Option<Box<dyn UsageParser>>,
    errors: ErrorWatch,
    on_finish: Option<FinishCb>,
    idle_timeout: Duration,
    deadline: Instant,
}

impl<S> TeedStream<S>
where
    S: Stream<Item = Result<Bytes, BoxedError>> + Send,
{
    /// Build a `TeedStream` that feeds each upstream chunk to `parser` and forwards
    /// it downstream unchanged. `on_finish` runs once when the stream terminates,
    /// receiving the parser-finalised `UsageRecord` and why the stream ended.
    pub fn new<F>(upstream: S, parser: Box<dyn UsageParser>, on_finish: F) -> Self
    where
        F: FnOnce(UsageRecord, StreamEnd) + Send + 'static,
    {
        Self::with_idle_timeout(upstream, parser, on_finish, DEFAULT_IDLE_TIMEOUT)
    }

    /// Same as [`new`] but with a custom idle timeout.
    pub fn with_idle_timeout<F>(
        upstream: S,
        parser: Box<dyn UsageParser>,
        on_finish: F,
        idle_timeout: Duration,
    ) -> Self
    where
        F: FnOnce(UsageRecord, StreamEnd) + Send + 'static,
    {
        Self {
            upstream: Box::pin(upstream),
            parser: Some(parser),
            errors: ErrorWatch::default(),
            on_finish: Some(Box::new(on_finish)),
            idle_timeout,
            deadline: Instant::now() + idle_timeout,
        }
    }
}

impl<S> TeedStream<S> {
    fn fire_finish(&mut self, end: StreamEnd) {
        if let (Some(parser), Some(cb)) = (self.parser.take(), self.on_finish.take()) {
            // A sent error explains whatever came after it, such as the client
            // hanging up.
            let end = match std::mem::take(&mut self.errors).finish() {
                Some(message) => StreamEnd::UpstreamFailed(message),
                None => end,
            };
            cb(parser.finish(), end);
        }
    }

    fn reset_deadline(&mut self) {
        self.deadline = Instant::now() + self.idle_timeout;
    }
}

impl<S> Stream for TeedStream<S>
where
    S: Stream<Item = Result<Bytes, BoxedError>> + Send,
{
    type Item = Result<Bytes, BoxedError>;

    fn poll_next(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Self::Item>> {
        // Check idle deadline before polling upstream.
        if Instant::now() >= self.deadline {
            tracing::warn!(
                idle_timeout_secs = self.idle_timeout.as_secs(),
                "stream idle timeout exceeded — terminating upstream connection"
            );
            self.fire_finish(StreamEnd::Stalled);
            return Poll::Ready(None);
        }

        // Register a one-shot timer so the runtime wakes us when the
        // deadline passes even if upstream never produces data.
        let mut timer = std::pin::pin!(tokio::time::sleep_until(self.deadline));
        let _ = timer.as_mut().poll(cx);

        match self.upstream.as_mut().poll_next(cx) {
            Poll::Ready(Some(Ok(chunk))) => {
                self.reset_deadline();
                if let Some(p) = self.parser.as_mut() {
                    p.feed(&chunk);
                }
                self.errors.feed(&chunk);
                Poll::Ready(Some(Ok(chunk)))
            }
            Poll::Ready(Some(Err(e))) => {
                self.fire_finish(StreamEnd::UpstreamFailed(e.to_string()));
                Poll::Ready(Some(Err(e)))
            }
            Poll::Ready(None) => {
                self.fire_finish(StreamEnd::Complete);
                Poll::Ready(None)
            }
            Poll::Pending => Poll::Pending,
        }
    }
}

impl<S> Drop for TeedStream<S> {
    fn drop(&mut self) {
        self.fire_finish(StreamEnd::ClientDisconnected);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::adapters::usage::anthropic_sse::AnthropicSseParser;
    use futures::stream::StreamExt;
    use std::sync::{Arc, Mutex};

    struct TestParser(AnthropicSseParser);
    impl UsageParser for TestParser {
        fn feed(&mut self, chunk: &[u8]) {
            self.0.feed(chunk);
        }
        fn finish(self: Box<Self>) -> UsageRecord {
            UsageRecord::from(self.0.state)
        }
    }

    #[tokio::test]
    async fn forwards_chunks_and_finalises_usage() {
        let chunks: Vec<Result<Bytes, BoxedError>> = vec![
            Ok(Bytes::from_static(b"event: message_start\ndata: {\"message\":{\"usage\":{\"input_tokens\":11,\"output_tokens\":1}}}\n\n")),
            Ok(Bytes::from_static(b"event: message_delta\ndata: {\"usage\":{\"output_tokens\":22}}\n\n")),
        ];
        let upstream = futures::stream::iter(chunks);

        let captured: Arc<Mutex<Option<(UsageRecord, StreamEnd)>>> = Arc::new(Mutex::new(None));
        let captured_clone = captured.clone();

        let parser: Box<dyn UsageParser> = Box::new(TestParser(AnthropicSseParser::new()));
        let mut s = TeedStream::new(upstream, parser, move |rec, end| {
            *captured_clone.lock().unwrap() = Some((rec, end));
        });

        let mut forwarded = Vec::new();
        while let Some(item) = s.next().await {
            forwarded.extend_from_slice(&item.unwrap());
        }
        assert!(forwarded.starts_with(b"event: message_start"));
        let (rec, end) = captured.lock().unwrap().clone().unwrap();
        assert_eq!(rec.input_tokens, Some(11));
        assert_eq!(rec.output_tokens, Some(22));
        assert_eq!(end, StreamEnd::Complete);
    }

    #[tokio::test]
    async fn finalises_usage_when_dropped_before_eof() {
        // A stream that yields one chunk then hangs forever (never EOFs).
        let first: Vec<Result<Bytes, BoxedError>> = vec![Ok(Bytes::from_static(
            b"event: message_start\ndata: {\"message\":{\"usage\":{\"input_tokens\":11}}}\n\n",
        ))];
        // Use a very long idle timeout so the test relies on Drop, not idle expiry.
        let upstream = futures::stream::iter(first).chain(futures::stream::pending());

        let captured: Arc<Mutex<Option<(UsageRecord, StreamEnd)>>> = Arc::new(Mutex::new(None));
        let captured_clone = captured.clone();

        let parser: Box<dyn UsageParser> = Box::new(TestParser(AnthropicSseParser::new()));
        let mut s = TeedStream::with_idle_timeout(
            upstream,
            parser,
            move |rec, end| {
                *captured_clone.lock().unwrap() = Some((rec, end));
            },
            Duration::from_secs(3600),
        );

        // Read the first chunk, then drop the stream simulating a client disconnect.
        let _ = s.next().await.unwrap().unwrap();
        drop(s);

        let (rec, end) = captured
            .lock()
            .unwrap()
            .clone()
            .expect("on_finish should have fired on Drop");
        assert_eq!(rec.input_tokens, Some(11));
        assert_eq!(end, StreamEnd::ClientDisconnected);
    }

    #[tokio::test]
    async fn idle_timeout_fires_when_no_chunks_arrive() {
        // A stream that immediately emits one chunk, then blocks forever.
        let first: Vec<Result<Bytes, BoxedError>> = vec![Ok(Bytes::from_static(
            b"event: message_start\ndata: {\"message\":{\"usage\":{\"input_tokens\":5}}}\n\n",
        ))];
        let upstream = futures::stream::iter(first).chain(futures::stream::pending());

        let captured: Arc<Mutex<Option<(UsageRecord, StreamEnd)>>> = Arc::new(Mutex::new(None));
        let captured_clone = captured.clone();

        let parser: Box<dyn UsageParser> = Box::new(TestParser(AnthropicSseParser::new()));
        let mut s = TeedStream::with_idle_timeout(
            upstream,
            parser,
            move |rec, end| {
                *captured_clone.lock().unwrap() = Some((rec, end));
            },
            Duration::from_millis(50),
        );

        // Read the first chunk (resets deadline).
        let _ = s.next().await.unwrap().unwrap();

        // Advance tokio time past the idle timeout.
        tokio::time::pause();
        tokio::time::advance(Duration::from_millis(100)).await;
        tokio::time::resume();

        // The next poll should detect the idle timeout and return None.
        use futures::stream::StreamExt;
        let next = s.next().await;
        assert!(next.is_none(), "stream should terminate on idle timeout");

        let (rec, end) = captured
            .lock()
            .unwrap()
            .clone()
            .expect("on_finish should have fired on idle timeout");
        assert_eq!(rec.input_tokens, Some(5));
        assert_eq!(end, StreamEnd::Stalled);
    }
}
