// The `pullReview` service: what the shown worktree is being reviewed against. When its branch
// belongs to an open pull request, or a base branch was picked by hand, the files are compared
// with the commit the branch left that base at, as GitHub's "Files changed" does, instead of with
// HEAD. Git changes lists those files, the gutter marks their lines, and the status bar names the
// base, so it is clear why a file with no edits of its own is listed.
//
// The pull request comes from `gh pr view`, asked again whenever the shown worktree changes or a
// branch was checked out. The base commit and the files come from the sidecar's `review:*` routes.
// State is plain fields with a change signal, never `$state`.
//
// A pull request can also be reviewed in a worktree of its own, so the branch being worked on is
// left as it is. The worktree is named `pr-<number>`, and closing the review removes it again.

import { Service, type Context } from "@neoworks/extension-system";
import type { ReviewBase, ReviewFile, Worktree } from "../../../src/shared/types";
import { createChangeSignal, type ChangeSignal } from "../../kernel/reactive";
import type { BranchChoice } from "../checkout/model";
import type { GhRunner } from "../github/client";
import type { ReviewedChanges } from "../git-changes/service";
import {
  baseCommitLabel,
  branchKey,
  currentMarks,
  isViewedFile,
  nextUnviewedFile,
  parseBranchPull,
  pullKey,
  remainingText,
  reviewTitle,
  statusText,
  unviewedFiles,
  type ActiveReview,
  type ViewedMarks,
} from "./model";
import { reviewId, type ViewedStore } from "./store";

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

/** What the service asks of the worktrees plugin. */
export interface ReviewWorktrees {
  /** Makes a worktree with no branch, for a branch to be checked out in. Rejects with a sentence when git refuses. */
  createDetached(name: string): Promise<Worktree>;
  /** Removes a worktree, keeping its branch. Rejects with a sentence when it has changes that are not committed. */
  removeClean(worktree: Worktree): Promise<void>;
}

export interface PullReviewDeps {
  runGh: GhRunner;
  checkout: ReviewCheckout;
  worktrees: ReviewWorktrees;
  /** Keeps the files marked as viewed between runs. */
  store: ViewedStore;
  /** Brings the Git changes view to the front, which is where a review's files are listed. */
  showChanges: () => void;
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
      viewed: viewedPathsOf(review),
      summary: remainingText(review.files.length, unviewedFiles(review.files, review.viewed).length),
    };
  }

  /** The paths of the files the shown worktree's review has marked as viewed, or null when it is not a review of pull request `number`. Reactive. */
  viewedPathsOfPull(number: number): ReadonlySet<string> | null {
    const review = this.active();
    if (review === null || review.number !== number) {
      return null;
    }
    return viewedPathsOf(review);
  }

  /** How many of the review's files are not yet viewed; zero without a review. Reactive. */
  remaining(): number {
    const review = this.active();
    if (review === null) {
      return 0;
    }
    return unviewedFiles(review.files, review.viewed).length;
  }

  /**
   * Marks a file of the shown worktree's review, by its path from the worktree's root, as viewed
   * at the content it has now, or takes the mark away. The mark is kept for the next run. A file
   * that is not in the review is left alone.
   */
  setViewed(path: string, viewed: boolean): void {
    const review = this.active();
    if (review === null) {
      return;
    }
    const file = review.files.find((candidate) => candidate.path === path);
    if (file === undefined) {
      return;
    }
    const marks = { ...review.viewed };
    if (viewed) {
      marks[path] = file.blob;
    } else {
      delete marks[path];
    }
    this.replaceMarks(review, marks);
  }

  /** Marks the file at an absolute path as viewed, or takes the mark away when it is. Resolves to false when the path is not in the review. */
  toggleViewedAt(absolutePath: string): boolean {
    const review = this.active();
    const path = this.relativePath(absolutePath);
    if (review === null || path === null) {
      return false;
    }
    const file = review.files.find((candidate) => candidate.path === path);
    if (file === undefined) {
      return false;
    }
    this.setViewed(path, !isViewedFile(review.viewed, file));
    return true;
  }

  /** The path from the review worktree's root of a file in it, or null for any other. */
  relativePath(absolutePath: string): string | null {
    const review = this.active();
    if (review === null) {
      return null;
    }
    const prefix = `${review.worktreePath.replace(/\/+$/, "")}/`;
    if (!absolutePath.startsWith(prefix)) {
      return null;
    }
    return absolutePath.slice(prefix.length);
  }

  /** The next file to read after `afterPath` (from the worktree's root), going back to the first once the last is passed; null when all are viewed. */
  nextUnviewed(afterPath: string | null): ReviewFile | null {
    const review = this.active();
    if (review === null) {
      return null;
    }
    return nextUnviewedFile(review.files, review.viewed, afterPath);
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

  /** Tells the person something in the status bar, as the review's own commands do. */
  tell(text: string): void {
    this.say(text);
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
   * pull request of its branch. A worktree with neither has no review. Failing to ask `gh`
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

  /**
   * Reviews a pull request of the open folder's repository in a worktree of its own, and shows
   * that worktree with the pull request's changes in Git changes. The worktree starts without a
   * branch, and `gh pr checkout` run inside it fetches the pull request's branch, which also
   * finds the branch of a fork. A pull request that already has its worktree is shown again as it
   * is. When the checkout fails the worktree is removed again. Resolves to the worktree's name,
   * and rejects with a sentence for the person.
   */
  async reviewPullRequest(number: number): Promise<string> {
    const name = reviewWorktreeName(number);
    const known = this.ctx.workspace.worktrees().find((candidate) => candidate.name === name);
    if (known !== undefined) {
      await this.showReview(known);
      return name;
    }
    const created = await this.deps.worktrees.createDetached(name);
    await this.checkOutInto(created, number);
    await this.ctx.workspace.refreshWorktrees();
    await this.showReview(created);
    return name;
  }

  /** Whether the shown worktree was opened for a pull request's review, so closing the review can remove it. Reactive. */
  canClose(): boolean {
    return this.closableWorktree() !== null;
  }

  /**
   * Ends the review of a pull request that has a worktree of its own: shows the repository's main
   * worktree again and removes the review's worktree, keeping its branch. A worktree with changes
   * that are not committed is refused, with a sentence, and left alone.
   */
  async closeReview(): Promise<void> {
    const worktree = this.closableWorktree();
    if (worktree === null) {
      throw new Error("This is not a worktree opened for reviewing a pull request.");
    }
    const main = this.ctx.workspace.worktrees().find((candidate) => candidate.isMain);
    if (main === undefined) {
      throw new Error("There is no main worktree to go back to.");
    }
    await this.deps.worktrees.removeClean(worktree);
    this.drop(worktree.path);
    await this.ctx.workspace.selectWorktree(main.id);
  }

  /** Closes the review for the palette, putting a refusal in the status bar since nothing is waiting for the answer. */
  async closeReviewFromCommand(): Promise<void> {
    try {
      await this.closeReview();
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

  /** The shown worktree when it is the one a pull request's review was opened in, else null. */
  private closableWorktree(): Worktree | null {
    const review = this.active();
    const worktree = this.ctx.workspace.selectedWorktree();
    if (review === null || worktree === null || review.number === null || worktree.isMain) {
      return null;
    }
    if (worktree.name !== reviewWorktreeName(review.number)) {
      return null;
    }
    return worktree;
  }

  /** Runs `gh pr checkout` in a new worktree; when it fails the worktree is removed again and the failure is thrown. */
  private async checkOutInto(worktree: Worktree, number: number): Promise<void> {
    const answer = await this.deps.runGh({ args: ["pr", "checkout", String(number)], cwd: worktree.path });
    if (answer.error === null) {
      return;
    }
    try {
      await this.deps.worktrees.removeClean(worktree);
    } catch (error) {
      this.ctx.logger.warn(`pull review: could not remove ${worktree.name} again: ${describeError(error)}`);
    }
    throw new Error(`Could not check out pull request #${number}: ${answer.error.message}`);
  }

  /** Shows a worktree, finds its pull request, and brings its changes to the front. */
  private async showReview(worktree: Worktree): Promise<void> {
    await this.ctx.workspace.selectWorktree(worktree.id);
    await this.detect();
    if (this.active() === null) {
      throw new Error(`${worktree.name} is open, but what it changes could not be worked out. ${this.noticeText}`.trim());
    }
    this.deps.showChanges();
  }

  /** The pull request of a worktree's branch, or the base picked by hand, as what to review against. */
  private async targetOf(worktree: Worktree): Promise<ReviewTarget | null> {
    const picked = this.pickedBases.get(worktree.path);
    if (picked !== undefined) {
      return { key: branchKey(picked), number: null, baseBranch: picked, fetch: false };
    }
    const answer = await this.deps.runGh({
      args: ["pr", "view", "--json", "number,baseRefName"],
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
    const known = this.reviews.get(worktree.path);
    const saved = await this.savedMarks(known, worktree.path, target.key);
    const review: ActiveReview = {
      worktreeId: worktree.id,
      worktreePath: worktree.path,
      key: target.key,
      number: target.number,
      baseBranch: target.baseBranch,
      baseRef: base.ref,
      baseCommit: base.commit,
      files,
      viewed: currentMarks(saved, files),
    };
    this.reviews.set(worktree.path, review);
    this.changes.notify();
    if (Object.keys(review.viewed).length !== Object.keys(saved).length) {
      this.persist(review);
    }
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
      this.replaceFiles(review.worktreePath, review.baseCommit, files);
    } catch (error) {
      this.ctx.logger.warn(`pull review: could not read the files again: ${describeError(error)}`);
    } finally {
      this.busyNow = false;
    }
  }

  /**
   * Puts a newly read file list into a worktree's review, notifying only when something differs.
   * A file whose content changed, or that is not listed any more, loses its viewed mark, so it
   * comes back into the queue.
   */
  private replaceFiles(worktreePath: string, baseCommit: string, files: ReviewFile[]): void {
    const current = this.reviews.get(worktreePath);
    if (current === undefined || current.baseCommit !== baseCommit) {
      return;
    }
    const marks = currentMarks(current.viewed, files);
    const sameFiles = JSON.stringify(current.files) === JSON.stringify(files);
    const sameMarks = Object.keys(marks).length === Object.keys(current.viewed).length;
    if (sameFiles && sameMarks) {
      return;
    }
    const replaced = { ...current, files, viewed: marks };
    this.reviews.set(worktreePath, replaced);
    this.changes.notify();
    if (!sameMarks) {
      this.persist(replaced);
    }
  }

  /** The marks a review had before: those in memory when the same review is already shown, else those kept from an earlier run. */
  private async savedMarks(known: ActiveReview | undefined, worktreePath: string, key: string): Promise<ViewedMarks> {
    if (known !== undefined && known.key === key) {
      return known.viewed;
    }
    try {
      return await this.deps.store.marksOf(reviewId(worktreePath, key));
    } catch (error) {
      this.ctx.logger.warn(`pull review: could not read the viewed files: ${describeError(error)}`);
      return {};
    }
  }

  /** Gives a review other marks, and keeps them for the next run. */
  private replaceMarks(review: ActiveReview, marks: ViewedMarks): void {
    const replaced = { ...review, viewed: marks };
    this.reviews.set(review.worktreePath, replaced);
    this.changes.notify();
    this.persist(replaced);
  }

  /** Keeps a review's marks for the next run. Nobody waits for the write, so a failure is logged. */
  private persist(review: ActiveReview): void {
    this.deps.store.save(reviewId(review.worktreePath, review.key), review.viewed).catch((error) => {
      this.ctx.logger.warn(`pull review: could not keep the viewed files: ${describeError(error)}`);
    });
  }

  /** Sets the notice. */
  private say(text: string): void {
    this.noticeText = text;
    this.changes.notify();
  }
}

/** The name of the worktree a pull request is reviewed in. */
export function reviewWorktreeName(number: number): string {
  return `pr-${number}`;
}

/** The paths of a review's files that are marked as viewed. */
function viewedPathsOf(review: ActiveReview): ReadonlySet<string> {
  return new Set(Object.keys(review.viewed));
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
