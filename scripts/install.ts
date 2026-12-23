#!/usr/bin/env bun
// Installs Grove for this user, in two channels that sit side by side.
//
//   bun scripts/install.ts nightly          the newest commit of main
//   bun scripts/install.ts stable [tag]     a version tag, the newest one when none is given
//   bun scripts/install.ts hook             rebuild the nightly after each commit on main
//
// A channel is one folder, `~/.local/lib/grove/<channel>`: the executable, the bundle and its
// images in `app/`, and `build.json`, which tells the executable what it is (`src/build_info.rs`).
// It runs without this checkout, which `build.json` names only so that Grove can ask its remote for
// updates (`src/updates.rs`). `~/.local/bin` gets a link to it and the desktop a launcher.
//
// Builds are made from the commit, never from the working tree, in `.builds/`. That folder keeps
// its `target/` and `node_modules/`, so a rebuild compiles only what changed.

import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

type Channel = "stable" | "nightly";

/** What a channel is called where the user sees it. The id is also the app id of its window. */
const CHANNELS: Record<Channel, { id: string; title: string; icon: string }> = {
  stable: { id: "grove", title: "Grove", icon: "grove-icon.png" },
  nightly: { id: "grove-nightly", title: "Grove Nightly", icon: "grove-icon-nightly.png" },
};

const HOOKS = ["post-commit", "post-merge"];
const HOOK_TEXT = '#!/bin/sh\nexec "$(git rev-parse --show-toplevel)/scripts/nightly-hook.sh"\n';

const checkout = join(dirname(fileURLToPath(import.meta.url)), "..");
const buildsDirectory = join(checkout, ".builds");
const sourceDirectory = join(buildsDirectory, "source");
const libraryDirectory = join(homedir(), ".local", "lib", "grove");

/** Runs a program to its end and returns what it wrote; throws with its errors when it fails. */
function run(program: string, args: string[], options: { cwd?: string; environment?: Record<string, string> } = {}): string {
  const finished = spawnSync(program, args, {
    cwd: options.cwd,
    env: { ...process.env, ...options.environment },
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  });
  if (finished.error !== undefined) {
    throw new Error(`could not run ${program}: ${finished.error.message}`);
  }
  if (finished.status !== 0) {
    throw new Error(`${program} ${args.join(" ")} failed:\n${finished.stderr.trim()}`);
  }
  return finished.stdout.trim();
}

/** The commit a channel is to be built from. */
function commitFor(channel: Channel, tag: string | undefined): string {
  if (channel === "nightly") {
    return run("git", ["rev-parse", "main"], { cwd: checkout });
  }
  let version = tag;
  if (version === undefined) {
    version = run("git", ["describe", "--tags", "--abbrev=0", "--match", "v*", "main"], { cwd: checkout });
  }
  return run("git", ["rev-parse", `${version}^{commit}`], { cwd: checkout });
}

/** The commit a channel is installed at, or null when it is not installed. */
function installedCommit(channel: Channel): string | null {
  const file = join(libraryDirectory, channel, "build.json");
  if (!existsSync(file)) {
    return null;
  }
  const build = JSON.parse(readFileSync(file, "utf8")) as { commit: string };
  return build.commit;
}

/**
 * Brings the build folder to a commit. Files are compared by content and only the changed ones
 * written, so that cargo, which goes by their times, rebuilds what changed and nothing else.
 */
function exportCommit(commit: string): void {
  mkdirSync(sourceDirectory, { recursive: true });
  const exported = mkdtempSync(join(buildsDirectory, "export-"));
  try {
    const archive = `${exported}.tar`;
    run("git", ["archive", "--output", archive, commit], { cwd: checkout });
    run("tar", ["-xf", archive, "-C", exported]);
    rmSync(archive);
    const kept = ["/target", "/node_modules", "/dist"].flatMap((path) => ["--exclude", path]);
    run("rsync", ["-rlpc", "--delete", ...kept, `${exported}/`, `${sourceDirectory}/`]);
  } finally {
    rmSync(exported, { recursive: true, force: true });
  }
}

/** Builds the bundle and the host in the build folder, which starts from this checkout's compiled crates. */
function build(): void {
  run("bun", ["install", "--frozen-lockfile"], { cwd: sourceDirectory });
  rmSync(join(sourceDirectory, "dist"), { recursive: true, force: true });
  run("bun", ["build.mjs"], { cwd: sourceDirectory });
  run("bash", ["scripts/host.sh"], { cwd: sourceDirectory, environment: { SHARED: join(checkout, "target") } });
}

/** Puts the built app in the channel's place. The folder is complete before it replaces the old one. */
function place(channel: Channel, commit: string): string {
  const target = join(libraryDirectory, channel);
  const next = `${target}.new`;
  rmSync(next, { recursive: true, force: true });
  mkdirSync(next, { recursive: true });
  copyFileSync(join(sourceDirectory, "target", "release", "grove_native"), join(next, "grove"));
  chmodSync(join(next, "grove"), 0o755);
  cpSync(join(sourceDirectory, "dist"), join(next, "app"), { recursive: true });
  writeFileSync(join(next, "build.json"), `${JSON.stringify({ channel, commit, source: resolve(checkout) }, null, 2)}\n`);

  const previous = `${target}.old`;
  rmSync(previous, { recursive: true, force: true });
  if (existsSync(target)) {
    renameSync(target, previous);
  }
  renameSync(next, target);
  rmSync(previous, { recursive: true, force: true });
  return target;
}

/** Puts the channel on the PATH and among the desktop's apps. */
function addLaunchers(channel: Channel, directory: string): void {
  const { id, title, icon } = CHANNELS[channel];
  const executable = join(directory, "grove");

  const link = join(homedir(), ".local", "bin", id);
  mkdirSync(dirname(link), { recursive: true });
  rmSync(link, { force: true });
  symlinkSync(executable, link);

  const applications = join(homedir(), ".local", "share", "applications");
  mkdirSync(applications, { recursive: true });
  const entry = [
    "[Desktop Entry]",
    "Type=Application",
    `Name=${title}`,
    "GenericName=Code Editor",
    "Comment=A code editor for working alongside agents",
    `Exec=${executable}`,
    `Icon=${join(directory, "app", "assets", icon)}`,
    "Terminal=false",
    "Categories=Development;",
    "Keywords=git;worktree;editor;agents;",
    "StartupNotify=true",
    `StartupWMClass=${id}`,
  ];
  writeFileSync(join(applications, `${id}.desktop`), `${entry.join("\n")}\n`);
}

/** Builds and installs a channel, unless it is already at the commit it would be built from. */
function install(channel: Channel, tag: string | undefined): void {
  const commit = commitFor(channel, tag);
  if (installedCommit(channel) === commit) {
    console.log(`${CHANNELS[channel].title} is already at ${commit.slice(0, 7)}`);
    return;
  }
  const startedAt = Date.now();
  exportCommit(commit);
  build();
  const directory = place(channel, commit);
  addLaunchers(channel, directory);
  const seconds = Math.round((Date.now() - startedAt) / 1000);
  console.log(`${CHANNELS[channel].title} is at ${commit.slice(0, 7)}, built in ${seconds}s: ${directory}`);
}

/** Has git rebuild the nightly after each commit on main. A hook of the user's own is left alone. */
function installHooks(): void {
  const hooks = run("git", ["rev-parse", "--path-format=absolute", "--git-path", "hooks"], { cwd: checkout });
  mkdirSync(hooks, { recursive: true });
  for (const name of HOOKS) {
    const file = join(hooks, name);
    if (existsSync(file) && readFileSync(file, "utf8") !== HOOK_TEXT) {
      throw new Error(`${file} is there already; have it call scripts/nightly-hook.sh`);
    }
    writeFileSync(file, HOOK_TEXT);
    chmodSync(file, 0o755);
  }
  console.log("each commit on main now rebuilds the nightly");
}

/**
 * Starts this script again holding a lock, since two installs would build in the same folder. One
 * that waited reads which commit is newest only then, so a row of commits is built once.
 */
function runLocked(): never {
  mkdirSync(buildsDirectory, { recursive: true });
  const command = [process.execPath, fileURLToPath(import.meta.url), ...process.argv.slice(2)];
  const finished = spawnSync("flock", [join(buildsDirectory, "lock"), ...command], {
    stdio: "inherit",
    env: { ...process.env, GROVE_INSTALL_LOCKED: "1" },
  });
  if (finished.status === null) {
    process.exit(1);
  }
  process.exit(finished.status);
}

/** Runs the command the user gave. */
function main(): void {
  const [command, tag] = process.argv.slice(2);
  if (command === "hook") {
    installHooks();
    return;
  }
  if (command !== "stable" && command !== "nightly") {
    console.error("usage: bun scripts/install.ts nightly | stable [tag] | hook");
    process.exit(2);
  }
  if (process.env.GROVE_INSTALL_LOCKED !== "1") {
    runLocked();
  }
  install(command, tag);
}

try {
  main();
} catch (error) {
  console.error(String(error));
  process.exit(1);
}
