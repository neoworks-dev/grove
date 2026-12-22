// What the pull review plugin asks git through the native host (`src/pull_review.rs`). Kept apart
// from the service so the service runs under `bun test` with a fake.

import { invoke } from "@neoworks/svelte-gpui";
import type { CommitsSince, ReviewBase, ReviewFile } from "../../../src/shared/types";

export interface ReviewHost {
  /** Where a worktree's branch left a base branch, whose remote copy `fetch` brings up to date first. Fails with a sentence when they share no history. */
  mergeBase(worktreePath: string, baseBranch: string, fetch: boolean): Promise<ReviewBase>;
  /** The files that differ between a commit and the working tree. */
  files(worktreePath: string, commit: string): Promise<ReviewFile[]>;
  /** The commit a worktree has checked out. */
  head(worktreePath: string): Promise<string>;
  /** How many commits a worktree's branch has that a commit does not. */
  commitsSince(worktreePath: string, commit: string): Promise<CommitsSince>;
  /** The same for the head of a pull request, which is fetched when it is not in the repository yet. */
  commitsOnPullSince(worktreePath: string, commit: string, pullHead: string, pullNumber: number): Promise<CommitsSince>;
  /** Keeps a commit from being garbage collected, under a name. */
  keepCommit(worktreePath: string, name: string, commit: string): Promise<void>;
}

/** Git as the native host runs it. */
export function gpuiReviewHost(): ReviewHost {
  return {
    mergeBase: (worktree, base, fetch) => invoke<ReviewBase>("review_merge_base", { worktree, base, fetch }),
    files: (worktree, commit) => invoke<ReviewFile[]>("review_files", { worktree, commit }),
    head: (worktree) => invoke<string>("review_head", { worktree }),
    commitsSince: (worktree, commit) => invoke<CommitsSince>("review_commits_since", { worktree, commit }),
    commitsOnPullSince: (worktree, commit, tip, pull) => invoke<CommitsSince>("review_commits_since", { worktree, commit, tip, pull }),
    keepCommit: async (worktree, name, commit) => {
      await invoke("review_keep_commit", { worktree, name, commit });
    },
  };
}
