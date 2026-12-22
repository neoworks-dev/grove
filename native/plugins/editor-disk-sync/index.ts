// The editor-disk-sync plugin: when the watcher sees a file change on disk, such as an agent's
// edit, the document open on that file takes the new text. A document with unsaved changes
// keeps them. It is its own plugin so the editor does not depend on the watcher.

import type { Context } from "@neoworks/extension-system";

export const editorDiskSync = {
  name: "editor-disk-sync",
  inject: ["editor", "worktreeFiles"],
  apply(ctx: Context) {
    ctx.worktreeFiles.onChange((change) => {
      if (change.type === "change" || change.type === "add") {
        void ctx.editor.syncFile(`${change.worktreeId}/${change.relPath}`);
      }
    });
  },
};
