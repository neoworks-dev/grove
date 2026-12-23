//! The Docker Engine API over its Unix socket, for the Docker pane. Podman's compatible socket
//! answers the same way.
//!
//! - `docker_status` answers `{ socket, cli, error }`: where the engine is, which command line
//!   tool is installed (`docker`, `podman` or null) and why the engine cannot be reached.
//! - `docker_request { method, path }` answers `{ status, body, error }`. Only the calls the pane
//!   makes are let through: reads, starting, stopping and restarting a container, and removing one
//!   named thing. There is no way to prune.
//! - `docker_watch { watch }` follows the daemon's events, or stops. Each is emitted as
//!   `docker:event` `{ type, action, id, name }`, and `docker:connection` `{ connected, error }`
//!   says when the stream opens and breaks. A broken stream is opened again.
//! - `docker_follow { stream, path, multiplexed }` reads a log or stats stream and emits
//!   `docker:lines` `{ stream, lines: [[source, text]] }`, then `docker:end` `{ stream, message }`.
//! - `docker_unfollow { stream }` stops one.
//! - `docker_compose_files { root }` lists the Compose projects of a folder.

mod compose;
mod endpoint;
mod error;
mod http;
mod lines;

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read};
use std::net::Shutdown;
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{Receiver, RecvTimeoutError, channel};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use serde_json::{Value, json};
use svelte_gpui::{CommandError, Commands, Emitter};

use endpoint::{Surroundings, default_candidates, program_on_path};
use error::DockerError;
use lines::{Lines, Source};

/// How long an answer may take; stopping a container waits for it to end.
const REQUEST_TIMEOUT: Duration = Duration::from_secs(90);
/// How long to wait before opening a broken event stream again.
const RECONNECT_DELAY: Duration = Duration::from_secs(2);
/// How long lines are gathered, so a chatty container does not send one event per line.
const GATHER: Duration = Duration::from_millis(60);
/// The most lines one event carries.
const MAX_BATCH: usize = 2000;

/// A stream being read on a thread, which can be told to stop.
#[derive(Clone, Default)]
struct Handle {
    stopped: Arc<AtomicBool>,
    socket: Arc<Mutex<Option<UnixStream>>>,
}

impl Handle {
    /// Stops the stream: the thread's blocking read ends.
    fn stop(&self) {
        self.stopped.store(true, Ordering::SeqCst);
        if let Some(socket) = lock(&self.socket).take() {
            let _ = socket.shutdown(Shutdown::Both);
        }
    }

    /// Whether `stop` was called.
    fn is_stopped(&self) -> bool {
        self.stopped.load(Ordering::SeqCst)
    }

    /// Connects, keeping a way to cut the connection from another thread.
    fn connect(&self, socket: &Path) -> Result<UnixStream, DockerError> {
        let stream = http::connect(socket)?;
        *lock(&self.socket) = Some(stream.try_clone()?);
        // A stop that came while connecting would have found nothing to cut.
        if self.is_stopped() {
            self.stop();
        }
        Ok(stream)
    }
}

/// The mutex's content, whether or not a thread panicked while holding it.
fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Registers the Docker commands.
pub fn register(commands: Commands) -> Commands {
    let watching: Mutex<Option<Handle>> = Mutex::new(None);
    let streams: Arc<Mutex<HashMap<String, Handle>>> = Arc::default();
    let for_unfollow = streams.clone();
    let for_events = commands.emitter();
    let for_lines = commands.emitter();
    commands
        .command("docker_status", |_| Ok::<_, CommandError>(status()))
        .command("docker_request", |args| {
            let method = text(&args, "method")?;
            let path = text(&args, "path")?;
            if !allowed(&method, &path) {
                return Err(CommandError::with_code("NotAllowed", format!("{method} {path} is not a call Grove makes")));
            }
            Ok(request(&method, &path))
        })
        .command("docker_watch", move |args| {
            let mut watching = lock(&watching);
            if let Some(previous) = watching.take() {
                previous.stop();
            }
            if args["watch"].as_bool() == Some(true) {
                let handle = Handle::default();
                *watching = Some(handle.clone());
                let emitter = for_events.clone();
                std::thread::spawn(move || watch_events(&handle, &emitter));
            }
            Ok::<_, CommandError>(Value::Null)
        })
        .command("docker_follow", move |args| {
            let id = text(&args, "stream")?;
            let path = text(&args, "path")?;
            if !allowed("GET", &path) {
                return Err(CommandError::with_code("NotAllowed", format!("GET {path} is not a call Grove makes")));
            }
            let multiplexed = args["multiplexed"].as_bool() == Some(true);
            let handle = Handle::default();
            if let Some(previous) = lock(&streams).insert(id.clone(), handle.clone()) {
                previous.stop();
            }
            let emitter = for_lines.clone();
            let streams = streams.clone();
            std::thread::spawn(move || {
                follow(&handle, &path, multiplexed, &id, &emitter);
                if !handle.is_stopped() {
                    lock(&streams).remove(&id);
                }
            });
            Ok::<_, CommandError>(Value::Null)
        })
        .command("docker_unfollow", move |args| {
            let id = text(&args, "stream")?;
            if let Some(handle) = lock(&for_unfollow).remove(&id) {
                handle.stop();
            }
            Ok::<_, CommandError>(Value::Null)
        })
        .command("docker_compose_files", |args| {
            let root = text(&args, "root")?;
            Ok::<_, CommandError>(Value::Array(compose::find(Path::new(&root))))
        })
}

/// A string argument a command cannot do without.
fn text(args: &Value, name: &str) -> Result<String, CommandError> {
    match args[name].as_str() {
        Some(value) => Ok(value.to_string()),
        None => Err(CommandError::with_code("InvalidArguments", format!("the command needs {name}"))),
    }
}

/// Whether a call is one the pane makes. Everything that changes something names one thing, so a
/// prune, a kill or an exec cannot be sent.
fn allowed(method: &str, path: &str) -> bool {
    if !path.starts_with('/') || path.contains(['\r', '\n', ' ']) || path.contains("..") {
        return false;
    }
    let (route, query) = path.split_once('?').unwrap_or((path, ""));
    let parts: Vec<&str> = route[1..].split('/').collect();
    match (method, parts.as_slice()) {
        ("GET", [first, ..]) => ["containers", "images", "volumes", "networks", "system", "events"].contains(first),
        ("POST", ["containers", id, action]) => {
            !id.is_empty() && ["start", "stop", "restart"].contains(action) && query.is_empty()
        }
        ("DELETE", [kind, id]) => {
            ["containers", "images", "volumes", "networks"].contains(kind)
                && !id.is_empty()
                && (query.is_empty() || (*kind == "containers" && query == "force=true"))
        }
        _ => false,
    }
}

/// The engine's socket, or why there is none to try.
fn socket() -> Result<PathBuf, DockerError> {
    let variable = |name: &str| std::env::var(name).ok();
    let surroundings = Surroundings { variable: &variable, candidates: default_candidates(&variable) };
    endpoint::resolve(&surroundings)
}

/// The command line tool that is installed.
fn installed_cli() -> Option<String> {
    program_on_path(std::env::var_os("PATH").as_deref(), &["docker", "podman"])
}

/// A connection that failed because nothing is installed says so instead of "not running".
fn explain(error: DockerError) -> DockerError {
    if error.kind == "stopped" && installed_cli().is_none() {
        return DockerError::new("missing", "Docker is not installed");
    }
    error
}

/// What `docker_status` answers.
fn status() -> Value {
    let cli = installed_cli();
    match socket() {
        Ok(path) => {
            let error = match exchange(&path, "GET", "/version") {
                Ok(_) => Value::Null,
                Err(error) => explain(error).to_json(),
            };
            json!({ "socket": path.display().to_string(), "cli": cli, "error": error })
        }
        Err(error) => json!({ "socket": Value::Null, "cli": cli, "error": explain(error).to_json() }),
    }
}

/// What `docker_request` answers.
fn request(method: &str, path: &str) -> Value {
    let answer = socket().and_then(|socket| exchange(&socket, method, path));
    match answer {
        Ok((status, body)) => json!({ "status": status, "body": body, "error": Value::Null }),
        Err(error) => json!({ "status": 0, "body": "", "error": explain(error).to_json() }),
    }
}

/// Sends one request and reads the whole answer.
fn exchange(socket: &Path, method: &str, path: &str) -> Result<(u16, String), DockerError> {
    let stream = http::connect(socket)?;
    let mut response = http::send(stream, method, path, Some(REQUEST_TIMEOUT))?;
    let mut body = Vec::new();
    response.body.read_to_end(&mut body)?;
    Ok((response.status, String::from_utf8_lossy(&body).into_owned()))
}

/// Follows the daemon's events until stopped, opening the stream again whenever it breaks.
fn watch_events(handle: &Handle, emitter: &Emitter) {
    // What was last reported, so a daemon that stays away is not reported every retry.
    let mut reported: Option<String> = None;
    while !handle.is_stopped() {
        let problem = match read_events(handle, emitter, &mut reported) {
            Ok(()) => DockerError::stopped("The daemon closed the event stream"),
            Err(error) => explain(error),
        };
        if handle.is_stopped() {
            return;
        }
        if reported.as_deref() != Some(problem.kind) {
            reported = Some(problem.kind.to_string());
            emitter.emit("docker:connection", json!({ "connected": false, "error": problem.to_json() }));
        }
        std::thread::sleep(RECONNECT_DELAY);
    }
}

/// Reads one event stream to its end.
fn read_events(handle: &Handle, emitter: &Emitter, reported: &mut Option<String>) -> Result<(), DockerError> {
    let stream = handle.connect(&socket()?)?;
    let response = http::send(stream, "GET", "/events", None)?;
    if response.status != 200 {
        return Err(DockerError::new("failed", format!("The daemon refused the event stream: {}", response.status)));
    }
    *reported = None;
    emitter.emit("docker:connection", json!({ "connected": true, "error": Value::Null }));
    for line in BufReader::new(response.body).lines() {
        if let Some(event) = event_of(&line?) {
            emitter.emit("docker:event", event);
        }
    }
    Ok(())
}

/// What the pane is told of an event, or none for one that changes nothing it shows. A health
/// check runs an exec every few seconds, which is left out.
fn event_of(line: &str) -> Option<Value> {
    let event: Value = serde_json::from_str(line).ok()?;
    let action = event["Action"].as_str()?;
    if action.starts_with("exec_") || action == "top" {
        return None;
    }
    let id = event["Actor"]["ID"].as_str().unwrap_or("");
    let name = event["Actor"]["Attributes"]["name"].as_str().unwrap_or("");
    Some(json!({ "type": event["Type"], "action": action, "id": id, "name": name }))
}

/// Reads a log or stats stream and passes its lines on in batches.
fn follow(handle: &Handle, path: &str, multiplexed: bool, id: &str, emitter: &Emitter) {
    let (sender, receiver) = channel();
    let batches = {
        let handle = handle.clone();
        let id = id.to_string();
        let emitter = emitter.clone();
        std::thread::spawn(move || emit_batches(&handle, &receiver, &id, &emitter))
    };
    let mut lines = Lines::new(multiplexed);
    let outcome = read_stream(handle, path, &mut lines, &mut |found| {
        for line in found {
            let _ = sender.send(line);
        }
    });
    drop(sender);
    let _ = batches.join();
    if handle.is_stopped() {
        return;
    }
    let message = match outcome {
        Ok(()) => Value::Null,
        Err(error) => Value::String(error.message),
    };
    emitter.emit("docker:end", json!({ "stream": id, "message": message }));
}

/// Reads a stream to its end, handing over the lines of each read.
fn read_stream(
    handle: &Handle,
    path: &str,
    lines: &mut Lines,
    deliver: &mut dyn FnMut(Vec<(Source, String)>),
) -> Result<(), DockerError> {
    let stream = handle.connect(&socket()?)?;
    let mut response = http::send(stream, "GET", path, None)?;
    if response.status != 200 {
        let mut body = String::new();
        response.body.read_to_string(&mut body)?;
        return Err(DockerError::new("failed", message_of(&body, response.status)));
    }
    let mut buffer = vec![0; 32 * 1024];
    loop {
        let count = response.body.read(&mut buffer)?;
        let mut found = Vec::new();
        if count == 0 {
            lines.finish(&mut found);
            deliver(found);
            return Ok(());
        }
        lines.push(&buffer[..count], &mut found);
        deliver(found);
    }
}

/// The sentence of an error answer.
fn message_of(body: &str, status: u16) -> String {
    let message = serde_json::from_str::<Value>(body).ok().and_then(|value| value["message"].as_str().map(str::to_string));
    message.unwrap_or_else(|| format!("The daemon answered {status}"))
}

/// Emits the lines that arrive, a short while's worth at a time.
fn emit_batches(handle: &Handle, receiver: &Receiver<(Source, String)>, id: &str, emitter: &Emitter) {
    while let Ok(first) = receiver.recv() {
        let mut batch = vec![line_value(first)];
        let deadline = Instant::now() + GATHER;
        while batch.len() < MAX_BATCH {
            match receiver.recv_timeout(deadline.saturating_duration_since(Instant::now())) {
                Ok(line) => batch.push(line_value(line)),
                Err(RecvTimeoutError::Timeout | RecvTimeoutError::Disconnected) => break,
            }
        }
        if handle.is_stopped() {
            return;
        }
        emitter.emit("docker:lines", json!({ "stream": id, "lines": batch }));
    }
}

/// A line as `[source, text]`.
fn line_value((source, text): (Source, String)) -> Value {
    let name = match source {
        Source::Out => "out",
        Source::Error => "error",
    };
    json!([name, text])
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use std::os::unix::net::UnixListener;

    /// A socket that answers one request with `answer`.
    fn serve_once(name: &str, answer: &'static str) -> PathBuf {
        let path = std::env::temp_dir().join(format!("grove-docker-{name}-{}.sock", std::process::id()));
        let _ = std::fs::remove_file(&path);
        let listener = UnixListener::bind(&path).unwrap();
        std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut request = [0; 1024];
            let _ = stream.read(&mut request).unwrap();
            stream.write_all(answer.as_bytes()).unwrap();
        });
        path
    }

    #[test]
    fn a_chunked_answer_is_joined() {
        let path = serve_once(
            "chunked",
            "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n3\r\n[1,\r\n2\r\n2]\r\n0\r\n\r\n",
        );
        assert_eq!(exchange(&path, "GET", "/containers/json").unwrap(), (200, "[1,2]".to_string()));
    }

    #[test]
    fn an_answer_with_a_length_stops_there() {
        let path = serve_once("length", "HTTP/1.1 404 Not Found\r\nContent-Length: 2\r\n\r\n{}extra");
        assert_eq!(exchange(&path, "GET", "/containers/x/json").unwrap(), (404, "{}".to_string()));
    }

    #[test]
    fn a_socket_nobody_listens_on_reads_as_stopped() {
        let error = exchange(Path::new("/no/such/docker.sock"), "GET", "/version").unwrap_err();
        assert_eq!(error.kind, "stopped");
    }

    #[test]
    fn a_socket_without_permission_says_so() {
        use std::os::unix::fs::PermissionsExt;
        let path = serve_once("forbidden", "");
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o000)).unwrap();
        let error = exchange(&path, "GET", "/version").unwrap_err();
        assert_eq!(error.kind, "permission");
    }

    #[test]
    fn only_the_calls_the_pane_makes_are_let_through() {
        assert!(allowed("GET", "/containers/json?all=1"));
        assert!(allowed("POST", "/containers/abc/stop"));
        assert!(allowed("DELETE", "/containers/abc?force=true"));
        assert!(allowed("DELETE", "/images/ghcr.io%2Fa%2Fb%3A1"));
        assert!(!allowed("POST", "/containers/prune"));
        assert!(!allowed("POST", "/volumes/prune"));
        assert!(!allowed("POST", "/system/prune"));
        assert!(!allowed("POST", "/containers/abc/kill"));
        assert!(!allowed("POST", "/containers/abc/exec"));
        assert!(!allowed("DELETE", "/containers/abc?v=true"));
        assert!(!allowed("DELETE", "/volumes/abc?force=true"));
        assert!(!allowed("GET", "/containers/json HTTP/1.1\r\n"));
    }

    #[test]
    fn health_check_events_are_left_out() {
        let exec = r#"{"Type":"container","Action":"exec_start: redis-cli ping","Actor":{"ID":"a"}}"#;
        assert!(event_of(exec).is_none());
        let start = r#"{"Type":"container","Action":"start","Actor":{"ID":"a","Attributes":{"name":"web"}}}"#;
        assert_eq!(event_of(start).unwrap()["name"], "web");
    }
}
