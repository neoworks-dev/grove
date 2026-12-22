//! Opening things in the system's own apps: an address in the browser or mail app, for the links and
//! buttons of a neoui doc in the chat, and a folder in the file manager.
//!
//! - `open_url { url }` hands an `http`, `https` or `mailto` address to the system's opener
//!   (`xdg-open`, `open` or `explorer`) and returns at once. Anything else is refused, since the
//!   address comes from a document a model wrote.
//! - `open_folder { path }` does the same with a folder, given as its absolute path. A path that is
//!   not a folder is refused, so a file is never run or handed to whatever app claims it.

use std::ffi::OsStr;
use std::path::Path;
use std::process::{Command, Stdio};

use serde_json::Value;
use svelte_gpui::{CommandError, Commands};

/// Registers the browser commands.
pub fn register(commands: Commands) -> Commands {
    commands
        .command("open_url", |args| open_url_with(opener(), args["url"].as_str().unwrap_or("")).map(|()| Value::Null))
        .command("open_folder", |args| {
            open_folder_with(opener(), args["path"].as_str().unwrap_or("")).map(|()| Value::Null)
        })
}

/// The system's program for opening something in the app that is set for it.
fn opener() -> &'static OsStr {
    let program = if cfg!(target_os = "macos") {
        "open"
    } else if cfg!(windows) {
        "explorer"
    } else {
        "xdg-open"
    };
    OsStr::new(program)
}

/// Opens the address with `program`, if it is a web or mail address without control characters.
fn open_url_with(program: &OsStr, url: &str) -> Result<(), CommandError> {
    if !is_openable(url) {
        return Err(format!("will not open {url}").into());
    }
    launch(program, url).map_err(Into::into)
}

/// Opens the folder at an absolute path with `program`.
fn open_folder_with(program: &OsStr, path: &str) -> Result<(), CommandError> {
    let folder = Path::new(path);
    if !folder.is_absolute() || !folder.is_dir() {
        return Err(format!("{path} is not a folder").into());
    }
    launch(program, path).map_err(Into::into)
}

/// Whether the address is `http`, `https` or `mailto`, on one line.
fn is_openable(url: &str) -> bool {
    let lower = url.to_ascii_lowercase();
    let allowed = ["http://", "https://", "mailto:"];
    allowed.iter().any(|scheme| lower.starts_with(scheme)) && !url.chars().any(char::is_control)
}

/// Starts `program` on the address and leaves it running: the window does not wait for it.
fn launch(program: &OsStr, url: &str) -> Result<(), String> {
    let mut child = Command::new(program)
        .arg(url)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|error| format!("could not start {}: {error}", program.to_string_lossy()))?;
    // Reaped on a thread of its own, so an opener that stays attached leaves no zombie.
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_web_and_mail_addresses_are_openable() {
        for refused in [
            "file:///etc/passwd",
            "javascript:alert(1)",
            "ssh://host",
            "/etc/passwd",
            "https://a.example/\nb",
            "",
        ] {
            assert!(!is_openable(refused), "{refused}");
        }
        for accepted in ["https://example.com/a?b=1", "HTTP://example.com", "mailto:a@b.c"] {
            assert!(is_openable(accepted), "{accepted}");
        }
    }

    #[test]
    fn a_refused_address_starts_nothing() {
        let missing = OsStr::new("/nonexistent-opener");
        let refused = open_url_with(missing, "file:///etc/passwd").unwrap_err();
        assert!(refused.message.contains("will not open"));
        // An allowed address reaches the opener, which here does not exist.
        let unstartable = open_url_with(missing, "https://example.com").unwrap_err();
        assert!(unstartable.message.contains("could not start"));
    }

    #[test]
    fn only_a_folder_that_exists_reaches_the_opener() {
        let missing = OsStr::new("/nonexistent-opener");
        for refused in ["", "src", "--help", "/etc/passwd", "/nonexistent-folder"] {
            let error = open_folder_with(missing, refused).unwrap_err();
            assert!(error.message.contains("is not a folder"), "{refused}");
        }
        let unstartable = open_folder_with(missing, "/").unwrap_err();
        assert!(unstartable.message.contains("could not start"));
    }
}
