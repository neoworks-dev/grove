// The `pullReview` service: what the shown worktree is being reviewed against. When its branch
// belongs to an open pull request, or a base branch was picked by hand, the files are compared
// with the commit the branch left that base at, as GitHub's "Files changed" does, instead of with
// HEAD. Git changes lists those files, the gutter marks their lines, and the status bar names the
// base, so it is clear why a file with no edits of its own is listed.
//
// The pull request comes from `gh pr view`, asked again whenever the shown worktree changes or a
// branch was checked out. The base commit and the files come from the sidecar's `review:*` routes.
// State is plain fields with a change signal, never `$state`.

import { Service, type Context } from "@neoworks/extension-system";
import type { ReviewBase, ReviewFile, Worktree } from "../../../src/shared/types";
import { createChangeSignal, type ChangeSignal } from "../../kernel/reactive";
import type { BranchChoice } from "../checkout/model";
import type { GhRunner } from "../github/client";
import type { ReviewedChanges } from "../git-changes/service";
import { baseCommitLabel, branchKey, parseBranchPull, pullKey, reviewTitle, statusText, type ActiveReview } from "./model";

export type { ActiveReview } from "./model";

declare module "@neoworks/extension-system" {
  interface Context {
    pullReview: PullReviewService;
  }
}

/** How long file system events are gathered before the files are read again. */
const FILES_DELAY_MS = 500;

/** What the service asks of the checkout plugin. */
export interface ReviewCheckout {
  /** The branches of the shown worktree's repository, for choosing a base. */
  branches(): Promise<BranchChoice[]>;
  /** Hears when a branch was checked out. Returns the function that stops. */
  onChanged(listener: () => void): () => void;
}

export interface PullReviewDeps {
  runGh: GhRunner;
  checkout: ReviewCheckout;
  /** Hears of changes to files on disk. Returns the function that stops. */
  onFilesChanged: (handler: () => void) => () => void;
}

/** What is known of a worktree's review before its base commit is read. */
interface ReviewTarget {
  key: string;
  number: number | null;
  baseBranch: string;
  /** Whether to bring the base branch up to date first, which a pull request wants and a branch picked by hand does not. */
  fetch: boolean;
}

export class PullReviewService extends Service {
  /** The review of each worktree that has one, by the worktree's path. */
  private reviews = new Map<string, ActiveReview>();
  /** The base branch picked by hand for each worktree, which is kept instead of looking for a pull request. */
  private pickedBases = new Map<string, string>();
  private changes: ChangeSignal = createChangeSignal();
  private baseListeners = new Set<() => void>();
  private filesTimer: ReturnType<typeof setTimeout> | undefined;
  /** The newest detection, so one that is overtaken drops what it read. */
  private detections = 0;
  private busyNow = false;
  private noticeText = "";

  constructor(
    ctx: Context,
    private deps: PullReviewDeps,
  ) {
    super(ctx, "pullReview");
    ctx.effect(() => this.ctx.workspace.onSelectionChange(() => void this.detect()), "pullReview.selection");
    ctx.effect(() => deps.checkout.onChanged(() => void this.detect()), "pullReview.checkout");
    ctx.effect(() => deps.onFilesChanged(() => this.scheduleFilesRead()), "pullReview.files");
    ctx.effect(() => () => clearTimeout(this.filesTimer), "pullReview.timer");
    void this.detect();
  }

  /** The review of the shown worktree, or null when it has none. Reactive. */
  active(): ActiveReview | null {
    this.changes.track();
    const worktree = this.ctx.workspace.selectedWorktree();
    if (worktree === null) {
      return null;
    }
    const review = this.reviews.get(worktree.path);
    if (review === undefined) {
      return null;
    }
    return review;
  }

  /** The commit a file's changes are shown against, or null for a file that no review covers. */
  baseCommitFor(path: string): string | null {
    const review = this.active();
    if (review === null || !isInside(review.worktreePath, path)) {
      return null;
    }
    return review.baseCommit;
  }

  /** The review as Git changes lists it, or null when the shown worktree has none. Reactive. */
  reviewedChanges(): ReviewedChanges | null {
    const review = this.active();
    if (review === null) {
      return null;
    }
    return {
      title: reviewTitle(review),
      baseLabel: baseCommitLabel(review),
      baseCommit: review.baseCommit,
      files: review.files,
    };
  }

  /** What the status bar says of the review, or an empty string without one. Reactive. */
  status(): string {
    const review = this.active();
    if (review === null) {
      return "";
    }
    return statusText(review);
  }

  /** Why the last attempt to start or change a review failed, or an empty string. Reactive. */
  notice(): string {
    this.changes.track();
    return this.noticeText;
  }

  /** Dismisses the notice. */
  clearNotice(): void {
    this.noticeText = "";
    this.changes.notify();
  }

  /** Hears when the commit a review compares with may have changed, or a review began or ended. Returns the function that stops. */
  onBaseChanged(listener: () => void): () => void {
    this.baseListeners.add(listener);
    return () => {
      this.baseListeners.delete(listener);
    };
  }

  /**
   * Looks for what the shown worktree is to be reviewed against: the base picked by hand, else the
   * open pull request of its branch. A worktree with neither has no review. Failing to ask `gh`
   * (not installed, not logged in, offline) is the same as there being no pull request.
   */
  async detect(): Promise<void> {
    const worktree = this.ctx.workspace.selectedWorktree();
    this.detections += 1;
    const detection = this.detections;
    if (worktree === null || this.ctx.workspace.isPlainFolder()) {
      return;
    }
    const target = await this.targetOf(worktree);
    if (detection !== this.detections) {
      return;
    }
    if (target === null) {
      this.drop(worktree.path);
      return;
    }
    try {
      await this.load(worktree, target);
    } catch (error) {
      this.drop(worktree.path);
      this.say(describeError(error));
    }
  }

  /** Asks which branch to compare the shown worktree with, in the palette, and starts that review. */
  async chooseBase(): Promise<void> {
    const worktree = this.ctx.workspace.selectedWorktree();
    if (worktree === null || this.ctx.workspace.isPlainFolder()) {
      this.say("Open a repository first.");
      return;
    }
    try {
      const choices = await this.deps.checkout.branches();
      const items = choices.map((choice) => ({ id: choice.name, title: choice.name, detail: choice.subject }));
      const picked = await this.ctx.palette.pick(items, { placeholder: "Compare with the branch" });
      if (picked === undefined) {
        return;
      }
      this.pickedBases.set(worktree.path, picked.id);
      await this.load(worktree, { key: branchKey(picked.id), number: null, baseBranch: picked.id, fetch: false });
    } catch (error) {
      this.say(describeError(error));
    }
  }

  /** Ends the shown worktree's review, and goes back to looking for a pull request. */
  async stop(): Promise<void> {
    const worktree = this.ctx.workspace.selectedWorktree();
    if (worktree === null) {
      return;
    }
    this.pickedBases.delete(worktree.path);
    this.drop(worktree.path);
    await this.detect();
  }

  /** The pull request of a worktree's branch, or the base picked by hand, as what to review against. */
  private async targetOf(worktree: Worktree): Promise<ReviewTarget | null> {
    const picked = this.pickedBases.get(worktree.path);
    if (picked !== undefined) {
      return { key: branchKey(picked), number: null, baseBranch: picked, fetch: false };
    }
    const answer = await this.deps.runGh({
      args: ["pr", "view", "--json", "number,baseRefName,state"],
      cwd: worktree.path,
    });
    if (answer.error !== null) {
      return null;
    }
    const pull = parseBranchPull(answer.stdout);
    if (pull === null) {
      return null;
    }
    return { key: pullKey(pull.number), number: pull.number, baseBranch: pull.baseBranch, fetch: true };
  }

  /** Reads where the worktree's branch left the base and which files differ, and makes that its review. */
  private async load(worktree: Worktree, target: ReviewTarget): Promise<void> {
    const base = await this.ctx.sidecar.call<ReviewBase>("review:mergeBase", worktree.id, target.baseBranch, target.fetch);
    const files = await this.ctx.sidecar.call<ReviewFile[]>("review:files", worktree.id, base.commit);
    const review: ActiveReview = {
      worktreeId: worktree.id,
      worktreePath: worktree.path,
      key: target.key,
      number: target.number,
      baseBranch: target.baseBranch,
      baseRef: base.ref,
      baseCommit: base.commit,
      files,
    };
    const known = this.reviews.get(worktree.path);
    this.reviews.set(worktree.path, review);
    this.changes.notify();
    if (known === undefined || known.baseCommit !== review.baseCommit || known.key !== review.key) {
      this.announceBase();
    }
  }

  /** Forgets a worktree's review. */
  private drop(worktreePath: string): void {
    if (!this.reviews.delete(worktreePath)) {
      return;
    }
    this.changes.notify();
    this.announceBase();
  }

  /** Tells the listeners that what reviews compare with changed. */
  private announceBase(): void {
    for (const listener of [...this.baseListeners]) {
      listener();
    }
  }

  /** Gathers a burst of file system events into one read of the review's files. */
  private scheduleFilesRead(): void {
    clearTimeout(this.filesTimer);
    this.filesTimer = setTimeout(() => void this.readFiles(), FILES_DELAY_MS);
  }

  /** Reads the files that differ from the base again, for the shown worktree's review. */
  private async readFiles(): Promise<void> {
    const review = this.active();
    if (review === null) {
      return;
    }
    if (this.busyNow) {
      this.scheduleFilesRead();
      return;
    }
    this.busyNow = true;
    try {
      const files = await this.ctx.sidecar.call<ReviewFile[]>("review:files", review.worktreeId, review.baseCommit);
      this.replaceFiles(review, files);
    } catch (error) {
      this.ctx.logger.warn(`pull review: could not read the files again: ${describeError(error)}`);
    } finally {
      this.busyNow = false;
    }
  }

  /** Puts a newly read file list into a review, notifying only when it differs. */
  private replaceFiles(review: ActiveReview, files: ReviewFile[]): void {
    const current = this.reviews.get(review.worktreePath);
    if (current !== review || JSON.stringify(current.files) === JSON.stringify(files)) {
      return;
    }
    this.reviews.set(review.worktreePath, { ...review, files });
    this.changes.notify();
  }

  /** Sets the notice. */
  private say(text: string): void {
    this.noticeText = text;
    this.changes.notify();
  }
}

/** Whether a path is the directory or lies inside it. */
function isInside(directory: string, path: string): boolean {
  const prefix = directory.replace(/\/+$/, "");
  return path === prefix || path.startsWith(`${prefix}/`);
}

/** An error as the sentence to show for it. */
function describeError(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}
