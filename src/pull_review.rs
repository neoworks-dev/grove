//! What reviewing a branch against its base asks git: the commit the branch left the base at, the
//! files that differ from it, and what came in since a review was finished. A pull request is
//! reviewed the way GitHub shows it, against the merge base. The tip of the base branch would fold
//! in everything that landed there after the branch was made.
//!
//! Every command takes `worktree`, the absolute path of the worktree's root. A git that fails is a
//! `GitFailed` error with what git said.
//!
//! Commands:
//!
//! - `review_merge_base { worktree, base, fetch }` answers `{ commit, ref }`: where HEAD left the
//!   branch `base`, and the ref that was used to find it. The remotes' copies are tried first, since
//!   a local one may be behind, and `fetch` brings them up to date before. When no ref of that name
//!   shares history with HEAD it is a `NoMergeBase` error.
//! - `review_files { worktree, commit }` answers a list of `{ path, oldPath?, changeType, blob }`,
//!   the files that differ between a commit and the working tree, with the untracked ones last.
//!   `blob` names the content: git's hash of it, `deleted` for a file that is gone, or `unreadable`
//!   for what git cannot read, such as the folder of a submodule.
//! - `review_head { worktree }` answers the id of the commit that is checked out.
//! - `review_commits_since { worktree, commit, tip?, pull? }` answers `{ known, commits }`: how many
//!   commits `tip`, or HEAD, has that `commit` does not. `known` is false when one of them is not in
//!   the repository. A `tip` that is not there yet is fetched as the head of pull request `pull`.
//! - `review_keep_commit { worktree, name, commit }` keeps a commit under a ref of Grove's own, so
//!   it survives a force-push and the garbage collection after it.

use std::path::Path;

use serde_json::{Value, json};
use svelte_gpui::{CommandError, Commands};

use crate::changes::parse_name_status;
use crate::git::{is_commit_id, run_git, string_argument, try_git};

/// How many files one `git hash-object` is asked about, which keeps its command line short.
const HASH_CHUNK: usize = 100;

/// Registers the review commands.
pub fn register(commands: Commands) -> Commands {
    commands
        .command("review_merge_base", |args| {
            let fetch = args.get("fetch").and_then(Value::as_bool).unwrap_or(false);
            merge_base(Path::new(&string_argument(&args, "worktree")?), &branch_argument(&args, "base")?, fetch)
        })
        .command("review_files", |args| {
            files_since(Path::new(&string_argument(&args, "worktree")?), &commit_argument(&args, "commit")?)
        })
        .command("review_head", |args| {
            let head = try_git(Path::new(&string_argument(&args, "worktree")?), &["rev-parse", "HEAD"])?;
            Ok::<_, CommandError>(json!(head.trim()))
        })
        .command("review_commits_since", |args| {
            let tip = match args.get("tip").and_then(Value::as_str) {
                Some(_) => Some(commit_argument(&args, "tip")?),
                None => None,
            };
            let worktree = string_argument(&args, "worktree")?;
            let pull = args.get("pull").and_then(Value::as_u64);
            commits_since(Path::new(&worktree), &commit_argument(&args, "commit")?, tip.as_deref(), pull)
        })
        .command("review_keep_commit", |args| {
            let worktree = string_argument(&args, "worktree")?;
            keep_commit(Path::new(&worktree), &string_argument(&args, "name")?, &commit_argument(&args, "commit")?)
        })
}

/// An argument that must be a commit's id, since it ends up on git's command line.
fn commit_argument(args: &Value, name: &str) -> Result<String, CommandError> {
    let commit = string_argument(args, name)?;
    if is_commit_id(&commit) {
        return Ok(commit);
    }
    Err(CommandError::with_code("InvalidArguments", format!("{name} is a commit id, not {commit:?}")))
}

/// An argument that must be a branch's name. None starts with a dash, which git would read as an option.
fn branch_argument(args: &Value, name: &str) -> Result<String, CommandError> {
    let branch = string_argument(args, name)?;
    if branch.is_empty() || branch.starts_with('-') {
        return Err(CommandError::with_code("InvalidArguments", format!("{name} is a branch, not {branch:?}")));
    }
    Ok(branch)
}

/// The remotes a branch or a pull request is looked for on, `origin` first.
fn remotes(worktree: &Path) -> Vec<String> {
    let mut names: Vec<String> =
        run_git(worktree, &["remote"]).unwrap_or_default().lines().map(str::to_string).collect();
    names.sort_by_key(|name| name != "origin");
    names
}

/// Fetches a ref from the first remote that has it. Failing to is not worth stopping for: what is
/// in the repository already is used then.
fn fetch_from_any(worktree: &Path, remotes: &[String], reference: &str) {
    for remote in remotes {
        if run_git(worktree, &["fetch", "--quiet", "--", remote, reference]).is_some() {
            return;
        }
    }
}

/// Where HEAD left a branch, as `review_merge_base` answers it.
fn merge_base(worktree: &Path, base: &str, fetch: bool) -> Result<Value, CommandError> {
    let remotes = remotes(worktree);
    if fetch {
        fetch_from_any(worktree, &remotes, base);
    }
    let mut candidates: Vec<String> = remotes.iter().map(|remote| format!("{remote}/{base}")).collect();
    candidates.push(base.to_string());
    for reference in candidates {
        let commit = run_git(worktree, &["merge-base", "HEAD", &reference]).unwrap_or_default();
        if !commit.trim().is_empty() {
            return Ok(json!({ "commit": commit.trim(), "ref": reference }));
        }
    }
    Err(CommandError::with_code("NoMergeBase", format!("Could not find where this branch left {base}.")))
}

/// The files that differ from a commit, as `review_files` answers them. Staged and unstaged changes
/// are not told apart, since a review reads the files as they are.
fn files_since(worktree: &Path, commit: &str) -> Result<Value, CommandError> {
    let tracked = try_git(worktree, &["diff", "-M", "--name-status", "-z", commit, "--"])?;
    let untracked = try_git(worktree, &["ls-files", "--others", "--exclude-standard", "-z"])?;
    let mut files = parse_name_status(&tracked);
    for path in untracked.split('\0').filter(|path| !path.is_empty()) {
        files.push(json!({ "path": path, "changeType": "untracked" }));
    }
    for file in files.iter_mut().filter(|file| file["changeType"] == "deleted") {
        file["blob"] = json!("deleted");
    }
    let mut present: Vec<&mut Value> = files.iter_mut().filter(|file| file["changeType"] != "deleted").collect();
    for chunk in present.chunks_mut(HASH_CHUNK) {
        let paths: Vec<String> = chunk.iter().map(|file| file["path"].as_str().unwrap_or("").to_string()).collect();
        for (file, hash) in chunk.iter_mut().zip(hash_files(worktree, &paths)) {
            file["blob"] = json!(hash);
        }
    }
    Ok(Value::Array(files))
}

/// Git's hash of each file's content, in order, with `unreadable` for one git cannot read.
fn hash_files(worktree: &Path, paths: &[String]) -> Vec<String> {
    let mut arguments = vec!["hash-object", "--"];
    arguments.extend(paths.iter().map(String::as_str));
    let hashes: Vec<String> =
        run_git(worktree, &arguments).unwrap_or_default().lines().map(str::to_string).collect();
    if hashes.len() == paths.len() {
        return hashes;
    }
    // One of them cannot be read, which ends the whole command, so each is asked about alone.
    let hash_one = |path: &String| match run_git(worktree, &["hash-object", "--", path]) {
        Some(hash) => hash.trim().to_string(),
        None => "unreadable".to_string(),
    };
    paths.iter().map(hash_one).collect()
}

/// How many commits came in after one, as `review_commits_since` answers it.
fn commits_since(worktree: &Path, commit: &str, tip: Option<&str>, pull: Option<u64>) -> Result<Value, CommandError> {
    if let (Some(tip), Some(pull)) = (tip, pull) {
        if !has_commit(worktree, tip) {
            fetch_from_any(worktree, &remotes(worktree), &format!("pull/{pull}/head"));
        }
    }
    let tip = tip.unwrap_or("HEAD");
    if !has_commit(worktree, commit) || !has_commit(worktree, tip) {
        return Ok(json!({ "known": false, "commits": 0 }));
    }
    let counted = try_git(worktree, &["rev-list", "--count", &format!("{commit}..{tip}")])?;
    Ok(json!({ "known": true, "commits": counted.trim().parse::<u64>().unwrap_or(0) }))
}

/// Whether the repository has a commit.
fn has_commit(worktree: &Path, commit: &str) -> bool {
    run_git(worktree, &["cat-file", "-e", &format!("{commit}^{{commit}}")]).is_some()
}

/// Keeps a commit reachable, as `review_keep_commit` describes. The name is made safe for a ref.
fn keep_commit(worktree: &Path, name: &str, commit: &str) -> Result<Value, CommandError> {
    let is_safe = |character: char| character.is_ascii_alphanumeric() || "._-".contains(character);
    let safe: String = name.chars().map(|character| if is_safe(character) { character } else { '-' }).collect();
    try_git(worktree, &["update-ref", &format!("refs/grove/reviewed/{safe}"), commit])?;
    Ok(json!({ "ok": true }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::git::testing::{commit_file, repository};
    use std::fs;
    use std::path::PathBuf;

    /// Runs git, which must succeed, and gives what it printed without the line's end.
    fn git(directory: &Path, args: &[&str]) -> String {
        try_git(directory, args).unwrap().trim().to_string()
    }

    /// A repository with a bare `origin`, whose `main` moved on after `feature` was made from it, and
    /// with `feature` checked out. Answers it, the origin and the commit `feature` left `main` at.
    fn repository_with_feature(name: &str) -> (PathBuf, PathBuf, String) {
        let clone = repository(name);
        let origin = clone.with_extension("origin");
        fs::create_dir_all(&origin).unwrap();
        git(&origin, &["init", "-q", "--bare", "-b", "main"]);
        git(&clone, &["remote", "add", "origin", origin.to_str().unwrap()]);
        commit_file(&clone, "keep.txt", "keep\n", "Keep");
        let fork_point = git(&clone, &["rev-parse", "HEAD"]);
        git(&clone, &["checkout", "-q", "-b", "feature"]);
        commit_file(&clone, "a.txt", "one\ntwo\nthree\nfour\n", "Change a");
        commit_file(&clone, "new.md", "new\n", "Add docs");
        git(&clone, &["checkout", "-q", "main"]);
        commit_file(&clone, "later.txt", "later\n", "Land something else");
        git(&clone, &["push", "-q", "-u", "origin", "main"]);
        git(&clone, &["checkout", "-q", "feature"]);
        (clone, origin, fork_point)
    }

    /// Another clone of the origin, on `main`.
    fn other_clone(origin: &Path) -> PathBuf {
        let other = origin.with_extension("other");
        git(origin, &["clone", "-q", origin.to_str().unwrap(), other.to_str().unwrap()]);
        git(&other, &["config", "user.name", "Ada"]);
        git(&other, &["config", "user.email", "ada@example.com"]);
        git(&other, &["config", "commit.gpgsign", "false"]);
        other
    }

    /// The files that differ from a commit, each as `modified a.txt`.
    fn described(worktree: &Path, commit: &str) -> Vec<String> {
        let files = files_since(worktree, commit).unwrap();
        let describe =
            |file: &Value| format!("{} {}", file["changeType"].as_str().unwrap(), file["path"].as_str().unwrap());
        files.as_array().unwrap().iter().map(describe).collect()
    }

    /// The blob of one of the files that differ from a commit.
    fn blob_of(worktree: &Path, commit: &str, path: &str) -> String {
        let files = files_since(worktree, commit).unwrap();
        let file = files.as_array().unwrap().iter().find(|file| file["path"] == path).unwrap();
        file["blob"].as_str().unwrap().to_string()
    }

    #[test]
    fn a_branch_left_its_base_at_the_merge_base_and_not_at_the_tip() {
        let (clone, _, fork_point) = repository_with_feature("review-base");
        assert_eq!(merge_base(&clone, "main", false).unwrap(), json!({ "commit": fork_point, "ref": "origin/main" }));
    }

    #[test]
    fn fetching_brings_the_remotes_copy_of_the_base_up_to_date() {
        let (clone, origin, fork_point) = repository_with_feature("review-fetch");
        let other = other_clone(&origin);
        commit_file(&other, "elsewhere.txt", "x\n", "Land from another clone");
        git(&other, &["push", "-q", "origin", "main"]);
        assert_ne!(git(&clone, &["rev-parse", "origin/main"]), git(&other, &["rev-parse", "HEAD"]));
        assert_eq!(merge_base(&clone, "main", true).unwrap()["commit"], fork_point);
        assert_eq!(git(&clone, &["rev-parse", "origin/main"]), git(&other, &["rev-parse", "HEAD"]));
    }

    #[test]
    fn a_base_only_this_repository_has_is_found_and_a_missing_one_refused() {
        let (clone, _, fork_point) = repository_with_feature("review-local");
        git(&clone, &["branch", "side", &fork_point]);
        assert_eq!(merge_base(&clone, "side", true).unwrap(), json!({ "commit": fork_point, "ref": "side" }));
        let error = merge_base(&clone, "nowhere", false).unwrap_err();
        assert_eq!(error.message, "Could not find where this branch left nowhere.");
    }

    #[test]
    fn the_files_are_what_the_branch_the_working_tree_and_untracked_files_change() {
        let (clone, _, fork_point) = repository_with_feature("review-files");
        assert_eq!(described(&clone, &fork_point), ["modified a.txt", "added new.md"]);
        fs::write(clone.join("keep.txt"), "changed\n").unwrap();
        fs::write(clone.join("scratch.txt"), "x\n").unwrap();
        assert_eq!(
            described(&clone, &fork_point),
            ["modified a.txt", "modified keep.txt", "added new.md", "untracked scratch.txt"]
        );
        git(&clone, &["mv", "new.md", "docs.md"]);
        git(&clone, &["mv", "keep.txt", "kept.txt"]);
        fs::write(clone.join("kept.txt"), "keep\n").unwrap();
        let files = files_since(&clone, &fork_point).unwrap();
        let renamed = files.as_array().unwrap().iter().find(|file| file["path"] == "kept.txt").unwrap();
        assert_eq!(renamed["changeType"], "renamed");
        assert_eq!(renamed["oldPath"], "keep.txt");
        assert_eq!(renamed.get("staged"), None);
    }

    #[test]
    fn a_file_names_its_content_which_changes_with_it() {
        let (clone, _, fork_point) = repository_with_feature("review-blobs");
        let before = blob_of(&clone, &fork_point, "a.txt");
        assert_eq!(before, git(&clone, &["hash-object", "a.txt"]));
        fs::write(clone.join("a.txt"), "other\n").unwrap();
        assert_ne!(blob_of(&clone, &fork_point, "a.txt"), before);
    }

    #[test]
    fn a_file_that_is_gone_or_unreadable_does_not_stop_the_others() {
        let (clone, _, fork_point) = repository_with_feature("review-gone");
        fs::remove_file(clone.join("keep.txt")).unwrap();
        // A repository inside this one is listed as a folder, which has no content to hash.
        git(&clone, &["init", "-q", "nested"]);
        commit_file_in_nested(&clone.join("nested"));
        assert_eq!(blob_of(&clone, &fork_point, "keep.txt"), "deleted");
        assert_eq!(blob_of(&clone, &fork_point, "nested/"), "unreadable");
        assert_eq!(blob_of(&clone, &fork_point, "new.md"), git(&clone, &["hash-object", "new.md"]));
    }

    /// Commits a file in a repository that has no identity of its own yet.
    fn commit_file_in_nested(directory: &Path) {
        git(directory, &["config", "user.name", "Ada"]);
        git(directory, &["config", "user.email", "ada@example.com"]);
        git(directory, &["config", "commit.gpgsign", "false"]);
        commit_file(directory, "inner.txt", "inner\n", "Inner");
    }

    #[test]
    fn commits_since_a_review_are_counted_also_after_a_force_push() {
        let (clone, _, fork_point) = repository_with_feature("review-since");
        let reviewed = git(&clone, &["rev-parse", "HEAD"]);
        assert_eq!(commits_since(&clone, &reviewed, None, None).unwrap(), json!({ "known": true, "commits": 0 }));
        commit_file(&clone, "c.txt", "c\n", "Add c");
        commit_file(&clone, "d.txt", "d\n", "Add d");
        assert_eq!(commits_since(&clone, &reviewed, None, None).unwrap(), json!({ "known": true, "commits": 2 }));
        git(&clone, &["reset", "-q", "--hard", &fork_point]);
        commit_file(&clone, "a.txt", "rewritten\n", "Rewrite a");
        assert_eq!(commits_since(&clone, &reviewed, None, None).unwrap(), json!({ "known": true, "commits": 1 }));
        let missing = "0123456789abcdef0123456789abcdef01234567";
        assert_eq!(commits_since(&clone, missing, None, None).unwrap(), json!({ "known": false, "commits": 0 }));
    }

    #[test]
    fn the_head_of_a_pull_request_is_fetched_when_it_is_not_here() {
        let (clone, origin, _) = repository_with_feature("review-pull");
        let reviewed = git(&clone, &["rev-parse", "HEAD"]);
        git(&clone, &["push", "-q", "origin", "feature"]);
        let other = other_clone(&origin);
        git(&other, &["checkout", "-q", "-b", "pushed", "origin/feature"]);
        commit_file(&other, "e.txt", "e\n", "Add e");
        commit_file(&other, "f.txt", "f\n", "Add f");
        let tip = git(&other, &["rev-parse", "HEAD"]);
        git(&other, &["push", "-q", "origin", "HEAD:refs/pull/5/head"]);
        assert_eq!(commits_since(&clone, &reviewed, Some(&tip), None).unwrap()["known"], false);
        assert_eq!(
            commits_since(&clone, &reviewed, Some(&tip), Some(5)).unwrap(),
            json!({ "known": true, "commits": 2 })
        );
    }

    #[test]
    fn a_kept_commit_survives_its_branch() {
        let (clone, _, _) = repository_with_feature("review-keep");
        let reviewed = git(&clone, &["rev-parse", "HEAD"]);
        keep_commit(&clone, "pull:12", &reviewed).unwrap();
        assert_eq!(git(&clone, &["rev-parse", "refs/grove/reviewed/pull-12"]), reviewed);
        git(&clone, &["checkout", "-q", "main"]);
        git(&clone, &["branch", "-q", "-D", "feature"]);
        git(&clone, &["reflog", "expire", "--expire=now", "--all"]);
        git(&clone, &["gc", "-q", "--prune=now"]);
        assert_eq!(commits_since(&clone, &reviewed, None, None).unwrap()["known"], true);
    }

    #[test]
    fn what_git_would_read_as_an_option_is_refused() {
        assert!(branch_argument(&json!({ "base": "--upload-pack=x" }), "base").is_err());
        assert!(commit_argument(&json!({ "commit": "HEAD --output=x" }), "commit").is_err());
    }
}
