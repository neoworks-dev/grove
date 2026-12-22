---
name: grove-plugins
description: How Grove is wired onto @neoworks/extension-system — the two registration rules, where every plugin, service, host command and sidebar view lives, and the $state-on-Service trap. Use before adding or editing a plugin, service, Rust host command or sidebar view in this repo.
---

# Grove on the extension system

Grove runs on `@neoworks/extension-system`. Core features and installed extensions
are both plugins on one kernel. Read that package's own skill
(`skills/extension-system/SKILL.md`) for the kernel itself — fiber lifecycle,
dispatch modes, `isolate`/`intercept`. This skill is only what's specific to Grove.
Extensions as their authors see them are in `docs/extensions.md`.

## The two rules

**Register through `ctx.effect`.** Anything a plugin does to the outside world
hands back the inverse. The registries (`ctx.commands.register`,
`ctx.slots.register`, `ctx.sidebar.registerView`, `ctx.keymap.bind`) already undo
themselves when the plugin unloads. Everything else — an interval, a listener, a
host event — goes in a `ctx.effect` that returns how to stop it.

**Declare what you need through `inject`.** A plugin contributing to the sidebar
injects `"sidebar"` and only runs while it exists.

## Where things live

- `kernel/` — the root context and the services every plugin has: `commands`,
  `keymap`, `slots`, `settings`, `profile` and `extensions`.
- `plugins/<name>/` — one feature each: `index.ts` is the plugin, `service.ts` the
  service it publishes, `model.ts` the logic without state, and the `.svelte` files
  the components only it renders.
- `plugins/index.ts` — the catalog. A new core plugin is imported and listed there,
  and gets a row in `profile/core.json`.
- `shared/types.ts` — the types several plugins and the Rust host pass around.
- `ui/main.ts` — starts the kernel in the window.
- `src/` — the Rust host. Files, git, terminals, language servers and processes are
  here, since the UI runs in QuickJS and has no Node.

## A command in the Rust host

Each file in `src/` has a `register(commands)` that adds its commands, and
`src/main.rs` calls it. Errors are `CommandError`s with a sentence the UI can show.
The command's tests are in the same file.

The plugin that uses it keeps the calls in a file of their own, `<something>Host.ts`:
an interface, and a `gpui<Something>Host()` that answers it with `invoke`. The
service only knows the interface, so it runs under `bun test` with a fake from
`tests/support/`.

## The `$state` trap

Do not put `$state` class fields on a `Service` subclass. Svelte compiles them into
private fields, and `isolate`/`intercept` re-create the service through
`Object.create()`, which then throws on the inherited accessor. Keep state in plain
fields with a `createChangeSignal()` from `kernel/reactive.ts`: readers call
`track()`, writers call `notify()`.
