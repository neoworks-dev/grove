// The `worktreeFiles` service: the files of a worktree as the views use them. It lists and edits
// them by paths relative to the worktree's root, never leaving that root, and tells its listeners
// what changes in the worktree the workspace has it follow.

import { Service, type Context } from "@neoworks/extension-system";
import type { FileNode } from "../../../src/shared/types";

declare module "@neoworks/extension-system" {
  interface Context {
    worktreeFiles: WorktreeFilesService;
  }
}

/** What the watcher reports about one path. The worktree's id is its absolute path. */
export interface FileSystemChange {
  worktreeId: string;
  relPath: string;
  type: "add" | "change" | "unlink" | "addDir" | "unlinkDir";
}

/** The file access and the watcher the service works with; paths are absolute. */
export interface WorktreeFilesHost {
  list(directory: string): Promise<{ name: string; path: string; kind: "file" | "directory" | "symlink" }[]>;
  exists(path: string): Promise<boolean>;
  writeText(path: string, text: string): Promise<void>;
  makeDirectory(path: string): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  /** Removes what is at a path, with everything in it; nothing being there is not a failure. */
  remove(path: string): Promise<void>;
  /** Follows the worktree at a path instead of the one followed before, or none for null. */
  watch(worktreePath: string | null): Promise<void>;
  onChanged(handler: (change: FileSystemChange) => void): () => void;
  openFolder(path: string): Promise<void>;
}

/** Directories a listing leaves out: what tools keep there is not for reading or editing by hand. */
const HIDDEN_DIRECTORIES = new Set([".git", "node_modules", ".workbench", ".worktrees", "out", "dist"]);

export class WorktreeFilesService extends Service {
  private renameListeners = new Set<(from: string, to: string) => void>();

  constructor(
    ctx: Context,
    private host: WorktreeFilesHost,
  ) {
    super(ctx, "worktreeFiles");
    ctx.effect(() => () => void host.watch(null).catch(() => {}), "worktreeFiles.watch");
  }

  /** Follows the files of the worktree at a path, instead of the one followed before. */
  async watch(worktreePath: string): Promise<void> {
    await this.host.watch(worktreePath);
  }

  /**
   * Calls `handler` with each change in the followed worktree. Stops with the calling plugin, or
   * when the returned function is called.
   */
  onChange(handler: (change: FileSystemChange) => void): () => void {
    return this.ctx.effect(() => this.host.onChanged(handler), "worktreeFiles.onChange");
  }

  /**
   * Calls `handler` with the old and new absolute path of each file or directory `rename` moved.
   * The watcher reports a move as one path going and another coming, which does not say they
   * are the same file. Stops as `onChange` does.
   */
  onRename(handler: (from: string, to: string) => void): () => void {
    return this.ctx.effect(() => {
      this.renameListeners.add(handler);
      return () => void this.renameListeners.delete(handler);
    }, "worktreeFiles.onRename");
  }

  /** The entries of a directory in a worktree. */
  async listDirectory(worktreePath: string, relPath: string): Promise<FileNode[]> {
    const entries = await this.host.list(resolveInside(worktreePath, relPath));
    const shown = entries.filter((entry) => !HIDDEN_DIRECTORIES.has(entry.name));
    return shown.map((entry) => ({
      name: entry.name,
      path: entry.path,
      relPath: joinPath(relPath, entry.name),
      isDir: entry.kind === "directory",
    }));
  }

  /** Creates an empty file and the directories above it. Fails when something is there already. */
  async createFile(worktreePath: string, relPath: string): Promise<void> {
    const path = resolveInside(worktreePath, relPath);
    if (await this.host.exists(path)) {
      throw new Error(`${relPath} already exists`);
    }
    await this.host.makeDirectory(directoryOf(path));
    await this.host.writeText(path, "");
  }

  /** Creates a directory and those above it. */
  async createDirectory(worktreePath: string, relPath: string): Promise<void> {
    await this.host.makeDirectory(resolveInside(worktreePath, relPath));
  }

  /**
   * Moves a file or directory, creating the directories above the new place. Fails when
   * something else is there already, since the system would replace it.
   */
  async rename(worktreePath: string, fromRelPath: string, toRelPath: string): Promise<void> {
    const from = resolveInside(worktreePath, fromRelPath);
    const to = resolveInside(worktreePath, toRelPath);
    if (from === to) {
      return;
    }
    await this.host.makeDirectory(directoryOf(to));
    if (await this.isTaken(from, to)) {
      throw new Error(`${toRelPath} already exists`);
    }
    await this.host.rename(from, to);
    for (const listener of [...this.renameListeners]) {
      listener(from, to);
    }
  }

  /** Whether moving `from` to `to` would replace something. */
  private async isTaken(from: string, to: string): Promise<boolean> {
    const entries = await this.host.list(directoryOf(to));
    if (entries.some((entry) => entry.name === nameOf(to))) {
      return true;
    }
    // Where the file system ignores case, `to` exists as `from` itself when only the case changes.
    if (from.toLowerCase() === to.toLowerCase()) {
      return false;
    }
    return this.host.exists(to);
  }

  /** Deletes a file, or a directory with everything in it. */
  async remove(worktreePath: string, relPath: string): Promise<void> {
    const path = resolveInside(worktreePath, relPath);
    if (path === resolveInside(worktreePath, "")) {
      throw new Error("the worktree itself cannot be deleted here");
    }
    await this.host.remove(path);
  }

  /** Shows a folder in the system's file manager, given as an absolute path. */
  async openFolder(path: string): Promise<void> {
    await this.host.openFolder(path);
  }
}

/** The absolute path of a path in a worktree; throws when it leads out of the worktree. */
export function resolveInside(worktreePath: string, relPath: string): string {
  const parts: string[] = [];
  for (const part of relPath.split("/")) {
    if (part === "" || part === ".") {
      continue;
    }
    if (part !== "..") {
      parts.push(part);
      continue;
    }
    if (parts.pop() === undefined) {
      throw new Error(`${relPath} is outside the worktree`);
    }
  }
  return [worktreePath.replace(/\/+$/, ""), ...parts].join("/");
}

/** The directory an absolute path is in. */
function directoryOf(path: string): string {
  return path.slice(0, path.lastIndexOf("/"));
}

/** The last part of an absolute path. */
function nameOf(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

/** A name inside a directory, which is empty for the root. */
function joinPath(directory: string, name: string): string {
  if (directory === "") {
    return name;
  }
  return `${directory}/${name}`;
}
