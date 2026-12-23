//! Which socket the Docker Engine API is reached on, found the way the Docker CLI finds it:
//! `DOCKER_HOST`, else the context (`DOCKER_CONTEXT` or the one in `config.json`), else the usual
//! places, which include the rootless and Podman sockets.

use std::ffi::OsStr;
use std::path::{Path, PathBuf};

use sha2::{Digest, Sha256};

use super::error::DockerError;

/// What the search reads from the surroundings, so tests can stand in for them.
pub struct Surroundings<'a> {
    /// Looks an environment variable up.
    pub variable: &'a dyn Fn(&str) -> Option<String>,
    /// Sockets to try when nothing names one, in order.
    pub candidates: Vec<PathBuf>,
}

/// The socket to connect to. It may not exist when something named it; connecting reports that.
pub fn resolve(surroundings: &Surroundings) -> Result<PathBuf, DockerError> {
    let variable = surroundings.variable;
    if let Some(host) = variable("DOCKER_HOST").filter(|host| !host.is_empty()) {
        return socket_of(&host);
    }
    if let Some(host) = context_host(surroundings)? {
        return socket_of(&host);
    }
    let found = surroundings.candidates.iter().find(|path| path.exists());
    if let Some(path) = found {
        return Ok(path.clone());
    }
    Err(DockerError::stopped("No Docker or Podman socket was found"))
}

/// The places a socket usually is.
pub fn default_candidates(variable: &dyn Fn(&str) -> Option<String>) -> Vec<PathBuf> {
    let mut candidates = vec![PathBuf::from("/var/run/docker.sock")];
    let runtime = variable("XDG_RUNTIME_DIR").filter(|directory| !directory.is_empty());
    if let Some(directory) = &runtime {
        candidates.push(Path::new(directory).join("docker.sock"));
        candidates.push(Path::new(directory).join("podman/podman.sock"));
    }
    candidates.push(PathBuf::from("/run/podman/podman.sock"));
    candidates
}

/// The path of a `unix://` address; other kinds of host are not supported.
fn socket_of(host: &str) -> Result<PathBuf, DockerError> {
    match host.strip_prefix("unix://") {
        Some(path) => Ok(PathBuf::from(path)),
        None => Err(DockerError::new(
            "unsupported",
            format!("Only local Unix sockets are supported, not {host}"),
        )),
    }
}

/// The host the current Docker context names, or none for the default context.
fn context_host(surroundings: &Surroundings) -> Result<Option<String>, DockerError> {
    let variable = surroundings.variable;
    let Some(config) = config_directory(variable) else {
        return Ok(None);
    };
    let mut name = variable("DOCKER_CONTEXT").unwrap_or_default();
    if name.is_empty() {
        name = current_context(&config).unwrap_or_default();
    }
    if name.is_empty() || name == "default" {
        return Ok(None);
    }
    let meta = config.join("contexts/meta").join(hex_digest(&name)).join("meta.json");
    let host = read_json(&meta).and_then(|value| value["Endpoints"]["docker"]["Host"].as_str().map(str::to_string));
    match host {
        Some(host) => Ok(Some(host)),
        None => Err(DockerError::new("failed", format!("The Docker context \"{name}\" could not be read"))),
    }
}

/// The directory of the Docker CLI's settings.
fn config_directory(variable: &dyn Fn(&str) -> Option<String>) -> Option<PathBuf> {
    if let Some(directory) = variable("DOCKER_CONFIG").filter(|directory| !directory.is_empty()) {
        return Some(PathBuf::from(directory));
    }
    variable("HOME").map(|home| Path::new(&home).join(".docker"))
}

/// The context `docker context use` chose.
fn current_context(config: &Path) -> Option<String> {
    let value = read_json(&config.join("config.json"))?;
    value["currentContext"].as_str().map(str::to_string)
}

/// A JSON file's content, or none when it cannot be read.
fn read_json(path: &Path) -> Option<serde_json::Value> {
    let text = std::fs::read_to_string(path).ok()?;
    serde_json::from_str(&text).ok()
}

/// The name of a context's directory: the SHA-256 of its name.
fn hex_digest(name: &str) -> String {
    Sha256::digest(name.as_bytes()).iter().map(|byte| format!("{byte:02x}")).collect()
}

/// The first of the programs that is on `PATH`.
pub fn program_on_path(path: Option<&OsStr>, names: &[&str]) -> Option<String> {
    let path = path?;
    for name in names {
        if std::env::split_paths(path).any(|directory| directory.join(name).is_file()) {
            return Some((*name).to_string());
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    /// Resolves with the variables and candidate sockets given.
    fn resolved(variables: &[(&str, &str)], candidates: Vec<PathBuf>) -> Result<PathBuf, DockerError> {
        let variables: HashMap<String, String> =
            variables.iter().map(|(name, value)| (name.to_string(), value.to_string())).collect();
        let variable = move |name: &str| variables.get(name).cloned();
        resolve(&Surroundings { variable: &variable, candidates })
    }

    #[test]
    fn docker_host_wins() {
        let path = resolved(&[("DOCKER_HOST", "unix:///tmp/a.sock")], vec![]).unwrap();
        assert_eq!(path, PathBuf::from("/tmp/a.sock"));
    }

    #[test]
    fn a_tcp_host_is_unsupported() {
        let error = resolved(&[("DOCKER_HOST", "tcp://10.0.0.1:2375")], vec![]).unwrap_err();
        assert_eq!(error.kind, "unsupported");
    }

    #[test]
    fn the_current_context_names_the_socket() {
        let home = std::env::temp_dir().join(format!("grove-docker-context-{}", std::process::id()));
        let meta = home.join("contexts/meta").join(hex_digest("rootless"));
        std::fs::create_dir_all(&meta).unwrap();
        std::fs::write(home.join("config.json"), r#"{"currentContext":"rootless"}"#).unwrap();
        std::fs::write(meta.join("meta.json"), r#"{"Endpoints":{"docker":{"Host":"unix:///run/rootless.sock"}}}"#)
            .unwrap();
        let path = resolved(&[("DOCKER_CONFIG", home.to_str().unwrap())], vec![]).unwrap();
        assert_eq!(path, PathBuf::from("/run/rootless.sock"));
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn the_first_socket_that_exists_is_used() {
        let existing = std::env::temp_dir();
        let path = resolved(&[], vec![PathBuf::from("/no/such.sock"), existing.clone()]).unwrap();
        assert_eq!(path, existing);
    }

    #[test]
    fn no_socket_at_all_reads_as_stopped() {
        let error = resolved(&[], vec![PathBuf::from("/no/such.sock")]).unwrap_err();
        assert_eq!(error.kind, "stopped");
    }
}
