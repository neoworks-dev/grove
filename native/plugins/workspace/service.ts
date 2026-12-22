// The `workspace` service: the repository that is open, its worktrees and the one the views
// show. The repository is opened through the native host, remembered in the `WorkspaceStore`, and
// reopened at the next start. Opening one also makes its `.grove/profile.json` the project layer
// of the profile. Plugins read it reactively.
//
// The sidecar is told of each repository and list of worktrees too, for the pull request reviews
// that still go through it.
//
// The folder that was opened can lie inside the repository, such as `grove/native`. Git still
// works on the whole repository, and the views that show files start at that folder in the
// selected worktree (`folder()`). Which folder it was is remembered with the repository, so the
// next start opens it again.

import { Service, type Context } from "@neoworks/extension-system";
import type { RepoInfo, Worktree } from "../../../src/shared/types";
import { createChangeSignal, type ChangeSignal } from "../../kernel/reactive";
import type { OpenedRepository, RepositoryHost } from "./repositoryHost";
import type { RepoPlace, WorkspaceStore } from "./store";

declare module "@neoworks/extension-system" {
  interface Context {
    workspace: WorkspaceService;
  }
}

export type WorkspaceState = "none" | "opening" | "open";

export class WorkspaceService extends Service {
  private repoInfo: RepoInfo | null = null;
  private worktreeList: Worktree[] = [];
  private selectedId: string | null = null;
  private currentState: WorkspaceState = "none";
  private failure: string | null = null;
  private changes: ChangeSignal = createChangeSignal();
  private selectionListeners = new Set<(worktree: Worktree | null) => void>();
  /** The opened folder, relative to the root of the repository and of every worktree; empty for the root. */
  private subfolder = "";
  /** The folder the listeners were last told about. */
  private announcedPath: string | null = null;

  constructor(
    ctx: Context,
    private store: WorkspaceStore,
    private git: RepositoryHost,
  ) {
    super(ctx, "workspace");
    ctx.sidecar.on("event:worktrees-changed", (payload) => this.replaceWorktrees(payload as Worktree[]));
  }

  /** The open repository, or null. Reactive. */
  repo(): RepoInfo | null {
    this.changes.track();
    return this.repoInfo;
  }

  /** The repository's worktrees, main one first. Reactive. */
  worktrees(): Worktree[] {
    this.changes.track();
    return this.worktreeList;
  }

  /** The worktree the views show, or null while no repository is open. Reactive. */
  selectedWorktree(): Worktree | null {
    this.changes.track();
    const found = this.worktreeList.find((worktree) => worktree.id === this.selectedId);
    if (!found) {
      return null;
    }
    return found;
  }

  /** The opened folder relative to the worktree's root, such as `native`; empty for the root. Reactive. */
  subfolderPath(): string {
    this.changes.track();
    return this.subfolder;
  }

  /** The opened folder inside the selected worktree, where the file views start; null while none is open. Reactive. */
  folder(): string | null {
    const selected = this.selectedWorktree();
    if (selected === null) {
      return null;
    }
    return joinFolder(selected.path, this.subfolder);
  }

  /** What the opened folder is called: its own name, or the repository's for the root. Reactive. */
  folderName(): string | null {
    const repoInfo = this.repo();
    if (repoInfo === null) {
      return null;
    }
    if (this.subfolder === "") {
      return repoInfo.name;
    }
    const parts = this.subfolder.split("/");
    return parts[parts.length - 1];
  }

  /**
   * Calls `listener` whenever the selected worktree becomes another one, or none, or another
   * folder of it is opened, for plain
   * code that cannot read the reactive accessors. Stops with the calling plugin, or when the
   * returned function is called.
   */
  onSelectionChange(listener: (worktree: Worktree | null) => void): () => void {
    return this.ctx.effect(() => {
      this.selectionListeners.add(listener);
      return () => {
        this.selectionListeners.delete(listener);
      };
    }, "workspace.onSelectionChange");
  }

  /** Whether the open folder is in no git repository, so there are no branches, changes or other worktrees. Reactive. */
  isPlainFolder(): boolean {
    const repoInfo = this.repo();
    return repoInfo !== null && repoInfo.plainFolder === true;
  }

  /** The branch checked out in the selected worktree, or null, as for a folder outside git. Reactive. */
  branch(): string | null {
    if (this.isPlainFolder()) {
      return null;
    }
    const selected = this.selectedWorktree();
    if (selected) {
      return selected.branch;
    }
    if (this.repoInfo) {
      return this.repoInfo.currentBranch;
    }
    return null;
  }

  /** Whether a repository is being opened, is open, or neither. Reactive. */
  state(): WorkspaceState {
    this.changes.track();
    return this.currentState;
  }

  /** Why the last open failed, or null. Reactive. */
  error(): string | null {
    this.changes.track();
    return this.failure;
  }

  /**
   * Opens the folder at a path: the repository it is in, with the file views starting at the
   * folder. Resolves to whether it opened; a path that cannot be opened leaves the current
   * repository open and sets `error()`.
   */
  async open(path: string): Promise<boolean> {
    return this.openAt(path, false);
  }

  /** Opens the repository a path is in; `reopening` takes the folder it was last left on instead of the path's own. */
  private async openAt(path: string, reopening: boolean): Promise<boolean> {
    const previousState = this.currentState;
    this.currentState = "opening";
    this.changes.notify();
    try {
      const opened = await this.git.open(path);
      // Before anyone hears of the repository, since they may ask the sidecar about it.
      await this.informSidecar("repo:open", path);
      await this.adopt(opened, path, reopening);
      return true;
    } catch (error) {
      this.failure = describeError(error);
      this.currentState = previousState;
      this.changes.notify();
      this.ctx.logger.warn(`could not open ${path}: ${this.failure}`);
      return false;
    }
  }

  /**
   * Opens the repository the app starts on: `explicitPath` when it is not empty, else the one
   * that was open last time. Resolves to whether one opened.
   */
  async restore(explicitPath: string): Promise<boolean> {
    if (explicitPath !== "") {
      return this.open(explicitPath);
    }
    let last: string | null = null;
    try {
      last = await this.store.lastRepo();
    } catch (error) {
      this.ctx.logger.warn(`could not read the last repository: ${describeError(error)}`);
      return false;
    }
    if (last === null) {
      return false;
    }
    return this.openAt(last, true);
  }

  /** Makes a worktree the one the views show, and has its files followed. */
  async selectWorktree(worktreeId: string): Promise<void> {
    if (!this.worktreeList.some((worktree) => worktree.id === worktreeId)) {
      return;
    }
    this.selectedId = worktreeId;
    this.changes.notify();
    this.announceSelection();
    await this.afterSelection();
  }

  /**
   * Reads the repository's worktrees again, such as after one was created or removed. A folder
   * outside git stays its own one worktree. Rejects when none is open or git cannot say.
   */
  async refreshWorktrees(): Promise<void> {
    const repoInfo = this.repoInfo;
    if (repoInfo === null) {
      throw new Error("no repository is open");
    }
    if (repoInfo.plainFolder === true) {
      return;
    }
    const [list] = await Promise.all([this.git.worktrees(repoInfo.path), this.informSidecar("worktrees:list")]);
    // Another repository may have been opened meanwhile, whose worktrees these are not.
    if (this.repoInfo !== null && this.repoInfo.path === repoInfo.path) {
      this.replaceWorktrees(list);
    }
  }

  /**
   * Has the sidecar open the repository or list its worktrees for itself, waiting for one that is
   * still starting. It keeps its own list, which a pull request's review looks a worktree up in.
   * The workspace does without it, so failing to is only logged.
   */
  private async informSidecar(channel: "repo:open" | "worktrees:list", ...args: string[]): Promise<void> {
    try {
      await this.ctx.sidecar.call(channel, ...args);
    } catch (error) {
      this.ctx.logger.warn(`the sidecar did not follow with ${channel}: ${describeError(error)}`);
    }
  }

  /**
   * Takes an opened repository as the workspace: its worktrees, the selected one, the folder
   * in it that `path` names (or, `reopening`, the one it was last left on), and its profile.
   */
  private async adopt(opened: OpenedRepository, path: string, reopening: boolean): Promise<void> {
    const lastPlace = await this.lastPlaceIn(opened.info.path);
    this.repoInfo = opened.info;
    this.worktreeList = opened.worktrees;
    this.failure = null;
    this.currentState = "open";
    this.selectedId = rememberedSelection(opened, lastPlace);
    this.subfolder = subfolderOf(opened.info.path, path);
    if (reopening && lastPlace !== null) {
      this.subfolder = lastPlace.openedFolder;
    }
    this.changes.notify();
    this.announceSelection();
    await this.afterSelection();
    await this.ctx.profile.setProjectFolder(opened.info.path);
  }

  /** Where a repository was left; null when it was never open, or that cannot be read. */
  private async lastPlaceIn(repoPath: string): Promise<RepoPlace | null> {
    try {
      return await this.store.placeIn(repoPath);
    } catch (error) {
      this.ctx.logger.warn(`could not read where ${repoPath} was left: ${describeError(error)}`);
      return null;
    }
  }

  /** Has the selected worktree's files followed, and remembers it and the opened folder. Failing to is not worth interrupting for. */
  private async afterSelection(): Promise<void> {
    const selected = this.selectedWorktree();
    if (selected === null || this.repoInfo === null) {
      return;
    }
    const repoPath = this.repoInfo.path;
    const place: RepoPlace = { selectedWorktreeId: selected.id, openedFolder: this.subfolder };
    try {
      await this.ctx.worktreeFiles.watch(selected.path);
    } catch (error) {
      this.ctx.logger.warn(`could not watch the worktree: ${describeError(error)}`);
    }
    try {
      await this.store.remember(repoPath, place);
    } catch (error) {
      this.ctx.logger.warn(`could not remember the worktree: ${describeError(error)}`);
    }
  }

  /** Takes a new list of worktrees, moving the selection off one that is gone. */
  replaceWorktrees(list: Worktree[]): void {
    this.worktreeList = list;
    if (!list.some((worktree) => worktree.id === this.selectedId)) {
      this.selectedId = null;
      if (list.length > 0) {
        this.selectedId = list[0].id;
      }
    }
    this.changes.notify();
    this.announceSelection();
  }

  /** Tells the selection listeners when the opened folder is another directory than they last heard of. */
  private announceSelection(): void {
    const selected = this.selectedWorktree();
    const path = this.folder();
    if (path === this.announcedPath) {
      return;
    }
    this.announcedPath = path;
    for (const listener of [...this.selectionListeners]) {
      listener(selected);
    }
  }
}

/** The worktree the repository was last left on, else the one at the repository's own path, else the first. */
function rememberedSelection(opened: OpenedRepository, lastPlace: RepoPlace | null): string | null {
  if (lastPlace !== null && opened.worktrees.some((worktree) => worktree.id === lastPlace.selectedWorktreeId)) {
    return lastPlace.selectedWorktreeId;
  }
  const atRoot = opened.worktrees.find((worktree) => worktree.path === opened.info.path);
  if (atRoot) {
    return atRoot.id;
  }
  if (opened.worktrees.length > 0) {
    return opened.worktrees[0].id;
  }
  return null;
}

/** Where `path` lies inside the repository at `root`, such as `native`; empty for the root, or a path outside it. */
export function subfolderOf(root: string, path: string): string {
  const trimmedRoot = root.replace(/\/+$/, "");
  const trimmedPath = path.replace(/\/+$/, "");
  if (!trimmedPath.startsWith(`${trimmedRoot}/`)) {
    return "";
  }
  return trimmedPath.slice(trimmedRoot.length + 1);
}

/** A folder inside a worktree, as one path. */
function joinFolder(worktreePath: string, subfolder: string): string {
  if (subfolder === "") {
    return worktreePath;
  }
  return `${worktreePath.replace(/\/+$/, "")}/${subfolder}`;
}

/** An error as the sentence to show for it. */
function describeError(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}
