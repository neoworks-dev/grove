// What the workspace asks of the native host (`src/worktrees.rs`). Kept apart from the service so
// the service runs under `bun test` with a fake.

import { invoke } from "@neoworks/svelte-gpui";
import type { RepoInfo, Worktree } from "../../../src/shared/types";

/** An opened repository, or a folder outside git with itself as its one worktree. */
export interface OpenedRepository {
  info: RepoInfo;
  worktrees: Worktree[];
}

export interface RepositoryHost {
  /** The repository a folder is in. Fails for a path that is not a folder. */
  open(path: string): Promise<OpenedRepository>;
  /** The worktrees of the repository whose root is at a path, read from git afresh. */
  worktrees(repoPath: string): Promise<Worktree[]>;
}

/** Git as the native host runs it. */
export function gpuiRepositoryHost(): RepositoryHost {
  return {
    open: (path) => invoke<OpenedRepository>("repository_open", { path }),
    worktrees: (repository) => invoke<Worktree[]>("git_worktrees", { repository }),
  };
}
