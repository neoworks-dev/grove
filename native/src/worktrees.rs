//! The worktrees of a repository, for the workspace.
//!
//! `git_worktrees { repository }` takes the root of the opened repository and answers a list of
//! `{ id, name, path, branch, isMain, isDetached, locked, dirty, portSlot }`, in git's order.
//!
//! - `id` is the path, `name` its last part.
//! - `branch` is the branch checked out, or the start of the commit's id when there is none.
//! - `isMain` marks the worktree that was opened, which cannot be removed from within.
//! - `dirty` says whether anything in it is not committed, untracked files included.
//! - `portSlot` is always -1. It is part of the type shared with the Electron app.
//!
//! A worktree whose directory is gone stays in git's list until it is pruned. It is left out, since
//! nothing can be done in it.

use std::path::Path;
use std::thread;

use serde_json::{Value, json};
use svelte_gpui::{CommandError, Commands};

use crate::git::{string_argument, try_git};

/// How many characters of a commit's id stand for a worktree that is on no branch.
const SHORT_ID_LENGTH: usize = 8;

/// A worktree as `git worktree list --porcelain` describes it.
#[derive(Debug, Default, PartialEq, Eq)]
struct Entry {
    path: String,
    head: String,
    branch: Option<String>,
    bare: bool,
    locked: bool,
}

/// Registers the worktree commands.
pub fn register(commands: Commands) -> Commands {
    commands.command("git_worktrees", |args| worktrees(&string_argument(&args, "repository")?))
}

/// The worktrees of the repository at `root`, as `git_worktrees` answers them.
fn worktrees(root: &str) -> Result<Value, CommandError> {
    let output = try_git(Path::new(root), &["worktree", "list", "--porcelain"])?;
    let entries: Vec<Entry> =
        parse_worktrees(&output).into_iter().filter(|entry| !entry.bare && Path::new(&entry.path).exists()).collect();
    // Reading the state of a large worktree takes a moment, so they are all read at once.
    let states: Vec<Result<bool, CommandError>> = thread::scope(|scope| {
        let readers: Vec<_> = entries.iter().map(|entry| scope.spawn(|| is_dirty(&entry.path))).collect();
        readers.into_iter().map(|reader| reader.join().expect("reading a worktree does not panic")).collect()
    });
    let mut list = Vec::new();
    for (entry, dirty) in entries.iter().zip(states) {
        list.push(worktree_json(entry, root, dirty?));
    }
    Ok(Value::Array(list))
}

/// Whether a worktree has anything that is not committed.
fn is_dirty(path: &str) -> Result<bool, CommandError> {
    Ok(!try_git(Path::new(path), &["status", "--porcelain"])?.is_empty())
}

/// The worktrees in the output of `git worktree list --porcelain`: a line per fact, starting with
/// the path, and an empty line after each worktree.
fn parse_worktrees(output: &str) -> Vec<Entry> {
    let mut entries: Vec<Entry> = Vec::new();
    for line in output.lines() {
        if let Some(path) = line.strip_prefix("worktree ") {
            entries.push(Entry { path: path.to_string(), ..Entry::default() });
            continue;
        }
        let Some(entry) = entries.last_mut() else {
            continue;
        };
        if let Some(head) = line.strip_prefix("HEAD ") {
            entry.head = head.to_string();
        } else if let Some(reference) = line.strip_prefix("branch ") {
            entry.branch = Some(reference.strip_prefix("refs/heads/").unwrap_or(reference).to_string());
        } else if line == "bare" {
            entry.bare = true;
        } else if line == "locked" || line.starts_with("locked ") {
            entry.locked = true;
        }
    }
    entries
}

/// A worktree as the UI reads it.
fn worktree_json(entry: &Entry, root: &str, dirty: bool) -> Value {
    let name = match Path::new(&entry.path).file_name() {
        Some(name) => name.to_string_lossy().into_owned(),
        None => entry.path.clone(),
    };
    let branch = match &entry.branch {
        Some(branch) => branch.clone(),
        None => entry.head.chars().take(SHORT_ID_LENGTH).collect(),
    };
    json!({
        "id": entry.path,
        "name": name,
        "path": entry.path,
        "branch": branch,
        "isMain": entry.path == root,
        "isDetached": entry.branch.is_none(),
        "locked": entry.locked,
        "dirty": dirty,
        "portSlot": -1,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::git::testing::repository;

    #[test]
    fn lists_every_worktree_with_its_branch_and_whether_it_is_dirty() {
        let root = repository("worktrees-list");
        let feature = root.with_extension("feature");
        let detached = root.with_extension("detached");
        let feature_path = feature.to_str().unwrap();
        let detached_path = detached.to_str().unwrap();
        try_git(&root, &["worktree", "add", "-q", "-b", "feature/login", feature_path]).unwrap();
        try_git(&root, &["worktree", "add", "-q", "--detach", detached_path]).unwrap();
        try_git(&root, &["worktree", "lock", "--reason", "in use", detached_path]).unwrap();
        std::fs::write(feature.join("new.txt"), "x\n").unwrap();
        let list = worktrees(root.to_str().unwrap()).unwrap();
        let head = try_git(&root, &["rev-parse", "HEAD"]).unwrap();
        assert_eq!(list.as_array().unwrap().len(), 3);
        assert_eq!(list[0]["path"], root.to_str().unwrap());
        assert_eq!(list[0]["branch"], "main");
        assert_eq!(list[0]["isMain"], true);
        assert_eq!(list[0]["dirty"], false);
        // After the main one, git lists them by path.
        assert_eq!(list[1]["id"], detached_path);
        assert_eq!(list[1]["branch"], head[..SHORT_ID_LENGTH]);
        assert_eq!(list[1]["isDetached"], true);
        assert_eq!(list[1]["locked"], true);
        assert_eq!(list[2]["id"], feature_path);
        assert_eq!(list[2]["name"], feature.file_name().unwrap().to_str().unwrap());
        assert_eq!(list[2]["branch"], "feature/login");
        assert_eq!(list[2]["isMain"], false);
        assert_eq!(list[2]["dirty"], true);
    }

    #[test]
    fn a_worktree_whose_directory_is_gone_is_left_out() {
        let root = repository("worktrees-gone");
        let gone = root.with_extension("gone");
        try_git(&root, &["worktree", "add", "-q", "-b", "gone", gone.to_str().unwrap()]).unwrap();
        std::fs::remove_dir_all(&gone).unwrap();
        let list = worktrees(root.to_str().unwrap()).unwrap();
        assert_eq!(list.as_array().unwrap().len(), 1);
    }

    #[test]
    fn a_repository_without_a_commit_is_on_its_branch_all_the_same() {
        let entries = parse_worktrees("worktree /work/new\nHEAD 0000\nbranch refs/heads/main\n\nworktree /work/bare\nbare\n");
        assert_eq!(entries[0].branch.as_deref(), Some("main"));
        assert!(!entries[0].bare);
        assert!(entries[1].bare);
    }
}
