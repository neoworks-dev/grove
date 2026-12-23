//! Why the Docker Engine could not be asked, in the kinds the pane tells apart.

use std::io;

use serde_json::{Value, json};

/// A failure to reach the engine. `kind` is `missing`, `stopped`, `permission`, `unsupported`
/// or `failed`.
#[derive(Debug)]
pub struct DockerError {
    pub kind: &'static str,
    pub message: String,
}

impl DockerError {
    /// A failure of the given kind.
    pub fn new(kind: &'static str, message: impl Into<String>) -> Self {
        DockerError { kind, message: message.into() }
    }

    /// The daemon is not there to answer.
    pub fn stopped(message: impl Into<String>) -> Self {
        DockerError::new("stopped", message)
    }

    /// What a failed connection to the socket at `path` means.
    pub fn connecting(path: &std::path::Path, error: &io::Error) -> Self {
        let path = path.display();
        match error.kind() {
            io::ErrorKind::PermissionDenied => {
                DockerError::new("permission", format!("No permission to use the socket {path}"))
            }
            io::ErrorKind::NotFound | io::ErrorKind::ConnectionRefused => {
                DockerError::stopped(format!("Nothing is listening on {path}"))
            }
            _ => DockerError::new("failed", format!("Could not connect to {path}: {error}")),
        }
    }

    /// The shape the UI reads.
    pub fn to_json(&self) -> Value {
        json!({ "kind": self.kind, "message": self.message })
    }
}

impl From<io::Error> for DockerError {
    fn from(error: io::Error) -> Self {
        DockerError::new("failed", format!("Talking to the Docker daemon failed: {error}"))
    }
}
