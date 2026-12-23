//! Turns the bytes of a followed stream into lines. A container without a TTY sends frames, each
//! headed by the stream it came from and its length; a TTY container, the stats and the events
//! send plain bytes.

/// The longest a line is allowed to grow before it is cut.
const MAX_LINE: usize = 64 * 1024;

/// Which stream of the container a line came from.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Source {
    Out,
    Error,
}

/// Collects bytes and gives whole lines.
#[derive(Default)]
pub struct Lines {
    multiplexed: bool,
    /// Bytes of a frame whose header or content is not complete.
    frames: Vec<u8>,
    out: Vec<u8>,
    error: Vec<u8>,
}

impl Lines {
    /// Reads frames when `multiplexed`, else plain bytes.
    pub fn new(multiplexed: bool) -> Self {
        Lines { multiplexed, ..Lines::default() }
    }

    /// Takes bytes as they arrive and adds the lines they complete to `found`.
    pub fn push(&mut self, bytes: &[u8], found: &mut Vec<(Source, String)>) {
        if !self.multiplexed {
            split(&mut self.out, Source::Out, bytes, found);
            return;
        }
        self.frames.extend_from_slice(bytes);
        let mut start = 0;
        while self.frames.len() - start >= 8 {
            let header = &self.frames[start..start + 8];
            let length = u32::from_be_bytes([header[4], header[5], header[6], header[7]]) as usize;
            if self.frames.len() - start - 8 < length {
                break;
            }
            let content = &self.frames[start + 8..start + 8 + length];
            if header[0] == 2 {
                split(&mut self.error, Source::Error, content, found);
            } else {
                split(&mut self.out, Source::Out, content, found);
            }
            start += 8 + length;
        }
        self.frames.drain(..start);
    }

    /// The lines left without a newline when the stream ends.
    pub fn finish(&mut self, found: &mut Vec<(Source, String)>) {
        for (buffer, source) in [(&mut self.out, Source::Out), (&mut self.error, Source::Error)] {
            if !buffer.is_empty() {
                found.push((source, text_of(buffer)));
                buffer.clear();
            }
        }
    }
}

/// Adds bytes to a stream's buffer and moves the complete lines out of it.
fn split(buffer: &mut Vec<u8>, source: Source, bytes: &[u8], found: &mut Vec<(Source, String)>) {
    for &byte in bytes {
        if byte == b'\n' {
            found.push((source, text_of(buffer)));
            buffer.clear();
            continue;
        }
        buffer.push(byte);
        if buffer.len() >= MAX_LINE {
            found.push((source, text_of(buffer)));
            buffer.clear();
        }
    }
}

/// A line as text, without the carriage return a TTY ends it with. A line that was redrawn with
/// carriage returns, as a progress bar is, keeps what was drawn last.
fn text_of(bytes: &[u8]) -> String {
    let mut line = bytes;
    while let Some(rest) = line.strip_suffix(b"\r") {
        line = rest;
    }
    if let Some(at) = line.iter().rposition(|&byte| byte == b'\r') {
        line = &line[at + 1..];
    }
    String::from_utf8_lossy(line).into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// One multiplexed frame.
    fn frame(stream: u8, content: &str) -> Vec<u8> {
        let mut bytes = vec![stream, 0, 0, 0];
        bytes.extend_from_slice(&(content.len() as u32).to_be_bytes());
        bytes.extend_from_slice(content.as_bytes());
        bytes
    }

    #[test]
    fn frames_split_anywhere_keep_their_stream() {
        let mut bytes = frame(1, "one\ntw");
        bytes.extend(frame(2, "bad\n"));
        bytes.extend(frame(1, "o\n"));
        let mut lines = Lines::new(true);
        let mut found = Vec::new();
        for byte in bytes {
            lines.push(&[byte], &mut found);
        }
        let expected =
            vec![(Source::Out, "one".to_string()), (Source::Error, "bad".to_string()), (Source::Out, "two".to_string())];
        assert_eq!(found, expected);
    }

    #[test]
    fn tty_bytes_are_plain_and_lose_carriage_returns() {
        let mut lines = Lines::new(false);
        let mut found = Vec::new();
        lines.push("10%\r100%\r\nhalf \u{e9}".as_bytes(), &mut found);
        lines.finish(&mut found);
        assert_eq!(found, vec![(Source::Out, "100%".to_string()), (Source::Out, "half é".to_string())]);
    }
}
