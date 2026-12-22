//! Runs the setup commands a repository's `grove.config.yaml` lists for a new worktree. The
//! worktrees plugin asks the user before it calls this; nothing here checks that.
//!
//! One command, `setup_run { command, directory, environment }`, runs a line of shell in a
//! directory with the variables of `environment` added, and answers once it ends with
//! `{ "succeeded": bool, "output": string }`. The output is the end of what it wrote, stdout before
//! stderr. A shell that cannot be started is a `SetupFailed` error.

use std::path::Path;
use std::process::{Command, Stdio};

use serde_json::{Map, Value, json};
use svelte_gpui::{CommandError, Commands};

use crate::git::string_argument;

/// How much of a command's output is kept to explain a failure.
const MAX_OUTPUT_CHARS: usize = 4096;

/// Registers the setup command.
pub fn register(commands: Commands) -> Commands {
    commands.command("setup_run", |args| {
        let command = string_argument(&args, "command")?;
        let directory = string_argument(&args, "directory")?;
        let environment = args.get("environment").and_then(Value::as_object).cloned().unwrap_or_default();
        run(&command, Path::new(&directory), &environment)
    })
}

/// Runs a line of shell, as `setup_run` describes. The variables reach it through its environment
/// alone, so a branch's name is never read as shell.
fn run(command: &str, directory: &Path, environment: &Map<String, Value>) -> Result<Value, CommandError> {
    let variables = environment.iter().filter_map(|(name, value)| Some((name, value.as_str()?)));
    let output = Command::new("sh")
        .args(["-c", command])
        .current_dir(directory)
        .envs(variables)
        .stdin(Stdio::null())
        .output()
        .map_err(|error| CommandError::with_code("SetupFailed", format!("could not run the command: {error}")))?;
    let mut written = String::from_utf8_lossy(&output.stdout).into_owned();
    written.push_str(&String::from_utf8_lossy(&output.stderr));
    Ok(json!({ "succeeded": output.status.success(), "output": end_of(written.trim()) }))
}

/// The last part of a text, which is where a command says what went wrong.
fn end_of(text: &str) -> String {
    let length = text.chars().count();
    text.chars().skip(length.saturating_sub(MAX_OUTPUT_CHARS)).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Runs a command in the temporary directory with one variable.
    fn run_with(command: &str, name: &str, value: &str) -> Value {
        let environment = json!({ name: value });
        run(command, &std::env::temp_dir(), environment.as_object().unwrap()).unwrap()
    }

    #[test]
    fn a_command_gets_its_variables_and_none_of_them_is_read_as_shell() {
        let answer = run_with("echo \"$WT_BRANCH\"", "WT_BRANCH", "a; echo b $(echo c)");
        assert_eq!(answer, json!({ "succeeded": true, "output": "a; echo b $(echo c)" }));
    }

    #[test]
    fn a_failing_command_answers_with_what_it_wrote() {
        let answer = run_with("echo out; echo went wrong >&2; exit 3", "A", "1");
        assert_eq!(answer, json!({ "succeeded": false, "output": "out\nwent wrong" }));
    }

    #[test]
    fn only_the_end_of_a_long_output_is_kept() {
        let answer = run_with("seq 1 5000", "A", "1");
        let output = answer["output"].as_str().unwrap();
        assert_eq!(output.chars().count(), MAX_OUTPUT_CHARS);
        assert!(output.ends_with("5000"));
    }

    #[test]
    fn a_directory_that_is_gone_is_an_error() {
        assert!(run("true", Path::new("/no/such/directory"), &Map::new()).is_err());
    }
}
