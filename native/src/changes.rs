//! What the explorer and the Git changes view ask git about a whole worktree: which files are
//! changed, and staging, unstaging and committing them. Hunks and single files are `diff.rs`'s.
//!
//! Every command takes `worktree`, the absolute path of the worktree's root, and file paths are
//! relative to it. A git that fails is a `GitFailed` error with what git said.
//!
//! Commands:
//!
//! - `git_changed_files { worktree }` answers a list of `{ path, oldPath?, changeType, staged }`:
//!   the staged files, then the unstaged ones, then the untracked ones. A `changeType` is `added`,
//!   `modified`, `deleted`, `renamed` or `untracked`, and `oldPath` is where a renamed file was.
//! - `git_stage { worktree, paths }` stages files, and `git_unstage { worktree, paths }` takes them
//!   out of the index again, leaving the working tree as it is.
//! - `git_commit { worktree, message }` commits what is staged and answers git's summary.

use std::path::Path;
use std::process::{Command, Stdio};

use serde_json::{Value, json};
use svelte_gpui::{CommandError, Commands};

/// Registers the commands over a worktree's changes.
pub fn register(commands: Commands) -> Commands {
    commands
        .command("git_changed_files", |args| changed_files(Path::new(&string_argument(&args, "worktree")?)))
        .command("git_stage", |args| {
            stage(Path::new(&string_argument(&args, "worktree")?), &paths_argument(&args)?)
        })
        .command("git_unstage", |args| {
            unstage(Path::new(&string_argument(&args, "worktree")?), &paths_argument(&args)?)
        })
        .command("git_commit", |args| {
            commit(Path::new(&string_argument(&args, "worktree")?), &string_argument(&args, "message")?)
        })
}

/// A command argument that must be a string.
fn string_argument(args: &Value, name: &str) -> Result<String, CommandError> {
    match args.get(name).and_then(Value::as_str) {
        Some(text) => Ok(text.to_string()),
        None => Err(CommandError::with_code("InvalidArguments", format!("this command takes a string {name}"))),
    }
}

/// The `paths` argument: a list of strings.
fn paths_argument(args: &Value) -> Result<Vec<String>, CommandError> {
    let invalid = || CommandError::with_code("InvalidArguments", "this command takes a list of paths");
    let entries = args.get("paths").and_then(Value::as_array).ok_or_else(invalid)?;
    entries.iter().map(|entry| entry.as_str().map(str::to_string).ok_or_else(invalid)).collect()
}

/// The files that differ between HEAD, the index and the working tree, as `git_changed_files` answers them.
fn changed_files(worktree: &Path) -> Result<Value, CommandError> {
    let staged = git(worktree, &["diff", "--staged", "--name-status", "-z"])?;
    let unstaged = git(worktree, &["diff", "--name-status", "-z"])?;
    let untracked = git(worktree, &["ls-files", "--others", "--exclude-standard", "-z"])?;
    let mut files = parse_name_status(&staged, true);
    files.extend(parse_name_status(&unstaged, false));
    for path in untracked.split('\0').filter(|path| !path.is_empty()) {
        files.push(json!({ "path": path, "changeType": "untracked", "staged": false }));
    }
    Ok(Value::Array(files))
}

/// The files in the output of `git diff --name-status -z`: a status, then a path, each ended by a
/// NUL. A rename and a copy have two paths, the old one first.
fn parse_name_status(output: &str, staged: bool) -> Vec<Value> {
    let mut fields = output.split('\0').filter(|field| !field.is_empty());
    let mut files = Vec::new();
    while let (Some(status), Some(path)) = (fields.next(), fields.next()) {
        let two_paths = status.starts_with('R') || status.starts_with('C');
        if !two_paths {
            files.push(json!({ "path": path, "changeType": change_type(status), "staged": staged }));
            continue;
        }
        let Some(new_path) = fields.next() else {
            break;
        };
        let mut file = json!({ "path": new_path, "changeType": change_type(status), "staged": staged });
        if status.starts_with('R') {
            file["oldPath"] = json!(path);
        }
        files.push(file);
    }
    files
}

/// What happened to a file, from the letter git gives it. A copy is a new file.
fn change_type(status: &str) -> &'static str {
    match status.chars().next() {
        Some('A' | 'C') => "added",
        Some('D') => "deleted",
        Some('R') => "renamed",
        _ => "modified",
    }
}

/// Puts files into the index as they are in the working tree, deletions included.
fn stage(worktree: &Path, paths: &[String]) -> Result<Value, CommandError> {
    git_on_paths(worktree, &["add"], paths)
}

/// Puts files back in the index as HEAD has them. `reset` does that before the first commit too,
/// when there is no HEAD for `restore --staged` to read.
fn unstage(worktree: &Path, paths: &[String]) -> Result<Value, CommandError> {
    git_on_paths(worktree, &["reset", "--quiet"], paths)
}

/// Runs a git command on files. No files is nothing to do, where git would take it as all of them.
fn git_on_paths(worktree: &Path, command: &[&str], paths: &[String]) -> Result<Value, CommandError> {
    if !paths.is_empty() {
        // Without this a file called `[id].ts` is a pattern that also matches `i.ts` and `d.ts`.
        let mut arguments = vec!["--literal-pathspecs"];
        arguments.extend(command);
        arguments.push("--");
        arguments.extend(paths.iter().map(String::as_str));
        git(worktree, &arguments)?;
    }
    Ok(json!({ "ok": true }))
}

/// Commits what is staged, running the repository's hooks, and answers git's summary.
fn commit(worktree: &Path, message: &str) -> Result<Value, CommandError> {
    let summary = git(worktree, &["commit", "-m", message])?;
    Ok(json!(summary.trim()))
}

/// Runs git in a worktree and gives what it printed, or fails with what it said.
fn git(worktree: &Path, args: &[&str]) -> Result<String, CommandError> {
    let output = Command::new("git")
        .arg("-C")
        .arg(worktree)
        .args(args)
        .stdin(Stdio::null())
        .output()
        .map_err(|error| CommandError::with_code("GitFailed", format!("could not run git: {error}")))?;
    let printed = String::from_utf8_lossy(&output.stdout).into_owned();
    if output.status.success() {
        return Ok(printed);
    }
    let mut message = String::from_utf8_lossy(&output.stderr).trim().to_string();
    if message.is_empty() {
        // `git commit` with nothing staged explains itself on stdout.
        message = printed.trim().to_string();
    }
    Err(CommandError::with_code("GitFailed", message))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::path::PathBuf;

    /// An empty repository in a directory of its own.
    fn empty_repository(name: &str) -> PathBuf {
        let directory = std::env::temp_dir().join(format!("grove-native-changes-{}-{name}", std::process::id()));
        fs::create_dir_all(&directory).unwrap();
        git(&directory, &["init", "-q"]).unwrap();
        git(&directory, &["config", "user.name", "Ada"]).unwrap();
        git(&directory, &["config", "user.email", "ada@example.com"]).unwrap();
        git(&directory, &["config", "commit.gpgsign", "false"]).unwrap();
        directory
    }

    /// A repository whose one commit has the named files, each with its name as the content.
    fn repository(name: &str, files: &[&str]) -> PathBuf {
        let directory = empty_repository(name);
        for file in files {
            fs::write(directory.join(file), format!("{file}\n")).unwrap();
        }
        stage(&directory, &paths(files)).unwrap();
        commit(&directory, "First").unwrap();
        directory
    }

    /// Names as the owned strings the commands take.
    fn paths(names: &[&str]) -> Vec<String> {
        names.iter().map(|name| name.to_string()).collect()
    }

    /// The changed files, each as `staged modified a.txt` or `unstaged untracked b.txt`.
    fn described(directory: &Path) -> Vec<String> {
        let files = changed_files(directory).unwrap();
        let describe = |file: &Value| {
            let list = if file["staged"] == true { "staged" } else { "unstaged" };
            format!("{list} {} {}", file["changeType"].as_str().unwrap(), file["path"].as_str().unwrap())
        };
        files.as_array().unwrap().iter().map(describe).collect()
    }

    #[test]
    fn lists_staged_then_unstaged_then_untracked_files() {
        let directory = repository("list", &["a.txt", "b.txt", "gone.txt"]);
        fs::write(directory.join("a.txt"), "staged\n").unwrap();
        stage(&directory, &paths(&["a.txt"])).unwrap();
        fs::write(directory.join("a.txt"), "and changed again\n").unwrap();
        fs::remove_file(directory.join("gone.txt")).unwrap();
        fs::write(directory.join("höhe neu.txt"), "x\n").unwrap();
        assert_eq!(
            described(&directory),
            [
                "staged modified a.txt",
                "unstaged modified a.txt",
                "unstaged deleted gone.txt",
                "unstaged untracked höhe neu.txt",
            ]
        );
    }

    #[test]
    fn a_renamed_file_says_where_it_was() {
        let directory = repository("rename", &["old.txt"]);
        fs::rename(directory.join("old.txt"), directory.join("new.txt")).unwrap();
        stage(&directory, &paths(&["old.txt", "new.txt"])).unwrap();
        assert_eq!(
            changed_files(&directory).unwrap(),
            json!([{ "path": "new.txt", "oldPath": "old.txt", "changeType": "renamed", "staged": true }])
        );
    }

    #[test]
    fn a_copy_is_an_added_file_and_the_files_after_it_are_read_right() {
        let files = parse_name_status("C100\0a.txt\0copy.txt\0D\0b.txt\0", true);
        assert_eq!(files[0], json!({ "path": "copy.txt", "changeType": "added", "staged": true }));
        assert_eq!(files[1], json!({ "path": "b.txt", "changeType": "deleted", "staged": true }));
    }

    #[test]
    fn unstaging_keeps_the_change_in_the_working_tree() {
        let directory = repository("unstage", &["a.txt"]);
        fs::write(directory.join("a.txt"), "changed\n").unwrap();
        stage(&directory, &paths(&["a.txt"])).unwrap();
        unstage(&directory, &paths(&["a.txt"])).unwrap();
        assert_eq!(described(&directory), ["unstaged modified a.txt"]);
        assert_eq!(fs::read_to_string(directory.join("a.txt")).unwrap(), "changed\n");
    }

    #[test]
    fn a_file_can_be_unstaged_before_the_first_commit() {
        let directory = empty_repository("unborn");
        fs::write(directory.join("a.txt"), "x\n").unwrap();
        stage(&directory, &paths(&["a.txt"])).unwrap();
        assert_eq!(described(&directory), ["staged added a.txt"]);
        unstage(&directory, &paths(&["a.txt"])).unwrap();
        assert_eq!(described(&directory), ["unstaged untracked a.txt"]);
    }

    #[test]
    fn a_name_with_brackets_is_a_file_and_not_a_pattern() {
        let directory = repository("literal", &["[id].ts", "i.ts"]);
        fs::write(directory.join("[id].ts"), "changed\n").unwrap();
        fs::write(directory.join("i.ts"), "changed\n").unwrap();
        stage(&directory, &paths(&["[id].ts"])).unwrap();
        assert_eq!(described(&directory), ["staged modified [id].ts", "unstaged modified i.ts"]);
    }

    #[test]
    fn no_paths_leaves_the_index_alone() {
        let directory = repository("none", &["a.txt"]);
        fs::write(directory.join("a.txt"), "changed\n").unwrap();
        stage(&directory, &paths(&["a.txt"])).unwrap();
        unstage(&directory, &[]).unwrap();
        assert_eq!(described(&directory), ["staged modified a.txt"]);
    }

    #[test]
    fn a_commit_takes_what_is_staged_and_fails_with_what_git_says() {
        let directory = repository("commit", &["a.txt", "b.txt"]);
        fs::write(directory.join("a.txt"), "changed\n").unwrap();
        fs::write(directory.join("b.txt"), "changed\n").unwrap();
        stage(&directory, &paths(&["a.txt"])).unwrap();
        let summary = commit(&directory, "Change a\n\nWith a body").unwrap();
        assert!(summary.as_str().unwrap().contains("Change a"));
        assert_eq!(git(&directory, &["log", "-1", "--format=%B"]).unwrap().trim(), "Change a\n\nWith a body");
        assert_eq!(described(&directory), ["unstaged modified b.txt"]);
        let error = commit(&directory, "Nothing").unwrap_err();
        assert_eq!(error.code.as_deref(), Some("GitFailed"));
        assert!(error.message.contains("no changes added to commit"), "{}", error.message);
    }

    #[test]
    fn a_folder_outside_git_is_an_error() {
        let outside = std::env::temp_dir().join(format!("grove-native-changes-outside-{}", std::process::id()));
        fs::create_dir_all(&outside).unwrap();
        assert_eq!(changed_files(&outside).unwrap_err().code.as_deref(), Some("GitFailed"));
    }
}
