// The `checkout` service: switching the shown worktree to another branch, or to a pull request's
// branch. A checkout is refused, with a sentence that says why, when the worktree has changes that
// are not committed; nothing is ever stashed or discarded to make room. Git's own refusals (a
// branch another worktree has, a conflict) reach the caller as the sentence git wrote.
//
// Branches go through the sidecar's `git:refs` and `git:checkout`, a pull request through
// `gh pr checkout`, which also finds the branch of a fork. The worktree list is read again
// afterwards, which is what moves the branch in the status bar. State is plain fields with a
// change signal, never `$state`.

import { Service, type Context } from "@neoworks/extension-system";
import type { RefList, Worktree } from "../../../src/shared/types";
import { createChangeSignal, type ChangeSignal } from "../../kernel/reactive";
import type { GhRunner } from "../github/client";
import {
  branchChoices,
  checkedOutElsewhereMessage,
  findBranch,
  uncommittedMessage,
  unknownBranchMessage,
  type BranchChoice,
} from "./model";

declare module "@neoworks/extension-system" {
  interface Context {
    checkout: CheckoutService;
  }
}

/** Why a checkout did not happen, as a sentence for the person. */
export class CheckoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CheckoutError";
  }
}

/** What the service needs to run `gh`. */
export interface CheckoutDeps {
  runGh: GhRunner;
}

export class CheckoutService extends Service {
  private noticeText = "";
  private busyNow = false;
  private changes: ChangeSignal = createChangeSignal();
  private checkoutListeners = new Set<() => void>();

  constructor(
    ctx: Context,
    private deps: CheckoutDeps,
  ) {
    super(ctx, "checkout");
  }

  /** Why the last checkout from the palette did not happen, or an empty string. Reactive. */
  notice(): string {
    this.changes.track();
    return this.noticeText;
  }

  /** Dismisses the notice. */
  clearNotice(): void {
    this.noticeText = "";
    this.changes.notify();
  }

  /** Whether a checkout is running. Reactive. */
  busy(): boolean {
    this.changes.track();
    return this.busyNow;
  }

  /** Hears when a branch or a pull request was checked out. Returns the function that stops. */
  onChanged(listener: () => void): () => void {
    this.checkoutListeners.add(listener);
    return () => {
      this.checkoutListeners.delete(listener);
    };
  }

  /** The local and remote branches of the shown worktree's repository, for a picker. */
  async branches(): Promise<BranchChoice[]> {
    const worktree = this.shownWorktree();
    return branchChoices(await this.refsOf(worktree), worktree.path);
  }

  /**
   * Checks a branch out in the shown worktree and resolves to the branch it is on now. `name` is
   * a local branch, or a remote-tracking one such as `origin/feature` (or just `feature` when one
   * remote has it), which gets a local branch of its own. Throws a `CheckoutError` when refused.
   */
  async checkoutBranch(name: string): Promise<string> {
    return this.exclusively(async () => {
      const worktree = this.shownWorktree();
      const refs = await this.refsOf(worktree);
      const choice = findBranch(refs, name, worktree.path);
      if (choice === null) {
        throw new CheckoutError(unknownBranchMessage(name));
      }
      if (choice.elsewhere !== null) {
        throw new CheckoutError(checkedOutElsewhereMessage(choice.name, choice.elsewhere));
      }
      await this.requireClean(worktree, choice.name);
      await this.switchTo(worktree, choice);
      return this.branchOfShown(choice.name);
    });
  }

  /**
   * Checks a pull request's branch out in the shown worktree with `gh pr checkout`, which fetches
   * it and finds a fork's branch, and resolves to the branch it is on now. The number is one of
   * the repository the worktree belongs to. Throws a `CheckoutError` when refused.
   */
  async checkoutPullRequest(number: number): Promise<string> {
    return this.exclusively(async () => {
      const worktree = this.shownWorktree();
      await this.requireClean(worktree, `pull request #${number}`);
      const answer = await this.deps.runGh({ args: ["pr", "checkout", String(number)], cwd: worktree.path });
      if (answer.error !== null) {
        throw new CheckoutError(`Could not check out pull request #${number}: ${answer.error.message}`);
      }
      await this.ctx.workspace.refreshWorktrees();
      return this.branchOfShown(`pull request #${number}`);
    });
  }

  /**
   * Asks which branch to check out in the palette and checks it out. A refusal is put in `notice()`
   * for the status bar instead of thrown, since nothing is waiting for the answer.
   */
  async pickBranch(): Promise<void> {
    this.noticeText = "";
    this.changes.notify();
    try {
      await this.chooseAndCheckOut();
    } catch (error) {
      this.noticeText = describeError(error);
      this.changes.notify();
      this.ctx.logger.warn(`checkout: ${this.noticeText}`);
    }
  }

  /** Lists the branches in the palette and checks the chosen one out. */
  private async chooseAndCheckOut(): Promise<void> {
    const choices = await this.branches();
    const items = choices.map((choice) => ({ id: choice.name, title: choice.name, detail: detailOf(choice) }));
    const current = choices.find((choice) => choice.current);
    let activeId: string | undefined;
    if (current !== undefined) {
      activeId = current.name;
    }
    const picked = await this.ctx.palette.pick(items, { placeholder: "Check out branch", activeId });
    if (picked === undefined) {
      return;
    }
    await this.checkoutBranch(picked.id);
  }

  /** Runs one checkout at a time; a second one asked for while one runs is refused. */
  private async exclusively<Result>(run: () => Promise<Result>): Promise<Result> {
    if (this.busyNow) {
      throw new CheckoutError("Another checkout is still running.");
    }
    this.busyNow = true;
    this.changes.notify();
    try {
      const result = await run();
      for (const listener of [...this.checkoutListeners]) {
        listener();
      }
      return result;
    } finally {
      this.busyNow = false;
      this.changes.notify();
    }
  }

  /** The worktree the views show, or why there is none to check a branch out in. */
  private shownWorktree(): Worktree {
    const workspace = this.ctx.workspace;
    if (workspace.isPlainFolder()) {
      throw new CheckoutError("The open folder is not in a git repository, so there are no branches to check out.");
    }
    const worktree = workspace.selectedWorktree();
    if (worktree === null) {
      throw new CheckoutError("Open a repository first.");
    }
    return worktree;
  }

  /** The branches and tags of a worktree's repository, from the sidecar. */
  private async refsOf(worktree: Worktree): Promise<RefList> {
    try {
      return await this.ctx.sidecar.workbench.git.refs(worktree.id);
    } catch (error) {
      throw new CheckoutError(`Could not list the branches: ${describeError(error)}`);
    }
  }

  /** Reads the worktree again, and refuses when it has changes that are not committed. */
  private async requireClean(worktree: Worktree, target: string): Promise<void> {
    let fresh: Worktree[];
    try {
      fresh = await this.ctx.sidecar.workbench.worktrees.list();
    } catch (error) {
      throw new CheckoutError(`Could not read the worktree's state: ${describeError(error)}`);
    }
    this.ctx.workspace.replaceWorktrees(fresh);
    const current = fresh.find((candidate) => candidate.id === worktree.id);
    if (current !== undefined && current.dirty) {
      throw new CheckoutError(uncommittedMessage(current.name, target));
    }
  }

  /** Has git switch the worktree to the branch, and takes the worktree list git answers with. */
  private async switchTo(worktree: Worktree, choice: BranchChoice): Promise<void> {
    let updated: Worktree[];
    try {
      updated = await this.ctx.sidecar.workbench.git.checkout(worktree.id, choice.name, choice.remote);
    } catch (error) {
      throw new CheckoutError(describeError(error));
    }
    this.ctx.workspace.replaceWorktrees(updated);
  }

  /** The branch the shown worktree is on, which `fallback` names when it cannot be told. */
  private branchOfShown(fallback: string): string {
    const branch = this.ctx.workspace.branch();
    if (branch === null) {
      return fallback;
    }
    return branch;
  }
}

/** What the picker shows after a branch's name. */
function detailOf(choice: BranchChoice): string {
  if (choice.current) {
    return "current";
  }
  if (choice.elsewhere !== null) {
    return "checked out in another worktree";
  }
  if (choice.remote) {
    return "remote";
  }
  return choice.subject;
}

/** An error as the sentence to show for it. */
function describeError(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}
