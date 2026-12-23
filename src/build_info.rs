//! Which Grove this is. An installed one is a folder with the executable, the bundle in `app/` and
//! a `build.json` that names its channel and the commit it was built from (`scripts/install.ts`
//! writes it). An executable without that file beside it is a development build.
//!
//! The file is looked for beside the executable rather than named by an environment variable,
//! which the terminals inside Grove would pass on to a Grove started from them.

use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use serde_json::{Value, json};
use svelte_gpui::{CommandError, Commands};

/// The channel of a build that was not installed.
const DEVELOPMENT: &str = "dev";

/// What `build.json` says.
#[derive(Clone, Debug, PartialEq)]
pub struct BuildInfo {
    /// `stable`, `nightly`, or `dev` for a build that was not installed.
    channel: String,
    /// The commit it was built from; empty for a development build.
    commit: String,
    /// The checkout it was built from, when the file names it.
    source: Option<String>,
}

impl BuildInfo {
    /// A build that was not installed.
    fn development() -> Self {
        BuildInfo { channel: DEVELOPMENT.to_string(), commit: String::new(), source: None }
    }

    /// Reads the `build.json` of an install's folder.
    fn read(directory: Option<&Path>) -> Self {
        let text = directory.and_then(|directory| std::fs::read_to_string(directory.join("build.json")).ok());
        text.map_or_else(Self::development, |text| Self::parse(&text))
    }

    /// Reads the text of a `build.json`; one without a channel is no install.
    pub fn parse(text: &str) -> Self {
        let Ok(file) = serde_json::from_str::<Value>(text) else {
            return Self::development();
        };
        let Some(channel) = file["channel"].as_str() else {
            return Self::development();
        };
        let commit = file["commit"].as_str().unwrap_or_default();
        let source = file["source"].as_str().map(str::to_string);
        BuildInfo { channel: channel.to_string(), commit: commit.to_string(), source }
    }

    /// `stable`, `nightly`, or `dev` for a build that was not installed.
    pub fn channel(&self) -> &str {
        &self.channel
    }

    /// The commit it was built from; empty for a development build.
    pub fn commit(&self) -> &str {
        &self.commit
    }

    /// The checkout it was built from, or `None` for a development build and an install that does not say.
    pub fn source(&self) -> Option<&str> {
        self.source.as_deref()
    }

    /// What the desktop knows the app by, which is also the name of its launcher entry.
    pub fn app_id(&self) -> &'static str {
        match self.channel.as_str() {
            "stable" => "grove",
            "nightly" => "grove-nightly",
            _ => "grove-dev",
        }
    }

    /// The name of its data directory. Each install has its own, so that a nightly never changes
    /// the layout or the open projects of the stable one. They share the settings.
    pub fn data_directory_name(&self) -> &'static str {
        match self.channel.as_str() {
            "stable" => "grove",
            "nightly" => "grove-nightly",
            _ => "grove-native",
        }
    }
}

/// Registers `build_info`, which answers the version, the channel and the commit.
pub fn register(commands: Commands) -> Commands {
    commands.command("build_info", |_| {
        let build = current();
        let version = env!("CARGO_PKG_VERSION");
        Ok::<Value, CommandError>(json!({ "version": version, "channel": build.channel, "commit": build.commit }))
    })
}

/// The build that is running, read once.
pub fn current() -> &'static BuildInfo {
    static CURRENT: OnceLock<BuildInfo> = OnceLock::new();
    CURRENT.get_or_init(|| BuildInfo::read(install_directory()))
}

/// The build that is in the place of the running one now, which another install may have taken.
pub fn installed() -> BuildInfo {
    BuildInfo::read(install_directory())
}

/// The bundle an installed Grove runs, or `None` for a development build, which is told its own.
pub fn installed_bundle() -> Option<PathBuf> {
    bundle_in(install_directory()?)
}

/// The bundle inside an install's folder, when there is one.
fn bundle_in(directory: &Path) -> Option<PathBuf> {
    let bundle = directory.join("app").join("grove-native.js");
    bundle.exists().then_some(bundle)
}

/// The folder the executable was started from, with links to it resolved. It is looked up once, at
/// the start: a new install replaces the folder, and the running executable then has no path.
fn install_directory() -> Option<&'static Path> {
    static DIRECTORY: OnceLock<Option<PathBuf>> = OnceLock::new();
    let directory = DIRECTORY.get_or_init(|| {
        let executable = std::env::current_exe().ok()?.canonicalize().ok()?;
        executable.parent().map(Path::to_path_buf)
    });
    directory.as_deref()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_channel_has_its_own_id_and_data_and_a_development_build_neither_of_theirs() {
        let stable = BuildInfo::parse(r#"{ "channel": "stable", "commit": "abc" }"#);
        let nightly = BuildInfo::parse(r#"{ "channel": "nightly", "commit": "def" }"#);
        let development = BuildInfo::development();
        assert_eq!((stable.app_id(), stable.data_directory_name()), ("grove", "grove"));
        assert_eq!((nightly.app_id(), nightly.data_directory_name()), ("grove-nightly", "grove-nightly"));
        assert_eq!((development.app_id(), development.data_directory_name()), ("grove-dev", "grove-native"));
        assert_eq!(nightly.commit, "def");
    }

    #[test]
    fn a_file_that_names_no_channel_is_a_development_build() {
        assert_eq!(BuildInfo::parse("not json"), BuildInfo::development());
        assert_eq!(BuildInfo::parse(r#"{ "commit": "abc" }"#), BuildInfo::development());
    }

    #[test]
    fn a_folder_without_a_bundle_is_no_install() {
        let directory = std::env::temp_dir().join(format!("grove-native-build-{}", std::process::id()));
        std::fs::create_dir_all(directory.join("app")).unwrap();
        assert_eq!(bundle_in(&directory), None);
        std::fs::write(directory.join("app/grove-native.js"), "").unwrap();
        assert_eq!(bundle_in(&directory), Some(directory.join("app/grove-native.js")));
        std::fs::remove_dir_all(&directory).unwrap();
    }
}
