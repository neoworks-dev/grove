//! Just enough HTTP/1.1 over a Unix socket for the Engine API: one request per connection, with
//! a body that ends by length, by chunks or when the daemon closes.

use std::io::{self, BufRead, BufReader, Read, Write};
use std::os::unix::net::UnixStream;
use std::path::Path;
use std::time::Duration;

use super::error::DockerError;

/// An answer whose body has not been read yet.
pub struct Response {
    pub status: u16,
    pub body: Body,
}

/// How the end of a body is marked.
enum Framing {
    Length(u64),
    Chunked { left: u64, done: bool },
    UntilClose,
}

/// The body of an answer, read through its framing.
pub struct Body {
    reader: BufReader<UnixStream>,
    framing: Framing,
}

/// Connects to the socket.
pub fn connect(socket: &Path) -> Result<UnixStream, DockerError> {
    UnixStream::connect(socket).map_err(|error| DockerError::connecting(socket, &error))
}

/// Sends a request over `stream` and reads the head of the answer. Without a `timeout` the body
/// may stay quiet for as long as it likes, as a followed log does.
pub fn send(
    mut stream: UnixStream,
    method: &str,
    path: &str,
    timeout: Option<Duration>,
) -> Result<Response, DockerError> {
    stream.set_read_timeout(timeout)?;
    let request =
        format!("{method} {path} HTTP/1.1\r\nHost: docker\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
    stream.write_all(request.as_bytes())?;
    let mut reader = BufReader::with_capacity(64 * 1024, stream);
    let status = read_status(&mut reader)?;
    let framing = read_headers(&mut reader, status)?;
    Ok(Response { status, body: Body { reader, framing } })
}

/// The status code of the answer's first line.
fn read_status(reader: &mut impl BufRead) -> Result<u16, DockerError> {
    let mut line = String::new();
    reader.read_line(&mut line)?;
    let code = line.split_whitespace().nth(1).and_then(|code| code.parse().ok());
    code.ok_or_else(|| DockerError::new("failed", "The socket did not answer like a Docker daemon"))
}

/// Reads the headers and gives how the body ends.
fn read_headers(reader: &mut impl BufRead, status: u16) -> Result<Framing, DockerError> {
    let mut framing = Framing::UntilClose;
    loop {
        let mut line = String::new();
        if reader.read_line(&mut line)? == 0 || line.trim().is_empty() {
            break;
        }
        let Some((name, value)) = line.split_once(':') else {
            continue;
        };
        let value = value.trim();
        if name.eq_ignore_ascii_case("transfer-encoding") && value.eq_ignore_ascii_case("chunked") {
            framing = Framing::Chunked { left: 0, done: false };
        } else if name.eq_ignore_ascii_case("content-length") {
            if let (Framing::UntilClose, Ok(length)) = (&framing, value.parse()) {
                framing = Framing::Length(length);
            }
        }
    }
    if status == 204 || status == 304 {
        framing = Framing::Length(0);
    }
    Ok(framing)
}

impl Read for Body {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        match &mut self.framing {
            Framing::UntilClose => self.reader.read(buffer),
            Framing::Length(left) => {
                let wanted = buffer.len().min(*left as usize);
                let count = self.reader.read(&mut buffer[..wanted])?;
                *left -= count as u64;
                Ok(count)
            }
            Framing::Chunked { left, done } => read_chunked(&mut self.reader, buffer, left, done),
        }
    }
}

/// Reads from a chunked body, going on to the next chunk when this one is used up.
fn read_chunked(
    reader: &mut impl BufRead,
    buffer: &mut [u8],
    left: &mut u64,
    done: &mut bool,
) -> io::Result<usize> {
    if *done {
        return Ok(0);
    }
    if *left == 0 {
        let mut line = String::new();
        // The line that ends the chunk before is empty.
        while line.trim().is_empty() {
            line.clear();
            if reader.read_line(&mut line)? == 0 {
                *done = true;
                return Ok(0);
            }
        }
        let size = line.trim().split(';').next().unwrap_or("");
        *left = u64::from_str_radix(size, 16)
            .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "a chunk without a size"))?;
        if *left == 0 {
            *done = true;
            return Ok(0);
        }
    }
    let wanted = buffer.len().min(*left as usize);
    let count = reader.read(&mut buffer[..wanted])?;
    if count == 0 {
        *done = true;
    }
    *left -= count as u64;
    Ok(count)
}
