//! Whether there is a newer Grove than the one running. Two things can be newer: the install on
//! disk, which `scripts/install.ts` replaces while Grove runs, and the repository on GitHub.
//!
//! Commands:
//!
//! - `updates_installed` answers the commit that is installed in this Grove's place when it is
//!   not the one running, or null. It only reads the install's `build.json`.
//! - `updates_published` answers `{ "name", "commit" }` for what the running channel would be
//!   built from next, or null when it has that already: the newest version tag for the stable
//!   Grove, `main` for the nightly. It asks the remote of the checkout the install was built from,
//!   and a remote that cannot be reached is an `UpdateCheckFailed` error.
//!
//! A development build is never out of date.

use std::path::Path;
use std::process::{Command, Stdio};

use serde_json::{Value, json};
use svelte_gpui::{CommandError, Commands};

use crate::build_info::{self, BuildInfo};

/// Something the remote has under a name.
#[derive(Debug, PartialEq)]
struct Published {
    /// The tag, or `main`.
    name: String,
    commit: String,
}

/// Registers the two commands.
pub fn register(commands: Commands) -> Commands {
    commands
        .command("updates_installed", |_| {
            let installed = build_info::installed();
            Ok::<Value, CommandError>(json!(replaced_commit(build_info::current(), &installed)))
        })
        .command("updates_published", |_| published_update(build_info::current()))
}

/// What the running build could be updated to, as `updates_published` answers it.
fn published_update(running: &BuildInfo) -> Result<Value, CommandError> {
    let Some(source) = running.source().map(Path::new) else {
        return Ok(Value::Null);
    };
    let Some(published) = newest_published(source, running.channel())? else {
        return Ok(Value::Null);
    };
    if !is_news(source, running.commit(), &published.commit) {
        return Ok(Value::Null);
    }
    Ok(json!({ "name": published.name, "commit": published.commit }))
}

/// The commit installed in place of the running build, or `None` while that is the one running.
fn replaced_commit(running: &BuildInfo, installed: &BuildInfo) -> Option<String> {
    let replaced = installed.channel() == running.channel() && installed.commit() != running.commit();
    replaced.then(|| installed.commit().to_string())
}

/// What a channel's next build would be made from, as the remote has it.
fn newest_published(source: &Path, channel: &str) -> Result<Option<Published>, CommandError> {
    if channel == "nightly" {
        return Ok(newest_listed(&list_remote(source, &["origin", "refs/heads/main"])?));
    }
    let listed = list_remote(source, &["--tags", "--sort=version:refname", "origin", "refs/tags/v*"])?;
    Ok(newest_listed(&listed))
}

/// Runs `git ls-remote`, which must not wait for a password nobody is there to type.
fn list_remote(source: &Path, args: &[&str]) -> Result<String, CommandError> {
    let failed = |reason: String| CommandError::with_code("UpdateCheckFailed", reason);
    let output = Command::new("git")
        .arg("-C")
        .arg(source)
        // A pre-release such as v1.0.0-alpha comes before v1.0.0.
        .args(["-c", "versionsort.suffix=-", "-c", "core.askPass=true", "ls-remote"])
        .args(args)
        .env("GIT_TERMINAL_PROMPT", "0")
        .stdin(Stdio::null())
        .output()
        .map_err(|error| failed(format!("could not run git: {error}")))?;
    if !output.status.success() {
        return Err(failed(String::from_utf8_lossy(&output.stderr).trim().to_string()));
    }
    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

/// The last ref of a `git ls-remote` listing. An annotated tag is listed twice, the second time
/// with `^{}` after its name and the commit it stands for.
fn newest_listed(listing: &str) -> Option<Published> {
    let (commit, reference) = listing.lines().last()?.split_once('\t')?;
    let name = reference.trim_end_matches("^{}").rsplit('/').next()?;
    Some(Published { name: name.to_string(), commit: commit.to_string() })
}

/// Whether the running build is without a published commit. A build of commits that were not
/// pushed yet has it already, and a commit the checkout does not know was never built here.
fn is_news(source: &Path, running: &str, published: &str) -> bool {
    let contained = Command::new("git")
        .arg("-C")
        .arg(source)
        .args(["merge-base", "--is-ancestor", published, running])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .status();
    !contained.is_ok_and(|status| status.success())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Runs git in a directory and gives what it printed.
    fn git(directory: &Path, args: &[&str]) -> String {
        let identity = ["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "init.defaultBranch=main"];
        let output = Command::new("git").arg("-C").arg(directory).args(identity).args(args).output().unwrap();
        assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
        String::from_utf8_lossy(&output.stdout).trim().to_string()
    }

    /// Commits nothing and answers the commit.
    fn commit(directory: &Path) -> String {
        git(directory, &["commit", "-q", "--allow-empty", "-m", "step"]);
        git(directory, &["rev-parse", "HEAD"])
    }

    /// A build of a channel at a commit.
    fn build(channel: &str, commit: &str) -> BuildInfo {
        BuildInfo::parse(&json!({ "channel": channel, "commit": commit }).to_string())
    }

    #[test]
    fn an_install_that_was_replaced_names_the_new_commit() {
        assert_eq!(replaced_commit(&build("nightly", "a"), &build("nightly", "b")), Some("b".to_string()));
        assert_eq!(replaced_commit(&build("nightly", "a"), &build("nightly", "a")), None);
        // While an install is being replaced its folder is gone for a moment.
        assert_eq!(replaced_commit(&build("nightly", "a"), &BuildInfo::parse("")), None);
    }

    #[test]
    fn the_newest_tag_and_main_are_read_from_the_remote_and_only_news_when_not_built_yet() {
        let directory = std::env::temp_dir().join(format!("grove-updates-{}", std::process::id()));
        let (remote, checkout) = (directory.join("remote"), directory.join("checkout"));
        std::fs::create_dir_all(&remote).unwrap();
        git(&remote, &["init", "-q"]);
        let first = commit(&remote);
        git(&remote, &["tag", "v0.9.0"]);
        git(&directory, &["clone", "-q", remote.to_str().unwrap(), "checkout"]);
        let unpushed = commit(&checkout);

        let main = newest_published(&checkout, "nightly").unwrap().unwrap();
        assert_eq!(main, Published { name: "main".to_string(), commit: first.clone() });
        assert!(!is_news(&checkout, &unpushed, &main.commit));

        let second = commit(&remote);
        git(&remote, &["tag", "-a", "v0.10.0", "-m", "Release"]);
        git(&remote, &["tag", "v0.10.0-alpha", &first]);
        let release = newest_published(&checkout, "stable").unwrap().unwrap();
        assert_eq!(release, Published { name: "v0.10.0".to_string(), commit: second });
        assert!(is_news(&checkout, &first, &release.commit));

        std::fs::remove_dir_all(&remote).unwrap();
        assert!(newest_published(&checkout, "stable").is_err());
        std::fs::remove_dir_all(&directory).unwrap();
    }
}
