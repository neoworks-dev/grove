# Grove — agent guidelines

A Rust host drawing with GPUI, and a Svelte 5 UI it runs in QuickJS through
svelte-gpui. bun bundles the UI and runs its tests and scripts. How we work, where
things live and the code style are in [`CLAUDE.md`](CLAUDE.md); how a plugin is built is
in [`.claude/skills/grove-plugins/SKILL.md`](.claude/skills/grove-plugins/SKILL.md).

## Architecture

- Files, git, processes, terminals and language servers belong to the Rust host in
  `src/`. The UI has no Node and asks the host through commands.
- Every feature is a plugin on `@neoworks/extension-system`, Grove's own included.
- Use adapter and registry patterns, never static lists. Discover options from CLIs
  and registries at runtime, and type discovered things as open strings, so a new
  provider needs no code change here.
- State is push-fed into services; never poll.
- Fix root causes, not symptoms. Don't swallow errors: diagnose them, or show them
  in a sentence the user can act on.

## Extension API design

- The user and an agent editing at the same time is the normal case. A mutation passes
  the version it read, and a stale one is rejected instead of applied blind.
- Keyed registrations replace: the same key overwrites, and disposing clears it.
- Extensions get semantic style names (`info`, `warn`, `error`, `hint`), never raw
  colors.
- Changes to what `@grove/extension` offers are additive.

## Code

- A comment at the top of a file states its role and the reasons for its design.
- Svelte components stay presentational; the logic lives in the plugin's service and
  model.

## Tests

- `bun test` for the UI, flat in `tests/`, one file per module, and `cargo test` for the
  host, in the file they test.
- Hand-rolled fakes in `tests/support/` and temp directories; no mocking frameworks.
