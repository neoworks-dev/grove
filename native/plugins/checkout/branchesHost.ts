// What the checkout plugin asks git about branches, through the native host's commands
// (`src/branches.rs`). Kept apart from the service so the service runs under `bun test` with a fake.

import { invoke } from "@neoworks/svelte-gpui";
import type { Branches } from "./model";

/** Git's branches, in a worktree named by the path of its root. */
export interface BranchesHost {
  /** The local and the remote-tracking branches of the worktree's repository. */
  branches(worktreePath: string): Promise<Branches>;
  /** Checks a branch out. A remote-tracking one is checked out as the local branch that tracks it. */
  switchTo(worktreePath: string, branch: string, remote: boolean): Promise<void>;
}

/** Git as the native host runs it. */
export function gpuiBranchesHost(): BranchesHost {
  return {
    branches: (worktree) => invoke<Branches>("git_branches", { worktree }),
    switchTo: async (worktree, branch, remote) => {
      await invoke("git_switch", { worktree, branch, remote });
    },
  };
}
