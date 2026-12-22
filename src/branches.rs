//! The branches of a repository, and switching a worktree to one, for the checkout plugin.
//!
//! Commands:
//!
//! - `git_branches { worktree }` answers `{ local, remote }`, two lists of
//!   `{ name, subject, current, worktreePath }` with the latest commit first. `current` is the
//!   branch `worktree` is on, and `worktreePath` the worktree that has the branch checked out, or
//!   null. A remote-tracking branch is named with its remote, such as `origin/feature`.
//! - `git_switch { worktree, branch, remote }` checks a branch out. A `remote` one gets a local
//!   branch that tracks it, or the local branch of that name when there already is one. Git's
//!   refusal is a `GitFailed` error with what git said.

use std::path::Path;

use serde_json::{Value, json};
use svelte_gpui::{CommandError, Commands};

use crate::git::{run_git, string_argument, try_git};

/// What `git for-each-ref` prints for a branch: its fields, each ended by a NUL. The last one is
/// set for `origin/HEAD`, which points at a branch and is none itself.
const BRANCH_FORMAT: &str =
    "--format=%(refname)%00%(refname:short)%00%(subject)%00%(HEAD)%00%(worktreepath)%00%(symref)%00";

/// How many fields `BRANCH_FORMAT` has.
const BRANCH_FIELDS: usize = 6;

/// Registers the branch commands.
pub fn register(commands: Commands) -> Commands {
    commands
        .command("git_branches", |args| branches(Path::new(&string_argument(&args, "worktree")?)))
        .command("git_switch", |args| {
            let worktree = string_argument(&args, "worktree")?;
            let branch = string_argument(&args, "branch")?;
            let remote = args.get("remote").and_then(Value::as_bool).unwrap_or(false);
            switch(Path::new(&worktree), &branch, remote)
        })
}

/// The local and the remote-tracking branches, as `git_branches` answers them.
fn branches(worktree: &Path) -> Result<Value, CommandError> {
    let output =
        try_git(worktree, &["for-each-ref", BRANCH_FORMAT, "--sort=-creatordate", "refs/heads", "refs/remotes"])?;
    let (local, remote) = parse_branches(&output);
    Ok(json!({ "local": local, "remote": remote }))
}

/// The local and the remote-tracking branches in what git printed in `BRANCH_FORMAT`.
fn parse_branches(output: &str) -> (Vec<Value>, Vec<Value>) {
    let mut local = Vec::new();
    let mut remote = Vec::new();
    let fields: Vec<&str> = output.split('\0').collect();
    for branch in fields.chunks_exact(BRANCH_FIELDS) {
        let &[reference, name, subject, head, worktree_path, points_at] = branch else {
            continue;
        };
        if !points_at.is_empty() {
            continue;
        }
        let worktree_path = if worktree_path.is_empty() { Value::Null } else { json!(worktree_path) };
        let entry =
            json!({ "name": name, "subject": subject, "current": head == "*", "worktreePath": worktree_path });
        // Git ends each branch with a line break, which lands before the next one's first field.
        if reference.trim_start().starts_with("refs/remotes/") {
            remote.push(entry);
        } else {
            local.push(entry);
        }
    }
    (local, remote)
}

/// Checks a branch out in a worktree, as `git_switch` describes.
fn switch(worktree: &Path, branch: &str, remote: bool) -> Result<Value, CommandError> {
    if !remote {
        try_git(worktree, &["switch", branch])?;
        return Ok(json!({ "ok": true }));
    }
    let local = match branch.split_once('/') {
        Some((_, name)) => name,
        None => branch,
    };
    let reference = format!("refs/heads/{local}");
    if run_git(worktree, &["show-ref", "--verify", "--quiet", &reference]).is_some() {
        try_git(worktree, &["switch", local])?;
    } else {
        try_git(worktree, &["switch", "--track", branch])?;
    }
    Ok(json!({ "ok": true }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::git::testing::{commit_file, repository};
    use std::path::PathBuf;

    /// The names in one of the lists `branches` answers.
    fn names(branches: &Value, list: &str) -> Vec<String> {
        let entries = branches[list].as_array().unwrap();
        entries.iter().map(|entry| entry["name"].as_str().unwrap().to_string()).collect()
    }

    /// The branch a worktree is on.
    fn current(worktree: &Path) -> String {
        try_git(worktree, &["branch", "--show-current"]).unwrap().trim().to_string()
    }

    /// A clone of a repository whose origin has the branches `main` and `feature/login`.
    fn clone(name: &str) -> PathBuf {
        let origin = repository(&format!("{name}-origin"));
        try_git(&origin, &["branch", "feature/login"]).unwrap();
        let parent = origin.parent().unwrap();
        let clone = parent.join(format!("{}-clone", origin.file_name().unwrap().to_str().unwrap()));
        try_git(parent, &["clone", "-q", origin.to_str().unwrap(), clone.to_str().unwrap()]).unwrap();
        clone
    }

    #[test]
    fn lists_local_and_remote_branches_and_who_has_them() {
        let clone = clone("branches-list");
        let other = clone.with_extension("other");
        try_git(&clone, &["worktree", "add", "-q", "-b", "busy", other.to_str().unwrap()]).unwrap();
        let answer = branches(&clone).unwrap();
        let mut local = names(&answer, "local");
        local.sort();
        assert_eq!(local, ["busy", "main"]);
        let mut remote = names(&answer, "remote");
        remote.sort();
        assert_eq!(remote, ["origin/feature/login", "origin/main"]);
        let entries = answer["local"].as_array().unwrap();
        let busy = entries.iter().find(|entry| entry["name"] == "busy").unwrap();
        assert_eq!(busy["current"], false);
        assert_eq!(busy["worktreePath"], other.to_str().unwrap());
        let main = entries.iter().find(|entry| entry["name"] == "main").unwrap();
        assert_eq!(main["current"], true);
        assert_eq!(main["subject"], "First");
        assert_eq!(answer["remote"][0]["worktreePath"], Value::Null);
    }

    #[test]
    fn a_remote_branch_gets_a_local_one_that_tracks_it_and_the_same_one_again() {
        let clone = clone("branches-track");
        switch(&clone, "origin/feature/login", true).unwrap();
        assert_eq!(current(&clone), "feature/login");
        let upstream = try_git(&clone, &["rev-parse", "--abbrev-ref", "feature/login@{upstream}"]).unwrap();
        assert_eq!(upstream.trim(), "origin/feature/login");
        switch(&clone, "main", false).unwrap();
        assert_eq!(current(&clone), "main");
        switch(&clone, "origin/feature/login", true).unwrap();
        assert_eq!(current(&clone), "feature/login");
    }

    #[test]
    fn a_refused_switch_says_why_and_stays_on_the_branch() {
        let directory = repository("branches-refused");
        try_git(&directory, &["switch", "-q", "-c", "other"]).unwrap();
        commit_file(&directory, "a.txt", "other\n", "Other");
        try_git(&directory, &["switch", "-q", "main"]).unwrap();
        std::fs::write(directory.join("a.txt"), "mine\n").unwrap();
        let error = switch(&directory, "other", false).unwrap_err();
        assert!(error.message.contains("would be overwritten"), "{}", error.message);
        assert_eq!(current(&directory), "main");
        assert_eq!(std::fs::read_to_string(directory.join("a.txt")).unwrap(), "mine\n");
    }
}
