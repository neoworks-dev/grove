// The worktree files' access to the disk: svelte-gpui's `files` for reading and editing, and the
// Rust host's watcher (`src/watch.rs`), which leaves out what git ignores. Kept apart from the
// service so the service runs under `bun test` without the host.

import { FileError, files, invoke, listen } from "@neoworks/svelte-gpui";
import type { FileSystemChange, WorktreeFilesHost } from "./service";

export const hostWorktreeFiles: WorktreeFilesHost = {
  list: (directory) => files.list(directory),
  exists: (path) => files.exists(path),
  writeText: (path, text) => files.writeText(path, text),
  makeDirectory: (path) => files.mkdir(path, { recursive: true }),
  rename: (from, to) => files.rename(from, to),
  async remove(path) {
    try {
      await files.remove(path, { recursive: true });
    } catch (error) {
      if (error instanceof FileError && error.code === "NotFound") {
        return;
      }
      throw error;
    }
  },
  async watch(worktreePath) {
    await invoke("worktree_watch", { path: worktreePath });
  },
  onChanged: (handler) => listen<FileSystemChange>("worktree:changed", handler),
  async openFolder(path) {
    await invoke("open_folder", { path });
  },
};
