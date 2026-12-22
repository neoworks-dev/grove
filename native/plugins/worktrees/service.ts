// The `worktrees` service: what the worktrees view shows beside the workspace's own list of
// worktrees. That is how far each branch is from the base and how many lines each worktree
// changes, plus the create and remove edits the view offers. It reads again when the watcher
// reports a change in the shown worktree, so a dirty marker follows the files.
//
// Where worktrees go, what they start from and whether they get the env files comes from the
// repository's `grove.config.yaml`, which is read anew each time.

import { Service, type Context } from "@neoworks/extension-system";
import type { RepoInfo, Worktree } from "../../../src/shared/types";
import { createChangeSignal, type ChangeSignal } from "../../kernel/reactive";
import { configPath, DEFAULT_WORKTREES_CONFIG, parseWorktreesConfig, type WorktreesConfig } from "./config";
import type { WorktreeSetup } from "./setup";
import type { BasePosition,WorktreeComparison, WorktreesHost } from "./worktreesHost";

declare module "@neoworks/extension-system" {
  interface Context {
    worktrees: WorktreesService;
  }
}

/** How long file system events are gathered before the worktrees are read again. */
const REFRESH_DELAY_MS = 400;

/** The edit the view is asking about. */
export interface PendingWorktreeAction {
  kind: "create" | "remove";
  /** The worktree to remove. */
  worktree?: Worktree;
}

/** The file access the service reads the repository's configuration through. */
export interface ConfigFiles {
  /** A file's text, or null when there is none. */
  readIfExists(path: string): Promise<string | null>;
}

export class WorktreesService extends Service {
  private comparisons: Record<string, WorktreeComparison> = {};
  private pendingAction: PendingWorktreeAction | null = null;
  private noticeText: string | null = null;
  private refreshTimer: ReturnType<typeof setTimeout> | undefined;
  private changes: ChangeSignal = createChangeSignal();

  constructor(
    ctx: Context,
    private git: WorktreesHost,
    private files: ConfigFiles,
    /** The setup of new worktrees, whose questions and failures the view shows. */
    readonly setup: WorktreeSetup,
  ) {
    super(ctx, "worktrees");
    ctx.worktreeFiles.onChange(() => this.scheduleRefresh());
    ctx.effect(() => () => clearTimeout(this.refreshTimer), "worktrees refresh timer");
  }

  /** How far a worktree's branch is from the base, or undefined when unknown. Reactive. */
  positionOf(worktreeId: string): BasePosition | undefined {
    this.changes.track();
    const comparison = this.comparisons[worktreeId];
    if (comparison === undefined || comparison.position === null) {
      return undefined;
    }
    return comparison.position;
  }

  /** The lines a worktree changes against HEAD, or undefined when unknown. Reactive. */
  statsOf(worktreeId: string): { added: number; removed: number } | undefined {
    this.changes.track();
    return this.comparisons[worktreeId];
  }

  /** The edit waiting for a name or a confirmation, or null. Reactive. */
  pending(): PendingWorktreeAction | null {
    this.changes.track();
    return this.pendingAction;
  }

  /** What went wrong with the last edit, or null. Reactive. */
  notice(): string | null {
    this.changes.track();
    return this.noticeText;
  }

  /** Dismisses the notice of a failed edit. */
  clearNotice(): void {
    this.noticeText = null;
    this.changes.notify();
  }

  /** Reads the worktrees, their positions against the base, and their line counts. */
  async refresh(): Promise<void> {
    const workspace = this.ctx.workspace;
    try {
      await workspace.refreshWorktrees();
    } catch {
      return;
    }
    if (workspace.isPlainFolder()) {
      return;
    }
    const { baseBranch } = await this.config();
    this.comparisons = await this.compareAll(workspace.worktrees(), baseBranch);
    this.changes.notify();
  }

  /** Starts asking for the name of a new worktree. */
  beginCreate(): void {
    this.pendingAction = { kind: "create" };
    this.changes.notify();
  }

  /** Starts asking whether to remove a worktree. */
  beginRemove(worktree: Worktree): void {
    this.pendingAction = { kind: "remove", worktree };
    this.changes.notify();
  }

  /** Drops the waiting edit. */
  cancelPending(): void {
    this.pendingAction = null;
    this.changes.notify();
  }

  /**
   * Creates a worktree on a new branch of the same name, off the repository's default base
   * branch, and shows it. Resolves to whether it was created, while the repository's setup
   * commands go on in it, or wait for the user to allow them.
   */
  async commitCreate(name: string): Promise<boolean> {
    const trimmed = name.trim();
    this.pendingAction = null;
    this.noticeText = null;
    this.changes.notify();
    if (trimmed === "") {
      return false;
    }
    try {
      const config = await this.config();
      const created = await this.create(config, trimmed, config.baseBranch, trimmed);
      await this.refresh();
      await this.ctx.workspace.selectWorktree(created.id);
      void this.beginSetup(config, created);
      return true;
    } catch (error) {
      this.showNotice(describeError(error));
      return false;
    }
  }

  /** Removes the worktree being asked about, keeping its branch. Resolves to whether it went. */
  async confirmRemove(): Promise<boolean> {
    const action = this.pendingAction;
    this.pendingAction = null;
    this.noticeText = null;
    this.changes.notify();
    if (action === null || action.worktree === undefined) {
      return false;
    }
    const removed = action.worktree;
    try {
      await this.git.remove(this.repository().path, removed.path, removed.dirty);
      await this.refresh();
      return true;
    } catch (error) {
      this.showNotice(describeError(error));
      return false;
    }
  }

  /**
   * Creates a worktree with no branch, at the commit the repository's main worktree is on, for
   * something else to check a branch out in, such as `gh pr checkout`. It is not shown: that is
   * for the caller to decide. The setup commands do not run in it, since installing dependencies
   * there would run code of the branch before anyone has read it. Throws the sentence git gave when
   * it refuses.
   */
  async createDetached(name: string): Promise<Worktree> {
    try {
      const created = await this.create(await this.config(), name, "HEAD");
      await this.ctx.workspace.refreshWorktrees();
      return created;
    } catch (error) {
      throw new Error(describeError(error));
    }
  }

  /**
   * Removes a worktree and keeps its branch. The worktree is read again first, and refused with a
   * sentence when it has changes that are not committed, since removing it would lose them.
   */
  async removeClean(worktree: Worktree): Promise<void> {
    if (!(await this.isClean(worktree))) {
      throw new Error(`${worktree.name} has changes that are not committed. Commit or discard them, then close it.`);
    }
    try {
      await this.git.remove(this.repository().path, worktree.path, false);
      await this.ctx.workspace.refreshWorktrees();
    } catch (error) {
      throw new Error(describeError(error));
    }
  }

  /** Whether a worktree has nothing that is not committed, read from git afresh. Rejects with a sentence when it cannot be read. */
  async isClean(worktree: Worktree): Promise<boolean> {
    try {
      await this.ctx.workspace.refreshWorktrees();
    } catch (error) {
      throw new Error(describeError(error));
    }
    const current = this.ctx.workspace.worktrees().find((candidate) => candidate.id === worktree.id);
    return current === undefined || !current.dirty;
  }

  /** Makes a worktree where the configuration puts them, with the main worktree's env files when it asks for them. */
  private async create(config: WorktreesConfig, name: string, base: string, branch?: string): Promise<Worktree> {
    const repository = this.repository().path;
    const created = await this.git.create({ repository, directory: config.directory, name, base, branch });
    if (config.copyEnvFiles) {
      await this.copyEnvFiles(repository, created);
    }
    return created;
  }

  /** Starts the setup of a new worktree. The worktree is there either way, so failing to is only told. */
  private async beginSetup(config: WorktreesConfig, created: Worktree): Promise<void> {
    try {
      await this.setup.begin(this.repository().path, config, created, this.ctx.workspace.worktrees());
    } catch (error) {
      this.showNotice(`${created.name} was created, but could not be set up: ${describeError(error)}`);
    }
  }

  /** Copies the env files into a new worktree. The worktree is there either way, so failing to is only told. */
  private async copyEnvFiles(repository: string, created: Worktree): Promise<void> {
    try {
      await this.git.copyEnvFiles(repository, created.path);
    } catch (error) {
      this.showNotice(`${created.name} was created, but not with all env files: ${describeError(error)}`);
    }
  }

  /** The open repository. Throws when there is none. */
  private repository(): RepoInfo {
    const repository = this.ctx.workspace.repo();
    if (repository === null) {
      throw new Error("no repository is open");
    }
    return repository;
  }

  /** What the open repository's `grove.config.yaml` says; the defaults when there is none, or it cannot be read. */
  private async config(): Promise<WorktreesConfig> {
    const path = configPath(this.repository().path);
    try {
      const text = await this.files.readIfExists(path);
      if (text === null) {
        return DEFAULT_WORKTREES_CONFIG;
      }
      return parseWorktreesConfig(text);
    } catch (error) {
      this.ctx.logger.warn(`could not read ${path}: ${describeError(error)}`);
      return DEFAULT_WORKTREES_CONFIG;
    }
  }

  /** Compares each worktree with the base, by id. One that cannot be read is left out. */
  private async compareAll(worktrees: Worktree[], baseBranch: string): Promise<Record<string, WorktreeComparison>> {
    const comparisons: Record<string, WorktreeComparison> = {};
    const compareOne = async (worktree: Worktree) => {
      try {
        comparisons[worktree.id] = await this.git.compare(worktree.path, baseBranch);
      } catch (error) {
        this.ctx.logger.warn(`could not compare ${worktree.name}: ${describeError(error)}`);
      }
    };
    await Promise.all(worktrees.map(compareOne));
    return comparisons;
  }

  /** Shows what went wrong with an edit. */
  private showNotice(text: string): void {
    this.noticeText = text;
    this.changes.notify();
  }

  /** Gathers a burst of file system events into one refresh. */
  private scheduleRefresh(): void {
    clearTimeout(this.refreshTimer);
    this.refreshTimer = setTimeout(() => void this.refresh(), REFRESH_DELAY_MS);
  }
}

/** An error as the sentence to show for it. */
function describeError(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}
