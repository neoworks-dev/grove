// What the worktrees plugin asks of the native host (`src/worktrees.rs`). Kept apart from the
// service so the service runs under `bun test` with a fake.

import { invoke } from "@neoworks/svelte-gpui";
import type { Worktree } from "../../../src/shared/types";
import type { CommandResult, SetupHost } from "./setup";

/** A worktree to make. */
export interface NewWorktree {
  /** The root of the repository. */
  repository: string;
  /** Where worktrees go, counted from the repository's root. */
  directory: string;
  /** Its directory's name in there. */
  name: string;
  /** The branch or commit it starts at. */
  base: string;
  /** The new branch it is on; without one it is on the commit alone. */
  branch?: string;
}

/** The commits a worktree and its base branch each have that the other lacks. */
export interface BasePosition {
  ahead: number;
  behind: number;
}

/** What a worktree has beside its base branch and its last commit. */
export interface WorktreeComparison {
  /** Null when there is no such base branch. */
  position: BasePosition | null;
  /** The lines added and removed that are not committed yet. */
  added: number;
  removed: number;
}

export interface WorktreesHost {
  /** Makes a worktree, and fails with what git says when it refuses. */
  create(worktree: NewWorktree): Promise<Worktree>;
  /** Removes a worktree and keeps its branch. Git refuses one with uncommitted changes unless `force` is set. */
  remove(repository: string, path: string, force: boolean): Promise<void>;
  /** Compares a worktree with a base branch, and with its last commit. */
  compare(worktreePath: string, base: string): Promise<WorktreeComparison>;
  /** Copies the env files git does not track from one worktree to another, and answers which. */
  copyEnvFiles(from: string, to: string): Promise<string[]>;
}

/** The native host's command for running a worktree's setup (`src/setup.rs`). */
export function gpuiSetupHost(): SetupHost {
  return {
    runCommand: (command, directory, environment) => invoke<CommandResult>("setup_run", { command, directory, environment }),
  };
}

/** The native host's worktree commands. */
export function gpuiWorktreesHost(): WorktreesHost {
  return {
    create: (worktree) => invoke<Worktree>("git_worktree_create", worktree),
    remove: async (repository, path, force) => {
      await invoke("git_worktree_remove", { repository, path, force });
    },
    compare: (worktree, base) => invoke<WorktreeComparison>("git_worktree_compare", { worktree, base }),
    copyEnvFiles: (from, to) => invoke<string[]>("worktree_copy_env", { from, to }),
  };
}
