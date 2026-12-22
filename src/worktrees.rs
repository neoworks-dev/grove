//! Opening a repository, and listing, making, comparing and removing its worktrees, for the
//! workspace and the worktrees view. A git that fails is a `GitFailed` error with what git said.
//!
//! Commands:
//!
//! - `repository_open { path }` answers `{ info: { path, name, currentBranch, plainFolder }, worktrees }`
//!   for the repository a folder is in, `path` being its root. A folder in no repository is a
//!   `plainFolder`, with itself as its one worktree. What is not a folder is a `NotAFolder` error.
//! - `git_worktrees { repository }` answers the worktrees of the repository with that root.
//! - `git_worktree_create { repository, directory, name, base, branch? }` makes a worktree called
//!   `name` in `directory`, which counts from the repository's root, and answers it. It starts at
//!   the commit `base` names, on a new branch `branch`, or on none without one.
//! - `git_worktree_remove { repository, path, force }` removes a worktree and keeps its branch.
//!   Without `force`, git refuses one with changes that are not committed.
//! - `git_worktree_compare { worktree, base }` answers `{ position, added, removed }`. `position` is
//!   `{ ahead, behind }`, the commits the worktree and the base each have that the other lacks, or
//!   null when there is no such base. The others count the lines that are not committed yet.
//! - `worktree_copy_env { from, to }` copies the `.env` files git does not track from one worktree
//!   to another, leaving those that are there already, and answers the paths it copied.
//!
//! A worktree is `{ id, name, path, branch, isMain, isDetached, locked, dirty, portSlot }`, and a
//! list of them is in git's order.
//!
//! - `id` is the path, `name` its last part.
//! - `branch` is the branch checked out, or the start of the commit's id when there is none.
//! - `isMain` marks the worktree that was opened, which cannot be removed from within.
//! - `dirty` says whether anything in it is not committed, untracked files included.
//! - `portSlot` is always -1. It is part of the type shared with the Electron app.
//!
//! A worktree whose directory is gone stays in git's list until it is pruned. It is left out, since
//! nothing can be done in it.

use std::fs::{self, File};
use std::io::{self, Read};
use std::path::{Component, Path, PathBuf};
use std::thread;

use serde_json::{Value, json};
use svelte_gpui::{CommandError, Commands};

use crate::git::{run_git, string_argument, try_git};

/// How much of a file git looks at before calling it binary.
const BINARY_SNIFF_BYTES: u64 = 8000;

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
    commands
        .command("repository_open", |args| open(Path::new(&string_argument(&args, "path")?)))
        .command("git_worktrees", |args| worktrees(&string_argument(&args, "repository")?))
        .command("git_worktree_create", |args| create(&args))
        .command("git_worktree_remove", |args| {
            let force = args.get("force").and_then(Value::as_bool).unwrap_or(false);
            remove(&string_argument(&args, "repository")?, &string_argument(&args, "path")?, force)
        })
        .command("git_worktree_compare", |args| {
            compare(Path::new(&string_argument(&args, "worktree")?), &string_argument(&args, "base")?)
        })
        .command("worktree_copy_env", |args| {
            copy_env(Path::new(&string_argument(&args, "from")?), Path::new(&string_argument(&args, "to")?))
        })
}

/// The repository a folder is in, as `repository_open` answers it.
fn open(path: &Path) -> Result<Value, CommandError> {
    let Some(root) = run_git(path, &["rev-parse", "--show-toplevel"]) else {
        return open_plain_folder(path);
    };
    let root = root.trim_end_matches('\n');
    let current_branch = match run_git(Path::new(root), &["symbolic-ref", "--short", "HEAD"]) {
        Some(branch) => branch.trim().to_string(),
        None => "HEAD".to_string(),
    };
    let info = json!({ "path": root, "name": name_of(root), "currentBranch": current_branch, "plainFolder": false });
    Ok(json!({ "info": info, "worktrees": worktrees(root)? }))
}

/// A folder outside git as `repository_open` answers it: its own one worktree, on no branch.
fn open_plain_folder(path: &Path) -> Result<Value, CommandError> {
    if !path.is_dir() {
        return Err(CommandError::with_code("NotAFolder", format!("{} is not a folder", path.display())));
    }
    let path = path.display().to_string();
    let info = json!({ "path": path, "name": name_of(&path), "currentBranch": "", "plainFolder": true });
    let mut folder = worktree_json(&Entry { path: path.clone(), ..Entry::default() }, &path, false);
    folder["isDetached"] = json!(false);
    Ok(json!({ "info": info, "worktrees": [folder] }))
}

/// The `git_worktree_create` command.
fn create(args: &Value) -> Result<Value, CommandError> {
    let root = string_argument(args, "repository")?;
    let directory = string_argument(args, "directory")?;
    let name = string_argument(args, "name")?;
    let base = string_argument(args, "base")?;
    let path = without_dots(&Path::new(&root).join(directory).join(name));
    let path_text = path.display().to_string();
    let mut arguments = vec!["worktree", "add"];
    match args.get("branch").and_then(Value::as_str) {
        Some(branch) => arguments.extend(["-b", branch]),
        None => arguments.push("--detach"),
    }
    // The base can come from a file of the repository, so it must not be read as an option.
    arguments.extend(["--", &path_text, &base]);
    try_git(Path::new(&root), &arguments)?;
    // Git lists the path with its links resolved, which the one it was given need not be.
    let real_path = path.canonicalize().unwrap_or(path);
    let list = worktrees(&root)?;
    let created = list.as_array().and_then(|list| {
        list.iter().find(|worktree| worktree["path"].as_str().is_some_and(|listed| Path::new(listed) == real_path))
    });
    match created {
        Some(worktree) => Ok(worktree.clone()),
        None => Err(CommandError::with_code("GitFailed", format!("git made no worktree at {path_text}"))),
    }
}

/// A path with its `.` and `..` parts worked out, without asking whether it exists.
fn without_dots(path: &Path) -> PathBuf {
    let mut plain = PathBuf::new();
    for part in path.components() {
        match part {
            Component::CurDir => {}
            Component::ParentDir => {
                plain.pop();
            }
            other => plain.push(other),
        }
    }
    plain
}

/// Removes a worktree, as `git_worktree_remove` describes.
fn remove(root: &str, path: &str, force: bool) -> Result<Value, CommandError> {
    let mut arguments = vec!["worktree", "remove"];
    if force {
        arguments.push("--force");
    }
    arguments.extend(["--", path]);
    try_git(Path::new(root), &arguments)?;
    Ok(json!({ "ok": true }))
}

/// How far a worktree is from a base and what it changes, as `git_worktree_compare` answers it.
fn compare(worktree: &Path, base: &str) -> Result<Value, CommandError> {
    let range = format!("{base}...HEAD");
    let counts = run_git(worktree, &["rev-list", "--left-right", "--count", "--end-of-options", &range]);
    let position = counts.and_then(|counts| parse_position(&counts)).unwrap_or(Value::Null);
    // Before the first commit there is no HEAD to compare with, only untracked files.
    let tracked = run_git(worktree, &["diff", "HEAD", "--numstat"]).unwrap_or_default();
    let (mut added, removed) = parse_line_counts(&tracked);
    let untracked = try_git(worktree, &["ls-files", "--others", "--exclude-standard", "-z"])?;
    for path in untracked.split('\0').filter(|path| !path.is_empty()) {
        // A file that cannot be read has no lines to count.
        added += count_lines(&worktree.join(path)).unwrap_or(0);
    }
    Ok(json!({ "position": position, "added": added, "removed": removed }))
}

/// The two numbers `git rev-list --left-right --count base...HEAD` prints: what the base has alone, and HEAD.
fn parse_position(counts: &str) -> Option<Value> {
    let (behind, ahead) = counts.trim().split_once('\t')?;
    let ahead: u64 = ahead.parse().ok()?;
    let behind: u64 = behind.parse().ok()?;
    Some(json!({ "ahead": ahead, "behind": behind }))
}

/// The added and the removed lines in the output of `git diff --numstat`. A binary file has `-` for both, and counts as none.
fn parse_line_counts(output: &str) -> (usize, usize) {
    let mut added = 0;
    let mut removed = 0;
    for line in output.lines() {
        let mut fields = line.split('\t').map(|field| field.parse::<usize>().unwrap_or(0));
        added += fields.next().unwrap_or(0);
        removed += fields.next().unwrap_or(0);
    }
    (added, removed)
}

/// How many lines a text file has; a binary one, going by a NUL near its start as git does, has none.
fn count_lines(path: &Path) -> io::Result<usize> {
    let mut file = File::open(path)?;
    let mut content = Vec::new();
    file.by_ref().take(BINARY_SNIFF_BYTES).read_to_end(&mut content)?;
    if content.contains(&0) {
        return Ok(0);
    }
    file.read_to_end(&mut content)?;
    let line_breaks = content.iter().filter(|byte| **byte == b'\n').count();
    let has_open_last_line = content.last().is_some_and(|byte| *byte != b'\n');
    Ok(line_breaks + usize::from(has_open_last_line))
}

/// Copies untracked env files, as `worktree_copy_env` describes.
fn copy_env(from: &Path, to: &Path) -> Result<Value, CommandError> {
    let mut copied = Vec::new();
    for file in untracked_env_files(from)? {
        let target = to.join(&file);
        if target.exists() {
            continue;
        }
        copy_file(&from.join(&file), &target)
            .map_err(|error| CommandError::with_code("CopyFailed", format!("could not copy {file}: {error}")))?;
        copied.push(file);
    }
    Ok(json!(copied))
}

/// Copies a file, making the directories above the copy.
fn copy_file(source: &Path, target: &Path) -> io::Result<()> {
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent)?;
    }
    fs::copy(source, target)?;
    Ok(())
}

/// The `.env` and `.env.*` files of a worktree that git does not track, ignored or not. Git gives an
/// ignored directory such as `node_modules` as one entry, so what is in it is not looked at.
fn untracked_env_files(worktree: &Path) -> Result<Vec<String>, CommandError> {
    let ignored = try_git(worktree, &["ls-files", "--others", "--ignored", "--exclude-standard", "--directory", "-z"])?;
    let untracked = try_git(worktree, &["ls-files", "--others", "--exclude-standard", "-z"])?;
    let mut files: Vec<String> =
        ignored.split('\0').chain(untracked.split('\0')).filter(|path| is_env_file(path)).map(str::to_string).collect();
    files.sort();
    files.dedup();
    Ok(files)
}

/// Whether a path names an env file: `.env`, or `.env.` and anything.
fn is_env_file(path: &str) -> bool {
    let name = path.rsplit('/').next().unwrap_or(path);
    name == ".env" || name.starts_with(".env.")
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

/// The last part of a path, or all of it for the root of the file system.
fn name_of(path: &str) -> String {
    match Path::new(path).file_name() {
        Some(name) => name.to_string_lossy().into_owned(),
        None => path.to_string(),
    }
}

/// A worktree as the UI reads it.
fn worktree_json(entry: &Entry, root: &str, dirty: bool) -> Value {
    let branch = match &entry.branch {
        Some(branch) => branch.clone(),
        None => entry.head.chars().take(SHORT_ID_LENGTH).collect(),
    };
    json!({
        "id": entry.path,
        "name": name_of(&entry.path),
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
    use crate::git::testing::{commit_file, repository};

    /// Creates a worktree beside a repository, on a new branch of its name.
    fn create_beside(root: &Path, name: &str, base: &str) -> Result<Value, CommandError> {
        let directory = format!("../{}-worktrees", root.file_name().unwrap().to_str().unwrap());
        create(&json!({ "repository": root, "directory": directory, "name": name, "base": base, "branch": name }))
    }

    #[test]
    fn a_folder_inside_a_repository_opens_the_repository() {
        let root = repository("open");
        fs::create_dir_all(root.join("src/deep")).unwrap();
        let opened = open(&root.join("src/deep")).unwrap();
        assert_eq!(opened["info"]["path"], root.to_str().unwrap());
        assert_eq!(opened["info"]["name"], root.file_name().unwrap().to_str().unwrap());
        assert_eq!(opened["info"]["currentBranch"], "main");
        assert_eq!(opened["info"]["plainFolder"], false);
        assert_eq!(opened["worktrees"].as_array().unwrap().len(), 1);
    }

    #[test]
    fn a_folder_outside_git_opens_as_its_own_worktree_and_a_file_does_not_open() {
        let folder = std::env::temp_dir().join(format!("grove-native-plain-{}", std::process::id()));
        fs::create_dir_all(&folder).unwrap();
        fs::write(folder.join("a.txt"), "x").unwrap();
        let opened = open(&folder).unwrap();
        assert_eq!(opened["info"]["plainFolder"], true);
        assert_eq!(opened["worktrees"][0]["path"], folder.to_str().unwrap());
        assert_eq!(opened["worktrees"][0]["branch"], "");
        assert_eq!(opened["worktrees"][0]["isDetached"], false);
        assert_eq!(open(&folder.join("a.txt")).unwrap_err().code.as_deref(), Some("NotAFolder"));
        assert_eq!(open(&folder.join("gone")).unwrap_err().code.as_deref(), Some("NotAFolder"));
    }

    #[test]
    fn a_worktree_is_made_on_a_new_branch_and_removed_without_it() {
        let root = repository("create");
        let root_text = root.to_str().unwrap();
        let created = create_beside(&root, "feature/login", "main").unwrap();
        assert_eq!(created["name"], "login");
        assert_eq!(created["branch"], "feature/login");
        let path = created["path"].as_str().unwrap();
        assert!(!path.contains(".."), "{path}");
        assert!(Path::new(path).join("a.txt").exists());
        let error = create_beside(&root, "feature/login", "main").unwrap_err();
        assert!(error.message.contains("already exists"), "{}", error.message);
        fs::write(Path::new(path).join("new.txt"), "x").unwrap();
        assert!(remove(root_text, path, false).is_err());
        assert!(Path::new(path).exists());
        remove(root_text, path, true).unwrap();
        assert!(!Path::new(path).exists());
        assert!(run_git(&root, &["rev-parse", "--verify", "feature/login"]).is_some());
    }

    #[test]
    fn without_a_branch_a_worktree_is_on_the_commit_alone() {
        let root = repository("create-detached");
        let arguments = json!({ "repository": root, "directory": ".worktrees", "name": "pr-1", "base": "HEAD" });
        let created = create(&arguments).unwrap();
        assert_eq!(created["isDetached"], true);
        assert_eq!(created["path"], root.join(".worktrees/pr-1").to_str().unwrap());
    }

    #[test]
    fn comparing_counts_commits_both_ways_and_lines_that_are_not_committed() {
        let root = repository("compare");
        let created = create_beside(&root, "feature", "main").unwrap();
        let feature = Path::new(created["path"].as_str().unwrap());
        commit_file(feature, "b.txt", "b\n", "One");
        commit_file(feature, "b.txt", "bb\n", "Two");
        commit_file(&root, "c.txt", "c\n", "Three");
        assert_eq!(
            compare(feature, "main").unwrap(),
            json!({ "position": { "ahead": 2, "behind": 1 }, "added": 0, "removed": 0 })
        );
        fs::write(feature.join("a.txt"), "one\nthree\n").unwrap();
        fs::write(feature.join("new.txt"), "1\n2\n3").unwrap();
        fs::write(feature.join("binary"), [b'\n', 0, b'\n']).unwrap();
        assert_eq!(
            compare(feature, "nowhere").unwrap(),
            json!({ "position": null, "added": 3, "removed": 1 })
        );
    }

    #[test]
    fn env_files_git_does_not_track_are_copied_unless_they_are_there() {
        let root = repository("env");
        commit_file(&root, ".gitignore", ".env\nnode_modules\n", "Ignore");
        commit_file(&root, ".env.example", "SECRET=\n", "Example");
        let created = create_beside(&root, "feature", "main").unwrap();
        let feature = Path::new(created["path"].as_str().unwrap());
        for (path, text) in [
            (".env", "SECRET=1"),
            (".env.local", "LOCAL=1"),
            ("apps/web/.env", "WEB=1"),
            ("node_modules/pkg/.env", "NOT_OURS=1"),
            (".envrc", "use nix"),
        ] {
            fs::create_dir_all(root.join(path).parent().unwrap()).unwrap();
            fs::write(root.join(path), text).unwrap();
        }
        fs::write(feature.join(".env.local"), "MINE=1").unwrap();
        assert_eq!(copy_env(&root, feature).unwrap(), json!([".env", "apps/web/.env"]));
        assert_eq!(fs::read_to_string(feature.join("apps/web/.env")).unwrap(), "WEB=1");
        assert_eq!(fs::read_to_string(feature.join(".env.local")).unwrap(), "MINE=1");
        assert!(!feature.join("node_modules").exists());
    }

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
