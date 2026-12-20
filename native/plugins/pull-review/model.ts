// What the pull review plugin works out as plain functions: which pull request `gh` says a branch
// belongs to, and the words that say what a review compares with. No host and no state, so it
// runs under `bun test`.

import type { ReviewFile } from "../../../src/shared/types";
import { buildChangeTree, type ChangeTreeNode } from "../explorer/changeTree";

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
  /** Where the branch left the base, which the whole review is measured from. */
  baseCommit: string;
  /** The commit the person last finished this review at, or null when they never did. */
  lastReviewed: string | null;
  /** How many commits the branch has on top of that one, or null when that is not known, such as when the commit is gone. */
  newCommits: number | null;
  /** What the files are compared with: the base commit for the whole review, or the commit last reviewed for what is new. */
  compare: "base" | "since";
  /** The files that differ from the commit being compared with. */
  files: ReviewFile[];
  /** The files marked as viewed, by path, each with the content it was viewed at. A file whose content moved on is not in it. */
  viewed: ViewedMarks;
}

/** The files marked as viewed, by path, each with the blob its content had when it was marked. */
export type ViewedMarks = Record<string, string>;

/** Whether a file is marked as viewed at the content it has now. */
export function isViewedFile(marks: ViewedMarks, file: ReviewFile): boolean {
  return marks[file.path] === file.blob;
}

/** The marks that still hold: those of files that are still listed with the content they were viewed at. */
export function currentMarks(marks: ViewedMarks, files: ReviewFile[]): ViewedMarks {
  const kept: ViewedMarks = {};
  for (const file of files) {
    if (isViewedFile(marks, file)) {
      kept[file.path] = file.blob;
    }
  }
  return kept;
}

/** The files not yet viewed, in the order the tree lists them. */
export function unviewedFiles(files: ReviewFile[], marks: ViewedMarks): ReviewFile[] {
  return inTreeOrder(files).filter((file) => !isViewedFile(marks, file));
}

/**
 * The file to read next: the first one after `afterPath` in the order of the tree that is not
 * viewed, going back to the first of them after the last. Null when every file is viewed. With no
 * `afterPath`, it is the first unviewed file.
 */
export function nextUnviewedFile(files: ReviewFile[], marks: ViewedMarks, afterPath: string | null): ReviewFile | null {
  const unviewed = unviewedFiles(files, marks);
  if (unviewed.length === 0) {
    return null;
  }
  if (afterPath === null) {
    return unviewed[0];
  }
  const order = inTreeOrder(files).map((file) => file.path);
  const afterIndex = order.indexOf(afterPath);
  if (afterIndex < 0) {
    return unviewed[0];
  }
  const later = unviewed.find((file) => order.indexOf(file.path) > afterIndex);
  if (later !== undefined) {
    return later;
  }
  return unviewed[0];
}

/** How many files are left, as the heading says it: "3 of 5 left", or "all 5 viewed". */
export function remainingText(total: number, remaining: number): string {
  if (remaining === 0) {
    return `all ${total} viewed`;
  }
  return `${remaining} of ${total} left`;
}

/** The files in the order Git changes lists them: folders before files, each by name, all the way down. */
function inTreeOrder(files: ReviewFile[]): ReviewFile[] {
  const tree = buildChangeTree(files.map((file) => ({ path: file.path, item: file })));
  const ordered: ReviewFile[] = [];
  collectFiles(tree, ordered);
  return ordered;
}

/** Adds the files below the nodes to a list, in the order the nodes are drawn. */
function collectFiles(nodes: ChangeTreeNode<ReviewFile>[], into: ReviewFile[]): void {
  for (const node of nodes) {
    if (node.item !== undefined) {
      into.push(node.item);
    }
    collectFiles(node.children, into);
  }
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

/** The commit the files of a review are compared with: the last reviewed one when only what is new is shown, else where the branch left its base. */
export function compareCommit(review: Pick<ActiveReview, "baseCommit" | "lastReviewed" | "compare">): string {
  if (review.compare === "since" && review.lastReviewed !== null) {
    return review.lastReviewed;
  }
  return review.baseCommit;
}

/** What the diffs call their old side: the merge base, which is not any branch's tip, or the commit last reviewed. */
export function baseCommitLabel(review: Pick<ActiveReview, "baseBranch" | "baseCommit" | "lastReviewed" | "compare">): string {
  if (review.compare === "since" && review.lastReviewed !== null) {
    return `last review @ ${shortCommit(review.lastReviewed)}`;
  }
  return `${review.baseBranch} @ ${shortCommit(review.baseCommit)}`;
}

/** What the heading over a review's files says it is: the review, or "Since last review" when only what is new is listed, which the status bar says more of. */
export function sectionTitle(review: Pick<ActiveReview, "number" | "baseBranch" | "compare">): string {
  if (review.compare === "since") {
    return "Since last review";
  }
  return reviewTitle(review);
}

/** The status bar's words: which review is on, what it is compared with, how many files it touches, and how much is new since it was last finished. */
export function statusText(review: ActiveReview): string {
  let files = `${review.files.length} files`;
  if (review.files.length === 1) {
    files = "1 file";
  }
  if (review.compare === "since") {
    return `${reviewTitle(review)} since your last review (${baseCommitLabel(review)}), ${files}`;
  }
  let text = `${reviewTitle(review)} against ${baseCommitLabel(review)}, ${files}`;
  if (review.number === null) {
    text = `Comparing with ${baseCommitLabel(review)}, ${files}`;
  }
  if (review.newCommits !== null && review.newCommits > 0) {
    text += `, ${commitCountWords(review.newCommits)} since your last review`;
  }
  return text;
}

/** "1 new commit", "3 new commits". */
export function commitCountWords(count: number): string {
  if (count === 1) {
    return "1 new commit";
  }
  return `${count} new commits`;
}

/** The review key for a pull request, and for a branch picked by hand. */
export function pullKey(number: number): string {
  return `pull:${number}`;
}

/** The review key for a base branch picked by hand. */
export function branchKey(baseBranch: string): string {
  return `branch:${baseBranch}`;
}
