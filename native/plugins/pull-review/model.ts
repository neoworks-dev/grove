// What the pull review plugin works out as plain functions: which pull request `gh` says a branch
// belongs to, and the words that say what a review compares with. No host and no state, so it
// runs under `bun test`.

import type { ReviewFile } from "../../../src/shared/types";

/** What a review of a worktree compares the working tree with. */
export interface ActiveReview {
  /** The worktree being reviewed. */
  worktreeId: string;
  worktreePath: string;
  /** Names the review, which is how its marks are kept: `pull:12`, or `branch:origin/main` for one chosen by hand. */
  key: string;
  /** The pull request's number; null for a base picked by hand. */
  number: number | null;
  /** The branch the changes are measured from, such as `main`. */
  baseBranch: string;
  /** The ref that branch was found at, such as `origin/main`. */
  baseRef: string;
  /** The commit the files are compared with: where the branch left the base. */
  baseCommit: string;
  /** The files that differ from that commit. */
  files: ReviewFile[];
}

/** The pull request `gh pr view` names for a branch. A merged or closed one counts: its changes are still worth reading. */
export interface BranchPull {
  number: number;
  baseBranch: string;
}

/** The pull request `gh pr view --json number,baseRefName` printed, or null when it is not one. */
export function parseBranchPull(stdout: string): BranchPull | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) {
    return null;
  }
  const fields = parsed as Record<string, unknown>;
  if (typeof fields.number !== "number" || typeof fields.baseRefName !== "string") {
    return null;
  }
  if (fields.baseRefName === "") {
    return null;
  }
  return { number: fields.number, baseBranch: fields.baseRefName };
}

/** The first seven characters of a commit's id, as people write them. */
export function shortCommit(commit: string): string {
  return commit.slice(0, 7);
}

/** What a review is called: "Pull request #12", or "Changes from main" for a base picked by hand. */
export function reviewTitle(review: Pick<ActiveReview, "number" | "baseBranch">): string {
  if (review.number !== null) {
    return `Pull request #${review.number}`;
  }
  return `Changes from ${review.baseBranch}`;
}

/** What the diffs call their old side: the merge base, which is not any branch's tip. */
export function baseCommitLabel(review: Pick<ActiveReview, "baseBranch" | "baseCommit">): string {
  return `${review.baseBranch} @ ${shortCommit(review.baseCommit)}`;
}

/** The status bar's words: which review is on, what it is compared with, and how many files it touches. */
export function statusText(review: ActiveReview): string {
  let files = `${review.files.length} files`;
  if (review.files.length === 1) {
    files = "1 file";
  }
  if (review.number === null) {
    return `Comparing with ${baseCommitLabel(review)}, ${files}`;
  }
  return `${reviewTitle(review)} against ${baseCommitLabel(review)}, ${files}`;
}

/** The review key for a pull request, and for a branch picked by hand. */
export function pullKey(number: number): string {
  return `pull:${number}`;
}

/** The review key for a base branch picked by hand. */
export function branchKey(baseBranch: string): string {
  return `branch:${baseBranch}`;
}
