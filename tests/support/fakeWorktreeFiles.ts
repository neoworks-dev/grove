// A stand-in for the disk and the watcher behind the `worktreeFiles` service, so the plugins that
// list, edit and follow files run under `bun test` on files held in memory.

import type { FileSystemChange, WorktreeFilesHost } from "../../plugins/worktree-files/service";

/** The host's failure for a path that is missing, which carries a code as the real one does. */
function notFound(path: string): Error {
  return Object.assign(new Error(`could not list ${path}`), { code: "NotFound" });
}

export class FakeWorktreeFiles implements WorktreeFilesHost {
  /** What exists, as absolute paths; a directory ends with a slash. */
  paths = new Set<string>();
  /** The directories listed, in order. */
  listings: string[] = [];
  /** The worktrees followed, in order; null for none. */
  watched: (string | null)[] = [];
  openedFolders: string[] = [];
  private handlers = new Set<(change: FileSystemChange) => void>();

  async list(directory: string) {
    this.listings.push(directory);
    const inside = [...this.paths].filter((path) => path.startsWith(`${directory}/`) && path !== `${directory}/`);
    if (inside.length === 0 && !this.paths.has(`${directory}/`)) {
      throw notFound(directory);
    }
    const entries = new Map<string, { name: string; path: string; kind: "file" | "directory" }>();
    for (const path of inside) {
      const [name, ...below] = path.slice(directory.length + 1).split("/");
      entries.set(name, { name, path: `${directory}/${name}`, kind: below.length > 0 ? "directory" : "file" });
    }
    return [...entries.values()];
  }

  async exists(path: string): Promise<boolean> {
    return [...this.paths].some((existing) => existing === path || existing.startsWith(`${path}/`));
  }

  async writeText(path: string): Promise<void> {
    this.paths.add(path);
  }

  async makeDirectory(path: string): Promise<void> {
    this.paths.add(`${path}/`);
  }

  async rename(from: string, to: string): Promise<void> {
    for (const path of [...this.paths]) {
      if (path === from || path.startsWith(`${from}/`)) {
        this.paths.delete(path);
        this.paths.add(to + path.slice(from.length));
      }
    }
  }

  async remove(path: string): Promise<void> {
    for (const existing of [...this.paths]) {
      if (existing === path || existing.startsWith(`${path}/`)) {
        this.paths.delete(existing);
      }
    }
  }

  async watch(worktreePath: string | null): Promise<void> {
    this.watched.push(worktreePath);
  }

  onChanged(handler: (change: FileSystemChange) => void): () => void {
    this.handlers.add(handler);
    return () => void this.handlers.delete(handler);
  }

  async openFolder(path: string): Promise<void> {
    this.openedFolders.push(path);
  }

  /** Reports a change, as the host's watcher would. */
  report(worktreeId: string, relPath: string, type: FileSystemChange["type"]): void {
    for (const handler of [...this.handlers]) {
      handler({ worktreeId, relPath, type });
    }
  }
}
