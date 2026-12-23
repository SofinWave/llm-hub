//! Server-sent event framing shared by every stream reader.

use crate::application::ports::{BoxedByteStream, BoxedError};
use bytes::Bytes;
use futures::StreamExt;

/// Collects bytes and hands back whole frames. Bytes, not text: a chunk
/// boundary may split a UTF-8 character.
#[derive(Default)]
pub struct FrameBuffer {
    buf: Vec<u8>,
}

impl FrameBuffer {
    pub fn push(&mut self, chunk: &[u8]) {
        self.buf.extend_from_slice(chunk);
    }

    /// The next frame ended by a blank line (LF or CRLF), without it.
    pub fn next_frame(&mut self) -> Option<String> {
        loop {
            let (end, next) = self.buf.iter().enumerate().find_map(|(i, b)| {
                let rest = &self.buf[i + 1..];
                match b {
                    b'\n' if rest.starts_with(b"\n") => Some((i, i + 2)),
                    b'\n' if rest.starts_with(b"\r\n") => Some((i, i + 3)),
                    _ => None,
                }
            })?;
            let frame = String::from_utf8_lossy(&self.buf[..end]).trim().to_string();
            self.buf.drain(..next);
            if !frame.is_empty() {
                return Some(frame);
            }
        }
    }

    /// What is left once the stream has ended: a last frame the upstream did
    /// not close with a blank line.
    pub fn take_rest(&mut self) -> Option<String> {
        let rest = std::mem::take(&mut self.buf);
        let frame = String::from_utf8_lossy(&rest).trim().to_string();
        (!frame.is_empty()).then_some(frame)
    }
}

/// A frame's event name (empty when unnamed) and its data lines joined.
pub fn parse_frame(frame: &str) -> (&str, String) {
    let mut event = "";
    let mut data = Vec::new();
    for line in frame.lines() {
        if let Some(name) = line.strip_prefix("event:") {
            event = name.trim();
        } else if let Some(d) = line.strip_prefix("data:") {
            data.push(d.trim());
        }
    }
    (event, data.join("\n"))
}

/// Rewrite a stream frame by frame. `step` gets each frame, then `None` once
/// the upstream has ended, and returns the text to send on. A transport error
/// is passed through and ends the stream: nothing after it can be trusted.
pub fn map_frames<F>(upstream: BoxedByteStream, mut step: F) -> BoxedByteStream
where
    F: FnMut(Option<&str>) -> Vec<String> + Send + 'static,
{
    let mut buf = FrameBuffer::default();
    let mut failed = false;
    let ended = futures::stream::once(async { None });
    Box::pin(upstream.map(Some).chain(ended).flat_map(
        move |chunk: Option<Result<Bytes, BoxedError>>| {
            let mut out: Vec<Result<Bytes, BoxedError>> = Vec::new();
            let mut emit = |texts: Vec<String>| {
                out.extend(texts.into_iter().map(|t| Ok(Bytes::from(t))));
            };
            match chunk {
                _ if failed => {}
                Some(Ok(bytes)) => {
                    buf.push(&bytes);
                    while let Some(frame) = buf.next_frame() {
                        emit(step(Some(&frame)));
                    }
                }
                Some(Err(e)) => {
                    failed = true;
                    out.push(Err(e));
                }
                None => {
                    if let Some(frame) = buf.take_rest() {
                        emit(step(Some(&frame)));
                    }
                    emit(step(None));
                }
            }
            futures::stream::iter(out)
        },
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frames_end_at_any_blank_line_and_the_tail_waits() {
        let mut buf = FrameBuffer::default();
        buf.push(b"data: 1\n\ndata: 2\r\n\r\n\n\ndata: 3\r\n\r");
        assert_eq!(buf.next_frame().as_deref(), Some("data: 1"));
        assert_eq!(buf.next_frame().as_deref(), Some("data: 2"));
        assert_eq!(buf.next_frame(), None);
        buf.push(b"\ndata: 4");
        assert_eq!(buf.next_frame().as_deref(), Some("data: 3"));
        assert_eq!(buf.next_frame(), None);
        assert_eq!(buf.take_rest().as_deref(), Some("data: 4"));
        assert_eq!(buf.take_rest(), None);
    }

    #[test]
    fn a_frame_splits_into_event_and_joined_data() {
        assert_eq!(
            parse_frame("id: 7\nevent:ping\ndata: {\"a\":\ndata:1}\r"),
            ("ping", "{\"a\":\n1}".to_string())
        );
        assert_eq!(parse_frame(": comment"), ("", String::new()));
    }
}
