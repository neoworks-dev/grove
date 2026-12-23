//! The Compose files of the open folder, so the pane can offer to bring a project up or down.

use std::path::{Path, PathBuf};

use serde_json::{Value, json};

/// The names `docker compose` looks for, in the order it prefers them.
const FILE_NAMES: [&str; 4] = ["compose.yaml", "compose.yml", "docker-compose.yaml", "docker-compose.yml"];

/// Directories that are never searched.
const SKIPPED: [&str; 6] = ["node_modules", "target", "vendor", "dist", "out", "build"];

/// How far below the folder a file is looked for.
const MAX_DEPTH: usize = 2;

/// The Compose projects below `root`, one per directory, as `{ path, directory, name }`.
pub fn find(root: &Path) -> Vec<Value> {
    let mut found = Vec::new();
    search(root, 0, &mut found);
    found.sort();
    found
        .into_iter()
        .map(|path| {
            let directory = path.parent().unwrap_or(root);
            json!({
                "path": path.display().to_string(),
                "directory": directory.display().to_string(),
                "name": project_name(&path),
            })
        })
        .collect()
}

/// Adds the file of `directory` and of the directories below it.
fn search(directory: &Path, depth: usize, found: &mut Vec<PathBuf>) {
    if let Some(file) = FILE_NAMES.iter().map(|name| directory.join(name)).find(|path| path.is_file()) {
        found.push(file);
    }
    if depth == MAX_DEPTH {
        return;
    }
    let Ok(entries) = std::fs::read_dir(directory) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        let is_directory = entry.file_type().is_ok_and(|kind| kind.is_dir());
        if is_directory && !name.starts_with('.') && !SKIPPED.contains(&name.as_str()) {
            search(&entry.path(), depth + 1, found);
        }
    }
}

/// The name Compose gives the project: the file's `name`, else its directory's name in the
/// characters Compose allows.
fn project_name(path: &Path) -> String {
    let declared = std::fs::read_to_string(path).ok().and_then(|text| declared_name(&text));
    if let Some(name) = declared {
        return name;
    }
    let directory = path.parent().and_then(Path::file_name).map(|name| name.to_string_lossy().into_owned());
    normalise(&directory.unwrap_or_default())
}

/// The top-level `name:` of a Compose file, when it is written out rather than interpolated.
fn declared_name(text: &str) -> Option<String> {
    let line = text.lines().find_map(|line| line.strip_prefix("name:"))?;
    let value = line.split(" #").next()?.trim().trim_matches(['"', '\'']);
    if value.is_empty() || value.contains('$') {
        return None;
    }
    Some(value.to_string())
}

/// Lower case letters, digits, dashes and underscores, not starting with a dash or underscore.
fn normalise(name: &str) -> String {
    let allowed = name
        .to_lowercase()
        .chars()
        .filter(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || *c == '-' || *c == '_')
        .collect::<String>();
    allowed.trim_start_matches(['-', '_']).to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn projects_are_found_and_named() {
        let root = std::env::temp_dir().join(format!("grove-docker-compose-{}", std::process::id()));
        std::fs::create_dir_all(root.join("My.App")).unwrap();
        std::fs::create_dir_all(root.join("named")).unwrap();
        std::fs::create_dir_all(root.join("node_modules/dependency")).unwrap();
        std::fs::write(root.join("My.App/compose.yaml"), "services: {}\n").unwrap();
        std::fs::write(root.join("named/docker-compose.yml"), "name: \"shop\" # the shop\nservices: {}\n").unwrap();
        std::fs::write(root.join("node_modules/dependency/compose.yaml"), "").unwrap();
        let names: Vec<String> = find(&root).iter().map(|value| value["name"].as_str().unwrap().to_string()).collect();
        assert_eq!(names, vec!["myapp", "shop"]);
        std::fs::remove_dir_all(root).unwrap();
    }
}
