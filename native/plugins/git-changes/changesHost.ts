// What the Git changes view and the explorer ask git about a whole worktree, through the native
// host's commands (`src/changes.rs`). Kept apart from the services so they run under `bun test`
// with a fake.

import { invoke } from "@neoworks/svelte-gpui";
import type { DiffFile } from "../../../src/shared/types";

/** Git on a worktree, named by the path of its root. File paths are relative to it. */
export interface ChangesHost {
  /** The staged, unstaged and untracked files. A file with staged and unstaged changes is in it twice. */
  changedFiles(worktreePath: string): Promise<DiffFile[]>;
  /** Puts files into the index as they are on disk. */
  stage(worktreePath: string, paths: string[]): Promise<void>;
  /** Takes files out of the index, keeping their changes on disk. */
  unstage(worktreePath: string, paths: string[]): Promise<void>;
  /** Commits what is staged, and answers git's summary. */
  commit(worktreePath: string, message: string): Promise<string>;
}

/** Git as the native host runs it. */
export function gpuiChangesHost(): ChangesHost {
  return {
    changedFiles: (worktree) => invoke<DiffFile[]>("git_changed_files", { worktree }),
    stage: async (worktree, paths) => {
      await invoke("git_stage", { worktree, paths });
    },
    unstage: async (worktree, paths) => {
      await invoke("git_unstage", { worktree, paths });
    },
    commit: (worktree, message) => invoke<string>("git_commit", { worktree, message }),
  };
}
