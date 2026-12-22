//! Follows the files of the worktree on screen, so the views notice what an agent or another
//! program changes.
//!
//! One command, `worktree_watch { path }`, follows the worktree at `path` instead of the one
//! followed before, and a null `path` follows none. It answers at once; the directories are read on
//! a thread. Each change is emitted as `worktree:changed` with `{ "worktreeId", "relPath", "type" }`,
//! where the type is `add`, `change`, `unlink`, `addDir` or `unlinkDir`, and the worktree's id is its
//! path.
//!
//! What git ignores is not followed, and neither are the directories in `SKIPPED`. The system keeps
//! one watch per directory, so following build output would cost tens of thousands of them. That is
//! why every directory is watched on its own here, rather than the whole tree with one recursive
//! watch, which cannot leave a part out.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{Receiver, RecvTimeoutError, channel};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use notify::event::{EventKind, ModifyKind, RenameMode};
use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use serde_json::{Value, json};
use svelte_gpui::{CommandError, Commands};

/// The event a change is emitted under.
const CHANGED_EVENT: &str = "worktree:changed";

/// Directories that are never followed, wherever they are in the worktree.
const SKIPPED: [&str; 6] = [".git", "node_modules", ".workbench", ".worktrees", "out", "dist"];

/// How often a watch looks at its stop flag while nothing changes.
const STOP_CHECK: Duration = Duration::from_millis(100);

/// How long changes are gathered, so a file written in many small pieces is reported once.
const GATHER: Duration = Duration::from_millis(50);

/// What happened to a path, as the UI names it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum ChangeType {
    Add,
    Change,
    Unlink,
    AddDirectory,
    UnlinkDirectory,
}

impl ChangeType {
    /// The name the UI knows the change by.
    fn name(self) -> &'static str {
        match self {
            ChangeType::Add => "add",
            ChangeType::Change => "change",
            ChangeType::Unlink => "unlink",
            ChangeType::AddDirectory => "addDir",
            ChangeType::UnlinkDirectory => "unlinkDir",
        }
    }
}

/// What the system reported about a path, before it is known whether it is a directory.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Seen {
    Appeared,
    Written,
    Gone,
}

/// Registers the watch command.
pub fn register(commands: Commands) -> Commands {
    let emitter = commands.emitter();
    let current: Mutex<Option<Arc<AtomicBool>>> = Mutex::new(None);
    commands.command("worktree_watch", move |args| {
        let mut current = current.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(stop) = current.take() {
            stop.store(true, Ordering::Relaxed);
        }
        let Some(path) = args.get("path").and_then(Value::as_str) else {
            return Ok::<_, CommandError>(Value::Null);
        };
        let stop = Arc::new(AtomicBool::new(false));
        *current = Some(stop.clone());
        let root = PathBuf::from(path);
        let id = path.to_string();
        let emitter = emitter.clone();
        std::thread::spawn(move || {
            let report = |relative: &str, change: ChangeType| {
                emitter.emit(CHANGED_EVENT, json!({ "worktreeId": id, "relPath": relative, "type": change.name() }));
            };
            if let Err(error) = follow(&root, &stop, || {}, report) {
                eprintln!("could not watch {}: {error}", root.display());
            }
        });
        Ok(Value::Null)
    })
}

/// Follows a worktree until `stop` is set, reporting each change. `ready` is called once every
/// directory is watched.
fn follow(
    root: &Path,
    stop: &AtomicBool,
    ready: impl FnOnce(),
    mut report: impl FnMut(&str, ChangeType),
) -> notify::Result<()> {
    let (sender, receiver) = channel();
    let mut tree = WatchedTree {
        root: root.to_path_buf(),
        ignored: ignored_by_git(root),
        directories: HashSet::new(),
        watcher: notify::recommended_watcher(sender)?,
        reported_error: false,
    };
    tree.watcher.watch(root, RecursiveMode::NonRecursive)?;
    tree.add_directory(root);
    ready();
    while !stop.load(Ordering::Relaxed) {
        match receiver.recv_timeout(STOP_CHECK) {
            Ok(event) => {
                let seen = gather(event, &receiver);
                for (path, change) in tree.apply(seen) {
                    if let Some(relative) = tree.relative(&path) {
                        report(&relative, change);
                    }
                }
            }
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => break,
        }
    }
    Ok(())
}

/// The first event and those that follow it shortly after, without the repeats: a file that has
/// just appeared or been written is not reported as written again.
fn gather(
    first: notify::Result<notify::Event>,
    receiver: &Receiver<notify::Result<notify::Event>>,
) -> Vec<(PathBuf, Seen)> {
    let deadline = Instant::now() + GATHER;
    let mut gathered = Vec::new();
    let mut latest: HashMap<PathBuf, Seen> = HashMap::new();
    let mut next = Some(first);
    while let Some(event) = next {
        for (path, seen) in event.map(seen_in).unwrap_or_default() {
            let before = latest.insert(path.clone(), seen);
            if before == Some(seen) || (before == Some(Seen::Appeared) && seen == Seen::Written) {
                continue;
            }
            gathered.push((path, seen));
        }
        next = receiver.recv_timeout(deadline.saturating_duration_since(Instant::now())).ok();
    }
    gathered
}

/// What one notification says about its paths. Reads and metadata-only changes say nothing.
fn seen_in(event: notify::Event) -> Vec<(PathBuf, Seen)> {
    let all = |seen: Seen| event.paths.iter().map(|path| (path.clone(), seen)).collect();
    match event.kind {
        EventKind::Create(_) => all(Seen::Appeared),
        EventKind::Remove(_) => all(Seen::Gone),
        EventKind::Modify(ModifyKind::Metadata(_)) => Vec::new(),
        EventKind::Modify(ModifyKind::Name(RenameMode::From)) => all(Seen::Gone),
        EventKind::Modify(ModifyKind::Name(RenameMode::To)) => all(Seen::Appeared),
        // Linux reports a rename as `From` and `To` first, and then once more as `Both`.
        EventKind::Modify(ModifyKind::Name(RenameMode::Both)) => Vec::new(),
        // Systems that do not say which end of a rename a path is: whether it is there says.
        EventKind::Modify(ModifyKind::Name(_)) => event
            .paths
            .iter()
            .map(|path| (path.clone(), if path.exists() { Seen::Appeared } else { Seen::Gone }))
            .collect(),
        EventKind::Modify(_) => all(Seen::Written),
        _ => Vec::new(),
    }
}

/// The directories of a worktree that are watched, and what git ignores in it.
struct WatchedTree {
    root: PathBuf,
    /// Directories relative to the root that git ignores, with everything below them.
    ignored: HashSet<PathBuf>,
    directories: HashSet<PathBuf>,
    watcher: RecommendedWatcher,
    /// Set once a failed watch has been logged, so a full watch table is reported once.
    reported_error: bool,
}

impl WatchedTree {
    /// Turns what the system reported into the changes to tell the UI about, following directories
    /// that appeared and letting go of those that are gone.
    fn apply(&mut self, seen: Vec<(PathBuf, Seen)>) -> Vec<(PathBuf, ChangeType)> {
        let ignores_changed = seen.iter().any(|(path, _)| path.file_name().is_some_and(|name| name == ".gitignore"));
        let directory_appeared = seen.iter().any(|(path, what)| *what == Seen::Appeared && is_directory(path));
        if ignores_changed || directory_appeared {
            self.ignored = ignored_by_git(&self.root);
        }
        let mut changes = Vec::new();
        for (path, what) in seen {
            if path == self.root || self.is_skipped(&path) {
                continue;
            }
            match what {
                Seen::Written if !is_directory(&path) => changes.push((path, ChangeType::Change)),
                Seen::Written => {}
                Seen::Gone => changes.push(self.remove(path)),
                Seen::Appeared if is_directory(&path) => {
                    changes.push((path.clone(), ChangeType::AddDirectory));
                    changes.extend(self.add_directory(&path));
                }
                Seen::Appeared => changes.push((path, ChangeType::Add)),
            }
        }
        changes
    }

    /// Watches a directory and those below it, and answers what is in them: files written before
    /// the watch was in place would go unnoticed otherwise.
    fn add_directory(&mut self, directory: &Path) -> Vec<(PathBuf, ChangeType)> {
        let mut found = Vec::new();
        let mut waiting = vec![directory.to_path_buf()];
        while let Some(directory) = waiting.pop() {
            self.watch(&directory);
            let Ok(entries) = std::fs::read_dir(&directory) else { continue };
            for entry in entries.flatten() {
                let path = entry.path();
                if self.is_skipped(&path) {
                    continue;
                }
                if entry.file_type().is_ok_and(|kind| kind.is_dir()) {
                    found.push((path.clone(), ChangeType::AddDirectory));
                    waiting.push(path);
                } else {
                    found.push((path, ChangeType::Add));
                }
            }
        }
        found
    }

    /// Watches one directory; a failure is logged once and costs only that directory.
    fn watch(&mut self, directory: &Path) {
        if let Err(error) = self.watcher.watch(directory, RecursiveMode::NonRecursive) {
            if !self.reported_error {
                eprintln!("could not watch {}: {error} (further failures are not logged)", directory.display());
            }
            self.reported_error = true;
            return;
        }
        self.directories.insert(directory.to_path_buf());
    }

    /// Lets go of a path that is gone, and says whether it was a file or a directory.
    fn remove(&mut self, path: PathBuf) -> (PathBuf, ChangeType) {
        if !self.directories.contains(&path) {
            return (path, ChangeType::Unlink);
        }
        let gone: Vec<PathBuf> = self.directories.iter().filter(|watched| watched.starts_with(&path)).cloned().collect();
        for directory in gone {
            // A renamed directory keeps its watch under the old name until it is told; one that
            // was deleted has lost it already, which is not a failure.
            let _ = self.watcher.unwatch(&directory);
            self.directories.remove(&directory);
        }
        (path, ChangeType::UnlinkDirectory)
    }

    /// Whether a path lies in a directory that is not followed. Only the part below the root
    /// counts: the worktree itself may well be in a `.worktrees` directory.
    fn is_skipped(&self, path: &Path) -> bool {
        let Ok(relative) = path.strip_prefix(&self.root) else { return true };
        let in_skipped = relative.iter().any(|part| SKIPPED.iter().any(|skipped| part == *skipped));
        in_skipped || relative.ancestors().any(|ancestor| self.ignored.contains(ancestor))
    }

    /// A path relative to the root, with forward slashes, or `None` when it is outside.
    fn relative(&self, path: &Path) -> Option<String> {
        let relative = path.strip_prefix(&self.root).ok()?;
        let parts: Vec<_> = relative.iter().map(|part| part.to_string_lossy()).collect();
        Some(parts.join("/"))
    }
}

/// Whether a path is a directory itself, not a link to one, so a link cannot lead in circles.
fn is_directory(path: &Path) -> bool {
    std::fs::symlink_metadata(path).is_ok_and(|metadata| metadata.is_dir())
}

/// The directories git ignores in a worktree, relative to it; none outside a repository.
fn ignored_by_git(root: &Path) -> HashSet<PathBuf> {
    let output = Command::new("git")
        .arg("-C")
        .arg(root)
        .args(["ls-files", "--others", "--ignored", "--exclude-standard", "--directory", "-z"])
        .output();
    let Ok(output) = output else { return HashSet::new() };
    String::from_utf8_lossy(&output.stdout)
        .split('\0')
        .filter_map(|path| path.strip_suffix('/'))
        .map(PathBuf::from)
        .collect()
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::sync::mpsc::Sender;

    use super::*;

    /// A worktree being followed on a thread, and the changes it reports.
    struct Followed {
        root: PathBuf,
        stop: Arc<AtomicBool>,
        changes: Receiver<(String, ChangeType)>,
    }

    impl Followed {
        /// A repository whose `.gitignore` covers `runs/`, inside a directory called `.worktrees`.
        fn start(name: &str) -> Followed {
            let base = std::env::temp_dir().join(format!("grove-native-watch-{}-{name}", std::process::id()));
            let root = base.join(".worktrees").join("feature");
            fs::create_dir_all(root.join("src")).unwrap();
            fs::create_dir_all(root.join("runs/first")).unwrap();
            fs::create_dir_all(root.join("node_modules/package")).unwrap();
            fs::write(root.join(".gitignore"), "runs/\n").unwrap();
            fs::write(root.join("src/a.ts"), "one").unwrap();
            assert!(Command::new("git").arg("-C").arg(&root).args(["init", "-q"]).status().unwrap().success());
            let stop = Arc::new(AtomicBool::new(false));
            let (sender, changes) = channel();
            let (ready, is_ready) = channel();
            follow_on_a_thread(root.clone(), stop.clone(), sender, ready);
            is_ready.recv_timeout(Duration::from_secs(5)).unwrap();
            Followed { root, stop, changes }
        }

        /// The changes up to and including the one to `relative`, which has to come.
        fn until(&self, relative: &str, change: ChangeType) -> Vec<(String, ChangeType)> {
            let mut heard = Vec::new();
            while heard.last() != Some(&(relative.to_string(), change)) {
                match self.changes.recv_timeout(Duration::from_secs(5)) {
                    Ok(next) => heard.push(next),
                    Err(_) => panic!("no {change:?} of {relative}, only {heard:?}"),
                }
            }
            heard
        }
    }

    impl Drop for Followed {
        fn drop(&mut self) {
            self.stop.store(true, Ordering::Relaxed);
            let _ = fs::remove_dir_all(self.root.parent().unwrap().parent().unwrap());
        }
    }

    /// Runs `follow` on a thread, passing on what it reports and when it is ready.
    fn follow_on_a_thread(root: PathBuf, stop: Arc<AtomicBool>, sender: Sender<(String, ChangeType)>, ready: Sender<()>) {
        std::thread::spawn(move || {
            let report = |relative: &str, change: ChangeType| {
                let _ = sender.send((relative.to_string(), change));
            };
            follow(&root, &stop, || ready.send(()).unwrap(), report).unwrap();
        });
    }

    #[test]
    fn reports_a_file_that_is_made_written_and_deleted() {
        let followed = Followed::start("file");
        fs::write(followed.root.join("src/new.ts"), "text").unwrap();
        followed.until("src/new.ts", ChangeType::Add);
        std::thread::sleep(GATHER * 2);
        fs::write(followed.root.join("src/a.ts"), "two").unwrap();
        followed.until("src/a.ts", ChangeType::Change);
        fs::remove_file(followed.root.join("src/a.ts")).unwrap();
        followed.until("src/a.ts", ChangeType::Unlink);
    }

    #[test]
    fn follows_a_directory_made_later_with_what_is_already_in_it() {
        let followed = Followed::start("directory");
        fs::create_dir_all(followed.root.join("lib/deep")).unwrap();
        fs::write(followed.root.join("lib/deep/early.ts"), "").unwrap();
        let heard = followed.until("lib/deep/early.ts", ChangeType::Add);
        assert!(heard.contains(&("lib".to_string(), ChangeType::AddDirectory)));
        std::thread::sleep(GATHER * 2);
        fs::write(followed.root.join("lib/deep/late.ts"), "").unwrap();
        followed.until("lib/deep/late.ts", ChangeType::Add);
    }

    #[test]
    fn a_renamed_directory_is_followed_under_its_new_name() {
        let followed = Followed::start("rename");
        fs::rename(followed.root.join("src"), followed.root.join("source")).unwrap();
        let heard = followed.until("source/a.ts", ChangeType::Add);
        assert!(heard.contains(&("src".to_string(), ChangeType::UnlinkDirectory)));
        fs::write(followed.root.join("source/a.ts"), "two").unwrap();
        followed.until("source/a.ts", ChangeType::Change);
    }

    #[test]
    fn says_nothing_about_ignored_directories_even_new_ones() {
        let followed = Followed::start("ignored");
        fs::write(followed.root.join("runs/first/shot.jpg"), "").unwrap();
        fs::write(followed.root.join("node_modules/package/index.js"), "").unwrap();
        fs::create_dir_all(followed.root.join("src/runs/second")).unwrap();
        fs::write(followed.root.join("src/runs/second/shot.jpg"), "").unwrap();
        std::thread::sleep(GATHER * 2);
        fs::write(followed.root.join("last.txt"), "").unwrap();
        let heard = followed.until("last.txt", ChangeType::Add);
        assert_eq!(heard, [("last.txt".to_string(), ChangeType::Add)]);
    }
}
