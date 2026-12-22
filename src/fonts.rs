//! The monospace font families installed on the system, for the editor font setting.
//!
//! One command, `monospace_fonts`, answers with the families fontconfig reports as monospaced,
//! sorted and without duplicates, or an empty list when `fc-list` is missing or fails. The font
//! the host bundles is not among them unless it is also installed; the UI adds it itself.

use std::collections::BTreeSet;
use std::process::Command;

use serde_json::json;
use svelte_gpui::{CommandError, Commands};

/// Registers the `monospace_fonts` command.
pub fn register(commands: Commands) -> Commands {
    commands.command("monospace_fonts", |_| Ok::<_, CommandError>(json!(monospace_families())))
}

/// The installed monospace families, sorted; empty when fontconfig cannot be asked.
fn monospace_families() -> Vec<String> {
    let Ok(output) = Command::new("fc-list").args([":spacing=mono", "family"]).output() else {
        return Vec::new();
    };
    if !output.status.success() {
        return Vec::new();
    }
    let text = String::from_utf8_lossy(&output.stdout);
    let mut families = BTreeSet::new();
    for line in text.lines() {
        // A face with localized names lists them comma-separated; the first is the family's own.
        let Some(family) = line.split(',').next() else {
            continue;
        };
        let family = family.trim();
        if !family.is_empty() {
            families.insert(family.to_string());
        }
    }
    families.into_iter().collect()
}
