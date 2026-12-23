#!/usr/bin/env bun
// Runs Grove for development: the bundler that rebuilds on every source change, and the host that
// reloads each build. The two end together, so no bundler is left behind when Grove is closed,
// the task is interrupted or its terminal goes away.
//
//   bun scripts/dev.ts [arguments for the host]

import { spawn, type ChildProcess } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const checkout = join(dirname(fileURLToPath(import.meta.url)), "..");
const HOST = "./target/release/grove_native";
const BUNDLE = "dist/grove-native.js";

/** Starts a program in the checkout, sharing this one's terminal. */
function start(program: string, args: string[]): ChildProcess {
  return spawn(program, args, { cwd: checkout, stdio: "inherit" });
}

const bundler = start("bun", ["build.mjs", "--watch"]);
const host = start(HOST, ["--bundle", BUNDLE, "--watch", ...process.argv.slice(2)]);

/** Ends both programs, then this one with `status`. */
function finish(status: number): void {
  bundler.kill();
  host.kill();
  process.exit(status);
}

for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
  process.on(signal, () => finish(1));
}

host.on("error", (error) => {
  console.error(`could not start ${HOST}: ${error.message}`);
  finish(1);
});
bundler.on("error", (error) => {
  console.error(`could not start the bundler: ${error.message}`);
  finish(1);
});
host.on("exit", (code) => {
  // A host that a signal ended has no exit code.
  if (code === null) {
    finish(1);
    return;
  }
  finish(code);
});
