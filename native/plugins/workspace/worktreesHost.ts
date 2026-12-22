// What the workspace asks git about a repository's worktrees, through the native host's commands
// (`src/worktrees.rs`). Kept apart from the service so the service runs under `bun test` with a fake.

import { invoke } from "@neoworks/svelte-gpui";
import type { Worktree } from "../../../src/shared/types";

export interface WorktreesHost {
  /** The worktrees of the repository whose root is at a path, read from git afresh. */
  list(repoPath: string): Promise<Worktree[]>;
}

/** Git as the native host runs it. */
export function gpuiWorktreesHost(): WorktreesHost {
  return {
    list: (repository) => invoke<Worktree[]>("git_worktrees", { repository }),
  };
}
