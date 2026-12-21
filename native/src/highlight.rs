//! Syntax colours for code outside the editor, such as the lines of an edit in the agent's chat.
//!
//! One command, `syntax_highlight { text, path }`, parses `text` in the language `path`'s name says
//! and answers with `{ "language": string | null, "lines": [[[startColumn, endColumn, name], ...]] }`:
//! per line of the text, the runs that have a highlight, as character columns and one of
//! `editor_core::syntax::HIGHLIGHT_NAMES`. A text in a language nobody knows answers `null` and
//! empty lines. The app maps each name to a colour with the theme's `syntax` table, the one the
//! editor uses.

use std::path::Path;

use editor_core::Buffer;
use editor_core::syntax::Syntax;
use serde_json::{Value, json};
use svelte_gpui::{CommandError, Commands};

/// Registers the `syntax_highlight` command.
pub fn register(commands: Commands) -> Commands {
    commands.command("syntax_highlight", |args| {
        let text = string_argument(&args, "text")?;
        let path = string_argument(&args, "path")?;
        Ok::<_, CommandError>(highlight(&text, &path))
    })
}

/// A string argument of the command, or why it is missing.
fn string_argument(args: &Value, name: &str) -> Result<String, CommandError> {
    match args.get(name).and_then(Value::as_str) {
        Some(value) => Ok(value.to_string()),
        None => Err(CommandError::with_code("InvalidArguments", format!("syntax_highlight needs a string {name}"))),
    }
}

/// The highlight runs of every line of `text`, in the language of a file called `path`.
fn highlight(text: &str, path: &str) -> Value {
    let mut buffer = Buffer::from_text_named(text, Path::new(path));
    let syntax = Syntax::new(&mut buffer);
    let rows = buffer.rope().len_lines();
    let lines: Vec<Value> = syntax
        .highlights(&buffer, 0..rows)
        .iter()
        .map(|spans| {
            let runs: Vec<Value> = spans.iter().map(|span| json!([span.start_column, span.end_column, span.id.name()])).collect();
            json!(runs)
        })
        .collect();
    json!({ "language": syntax.language_name(), "lines": lines })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rust_code_gets_runs_and_an_unknown_language_gets_none() {
        let answer = highlight("fn main() {}\n", "x.rs");
        assert_eq!(answer["language"], json!("rust"));
        let first_line = answer["lines"][0].as_array().unwrap();
        assert!(first_line.iter().any(|run| run[0] == json!(0) && run[1] == json!(2) && run[2] == json!("keyword")), "{first_line:?}");

        let unknown = highlight("whatever\n", "x.nonsense");
        assert_eq!(unknown["language"], Value::Null);
    }

    /// What each sample extension's language is checked with: the language, a file name, a snippet,
    /// and a word of the snippet that the grammar must colour as a keyword.
    const SAMPLE_SNIPPETS: &[(&str, &str, &str, &str)] = &[
        ("zig", "main.zig", "pub fn main() void {}\n", "pub"),
        ("kotlin", "Main.kt", "fun main() {\n    val name = \"Grove\"\n}\n", "fun"),
        ("gyro", "main.gyro", "fn main() {\n    let name = 1\n}\n", "fn"),
        ("csharp", "Program.cs", "using System;\nclass Program { }\n", "using"),
        ("java", "Main.java", "import java.util.List;\nclass Main { }\n", "import"),
        ("php", "index.php", "<?php\nfunction main() { }\n", "function"),
        ("ruby", "main.rb", "def main\n  puts 1\nend\n", "def"),
        ("swift", "main.swift", "func main() {\n    let name = 1\n}\n", "func"),
        ("dart", "main.dart", "void main() {\n  var name = 1;\n}\n", "void"),
        ("elixir", "main.ex", "defmodule Main do\nend\n", "defmodule"),
        ("haskell", "Main.hs", "module Main where\nmain = pure ()\n", "module"),
        ("scala", "Main.scala", "object Main {\n  val name = 1\n}\n", "object"),
    ];

    /// The grammar spec a sample extension's manifest entry describes, with its files read from the extension's directory.
    fn sample_grammar(root: &Path, grammar: &Value) -> editor_core::syntax::GrammarSpec {
        let text = |key: &str| grammar.get(key).and_then(Value::as_str).map(str::to_string);
        let list = |key: &str| -> Vec<String> {
            let items = grammar.get(key).and_then(Value::as_array).cloned().unwrap_or_default();
            items.iter().filter_map(Value::as_str).map(str::to_string).collect()
        };
        let language = text("language").unwrap();
        let read_text = |key: &str| text(key).map(|path| std::fs::read_to_string(root.join(path)).unwrap());
        editor_core::syntax::GrammarSpec {
            symbol: text("symbol").unwrap_or_else(|| language.clone()),
            wasm: std::fs::read(root.join(text("wasm").unwrap())).unwrap(),
            highlights: read_text("highlights").unwrap(),
            injections: read_text("injections"),
            locals: read_text("locals"),
            extensions: list("extensions"),
            file_names: list("fileNames"),
            language,
        }
    }

    /// Every grammar of every sample extension loads with its queries, none is rejected (for
    /// claiming a language Grove has built in, say), and each colours a snippet with a keyword.
    #[test]
    fn the_sample_extension_grammars_highlight_their_languages() {
        let samples = Path::new(env!("CARGO_MANIFEST_DIR")).join("samples/extensions");
        let mut specs = Vec::new();
        for entry in std::fs::read_dir(&samples).unwrap() {
            let root = entry.unwrap().path();
            let Ok(manifest) = std::fs::read_to_string(root.join("package.json")) else {
                continue;
            };
            let manifest: Value = serde_json::from_str(&manifest).unwrap();
            let grammars = manifest["grove"]["grammars"].as_array().cloned().unwrap_or_default();
            specs.extend(grammars.iter().map(|grammar| sample_grammar(&root, grammar)));
        }
        let languages: Vec<String> = specs.iter().map(|spec| spec.language.clone()).collect();
        let rejected = editor_core::syntax::set_grammars(specs);
        assert!(rejected.is_empty(), "{rejected:?}");

        for language in &languages {
            let Some((_, file_name, snippet, keyword)) = SAMPLE_SNIPPETS.iter().find(|sample| sample.0 == language) else {
                panic!("{language} has no entry in SAMPLE_SNIPPETS");
            };
            let answer = highlight(snippet, file_name);
            assert_eq!(answer["language"], json!(language), "{file_name} was not read as {language}");
            let (line, text) = snippet.lines().enumerate().find(|(_, text)| text.contains(keyword)).unwrap();
            let start = text.find(keyword).unwrap();
            let end = start + keyword.len();
            let runs = answer["lines"][line].as_array().unwrap();
            assert!(
                runs.iter().any(|run| run[0] == json!(start) && run[1] == json!(end) && run[2] == json!("keyword")),
                "{language}: no keyword run over {keyword:?} in {runs:?}"
            );
        }
    }
}
