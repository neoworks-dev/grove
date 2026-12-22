// The worktree-files plugin: the `worktreeFiles` service, which lists, edits and follows the files
// of a worktree for the explorer and everything else that shows them.

import type { Context } from "@neoworks/extension-system";
import { hostWorktreeFiles } from "./host";
import { WorktreeFilesService } from "./service";

export const worktreeFiles = {
  name: "worktree-files",
  apply(ctx: Context) {
    new WorktreeFilesService(ctx, hostWorktreeFiles);
  },
};
