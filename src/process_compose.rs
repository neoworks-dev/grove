//! Runs the real `process-compose` program for the process pane and talks to its API. Grove does
//! not schedule processes itself.
//!
//! A project Grove starts is `process-compose up --detached`, with its API on a Unix socket named
//! after the worktree, so each worktree has its own and Grove finds it again after a restart. The
//! server is in a session of its own and keeps running when Grove quits.
//!
//! An address is `{ "socket": path }` or `{ "port": number }` (on localhost). Commands:
//!
//! - `pc_find { directory }` answers `{ "installed": bool, "server": null | { "address", "owned" } }`.
//!   The server is the one on the worktree's own socket, or else one somebody else started in the
//!   directory, found in `/proc` with the address it was given. `owned` says which.
//! - `pc_validate { directory, files }` answers `{ "error": null | string }` from a dry run.
//! - `pc_start { directory, files }` starts the project and answers the server as `pc_find` does.
//!   It rejects with `Missing`, `InvalidProject` or `StartFailed`.
//! - `pc_request { address, method, path }` answers `{ "status": number, "body": string }`. It
//!   rejects with `Unreachable` when no server answers.
//! - `pc_subscribe { stream, address, path }` opens a websocket. What it sends arrives as
//!   `pc:stream` events, `{ "stream", "messages": [string], "closed": bool }`, gathered for a
//!   moment so a chatty process does not flood the window.
//! - `pc_unsubscribe { stream }` closes it.

use std::collections::HashMap;
use std::ffi::{OsStr, OsString};
use std::io::{ErrorKind, Read, Write};
use std::net::TcpStream;
use std::os::unix::fs::DirBuilderExt as _;
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use serde_json::{Value, json};
use sha2::{Digest as _, Sha256};
use svelte_gpui::{CommandError, Commands, Emitter};
use tungstenite::client::IntoClientRequest as _;

/// The event a subscription's messages arrive under.
const STREAM_EVENT: &str = "pc:stream";

/// How long a subscription waits for more before it sends what it gathered.
const GATHER: Duration = Duration::from_millis(50);

/// The most messages one event carries.
const BATCH: usize = 500;

/// How long an API call may take; stopping a process waits for it to end.
const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);

/// How much of what `process-compose` prints is kept to explain a failure.
const MAX_ERROR_CHARS: usize = 2000;

/// The environment variable that names another program than the `process-compose` on the path.
const PROGRAM_VARIABLE: &str = "GROVE_PROCESS_COMPOSE";

/// The subcommands of `process-compose` that only talk to a server, so their processes are none.
const CLIENT_SUBCOMMANDS: [&str; 10] =
    ["attach", "down", "process", "project", "list", "namespace", "version", "info", "graph", "analyze"];

/// Where a server's API listens.
#[derive(Clone, Debug, PartialEq, Eq)]
enum Address {
    Socket(PathBuf),
    Port(u16),
}

impl Address {
    /// The address a command was called with.
    fn from_args(args: &Value) -> Result<Address, CommandError> {
        let address = &args["address"];
        if let Some(socket) = address["socket"].as_str() {
            return Ok(Address::Socket(PathBuf::from(socket)));
        }
        let port = address["port"].as_u64().and_then(|port| u16::try_from(port).ok());
        match port {
            Some(port) => Ok(Address::Port(port)),
            None => Err(CommandError::with_code("InvalidArguments", "the command takes an address")),
        }
    }

    /// The address as the UI holds it.
    fn to_json(&self) -> Value {
        match self {
            Address::Socket(path) => json!({ "socket": path.display().to_string() }),
            Address::Port(port) => json!({ "port": port }),
        }
    }

    /// A connection to the server.
    fn connect(&self) -> std::io::Result<Connection> {
        match self {
            Address::Socket(path) => Ok(Connection::Unix(UnixStream::connect(path)?)),
            Address::Port(port) => Ok(Connection::Tcp(TcpStream::connect(("127.0.0.1", *port))?)),
        }
    }
}

/// An open connection to a server's API.
enum Connection {
    Unix(UnixStream),
    Tcp(TcpStream),
}

impl Connection {
    /// How long a read waits before it gives up.
    fn set_read_timeout(&self, timeout: Duration) -> std::io::Result<()> {
        match self {
            Connection::Unix(stream) => stream.set_read_timeout(Some(timeout)),
            Connection::Tcp(stream) => stream.set_read_timeout(Some(timeout)),
        }
    }
}

impl Read for Connection {
    fn read(&mut self, buffer: &mut [u8]) -> std::io::Result<usize> {
        match self {
            Connection::Unix(stream) => stream.read(buffer),
            Connection::Tcp(stream) => stream.read(buffer),
        }
    }
}

impl Write for Connection {
    fn write(&mut self, buffer: &[u8]) -> std::io::Result<usize> {
        match self {
            Connection::Unix(stream) => stream.write(buffer),
            Connection::Tcp(stream) => stream.write(buffer),
        }
    }

    fn flush(&mut self) -> std::io::Result<()> {
        match self {
            Connection::Unix(stream) => stream.flush(),
            Connection::Tcp(stream) => stream.flush(),
        }
    }
}

/// The stop flags of the open subscriptions, by the id the UI gave them.
type Streams = Arc<Mutex<HashMap<String, Arc<AtomicBool>>>>;

/// Registers the process-compose commands.
pub fn register(commands: Commands) -> Commands {
    let emitter = commands.emitter();
    let streams: Streams = Streams::default();
    let for_unsubscribe = streams.clone();
    commands
        .command("pc_find", |args| {
            let directory = directory_argument(&args)?;
            Ok::<_, CommandError>(find(&directory))
        })
        .command("pc_validate", |args| {
            let directory = directory_argument(&args)?;
            let program = find_program().ok_or_else(missing)?;
            let error = dry_run(&program, &directory, &string_list(&args, "files"));
            Ok::<_, CommandError>(json!({ "error": error }))
        })
        .command("pc_start", |args| {
            let directory = directory_argument(&args)?;
            start(&directory, &string_list(&args, "files"))
        })
        .command("pc_request", |args| request_command(&args))
        .command("pc_subscribe", move |args| subscribe_command(&args, &streams, &emitter))
        .command("pc_unsubscribe", move |args| {
            let stream = text_argument(&args, "stream")?;
            let removed = for_unsubscribe.lock().unwrap_or_else(PoisonError::into_inner).remove(&stream);
            if let Some(stop) = removed {
                stop.store(true, Ordering::Relaxed);
            }
            Ok::<_, CommandError>(Value::Null)
        })
}

/// A string argument a command cannot do without.
fn text_argument(args: &Value, name: &str) -> Result<String, CommandError> {
    match args.get(name).and_then(Value::as_str) {
        Some(text) if !text.is_empty() => Ok(text.to_string()),
        _ => Err(CommandError::with_code("InvalidArguments", format!("the command takes a string {name}"))),
    }
}

/// The `directory` argument, which has to be a directory.
fn directory_argument(args: &Value) -> Result<PathBuf, CommandError> {
    let directory = PathBuf::from(text_argument(args, "directory")?);
    if !directory.is_dir() {
        return Err(CommandError::with_code("InvalidArguments", format!("{} is not a directory", directory.display())));
    }
    Ok(directory)
}

/// A list-of-strings argument, empty when missing.
fn string_list(args: &Value, name: &str) -> Vec<String> {
    let Some(items) = args.get(name).and_then(Value::as_array) else {
        return Vec::new();
    };
    items.iter().filter_map(Value::as_str).map(str::to_string).collect()
}

/// The error for a `process-compose` that is not installed.
fn missing() -> CommandError {
    CommandError::with_code("Missing", "process-compose is not installed or not on the PATH")
}

/// The `process-compose` program: the one `GROVE_PROCESS_COMPOSE` names, or the first on the
/// path, or in the places Go and Nix install to, which an app started from a desktop often lacks.
fn find_program() -> Option<PathBuf> {
    if let Some(named) = std::env::var_os(PROGRAM_VARIABLE).filter(|named| !named.is_empty()) {
        return Some(PathBuf::from(named)).filter(|path| path.is_file());
    }
    let mut directories: Vec<PathBuf> = match std::env::var_os("PATH") {
        Some(path) => std::env::split_paths(&path).collect(),
        None => Vec::new(),
    };
    if let Some(home) = std::env::var_os("HOME").map(PathBuf::from) {
        directories.push(home.join("go/bin"));
        directories.push(home.join(".local/bin"));
        directories.push(home.join(".nix-profile/bin"));
    }
    directories.push(PathBuf::from("/usr/local/bin"));
    directories.into_iter().map(|directory| directory.join("process-compose")).find(|path| path.is_file())
}

/// The directory the sockets and server logs are in, private to the user.
fn runtime_directory() -> std::io::Result<PathBuf> {
    let base = match std::env::var_os("XDG_RUNTIME_DIR").filter(|value| !value.is_empty()) {
        Some(runtime) => PathBuf::from(runtime).join("grove/process-compose"),
        None => {
            let user = std::env::var("USER").unwrap_or_default();
            std::env::temp_dir().join(format!("grove-process-compose-{user}"))
        }
    };
    std::fs::DirBuilder::new().recursive(true).mode(0o700).create(&base)?;
    Ok(base)
}

/// The name a worktree's socket and log are called by, the same for every run of Grove.
fn worktree_key(directory: &Path) -> String {
    let resolved = std::fs::canonicalize(directory).unwrap_or_else(|_| directory.to_path_buf());
    let digest = Sha256::digest(resolved.as_os_str().as_encoded_bytes());
    digest.iter().take(8).map(|byte| format!("{byte:02x}")).collect()
}

/// The socket of the server Grove starts for a worktree.
fn own_socket(directory: &Path) -> std::io::Result<PathBuf> {
    Ok(runtime_directory()?.join(format!("{}.sock", worktree_key(directory))))
}

/// What `pc_find` answers.
fn find(directory: &Path) -> Value {
    json!({ "installed": find_program().is_some(), "server": find_server(directory) })
}

/// The running server of a worktree, or null when there is none.
fn find_server(directory: &Path) -> Value {
    if let Ok(socket) = own_socket(directory) {
        let address = Address::Socket(socket);
        if is_alive(&address) {
            return json!({ "address": address.to_json(), "owned": true });
        }
    }
    for address in other_servers(directory) {
        if is_alive(&address) {
            return json!({ "address": address.to_json(), "owned": false });
        }
    }
    Value::Null
}

/// Whether a server answers at an address.
fn is_alive(address: &Address) -> bool {
    send(address, "GET", "/live").is_ok_and(|(status, _)| status == 200)
}

/// The addresses of the servers somebody else runs in a directory, read from `/proc`.
fn other_servers(directory: &Path) -> Vec<Address> {
    let Ok(entries) = std::fs::read_dir("/proc") else {
        return Vec::new();
    };
    let Ok(wanted) = std::fs::canonicalize(directory) else {
        return Vec::new();
    };
    let mut addresses = Vec::new();
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(pid) = name.to_str().and_then(|name| name.parse::<u32>().ok()) else {
            continue;
        };
        if std::fs::read_link(format!("/proc/{pid}/cwd")).ok().as_deref() != Some(wanted.as_path()) {
            continue;
        }
        let arguments = null_separated(&format!("/proc/{pid}/cmdline"));
        if !is_server(&arguments) {
            continue;
        }
        let environment = null_separated(&format!("/proc/{pid}/environ"));
        if let Some(address) = server_address(pid, &arguments, &environment) {
            addresses.push(address);
        }
    }
    addresses
}

/// The parts of a `/proc` file that separates them with null bytes.
fn null_separated(path: &str) -> Vec<String> {
    let Ok(bytes) = std::fs::read(path) else {
        return Vec::new();
    };
    let parts = bytes.split(|byte| *byte == 0).filter(|part| !part.is_empty());
    parts.map(|part| String::from_utf8_lossy(part).into_owned()).collect()
}

/// Whether a command line is that of a `process-compose` that serves a project.
fn is_server(arguments: &[String]) -> bool {
    let Some(program) = arguments.first() else {
        return false;
    };
    if Path::new(program).file_name() != Some(OsStr::new("process-compose")) {
        return false;
    }
    let subcommand = arguments.get(1).map(String::as_str).unwrap_or_default();
    !CLIENT_SUBCOMMANDS.contains(&subcommand) && !arguments.iter().any(|argument| argument == "--no-server")
}

/// The value a flag was given, as `-u path`, `--unix-socket path` or `--unix-socket=path`.
fn flag_value<'a>(arguments: &'a [String], short: &str, long: &str) -> Option<&'a str> {
    for (index, argument) in arguments.iter().enumerate() {
        if argument == short || argument == long {
            return arguments.get(index + 1).map(String::as_str);
        }
        if let Some(value) = argument.strip_prefix(long).and_then(|rest| rest.strip_prefix('=')) {
            return Some(value);
        }
    }
    None
}

/// The value of a variable in a process's environment.
fn variable<'a>(environment: &'a [String], name: &str) -> Option<&'a str> {
    let values = environment.iter().filter_map(|entry| entry.split_once('='));
    values.filter(|(key, _)| *key == name).map(|(_, value)| value).next()
}

/// Where a server listens, from how it was started, as `process-compose` itself decides it.
fn server_address(pid: u32, arguments: &[String], environment: &[String]) -> Option<Address> {
    let named_socket = flag_value(arguments, "-u", "--unix-socket").or_else(|| variable(environment, "PC_SOCKET_PATH"));
    if let Some(socket) = named_socket {
        return Some(Address::Socket(PathBuf::from(socket)));
    }
    if arguments.iter().any(|argument| argument == "-U" || argument == "--use-uds") {
        let temporary = variable(environment, "TMPDIR").unwrap_or("/tmp");
        return Some(Address::Socket(Path::new(temporary).join(format!("process-compose-{pid}.sock"))));
    }
    let port = flag_value(arguments, "-p", "--port").or_else(|| variable(environment, "PC_PORT_NUM"));
    match port {
        Some(port) => port.parse().ok().map(Address::Port),
        None => Some(Address::Port(8080)),
    }
}

/// The `-f` arguments for the compose files.
fn file_arguments(files: &[String]) -> Vec<OsString> {
    files.iter().flat_map(|file| [OsString::from("-f"), OsString::from(file)]).collect()
}

/// Loads the project without running it and answers what is wrong with it, or none.
fn dry_run(program: &Path, directory: &Path, files: &[String]) -> Option<String> {
    let log = runtime_directory().map(|base| base.join(format!("{}-check.log", worktree_key(directory))));
    let mut command = Command::new(program);
    command.arg("up").arg("--dry-run").args(file_arguments(files));
    if let Ok(log) = log {
        command.arg("-L").arg(log);
    }
    command.current_dir(directory).env("NO_COLOR", "1").stdin(Stdio::null());
    let output = match command.output() {
        Ok(output) => output,
        Err(error) => return Some(error.to_string()),
    };
    if output.status.success() {
        return None;
    }
    let mut printed = String::from_utf8_lossy(&output.stderr).into_owned();
    printed.push_str(&String::from_utf8_lossy(&output.stdout));
    Some(explanation(&printed))
}

/// What a failed run says, without colours, timestamps and log levels.
fn explanation(printed: &str) -> String {
    let lines = strip_escapes(printed);
    // Before its log is set up, `process-compose` writes debug notes to stderr as JSON.
    let lines = lines.lines().filter(|line| !line.starts_with("{\"level\":\"debug\""));
    let cleaned: Vec<&str> = lines.map(without_log_prefix).filter(|line| !line.is_empty()).collect();
    let text = cleaned.join("\n");
    let start = text.chars().count().saturating_sub(MAX_ERROR_CHARS);
    text.chars().skip(start).collect()
}

/// A log line without its `date time LEVEL ` start.
fn without_log_prefix(line: &str) -> &str {
    for level in [" FTL ", " ERR ", " WRN ", " INF "] {
        if let Some((_, message)) = line.split_once(level) {
            return message.trim();
        }
    }
    line.trim()
}

/// A text without its terminal escape sequences.
fn strip_escapes(text: &str) -> String {
    let mut cleaned = String::with_capacity(text.len());
    let mut characters = text.chars();
    while let Some(character) = characters.next() {
        if character != '\u{1b}' {
            cleaned.push(character);
            continue;
        }
        for following in characters.by_ref() {
            if following.is_ascii_alphabetic() {
                break;
            }
        }
    }
    cleaned
}

/// Starts a worktree's project on its own socket, unless it already runs.
fn start(directory: &Path, files: &[String]) -> Result<Value, CommandError> {
    let running = find_server(directory);
    if !running.is_null() {
        return Ok(running);
    }
    let program = find_program().ok_or_else(missing)?;
    if let Some(error) = dry_run(&program, directory, files) {
        return Err(CommandError::with_code("InvalidProject", error));
    }
    let socket = own_socket(directory)?;
    let base = runtime_directory()?;
    let key = worktree_key(directory);
    let log = base.join(format!("{key}.log"));
    // The launcher's output goes to a file: a pipe would stay open for as long as the server.
    let output_path = base.join(format!("{key}-start.log"));
    let output = std::fs::File::create(&output_path)?;
    let mut command = Command::new(&program);
    command.arg("up").args(["--detached", "--keep-project", "--use-uds", "--tui=false"]);
    command.arg("--unix-socket").arg(&socket).arg("--log-file").arg(&log).args(file_arguments(files));
    command.current_dir(directory);
    command.stdin(Stdio::null()).stdout(output.try_clone()?).stderr(output);
    let status = command.status()?;
    let address = Address::Socket(socket);
    if status.success() && is_alive(&address) {
        return Ok(json!({ "address": address.to_json(), "owned": true }));
    }
    let mut printed = std::fs::read_to_string(&output_path).unwrap_or_default();
    printed.push_str(&std::fs::read_to_string(&log).unwrap_or_default());
    Err(CommandError::with_code("StartFailed", explanation(&printed)))
}

/// The token a server asks for, when this Grove was started with one.
fn token() -> Option<String> {
    std::env::var("PC_API_TOKEN").ok().filter(|token| !token.is_empty())
}

/// Sends one HTTP request and reads the whole answer: the status and the body.
fn send(address: &Address, method: &str, path: &str) -> std::io::Result<(u16, String)> {
    let mut connection = address.connect()?;
    connection.set_read_timeout(REQUEST_TIMEOUT)?;
    let mut request = format!("{method} {path} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\nContent-Length: 0\r\n");
    if let Some(token) = token() {
        request.push_str(&format!("X-PC-Token-Key: {token}\r\n"));
    }
    request.push_str("\r\n");
    connection.write_all(request.as_bytes())?;
    let mut answer = Vec::new();
    connection.read_to_end(&mut answer)?;
    parse_answer(&answer).ok_or_else(|| std::io::Error::new(ErrorKind::InvalidData, "the answer is not HTTP"))
}

/// The status and body of a whole HTTP answer.
fn parse_answer(answer: &[u8]) -> Option<(u16, String)> {
    let head_end = answer.windows(4).position(|window| window == b"\r\n\r\n")?;
    let head = std::str::from_utf8(&answer[..head_end]).ok()?.to_ascii_lowercase();
    let status = head.split_whitespace().nth(1)?.parse().ok()?;
    let mut body = answer[head_end + 4..].to_vec();
    if head.contains("transfer-encoding: chunked") {
        body = join_chunks(&body)?;
    }
    Some((status, String::from_utf8_lossy(&body).into_owned()))
}

/// The content of a chunked body.
fn join_chunks(mut chunked: &[u8]) -> Option<Vec<u8>> {
    let mut body = Vec::new();
    loop {
        let line_end = chunked.windows(2).position(|window| window == b"\r\n")?;
        let size_line = std::str::from_utf8(&chunked[..line_end]).ok()?;
        let size = usize::from_str_radix(size_line.split(';').next()?.trim(), 16).ok()?;
        if size == 0 {
            return Some(body);
        }
        let start = line_end + 2;
        body.extend_from_slice(chunked.get(start..start + size)?);
        chunked = chunked.get(start + size + 2..)?;
    }
}

/// `pc_request`: one call of the API.
fn request_command(args: &Value) -> Result<Value, CommandError> {
    let address = Address::from_args(args)?;
    let method = text_argument(args, "method")?;
    let path = text_argument(args, "path")?;
    let allowed = ["GET", "POST", "PATCH", "DELETE"].contains(&method.as_str());
    if !allowed || !path.starts_with('/') || path.contains(char::is_whitespace) {
        return Err(CommandError::with_code("InvalidArguments", "not a request of the API"));
    }
    match send(&address, &method, &path) {
        Ok((status, body)) => Ok(json!({ "status": status, "body": body })),
        Err(error) => Err(CommandError::with_code("Unreachable", error.to_string())),
    }
}

/// `pc_subscribe`: opens a websocket and follows it on a thread.
fn subscribe_command(args: &Value, streams: &Streams, emitter: &Emitter) -> Result<Value, CommandError> {
    let address = Address::from_args(args)?;
    let stream = text_argument(args, "stream")?;
    let path = text_argument(args, "path")?;
    let socket = open_websocket(&address, &path).map_err(|error| CommandError::with_code("Unreachable", error))?;
    let stop = Arc::new(AtomicBool::new(false));
    streams.lock().unwrap_or_else(PoisonError::into_inner).insert(stream.clone(), stop.clone());
    let emitter = emitter.clone();
    std::thread::spawn(move || {
        follow(socket, &stop, |messages, closed| {
            emitter.emit(STREAM_EVENT, json!({ "stream": stream, "messages": messages, "closed": closed }));
        });
    });
    Ok(Value::Null)
}

/// Opens a websocket of the API.
fn open_websocket(address: &Address, path: &str) -> Result<tungstenite::WebSocket<Connection>, String> {
    let mut request = format!("ws://localhost{path}").into_client_request().map_err(|error| error.to_string())?;
    if let Some(token) = token() {
        let value = token.parse().map_err(|_| "the API token cannot be sent in a header".to_string())?;
        request.headers_mut().insert("X-PC-Token-Key", value);
    }
    let connection = address.connect().map_err(|error| error.to_string())?;
    connection.set_read_timeout(REQUEST_TIMEOUT).map_err(|error| error.to_string())?;
    let (socket, _) = tungstenite::client(request, connection).map_err(|error| error.to_string())?;
    socket.get_ref().set_read_timeout(GATHER).map_err(|error| error.to_string())?;
    Ok(socket)
}

/// Reads a websocket until it ends or `stop` is set, handing its messages on in batches. The
/// last call says it is closed, unless the app asked for the end.
fn follow(mut socket: tungstenite::WebSocket<Connection>, stop: &AtomicBool, emit: impl Fn(Vec<String>, bool)) {
    let mut gathered = Vec::new();
    let mut since = Instant::now();
    while !stop.load(Ordering::Relaxed) {
        let mut waited = false;
        match socket.read() {
            Ok(tungstenite::Message::Text(text)) => {
                if gathered.is_empty() {
                    since = Instant::now();
                }
                gathered.push(text.as_str().to_string());
            }
            Ok(_) => {}
            Err(tungstenite::Error::Io(error)) if matches!(error.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut) => {
                waited = true;
            }
            Err(_) => {
                emit(gathered, true);
                return;
            }
        }
        let due = waited || gathered.len() >= BATCH || since.elapsed() >= GATHER;
        if due && !gathered.is_empty() {
            emit(std::mem::take(&mut gathered), false);
        }
    }
    let _ = socket.close(None);
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The arguments as owned strings.
    fn strings(items: &[&str]) -> Vec<String> {
        items.iter().map(|item| item.to_string()).collect()
    }

    #[test]
    fn a_server_is_told_from_a_client_of_one() {
        assert!(is_server(&strings(&["/usr/bin/process-compose", "up", "-D"])));
        assert!(is_server(&strings(&["process-compose"])));
        assert!(!is_server(&strings(&["process-compose", "attach"])));
        assert!(!is_server(&strings(&["process-compose", "up", "--no-server"])));
        assert!(!is_server(&strings(&["bash", "-c", "process-compose up"])));
    }

    #[test]
    fn a_server_listens_where_it_was_told_to() {
        let socket = server_address(1, &strings(&["process-compose", "-U", "-u", "/tmp/a.sock"]), &[]);
        assert_eq!(socket, Some(Address::Socket(PathBuf::from("/tmp/a.sock"))));
        let default_socket = server_address(7, &strings(&["process-compose", "up", "-U"]), &[]);
        assert_eq!(default_socket, Some(Address::Socket(PathBuf::from("/tmp/process-compose-7.sock"))));
        assert_eq!(server_address(1, &strings(&["process-compose", "--port=9123"]), &[]), Some(Address::Port(9123)));
        let from_environment = server_address(1, &strings(&["process-compose"]), &strings(&["PC_PORT_NUM=9000"]));
        assert_eq!(from_environment, Some(Address::Port(9000)));
        assert_eq!(server_address(1, &strings(&["process-compose", "up"]), &[]), Some(Address::Port(8080)));
    }

    #[test]
    fn a_chunked_answer_is_put_together() {
        let answer = b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n3\r\nabc\r\n2\r\nde\r\n0\r\n\r\n";
        assert_eq!(parse_answer(answer), Some((200, "abcde".to_string())));
        let plain = b"HTTP/1.1 400 Bad Request\r\nContent-Length: 2\r\n\r\nno";
        assert_eq!(parse_answer(plain), Some((400, "no".to_string())));
    }

    #[test]
    fn a_failure_is_explained_without_colours_and_timestamps() {
        let printed = "\u{1b}[90m26-12-23 11:38:40.149\u{1b}[0m \u{1b}[31mFTL\u{1b}[0m Failed to load project";
        assert_eq!(explanation(printed), "Failed to load project");
        let with_note = "{\"level\":\"debug\",\"message\":\"Path not found\"}\n26-12-23 11:38:40.149 FTL broken";
        assert_eq!(explanation(with_note), "broken");
    }

    #[test]
    fn each_worktree_has_a_socket_of_its_own_that_stays_the_same() {
        let first = worktree_key(Path::new("/tmp"));
        assert_eq!(first, worktree_key(Path::new("/tmp/")));
        assert_ne!(first, worktree_key(Path::new("/usr")));
    }

    /// The whole way through the real program, when it is installed: start, read, follow, stop.
    #[test]
    fn a_project_is_started_followed_and_stopped() {
        if find_program().is_none() {
            return;
        }
        let directory = std::env::temp_dir().join(format!("grove-pc-test-{}", std::process::id()));
        std::fs::create_dir_all(&directory).unwrap();
        let file = directory.join("process-compose.yaml");
        std::fs::write(&file, "processes:\n  talker:\n    command: 'echo hello; sleep 60'\n").unwrap();
        let files = vec![file.display().to_string()];
        let server = start(&directory, &files).unwrap();
        assert_eq!(server["owned"], true);
        assert_eq!(find(&directory)["server"], server);
        let address = Address::from_args(&json!({ "address": server["address"] })).unwrap();
        let socket = open_websocket(&address, "/process/logs/ws?name=talker&offset=10&follow=true").unwrap();
        let stop = AtomicBool::new(false);
        let heard = Mutex::new(String::new());
        follow(socket, &stop, |messages, _| {
            heard.lock().unwrap().push_str(&messages.concat());
            stop.store(true, Ordering::Relaxed);
        });
        let (status, _) = send(&address, "POST", "/project/stop").unwrap();
        std::fs::remove_dir_all(&directory).unwrap();
        assert_eq!(status, 200);
        assert!(heard.into_inner().unwrap().contains("hello"));
    }

    #[test]
    fn a_project_that_does_not_parse_is_not_started() {
        if find_program().is_none() {
            return;
        }
        let directory = std::env::temp_dir().join(format!("grove-pc-bad-{}", std::process::id()));
        std::fs::create_dir_all(&directory).unwrap();
        let file = directory.join("process-compose.yaml");
        std::fs::write(&file, "processes:\n  a:\n    command: [\n").unwrap();
        let error = start(&directory, &[file.display().to_string()]).unwrap_err();
        std::fs::remove_dir_all(&directory).unwrap();
        assert_eq!(error.code.as_deref(), Some("InvalidProject"));
    }
}
